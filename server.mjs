import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash,createHmac,scrypt,timingSafeEqual,createCipheriv,createDecipheriv} from 'node:crypto';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {constants,existsSync,readFileSync,writeFileSync,mkdirSync,statSync,createReadStream} from 'node:fs';
import {access,lstat} from 'node:fs/promises';
import {dirname,resolve,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import './public/device-summary.js';
import {createHomeLayout} from './home-layout.mjs';
import {brandSources,discover,registrySnapshot} from './discovery.mjs';
import {controlRequest,isAvailable} from './controls.mjs';
import {listRoborockControls,roborockControlRequest} from './roborock.mjs';
import {createWasherHistory} from './washer-history.mjs';
import {createDeviceTasks} from './device-tasks.mjs';
import {batteryDayStart,createBatteryAlerts} from './battery-alerts.mjs';
import {createAlertEmail,listenForMailTest,smtpSender} from './alert-email.mjs';
import {ntfySender} from './ntfy-email.mjs';
import {neakasaControlRequest,neakasaMotionEntries,neakasaProfile} from './neakasa.mjs';
import {xiaomiIsInfraredTv,xiaomiRemoteRequest} from './xiaomi.mjs';
import {getXiaomiPlugUsage,getXiaomiPlugRecorderStatistics} from './xiaomi-plug-usage.mjs';
import {cameraLiveFrame,dayMs,dayOffset,feedingPlan,localDay,mealRequest,mealTimeline,petkitCameraProblem,petkitControlAvailable,PetkitStreamError,validDay} from './petkit.mjs';
import {createPetkitLive,petkitLiveCookie,petkitLivePath} from './petkit-live.mjs';
import {createPetkitAlbum,petkitThumbnail,servePetkitAsset} from './petkit-album.mjs';
import {createPetkitAutoHighlights} from './petkit-auto-highlights.mjs';
import {chooseVoiceAction,validateDeepSeekKey} from './voice-deepseek.mjs';
import {guardedAction,localBatch,petCare} from './voice-actions.mjs';
import {guideVoice,pageVoice,voiceSummary} from './voice-guide.mjs';
import {miVoice} from './voice-mi.mjs';
import {petVoice,nextMealReply} from './voice-pets.mjs';
import {rockVoice} from './voice-rock.mjs';
import {handleFeed} from './voice-feed.mjs';
import {planDialog} from './voice-dialog.mjs';
import {localVoice,readVoiceTarget,voiceAliasMatches,voiceDevice,voiceTargets,voiceValue} from './voice.mjs';
import {createVoiceLearning,currentVoiceTarget,restrictedVoiceRequest,unsupportedDevice,voiceScope,targetIdentity} from './voice-learning.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const data=resolve(process.env.DATA_DIR||resolve(root,'data'));
mkdirSync(data,{recursive:true,mode:0o700});
const keyPath=resolve(data,'master.key'), dbPath=resolve(data,'nesthub.sqlite');
if(!existsSync(keyPath)){
  if(existsSync(dbPath))throw Error('缺少 master.key，请从同一份备份恢复。');
  writeFileSync(keyPath,randomBytes(32),{mode:0o600,flag:'wx'});
}
const key=readFileSync(keyPath), db=new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT UNIQUE, salt TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid INTEGER REFERENCES users, until INTEGER);
CREATE TABLE IF NOT EXISTS bridge(uid INTEGER PRIMARY KEY REFERENCES users, url TEXT, secret TEXT, last_ok INTEGER DEFAULT 0, error TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS voice_requests(id TEXT PRIMARY KEY, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS voice_settings(uid INTEGER PRIMARY KEY REFERENCES users, devices TEXT NOT NULL, secret TEXT);
CREATE TABLE IF NOT EXISTS devices(id INTEGER PRIMARY KEY, uid INTEGER REFERENCES users, name TEXT, brand TEXT, image TEXT);
CREATE TABLE IF NOT EXISTS hidden_devices(device INTEGER PRIMARY KEY REFERENCES devices ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS device_names(device INTEGER PRIMARY KEY REFERENCES devices ON DELETE CASCADE, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rules(id INTEGER PRIMARY KEY, uid INTEGER REFERENCES users, device INTEGER REFERENCES devices, label TEXT, entity TEXT, bad TEXT, good TEXT, state TEXT DEFAULT '', active INTEGER DEFAULT 0, available INTEGER DEFAULT 0, seen INTEGER DEFAULT 0, UNIQUE(device,entity));
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER REFERENCES users, rule INTEGER, kind TEXT, title TEXT, message TEXT, time INTEGER);
CREATE INDEX IF NOT EXISTS event_user ON events(uid,id);`);
const washerHistory=createWasherHistory(db);
const deviceTasks=createDeviceTasks(db);
const voiceLearning=createVoiceLearning(db);
const query=(q,...args)=>db.prepare(q).all(...args);
const one=(q,...args)=>db.prepare(q).get(...args);
const run=(q,...args)=>db.prepare(q).run(...args);
const derive=promisify(scrypt), now=Date.now;
db.exec(`
CREATE TABLE IF NOT EXISTS discovered(
  uid INTEGER REFERENCES users, device INTEGER PRIMARY KEY REFERENCES devices,
  source_key TEXT, source TEXT, listed INTEGER, snapshot TEXT,
  UNIQUE(uid,source_key)
);
CREATE TABLE IF NOT EXISTS auto_rules(rule INTEGER PRIMARY KEY REFERENCES rules ON DELETE CASCADE, signal_key TEXT);
CREATE TABLE IF NOT EXISTS discovery_state(
  uid INTEGER PRIMARY KEY REFERENCES users, sources TEXT, checked INTEGER, error TEXT
);
CREATE TABLE IF NOT EXISTS petkit_care(device INTEGER REFERENCES devices, kind TEXT, time INTEGER, PRIMARY KEY(device,kind));
CREATE TABLE IF NOT EXISTS petkit_daily(device INTEGER REFERENCES devices, day TEXT, count INTEGER, PRIMARY KEY(device,day));
CREATE TABLE IF NOT EXISTS petkit_feed_requests(device INTEGER REFERENCES devices, nonce TEXT, time INTEGER, PRIMARY KEY(device,nonce));
CREATE TABLE IF NOT EXISTS petkit_skips(device INTEGER REFERENCES devices, at INTEGER, meal TEXT, state TEXT, retry INTEGER,
  PRIMARY KEY(device,at));
`);
const batteryAlerts=createBatteryAlerts(db,event);
const digest=x=>createHash('sha256').update(x).digest('hex');
function fail(status,message){throw Object.assign(new Error(message),{status});}
function str(v,max=120){return typeof v==='string'&&v.trim().length>0&&v.length<=max;}
const addon=process.env.NEST_HA_APP==='1';
const options=addon?JSON.parse(readFileSync('/data/options.json','utf8')):{};
const alertEmail=createAlertEmail(db,{encrypt,decrypt,send:ntfySender(options)??await smtpSender(options),
  isActive:(uid,rule)=>rule<0?
    one('SELECT 1 FROM battery_alerts WHERE device=? AND opened IS NOT NULL',-rule):
    one(`SELECT 1 FROM rules r LEFT JOIN discovered d ON d.device=r.device
      WHERE r.uid=? AND r.id=? AND r.active=1 AND coalesce(d.listed,1)=1`,uid,rule)
});
function deliverAlerts(){
  alertEmail.flush().catch(()=>console.error('Unable to process alert email queue.'));
}
const username=options.username||process.env.NEST_USER||'admin', pass=options.initial_password||process.env.NEST_PASSWORD;
if(!one('SELECT id FROM users WHERE name=?',username)){
  if(!str(username,64)||!str(pass,200)||pass.length<10)throw Error('首次启动请设置 NEST_USER、NEST_PASSWORD（至少 10 位）。');
  const salt=randomBytes(16).toString('hex'),hash=(await derive(pass,salt,64)).toString('hex');
  run('INSERT INTO users(name,salt,hash) VALUES(?,?,?)',username,salt,hash);
}
const layouts=createHomeLayout(db,process.env.NEST_HOME_PLAN_FILE||
  (addon?'/local_apps/nesthub_monitor/home.json':null),one('SELECT id FROM users WHERE name=?',username).id);
function encrypt(value){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([c.update(value,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),bytes]).toString('base64');}
function decrypt(value){const b=Buffer.from(value,'base64'),c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));c.setAuthTag(b.subarray(12,28));return Buffer.concat([c.update(b.subarray(28)),c.final()]).toString();}
if(addon){
  if(!process.env.SUPERVISOR_TOKEN)throw Error('缺少 Home Assistant 服务授权。');
  const uid=one('SELECT id FROM users WHERE name=?',username).id;
  run('INSERT OR IGNORE INTO bridge(uid,url,secret) VALUES(?,?,?)',uid,'http://supervisor/core','supervisor');
  listenForMailTest(process.stdin,()=>alertEmail.sendTest(uid),
    message=>console.log('NestHub mail test:',message),()=>alertEmail.check(uid));
}
function bridgeToken(row){return row.secret==='supervisor'&&addon?process.env.SUPERVISOR_TOKEN:decrypt(row.secret);}
function haFetch(url,token,path,payload,timeout=8000){
  return fetch(url+path,{
    method:payload===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,...(payload===undefined?{}:{'Content-Type':'application/json'})},
    body:payload===undefined?undefined:JSON.stringify(payload),
    redirect:'error',signal:AbortSignal.timeout(timeout),
  });
}
async function states(url,token){
  let res;try{res=await haFetch(url,token,'/api/states');}catch{fail(502,'无法连接 Home Assistant，请检查地址和网络。');}
  if(!res.ok)fail(502,res.status===401?'Home Assistant 授权失效，请更新令牌。':'Home Assistant 返回 HTTP '+res.status);
  const list=await res.json();if(!Array.isArray(list))fail(502,'Home Assistant 数据格式无效。');
  return list;
}
const waiters=new Map(),busy=new Map();
const snapshots=new Map();
const controlling=new Set();
const plugStatistics=new Map();

function plugCalendarDay(at,timeZone){
  try{return new Intl.DateTimeFormat('en-CA',{timeZone,dateStyle:'short'}).format(at);}
  catch{return localDay(at);}
}

function plugUsageView(id,plug,timeZone,stale){
  if(!plug)return undefined;
  const cached=plugStatistics.get(id);
  const signature=JSON.stringify([plug.model,plug.switch,plug.power,plug.energy,timeZone]);
  const stats=cached?.signature===signature&&cached.day===plugCalendarDay(now(),timeZone)?cached.value:null;
  return {...stats,currentPowerW:stale?null:plug.powerW};
}

function updatePlugStatistics(uid,b,states,timeZone,at,readHistory,isCurrent){
  const rows=query(`SELECT device id,json_extract(snapshot,'$.xiaomi.plug') plug FROM discovered
    WHERE uid=? AND listed=1 AND source='xiaomi_home' AND json_type(snapshot,'$.xiaomi.plug')='object'`,uid);
  const listed=new Set(rows.map(row=>row.id));
  for(const [id,entry] of plugStatistics)if(entry.uid===uid&&!listed.has(id))plugStatistics.delete(id);
  const day=plugCalendarDay(at,timeZone);
  const token=bridgeToken(b);
  for(const {id,plug} of rows){
    const {model,switch:mainSwitch,power,energy}=JSON.parse(plug);
    if(!mainSwitch&&!power&&!energy)continue;
    const switchState=states.get(mainSwitch);
    const transition=switchState?.last_changed??switchState?.state;
    const signature=JSON.stringify([model,mainSwitch,power,energy,timeZone]);
    const prior=plugStatistics.get(id);
    const same=prior?.signature===signature&&prior.secret===b.secret&&prior.day===day;
    if(same&&(prior.pending||prior.transition===transition&&at-prior.at<5*60000))continue;
    const entry={uid,signature,secret:b.secret,day,at,transition,pending:true,value:same?prior.value:null};
    plugStatistics.set(id,entry);
    void getXiaomiPlugUsage({
      entities:{power:states.get(power),energy:states.get(energy),switch:switchState},model,timeZone,now:at,
      getHistory:({entityIds,start,end})=>{
        const parameters=new URLSearchParams({filter_entity_id:entityIds.join(','),end_time:end,
          minimal_response:'1',no_attributes:'1',significant_changes_only:'0'});
        return readHistory('/api/history/period/'+start+'?'+parameters);
      },
      getStatistics:({statisticId,start,end})=>getXiaomiPlugRecorderStatistics({
        url:b.url,token,supervisor:b.secret==='supervisor'&&addon,statisticId,start,end,
      }),
    }).then(value=>{
      if(isCurrent()&&plugStatistics.get(id)===entry)entry.value=value;
    }).catch(error=>console.error('Plug statistics failed:',error.name)).finally(()=>{entry.pending=false;});
  }
}
const albumSource=process.env.PETKIT_MEDIA_DIR?resolve(process.env.PETKIT_MEDIA_DIR):addon?'/media':'';
const album=createPetkitAlbum(db,{root:resolve(data,'petkit-album'),source:albumSource,deviceRows:()=>
  query(`SELECT s.uid,s.device,b.secret,json_extract(s.snapshot,'$.petkit.mediaId') mediaId
    FROM discovered s LEFT JOIN bridge b ON b.uid=s.uid
    WHERE json_extract(s.snapshot,'$.petkit.kind')='feeder' AND (s.listed=1 OR EXISTS(SELECT 1 FROM petkit_media m WHERE m.device=s.device))`)
    .map(({secret,...row})=>({...row,mediaId:!addon||secret==='supervisor'?row.mediaId:null}))});
function scanAlbum(){return album.refresh().catch(e=>console.error('Petkit archive failed:',e.name));}
setInterval(scanAlbum,2*60000).unref();
setTimeout(scanAlbum,10000).unref();
const discoveryInterval=Math.max(1000,Number(process.env.DISCOVERY_MS)||60000);
function wake(uid){for(const fn of waiters.get(uid)||[])fn();}
function event(uid,rule,kind,title,message,time=now()){
  const {lastInsertRowid}=run('INSERT INTO events(uid,rule,kind,title,message,time) VALUES(?,?,?,?,?,?)',uid,rule,kind,title,message,time);
  alertEmail.observe(uid,rule,kind,lastInsertRowid);
}
function syncDevices(uid,result,states,checked){
  const washers=[];
  const previous=new Map(query(`SELECT device,source_key,source,listed,snapshot,json_extract(snapshot,'$.registry') AS registered
    FROM discovered WHERE uid=?`,uid).map(row=>[row.source_key,row]));
  const keys=new Set(result.devices.map(device=>device.key));
  for(const saved of previous.values()){
    if(saved.listed&&!keys.has(saved.source_key)&&(!result.preserveXiaomi||saved.source!=='xiaomi_home'||saved.registered===1))
      run('UPDATE discovered SET listed=0 WHERE device=?',saved.device);
  }
  for(const {rules,tasks=[],...device} of result.devices){
    const brand=brandSources.find(s=>s.id===device.source).name;
    const saved=previous.get(device.key);
    const id=saved?.device??run('INSERT INTO devices(uid,name,brand,image) VALUES(?,?,?,?)',uid,device.name,brand,device.image).lastInsertRowid;
    if(device.petkit?.kind==='feeder'&&!device.petkit.mediaId&&saved)
      device.petkit.mediaId=JSON.parse(saved.snapshot).petkit?.mediaId||null;
    if(device.petkit?.kind==='fountain'&&Number.isSafeInteger(device.petkit.drinkCount)){
      const day=localDay();
      run(`INSERT INTO petkit_daily VALUES(?,?,?) ON CONFLICT(device,day) DO UPDATE SET count=excluded.count`,id,day,device.petkit.drinkCount);
      run('DELETE FROM petkit_daily WHERE device=? AND day<?',id,localDay(now()-30*dayMs));
    }
    const encoded=JSON.stringify(device);
    if(saved?.snapshot!==encoded)run('UPDATE devices SET name=?,brand=?,image=? WHERE id=? AND (name!=? OR brand!=? OR image!=?)',
      device.name,brand,device.image,id,device.name,brand,device.image);
    if(!saved?.listed||saved.snapshot!==encoded)
      run(`INSERT INTO discovered VALUES(?,?,?,?,1,?) ON CONFLICT(device) DO UPDATE SET listed=1,snapshot=excluded.snapshot`,
        uid,id,device.key,device.source,encoded);
    if(device.washer)washers.push({id,entities:device.washer});
    deviceTasks.observe(uid,id,device.name,tasks,states,checked);
    const desired=new Set();
    for(const r of rules){
      const automatic=one('SELECT r.id FROM rules r JOIN auto_rules a ON a.rule=r.id WHERE r.device=? AND a.signal_key=?',id,r.key);
      const matching=one('SELECT id FROM rules WHERE uid=? AND entity=? AND device=?',uid,r.entity,id);
      if(automatic&&matching&&matching.id!==automatic.id){
        desired.add(matching.id);
        continue;
      }
      const prior=one(`SELECT r.id FROM rules r WHERE r.uid=? AND r.entity=? AND
        NOT EXISTS(SELECT 1 FROM discovered d WHERE d.device=r.device) ORDER BY r.id LIMIT 1`,uid,r.entity);
      if(!automatic&&(matching||prior)){
        if(!matching)run('UPDATE rules SET device=? WHERE id=?',id,prior.id);
        continue;
      }
      const rid=automatic?.id??run(
        'INSERT INTO rules(uid,device,label,entity,bad,good) VALUES(?,?,?,?,?,?)',uid,id,r.label,r.entity,r.bad,r.good
      ).lastInsertRowid;
      if(automatic){
        run('UPDATE rules SET label=?,entity=?,bad=?,good=? WHERE id=?',r.label,r.entity,r.bad,r.good,rid);
      }
      run('INSERT OR IGNORE INTO auto_rules VALUES(?,?)',rid,r.key);
      desired.add(rid);
    }
    for(const {id:rid} of query('SELECT r.id FROM rules r JOIN auto_rules a ON a.rule=r.id WHERE r.device=?',id)){
      if(!desired.has(rid))run('DELETE FROM rules WHERE id=?',rid);
    }
  }
  return washers;
}
function syncState(uid,items,checked,error){
  run(`INSERT INTO discovery_state VALUES(?,?,?,?) ON CONFLICT(uid)
    DO UPDATE SET sources=excluded.sources,checked=excluded.checked,error=excluded.error`,uid,JSON.stringify(items),checked,error);
}
async function poll(uid,force=false){
  if(busy.has(uid))return busy.get(uid);
  const work=(async()=>{
    const b=one('SELECT * FROM bridge WHERE uid=?',uid);if(!b)return;
    let list;
    try{list=await states(b.url,bridgeToken(b));}catch(e){
      const current=one('SELECT secret FROM bridge WHERE uid=?',uid);if(current?.secret!==b.secret)return;
      const msg=e.status?e.message:'数据源响应异常';
      db.exec('BEGIN');try{
        if(!b.error)event(uid,null,'offline','家庭数据源连接中断','设备状态暂时无法确认，请检查 NAS 与 Home Assistant。');
        run('UPDATE bridge SET error=? WHERE uid=?',msg,uid);run('UPDATE rules SET available=0 WHERE uid=?',uid);
        batteryAlerts.pause(uid);
        db.exec('COMMIT');
      }catch(err){db.exec('ROLLBACK');throw err;}wake(uid);return;
    }
    if(one('SELECT secret FROM bridge WHERE uid=?',uid)?.secret!==b.secret)return;
    const map=new Map(list.map(e=>[e.entity_id,e]));
    const checked=now();
    const previousSnapshot=snapshots.get(uid);
    const paused=new Set();
    let snapshot=previousSnapshot, discoveryError='',washers=[];
    if(force||!snapshot||snapshot.checked<now()-discoveryInterval||snapshot.secret!==b.secret){
      try{
        snapshot={registry:await registrySnapshot(b.url,bridgeToken(b),b.secret==='supervisor'&&addon),checked:now(),secret:b.secret};
        snapshots.set(uid,snapshot);
      }catch(e){discoveryError=e.message; snapshot=null;}
    }
    if(one('SELECT secret FROM bridge WHERE uid=?',uid)?.secret!==b.secret)return;
    db.exec('BEGIN');
    try{
      if(snapshot){
        const result=discover(snapshot.registry,map);
        for(const device of result.devices)for(const rule of device.rules)if(rule.paused)paused.add(rule.entity);
        washers=syncDevices(uid,result,map,checked);
        const continuous=!b.error&&b.last_ok>0&&checked>=b.last_ok&&checked-b.last_ok<=interval+30000;
        batteryAlerts.observe(uid,checked,continuous);
        syncState(uid,result.sources,snapshot.checked,'');
      }else if(discoveryError){
        batteryAlerts.pause(uid);
        const previous=one('SELECT * FROM discovery_state WHERE uid=?',uid);
        syncState(uid,previous?JSON.parse(previous.sources):[],previous?.checked||0,discoveryError);
        if(previousSnapshot?.secret===b.secret)
          washers=query(`SELECT device id,json_extract(snapshot,'$.washer') entities FROM discovered
            WHERE uid=? AND listed=1 AND source='roborock' AND json_type(snapshot,'$.washer')='object'`,uid)
            .map(({id,entities})=>({id,entities:JSON.parse(entities)}));
      }
      for(const {id,entities} of washers)washerHistory.observe(id,entities,map,checked);
      for(const r of query(`SELECT r.*,coalesce(n.name,d.name) AS name,dd.listed FROM rules r JOIN devices d ON d.id=r.device
        LEFT JOIN discovered dd ON dd.device=r.device LEFT JOIN device_names n ON n.device=d.id WHERE r.uid=?`,uid)){
        if(r.listed===0){run('UPDATE rules SET available=0 WHERE id=?',r.id);continue;}
        const item=map.get(r.entity), state=item?.state??'unavailable';
        const valid=!paused.has(r.entity)&&isAvailable(item)&&item.attributes?.restored!==true&&(!r.bad||state===r.bad||state===r.good);
        let active=r.active;
        if(valid&&r.bad){
          active=Number(state===r.bad);
          if(active!==r.active)event(uid,r.id,active?'alarm':'recovery',r.name+' · '+r.label,active?'需要处理，请检查设备。':'设备已恢复正常。');
        }
        run('UPDATE rules SET state=?,available=?,active=?,seen=? WHERE id=?',state,+valid,active,item?now():r.seen,r.id);
      }
      if(b.error)event(uid,null,'recovery','家庭数据源已恢复','设备监控已继续。');
      run("UPDATE bridge SET last_ok=?,error='' WHERE uid=?",now(),uid);db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}wake(uid);
    deliverAlerts();
    if(snapshot)startPetkitAutoHighlights();
    if(washers.length||snapshot){
      const current=()=>one('SELECT secret FROM bridge WHERE uid=?',uid)?.secret===b.secret;
      const readHistory=async path=>{
        let res;try{res=await haFetch(b.url,bridgeToken(b),path);}catch{return null;}
        if(!res.ok)return null;
        try{return await res.json();}catch{return null;}
      };
      for(const {id,entities} of washers)
        washerHistory.backfill(id,entities,readHistory,current,checked).catch(e=>console.error('Washer history import failed:',e.name));
      if(snapshot)updatePlugStatistics(uid,b,map,snapshot.registry.timeZone||'Asia/Shanghai',checked,readHistory,current);
    }
    return {map,secret:b.secret};
  })().finally(()=>busy.delete(uid));busy.set(uid,work);return work;
}
function trigger(uid){poll(uid).catch(e=>console.error('Monitor failed',e.name));}
const interval=Math.max(1000,Number(process.env.POLL_MS)||5000);
setInterval(deliverAlerts,15000).unref();
setInterval(()=>query('SELECT uid FROM bridge').forEach(b=>trigger(b.uid)),interval).unref();
query('SELECT uid FROM bridge').forEach(b=>trigger(b.uid));
const lastId=uid=>one('SELECT coalesce(max(id),0) id FROM events WHERE uid=?',uid).id;
const notificationEvents=(uid,cursor)=>query(`SELECT id,kind,title,message,time FROM events
  WHERE uid=? AND id>? AND kind<>'task_end' AND (kind<>'reminder' OR time>=?) ORDER BY id LIMIT 100`,uid,cursor,batteryDayStart(now()));
const limits=new Map();
setInterval(()=>{for(const [key,v] of limits)if(v.until<now())limits.delete(key);run('DELETE FROM sessions WHERE until<?',now());
  run('DELETE FROM petkit_feed_requests WHERE time<?',now()-dayMs);},60000).unref();
async function login(p,ip){
  if(!str(p.name,64)||!str(p.password,200))fail(400,'请输入账号和密码。');
  const limit=limits.get(ip);if(limit?.count>=12&&limit.until>now())fail(429,'登录尝试过多，请稍后再试。');
  const window=limit&&limit.until>now()?limit:{count:0,until:now()+60000};window.count++;limits.set(ip,window);
  const user=one('SELECT * FROM users WHERE name=?',p.name);
  const result=await derive(p.password,user?.salt||'nesthub-account-check',64);
  if(!user||!timingSafeEqual(result,Buffer.from(user.hash,'hex')))fail(401,'账号或密码错误。');
  limits.delete(ip);const token=randomBytes(32).toString('base64url');
  run('INSERT INTO sessions VALUES(?,?,?)',digest(token),user.id,now()+90*86400000);
  return {token,cursor:lastId(user.id),name:user.name};
}
async function body(req){
  if(!req.headers['content-type']?.startsWith('application/json'))fail(415,'请求格式无效。');
  let parts=[],n=0;for await(const b of req){n+=b.length;if(n>24000)fail(413,'内容过大。');parts.push(b);}
  try{const v=JSON.parse(Buffer.concat(parts));if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;}catch{fail(400,'无效 JSON。');}
}
const activeVoice=new Set(), savingVoice=new Set(), voiceFollowUps=new Map();
function displayDeviceName({name,customName,...row}){
  return {...row,name:customName??name,originalName:name,...(customName?{customName}:{})};
}
function voiceInventory(uid){
  const batteries=new Map(batteryAlerts.rules(uid,false).map(rule=>[rule.device,rule]));
  return query(`SELECT d.id,d.name,n.name AS customName,d.brand,s.source,s.source_key,s.snapshot
    FROM discovered s JOIN devices d ON d.id=s.device LEFT JOIN device_names n ON n.device=d.id
    WHERE s.uid=? AND s.listed=1 AND NOT EXISTS (SELECT 1 FROM hidden_devices h WHERE h.device=d.id)
    ORDER BY d.brand,coalesce(n.name,d.name),d.id`,uid)
    .map(row=>{
      const device={...voiceDevice(displayDeviceName(row)),sourceKey:row.source_key};
      device.batteryRule=batteries.get(device.id);
      if(device.petkit?.kind==='feeder'&&device.petkit.plan){
        const timeline=scheduledMeals(device.id,device.petkit.plan);
        device.reads.find(r=>r[0]==='next')[2]=nextMealReply({...device.petkit,timeline});
      }
      if(device.roborock?.kind==='washer')device.roborock.history={available:Boolean(device.washer)};
      if(device.xiaomi?.plug)
        device.xiaomi.plugUsage=plugUsageView(device.id,device.xiaomi.plug,snapshots.get(uid)?.registry.timeZone||'Asia/Shanghai',device.status!=='online');
      return device;
    });
}
function voiceDeviceStatuses(uid,ids){
  const allowed=new Set(ids);
  const current=home(uid);
  const checkedAt=now();
  return current.devices.filter(device=>allowed.has(device.id)&&!device.hidden).map(device=>{
    const rules=current.rules.filter(rule=>rule.device===device.id);
    const summary=globalThis.deviceSummary(device,rules,checkedAt);
    const alerts=rules.filter(rule=>rule.active);
    const alertDetails=alerts.flatMap(rule=>{
      if(!rule.available)return [rule.label+'（状态待确认）'];
      return summary.text.split(/，| · /).includes(rule.label)?[]:[rule.label];
    });
    return {device,...summary,attention:summary.attention||alerts.length>0,alertDetails};
  });
}
function voicePreferences(uid){
  const row=one('SELECT devices,secret FROM voice_settings WHERE uid=?',uid);
  return {devices:row?JSON.parse(row.devices):[],secret:row?.secret??null};
}
function authorizedVoiceDevices(uid){
  const {devices}=voicePreferences(uid);
  return voiceInventory(uid).filter(device=>devices.includes(device.id));
}
function voiceVocabulary(uid){
  const devices=authorizedVoiceDevices(uid);
  const targets=voiceTargets(devices);
  return voiceLearning.vocabulary(uid,devices,targets,voiceScope(targets));
}
function voiceSettings(uid){
  const {devices,secret}=voicePreferences(uid);
  const candidates=voiceInventory(uid).map(d=>({id:d.id,name:d.name,area:d.area,brand:d.brand,summary:voiceSummary(d)}));
  const available=new Set(candidates.map(candidate=>candidate.id));
  const habits=one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='voice_habits'")?
    one('SELECT count(*) AS n FROM voice_habits WHERE uid=?',uid).n:0;
  return {configured:Boolean(secret),habits,devices:devices.filter(id=>available.has(id)),candidates};
}
async function saveVoiceSettings(uid,{devices,apiKey}){
  if(!Array.isArray(devices)||devices.length>32||devices.some(id=>!Number.isSafeInteger(id)||id<=0))
    fail(400,'请选择最多 32 台语音设备。');
  if(apiKey!==undefined&&apiKey!==null&&(!str(apiKey,256)||!/^[a-zA-Z0-9._-]{8,256}$/.test(apiKey.trim())))
    fail(400,'请输入有效的 DeepSeek API Key。');
  if(savingVoice.has(uid))fail(409,'语音设置正在保存，请稍后再试。');
  savingVoice.add(uid);
  try{
    let {secret}=voicePreferences(uid);
    if(apiKey===null)secret=null;
    else if(typeof apiKey==='string'){
      const key=apiKey.trim();
      await validateDeepSeekKey(key);
      secret=encrypt(key);
    }
    const available=new Set(voiceInventory(uid).map(device=>device.id));
    if(devices.some(id=>!available.has(id)))fail(400,'设备清单已变化，请重新选择语音设备。');
    for(const [k,v] of voiceFollowUps)if(v.uid===uid)voiceFollowUps.delete(k);
    run(`INSERT INTO voice_settings VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE
      SET devices=excluded.devices,secret=excluded.secret`,uid,JSON.stringify([...new Set(devices)]),secret);
    return voiceSettings(uid);
  }finally{savingVoice.delete(uid);}
}

async function voiceCommand(res,uid,sessionHash,{text,followUp,conversationId='',requestId,alternatives=[],canOpenPetkitApp}){
  if(![conversationId,requestId??''].every(id=>typeof id==='string'&&/^[a-zA-Z0-9_.:-]{0,100}$/.test(id))||
     !Array.isArray(alternatives)||alternatives.length>10||alternatives.some(item=>!str(item,240)))
    fail(400,'对话标识或候选文本无效。');
  const turnKey=sessionHash+'/'+conversationId;
  requestId ||= randomBytes(16).toString('hex');
  if(!str(text,240)||followUp!==undefined&&typeof followUp!=='boolean')fail(400,'请输入一条简短的中文指令。');
  text=[text,...alternatives].some(value=>/[@＠]|艾特/u.test(value))?'邮箱地址已隐藏':text.trim();
  if(activeVoice.has(uid))fail(409,'语音助手正在处理另一条指令，请稍后再试。');
  // Persist only a digest. A lost response must not replay a relative adjustment or batch.
  run('DELETE FROM voice_requests WHERE created<?',now()-86400000);
  if(!run('INSERT OR IGNORE INTO voice_requests VALUES(?,?)',digest(uid+'/'+requestId),now()).changes)
    return {text,reply:'此请求近期已提交，已处理重复请求，没有再次执行。请查看设备状态。',followUp:false};
  const controller=new AbortController();
  const abort=()=>controller.abort();
  res.once('close',abort);
  activeVoice.add(uid);
  try{
    const {secret}=voicePreferences(uid);
    await poll(uid);
    const refreshDevices=()=>authorizedVoiceDevices(uid);
    const devices=refreshDevices();
    const targets=voiceTargets(devices);
    const scope=voiceScope(targets);

    const nowTime=now();
    for(const [key,value] of voiceFollowUps){if(value.until<=nowTime)voiceFollowUps.delete(key);}
    const last=(conversationId||followUp)?voiceFollowUps.get(turnKey):null;
    voiceFollowUps.delete(turnKey);
    const prior=last?.scope===scope?last:null;
    if(prior?.state?.identity){
      const target=targets.find(t=>targetIdentity(t)===prior.state.identity);
      prior.state.targetId=target?.id;
    }
    const previous=prior?.history;
    const remember=(state,history,ttl=120000)=>{
      if(voiceFollowUps.size>=512)voiceFollowUps.delete(voiceFollowUps.keys().next().value);
      voiceFollowUps.set(turnKey,{uid,state,history,scope,until:now()+ttl});
    };
    const respond=plan=>{
      const {state,...result}=plan;
      if(state)remember(state,undefined,followUp?60000:120000);
      return {text,followUp:false,...result};
    };
    const guide=guideVoice({text,devices,previous:prior?.state});
    if(guide)return respond(guide);
    // Exempt only the literal washer option or readout, never a surrounding
    // negation, condition or scheduled command. Keep it out of model fallback.
    const washerLabel=/(?:定时烘干|预约启动倒计时)/u;
    const restricted=value=>restrictedVoiceRequest(value.replace(washerLabel,''));
    const washerTerm=washerLabel.test(text);
    if(alternatives.some(value=>restricted(value)||/取消|算了|否认|不(?:好|行|要|是|同意|确认|执行|用|跳|打开|看|去|进入)|别(?:给|喂|开|关|动|清|跳|看|去|进入)/.test(value)))
      return {text,reply:'候选说法中有否定或取消的意思，没有执行。请重新说明。',followUp:false};
    if(/^(?:算了|取消|不用了|算啦|先不|不确认|取消操作)[。！! ]*$/u.test(text))
      return {text,reply:'已取消待处理的请求。',followUp:false};
    const page=pageVoice({text,devices,previous:prior?.state,canOpenPetkitApp:canOpenPetkitApp===true,
      autoHighlightsFor:device=>voiceAutoHighlights(uid,device)});
    if(page)return respond(page);
    if(!targets.length)return {text,reply:'请先在栖家设置中选择语音设备。',followUp:false};
    if(/^\d+ · /.test(text)&&!prior?.state?.pick&&!prior?.state?.petPick&&!prior?.state?.rockPick)return {text,reply:'请重新选择设备。',followUp:false};
    if((restricted(text)&&!/^别扫了[。！! ]*$/.test(text))||/别给|别喂|别出粮|不要|暂不|先不|稍后|晚点|分钟后|小时后|今晚再|等会|假设|要是/.test(text))
      return {text,reply:'没有执行操作。请直接说出现在要查询或控制的设备。',followUp:false};
    if(controller.signal.aborted)return;
    try{currentCatalog(uid);}catch{
      return {text,reply:'家庭设备状态暂时无法确认，请检查连接后再试。',followUp:false};
    }
    if(/^(?:请|帮我)?(?:查一下|看看|查询)?(?:家里|全屋)?(?:有哪些设备电量低|哪些设备电量低|哪些设备需要充电|低电量告警|电池告警)[？?。！!]*$/.test(text)){
      const rows=devices.filter(d=>d.batteryAlert||d.batteryRule);
      const alerts=rows.filter(d=>d.batteryRule?.active).map(d=>d.name+
        (!d.batteryRule.available?'（状态待确认）':d.batteryRule.battery.charging?'（充电中）':''));
      const unknown=rows.filter(d=>d.status!=='online'||!d.batteryRule?.available);
      return respond({reply:!rows.length?'已授权设备没有可用的电池信息。':
        (alerts.length?'低电量告警有'+alerts.join('、')+'。':'当前没有已触发的低电量告警。')+
        (unknown.length?'另有设备电量未知，请检查设备页面。':'')});
    }
    const ids=devices.map(device=>device.id);
    const statuses=()=>voiceDeviceStatuses(uid,ids);
    const recentTasks=()=>deviceTasks.recent(uid,ids,now()-dayMs);
    const statusQuery=localVoice(text,targets.filter(target=>target.handle.read==='status'));
    const ctx={statuses,recentTasks,uid,text,alternatives,requestId,devices,targets,previous:prior?.state,db,run,one,refreshDevices,
      signal:controller.signal,feedAction:(device,p)=>petkitAction(uid,{...p,device},controller.signal)};
    ctx.petAction=ctx.feedAction;
    ctx.rockRules=ids=>{
      const allowed=new Set(refreshDevices().filter(d=>ids.includes(d.id)).map(d=>d.id));
      return query('SELECT device,label,active,available FROM rules WHERE uid=?',uid).filter(r=>allowed.has(r.device));
    };
    ctx.pageDevice=id=>home(uid).devices.find(d=>d.id===id);
    ctx.recordCare=(id,kind)=>{
      if(controller.signal.aborted||!refreshDevices().some(d=>d.id===id))fail(409,'设备授权已变化。');
      return petkitCare(uid,{device:id,kind});
    };
    ctx.control=(payload,check)=>controlDevice(uid,payload,()=>{
      if(controller.signal.aborted)fail(499,'语音请求已取消。');
      check();
    });
    const freshTargets=()=>voiceTargets(authorizedVoiceDevices(uid));
    if(washerTerm&&restrictedVoiceRequest(text))
      return respond(await rockVoice(ctx)??{reply:'未匹配到洗衣机的烘干模式或倒计时。'});
    const mi=statusQuery?null:await miVoice(ctx);
    if(mi?.reply)return respond(mi);
    const batch=localBatch(text,targets);
    if(batch?.reply)return {text,reply:batch.reply,followUp:false};
    if(batch?.steps){
      if(batch.steps.some(step=>voicePlugPower(targets.find(target=>target.id===step.targetId))))
        return {text,reply:'插座通电或断电需要单独确认，请单独说出设备和操作。',followUp:false};
      const replies=[];
      for(const step of batch.steps){
        if(controller.signal.aborted)break;
        try{replies.push((await executeVoiceStep(uid,step,targets,scope,freshTargets,controller.signal)).reply);}
        catch(error){replies.push(error.status?error.message:'此项结果未确认，请检查设备。');}
      }
      return {text,reply:replies.join('\n'),followUp:false};
    }
    const plan=statusQuery?.targetId?{decision:statusQuery}:statusQuery?await planDialog(ctx):
      await petVoice(ctx)??await rockVoice(ctx)??await guardedAction(ctx)??await petCare(ctx)??await handleFeed(ctx)??await planDialog(ctx);
    if(plan?.reply)return respond(plan);
    const accepting=/^(?:确认(?:执行)?|确定|可以|是的|好|好的|嗯|行|对)[。！! ]*$/.test(text);
    const proposal=accepting?prior?.state?.proposal:null;
    const accepted=proposal?{...proposal,targetId:targets.find(t=>targetIdentity(t)===proposal.identity)?.id}:null;
    let decision=accepted??plan?.decision??localVoice(text,targets);
    let fromModel=false;
    if(!decision){
      if(/不(?:打开|关|开|调|要|用|必|准|许|执行|启动|清理|喂)|禁止|取消|别再|[零〇一二两三四五六七八九十0-9]+点(?!几|吗)|\d{1,2}[:：]\d{2}|(?:早上|上午|中午|下午|傍晚|晚上|今晚|夜里).*(?:开|关|调|启动|清理|喂|扫)/u.test(text))
        return {text,reply:'没有执行操作。请直接说明当前要做的事。',followUp:false};
      if(!previous&&accepting)
        return {text,reply:'没有待确认的操作，请重新说明需求。',followUp:false};
      if(!followUp)decision=voiceLearning.recall(uid,text,targets,scope);
    }
    if(!decision){
      if(secret){
        fromModel=true;
        const named=voiceAliasMatches(text,devices);
        const namedIds=new Set(named.map(({device})=>device.id));
        const explicit=named.some(({device,alias})=>device.customAliases?.includes(alias));
        const modelTargets=explicit?targets.filter(target=>namedIds.has(target.device.id)):targets;
        if(explicit&&namedIds.size>1)
          return {text,reply:'有多台设备匹配这个名称，请加上房间或说出设备的完整名称。',followUp:false};
        decision=await chooseVoiceAction({apiKey:decrypt(secret),text,previous,signal:controller.signal,
          targets:modelTargets.map(({id,option})=>({id,...option}))});
      }
      else return {text,reply:'没有匹配到常用口令。可以在设置中填写 DeepSeek API Key 来理解灵活表达。',followUp:false};
    }
    if(controller.signal.aborted)return;
    if(fromModel&&scope!==voiceScope(freshTargets()))fail(409,'语音设备或动作清单已变化，请重新说一次。');
    if(decision?.refused)return {text,reply:'请直接说出现在要对设备做的事。',followUp:false};
    if(decision?.unsupported){
      const {device,action}=decision.unsupported;
      const phrases=[...(previous??[]).filter(turn=>turn.role==='user').map(turn=>turn.content),text];
      const selected=unsupportedDevice(decision.unsupported,targets,phrases);
      if(selected){
        const matched=authorizedVoiceDevices(uid).find(item=>item.id===selected.id);
        currentCatalog(uid);
        if(!matched||['offline','unknown'].includes(matched.status))
          return {text,reply:`${device}当前状态未知，无法核对支持的功能。`,followUp:false};
        const homonym=targets.some(target=>target.device.id!==matched.id&&target.device.name===matched.name);
        const display=homonym?`${matched.area}的${matched.name}`:matched.name;
        voiceLearning.report(uid,phrases.join(' / '),{...matched,name:display},action);
        return {text,reply:`栖家语音还不支持${display}的“${action}”，已记入功能核实表。`,followUp:false,reviewAvailable:true};
      }
      decision={question:'你指的是哪个房间的设备？'};
    }
    if(decision?.question){
      const history=[...(previous??[]),{role:'user',content:text},{role:'assistant',content:decision.question}].slice(-6);
      remember(undefined,history,60000);
      return {text,reply:decision.question,followUp:true};
    }
    const proposed=targets.find(t=>t.id===decision?.targetId);
    const plugPower=voicePlugPower(proposed);
    if(!accepted&&proposed&&!proposed.handle.read&&(plugPower||fromModel&&decision.contextual)){
      const {valid,value}=voiceValue(proposed,decision.value);
      if(!valid)fail(400,'该设备不支持这个设定值。');
      const reply=plugPower?`确认${proposed.device.name}${value?'通电':'断电'}吗？`:
        `要对${proposed.device.name}执行“${proposed.action}${decision.value??''}”吗？`;
      remember({proposal:{...decision,identity:targetIdentity(proposed),
        ...(plugPower&&fromModel&&!decision.contextual&&{learningPhrase:text})}},undefined,60000);
      return {text,reply,choices:['确认执行','取消'],followUp:true};
    }
    let {target,id,value,reply,confirmed}=await executeVoiceStep(uid,decision,targets,scope,freshTargets,controller.signal,Boolean(accepted));
    if(confirmed&&(!followUp||accepted?.learningPhrase||accepted?.learnedId)&&!controller.signal.aborted){
      try{
        if(decision.learnedId)voiceLearning.used(uid,decision.learnedId);
        else if((accepted?.learningPhrase||fromModel&&!decision.contextual)&&voiceScope(freshTargets())===scope)
          voiceLearning.remember(uid,accepted?.learningPhrase||text,target,decision.value,scope);
      }catch(error){
        console.error('Could not update voice learning',error.name);
        reply+='本次学习记录未能保存。';
      }
    }
    if(confirmed&&!controller.signal.aborted){
      remember({...plan?.state,identity:targetIdentity(target),targetId:target.id,deviceId:id,action:target.action,value,scope});
      try{await plan?.onSuccess?.();}catch{reply+='偏好保存失败，下次会重新询问。';}
    }
    return {text,reply,correctedText:plan?.correctedText,followUp:false};
  }finally{
    activeVoice.delete(uid);
    res.off('close',abort);
  }
}
const voicePlugPower=target=>target?.device.xiaomi?.plug?.switch===target?.handle.entity&&target?.handle.key==='power';

async function executeVoiceStep(uid,decision,targets,scope,freshTargets,signal,confirmedPower=false){
    const target=targets.find(item=>item.id===decision?.targetId);
    if(!target)fail(409,'没有找到相符的语音操作，请说出设备和想做的事。');
    const {valid,value}=voiceValue(target,decision.value);
    if(!valid)fail(400,'该设备不支持这个设定值。');

    const id=target.device.id;
    const authorized=()=>{
      if(signal.aborted)fail(499,'语音请求已取消。');
      const latest=freshTargets();
      const current=currentVoiceTarget(target,latest);
      if(!current||!voiceValue(current,decision.value).valid||voiceScope(latest)!==scope)
        fail(409,'语音设备或动作清单已变化，请重新说一次。');
      return current;
    };
    let reply,confirmed=false;
    if(target.handle.read){
      await poll(uid);
      const bridge=one('SELECT error,last_ok FROM bridge WHERE uid=?',uid);
      const discovery=one('SELECT error FROM discovery_state WHERE uid=?',uid);
      const allowed=authorized();
      const current=!bridge?.error&&bridge?.last_ok&&now()-bridge.last_ok<interval+30000&&!discovery?.error?allowed.device:null;
      const status=target.handle.read==='status'?voiceDeviceStatuses(uid,[id])[0]:null;
      reply=status?`${status.device.name}，${status.text}。`:readVoiceTarget(current,target.handle.read);
      const reading=current?.reads.find(row=>row[0]===target.handle.read)?.[2];
      confirmed=Boolean(reading&&!/未知|暂未同步/.test(reading)&&(['status','connection'].includes(target.handle.read)||current.status==='online'));
    }else{
      if(signal.aborted)fail(499,'语音请求已取消。');
      const result=await controlDevice(uid,{device:id,entity:target.handle.entity,control:target.handle.key,value,
        ...(confirmedPower&&{confirmed:true})},authorized);
      confirmed=result.confirmed;
      const setting=value===undefined||typeof value==='boolean'?'':String(value)+(target.handle.key==='temperature'?' 度':'');
      reply=confirmed?`${target.device.name}已执行${target.action}${setting}。`:`已向${target.device.name}发送指令，设备状态待确认。`;
    }
    return {target,id,value,reply,confirmed};
}
function scheduledMeals(id,plan){
  const list=mealTimeline(plan);
  const skips=new Map(query('SELECT at,meal,state FROM petkit_skips WHERE device=? AND at BETWEEN ? AND ?',id,now()-7*dayMs,now()+35*dayMs)
    .map(row=>[row.at,row]));
  for(const meal of [list.past,...list.upcoming].filter(Boolean)){
    const skip=skips.get(meal.at);
    if(skip?.meal===mealIdentity(meal))meal.skip=skip.state;
  }
  return list;
}
function home(uid){
  const state=one('SELECT * FROM discovery_state WHERE uid=?',uid);
  const bridge=one('SELECT url,last_ok,error FROM bridge WHERE uid=?',uid)||null;
  const stale=Boolean(bridge?.error||state?.error||(bridge&&(!bridge.last_ok||now()-bridge.last_ok>interval+30000)));
  const devices=query(`SELECT d.id,d.name,n.name AS customName,d.brand,d.image,s.snapshot,h.device IS NOT NULL AS hidden
    FROM devices d LEFT JOIN discovered s ON s.device=d.id LEFT JOIN hidden_devices h ON h.device=d.id
    LEFT JOIN device_names n ON n.device=d.id
    WHERE d.uid=? AND (s.listed=1 OR (s.device IS NULL AND EXISTS(SELECT 1 FROM rules r WHERE r.device=d.id)))
    ORDER BY d.brand,coalesce(n.name,d.name),d.id`,uid).map(({snapshot,...row})=>{
    const d=displayDeviceName(row);
    const {washer,batteryAlert,...current}=snapshot?JSON.parse(snapshot):{};
    current.batteryLevel=!stale&&current.status==='online'&&batteryAlert?.mode==='percent'?batteryAlert.value:null;
    if(current.roborock?.kind==='washer')current.roborock.history={available:Boolean(washer),...washerHistory.page(d.id)};
    if(current.xiaomi?.plug)
      current.xiaomi.plugUsage=plugUsageView(d.id,current.xiaomi.plug,snapshots.get(uid)?.registry.timeZone||'Asia/Shanghai',stale);
    if(current.petkit?.kind==='fountain'){
      current.petkit.care=Object.fromEntries(query('SELECT kind,time FROM petkit_care WHERE device=?',d.id).map(item=>[item.kind,item.time]));
      current.petkit.trend=query('SELECT day,count FROM petkit_daily WHERE device=? AND day>=? ORDER BY day',d.id,localDay(now()-6*dayMs));
    }
    if(current.petkit?.kind==='feeder'){
      current.petkit.timeline=scheduledMeals(d.id,current.petkit.plan);
    }
    if(current.petkit&&stale)current.petkit.stale=true;
    return {...current,...d,hidden:Boolean(d.hidden),status:stale?'unknown':current.status,readings:current.readings?.map(r=>stale?{...r,available:false}:r),
      controls:current.controls?.map(({roborockControl,...c})=>stale?{...c,available:false}:c)};
  });
  const listed=new Set(devices.map(d=>d.id));
  const rules=query('SELECT id,device,label,entity,bad,good,state,active,available,seen FROM rules WHERE uid=?',uid)
    .filter(r=>listed.has(r.device));
  rules.push(...batteryAlerts.rules(uid,stale));
  return {devices,rules,bridge,cursor:lastId(uid),layout:layouts.read(uid,devices),
    sources:state?JSON.parse(state.sources):[],sync:{at:state?.checked||0,error:state?.error||''},
    haUi:options.ha_ui_url||process.env.HA_UI_URL||((addon&&bridge?.url==='http://supervisor/core')?'':bridge?.url||''),
    events:query('SELECT id,kind,title,message,time FROM events WHERE uid=? ORDER BY time DESC,id DESC LIMIT 100',uid)};
}

function petkitDevice(uid,device,kind){
  if(!Number.isSafeInteger(device)||device<=0)fail(400,'请选择小佩设备。');
  const row=one("SELECT snapshot,source_key FROM discovered WHERE uid=? AND device=? AND listed=1 AND source='petkit'",uid,device);
  if(!row)fail(404,'未找到此小佩设备。');
  const snapshot=JSON.parse(row.snapshot),profile=snapshot.petkit;
  if(!profile||kind&&profile.kind!==kind)fail(404,'此设备不支持该功能。');
  return {uid,device,profile,status:snapshot.status,sourceKey:row.source_key};
}

function petkitCare(uid,{device,kind}){
  petkitDevice(uid,device,'fountain');
  if(!['water','clean'].includes(kind))fail(400,'请选择维护类型。');
  run('INSERT INTO petkit_care VALUES(?,?,?) ON CONFLICT(device,kind) DO UPDATE SET time=excluded.time',device,kind,now());
  return home(uid);
}

const mealIdentity=({key,label,values})=>JSON.stringify([key,label,values]);
const dayStart=at=>Date.parse(localDay(at))-dayOffset;
const petkitSkipsInFlight=new Set();
function changePetkitSkip(uid,p){
  const {profile,status}=petkitDevice(uid,p.device,'feeder');
  if(!Number.isSafeInteger(p.at)||p.at<=now()||typeof p.key!=='string')fail(409,'这次喂食已到点或计划已经更新。');
  const scheduled=mealTimeline(profile.plan).upcoming.find(meal=>meal.at===p.at&&meal.key===p.key);
  if(!scheduled)fail(409,'这次喂食计划已变化，请刷新后再试。');
  const queued=one('SELECT meal,state FROM petkit_skips WHERE device=? AND at=?',p.device,p.at);
  if(p.action==='undo-skip'){
    if(queued?.state!=='queued'||queued.meal!==mealIdentity(scheduled)||petkitSkipsInFlight.has(`${p.device}:${p.at}`))
      fail(409,'取消申请已提交到设备，请查看最新状态。');
    run('DELETE FROM petkit_skips WHERE device=? AND at=?',p.device,p.at);
    return {home:home(uid),message:'已撤回取消申请。'};
  }
  if(status!=='online'||!scheduled.canSkip)fail(409,'此餐暂无法取消，请同步设备状态。');
  currentCatalog(uid);
  if(queued?.meal===mealIdentity(scheduled)&&['queued','sent','applied'].includes(queued.state))
    return {home:home(uid),message:'这次喂食的取消申请已保存。'};
  run(`INSERT INTO petkit_skips VALUES(?,?,?,'queued',?) ON CONFLICT(device,at) DO UPDATE SET
    meal=excluded.meal,state='queued',retry=excluded.retry`,p.device,p.at,mealIdentity(scheduled),dayStart(p.at));
  startPetkitSkips();
  return {home:home(uid),message:dayStart(p.at)>now()?'已安排在当天取消这次出粮。':'已提交取消申请，等待设备确认。'};
}

async function applyPetkitSkip(job){
  const time=now();
  const set=(state,retry=time+30000)=>run('UPDATE petkit_skips SET state=?,retry=? WHERE device=? AND at=?',state,retry,job.device,job.at);
  if(job.at<=time){set(job.state==='sent'?'unconfirmed':'failed');return;}
  if(localDay(job.at)!==localDay(time))return;
  set(job.state);
  const {profile,status,sourceKey}=petkitDevice(job.uid,job.device,'feeder');
  const target=profile.switches?.planEnabled;
  if(status!=='online'||!target?.available)return;
  const {b,catalog}=currentCatalog(job.uid),token=bridgeToken(b),lock=b.url+'|'+sourceKey;
  if(controlling.has(lock))return;
  controlling.add(lock);
  try{
    const reply=await haFetch(b.url,token,'/api/states/'+target.entity);
    if(!reply.ok)return;
    const current=await reply.json();
    const plan=current.entity_id===target.entity?feedingPlan(current):null;
    if(!plan||!plan.enabled)return;
    const due=mealTimeline(plan,job.at-1).upcoming.find(meal=>meal.at===job.at&&mealIdentity(meal)===job.meal);
    if(!due){set('failed');return;}
    if(due.nativeStatus==='cancelled'){set('applied');return;}
    if(!due.canSkip||job.at<=now()||currentCatalog(job.uid).b.secret!==b.secret||snapshots.get(job.uid)!==catalog)return;
    // Wait for HA to report the device's acknowledgement after the service accepts the request.
    if(job.state==='sent')return;
    const clock=new Date(job.at+dayOffset);
    const response=await haFetch(b.url,token,'/api/services/petkit/skip_scheduled_feed',{
      device_id:Number(plan.mediaId),time:`${String(clock.getUTCHours()).padStart(2,'0')}:${String(clock.getUTCMinutes()).padStart(2,'0')}`});
    await response.body?.cancel().catch(()=>{});
    if(response.ok){set('sent');void refreshAfterControl(job.uid);}
  }finally{controlling.delete(lock);}
}

function startPetkitSkips(){
  run("DELETE FROM petkit_skips WHERE at<?",now()-35*dayMs);
  for(const job of query(`SELECT k.*,d.uid FROM petkit_skips k JOIN devices d ON d.id=k.device
    WHERE k.state IN ('queued','sent') AND k.retry<=? ORDER BY k.at LIMIT 25`,now())){
    const key=`${job.device}:${job.at}`;
    if(petkitSkipsInFlight.has(key))continue;
    petkitSkipsInFlight.add(key);
    void applyPetkitSkip(job).catch(e=>{
      if(e.status===404)run("UPDATE petkit_skips SET state='failed' WHERE device=? AND at=?",job.device,job.at);
    }).finally(()=>petkitSkipsInFlight.delete(key));
  }
}
setInterval(startPetkitSkips,10000).unref();

async function petkitAction(uid,p,voiceSignal){
  if(p.action==='skip-meal'||p.action==='undo-skip'){
    if(voiceSignal&&(voiceSignal.aborted||!authorizedVoiceDevices(uid).some(d=>d.id===p.device)))
      fail(409,'设备授权已变化或请求已取消。');
    return changePetkitSkip(uid,p);
  }
  const {profile,status,sourceKey}=petkitDevice(uid,p.device);
  if(status!=='online')fail(409,'设备离线或状态未知。');
  const {b,catalog}=currentCatalog(uid),token=bridgeToken(b),lock=b.url+'|'+sourceKey;
  if(controlling.has(lock))fail(409,'小佩设备正在处理操作，请稍后查看状态。');
  controlling.add(lock);
  try{
    if(!voiceSignal||p.action!=='feed')return await performPetkitAction(uid,p,b,token,catalog,profile,voiceSignal);
    const servings=p.servings;
    if(!Array.isArray(servings)||servings.length<1||servings.length>2||
       new Set(servings.map(item=>item.hopper)).size!==servings.length||
       servings.some(item=>![1,2].includes(item.hopper)||!Number.isInteger(item.amount)||item.amount<1||item.amount>10))
      fail(400,'请选择有效的粮仓和份量。');
    if(profile.kind!=='feeder'||servings.some(item=>!profile.hoppers?.[item.hopper-1]?.feed?.available))
      fail(404,'所选粮仓暂无可用的出粮控制。');
    for(const {hopper} of servings){
      const target=profile.hoppers[hopper-1].feed;
      const response=await haFetch(b.url,token,'/api/states/'+target.entity).catch(()=>null);
      const current=response?.ok?await response.json():null;
      if(current?.entity_id!==target.entity||!petkitControlAvailable(target.entity,current))
        fail(409,'所选粮仓的控制状态暂不可用，请先同步。');
    }
    const results=[];
    let error;
    for(const [index,serving] of servings.entries()){
      try{
        const entry=petkitDevice(uid,p.device,'feeder');
        const bridge=currentCatalog(uid);
        if(bridge.b.secret!==b.secret||bridge.b.url!==b.url||entry.sourceKey!==sourceKey||entry.status!=='online')
          fail(409,'设备连接或在线状态已变化。');
        const {recorded}=await performPetkitAction(uid,{...p,...serving},b,token,bridge.catalog,entry.profile,voiceSignal,index===0);
        results.push({...serving,recorded});
        if(!recorded)break;
      }catch(e){
        if(!results.length)throw e;
        error=e.status===502?'下一仓的指令结果暂未确认。':'下一仓未执行。';
        break;
      }
    }
    return {results,error};
  }finally{controlling.delete(lock);}
}

async function performPetkitAction(uid,p,b,token,catalog,profile,voiceSignal,first=true){
  const isFeed=p.action==='feed',isMeal=p.action==='meal';
  const isSwitch=p.action==='switch',isSetting=p.action==='setting';
  if(typeof p.action!=='string')fail(400,'请选择设备操作。');
  if(isSwitch&&(typeof p.key!=='string'||typeof p.value!=='boolean'))fail(400,'请选择开关状态。');
  if(isSetting&&(typeof p.key!=='string'||typeof p.value!=='string'))fail(400,'请选择有效的设备设置。');
  if(isFeed&&(![1,2].includes(p.hopper)||!Number.isInteger(p.amount)||p.amount<1||p.amount>10||
     typeof p.nonce!=='string'||!/^[a-f0-9-]{36}$/.test(p.nonce)))fail(400,'请选择一个粮仓和有效份量。');
  if(p.action==='cancel-feed-command'&&profile.feeding!==true)fail(409,'当前没有正在进行的出粮。');
  const isFountainPower=profile.kind==='fountain'&&isSwitch&&p.key==='power';
  const power=profile.power?.available?profile.power:p.value?profile.resume:profile.pause;
  const targets={feed:isFeed?profile.hoppers?.[p.hopper-1]?.feed:null,meal:profile.switches?.planEnabled,
    switch:isFountainPower?power:(isSwitch&&Object.hasOwn(profile.switches||{},p.key)&&profile.switches[p.key]),
    setting:isSetting&&Object.hasOwn(profile.settings||{},p.key)&&profile.settings[p.key],
    filter:profile.resetFilter,desiccant:profile.resetDesiccant,'cancel-feed-command':profile.cancelFeed,
    'food-replenished':profile.foodReplenished,'play-sound':profile.playSound};
  const target=Object.hasOwn(targets,p.action)?targets[p.action]:null;
  if(!target?.available)fail(404,'此设备暂无可用的控制项。');
  const read=await haFetch(b.url,token,'/api/states/'+target.entity).catch(()=>null);
  const current=read?.ok?await read.json():null;
  if(current?.entity_id!==target.entity||!petkitControlAvailable(target.entity,current))fail(409,'设备控制状态暂不可用，请先同步。');
  let command;
  if(isFeed){
    if(profile.feeding===true)fail(409,'喂食器正在出粮，请查看记录。');
    command={domain:'text',service:'set_value',data:{entity_id:target.entity,value:String(p.amount)}};
  }else if(isMeal){
    const plan=feedingPlan(current);
    if(plan?.revision!==p.revision)fail(409,'喂食计划有变化，请重新查看后编辑。');
    const meal=mealRequest(p.kind,p,plan);
    if(!meal)fail(400,'请检查喂食计划、重复日期和双仓份量。');
    command={domain:'petkit',...meal};
  }else if(isSetting){
    command=controlRequest(current,'option',p.value);
    if(!command)fail(400,'此设备没有提供该选项。');
  }else if(isSwitch&&target.entity.startsWith('switch.')){
    command={domain:'switch',service:p.value?'turn_on':'turn_off',data:{entity_id:target.entity}};
  }else command={domain:'button',service:'press',data:{entity_id:target.entity}};
  if(currentCatalog(uid).b.secret!==b.secret||snapshots.get(uid)!==catalog)fail(409,'设备清单已变化，请重新查看。');
  if(voiceSignal&&(voiceSignal.aborted||!authorizedVoiceDevices(uid).some(device=>device.id===p.device)))
    fail(409,'语音会话已结束或设备授权已变化。');
  if(isFeed&&first){
    if(one('SELECT 1 FROM petkit_feed_requests WHERE device=? AND (nonce=? OR time>?)',p.device,p.nonce,now()-8000))
      fail(409,'近期已提交加餐，请先查看出粮记录。');
    run('INSERT INTO petkit_feed_requests VALUES(?,?,?)',p.device,p.nonce,now());
  }
  let response;
  try{response=await haFetch(b.url,token,`/api/services/${command.domain}/${command.service}`,command.data);}
  catch{void refreshAfterControl(uid);fail(502,'指令结果暂未确认，请先查看设备记录。');}
  await response.body?.cancel().catch(()=>{});
  if(!response.ok){
    void refreshAfterControl(uid);
    fail(502,'Home Assistant 未确认该指令，请查看设备状态（HTTP '+response.status+'）。');
  }
  if(isFeed&&voiceSignal){
    const before=profile.hoppers[p.hopper-1].manual,deadline=now()+5000;
    let recorded=false;
    do{
      const latest=await Promise.race([refreshAfterControl(uid),delay(Math.max(1,deadline-now()),undefined,{ref:false})]);
      if(latest?.secret!==b.secret)break;
      try{
        const entry=petkitDevice(uid,p.device,'feeder');
        const after=entry.profile.hoppers[p.hopper-1]?.manual;
        recorded=Number.isFinite(before)&&Number.isFinite(after)&&after-before===p.amount;
        if(recorded&&entry.profile.feeding!==true)break;
      }catch{break;}
      if(now()>=deadline||voiceSignal.aborted)break;
      await delay(350,undefined,{ref:false});
    }while(now()<deadline&&!voiceSignal.aborted);
    return {recorded};
  }
  const latest=await Promise.race([refreshAfterControl(uid),delay(5000,undefined,{ref:false})]);
  const observed=latest?.secret===b.secret?latest.map.get(target.entity):null;
  const next=latest?.secret===b.secret?petkitDevice(uid,p.device).profile:profile;
  const nextPlan=isMeal?feedingPlan(observed):null;
  const increased=key=>Number.isFinite(profile[key])&&Number.isFinite(next[key])&&next[key]>profile[key];
  const confirmed=isFountainPower?next.running===p.value:
    isSwitch?observed?.state===(p.value?'on':'off'):
    isSetting?command.confirmed(observed):
    isMeal?!!nextPlan&&nextPlan.revision!==p.revision:
    p.action==='filter'?(increased('filter')||increased('filterDays')):
    p.action==='desiccant'?increased('desiccant'):
    p.action==='cancel-feed-command'&&next.feeding===false;
  const before=isFeed?profile.hoppers[p.hopper-1].manual:null;
  const after=isFeed?next.hoppers[p.hopper-1].manual:null;
  return {confirmed,recorded:isFeed&&before!==null&&after!==null&&after-before===p.amount,home:home(uid)};
}
function setDeviceVisibility(uid,{device,hidden}){
  if(!Number.isSafeInteger(device)||device<=0||typeof hidden!=='boolean')fail(400,'请选择设备及其显示状态。');
  if(!one('SELECT 1 FROM devices WHERE id=? AND uid=?',device,uid))fail(404,'设备不存在。');
  if(hidden)run('INSERT OR IGNORE INTO hidden_devices(device) VALUES(?)',device);
  else run('DELETE FROM hidden_devices WHERE device=?',device);
  return home(uid);
}
function setDeviceName(uid,{device,name}){
  if(!Number.isSafeInteger(device)||device<=0)fail(400,'请选择要重命名的设备。');
  if(typeof name!=='string'||/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name))fail(400,'请输入单行设备名称。');
  const trimmed=name.trim();
  if(trimmed.length>40)fail(400,'设备名称最多 40 个字符。');
  const row=one(`SELECT d.id,d.name,n.name AS customName FROM devices d LEFT JOIN device_names n ON n.device=d.id
    WHERE d.id=? AND d.uid=?`,device,uid);
  if(!row)fail(404,'设备不存在。');
  const customName=trimmed&&trimmed!==row.name?trimmed:null;
  if(customName!==row.customName){
    if(customName)run(`INSERT INTO device_names(device,name) VALUES(?,?) ON CONFLICT(device) DO UPDATE SET name=excluded.name`,device,customName);
    else run('DELETE FROM device_names WHERE device=?',device);
    for(const [key,value] of voiceFollowUps)if(value.uid===uid)voiceFollowUps.delete(key);
  }
  return displayDeviceName({...row,customName});
}
function refreshAfterControl(uid){
  // Wait out a read that may have begun before the command, then read again.
  return Promise.resolve(busy.get(uid)).catch(()=>{}).then(()=>poll(uid)).catch(e=>{
    console.error('Could not refresh device after control',e.name);
  });
}
function currentCatalog(uid){
  const b=one('SELECT * FROM bridge WHERE uid=?',uid);
  const catalog=snapshots.get(uid);
  if(!b||b.error||catalog?.secret!==b.secret||now()-catalog.checked>discoveryInterval+interval||
     one('SELECT error FROM discovery_state WHERE uid=?',uid)?.error)
    fail(409,'设备状态或清单暂时无法确认，请同步后重试。');
  return {b,catalog};
}

function registeredControls(source,key,entity,registry){
  const {devices,entities,configEntries}=registry;
  const hardware=devices.find(device=>{
    const vendor=device.identifiers?.find(pair=>pair[0]===source&&pair[1]!=null)?.[1];
    return source+':'+(vendor||device.id)===key;
  });
  if(!hardware)fail(404,'此设备不支持该控制项。');
  const entries=entities.filter(entry=>entry.device_id===hardware.id&&entry.platform===source&&!entry.disabled_by&&
    (!entry.config_entry_id||configEntries.some(config=>config.entry_id===entry.config_entry_id&&config.state==='loaded')));
  const entry=entries.find(record=>record.entity_id===entity);
  if(!entry)fail(404,'此设备不支持该控制项。');
  return {hardware,entries,entry};
}

async function haServices(url,token,timeout=3000){
  try{
    const response=await haFetch(url,token,'/api/services',undefined,timeout);
    if(!response.ok){await response.body?.cancel();return null;}
    const services=await response.json();
    return Array.isArray(services)?services:null;
  }catch{return null;}
}

function haHasService(services,{domain,service}){
  return services.some(row=>row?.domain===domain&&row.services&&Object.hasOwn(row.services,service));
}

const listHighlightsService={domain:'nesthub_petkit',service:'list_highlights'};
const syncHighlightsService={domain:'nesthub_petkit',service:'download_highlights'};
const highlightStatuses=new Set(['ready','expired','unavailable','unsupported']);
let highlightDownloadActive=false;
const automaticHighlightAvailability=new Map();
const autoHighlightsUnavailable={enabled:false,lastChecked:null,state:'waiting',saved:0};

function petkitHighlightTarget(entry){
  const {uid,device,profile,sourceKey}=entry;
  const entity=profile.camera?.entity,mediaId=profile.mediaId;
  if(!albumSource||typeof entity!=='string'||!/^camera\.\w+$/.test(entity)||
    typeof mediaId!=='string'||!/^\d{1,18}$/.test(mediaId))fail(409,'此设备暂不支持小佩原版查询。');
  const {b,catalog}=currentCatalog(uid);
  if(addon&&(b.secret!=='supervisor'||b.url!=='http://supervisor/core'))
    fail(409,'请使用本机 Home Assistant 的小佩设备查询原版。');
  const {entry:camera}=registeredControls('petkit',sourceKey,entity,catalog.registry);
  if(camera.hidden_by||camera.translation_key!=='camera'||!catalog.registry.configEntries.some(
    config=>config.entry_id===camera.config_entry_id&&config.domain==='petkit'&&config.state==='loaded'))
    fail(409,'小佩相机授权已变化，请同步后重试。');
  const identity=digest(JSON.stringify([b.url,b.secret,sourceKey,mediaId]));
  return {uid,device,b,entity,mediaId,sourceKey,identity,entry};
}

async function petkitHighlightServices(target,timeout){
  const directory=await lstat(albumSource).catch(()=>null);
  if(!directory?.isDirectory())fail(409,'小佩共享媒体目录暂不可用。');
  await access(albumSource,constants.R_OK|constants.X_OK).catch(()=>fail(409,'小佩共享媒体目录暂不可用。'));
  recheckPetkitHighlightTarget(target);
  const services=await haServices(target.b.url,bridgeToken(target.b),timeout);
  if(!services)fail(502,'无法核对 Home Assistant 的小佩服务，请检查连接和授权。');
  return services;
}

async function petkitHighlightCapabilities(entry){
  let target;
  try{
    target=petkitHighlightTarget(entry);
    const services=await petkitHighlightServices(target,1200);
    const capabilities=highlightCapabilities(target,services);
    return {...capabilities,autoHighlights:capabilities.canListHighlights&&capabilities.canSyncOriginal?
      {enabled:true,...petkitAutoHighlights.status(target)}:autoHighlightsUnavailable};
  }catch{
    if(target)automaticHighlightAvailability.delete(target.device);
    return {canListHighlights:false,canSyncOriginal:false,autoHighlights:autoHighlightsUnavailable};
  }
}

function highlightCapabilities(target,services){
  recheckPetkitHighlightTarget(target);
  const canListHighlights=haHasService(services,listHighlightsService),canSyncOriginal=haHasService(services,syncHighlightsService);
  automaticHighlightAvailability.set(target.device,{identity:target.identity,enabled:canListHighlights&&canSyncOriginal});
  return {canListHighlights,canSyncOriginal};
}

function recheckPetkitHighlightTarget(target){
  const current=petkitHighlightTarget(petkitDevice(target.uid,target.device,'feeder'));
  if(current.identity!==target.identity||current.entity!==target.entity)
    fail(409,'小佩设备或授权已变化，请同步后重试。');
}

function authorizePetkitHighlightRequest(target,sessionHash){
  if(!one('SELECT 1 FROM sessions WHERE token=? AND uid=? AND until>?',sessionHash,target.uid,now()))
    fail(401,'请重新登录家庭账号。');
  recheckPetkitHighlightTarget(target);
}

async function petkitHighlightResponse(target,command,payload,timeout){
  let response,result;
  try{
    response=await haFetch(target.b.url,bridgeToken(target.b),
      '/api/services/'+command.domain+'/'+command.service+'?return_response',payload,timeout);
    if(!response.ok){
      await response.body?.cancel().catch(()=>{});
      if(response.status===401||response.status===403)fail(502,'Home Assistant 的小佩服务授权失效。');
      if(response.status===404)fail(409,'Home Assistant 的小佩服务暂不可用。');
      fail(502,'Home Assistant 未能完成小佩原版请求，请稍后重试。');
    }
    const parts=[];
    let size=0;
    for await(const bytes of response.body){
      size+=bytes.length;
      if(size>64*1024)throw Error('Oversized Petkit highlights response');
      parts.push(bytes);
    }
    result=JSON.parse(Buffer.concat(parts)).service_response;
  }catch(error){
    if(error.status)throw error;
    if(command===syncHighlightsService&&['TimeoutError','AbortError'].includes(error.name))
      fail(504,'同步结果暂未确认，请稍后刷新相册。');
    if(!response)fail(502,'无法连接 Home Assistant 的小佩服务，请稍后重试。');
    fail(502,'Home Assistant 返回的小佩原版数据无效。');
  }
  if(result?.device_id!==target.mediaId)fail(502,'Home Assistant 返回的小佩设备与请求不匹配。');
  return result;
}

async function petkitHighlightDates(target,recheck){
  recheck();
  const {items}=await petkitHighlightResponse(target,listHighlightsService,{entity_id:target.entity},10000);
  recheck();
  if(!Array.isArray(items)||items.length>100)fail(502,'Home Assistant 返回的小佩原版列表无效。');
  const today=localDay(now()),days=new Map();
  for(const item of items){
    const {day,status}=item||{};
    if(!validDay(day)||day>today||!highlightStatuses.has(status))continue;
    days.set(day,days.has(day)&&days.get(day)!==status?'unavailable':status);
  }
  return [...days].sort(([a],[b])=>b.localeCompare(a)).slice(0,7);
}

async function listPetkitHighlights(entry,sessionHash){
  const target=petkitHighlightTarget(entry);
  if(!haHasService(await petkitHighlightServices(target),listHighlightsService))
    fail(409,'Home Assistant 未启用小佩原版查询。');
  const recheck=()=>authorizePetkitHighlightRequest(target,sessionHash);
  const recent=await petkitHighlightDates(target,recheck);
  const visible=await Promise.all(recent.map(async([day,status])=>({
    day,status,...(await album.asset(entry,day,'original')&&{archived:true}),
  })));
  recheck();
  return {items:visible};
}

async function downloadPetkitHighlight(target,day,recheck,background=false){
  if(highlightDownloadActive)return 'busy';
  highlightDownloadActive=true;
  try{
    recheck();
    const entry={...target.entry,mediaId:target.mediaId};
    // Each background target has already proved access to this date through its own HA authorization.
    const archived=background?await album.importOriginal(entry,day):await album.asset(entry,day,'original');
    recheck();
    if(archived)return 'ready';
    const result=await petkitHighlightResponse(target,syncHighlightsService,
      {entity_id:target.entity,day,expected_device_id:target.mediaId},28000);
    recheck();
    if(result.day!==day)fail(502,'Home Assistant 返回的小佩原版日期与请求不匹配。');
    if(result.status!=='saved'&&result.status!=='exists')
      return ['expired','unavailable','unsupported'].includes(result.status)?result.status:'failed';
    const archive=album.importOriginal(entry,day)
      .catch(()=>fail(502,'小佩原版暂时无法归档，请稍后重试。'));
    const ready=await (background?archive:Promise.race([archive,delay(4000,null,{ref:false})]));
    recheck();
    return ready?'ready':'pending';
  }finally{highlightDownloadActive=false;}
}

async function syncPetkitHighlight(entry,day,sessionHash){
  if(!validDay(day)||day>localDay(now()))fail(400,'请选择有效的小佩原版日期。');
  const target=petkitHighlightTarget(entry);
  if(!haHasService(await petkitHighlightServices(target),syncHighlightsService))
    fail(409,'Home Assistant 未启用小佩原版同步。');
  const result=await downloadPetkitHighlight(target,day,()=>authorizePetkitHighlightRequest(target,sessionHash));
  if(result==='expired')fail(410,'小佩原版已过期，请在小佩 App 查看。');
  if(result==='unavailable')fail(404,'该日期暂无可同步的小佩原版。');
  if(result==='unsupported')fail(409,'该原版来源暂不支持同步，请在小佩 App 下载。');
  if(result==='busy')fail(409,'另一份小佩原版正在同步，请稍后重试。');
  if(result==='failed')fail(502,'暂时无法同步小佩原版，请稍后重试。');
  return result;
}

function autoHighlightTarget(uid,device){
  try{return petkitHighlightTarget(petkitDevice(uid,device,'feeder'));}
  catch{return null;}
}

function voiceAutoHighlights(uid,device){
  const target=autoHighlightTarget(uid,device);
  if(!target)return autoHighlightsUnavailable;
  const known=automaticHighlightAvailability.get(device);
  return known?.identity===target.identity&&known.enabled?{enabled:true,...petkitAutoHighlights.status(target)}:
    autoHighlightsUnavailable;
}

async function collectPetkitHighlights(target){
  const recheck=()=>recheckPetkitHighlightTarget(target);
  const recent=await petkitHighlightDates(target,recheck);
  let saved=0,retry=false;
  for(const [day,status] of recent){
    if(status!=='ready')continue;
    try{
      recheck();
      if(await album.asset(target.entry,day,'original'))continue;
      const state=await downloadPetkitHighlight(target,day,recheck,true);
      if(state==='ready')saved++;
      if(state==='pending'||state==='busy'||state==='failed')retry=true;
    }catch{
      retry=true;
      try{recheck();}catch{break;}
    }
  }
  return {state:retry?'partial':'ok',saved,retry};
}

const petkitAutoHighlights=createPetkitAutoHighlights(db,{
  clock:now,
  targets:()=>albumSource?query(`SELECT uid,device FROM discovered WHERE listed=1 AND source='petkit'
    AND json_extract(snapshot,'$.petkit.kind')='feeder' ORDER BY uid,device`)
    .map(({uid,device})=>autoHighlightTarget(uid,device)).filter(Boolean):[],
  available:async target=>{
    try{
      const capabilities=highlightCapabilities(target,await petkitHighlightServices(target));
      return capabilities.canListHighlights&&capabilities.canSyncOriginal;
    }catch{
      automaticHighlightAvailability.delete(target.device);
      return false;
    }
  },
  run:collectPetkitHighlights,
});
function startPetkitAutoHighlights(){
  void petkitAutoHighlights.wake().catch(error=>console.error('Petkit automatic highlights failed:',error.name));
}
setInterval(startPetkitAutoHighlights,30000).unref();

async function controlDevice(uid,{device,entity,control,value,confirmed},authorize){
  if(!Number.isSafeInteger(device)||device<=0||!str(entity,200)||!/^\w+\.\w+$/.test(entity)||!str(control,40))
    fail(400,'请选择设备和有效的控制项。');
  const row=one("SELECT source,source_key,snapshot FROM discovered WHERE uid=? AND device=? AND listed=1 AND source IN ('xiaomi_home','roborock','neakasa')",uid,device);
  if(!row)fail(404,'未找到此设备。');
  const saved=JSON.parse(row.snapshot);
  const group=saved.controls?.find(c=>c.entity===entity);
  const savedOperation=group?.operations.find(c=>c.key===control);
  if(!savedOperation)fail(404,'此设备不支持该控制项。');
  if(row.source==='xiaomi_home'&&saved.xiaomi?.plug?.switch===entity&&control==='power'&&confirmed!==true)
    fail(409,'请在栖家确认插座通电或断电后重试。');
  const {b,catalog}=currentCatalog(uid);
  const roborock=row.source==='roborock'?(group.roborockControl||{kind:'vacuum',activity:entity}):null;
  const neakasa=row.source==='neakasa';
  const xiaomi=row.source==='xiaomi_home';
  const registered=neakasa||xiaomi?registeredControls(row.source,row.source_key,entity,catalog.registry):null;
  const remote=xiaomi&&group.remote===true;
  let xiaomiModel;
  if(xiaomi){
    const cloudId=row.source_key.slice('xiaomi_home:'.length);
    xiaomiModel=catalog.registry.xiaomi?.devices?.find(device=>device.id===cloudId)?.model||
      registered.hardware.model_id||registered.hardware.model;
    if(registered.entry.hidden_by||registered.entry.entity_category||
       xiaomiIsInfraredTv(xiaomiModel)&&entity.startsWith('number.'))
      fail(404,'此设备不支持该控制项。');
  }

  const key=b.url+'|'+(roborock?.activity||(neakasa||remote?row.source_key:entity));
  if(controlling.has(key))fail(409,'该设备正在执行操作，请稍后再试。');
  controlling.add(key);
  try{
    const token=bridgeToken(b);
    async function readState(id){
      try{
        const response=await haFetch(b.url,token,'/api/states/'+id);
        if(response.ok){
          const item=await response.json();
          return item?.entity_id===id?item:null;
        }
        if(response.status===401||response.status===403)fail(502,'Home Assistant 未授权读取此设备。');
        if(response.status!==404)fail(502,'无法读取设备的最新状态。');
        return null;
      }catch(e){
        if(e.status)throw e;
        fail(502,'无法读取设备的最新状态。');
      }
    }
    const current=await readState(entity);
    if(!current||current.state==='unavailable'||(!roborock&&!neakasa&&!remote&&!isAvailable(current)))
      fail(409,'设备离线或状态未知。');
    const activity=roborock?.activity===entity?current:roborock?.activity?await readState(roborock.activity):null;
    if(roborock){
      const currentOperation=listRoborockControls(current,roborock,activity).find(op=>op.key===control&&op.enabled);
      if(!currentOperation)fail(409,'石头设备状态已变化或当前无法执行此操作。');
      if(roborock.kind==='washer'&&roborock.key==='start'&&currentOperation.label!==savedOperation.label){
        void refreshAfterControl(uid);
        fail(409,'洗衣机状态已变化，请查看设备状态后重新确认。');
      }
    }
    let command;
    if(neakasa){
      const motionEntries=entity.startsWith('button.')?neakasaMotionEntries(registered.entries):[];
      const readings=await Promise.all(motionEntries.map(async entry=>[entry.entity_id,await readState(entry.entity_id)]));
      const profile=neakasaProfile(motionEntries,new Map(readings));
      command=neakasaControlRequest(registered.entry,current,control,value,profile);
      if(!command&&motionEntries.length)fail(409,'猫砂盆当前无法确认可安全启动。');
    }else if(remote){
      command=xiaomiRemoteRequest(registered.entry,current,xiaomiModel,control,value);
    }else{
      command=roborock?roborockControlRequest(current,roborock,activity,control,value):controlRequest(current,control,value);
    }
    if(!command)fail(400,'该设备当前不支持此操作或参数超出可用范围。');
    const startingWasher=command.domain==='nesthub_roborock'&&command.service==='start_washer';
    if(one('SELECT secret FROM bridge WHERE uid=?',uid)?.secret!==b.secret||snapshots.get(uid)!==catalog)
      fail(409,'设备清单正在更新，请确认设备后重试。');
    authorize?.();
    let response;
    try{
      response=await haFetch(b.url,token,'/api/services/'+command.domain+'/'+command.service,command.data,
        startingWasher?18000:undefined);
    }catch{
      void refreshAfterControl(uid);
      fail(502,'未能确认指令是否送达，请查看设备状态后再试。');
    }
    // The REST response can contain unrelated states; use a separate state read.
    await response.body?.cancel().catch(()=>{});
    if(response.status===401||response.status===403)fail(502,'Home Assistant 的当前授权没有控制权限。');
    if(!response.ok){
      void refreshAfterControl(uid);
      if(startingWasher){
        if(response.status===400||response.status===404){
          const validationError=response.headers.get('content-type')?.split(';',1)[0].trim()==='application/json';
          if(!validationError||response.status===404){
            const services=await haServices(b.url,token);
            const available=services&&haHasService(services,command);
            if(available===false)fail(409,'请先在 Home Assistant 启用「栖家 · 石头洗护启动」集成。');
            if(available===null)fail(502,'无法核对 Home Assistant 的洗护启动服务，请同步后重试。');
          }
          fail(409,'洗衣机当前无法启动，请检查设备是否已开机待机及洗护参数。');
        }
        fail(502,'未能确认洗护启动指令的下发结果，请查看洗衣机状态后再试。');
      }
      fail(502,'Home Assistant 未确认执行此操作（HTTP '+response.status+'）。');
    }
    if(command.acceptedOnly){
      void refreshAfterControl(uid);
      return {confirmed:false,acceptedOnly:true,home:home(uid)};
    }
    const confirmEntity=command.confirmEntity||entity;
    const deadline=now()+5000;
    const latest=await Promise.race([refreshAfterControl(uid),delay(5000,undefined,{ref:false})]);
    let observed=latest?.secret===b.secret?latest.map.get(confirmEntity):null;
    if(startingWasher&&latest?.secret===b.secret&&!command.confirmed(observed)&&now()+1000<deadline){
      // The service publishes before the machine reports its next state.
      await delay(1000,undefined,{ref:false});
      const next=await Promise.race([refreshAfterControl(uid),delay(Math.max(0,deadline-now()),undefined,{ref:false})]);
      observed=next?.secret===b.secret?next.map.get(confirmEntity):null;
    }
    return {confirmed:command.confirmed(observed),home:home(uid)};
  }finally{controlling.delete(key);}
}

const maxMapSize=2*1024*1024;
async function homeImage(b,path,label){
  let image,type;
  try{
    const response=await haFetch(b.url,bridgeToken(b),path);
    type=response.headers.get('content-type')?.split(';',1)[0];
    if(!response.ok||!response.body||!['image/png','image/jpeg','image/webp'].includes(type)||
       Number(response.headers.get('content-length'))>maxMapSize){
      await response.body?.cancel();
      fail(502,label+'暂不可用。');
    }
    const parts=[];
    let size=0;
    for await(const part of response.body){
      size+=part.length;
      if(size>maxMapSize)fail(502,label+'过大。');
      parts.push(part);
    }
    if(!size)fail(502,label+'暂不可用。');
    image=Buffer.concat(parts,size);
  }catch(e){
    if(e.status)throw e;
    fail(502,label+'暂时无法读取。');
  }
  return {src:'data:'+type+';base64,'+image.toString('base64')};
}
async function deviceMap(uid,device){
  if(!Number.isSafeInteger(device)||device<=0)fail(400,'请选择设备。');
  const mapForDevice=()=>{
    const row=one("SELECT snapshot FROM discovered WHERE uid=? AND device=? AND listed=1 AND source='roborock'",uid,device);
    const current=row?JSON.parse(row.snapshot):null;
    return current?.status==='online'&&current.roborock?.kind==='vacuum'?current.roborock.map:null;
  };
  const map=mapForDevice();
  if(!map||!/^image\.\w+$/.test(map.entity))fail(404,'此设备暂无可读取的清扫地图。');
  const {b}=currentCatalog(uid);
  const image=await homeImage(b,'/api/image_proxy/'+map.entity,'清扫地图');
  if(currentCatalog(uid).b.secret!==b.secret||mapForDevice()?.entity!==map.entity)
    fail(409,'设备地图已更新，请重试。');
  return image;
}

const pendingPetkitCamera=new Map();
const petkitLive=createPetkitLive({authorize(uid,device){
  const {profile,status}=petkitDevice(uid,device,'feeder');
  const {b}=currentCatalog(uid);
  const reason=petkitCameraProblem(status,profile,true);
  if(reason)fail(409,reason);
  return {url:b.url,secret:b.secret,token:bridgeToken(b),supervisor:b.secret==='supervisor'&&addon,entity:profile.camera.entity};
}});

async function petkitCamera(uid,device){
  const {profile,status}=petkitDevice(uid,device,'feeder');
  const {b}=currentCatalog(uid);
  const camera=profile.camera;
  const reason=petkitCameraProblem(status,profile);
  if(reason)fail(409,reason);
  const key=b.url+'|'+camera.entity;
  if(!pendingPetkitCamera.has(key))pendingPetkitCamera.set(key,
    cameraLiveFrame(b.url,bridgeToken(b),b.secret==='supervisor'&&addon,camera.entity)
      .finally(()=>pendingPetkitCamera.delete(key)));
  const image=await pendingPetkitCamera.get(key).catch(error=>{
    if(error instanceof PetkitStreamError)throw error;
    fail(502,'暂时无法从实时流获取画面。请重试，或在 Home Assistant 查看直播。');
  });
  const latest=petkitDevice(uid,device,'feeder').profile;
  if(currentCatalog(uid).b.secret!==b.secret||latest.camera?.entity!==camera.entity||latest.switches.camera?.on===false)
    fail(409,'相机状态已更新，请重试。');
  return {src:'data:image/jpeg;base64,'+image.toString('base64'),captured:now()};
}

const mediaPath=/^\/api\/petkit-media\/(\d{1,16})\/(\d{4}-\d{2}-\d{2})\/(clip-\d{10}|photo-\d{10}|thumb-\d{10}|original|cover)(\/download)?$/;
const thumbnailScope=device=>`/api/petkit-media/${device}/thumbnails`;
const albumDayScope=(device,day)=>`/api/petkit-media/${device}/${day}/album`;
const mediaSignature=(prefix,path)=>createHmac('sha256',key).update('petkit-media|'+prefix+'|'+path).digest('hex');
function issueMediaTicket(sessionHash,path){
  const prefix=sessionHash+'.'+(now()+30*60000);
  return prefix+'.'+mediaSignature(prefix,path);
}
function ticketSession(ticket,path){
  const data=/^([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/.exec(ticket||'');
  if(!data||Number(data[2])<=now())return '';
  return timingSafeEqual(Buffer.from(data[3],'hex'),Buffer.from(mediaSignature(data[1]+'.'+data[2],path),'hex'))?data[1]:'';
}

const bundledReleases=resolve(root,'release');
function readAndroidUpdate(releases){
  let manifest;
  try{
    manifest=readFileSync(resolve(releases,'android-update.json'),'utf8');
  }catch(error){
    if(error.code==='ENOENT')return null;
    throw error;
  }
  const {version,versionCode,size,sha256}=JSON.parse(manifest);
  if(typeof version!=='string'||!/^\d+\.\d+\.\d+$/.test(version)||!Number.isSafeInteger(versionCode)||versionCode<=0||
    !Number.isSafeInteger(size)||size<=0||size>32*1024*1024||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))
    throw Error('Invalid Android update manifest');
  const name='NestHub-'+version+'.apk',file=resolve(releases,name);
  const stat=statSync(file);
  if(!stat.isFile()||stat.size!==size)throw Error('Invalid Android update package');
  return {info:{version,versionCode,size,sha256},name,file};
}
function androidUpdate(){
  const localReleases=process.env.NEST_ANDROID_RELEASE_DIR;
  return (localReleases&&readAndroidUpdate(localReleases))||readAndroidUpdate(bundledReleases);
}
function androidUpdateForNotifications(){
  try{return androidUpdate()?.info;}catch{return undefined;}
}
const androidUpdateWaiters=new Map();
setInterval(()=>{
  if(!androidUpdateWaiters.size)return;
  const release=androidUpdateForNotifications();
  if(!release)return;
  for(const [finish,versionCode] of androidUpdateWaiters)if(release.versionCode>versionCode)finish();
},2000).unref();
const web=resolve(root,'public');
const server=http.createServer(async(req,res)=>{
 const send=(status,value)=>{if(res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
 try{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
  const url=new URL(req.url,'http://localhost'),path=url.pathname,post=req.method==='POST';
  if(!path.startsWith('/api/')){
    const file=resolve(web,'.'+decodeURIComponent(path==='/'?'/index.html':path));
    if(req.method!=='GET'||!file.startsWith(web+sep)||!existsSync(file)||!statSync(file).isFile())fail(404,'未找到页面。');
    res.writeHead(200,{'Content-Type':({'.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.jpg':'image/jpeg'})[extname(file)]||'application/octet-stream'});
    createReadStream(file).on('error',()=>res.destroy()).pipe(res);return;
  }
  const media=mediaPath.exec(path),live=petkitLivePath.exec(path);
  if(!post&&req.method!=='GET'&&!(media&&req.method==='HEAD'))fail(405,'不支持此方法。');
  const voiceRequest=path.startsWith('/api/voice/');
  let p=post&&!voiceRequest?await body(req):{};
  if(post&&path==='/api/login')return send(200,await login(p,req.socket.remoteAddress));
  const token=(req.headers.authorization||'').replace(/^Bearer /,'');
  const thumbnail=media&&petkitThumbnail.test(media[3]);
  if(thumbnail&&media[4])fail(404,'未找到文件。');
  const mediaBase=thumbnail?thumbnailScope(Number(media[1])):media?path.replace(/\/download$/,''):'';
  const mediaTicket=media?url.searchParams.get('ticket'):null;
  const sessionHash=token?digest(token):media?(ticketSession(mediaTicket,mediaBase)||ticketSession(mediaTicket,albumDayScope(Number(media[1]),media[2]))):
    live?petkitLive.sessionForMedia(live[1],req.headers.cookie):'';
  const session=one('SELECT uid FROM sessions WHERE token=? AND until>?',sessionHash,now());
  if(!session)fail(401,'请重新登录家庭账号。');const uid=session.uid;
  if(voiceRequest&&post)p=await body(req);
  if(path==='/api/alert-email')return send(200,post?alertEmail.save(uid,p.email):alertEmail.settings(uid));
  if(path==='/api/alert-email/test'){
    if(!post)fail(405,'试发需要 POST 请求。');
    if(!p||Array.isArray(p)||typeof p!=='object'||Object.keys(p).length)fail(400,'只能向已保存的邮箱试发。');
    return send(200,await alertEmail.sendTest(uid));
  }
  if(!post&&path==='/api/voice/vocabulary')return send(200,voiceVocabulary(uid));
  if(!post&&path==='/api/voice/learning')return send(200,voiceLearning.list(uid));
  if(post&&(path==='/api/voice/learning/remove'||path==='/api/voice/unsupported/status')){
    if(!Number.isSafeInteger(p.id)||p.id<1)fail(400,'请选择有效的语音记录。');
    const changed=path==='/api/voice/learning/remove'?voiceLearning.remove(uid,p.id):voiceLearning.setStatus(uid,p.id,p.status);
    if(!changed)fail(404,'未找到该语音记录。');
    return send(200,voiceLearning.list(uid));
  }
  if(!post&&path==='/api/voice/settings')return send(200,voiceSettings(uid));
  if(post&&path==='/api/voice/settings')return send(200,await saveVoiceSettings(uid,p));
  if(post&&path==='/api/voice/habits/reset'){
    if(activeVoice.has(uid))fail(409,'请等待当前语音请求完成。');
    if(voiceSettings(uid).habits)run('DELETE FROM voice_habits WHERE uid=?',uid);
    for(const [k,v] of voiceFollowUps)if(v.uid===uid)voiceFollowUps.delete(k);
    return send(200,voiceSettings(uid));
  }
  if(post&&path==='/api/voice/command')return send(200,await voiceCommand(res,uid,sessionHash,p));
  if(live&&!post||post&&path==='/api/petkit-live/start'){
    const closed=new AbortController();
    const cancel=()=>closed.abort();
    res.once('close',cancel);
    try{
      if(live){
        const {bytes,type}=await petkitLive.asset(uid,sessionHash,live[1],live[2],url.searchParams,closed.signal);
        if(res.destroyed)return;
        res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length,'Cache-Control':'private, no-store',
          'Cross-Origin-Resource-Policy':'same-origin'});
        return res.end(bytes);
      }
      const {id,cookie}=await petkitLive.start(uid,sessionHash,p.device,closed.signal);
      if(res.destroyed){petkitLive.stop(sessionHash,id);return;}
      res.setHeader('Set-Cookie',petkitLiveCookie(id,cookie,p.secure===true||req.socket.encrypted));
      return send(200,{id});
    }finally{res.off('close',cancel);}
  }
  if(post&&path==='/api/petkit-live/stop'){
    const reason=petkitLive.stop(sessionHash,p.id);
    res.setHeader('Set-Cookie',petkitLiveCookie(p.id,'',p.secure===true||req.socket.encrypted));
    return send(200,{ok:true,...(reason&&{reason})});
  }
  if(media&&!post){
    const entry=petkitDevice(uid,Number(media[1]),'feeder');
    const asset=await (thumbnail?album.thumbnail(entry,media[2],media[3]):album.asset(entry,media[2],media[3]));
    if(!asset)fail(404,'此文件暂不可用或已到期。');
    return servePetkitAsset(req,res,asset,!!media[4]);
  }
  if(!post&&path==='/api/home')return send(200,home(uid));
  if(post&&path==='/api/washer-history'){
    const {device,before}=p;
    if(!Number.isSafeInteger(device)||device<=0||!Number.isSafeInteger(before)||before<=0)fail(400,'洗护记录查询参数无效。');
    if(!one(`SELECT 1 FROM discovered WHERE uid=? AND device=? AND listed=1 AND source='roborock'
      AND json_extract(snapshot,'$.roborock.kind')='washer'`,uid,device))fail(404,'未找到此洗衣机。');
    return send(200,washerHistory.page(device,before));
  }
  if(!post&&(path==='/api/android-update'||path==='/api/android-update/apk')){
    let release;
    try{release=androidUpdate();}catch{fail(503,'家庭服务器的安卓更新暂不可用，请稍后重试。');}
    if(!release)return send(404,{error:'家庭服务器暂未发布安卓更新。',code:'ANDROID_UPDATE_NOT_PUBLISHED'});
    if(path==='/api/android-update')return send(200,release.info);
    if(url.searchParams.get('versionCode')!==String(release.info.versionCode)||url.searchParams.get('sha256')!==release.info.sha256)
      fail(409,'安卓版本已变更，请重新检查更新。');
    res.writeHead(200,{'Content-Type':'application/vnd.android.package-archive','Content-Length':release.info.size,
      'Content-Disposition':'attachment; filename="'+release.name+'"','Cache-Control':'no-store'});
    const apk=createReadStream(release.file);
    res.on('close',()=>apk.destroy());
    apk.on('error',()=>res.destroy()).pipe(res);
    return;
  }
  if(post&&path==='/api/home-layout')return send(200,layouts.save(uid,p,home(uid).devices,fail));
  if(post&&path==='/api/device-visibility')return send(200,setDeviceVisibility(uid,p));
  if(post&&path==='/api/device-name')return send(200,setDeviceName(uid,p));
  if(post&&path==='/api/control')return send(200,await controlDevice(uid,p));
  if(post&&path==='/api/device-map')return send(200,await deviceMap(uid,p.device));
  if(post&&path==='/api/petkit-action')return send(200,await petkitAction(uid,p));
  if(post&&path==='/api/petkit-care')return send(200,petkitCare(uid,p));
  if(post&&path==='/api/petkit-camera')return send(200,await petkitCamera(uid,p.device));
  if(post&&path==='/api/petkit-album'){
    const entry=petkitDevice(uid,p.device,'feeder');
    if(p.calendar===true){
      let highlights={};
      if(p.eventPhotos===true&&p.highlights===true){
        highlights=await petkitHighlightCapabilities(entry);
        if(!one('SELECT 1 FROM sessions WHERE token=? AND uid=? AND until>?',sessionHash,uid,now()))
          fail(401,'请重新登录家庭账号。');
      }
      const result=album.overview(entry,{calendar:true,eventPhotos:p.eventPhotos===true,day:p.day});
      return send(200,{...result,...highlights,mediaTicket:issueMediaTicket(sessionHash,albumDayScope(entry.device,result.selected.day))});
    }
    return send(200,{...album.overview(entry),thumbnailTicket:issueMediaTicket(sessionHash,thumbnailScope(entry.device))});
  }
  if(post&&path==='/api/petkit-highlights')
    return send(200,await listPetkitHighlights(petkitDevice(uid,p.device,'feeder'),sessionHash));
  if(post&&path==='/api/petkit-highlights/sync'){
    const state=await syncPetkitHighlight(petkitDevice(uid,p.device,'feeder'),p.day,sessionHash);
    return send(state==='ready'?200:202,{state});
  }
  if(post&&path==='/api/petkit-ticket'){
    const entry=petkitDevice(uid,p.device,'feeder');
    if(typeof p.name!=='string'||p.name==='review'||!await album.asset(entry,p.day,p.name))fail(404,'此文件暂不可用或已到期。');
    return send(200,{ticket:issueMediaTicket(sessionHash,`/api/petkit-media/${p.device}/${p.day}/${p.name}`)});
  }
  if(post&&path==='/api/sync'){
    if(!one('SELECT uid FROM bridge WHERE uid=?',uid))fail(409,'请先连接 Home Assistant。');
    const started=now();
    if(busy.has(uid))await busy.get(uid);
    if((snapshots.get(uid)?.checked||0)<started)await poll(uid,true);
    return send(200,home(uid));
  }
  if(post&&path==='/api/logout'){for(const k of voiceFollowUps.keys())if(k.startsWith(sessionHash+'/'))voiceFollowUps.delete(k);petkitLive.stopSession(sessionHash);run('DELETE FROM sessions WHERE token=?',digest(token));return send(200,{ok:true});}
  if(post&&path==='/api/bridge'){
    if(!str(p.url,500)||!str(p.token,4096))fail(400,'请填写地址和长期访问令牌。');
    let dest;try{dest=new URL(p.url);}catch{fail(400,'地址无效。');}
    if(!['http:','https:'].includes(dest.protocol)||dest.username||dest.password||dest.search||dest.hash)fail(400,'请输入 HTTP(S) 地址。');
    const base=dest.href.replace(/\/+$/,'');await states(base,p.token);
    db.exec('BEGIN');try{
      if(one('SELECT url FROM bridge WHERE uid=?',uid)?.url!==base)deviceTasks.reset(uid);
      run("INSERT INTO bridge(uid,url,secret) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET url=excluded.url,secret=excluded.secret,last_ok=0,error=''",uid,base,encrypt(p.token));
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    trigger(uid);return send(200,{ok:true});
  }
  if(!post&&path==='/api/entities'){
    const b=one('SELECT * FROM bridge WHERE uid=?',uid);if(!b)fail(409,'请先连接 Home Assistant。');
    return send(200,(await states(b.url,bridgeToken(b))).map(e=>({id:e.entity_id,name:e.attributes?.friendly_name||e.entity_id,state:e.state})));
  }
  if(post&&path==='/api/rule'){
    if(!one('SELECT id FROM devices WHERE uid=? AND id=?',uid,Number(p.device)||0))fail(404,'设备不存在。');
    if(!str(p.label,60)||!str(p.entity,200)||!/^\w+\.\w+$/.test(p.entity))fail(400,'请选择实体并填写监控名称。');
    const bad=(p.bad||'').trim(),good=(p.good||'').trim();
    if(bad&&(!str(bad,80)||!str(good,80)||bad===good||[bad,good].some(v=>['unknown','unavailable'].includes(v))))fail(400,'异常值与恢复值必须有效且不同。');
    const b=one('SELECT * FROM bridge WHERE uid=?',uid);
    if(!b||!(await states(b.url,bridgeToken(b))).some(e=>e.entity_id===p.entity))fail(400,'找不到该实体。');
    const existing=one('SELECT id FROM rules WHERE uid=? AND device=? AND entity=?',uid,p.device,p.entity);
    if(existing)fail(409,'这个实体已添加到该设备。');
    run('INSERT INTO rules(uid,device,label,entity,bad,good) VALUES(?,?,?,?,?,?)',uid,p.device,p.label.trim(),p.entity,bad,bad?good:'');await poll(uid);return send(200,{ok:true});
  }
  if(post&&path==='/api/unwatch'){run('DELETE FROM rules WHERE id=? AND uid=?',Number(p.id)||0,uid);return send(200,{ok:true});}
  if(!post&&path==='/api/updates'){
    const cursor=Number(url.searchParams.get('after'));if(!Number.isSafeInteger(cursor)||cursor<0)fail(400,'游标无效。');
    const androidCode=url.searchParams.get('androidVersionCode');
    const versionCode=androidCode===null?null:Number(androidCode);
    if(versionCode!==null&&(!/^[1-9]\d*$/.test(androidCode)||!Number.isSafeInteger(versionCode)))fail(400,'安卓版本号无效。');
    const newerRelease=()=>{
      const release=versionCode===null?null:androidUpdateForNotifications();
      return release?.versionCode>versionCode?release:undefined;
    };
    let events=notificationEvents(uid,cursor);
    let release=newerRelease();
    if(!events.length&&!release){
      await new Promise(done=>{
        const set=waiters.get(uid)||new Set();waiters.set(uid,set);
        function finish(){
          clearTimeout(timer);set.delete(finish);
          if(!set.size)waiters.delete(uid);
          androidUpdateWaiters.delete(finish);res.off('close',finish);done();
        }
        const timer=setTimeout(finish,22000);set.add(finish);res.once('close',finish);
        if(versionCode!==null)androidUpdateWaiters.set(finish,versionCode);
      });
      if(res.destroyed)return;
      if(!one('SELECT uid FROM sessions WHERE token=? AND until>?',sessionHash,now()))fail(401,'请重新登录家庭账号。');
      events=notificationEvents(uid,cursor);
      release=newerRelease();
    }
    return send(200,{events,androidUpdate:release});
  }
  fail(404,'未找到接口。');
 }catch(e){if(!res.headersSent)send(e.status||500,{error:e.status?e.message:'服务内部错误。'});if(!e.status)console.error('Request error:',e.name);}
});
server.listen(Number(process.env.PORT||8787),process.env.HUB_HOST||'127.0.0.1',()=>console.log('NestHub listening on '+server.address().port));
