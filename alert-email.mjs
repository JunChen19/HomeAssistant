import {createInterface} from 'node:readline';

// Home Assistant JSON-encodes the string input and appends a newline.
// The action has no recipient, message or user parameters.
export function listenForMailTest(input,sendTest,report,check){
  return createInterface({input}).on('line',line=>{
    const action=line.trim()==='"test_alert_email"'?sendTest:line.trim()==='"check_alert_email"'?check:null;
    if(!action)return;
    action().then(result=>report(result.message),err=>report(err.status?err.message:'无法完成邮件检查。'));
  });
}

function mailError(error,preflight){
  if(error?.code==='AUTH')return 'ntfy 授权无效，请检查家庭服务器上的访问令牌。';
  if(error?.code==='UNVERIFIED')return '请先在 ntfy 账号中验证这个收件邮箱。';
  if(error?.code==='QUOTA')return 'ntfy 发送额度已用完，请稍后再试。';
  if(!preflight)return '未能确认邮件服务受理，请检查收件箱和发件配置。';
  const reason=new Map([
    ['timeout','连接超时'],['dns','域名解析失败'],['tls','证书校验失败'],
    ['connection','连接失败'],['upstream','服务暂不可用']
  ]).get(error?.reason)||'服务响应异常';
  return 'ntfy 账号检查未通过，'+reason+'。未提交邮件。';
}

// A single bare mailbox. Never pass a display name, address list or control
// characters to the SMTP envelope parser.
function mailbox(value){
  if(typeof value!=='string'||value.length>254||/[\s\x00-\x1f\x7f]/.test(value))return false;
  const [local,domain,...extra]=value.split('@');
  if(extra.length||!domain||!local||local.length>64||local.startsWith('.')||local.endsWith('.')||
     local.includes('..')||!/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local))return false;
  const labels=domain.split('.');
  return labels.length>1&&labels.every(part=>/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part))
    && !/^\d+$/.test(labels.at(-1));
}

export async function smtpSender(options,env=process.env){
  const host=(options.smtp_host||env.NEST_SMTP_HOST||'').trim();
  const port=Number(options.smtp_port||env.NEST_SMTP_PORT||465);
  const user=(options.smtp_user||env.NEST_SMTP_USER||'').trim();
  const pass=options.smtp_password||env.NEST_SMTP_PASSWORD;
  const from=(options.smtp_from||env.NEST_SMTP_FROM||user).trim();
  if(!host||!user||!pass||!mailbox(from)||!Number.isInteger(port)||port<1||port>65535)return null;
  const {createTransport}=await import('nodemailer');
  const transport=createTransport({
    host,port,secure:port===465,requireTLS:true,auth:{user,pass},name:'nesthub.local',
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,
    disableFileAccess:true,disableUrlAccess:true
  });
  return message=>transport.sendMail({...message,from:{name:'栖家',address:from}});
}

const retryDelays=[60000,300000,1800000];
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium',hour12:false});
function notification(row,to){
  const title=row.title.replace(/[\x00-\x1f\x7f]/g,' ').trim();
  return {to,subject:'【栖家告警】'+title,
    text:[title,'告警时间（北京时间） '+clock.format(row.time),'',row.message,
      '请打开栖家，在「总览 → 需要关注」查看当前状态。','',
      '如需更改收件邮箱或停收提醒，请前往「设置 → 设备告警邮件」。'].join('\n')};
}

export function createAlertEmail(db,{encrypt,decrypt,send,isActive=()=>true,now=Date.now}){
  db.exec(`CREATE TABLE IF NOT EXISTS alert_email(
    uid INTEGER PRIMARY KEY REFERENCES users ON DELETE CASCADE, address TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS alert_email_jobs(
    event INTEGER PRIMARY KEY REFERENCES events ON DELETE CASCADE,
    uid INTEGER NOT NULL REFERENCES alert_email ON DELETE CASCADE,
    attempts INTEGER NOT NULL DEFAULT 0, due INTEGER, status TEXT NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS alert_email_tests(
    uid INTEGER PRIMARY KEY REFERENCES users ON DELETE CASCADE, requested INTEGER NOT NULL
  );`);
  const ntfy=send?.provider==='ntfy';
  const claimTest=db.prepare(`INSERT INTO alert_email_tests(uid,requested) VALUES(?,?)
    ON CONFLICT(uid) DO UPDATE SET requested=excluded.requested
    WHERE requested<=excluded.requested-60000`);
  const read=db.prepare(`SELECT address,status,updated FROM alert_email a LEFT JOIN alert_email_jobs j ON j.uid=a.uid
    WHERE a.uid=? ORDER BY j.event DESC LIMIT 1`);
  const remove=db.prepare('DELETE FROM alert_email WHERE uid=?');
  const insert=db.prepare('INSERT INTO alert_email(uid,address) VALUES(?,?)');
  const enqueue=db.prepare(`INSERT INTO alert_email_jobs(event,uid,due,status,updated)
    SELECT e.id,a.uid,?,'pending',? FROM events e JOIN alert_email a ON a.uid=e.uid WHERE e.id=? AND e.kind='alarm'`);
  const recovered=db.prepare(`DELETE FROM alert_email_jobs WHERE uid=? AND status='pending'
    AND event IN (SELECT id FROM events WHERE uid=? AND rule=?)`);
  const discard=db.prepare('DELETE FROM alert_email_jobs WHERE event=?');
  const next=db.prepare(`SELECT j.event,j.uid,j.attempts,a.address,e.rule,e.title,e.message,e.time
    FROM alert_email_jobs j JOIN events e ON e.id=j.event JOIN alert_email a ON a.uid=j.uid
    WHERE j.due<=? ORDER BY j.due,j.event LIMIT 1`);
  const finish=db.prepare(`UPDATE alert_email_jobs SET status=?,updated=?,due=?,attempts=attempts+1 WHERE event=?`);
  const prune=db.prepare(`DELETE FROM alert_email_jobs WHERE uid=? AND due IS NULL
    AND event < (SELECT max(event) FROM alert_email_jobs WHERE uid=? AND due IS NULL)`);

  function settings(uid){
    const row=read.get(uid);
    return {email:row?decrypt(row.address):'',configured:Boolean(send),lastStatus:row?.status||'',lastAt:row?.updated??null,
      ...(send&&{canTest:true}),...(ntfy&&{provider:'ntfy'})};
  }
  function save(uid,value){
    const email=typeof value==='string'?value.trim():'';
    if(value!==''&&(!mailbox(email)||/[\r\n]/.test(value)))
      throw Object.assign(Error('请填写一个有效的收件邮箱。'),{status:400});
    const current=settings(uid);
    if(current.email===email)return current;
    // Drop unsent jobs when the recipient changes. Completion of an in-flight
    // SMTP request cannot change the new address's status or schedule a retry.
    db.exec('BEGIN');
    try{
      remove.run(uid);
      if(email)insert.run(uid,encrypt(email));
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return settings(uid);
  }

  let nextCheck=0;
  async function check(uid){
    const to=settings(uid).email;
    if(!to)throw Object.assign(Error('请先保存收件邮箱。'),{status:409});
    if(!ntfy)throw Object.assign(Error('请先配置 ntfy。'),{status:409});
    if(now()<nextCheck)throw Object.assign(Error('请等待 30 秒后再检查。'),{status:429});
    nextCheck=now()+30000;
    try{await send.check(to)}catch(error){
      throw Object.assign(Error(mailError(error,true)),{status:502});
    }
    return {message:'ntfy 账号和收件邮箱检查通过，未提交邮件。'};
  }

  // Both entry points use the saved address. Tests never create events,
  // consume the real alarm's retry budget or change its delivery status.
  async function sendTest(uid){
    const to=settings(uid).email;
    if(!to)throw Object.assign(Error('请先保存收件邮箱。'),{status:409});
    if(!send)throw Object.assign(Error('家庭服务器尚未配置发件服务。'),{status:409});
    const time=now();
    if(!claimTest.run(uid,time).changes)
      throw Object.assign(Error('同一账号每分钟只能试发一次，请稍后再试。'),{status:429});
    const subject='【栖家告警测试】邮件通道验证';
    try{
      await send(ntfy?{to,subject,time}:{to,subject,
        text:'这是一封栖家测试邮件，不代表设备异常，无需处理。\n测试时间（北京时间） '+clock.format(time)});
    }catch(error){
      throw Object.assign(Error(mailError(ntfy?error:null,ntfy&&error?.preflight)),{status:502});
    }
    return {message:(ntfy?'ntfy':'邮件服务')+' 已受理，请检查收件箱和垃圾邮件。'};
  }

  // Called in the same transaction as the event and the rule state change.
  function observe(uid,rule,kind,event){
    if(kind==='recovery'&&rule!=null)recovered.run(uid,uid,rule);
    if(send&&kind==='alarm'){
      const at=now();
      enqueue.run(at,at,event);
    }
  }
  let busy=false;
  async function flush(){
    if(!send||busy)return;
    busy=true;
    try{
      for(let row;(row=next.get(now()));){
        if(!isActive(row.uid,row.rule)){
          discard.run(row.event);
          continue;
        }
        let status='sent',due=null;
        if(now()-row.time>86400000)status='failed';
        else try{
          const to=decrypt(row.address);
          await send(ntfy?{to,subject:'【栖家告警】',time:row.time}:notification(row,to));
        }catch(error){
          const permanent=ntfy&&['UNVERIFIED','AUTH','QUOTA'].includes(error?.code);
          const delay=!permanent&&retryDelays[row.attempts];
          if(delay){status='pending';due=now()+delay;}
          else status='failed';
        }
        finish.run(status,now(),due,row.event);
        prune.run(row.uid,row.uid);
      }
    }finally{busy=false;}
  }
  return {settings,save,observe,flush,sendTest,check};
}
