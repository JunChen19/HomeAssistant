import {isAvailable} from './controls.mjs';
import {washerTaskPhase} from './washer-history.mjs';

const taskLabels={
  zeo:['洗护已完成','洗衣机已报告本次洗护完成。'],
  vacuum:['清扫已结束','扫地机已上报本次清扫的结束时间。'],
  sweep_complete:['清扫已完成','扫地机已上报清扫完成。'],
  call_clean_complete:['清扫已完成','扫地机已上报召唤清洁完成。'],
  wash_end:['洗涤已结束','洗衣机已上报本次洗涤结束。'],
};
const xiaomiEvents=new Map([
  ['sweep_complete','sweep_complete'],['清扫完成','sweep_complete'],['清掃完成','sweep_complete'],
  ['call_clean_complete','call_clean_complete'],['召唤清洁完成','call_clean_complete'],['召喚清潔完成','call_clean_complete'],
  ['wash_end','wash_end'],['洗涤结束','wash_end'],['洗滌結束','wash_end'],
]);
const xiaomiType=value=>typeof value==='string'&&xiaomiEvents.get(value.trim().toLowerCase().replace(/[-\s]+/g,'_'));

export function taskSignals(source,entries,states,roborock,washer){
  if(washer&&entries.some(entry=>entry.entity_id===washer.activity))return [{entity:washer.activity,kind:'zeo'}];
  if(roborock?.kind==='vacuum'){
    const sensor=entries.find(entry=>entry.entity_id.startsWith('sensor.')&&entry.translation_key==='last_clean_end');
    return sensor?[{entity:sensor.entity_id,kind:'vacuum'}]:[];
  }
  if(source!=='xiaomi_home')return [];
  return entries.filter(entry=>entry.entity_id.startsWith('event.')).flatMap(entry=>{
    const item=states.get(entry.entity_id);
    const eventTypes=Array.isArray(item?.attributes?.event_types)?item.attributes.event_types:[];
    const spec=(entry.unique_id||entry.entity_id).match(/_(sweep_complete|call_clean_complete|wash_end)_e_\d+_\d+$/)?.[1];
    const kind=spec||[...eventTypes,item?.attributes?.event_type].map(xiaomiType).find(Boolean);
    return kind?[{entity:entry.entity_id,kind,confirmedType:spec&&eventTypes.length===1?eventTypes[0]:null}]:[];
  });
}

export function createDeviceTasks(db){
  if(!db.prepare('PRAGMA table_info(events)').all().some(column=>column.name==='task_device'))
    db.exec('ALTER TABLE events ADD COLUMN task_device INTEGER REFERENCES devices');
  db.exec(`CREATE TABLE IF NOT EXISTS device_task_state(
    device INTEGER NOT NULL REFERENCES devices ON DELETE CASCADE, entity TEXT NOT NULL, kind TEXT NOT NULL,
    phase TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(device,entity,kind)
  );
  CREATE INDEX IF NOT EXISTS event_user_time ON events(uid,time DESC,id DESC);
  CREATE INDEX IF NOT EXISTS task_event_device ON events(uid,task_device,time DESC) WHERE kind='task_end';`);
  const read=db.prepare('SELECT phase,time FROM device_task_state WHERE device=? AND entity=? AND kind=?');
  const save=db.prepare(`INSERT INTO device_task_state VALUES(?,?,?,?,?) ON CONFLICT(device,entity,kind)
    DO UPDATE SET phase=excluded.phase,time=excluded.time`);
  const insert=db.prepare("INSERT INTO events(uid,kind,title,message,time,task_device) VALUES(?,'task_end',?,?,?,?)");
  const exists=db.prepare("SELECT 1 FROM events WHERE uid=? AND task_device=? AND kind='task_end' AND time=? AND message=?");
  const name=db.prepare('SELECT name FROM device_names WHERE device=?');
  const recent=db.prepare(`SELECT title FROM events WHERE uid=? AND kind='task_end' AND time>=?
    AND task_device IN (SELECT value FROM json_each(?)) ORDER BY time DESC,id DESC LIMIT 3`);
  const reset=db.prepare('DELETE FROM device_task_state WHERE device IN (SELECT id FROM devices WHERE uid=?)');
  function record(uid,device,defaultName,kind,time){
    const [label,message]=taskLabels[kind];
    if(!exists.get(uid,device,time,message))
      insert.run(uid,(name.get(device)?.name??defaultName)+' · '+label,message,time,device);
  }
  function observe(uid,device,defaultName,signals,states,checked){
    for(const {entity,kind,confirmedType} of signals){
      const item=states.get(entity);
      const previous=read.get(device,entity,kind);
      if(kind==='zeo'){
        const phase=washerTaskPhase(item);
        const time=Date.parse(item?.last_changed||item?.last_updated);
        if(!phase||previous?.phase===phase||time>checked||
            previous&&Number.isFinite(time)&&time<previous.time)continue;
        const changed=Number.isFinite(time)?time:checked;
        if(phase==='done'&&previous?.phase==='running')record(uid,device,defaultName,kind,changed);
        save.run(device,entity,kind,phase,changed);
        continue;
      }
      const type=item?.attributes?.event_type;
      const valid=isAvailable(item)&&(kind==='vacuum'||type&&type===confirmedType||xiaomiType(type)===kind);
      const time=valid?Date.parse(item.state):NaN;
      // Take a baseline even before the device has reported its first task.
      if(!previous)save.run(device,entity,kind,'',checked);
      else if(time>previous.time&&time<=checked){
        record(uid,device,defaultName,kind,time);
        save.run(device,entity,kind,'',time);
      }
    }
  }
  return {observe,reset:uid=>reset.run(uid),recent:(uid,ids,after)=>recent.all(uid,after,JSON.stringify(ids))};
}
