import {createHash} from 'node:crypto';
import {isAvailable,listControls} from './controls.mjs';

const models={D4SH:'feeder',D4SH2:'feeder','D4SH-2':'feeder',CTW3:'fountain'};
const commonSwitches={indicatorLight:'indicator_light',doNotDisturb:'do_not_disturb',childLock:'child_lock'};
const feederSwitches={camera:'camera',microphone:'microphone',nightVision:'night_vision',tracking:'pet_tracking',
  videoTimestamp:'video_timestamp',...commonSwitches,feedSound:'feed_sound',feedTone:'feed_tone',
  voiceDispense:'voice_dispense',shortageAlarm:'shortage_alarm',dispensingNotification:'dispensing_notif',
  refillNotification:'refill_notif',visitNotification:'pet_visit_notif',eatNotification:'pet_eat_notif',
  motionNotification:'move_notif',batteryNotification:'low_battery_notif',desiccantNotification:'desiccant_notif',
  planEnabled:'feeding_schedule'};
const fountainSwitches={...commonSwitches,lowWaterNotification:'lack_liquid_notify',systemNotification:'system_notification'};
const feederSettings={surplusLevel:'surplus_level',eatSensitivity:'eat_detection_sensitivity',
  visitSensitivity:'pet_detection_sensitivity',motionSensitivity:'move_detection_sensitivity'};
const okEntity=/^\w+\.\w+$/;
const text=(v,max=80)=>typeof v==='string'?v.trim().slice(0,max):'';
const integer=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
const amount=v=>integer(v,0,10);
export const dayOffset=8*3600000;
export const dayMs=86400000;
export const localDay=(millis=Date.now())=>new Date(millis+dayOffset).toISOString().slice(0,10);
export const petkitControlAvailable=(entity,item)=>isAvailable(item)||entity.startsWith('button.')&&item?.state==='unknown';
export function validDay(day){
  if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
  const epoch=Date.parse(day);
  return Number.isFinite(epoch)&&new Date(epoch).toISOString().slice(0,10)===day;
}

function parseMeal(row){
  if(!row||!integer(row.hour,0,23)||!integer(row.minute,0,59)||!Array.isArray(row.values)||row.values.length!==2||!row.values.every(amount))return null;
  return {key:text(String(row.key??''),80),hour:row.hour,minute:row.minute,values:row.values,
    weekdays:Array.isArray(row.weekdays)?row.weekdays.filter(d=>integer(d,1,7)):null,label:text(row.label),
    enabled:row.enabled===true,today:row.today===true,status:text(row.status),readonly:row.readonly===true};
}

export function feedingPlan(state){
  if(!isAvailable(state)||!Array.isArray(state.attributes?.schedule))return null;
  const schedule=state.attributes.schedule.map(parseMeal);
  if(schedule.some(row=>!row))return null;
  const id=Number(state.attributes.device_id);
  const editable=schedule.every(row=>row.key)&&new Set(schedule.map(row=>row.key)).size===schedule.length;
  const revision=createHash('sha256').update(JSON.stringify(schedule.map(({status,today,...row})=>row))).digest('hex');
  return {enabled:state.state==='on',schedule,revision,editable:editable&&Number.isSafeInteger(id)&&id>0,
    mediaId:Number.isSafeInteger(id)&&id>0?String(id):null};
}

export function nextMeal(plan,millis=Date.now()){
  if(!plan?.enabled)return null;
  const time=new Date(millis+dayOffset);
  const weekday=time.getUTCDay()||7;
  const minutes=time.getUTCHours()*60+time.getUTCMinutes();
  const first=[...plan.schedule].sort((a,b)=>a.hour-b.hour||a.minute-b.minute);
  for(let day=0;day<=7;day++){
    const iso=(weekday+day-1)%7+1;
    const row=first.find(m=>m.enabled&&(!m.weekdays||m.weekdays.includes(iso))&&
      (day>0||(m.status!=='skipped'&&m.hour*60+m.minute>minutes)));
    if(row)return {at:localDay(millis+day*dayMs),hour:row.hour,minute:row.minute,label:row.label};
  }
  return null;
}

export function petkitProfile(device,entries,states){
  const code=String(device.model_id||device.model||'').trim().toUpperCase();
  const kind=models[code]||(/^YUMSHARE DUAL[- ]HOPPER\b|^双子星/.test(code)?'feeder':
    /^(?:EVERSWEET MAX(?: CORDLESS)?|智能饮水机 MAX2?)(?:\s+\(CTW3\))?$/.test(code)?'fountain':null);
  if(!kind)return null;
  const lookup=(domain,...keys)=>entries.find(e=>!e.hidden_by&&!e.disabled_by&&e.entity_id.startsWith(domain+'.')&&keys.includes(e.translation_key));
  const state=(domain,...keys)=>states.get(lookup(domain,...keys)?.entity_id);
  const read=(domain,...keys)=>{
    const item=state(domain,...keys);
    return isAvailable(item)&&typeof item.state==='string'&&!['None','null'].includes(item.state)?item.state:null;
  };
  const on=(domain,...keys)=>({on:true,off:false})[read(domain,...keys)]??null;
  const n=(...keys)=>{
    const raw=read('sensor',...keys);
    return raw!==null&&Number.isFinite(Number(raw))&&Number(raw)>=0?Number(raw):null;
  };
  const action=(domain,key)=>{
    const id=lookup(domain,key)?.entity_id;
    return okEntity.test(id||'')?{entity:id,available:petkitControlAvailable(id,states.get(id))}:null;
  };
  const switches=Object.fromEntries(Object.entries(kind==='feeder'?feederSwitches:fountainSwitches).flatMap(([id,key])=>{
    const item=action('switch',key);
    return item?[[id,{...item,on:on('switch',key)}]]:[];
  }));
  const fault=read('sensor','error_message');
  const alarms={fault:fault==='No error'?null:fault};
  if(kind==='feeder'){
    const plan=feedingPlan(state('switch','feeding_schedule'));
    const haDevice=typeof device.id==='string'&&/^[a-f0-9]{32}$/.test(device.id)?device.id:null;
    const settings=Object.fromEntries(Object.entries(feederSettings).flatMap(([id,key])=>{
      const target=action('select',key),item=states.get(target?.entity);
      const option=item&&listControls(item).find(row=>row.key==='option');
      return option?[[id,{...target,value:option.value,choices:option.choices}]]:[];
    }));
    return {kind,...alarms,haDevice,plan,mediaId:plan?.mediaId||null,next:nextMeal(plan),
      camera:action('camera','camera'),switches,feeding:on('binary_sensor','feeding'),
      hoppers:[1,2].map(i=>({low:on('binary_sensor','food_level_'+i,'food_level_hopper_'+(i===1?'one':'two')),
        total:n('total_dispensed_hopper_'+i),planned:n('total_planned_hopper_'+i),manual:n('manual_dispensed_hopper_'+i),
        feed:action('text','manual_feed_dual_h'+i)})),
      dispenses:n('times_dispensed'),eats:n('times_eaten'),bowl:n('food_bowl_percentage'),power:read('sensor','power_type'),
      desiccant:n('desiccant_left_days'),battery:n('battery_level'),resetDesiccant:action('button','reset_desiccant'),
      cancelFeed:action('button','cancel_manual_feed'),settings,foodReplenished:action('button','food_replenished'),
      playSound:action('button','play_sound')};
  }
  const power=action('switch','power'),pause=action('button','pause'),resume=action('button','resume');
  // The integration enables only the matching pause or resume button when it knows the power state.
  const running=on('switch','power')??(pause&&resume&&pause.available!==resume.available?pause.available:null);
  return {kind,...alarms,waterLow:on('binary_sensor','lack_warning'),pump:on('binary_sensor','pump_running'),
    drinkCount:n('drink_times'),filter:n('filter_percent'),filterDays:n('filter_left_days'),
    filterLow:on('binary_sensor','replace_filter'),battery:n('battery'),batteryLow:on('binary_sensor','low_battery'),
    ac:on('binary_sensor','on_ac_power'),updated:Date.parse(read('sensor','last_update'))||null,
    switches,power,pause,resume,running,drinkAverage:n('drink_time_avg'),
    resetFilter:action('button','reset_filter')};
}

export function mealRequest(kind,payload,plan){
  if(!plan?.editable||payload.revision!==plan.revision)return null;
  const device_id=Number(plan.mediaId);
  const key=payload.key;
  const row=plan.schedule.find(m=>m.key===key&&!m.readonly);
  if(kind==='remove')return row?{service:'remove_feeding_schedule_entry',data:{device_id,key}}:null;
  if(kind!=='add'&&(kind!=='edit'||!row))return null;
  const {hour,minute,values,weekdays}=payload;
  const label=text(payload.label,30);
  if(!label||!integer(hour,0,23)||!integer(minute,0,59)||!Array.isArray(values)||values.length!==2||!values.every(amount)||
     !values.some(Boolean)||!Array.isArray(weekdays)||!weekdays.length||!weekdays.every(day=>integer(day,1,7)))return null;
  return {service:kind==='add'?'add_feeding_schedule_entry':'edit_feeding_schedule_entry',
    data:{device_id,...(row&&{key}),hour,minute,values,weekdays:[...new Set(weekdays)],label}};
}
