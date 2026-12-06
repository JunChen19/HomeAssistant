const day=24*60*60*1000;
const refreshMs=60000;
const overlapMs=2*refreshMs;
const fields={
  zeo_state:['sensor','activity'],program:['select','program'],mode:['select','mode'],
  temperature:['select','temperature'],spin_level:['select','spin'],
  drying_mode:['select','dryingMode'],rinse_times:['select','rinseTimes'],
};
const cycleStarts=new Set(['weighing','soaking','washing','rinsing','spinning','drying','steam_caring','descaling','pre_heating']);
const partialStarts=new Set(['paused','cooling','waiting_for_drying','pre_heat_complete']);
const aftercare=new Set(['aftercare','in_care','waiting_for_aftercare']);
const completed=new Set(['done','cloth_ready']);
const idle=new Set(['standby','idle','off','under_delay_start']);
const midCycleModes={rinsing:'rinse_spin',spinning:'spin',drying:'dry'};
const invalid=new Set(['','unknown','unavailable','null']);
const valueOf=item=>typeof item?.state==='string'&&item.state.length<=100&&!invalid.has(item.state)?item.state:null;
const timestamp=item=>Date.parse(item?.last_changed||item?.last_updated);
const running=state=>cycleStarts.has(state)||partialStarts.has(state)||aftercare.has(state);

export function washerTaskPhase(item){
  const state=valueOf(item);
  if(completed.has(state))return 'done';
  if(cycleStarts.has(state)||partialStarts.has(state)&&state!=='paused')return 'running';
  if(idle.has(state)||state==='error')return 'stopped';
  return null;
}

export function washerEntities(entries){
  const entities={};
  for(const entry of entries){
    const field=Object.hasOwn(fields,entry.translation_key)&&fields[entry.translation_key];
    if(field&&entry.entity_id.startsWith(field[0]+'.'))entities[field[1]]??=entry.entity_id;
  }
  return entities.activity?entities:null;
}

function cycles(rows){
  const jobs=[];
  let job=null,previous='';
  for(const {state,at,details} of rows){
    const settings=JSON.parse(details);
    if(!job&&(cycleStarts.has(state)||partialStarts.has(state))){
      const startKnown=cycleStarts.has(state)&&(idle.has(previous)||completed.has(previous))&&
        (!Object.hasOwn(midCycleModes,state)||settings.mode===midCycleModes[state]);
      job={startedAt:at,startKnown,endedAt:null,result:'running',settings:{}};
      jobs.push(job);
    }
    if(job&&running(state))job.settings={...settings,...job.settings};
    if(job&&(completed.has(state)||idle.has(state))){
      job.endedAt=at;
      job.result=completed.has(state)?'completed':'unconfirmed';
      job=null;
    }
    previous=state;
  }
  return jobs.reverse();
}

function historyObservations(series,entities,begin){
  const keys=new Map(Object.entries(entities).map(([key,id])=>[id,key]));
  const events=series.flatMap(items=>{
    const key=Array.isArray(items)&&keys.get(items[0]?.entity_id);
    return key?items.map(item=>({key,at:timestamp(item),state:valueOf(item)})).filter(event=>Number.isFinite(event.at)):[];
  }).sort((a,b)=>a.at-b.at||Number(a.key==='activity')-Number(b.key==='activity'));
  const settings={};
  const observations=[];
  let hasActivity=false;
  for(const {key,at,state} of events){
    if(key!=='activity'){
      if(state)settings[key]=state;
      else delete settings[key];
    }else{
      hasActivity=true;
      // Recorder may return a synthetic state at the start of the requested window.
      if(at>begin)observations.push({at,state:state||'unknown',details:running(state)?JSON.stringify(settings):'{}'});
    }
  }
  return {observations,hasActivity};
}

export function createWasherHistory(db){
  db.exec(`CREATE TABLE IF NOT EXISTS washer_observations(
    device INTEGER NOT NULL REFERENCES devices ON DELETE CASCADE, at INTEGER NOT NULL,
    state TEXT NOT NULL, details TEXT NOT NULL, PRIMARY KEY(device,at,state)
  )`);
  const write=source=>{
    const merge=source==='history'?'json_patch(washer_observations.details,excluded.details)':
      'json_patch(excluded.details,washer_observations.details)';
    return db.prepare(`INSERT INTO washer_observations VALUES(?,?,?,?) ON CONFLICT(device,at,state)
      DO UPDATE SET details=${merge} WHERE washer_observations.details<>${merge}`);
  };
  const writeLive=write('live'),writeHistory=write('history');
  const last=db.prepare('SELECT state,at FROM washer_observations WHERE device=? ORDER BY at DESC,rowid DESC LIMIT 1');
  const read=db.prepare('SELECT at,state,details FROM washer_observations WHERE device=? ORDER BY at,rowid');
  const cache=new Map(), requests=new Map();
  function save(statement,device,{at,state,details}){
    if(statement.run(device,at,state,details).changes)cache.delete(device);
  }

  function observe(device,entities,states,at){
    const activity=states.get(entities.activity);
    const state=valueOf(activity)||'unknown';
    const changed=timestamp(activity);
    const previous=Number.isFinite(changed)?null:last.get(device);
    if(!activity||!Number.isFinite(changed)&&state==='unknown'&&!previous)return;
    const details=running(state)?Object.fromEntries(Object.entries(entities).filter(([key])=>key!=='activity')
      .map(([key,id])=>[key,valueOf(states.get(id))]).filter(([,value])=>value)):{};
    save(writeLive,device,{at:Number.isFinite(changed)?changed:previous?.state===state?previous.at:at,
      state,details:JSON.stringify(details)});
  }

  async function backfill(device,entities,fetchHistory,isCurrent,now){
    const key=JSON.stringify(entities);
    const prior=requests.get(device);
    if(prior?.key===key&&(prior.pending||now-prior.at<refreshMs))return;
    const request={key,at:now,through:prior?.key===key?prior.through:0,pending:true};
    requests.set(device,request);
    const begin=Math.max(now-10*day,(request.through||0)-overlapMs);
    const params=new URLSearchParams({filter_entity_id:Object.values(entities).join(','),end_time:new Date(now).toISOString(),
      no_attributes:'1',significant_changes_only:'0'});
    try{
      const series=await fetchHistory('/api/history/period/'+new Date(begin).toISOString()+'?'+params);
      if(!isCurrent()||requests.get(device)!==request||!Array.isArray(series))return;
      const {observations,hasActivity}=historyObservations(series,entities,begin);
      if(!hasActivity)return;
      db.exec('BEGIN');
      try{
        for(const row of observations)save(writeHistory,device,row);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      request.through=now;
    }finally{request.pending=false;}
  }

  function page(device,before=Infinity){
    if(!cache.has(device))cache.set(device,cycles(read.all(device)));
    const jobs=cache.get(device).filter(job=>job.startedAt<before).slice(0,11);
    const rows=jobs.slice(0,10);
    return {rows,before:jobs.length>rows.length?rows.at(-1).startedAt:null};
  }
  return {observe,backfill,page};
}
