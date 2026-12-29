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
  );`);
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
    return {email:row?decrypt(row.address):'',configured:Boolean(send),lastStatus:row?.status||'',lastAt:row?.updated??null};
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
          await send(notification(row,decrypt(row.address)));
        }catch{
          const delay=retryDelays[row.attempts];
          if(delay){status='pending';due=now()+delay;}
          else status='failed';
        }
        finish.run(status,now(),due,row.event);
        prune.run(row.uid,row.uid);
      }
    }finally{busy=false;}
  }
  return {settings,save,observe,flush};
}
