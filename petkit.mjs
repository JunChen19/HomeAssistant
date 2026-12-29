import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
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
const runFile=promisify(execFile);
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
    enabled:row.enabled===true,today:row.today===true,status:text(row.status),nativeStatus:text(row.native_status),readonly:row.readonly===true};
}

export function feedingPlan(state){
  if(!isAvailable(state)||!Array.isArray(state.attributes?.schedule))return null;
  const schedule=state.attributes.schedule.map(parseMeal);
  if(schedule.some(row=>!row))return null;
  const id=Number(state.attributes.device_id);
  const editable=schedule.every(row=>row.key)&&new Set(schedule.map(row=>row.key)).size===schedule.length;
  const revision=createHash('sha256').update(JSON.stringify(schedule.map(({status,nativeStatus,today,...row})=>row))).digest('hex');
  return {enabled:state.state==='on',schedule,revision,editable:editable&&Number.isSafeInteger(id)&&id>0,
    skipToday:state.attributes.capabilities?.today_skip===true,
    mediaId:Number.isSafeInteger(id)&&id>0?String(id):null};
}

export function mealTimeline(plan,millis=Date.now()){
  const timeline={past:null,upcoming:[]};
  if(!plan?.enabled)return timeline;
  const date=new Date(millis+dayOffset);
  const midnight=Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate())-dayOffset;
  const schedule=plan.schedule.filter(row=>row.enabled).sort((a,b)=>a.hour-b.hour||a.minute-b.minute);
  if(!schedule.length)return timeline;
  // A weekly plan with only one occurrence needs up to five weeks for five future meals.
  for(let offset=-7;offset<=35&&timeline.upcoming.length<5;offset++){
    const start=midnight+offset*dayMs,week=new Date(start+dayOffset).getUTCDay()||7;
    for(const row of schedule){
      if(row.weekdays&&!row.weekdays.includes(week))continue;
      const at=start+(row.hour*60+row.minute)*60000;
      const occurrence={at,day:localDay(at),key:row.key,label:row.label,values:row.values,
        status:offset===0&&row.today?row.status:'',nativeStatus:offset===0&&row.today?row.nativeStatus:'',
        canSkip:plan.skipToday&&!!plan.mediaId&&!!row.key&&!row.readonly&&at>millis&&
          (offset>0||row.today&&row.status==='pending')};
      if(at<=millis){timeline.past=occurrence;continue;}
      timeline.upcoming.push(occurrence);
      if(timeline.upcoming.length===5)break;
    }
  }
  return timeline;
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
    const camera=action('camera','camera');
    if(camera){
      // The integration may mark a stalled stream unavailable even though
      // camera/stream still works. Require HA's CameraEntityFeature.STREAM.
      const current=states.get(camera.entity),features=current?.attributes?.supported_features;
      camera.retryable=current?.state==='unavailable'&&current.attributes?.restored!==true&&
        Number.isSafeInteger(features)&&features>0&&Boolean(features&2)&&switches.camera?.on===true;
    }
    const settings=Object.fromEntries(Object.entries(feederSettings).flatMap(([id,key])=>{
      const target=action('select',key),item=states.get(target?.entity);
      const option=item&&listControls(item).find(row=>row.key==='option');
      return option?[[id,{...target,value:option.value,choices:option.choices}]]:[];
    }));
    return {kind,...alarms,haDevice,plan,mediaId:plan?.mediaId||null,next:nextMeal(plan),
      camera,switches,feeding:on('binary_sensor','feeding'),eating:on('binary_sensor','eating'),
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
  return {kind,...alarms,waterLow:on('binary_sensor','lack_warning'),pump:on('binary_sensor','pump_running'),drinking:on('binary_sensor','drinking'),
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

export function petkitCameraProblem(status,profile,live=false){
  if(status==='offline')return '喂食器已离线，请检查电源和网络。';
  if(status!=='online'||profile.stale)return '暂时无法确认喂食器状态，请同步设备。';
  if(profile.switches?.camera?.on===false)return '相机已关闭，请先打开喂食器的相机开关。';
  if(!profile.camera)return 'Home Assistant 未提供喂食器相机。';
  if(!profile.camera.available&&!(live&&profile.camera.retryable&&profile.switches?.camera?.on===true))
    return 'Home Assistant 中的喂食器相机暂不可用。';
}

// Only these local messages may be sent to a player. HA errors can include
// entity names, stream URLs, credentials or other details of the household.
export class PetkitStreamError extends Error{
  constructor(message,status=502){super(message);this.status=status;}
}

function streamRefusal(error){
  if(error?.code==='unauthorized')return 'Home Assistant 未授权访问喂食器相机。';
  if(error?.code==='unknown_command')return 'Home Assistant 不支持相机直播请求。';
  if(error?.message==='Timeout getting stream source')return 'Home Assistant 获取相机视频源超时。';
  switch(error?.translation_key){
    case 'camera_off':return 'Home Assistant 报告相机已关闭。';
    case 'camera_not_found':return 'Home Assistant 未找到喂食器相机，请同步设备。';
    case 'stream_not_supported':return 'Home Assistant 无法为这台相机提供 HLS 直播。';
    default:return 'Home Assistant 未能启动直播，请检查小佩集成和相机状态。';
  }
}

export function cameraStreamPath(base,token,supervisor,entity,signal){
  if(signal?.aborted)return Promise.reject(signal.reason);
  const endpoint=new URL(base+(supervisor?'/websocket':'/api/websocket'));
  endpoint.protocol=endpoint.protocol==='https:'?'wss:':'ws:';
  return new Promise((resolve,reject)=>{
    const socket=new WebSocket(endpoint);
    let done=false;
    const close=(value,error)=>{
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      socket.close();
      if(error)reject(error);
      else resolve(value);
    };
    const fail=(message,status)=>close(null,new PetkitStreamError(message,status));
    const cancel=()=>close(null,signal.reason);
    const timer=setTimeout(()=>fail('等待 Home Assistant 返回相机直播地址超时。',504),12000);
    signal?.addEventListener('abort',cancel,{once:true});
    socket.addEventListener('error',()=>fail('无法连接 Home Assistant 相机服务。'));
    socket.addEventListener('close',()=>fail('Home Assistant 在启动直播时断开了连接。'));
    socket.addEventListener('message',event=>{
      try{
        const message=JSON.parse(event.data);
        if(message.type==='auth_required')socket.send(JSON.stringify({type:'auth',access_token:token}));
        if(message.type==='auth_invalid')fail('Home Assistant 身份验证失败，请检查连接授权。');
        if(message.type==='auth_ok')socket.send(JSON.stringify({id:1,type:'camera/stream',entity_id:entity,format:'hls'}));
        if(message.type==='result'&&message.id===1){
          if(!message.success)return fail(streamRefusal(message.error));
          const path=message.result?.url;
          if(typeof path!=='string'||!/^\/api\/hls\/[a-f0-9]{1,128}\/(?:master_)?playlist\.m3u8$/.test(path))
            return fail('Home Assistant 返回的直播地址格式不受支持。');
          close(path);
        }
      }catch{fail('无法解析 Home Assistant 的相机响应。');}
    });
  });
}

export async function readCameraAsset(directory,token,file,signal,query=''){
  const playlist=file.endsWith('.m3u8'),init=file==='init.mp4';
  const label=playlist?'直播清单':init?'视频初始化数据':'直播片段';
  const max=playlist?128*1024:init?512*1024:12*1024*1024;
  try{
    const response=await fetch(directory+file+query,{headers:{Authorization:'Bearer '+token},redirect:'error',signal});
    if(!response.ok){
      await response.body?.cancel();
      const {status}=response;
      if(status===401||status===403)throw new PetkitStreamError('Home Assistant 拒绝访问相机直播，请检查授权。');
      if(status===404&&file==='master_playlist.m3u8')
        throw new PetkitStreamError('Home Assistant 未提供相机直播流（404），请检查小佩集成和相机状态。',404);
      if(status===404)throw new PetkitStreamError('Home Assistant 未提供'+label+'（404）。',404);
      if(status===400&&query)throw new PetkitStreamError('Home Assistant 暂不支持请求的直播片段。',400);
      throw new PetkitStreamError('Home Assistant 读取'+label+'失败（'+status+'）。');
    }
    const parts=[];
    let size=0;
    for await(const part of response.body||[]){
      size+=part.length;
      if(size>max)throw new PetkitStreamError('Home Assistant 返回的'+label+'过大。');
      parts.push(part);
    }
    if(!size)throw new PetkitStreamError('Home Assistant 返回的'+label+'为空。');
    return Buffer.concat(parts,size);
  }catch(error){
    if(error instanceof PetkitStreamError)throw error;
    if(signal.reason?.name==='TimeoutError'){
      if(file==='master_playlist.m3u8')
        throw new PetkitStreamError('等待 Home Assistant 提供首段直播画面超时，请检查小佩集成和相机状态。',504);
      throw new PetkitStreamError('等待 Home Assistant 返回'+label+'超时。',504);
    }
    if(signal.aborted)throw signal.reason;
    throw new PetkitStreamError('读取'+label+'时与 Home Assistant 的连接中断。');
  }
}

export async function cameraLiveFrame(base,token,supervisor,entity,ffmpeg=process.env.NEST_TEST_FFMPEG||'ffmpeg'){
  const endpoint=await cameraStreamPath(base,token,supervisor,entity);
  const directory=base+endpoint.slice(0,endpoint.lastIndexOf('/')+1);
  const signal=AbortSignal.timeout(18000);
  const read=file=>readCameraAsset(directory,token,file,signal);
  // The master playlist waits for the stream to produce its first complete segment.
  await read('master_playlist.m3u8');
  const playlist=(await read('playlist.m3u8')).toString();
  let segment;
  for(const line of playlist.split(/\r?\n/)){
    const complete=/^(?:\.\/)?(segment\/\d+\.m4s)$/.exec(line);
    const independent=/^#EXT-X-PART:[^\r\n]*URI="(?:\.\/)?(segment\/\d+\.\d+\.m4s)",INDEPENDENT=YES$/.exec(line);
    if(complete||independent)segment=(complete||independent)[1];
  }
  if(!segment)throw new PetkitStreamError('Home Assistant 的直播清单中还没有可用画面。');
  const parts=await Promise.all([read('init.mp4'),read(segment)]);
  const job=runFile(ffmpeg,['-hide_banner','-loglevel','error','-f','mp4','-i','pipe:0','-map','0:v:0','-frames:v','1',
    '-vf',"scale='min(960,iw)':-2",'-c:v','mjpeg','-threads','1','-f','image2pipe','pipe:1'],
    {encoding:'buffer',maxBuffer:2*1024*1024,timeout:7000,windowsHide:true});
  job.child.stdin.on('error',()=>{});
  job.child.stdin.end(Buffer.concat(parts));
  const {stdout}=await job;
  if(stdout.length<4||stdout[0]!==0xff||stdout[1]!==0xd8)throw Error('Missing live image');
  return stdout;
}
