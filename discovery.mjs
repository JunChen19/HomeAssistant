import {isAvailable,listControls} from './controls.mjs';
import {petkitProfile} from './petkit.mjs';
import {roborockControlGroup} from './roborock.mjs';
import {washerEntities} from './washer-history.mjs';
import {taskSignals} from './device-tasks.mjs';
import {neakasaControls,neakasaEntityKey,neakasaProfile} from './neakasa.mjs';
import {xiaomiImage,xiaomiIsInfraredTv,xiaomiProfile,xiaomiRemoteControl} from './xiaomi.mjs';

const sourceDefinitions = {
  xiaomi_home: {name:'米家',integration:'Xiaomi Home',icon:'plug'},
  petkit: {name:'小佩 PETKIT',integration:'Petkit',icon:'feeder'},
  neakasa: {name:'Neakasa',integration:'Neakasa',icon:'litter'},
  roborock: {name:'石头 Roborock',integration:'Roborock',icon:'vacuum'}
};
export const brandSources=Object.entries(sourceDefinitions).map(([id,data])=>({id,...data}));

const alarmKeys={
  petkit:{
    food_level:'粮仓缺粮',food_level_1:'1 号粮仓缺粮',food_level_2:'2 号粮仓缺粮',
    food_level_hopper_one:'1 号粮仓缺粮',food_level_hopper_two:'2 号粮仓缺粮',
    lack_warning:'饮水机缺水',waste_bin:'集便仓已满',sand_lack:'猫砂不足'
  },
  neakasa:{bin_full:'集便仓已满'},
  roborock:{
    water_shortage:'扫地机缺水',dirty_box_full:'污水箱已满',clean_box_empty:'清水箱缺水',clean_fluid_empty:'清洁液不足',
    detergent_empty:'洗衣液不足',softener_empty:'柔顺剂不足'
  },
  xiaomi_home:{water_tank_full:'水箱已满',water_shortage:'缺水'}
};
const visibleDomains=new Set(['sensor','binary_sensor','climate','humidifier','fan','light','switch','media_player','camera','event','vacuum','water_heater','cover','number','select','lock','valve']);
const namedStates={on:'开启',off:'关闭',idle:'待机',docked:'在基座',cleaning:'清扫中',returning:'回充中',playing:'播放中',paused:'暂停',standby:'待机',error:'故障',unavailable:'不可用',unknown:'未知',open:'已打开',closed:'已关闭',opening:'打开中',closing:'关闭中',locked:'已上锁',unlocked:'已解锁',heat:'制热',cool:'制冷',heat_cool:'冷暖自动',auto:'自动',dry:'除湿',fan_only:'送风'};
const measurements={
  climate:[['current_temperature','当前温度','temperature'],['current_humidity','当前湿度','%']],
  humidifier:[['current_humidity','当前湿度','%']],
  water_heater:[['current_temperature','当前水温','temperature']],
  vacuum:[['battery_level','电池电量','%']],
};
const tidy=(value,size=180)=>typeof value==='string'?value.trim().slice(0,size):'';

function platformOf(device,entries,configEntries){
  for(const id of device.config_entries||[]){
    const domain=configEntries.get(id)?.domain;
    if(sourceDefinitions[domain])return domain;
  }
  return entries.find(r=>sourceDefinitions[r.platform])?.platform||
    device.identifiers?.find(x=>sourceDefinitions[x[0]])?.[0];
}
function photo(source,model,entries){
  if(source==='roborock')return /washer|zeo|washing/.test(model+' '+entries.map(e=>e.translation_key).join(' '))?'washer':'vacuum';
  if(source==='petkit'){
    const keys=entries.map(e=>e.translation_key);
    if(keys.includes('lack_warning')||keys.includes('pump_running'))return 'fountain';
    if(keys.includes('waste_bin')||keys.includes('sand_lack'))return 'litter';
    return 'feeder';
  }
  return 'generic';
}
function alarmFor(source,entry,item){
  if(!entry.entity_id.startsWith('binary_sensor.'))return null;
  const spec=source==='xiaomi_home'?entry.entity_id.match(/_(water_tank_full|water_shortage)_p_\d+_\d+$/)?.[1]:null;
  const key=source==='neakasa'?neakasaEntityKey(entry):entry.translation_key||spec;
  const label=alarmKeys[source]?.[key];
  if(label)return {key:entry.id||entry.unique_id||entry.entity_id,entity:entry.entity_id,label,bad:'on',good:'off'};
  if(source==='xiaomi_home'&&item?.attributes?.device_class==='problem'){
    return {key:entry.id||entry.unique_id||entry.entity_id,entity:entry.entity_id,label:tidy(item.attributes.friendly_name)||'设备故障',bad:'on',good:'off'};
  }
  return null;
}
const entityName=(entry,item)=>tidy(entry.name)||tidy(item.attributes?.friendly_name)||tidy(entry.original_name)||entry.entity_id;
function readingsFor(entry,item,temperatureUnit){
  const domain=entry.entity_id.split('.')[0];
  if(!item||!visibleDomains.has(domain))return [];
  const state=tidy(item.state,100),attr=item.attributes||{};
  const unit=tidy(attr.unit_of_measurement,16);
  const available=isAvailable(item),updated=Date.parse(item.last_updated)||null;
  const value=Object.hasOwn(namedStates,state)?namedStates[state]:state;
  const rows=[{name:entityName(entry,item),value:value+(available&&unit?' '+unit:''),available,updated}];
  if(entry.platform==='xiaomi_home'&&available){
    for(const [key,name,measureUnit] of measurements[domain]||[]){
      if(!Number.isFinite(attr[key]))continue;
      const suffix=measureUnit==='temperature'?tidy(attr.temperature_unit||temperatureUnit,16):measureUnit;
      rows.push({name,value:attr[key]+(suffix?' '+suffix:''),available,updated});
    }
  }
  return rows;
}
function controlsFor(entry,item,list=listControls){
  if(!item||entry.hidden_by||entry.entity_category)return null;
  const operations=list(item);
  if(!operations.length)return null;
  return {entity:entry.entity_id,name:entityName(entry,item),available:isAvailable(item),operations};
}

function integrationLoaded(entry,configEntries){
  return !entry.config_entry_id||configEntries.get(entry.config_entry_id)?.state==='loaded';
}

function batteryPercent(value){
  if(typeof value==='string'&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))value=Number(value);
  return Number.isFinite(value)&&value>=0&&value<=100?value:null;
}

function batteryAlertFor(source,entries,states,petkitKind,knownOffline){
  const percentages=[],attributes=[],low=[];
  const feederPower={on_battery_low:true,on_battery:false};
  const vacuum=source==='roborock'&&entries.find(e=>e.entity_id.startsWith('vacuum.'));
  const vacuumState=vacuum&&states.get(vacuum.entity_id);
  const petkitStatus=source==='petkit'&&entries.find(e=>e.entity_id.startsWith('sensor.')&&e.translation_key==='device_status');
  const offline=knownOffline||Boolean(vacuum&&(!isAvailable(vacuumState)||vacuumState.attributes?.restored===true))||
    Boolean(petkitStatus&&states.get(petkitStatus.entity_id)?.state==='offline');
  let power,charging=vacuumState?.state==='charging';
  for(const entry of entries){
    const domain=entry.entity_id.split('.')[0];
    const item=states.get(entry.entity_id),attrs=item?.attributes||{};
    const value=!offline&&isAvailable(item)&&attrs.restored!==true?item.state:null;
    const deviceClass=attrs.device_class??entry.device_class??entry.original_device_class;
    const key=entry.translation_key;
    const percentKey=petkitKind==='feeder'&&key==='battery_level'||petkitKind==='fountain'&&key==='battery'||vacuum&&key==='battery';
    if(domain==='sensor'&&(deviceClass==='battery'||percentKey)){
      const unit=attrs.unit_of_measurement??entry.unit_of_measurement;
      percentages.push(unit==null||unit==='%'?batteryPercent(value):null);
    }
    // Both integrations have exposed battery_level as an entity attribute as well as a sensor.
    if((source==='xiaomi_home'&&visibleDomains.has(domain)||source==='roborock'&&domain==='vacuum')&&Object.hasOwn(attrs,'battery_level')){
      attributes.push(value===null?null:batteryPercent(attrs.battery_level));
    }
    if(domain==='binary_sensor'&&(deviceClass==='battery'||petkitKind==='fountain'&&key==='low_battery')){
      low.push(value==='on'?true:value==='off'?false:null);
    }
    if(petkitKind==='feeder'&&domain==='sensor'&&key==='power_type'){
      // Mains power alone says nothing about the health of the backup battery.
      power=Object.hasOwn(feederPower,value)?feederPower[value]:null;
    }
    if(vacuum&&(domain==='sensor'&&key==='status'&&value==='charging'||domain==='binary_sensor'&&deviceClass==='battery_charging'&&value==='on')){
      charging=true;
    }
  }
  charging=!offline&&charging;
  if(percentages.length||attributes.length){
    return {mode:'percent',value:percentages.find(value=>value!==null)??attributes.find(value=>value!==null)??null,charging};
  }
  if(low.length||power!==undefined){
    return {mode:'binary',value:low.find(value=>value!==null)??power??null,charging};
  }
  return null;
}

function roborockReading(item){
  const value=tidy(item?.state,100);
  if(!value||!isAvailable(item)||value==='null')return null;
  return {value,unit:tidy(item.attributes?.unit_of_measurement,16)};
}

function roborockProfile(device,entries,docks,states,configEntries,parentVacuum,parentEntries){
  const state=(domain,key,rows=entries)=>states.get(rows.find(e=>
    e.entity_id.startsWith(domain+'.')&&(e.translation_key===key||
      key==='battery'&&states.get(e.entity_id)?.attributes?.device_class==='battery'))?.entity_id);
  const reading=(domain,key,rows)=>roborockReading(state(domain,key,rows));
  const sensor=(key,rows)=>reading('sensor',key,rows);
  const vacuum=entries.find(e=>e.entity_id.startsWith('vacuum.'));
  if(vacuum){
    const current=states.get(vacuum.entity_id);
    const selected=reading('select','selected_map')?.value;
    const maps=entries.filter(e=>/^image\.\w+$/.test(e.entity_id)&&!e.hidden_by&&integrationLoaded(e,configEntries))
      .map(e=>{
        const image=states.get(e.entity_id);
        // An image entity's state is the image timestamp. Attribute changes can just be token rotation.
        const updated=Date.parse(image?.state);
        if(!Number.isFinite(updated)||!isAvailable(image))return null;
        const names=[e.original_name,e.name,image.attributes?.friendly_name].map(name=>tidy(name)).filter(Boolean);
        const matches=!!selected&&(names.includes(selected)||Boolean(e.unique_id?.endsWith('_map_'+selected)));
        return {entity:e.entity_id,updated,name:names[0]||'',selected:matches};
      }).filter(Boolean);
    maps.sort((a,b)=>Number(b.selected)-Number(a.selected)||b.updated-a.updated);
    const map=maps[0];
    const baseEntries=[...entries,...docks.flatMap(dock=>dock.entries)];
    const level=current?.attributes?.battery_level;
    return {
      kind:'vacuum',activity:roborockReading(current)?.value||'',status:sensor('status')?.value,
      battery:sensor('battery')||(isAvailable(current)&&Number.isFinite(level)?{value:String(level),unit:'%'}:null),
      area:sensor('cleaning_area'),duration:sensor('cleaning_time'),
      currentRoom:sensor('current_room',entries.filter(e=>!e.hidden_by&&integrationLoaded(e,configEntries)))?.value,
      fault:sensor('vacuum_error')?.value,dockFault:sensor('dock_error',baseEntries)?.value,
      brush:sensor('main_brush_time_left',baseEntries),sideBrush:sensor('side_brush_time_left',baseEntries),
      filter:sensor('filter_time_left',baseEntries),progress:sensor('clean_percent')||sensor('cleaning_progress'),
      sensorLife:sensor('sensor_time_left',baseEntries),strainer:sensor('strainer_time_left',baseEntries),
      cleaningBrush:sensor('cleaning_brush_time_left',baseEntries),mopDryingTime:sensor('mop_drying_remaining_time',baseEntries),
      dockKeys:docks.map(dock=>dock.key),
      map:map?{entity:map.entity,name:map.name,updated:map.updated}:null,
    };
  }
  if(parentVacuum)return {
    kind:'dock',activity:roborockReading(states.get(parentVacuum.entity_id))?.value||'',dockFault:sensor('dock_error')?.value,
    status:sensor('status')?.value||sensor('status',parentEntries)?.value,
    strainer:sensor('strainer_time_left'),cleaningBrush:sensor('cleaning_brush_time_left'),
    mopDryingTime:sensor('mop_drying_remaining_time'),
  };
  const washer=/washer|zeo|washing|\bz1\b/i.test([device.model,device.model_id].filter(Boolean).join(' '))||
    entries.some(e=>['zeo_state','washing_left'].includes(e.translation_key));
  if(!washer)return null;
  const washerState=state('sensor','zeo_state');
  const washerActivity=roborockReading(washerState)?.value||'';
  const completedAt=['done','cloth_ready'].includes(washerActivity)?Date.parse(washerState.last_changed):NaN;
  return {
    kind:'washer',activity:washerActivity,remaining:sensor('washing_left'),
    ...(Number.isFinite(completedAt)&&{completedAt}),
    countdown:sensor('countdown'),fault:sensor('zeo_error')?.value,
    program:reading('select','program')?.value,mode:reading('select','mode')?.value,
    temperature:reading('select','temperature')?.value,spin:reading('select','spin_level')?.value,
    dryingMode:reading('select','drying_mode')?.value,rinseTimes:reading('select','rinse_times')?.value,
  };
}

const dockEntities=new Set([
  'binary_sensor.clean_box_empty','binary_sensor.dirty_box_full','binary_sensor.clean_fluid_empty',
  'sensor.dock_error','sensor.strainer_time_left','sensor.cleaning_brush_time_left','sensor.mop_drying_remaining_time',
  'select.dust_collection_mode','switch.dust_emptying','switch.mop_washing','switch.mop_drying',
  'switch.status_indicator','button.resolve_dock_error',
]);

function roborockRelationships(devices,entityMap,configEntries){
  const byDevice=new Map(),byIdentifier=new Map(),parents=new Map(),docks=new Map();
  for(const device of devices){
    const linked=entityMap.get(device.id)||[];
    if(device.entry_type==='service'||platformOf(device,linked,configEntries)!=='roborock')continue;
    const identifiers=(device.identifiers||[]).filter(([domain,id])=>domain==='roborock'&&typeof id==='string'&&id);
    const identifier=identifiers.length===1?identifiers[0][1]:null;
    const entries=linked.filter(e=>e.platform==='roborock');
    const integrations=[...new Set(device.config_entries||[])].filter(id=>{
      const config=configEntries.get(id);
      return config?.domain==='roborock'&&config.state==='loaded'&&!config.disabled_by;
    });
    const row={device,identifier,entries,integrations};
    byDevice.set(device.id,row);
    if(identifier){
      if(!byIdentifier.has(identifier))byIdentifier.set(identifier,[]);
      byIdentifier.get(identifier).push(row);
    }
  }
  const entriesFor=(row,entryId)=>row.entries.filter(e=>e.config_entry_id===entryId||(!e.config_entry_id&&row.integrations.length===1));
  const isVacuum=entry=>entry.entity_id.startsWith('vacuum.');
  const isDock=entry=>dockEntities.has(entry.entity_id.split('.')[0]+'.'+entry.translation_key);
  for(const dock of byDevice.values()){
    if(dock.entries.some(isVacuum)||!dock.entries.some(isDock))continue;
    let parent;
    if(dock.device.via_device_id){
      parent=byDevice.get(dock.device.via_device_id);
    }else if(dock.identifier?.endsWith('_dock')&&byIdentifier.get(dock.identifier).length===1){
      const candidates=byIdentifier.get(dock.identifier.slice(0,-5));
      if(candidates?.length===1)parent=candidates[0];
    }
    if(!parent||parent===dock)continue;
    const matches=parent.integrations.filter(id=>dock.integrations.includes(id)).flatMap(id=>{
      const parentEntries=entriesFor(parent,id).filter(entry=>integrationLoaded(entry,configEntries));
      const vacuums=parentEntries.filter(isVacuum);
      const entries=entriesFor(dock,id);
      return vacuums.length===1&&entries.some(isDock)?[{vacuum:vacuums[0],entries,parentEntries}]:[];
    });
    if(matches.length!==1)continue;
    const match=matches[0];
    parents.set(dock.device.id,match);
    if(!docks.has(parent.device.id))docks.set(parent.device.id,[]);
    docks.get(parent.device.id).push({key:'roborock:'+(dock.identifier||dock.device.id),entries:match.entries});
  }
  return {parents,docks};
}

export function discover(registry,states){
  const entityMap=new Map(), configEntries=new Map(registry.configEntries.map(e=>[e.entry_id,e]));
  const roomMap=new Map(registry.areas.map(a=>[a.area_id,a.name]));
  for(const e of registry.entities){
    if(!e.device_id||e.disabled_by||typeof e.entity_id!=='string')continue;
    if(!entityMap.has(e.device_id))entityMap.set(e.device_id,[]);
    entityMap.get(e.device_id).push(e);
  }
  const roborockLinks=roborockRelationships(registry.devices,entityMap,configEntries);
  const rows=new Map(),xiaomiInventory=registry.xiaomi||null;
  const cloud=new Map((xiaomiInventory?.devices||[]).map(d=>[d.id,d]));
  for(const d of registry.devices){
    const linked=entityMap.get(d.id)||[];
    const source=platformOf(d,linked,configEntries);
    if(!source)continue;
    const entries=linked.filter(e=>e.platform===source);
    const vendor=d.identifiers?.find(x=>x[0]===source&&x[1]!=null)?.[1];
    const details=source==='xiaomi_home'?cloud.get(vendor):null;
    if(d.entry_type==='service'&&!details)continue;
    const key=source+':'+(vendor||d.id);
    const model=tidy(d.model)||tidy(d.model_id)||tidy(details?.model);
    const name=tidy(d.name_by_user)||tidy(d.name)||tidy(details?.name)||'未命名设备';
    const activeEntries=entries.filter(e=>integrationLoaded(e,configEntries));
    const readings=entries.flatMap(e=>readingsFor(e,states.get(e.entity_id),registry.temperatureUnit)).slice(0,50);
    const docks=roborockLinks.docks.get(d.id)||[];
    const dock=roborockLinks.parents.get(d.id);
    const parentVacuum=dock?.vacuum;
    const roborock=source==='roborock'?roborockProfile(d,entries,docks,states,configEntries,parentVacuum,dock?.parentEntries):null;
    const washer=roborock?.kind==='washer'?washerEntities(activeEntries):null;
    const activityEntry=roborock?.kind==='vacuum'?entries.find(e=>e.entity_id.startsWith('vacuum.')):
      roborock?.kind==='washer'?entries.find(e=>e.entity_id.startsWith('sensor.')&&e.translation_key==='zeo_state'):parentVacuum;
    const activity=activityEntry&&integrationLoaded(activityEntry,configEntries)?states.get(activityEntry.entity_id):null;
    const petkit=source==='petkit'?petkitProfile(d,activeEntries,states):null;
    const neakasa=source==='neakasa'?neakasaProfile(activeEntries,states):null;
    // The Neakasa integration can register its cloud session as a separate
    // device. Keep it in the inventory, but don't place it as a litter box.
    const cloudSession=source==='neakasa'&&!neakasa&&
      entries.some(e=>e.translation_key==='cloud_session_status')&&
      entries.every(e=>['cloud_session_status','refresh_data'].includes(e.translation_key));
    const xiaomiModel=details?.model||d.model_id||model;
    const xiaomi=source==='xiaomi_home'?xiaomiProfile(name,xiaomiModel,activeEntries,states,registry.temperatureUnit):null;
    const controls=activeEntries.map(e=>{
      const item=states.get(e.entity_id);
      if(roborock)return !dock||dock.entries.includes(e)?roborockControlGroup(e,item,roborock.kind,activity):null;
      if(xiaomi){
        if(xiaomiIsInfraredTv(xiaomiModel)&&e.entity_id.startsWith('number.'))return null;
        return xiaomiRemoteControl(e,item,xiaomiModel)||controlsFor(e,item,listControls);
      }
      if(neakasa)return neakasaControls(e,item,neakasa);
      return null;
    }).filter(Boolean);
    const available=readings.some(r=>r.available)||
      controls.some(c=>c.available&&!c.remote&&(!neakasa||!c.entity.startsWith('button.')));
    const offline=details?.online===false||readings.length>0&&readings.every(r=>r.value==='不可用');
    const sourceConfigs=(d.config_entries||[]).map(id=>configEntries.get(id)).filter(config=>config?.domain===source);
    const enabled=!d.disabled_by&&(!sourceConfigs.length||sourceConfigs.some(config=>config.state==='loaded'&&!config.disabled_by));
    const monitoringEntries=activeEntries.filter(e=>!configEntries.get(e.config_entry_id)?.disabled_by);
    // Keep an existing incident open while the integration is disabled or
    // the device explicitly reports offline, even if a cached bit changes.
    const paused=!enabled||offline||source==='petkit'&&monitoringEntries.some(e=>
      e.translation_key==='device_status'&&states.get(e.entity_id)?.state==='offline');
    const rules=entries.map(e=>{
      const rule=alarmFor(source,e,states.get(e.entity_id));
      if(rule&&(paused||!monitoringEntries.includes(e)))rule.paused=true;
      return rule;
    }).filter(Boolean);
    const tasks=enabled?taskSignals(source,monitoringEntries,states,roborock,washer):[];
    const batteryAlert=enabled&&batteryAlertFor(source,monitoringEntries,states,petkit?.kind,offline);
    // Keep the display model and legacy image key for older clients. Some
    // integrations put the specific product code in a separate field.
    const modelId=tidy(details?.model)||tidy(d.model_id);
    rows.set(key,{key,source,registry:true,name,model,
      ...(cloudSession&&{service:'cloud_session'}),
      ...(modelId&&modelId!==model&&{modelId}),
      area:tidy(roomMap.get(d.area_id))||tidy(details?.room),home:tidy(details?.home),
      image:roborock?.kind==='dock'?'vacuum':roborock?.kind||petkit?.kind||
        (neakasa?'litter':xiaomi?xiaomiImage(xiaomi.kind):photo(source,model,entries)),
      status:available?'online':offline?'offline':readings.length||controls.some(c=>c.remote)?'unknown':details?.online===true?'online':'inventory',
      readings,controls,...(roborock&&{roborock}),...(washer&&{washer}),...(petkit&&{petkit}),...(neakasa&&{neakasa}),...(xiaomi&&{xiaomi}),
      ...(batteryAlert&&{batteryAlert}),
      tasks,rules});
  }
  for(const d of cloud.values()){
    if(typeof d.id!=='string'||!d.id)continue;
    const key='xiaomi_home:'+d.id;
    if(rows.has(key))continue;
    const model=tidy(d.model);
    const name=tidy(d.name)||'未命名设备';
    const xiaomi=xiaomiProfile(name,model,[],states);
    rows.set(key,{key,source:'xiaomi_home',registry:false,name,model,area:tidy(d.room),home:tidy(d.home),
      image:xiaomiImage(xiaomi.kind),status:d.online===false?'offline':'inventory',readings:[],xiaomi,rules:[]});
  }
  const sources=brandSources.map(s=>{
    const entries=registry.configEntries.filter(e=>e.domain===s.id&&!e.disabled_by);
    const loaded=entries.some(e=>e.state==='loaded');
    const state=loaded?'connected':entries.length?'unavailable':'disconnected';
    const inventory=s.id!=='xiaomi_home'?'integration':xiaomiInventory?.state==='ok'?'complete':xiaomiInventory?.state==='error'?'stale':'integration';
    return {...s,state,inventory};
  });
  return {devices:[...rows.values()],sources,preserveXiaomi:xiaomiInventory?.state==='error'};
}

export async function registrySnapshot(base,token,supervisor){
  const uri=new URL(base+(supervisor?'/websocket':'/api/websocket'));
  uri.protocol=uri.protocol==='https:'?'wss:':'ws:';
  const ws=new WebSocket(uri);
  return new Promise((resolve,reject)=>{
    const results={};
    const requests=['config/device_registry/list','config/entity_registry/list','config/area_registry/list','config_entries/get','nesthub/xiaomi/inventory','get_config'];
    const keys=['devices','entities','areas','configEntries','xiaomi','temperatureUnit'];
    let received=0,finished=false;
    const timer=setTimeout(()=>settle(Error('读取设备列表超时。')),22000);
    function settle(error){
      if(finished)return;
      finished=true;
      clearTimeout(timer);ws.close();
      if(error)reject(error);else resolve(results);
    }
    ws.addEventListener('error',()=>settle(Error('无法读取 Home Assistant 设备清单。')));
    ws.addEventListener('close',()=>settle(Error('Home Assistant 已断开设备清单连接。')));
    ws.addEventListener('message',event=>{
      let message;
      try{message=JSON.parse(event.data);}catch{settle(Error('设备清单响应格式无效。'));return;}
      if(message.type==='auth_required'){ws.send(JSON.stringify({type:'auth',access_token:token}));return;}
      if(message.type==='auth_invalid'){settle(Error('Home Assistant 数据授权失效。'));return;}
      if(message.type==='auth_ok'){requests.forEach((type,i)=>ws.send(JSON.stringify({id:i+1,type})));return;}
      const key=keys[message.id-1];
      if(message.type!=='result'||!key||Object.hasOwn(results,key))return;
      if(key==='xiaomi'){
        results.xiaomi=message.success?message.result:message.error?.code==='unknown_command'?null:{state:'error'};
      }else if(key==='temperatureUnit'){
        results.temperatureUnit=message.success?tidy(message.result?.unit_system?.temperature,16):'';
        results.timeZone=message.success?tidy(message.result?.time_zone,80):'';
      }else if(message.success&&Array.isArray(message.result)){
        results[key]=message.result;
      }else{settle(Error('Home Assistant 无法提供设备或授权信息。'));return;}
      if(++received===keys.length)settle();
    });
  });
}
