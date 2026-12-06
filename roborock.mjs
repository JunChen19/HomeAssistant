import {controlRequest,isAvailable,listControls,listRoborockVacuumControls} from './controls.mjs';

const robotActions={
  locate:{feature:512,service:'locate',label:'查找扫地机'},
  spot:{feature:1024,service:'clean_spot',label:'定点清扫',states:['idle','docked'],observed:['cleaning']},
};
const washerReady=['standby','idle','off','done','cloth_ready'];
const washerRunning=['washing','rinsing','spinning','drying','soaking','weighing','cooling','under_delay_start',
  'aftercare','in_care','steam_caring','waiting_for_aftercare','waiting_for_drying','descaling','pre_heating','pre_heat_complete'];
const washerActions={
  start:{label:'启动洗护',confirm:'确认衣物已放好、舱门已关紧，再启动洗护。',states:[...washerReady,'paused'],observed:washerRunning},
  pause:{label:'暂停洗护',states:washerRunning,observed:['paused']},
  shutdown:{label:'关闭洗衣机',confirm:'确认关闭洗衣机？运行中的程序会中止。',states:[...washerReady.filter(state=>state!=='off'),...washerRunning,'paused'],observed:['off','standby']},
};

const vacuumSettings={
  'select.cleaning_mode':'清扫模式','select.cleaning_cycles':'清扫次数','select.cleaning_route':'清扫路线',
  'select.mop_mode':'拖地路线','select.mop_intensity':'拖地强度','select.water_flow':'拖地水量',
  'select.selected_map':'当前地图','switch.dnd_switch':'勿扰模式','switch.off_peak_switch':'错峰充电',
  'switch.button_light':'按键指示灯','switch.child_lock':'童锁','switch.dust_collection':'自动集尘',
  'number.volume':'提示音音量','time.dnd_start_time':'勿扰开始','time.dnd_end_time':'勿扰结束',
  'time.off_peak_start':'错峰充电开始','time.off_peak_end':'错峰充电结束',
};
const dockActions={
  'switch.dust_emptying':'集尘','switch.mop_washing':'清洗拖布','switch.mop_drying':'烘干拖布',
};
const dockSettings={
  ...dockActions,'select.dust_collection_mode':'集尘模式','switch.child_lock':'基座童锁',
  'switch.status_indicator':'基座指示灯',
};
const washerSettings={
  'select.program':'洗护程序','select.mode':'洗护模式','select.temperature':'水温','select.spin_level':'脱水转速',
  'select.drying_mode':'烘干模式','select.rinse_times':'漂洗次数','select.detergent_type':'洗衣液用量',
  'select.softener_type':'柔顺剂用量','switch.sound_setting':'提示音',
};
const timePattern=/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const timeValue=value=>typeof value==='string'&&timePattern.test(value)?value.length===5?value+':00':value:null;
const has=(table,key)=>Object.hasOwn(table,key);
const buttonAvailable=item=>item.state==='unknown'||Number.isFinite(Date.parse(item.state));
const activityState=item=>isAvailable(item)&&item.state!=='null'?item.state:'';

export function roborockControlGroup(entry,item,kind,activity){
  if(!item||entry.hidden_by||entry.entity_category==='diagnostic')return null;
  const context={kind,key:entry.translation_key,activity:activity?.entity_id};
  const operations=listRoborockControls(item,context,activity);
  if(!operations.length)return null;
  const available=Boolean(activityState(activity))&&(item.entity_id.startsWith('button.')?buttonAvailable(item):isAvailable(item));
  return {entity:item.entity_id,name:operations.length===1?operations[0].label:'清扫和吸力',
    available,operations,roborockControl:context};
}

export function listRoborockControls(item,{kind,key},activity){
  const domain=item.entity_id.split('.')[0];
  const state=activityState(activity);
  if(kind==='vacuum'&&domain==='vacuum'){
    const controls=listRoborockVacuumControls(item);
    const features=Number(item.attributes?.supported_features)||0;
    const stop=listControls(item).find(op=>op.key==='stop');
    if(stop)controls.push({...stop,enabled:['cleaning','paused','returning'].includes(state)});
    for(const action of ['locate','spot']){
      const config=robotActions[action];
      if(features&config.feature)controls.push({key:action,label:config.label,kind:'action',
        enabled:Boolean(state)&&(!config.states||config.states.includes(state))});
    }
    const choices=item.attributes?.fan_speed_list;
    if(features&32&&Array.isArray(choices)&&choices.length){
      const options=[...new Set(choices.filter(value=>typeof value==='string'&&value.length>0&&value.length<=200))];
      if(options.length)controls.push({key:'suction',label:'吸力档位',kind:'choice',choices:options,
        value:item.attributes.fan_speed,enabled:Boolean(state)&&state!=='error'});
    }
    return controls;
  }
  if(kind==='washer'&&domain==='button'&&has(washerActions,key)){
    const action=washerActions[key];
    return [{key:'press',kind:'action',label:key==='start'&&state==='paused'?'继续洗护':action.label,confirm:action.confirm,
      enabled:buttonAvailable(item)&&action.states.includes(state)}];
  }
  const setting=domain+'.'+key;
  const labels=kind==='washer'?washerSettings:kind==='dock'?dockSettings:
    kind==='vacuum'?{...vacuumSettings,...dockSettings}:{};
  if(!has(labels,setting))return [];
  const operation=domain==='time'?
    {key:'value',kind:'time',value:timeValue(item.state)}:listControls(item)[0];
  if(!operation)return [];
  let enabled=Boolean(state)&&isAvailable(item)&&state!=='error';
  if(domain==='switch')enabled=enabled&&['on','off'].includes(item.state);
  if(kind==='washer'&&domain==='select')enabled=enabled&&washerReady.includes(state)&&state!=='off';
  if(setting==='select.selected_map')enabled=enabled&&['idle','docked'].includes(state);
  if(has(dockActions,setting))enabled=enabled&&(item.state==='on'||state==='docked');
  return [{...operation,label:labels[setting],enabled}];
}

export function roborockControlRequest(item,context,activity,key,value){
  const operation=listRoborockControls(item,context,activity).find(op=>op.key===key);
  if(!operation?.enabled)return null;
  const domain=item.entity_id.split('.')[0];
  const data={entity_id:item.entity_id};
  if(key==='press'&&value===undefined){
    const newCycle=context.key==='start'&&activityState(activity)!=='paused';
    const target=newCycle?{domain:'nesthub_roborock',service:'start_washer'}:{domain,service:'press'};
    return {...target,data,confirmEntity:context.activity,
      confirmed:observed=>isAvailable(observed)&&washerActions[context.key].observed.includes(observed.state)};
  }
  if(key==='suction'&&operation.choices.includes(value)){
    return {domain,service:'set_fan_speed',data:{...data,fan_speed:value},
      confirmed:observed=>isAvailable(observed)&&observed.attributes?.fan_speed===value};
  }
  if((key==='spot'||key==='locate')&&value===undefined){
    const action=robotActions[key];
    return {domain,service:action.service,data,acceptedOnly:key==='locate',
      confirmed:observed=>isAvailable(observed)&&Boolean(action.observed?.includes(observed.state))};
  }
  if(domain==='time'){
    const time=timeValue(value);
    if(!time)return null;
    return {domain,service:'set_value',data:{...data,time},confirmed:observed=>timeValue(observed?.state)===time};
  }
  return controlRequest(item,key,value);
}
