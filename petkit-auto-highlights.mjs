import {localDay} from './petkit.mjs';

const retryInterval=15*60000;
const probeInterval=60000;
const maxAttempts=3;
// Subtracting eight hours makes each Beijing 08:00 the start of a new run period.
const runPeriod=at=>localDay(at-8*3600000);

export function createPetkitAutoHighlights(db,{clock=Date.now,targets,available,run}){
  db.exec(`CREATE TABLE IF NOT EXISTS petkit_auto_highlights(
    uid INTEGER NOT NULL REFERENCES users(id), device INTEGER NOT NULL REFERENCES devices(id),
    identity TEXT NOT NULL, period TEXT NOT NULL, attempts INTEGER NOT NULL, next_at INTEGER,
    last_checked INTEGER, state TEXT NOT NULL, saved INTEGER NOT NULL,
    PRIMARY KEY(uid, device, identity)
  )`);
  const read=db.prepare('SELECT * FROM petkit_auto_highlights WHERE uid=? AND device=? AND identity=?');
  const claim=db.prepare(`INSERT INTO petkit_auto_highlights
    (uid,device,identity,period,attempts,next_at,last_checked,state,saved)
    VALUES(?,?,?,?,1,?,NULL,'waiting',0) ON CONFLICT(uid,device,identity) DO UPDATE SET
    period=excluded.period,
    attempts=CASE WHEN period=excluded.period THEN attempts+1 ELSE 1 END,
    next_at=excluded.next_at,
    last_checked=CASE WHEN period=excluded.period THEN last_checked ELSE NULL END,
    state=CASE WHEN period=excluded.period THEN state ELSE 'waiting' END,
    saved=CASE WHEN period=excluded.period THEN saved ELSE 0 END
    WHERE period<excluded.period OR (period=excluded.period AND attempts<? AND next_at<=?)
    RETURNING attempts,saved`);
  const finish=db.prepare(`UPDATE petkit_auto_highlights SET last_checked=?,state=?,saved=?,next_at=?
    WHERE uid=? AND device=? AND identity=? AND period=? AND attempts=?`);
  const probes=new Map();
  let active;

  function status({uid,device,identity}){
    const row=read.get(uid,device,identity);
    return {lastChecked:row?.last_checked??null,state:row?.state??'waiting',saved:row?.saved??0};
  }

  function wake(){
    if(active)return active;
    active=Promise.resolve().then(async()=>{
      const current=targets();
      const keys=new Set(current.map(target=>target.uid+'/'+target.device+'/'+target.identity));
      for(const key of probes.keys())if(!keys.has(key))probes.delete(key);
      for(const target of current){
        const {uid,device,identity}=target;
        const key=uid+'/'+device+'/'+identity;
        const observed=clock(),period=runPeriod(observed),previous=read.get(uid,device,identity);
        const due=!previous||previous.period<period||
          previous.period===period&&previous.attempts<maxAttempts&&previous.next_at!==null&&previous.next_at<=observed;
        // Check the optional HA integration once on startup even for a completed period.
        if(probes.has(key)&&(!due||probes.get(key)>observed))continue;
        probes.set(key,observed+probeInterval);
        if(!await available(target).catch(()=>false)||!due)continue;
        const started=clock(),startedPeriod=runPeriod(started);
        const reserved=claim.get(uid,device,identity,startedPeriod,started+retryInterval,maxAttempts,started);
        if(!reserved)continue;
        const result=await run(target).catch(()=>({state:'error',saved:0,retry:true}));
        const checked=clock(),retry=result.retry&&reserved.attempts<maxAttempts;
        finish.run(checked,result.state,reserved.saved+result.saved,retry?checked+retryInterval:null,
          uid,device,identity,startedPeriod,reserved.attempts);
      }
    }).finally(()=>{active=null;});
    return active;
  }

  return {wake,status};
}
