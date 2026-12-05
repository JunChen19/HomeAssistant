import {dayMs,dayOffset} from './petkit.mjs';

const lowThreshold=20, recoveryThreshold=25;
const confirmationDelay=15*60000, reminderTime=9*3600000;
const label='电池电量低';

export const batteryDayStart=at=>Math.floor((at+dayOffset)/dayMs)*dayMs-dayOffset;

function readingFor(row,stale=false){
  if(stale||!row.reading)return null;
  const reading=JSON.parse(row.reading);
  // A missing percentage must not be interpreted as recovery by a binary sensor with a different threshold.
  return row.mode==='percent'&&reading.mode==='binary'?null:reading;
}

function measured(reading){
  return reading.mode==='percent'?`当前电量 ${reading.value}%`:'设备报告电池电量低';
}

export function createBatteryAlerts(db,event){
  db.exec(`CREATE TABLE IF NOT EXISTS battery_alerts(
    device INTEGER PRIMARY KEY REFERENCES devices ON DELETE CASCADE,
    mode TEXT NOT NULL, low_since INTEGER, opened INTEGER
  )`);
  const devices=db.prepare(`SELECT s.device, coalesce(n.name,d.name) AS name,
    json_extract(s.snapshot,'$.batteryAlert') AS reading, a.mode, a.low_since, a.opened
    FROM discovered s JOIN devices d ON d.id=s.device LEFT JOIN device_names n ON n.device=s.device
    LEFT JOIN battery_alerts a ON a.device=s.device
    WHERE s.uid=? AND s.listed=1 AND (a.device IS NOT NULL OR reading IS NOT NULL)
    ORDER BY name,s.device`);
  const save=db.prepare(`INSERT INTO battery_alerts(device,mode,low_since,opened) VALUES(?,?,?,?)
    ON CONFLICT(device) DO UPDATE SET mode=excluded.mode,low_since=excluded.low_since,opened=excluded.opened`);
  const remove=db.prepare('DELETE FROM battery_alerts WHERE device=?');
  const removeUnlisted=db.prepare('DELETE FROM battery_alerts WHERE device IN (SELECT device FROM discovered WHERE uid=? AND listed=0)');
  const discardPending=db.prepare(`DELETE FROM battery_alerts WHERE opened IS NULL
    AND device IN (SELECT device FROM discovered WHERE uid=?)`);
  const sentToday=db.prepare("SELECT 1 FROM events WHERE uid=? AND kind='reminder' AND time>=? LIMIT 1");

  return {
    pause(uid){discardPending.run(uid);},
    observe(uid,at,continuous){
      removeUnlisted.run(uid);
      const start=batteryDayStart(at);
      const due=[];
      for(const row of devices.all(uid)){
        const signal=readingFor(row);
        const valid=signal?.value!=null;
        const low=valid&&(signal.mode==='percent'?signal.value<=lowThreshold:signal.value);
        const recovered=valid&&(signal.mode==='percent'?signal.value>=recoveryThreshold:!signal.value);
        const charging=Boolean(signal?.charging);
        const title=`${row.name} · ${label}`;
        let opened=row.opened, lowSince=null;

        if(opened!==null&&recovered){
          const message=signal.mode==='percent'?`电量已恢复至 ${signal.value}%。`:'设备已解除低电量状态。';
          event(uid,-row.device,'recovery',`${row.name} · 电池电量恢复`,message,at);
          opened=null;
        }else if(opened===null&&low&&!charging){
          lowSince=(continuous&&signal.mode===row.mode?row.low_since:null)??at;
          if(at-lowSince>=confirmationDelay){
            event(uid,-row.device,'alarm',title,`${measured(signal)}，请充电或更换电池。`,at);
            opened=at;
            lowSince=null;
          }
        }

        if(opened!==null&&opened<start&&valid&&!charging){
          const level=signal.mode==='percent'?`（${signal.value}%）`:'';
          due.push(row.name+level);
        }
        if(opened===null&&lowSince===null){
          if(row.mode!==null)remove.run(row.device);
        }else{
          const mode=signal?.mode??row.mode;
          if(mode!==row.mode||opened!==row.opened||lowSince!==row.low_since)save.run(row.device,mode,lowSince,opened);
        }
      }

      if(due.length&&at>=start+reminderTime&&!sentToday.get(uid,start)){
        event(uid,null,'reminder',`电池电量提醒 · ${due.length} 台设备`,`${due.join('、')}仍待处理，请充电或更换电池。`,at);
      }
    },
    rules(uid,stale){
      return devices.all(uid).map(row=>{
        const signal=readingFor(row,stale);
        const value=signal?.value??null;
        const state=typeof value==='number'?`${value}%`:value===null?'unavailable':value?'on':'off';
        return {id:-row.device,device:row.device,label,state,bad:'on',good:'off',active:Number(row.opened!==null),
          available:Number(value!==null),battery:{value,charging:Boolean(signal?.charging)}};
      });
    }
  };
}
