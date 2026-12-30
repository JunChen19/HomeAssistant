import {test} from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import {ntfySender} from '../ntfy-email.mjs';

const to='alerts+family@example.test',token='tk_example';
const time=Date.parse('2026-01-02T03:04:05+08:00');
const account={username:'demo',role:'user',emails:[{address:'primary@example.test',primary:true},{address:to}],
  stats:{emails_remaining:3,messages_remaining:40},tokens:[{token:'private_token'}]};
const alert={to,subject:'【栖家告警】卧室【测试】喂食器',text:'卧室喂食器缺粮，内部数据',time};
const accept=payload=>Response.json({id:'demoMessage1',event:'message',topic:payload.topic});

test('hosted ntfy uses a verified literal recipient, anonymous topics and private alert content',async t=>{
  assert.equal(ntfySender({},{}),null);
  assert.equal(ntfySender({ntfy_token:'   '},{}),null);
  const send=ntfySender({ntfy_token:' '+token+' '},{NEST_NTFY_TOKEN:'ignored'});
  assert.equal(send.provider,'ntfy');
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push({url,...options});
    return options.method==='GET'?Response.json(account):accept(JSON.parse(options.body));
  });
  await send(alert);
  await send({...alert,subject:'【栖家告警测试】邮件通道验证'});
  assert.equal(calls.length,4);
  for(const [index,call] of calls.entries()){
    assert.ok(call.dispatcher);
    assert.equal(call.dispatcher,calls[0].dispatcher);
    assert.equal(call.headers.Authorization,'Bearer '+token);
    assert.equal(call.redirect,'error');
    assert.equal(call.cache,'no-store');
    assert.ok(call.signal instanceof AbortSignal);
    if(index%2===0){
      assert.equal(call.url,'https://ntfy.sh/v1/account');
      assert.equal(call.method,'GET');
      assert.equal(call.body,undefined);
      continue;
    }
    assert.equal(call.url,'https://ntfy.sh/');
    assert.equal(call.method,'POST');
    assert.equal(call.headers['Content-Type'],'application/json');
    assert.equal(call.headers['X-Cache'],'no');
    assert.equal(call.headers['X-Firebase'],'no');
    const body=JSON.parse(call.body);
    assert.deepEqual(Object.keys(body).sort(),['email','message','title','topic']);
    assert.equal(body.email,to);
    assert.match(body.topic,/^[a-f0-9]{48}$/);
    assert.doesNotMatch(call.body,/卧室|缺粮|喂食器|内部数据|private_token|tk_example|primary@example/);
    assert.match(body.message,/北京时间.*03:04:05/);
  }
  const alarm=JSON.parse(calls[1].body),trial=JSON.parse(calls[3].body);
  assert.notEqual(alarm.topic,trial.topic);
  assert.match(alarm.message,/打开栖家/);
  assert.doesNotMatch(alarm.title+alarm.message,/测试/);
  assert.match(trial.title,/栖家告警测试/);
  assert.match(trial.message,/测试邮件/);
});

test('only ntfy gets a longer per-address timeout and TLS still verifies the service name',async t=>{
  const defaultTimeout=net.getDefaultAutoSelectFamilyAttemptTimeout();
  const connect=t.mock.method(tls,'connect',()=>{
    const socket=new net.Socket();
    process.nextTick(()=>socket.destroy(Object.assign(Error('offline'),{code:'ETIMEDOUT'})));
    return socket;
  });
  const send=ntfySender({ntfy_token:token});
  await assert.rejects(send.check(to),{code:'TEMPORARY',reason:'timeout'});
  assert.equal(connect.mock.callCount(),2);
  for(const {arguments:[options]} of connect.mock.calls){
    assert.equal(options.host,'ntfy.sh');
    assert.equal(options.servername,'ntfy.sh');
    assert.notEqual(options.rejectUnauthorized,false);
    assert.equal(options.autoSelectFamily,true);
    assert.equal(options.autoSelectFamilyAttemptTimeout,1500);
  }
  assert.equal(net.getDefaultAutoSelectFamilyAttemptTimeout(),defaultTimeout);
});

test('interrupted response bodies retry only the account read and preserve HTTP errors',async t=>{
  const send=ntfySender({ntfy_token:token});
  const calls=[];
  let status=200;
  t.mock.method(globalThis,'fetch',async(url,{method})=>{
    calls.push(method);
    if(calls.length===2)return Response.json(account);
    return {ok:status===200,status,json:async()=>{throw Object.assign(Error(to),{cause:{code:'ETIMEDOUT'}});}};
  });
  await assert.rejects(send(alert),error=>error.reason==='timeout'&&!error.preflight);
  assert.deepEqual(calls,['GET','GET','POST']);
  status=401;
  await assert.rejects(send(alert),{code:'AUTH',preflight:true});
  status=429;
  await assert.rejects(send(alert),{code:'QUOTA',preflight:true});
  assert.deepEqual(calls,['GET','GET','POST','GET','GET']);
});

test('anonymous sessions, pending addresses, invalid recipients and depleted quotas cannot publish',async t=>{
  const send=ntfySender({},{NEST_NTFY_TOKEN:token});
  let info;
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json(info));
  for(const [fields,code] of [
    [{username:'*'},'AUTH'],[{role:'anonymous'},'AUTH'],[{username:null},'TEMPORARY'],
    [{emails:undefined},'UNVERIFIED'],[{emails:[to]},'UNVERIFIED'],
    [{emails:[{address:to,pending:true}]},'UNVERIFIED'],[{emails:[{address:to,verified:false}]},'UNVERIFIED'],
    [{emails:[{address:to.toUpperCase()}]},'UNVERIFIED'],[{emails:[{address:'another@example.test'}]},'UNVERIFIED'],
    [{stats:{emails_remaining:0}},'QUOTA'],[{stats:{messages_remaining:0}},'QUOTA']
  ]){
    info={...account,...fields};
    await assert.rejects(send(alert),{code});
  }
  const before=mock.mock.callCount();
  for(const address of ['yes','',null,to+'\r\n',to+',other@example.test']){
    await assert.rejects(send({...alert,to:address}),{code:'UNVERIFIED'});
  }
  await assert.rejects(ntfySender({ntfy_token:'bad\ntoken'})(alert),{code:'AUTH'});
  assert.equal(mock.mock.callCount(),before);
  for(const {arguments:[url,options]} of mock.mock.calls){
    assert.equal(url,'https://ntfy.sh/v1/account');
    assert.equal(options.headers.Authorization,'Bearer '+token);
  }
});

test('ntfy failures expose only controlled codes, including verification races and malformed responses',async t=>{
  const send=ntfySender({ntfy_token:token});
  let stage,reply;
  t.mock.method(globalThis,'fetch',async(url,options)=>options.method===stage?reply():Response.json(account));
  for(stage of ['GET','POST']){
    for(const [respond,code] of [
      [()=>new Response('private response',{status:401}),'AUTH'],
      [()=>new Response('private response',{status:403}),'AUTH'],
      [()=>new Response('private response',{status:429}),'QUOTA'],
      [()=>Response.json({code:40052,error:to},{status:400}),'UNVERIFIED'],
      [()=>Response.json({code:40053,error:to},{status:400}),'AUTH'],
      [()=>Response.json({error:token},{status:503}),'TEMPORARY'],
      [()=>new Response('<html>private response</html>'),'TEMPORARY'],
      [()=>Response.redirect('https://elsewhere.example.test/'),'TEMPORARY'],
      [()=>{throw new Error('network error '+token+' '+to);},'TEMPORARY'],
      [()=>Response.json({id:'demoMessage1',topic:'wrong-topic',event:'message'}),'TEMPORARY'],
    ]){
      reply=respond;
      await assert.rejects(send(alert),error=>{
        assert.equal(error.code,code);
        assert.equal(error.message,'ntfy '+code);
        assert.equal(error.cause,undefined);
        return true;
      });
    }
  }
});

test('checking an address never publishes, and only the account read retries with a fresh timeout',async t=>{
  const send=ntfySender({ntfy_token:token});
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    calls.push(request);
    if(calls.length===1)throw Object.assign(Error(to),{cause:{code:'ETIMEDOUT'}});
    if(request.method==='GET')return Response.json(account);
    throw Error('unconfirmed');
  });
  await send.check(to);
  assert.deepEqual(calls.map(c=>c.method),['GET','GET']);
  await assert.rejects(send(alert),error=>error.code==='TEMPORARY'&&!error.preflight);
  assert.deepEqual(calls.map(c=>c.method),['GET','GET','GET','POST']);
  assert.equal(new Set(calls.map(c=>c.signal)).size,4);
});

test('DNS, timeout and certificate failures occur before the message is submitted',async t=>{
  const send=ntfySender({ntfy_token:token});
  let errorCode;
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(options.method);
    throw Object.assign(Error(to+token),{cause:{code:errorCode}});
  });
  for(const [code,reason,count] of [['EAI_AGAIN','dns',2],['ETIMEDOUT','timeout',2],['CERT_HAS_EXPIRED','tls',1]]){
    errorCode=code;calls.length=0;
    await assert.rejects(send(alert),{code:'TEMPORARY',reason,preflight:true,message:'ntfy TEMPORARY'});
    assert.deepEqual(calls,Array(count).fill('GET'));
  }
});
