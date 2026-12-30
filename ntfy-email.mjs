import {randomBytes} from 'node:crypto';
import {Client} from 'undici';

const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium',hour12:false});
const failure=(code,reason)=>Object.assign(Error('ntfy '+code),{code,reason});
// On high-latency routes Node can abandon every working address after 250 ms.
// Keep this policy local to ntfy and reuse the verified connection for the POST.
const dispatcher=new Client('https://ntfy.sh',{autoSelectFamily:true,autoSelectFamilyAttemptTimeout:1500});

async function request(token,payload){
  let response,data;
  const signal=AbortSignal.timeout(payload?15000:10000);
  try{
    response=await fetch(payload?'https://ntfy.sh/':'https://ntfy.sh/v1/account',{
      method:payload?'POST':'GET',dispatcher,signal,redirect:'error',cache:'no-store',
      headers:{Authorization:'Bearer '+token,Accept:'application/json',
        ...(payload&&{'Content-Type':'application/json','X-Cache':'no','X-Firebase':'no'})},
      body:payload?JSON.stringify(payload):undefined
    });
    data=await response.json();
  }catch(error){
    // Keep a small diagnostic category, never the URL, headers or upstream error.
    if(!response||(response.ok&&!(error instanceof SyntaxError))){
      const code=error?.cause?.code??error?.code;
      const reason=signal.aborted||['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT'].includes(code)?'timeout':
        ['EAI_AGAIN','ENOTFOUND'].includes(code)?'dns':
        /^(CERT_|ERR_TLS_|UNABLE_TO_VERIFY_)/.test(code)?'tls':'connection';
      throw failure('TEMPORARY',reason);
    }
  }
  if(response?.status===429)throw failure('QUOTA');
  if([401,403].includes(response?.status)||data?.code===40053)throw failure('AUTH');
  if(data?.code===40052)throw failure('UNVERIFIED');
  if(!response.ok||!data||typeof data!=='object'||Array.isArray(data)||data.error)
    throw failure('TEMPORARY',response.status>=500?'upstream':'response');
  return data;
}

export function ntfySender(options={},env=process.env){
  const token=(options.ntfy_token||env.NEST_NTFY_TOKEN||'').trim();
  if(!token)return null;
  async function check(to){
    if(!/^[A-Za-z0-9._-]+$/.test(token))throw failure('AUTH');
    if(typeof to!=='string'||!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to))throw failure('UNVERIFIED');
    let account;
    try{
      account=await request(token);
    }catch(error){
      // Only a read may be repeated here. Never retry a test submission.
      if(!['dns','timeout','connection','upstream'].includes(error.reason))throw error;
      account=await request(token);
    }
    if(account.role==='anonymous'||account.username==='*')throw failure('AUTH');
    if(typeof account.username!=='string'||!account.username)throw failure('TEMPORARY');
    // ntfy omits pending for verified addresses and matches literal addresses exactly.
    if(!Array.isArray(account.emails)||!account.emails.some(entry=>entry?.address===to&&
        (entry.pending===undefined||entry.pending===false)&&entry.verified!==false))throw failure('UNVERIFIED');
    if(account.stats?.emails_remaining===0||account.stats?.messages_remaining===0)throw failure('QUOTA');
  }

  async function send({to,subject,time=Date.now()}){
    try{await check(to)}catch(error){error.preflight=true;throw error}
    // Free topics are public. Use a fresh topic and never forward device names or the SMTP body.
    const topic=randomBytes(24).toString('hex');
    const test=subject==='【栖家告警测试】邮件通道验证';
    const title=test?'【栖家告警测试】邮件通道验证':'【栖家告警】设备需要关注';
    const text=test?'这是一封栖家测试邮件，用于确认您能收到提醒。':'设备出现异常，请打开栖家，在「总览 → 需要关注」查看。';
    const message=text+'\n'+(test?'测试':'告警')+'时间（北京时间） '+clock.format(time);
    const result=await request(token,{topic,email:to,title,message});
    // ntfy accepts the request before forwarding it to its email provider.
    if(result.event!=='message'||result.topic!==topic||typeof result.id!=='string'||!result.id.trim())
      throw failure('TEMPORARY');
  }
  send.provider='ntfy';
  send.check=check;
  return send;
}
