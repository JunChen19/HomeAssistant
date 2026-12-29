import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {PassThrough} from 'node:stream';
import {createAlertEmail,listenForMailTest,smtpSender} from '../alert-email.mjs';

function fixture(t,send){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id INTEGER PRIMARY KEY);
    INSERT INTO users VALUES (1),(2);
    CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,uid,rule,kind,title,message,time)`);
  let at=Date.parse('2026-01-02T03:04:05+08:00');
  const start=()=>createAlertEmail(db,{send,now:()=>at,encrypt:v=>Buffer.from(v).toString('base64'),
    decrypt:v=>Buffer.from(v,'base64').toString()});
  const mail=start();
  const post=(kind='alarm',rule=1,uid=1)=>{
    const {lastInsertRowid}=db.prepare('INSERT INTO events(uid,rule,kind,title,message,time) VALUES(?,?,?,?,?,?)')
      .run(uid,rule,kind,'测试\r\n喂食器 · 缺粮','请检查设备。',at);
    mail.observe(uid,rule,kind,lastInsertRowid);
  };
  return {mail,start,db,post,tick:ms=>at+=ms};
}

test('invalid mailboxes, missing SMTP credentials and partial configurations cannot enable sending',async t=>{
  for(const options of [{},{smtp_host:'mail.example.test',smtp_user:'sender@example.test'},
    {smtp_host:'mail.example.test',smtp_user:'sender@example.test',smtp_password:'demo',smtp_port:-1}]){
    assert.equal(await smtpSender(options,{}),null);
  }
  const {mail,db,post}=fixture(t,null);
  for(const value of [undefined,{},false,' ','a@b','a@-example.com','a@a..b','a..b@a.b',
    '名@example.test','<a@example.test>','a@example.test\n','a@test.example;other@test.example',
    'a'.repeat(65)+'@example.test','a@'+('abc.'.repeat(63))+'org']){
    assert.throws(()=>mail.save(1,value),{status:400});
  }
  const email='demo+alerts@example.test';
  assert.equal(mail.save(1,' '+email+' ').email,email);
  assert.notEqual(db.prepare('SELECT address FROM alert_email').get().address,email);
  post();
  assert.equal(mail.settings(1).lastStatus,'');
  assert.equal(db.prepare('SELECT count(*) n FROM alert_email_jobs').get().n,0);
});

test('queued events survive restart, roll back with monitoring, and stop retrying on recovery',async t=>{
  const attempts=[];
  const {mail,db,start,post,tick}=fixture(t,message=>{
    attempts.push(message);
    if(attempts.length<3)throw Error('SMTP error');
  });
  const a='first@example.test',b='other@example.test';
  mail.save(1,a);
  mail.save(2,b);
  db.exec('BEGIN');post();db.exec('ROLLBACK');
  for(const kind of ['recovery','reminder','offline','task_end'])post(kind);
  await mail.flush();
  assert.equal(attempts.length,0);
  post('alarm',-1);
  await mail.flush();
  assert.equal(mail.settings(1).lastStatus,'pending');
  assert.equal(mail.save(1,a).lastStatus,'pending');
  const restarted=start();
  tick(59999);await restarted.flush();
  assert.equal(attempts.length,1);
  tick(1);await restarted.flush();
  assert.equal(attempts.length,2);
  assert.ok(!/[\r\n]/.test(attempts[0].subject));
  assert.match(attempts[0].text,/03:04:05/);
  post('recovery',-1);
  tick(300000);await restarted.flush();
  assert.equal(attempts.length,2);
  assert.equal(restarted.settings(1).lastStatus,'');
  post('alarm',-1);post('alarm',1,2);
  await restarted.flush();
  assert.deepEqual(attempts.map(entry=>entry.to),[a,a,a,b]);
  assert.equal(restarted.settings(1).lastStatus,'sent');
  assert.equal(restarted.settings(2).lastStatus,'sent');
});

test('failed mail has bounded retries, no stale replay and no raw transport errors in settings',async t=>{
  let count=0;
  const {mail,post,tick}=fixture(t,async()=>{count++;throw Error('private response');});
  mail.save(1,'demo@example.test');
  post();
  for(const delay of [0,60000,300000,1800000,3600000]){
    tick(delay);await mail.flush();
  }
  assert.equal(count,4);
  assert.equal(mail.settings(1).lastStatus,'failed');
  assert.doesNotMatch(JSON.stringify(mail.settings(1)),/private/);
  post();tick(86400001);await mail.flush();
  assert.equal(count,4);
});

test('edits and removal cancel queued mail even during a send and suppress stale results',async t=>{
  const attempts=[];
  let release;
  const sending=new Promise(resolve=>{release=resolve;});
  const {mail,post,tick}=fixture(t,async message=>{attempts.push(message.to);await sending;throw Error();});
  mail.save(1,'old@example.test');
  post();post('alarm',2);
  const first=mail.flush();
  await mail.flush();
  mail.save(1,'new@example.test');
  release();
  await first;
  assert.equal(mail.settings(1).lastStatus,'');
  post();await mail.flush();
  mail.save(1,'');
  tick(60000);await mail.flush();
  assert.deepEqual(attempts,['old@example.test','new@example.test']);
  assert.equal(mail.settings(1).lastStatus,'');
});

test('HAOS app_stdin only accepts the fixed mail test command for the configured household',async t=>{
  const sent=[],logs=[],input=new PassThrough();
  const {mail}=fixture(t,async message=>sent.push(message));
  mail.save(1,'owner@example.test');
  mail.save(2,'other@example.test');
  listenForMailTest(input,()=>mail.sendTest(1),line=>logs.push(line));
  input.write('{"command":"test_alert_email","uid":2}\n"test_alert_email other@example.test"\n');
  input.write('"test_alert_');
  input.end('email"\n"test_alert_email"\n');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent.map(row=>row.to),['owner@example.test']);
  assert.equal(logs.length,2);
  assert.match(logs.join(' '),/已受理/);
  assert.match(logs.join(' '),/每分钟/);
  assert.doesNotMatch(logs.join(' '),/@/);
});

test('ntfy tests use the saved address once, never disclose device data and preserve the real alarm status',async t=>{
  const deliveries=[];
  let reason;
  const {mail,start,post,tick}=fixture(t,Object.assign(async payload=>{
    deliveries.push(payload);
    if(reason)throw Object.assign(Error('upstream detail'),{code:reason});
  },{provider:'ntfy'}));
  const to='saved@example.test';
  assert.equal(mail.save(1,to).provider,'ntfy');
  post();await mail.flush();
  assert.deepEqual(deliveries[0],{to,time:Date.parse('2026-01-02T03:04:05+08:00'),subject:'【栖家告警】'});
  const before=mail.settings(1);
  assert.match((await mail.sendTest(1)).message,/ntfy.*已受理/);
  assert.match(deliveries[1].subject,/测试/);
  mail.save(1,'changed@example.test');
  await assert.rejects(start().sendTest(1),{status:429});
  assert.equal(deliveries.length,2);
  assert.equal(before.lastStatus,'sent');
  for(const [code,pattern] of [['UNVERIFIED',/验证/],['QUOTA',/额度/],['AUTH',/令牌/],['TEMPORARY',/未能确认/]]){
    tick(60000);
    reason=code;
    await assert.rejects(mail.sendTest(1),{status:502,message:pattern});
    assert.equal(deliveries.at(-1).to,'changed@example.test');
  }
  assert.equal(mail.settings(1).lastStatus,'');
  reason='UNVERIFIED';
  post();await mail.flush();
  assert.equal(mail.settings(1).lastStatus,'failed');
  tick(60000);await mail.flush();
  assert.equal(deliveries.length,7);
});

test('HAOS check validates the saved owner mailbox without sending or claiming a test',async t=>{
  const sent=[],checks=[],logs=[],input=new PassThrough();
  const send=Object.assign(async message=>sent.push(message),{provider:'ntfy',check:async to=>checks.push(to)});
  const {mail,tick}=fixture(t,send);
  const to='demo@example.test';
  await assert.rejects(mail.check(1),{status:409});
  const saved=mail.save(1,to);
  listenForMailTest(input,()=>mail.sendTest(1),message=>logs.push(message),()=>mail.check(1));
  input.end('"check_alert_email"\n"check_alert_email"\n');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(checks,[to]);
  assert.match(logs.join(' '),/检查通过/);
  assert.match(logs.join(' '),/等待/);
  assert.deepEqual(sent,[]);
  assert.deepEqual(saved,mail.settings(1));
  await mail.sendTest(1);
  assert.equal(sent.length,1);
  tick(30001);
  send.check=async()=>{throw Object.assign(Error(to),{reason:'dns'})};
  await assert.rejects(mail.check(1),{status:502,message:/域名解析失败。未提交邮件/});
});
