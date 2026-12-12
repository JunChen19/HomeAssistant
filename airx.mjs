import {controlRequest,isAvailable,listControls} from './controls.mjs';

const platforms=new Set(['tuya','tuya_local','localtuya','airx']);
const modes={auto:'自动',eco:'节能',normal:'标准',boost:'强力',sleep:'睡眠',low:'低档',medium:'中档',middle:'中档',high:'高档',continuous:'连续加湿'};
const waterLevels={empty:'缺水',no_water:'缺水',have_water:'有水',have_water2:'有水',low:'偏低',low_water:'偏低',medium:'中等',middle_water:'中等',
  high:'较高',high_water:'较高',full:'已满',full_water:'已满'};
const text=value=>typeof value==='string'?value.trim().slice(0,180):'';
const fresh=item=>isAvailable(item)&&item.attributes?.restored!==true;
const percent=value=>Number.isFinite(value)&&value>=0&&value<=100;
const modeLabel=value=>Object.hasOwn(modes,value.toLowerCase())?modes[value.toLowerCase()]:value;

// A humidifier entity alone may be a dehumidifier. Tuya accounts may also
// include completely unrelated devices. Require both the brand and model.
function h8Model(device){
  const identity=[device.manufacturer,device.model,device.model_id,device.name,device.name_by_user]
    .map(text).join(' ').normalize('NFKC').toLowerCase().replace(/[_-]/g,' ');
  if(!/(?:^|[^a-z0-9])air\s*x(?=h8|[^a-z0-9]|$)|气熙|气煕/.test(identity))return;
  if(/(?:^|air\s*x|[^a-z0-9])h\s*8\s*pro(?![a-z0-9])/.test(identity))return 'H8 Pro';
  if(/(?:^|air\s*x|[^a-z0-9])h\s*8(?![a-z0-9])/.test(identity))return 'H8';
}

function primaryState(item){
  return fresh(item)&&['on','off'].includes(item.state)&&
    (!item.attributes?.device_class||item.attributes.device_class==='humidifier');
}

// Some Tuya bridges omit the H8's step. Use the documented five-point
// increments only for the matching 30–80 profile and an aligned setpoint.
function withHumidityStep(item){
  const a=item.attributes;
  if(a?.target_humidity_step==null&&a?.min_humidity===30&&a.max_humidity===80&&
    Number.isInteger(a.humidity)&&a.humidity>=30&&a.humidity<=80&&a.humidity%5===0)
    return {...item,attributes:{...a,target_humidity_step:5}};
  return item;
}

function operations(item){
  return listControls(item).filter(op=>op.key!=='humidity'||
    percent(op.min)&&percent(op.max)&&Number.isFinite(op.step)&&op.step<=op.max-op.min&&
    (op.value==null||percent(op.value)))
    .map(op=>op.key==='mode'?{...op,choiceLabels:Object.fromEntries(op.choices.map(value=>[value,modeLabel(value)]))}:op);
}

function waterMetric(value,unit){
  const state=text(value).toLowerCase();
  if(Object.hasOwn(waterLevels,state))return {label:'水位',value:waterLevels[state],unit:''};
  if(['缺水','有水','偏低','中等','较高','已满'].includes(state))return {label:'水位',value:state,unit:''};
  if(unit==='%'&&state!==''&&percent(Number(state)))return {label:'水位',value:Number(state),unit};
}

// Only the regular H8 template defines these DPs. Check the registry's original
// name as well as LocalTuya's device/DP identity, never a user-editable label.
const switchDps=[
  [5,'Light','灯光'],[8,'Sound','提示音'],[25,'Anion','负离子'],
  [29,'Child lock','童锁'],[102,'UV light','UV 灯'],
];
function localProfile(model,main,loaded){
  if(model!=='H8'||main?.platform!=='localtuya'||!/^local_.+_1$/.test(main.unique_id))return {};
  const prefix=main.unique_id.slice(0,-1);
  function find(domain,dp,name){
    const matches=loaded.filter(e=>e.platform===main.platform&&e.config_entry_id===main.config_entry_id&&
      e.unique_id===prefix+dp&&e.entity_id.startsWith(domain+'.'));
    if(matches.length===1&&matches[0].original_name===name)return matches[0].entity_id;
  }
  const switches=switchDps.flatMap(([dp,label,name])=>{
    const entity=find('switch',dp,label);
    return entity?[{entity,name}]:[];
  });
  return {switches,head:find('binary_sensor',22,'Head detached')};
}

function headStatus(head,states){
  if(!head)return;
  const item=states.get(head);
  if(fresh(item)){
    if(item.state==='on')return '已分离';
    // LocalTuya may report off before it receives DP 22.
    if(item.state==='off'&&[0,'0'].includes(item.attributes?.raw_state))return '正常';
  }
  return '未知';
}

function airxEntries(device,linked,configs){
  const model=h8Model(device);
  if(device.disabled_by||device.entry_type==='service'||!model)return null;
  const entries=linked.filter(e=>platforms.has(e.platform)&&!e.disabled_by&&!e.hidden_by);
  const integrations=(device.config_entries||[]).map(id=>configs.get(id)).filter(c=>platforms.has(c?.domain));
  if(!entries.length&&!integrations.length)return null;
  const ready=config=>config?.state==='loaded'&&!config.disabled_by;
  const loaded=entries.filter(entry=>{
    if(!entry.config_entry_id)return !integrations.length||integrations.some(c=>c.domain===entry.platform&&ready(c));
    const config=configs.get(entry.config_entry_id);
    return config?.domain===entry.platform&&ready(config);
  });
  const primary=entries.filter(e=>e.entity_id.startsWith('humidifier.')&&!e.entity_category);
  if(primary.some(e=>[e.device_class,e.original_device_class].includes('dehumidifier')))return null;
  const main=primary.length===1&&loaded.includes(primary[0])?primary[0]:null;
  return {model,loaded,main,hasPrimary:primary.length>0,connected:loaded.length>0||integrations.some(ready),
    ...localProfile(model,main,loaded)};
}

const switchState=item=>fresh(item)&&['on','off'].includes(item.state);

export function airxDevice(device,linked,configs,states){
  const match=airxEntries(device,linked,configs);
  if(!match)return null;
  const {model,main,loaded,hasPrimary,connected,head,switches=[]}=match;
  const item=main?states.get(main.entity_id):null;
  if(item?.attributes?.device_class==='dehumidifier')return null;
  const valid=primaryState(item);
  const attrs=valid?item.attributes||{}:{};
  const activity=valid?item.state:'';
  const action=activity==='on'&&['humidifying','idle'].includes(attrs.action)?attrs.action:activity==='off'?'off':'';
  const metrics=[];
  const headValue=headStatus(head,states);
  const sensor=matches=>{
    const candidates=loaded.filter(e=>e.entity_id.startsWith('sensor.')&&matches(e,states.get(e.entity_id)?.attributes||{}));
    if(candidates.length!==1)return;
    const state=states.get(candidates[0].entity_id);
    if(fresh(state))return state;
  };
  if(valid||!hasPrimary){
    const humidity=sensor((e,a)=>(a.device_class||e.original_device_class)==='humidity'&&a.unit_of_measurement==='%');
    const current=attrs.current_humidity??(text(humidity?.state)?Number(humidity.state):null);
    if(percent(current))metrics.push({label:'当前湿度',value:current,unit:'%'});
    if(percent(attrs.humidity))metrics.push({label:'目标湿度',value:attrs.humidity,unit:'%'});
    if(text(attrs.mode))metrics.push({label:'运行模式',value:modeLabel(text(attrs.mode)),unit:''});
    const water=sensor(e=>e.translation_key==='water_level'||/(?:[._ ]water[_ ]level|水位)$/i.test(e.entity_id)||
      /^(?:当前水位|水位|water[_ ]level)$/i.test(text(e.original_name)));
    const level=waterMetric(water?.state,water?.attributes?.unit_of_measurement);
    if(level)metrics.push(level);
    if(headValue)metrics.push({label:'机头',value:headValue,unit:''});
  }
  const status=valid?'online':item?.state==='unavailable'?'offline':!hasPrimary&&metrics.length?'online':
    !hasPrimary?'inventory':'unknown';
  const controls=[];
  if(valid&&(!head||headValue==='正常')){
    controls.push({entity:main.entity_id,name:'加湿器',available:true,operations:operations(withHumidityStep(item))});
    for(const group of switches){
      const state=states.get(group.entity);
      if(switchState(state))controls.push({...group,available:true,operations:listControls(state)});
    }
  }
  // Older Android clients render the generic device card and its read-only rows.
  const readings=metrics.map(({label,value,unit})=>({name:label,value:String(value)+unit,available:true}));
  if(valid)readings.unshift({name:'电源',value:activity==='on'?'开启':'关闭',available:true});
  return {key:'airx:'+device.id,source:'airx',model,registry:true,image:'generic',status,controls,
    airx:{kind:'humidifier',activity,action,metrics},readings,rules:[],connected};
}

function registeredProfile(registry,key){
  const device=registry.devices.find(d=>'airx:'+d.id===key);
  if(!device)return null;
  const linked=registry.entities.filter(e=>e.device_id===device.id);
  const configs=new Map(registry.configEntries.map(c=>[c.entry_id,c]));
  return airxEntries(device,linked,configs);
}

export function airxGuardEntities(registry,key){
  const profile=registeredProfile(registry,key);
  return [profile?.main?.entity_id,profile?.head].filter(Boolean);
}

export function airxGuardsReady([main,head],states){
  return primaryState(states.get(main))&&(!head||headStatus(head,states)==='正常');
}

export function airxControlRequest(registry,key,item,control,value,states=new Map()){
  const match=registeredProfile(registry,key);
  if(!match?.main||!item||match.head&&headStatus(match.head,states)!=='正常')return null;
  if(match.main.entity_id!==item.entity_id){
    if(control!=='power'||!switchState(item)||!primaryState(states.get(match.main.entity_id))||
      !match.switches?.some(s=>s.entity===item.entity_id))return null;
    const command=controlRequest(item,control,value);
    if(!command)return null;
    return {...command,confirmed:observed=>switchState(observed)&&command.confirmed(observed)};
  }
  if(!primaryState(item))return null;
  const current=withHumidityStep(item);
  if(!operations(current).some(op=>op.key===control))return null;
  const command=controlRequest(current,control,value);
  if(!command)return null;
  return {...command,confirmed:observed=>primaryState(observed)&&command.confirmed(observed)};
}
