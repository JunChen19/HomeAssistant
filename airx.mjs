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
function isH8(device){
  const identity=[device.manufacturer,device.model,device.model_id,device.name,device.name_by_user]
    .map(text).join(' ').normalize('NFKC').toLowerCase().replace(/[_-]/g,' ');
  return /(?:^|[^a-z0-9])air\s*x(?=h8|[^a-z0-9]|$)|气熙|气煕/.test(identity)&&
    /(?:^|air\s*x|[^a-z0-9])h\s*8(?:\s*pro)?(?![a-z0-9])/.test(identity);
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

// Use the same HA registry identity and unique primary entity for discovery
// and dispatch, even if the device has several unrelated configuration switches.
function airxEntries(device,linked,configs){
  if(device.disabled_by||device.entry_type==='service'||!isH8(device))return null;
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
  return {loaded,main,hasPrimary:primary.length>0,connected:loaded.length>0||integrations.some(ready)};
}

export function airxDevice(device,linked,configs,states){
  const match=airxEntries(device,linked,configs);
  if(!match)return null;
  const {main,loaded,hasPrimary,connected}=match;
  const item=main?states.get(main.entity_id):null;
  if(item?.attributes?.device_class==='dehumidifier')return null;
  const valid=primaryState(item);
  const attrs=valid?item.attributes||{}:{};
  const activity=valid?item.state:'';
  const action=activity==='on'&&['humidifying','idle'].includes(attrs.action)?attrs.action:activity==='off'?'off':'';
  const metrics=[];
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
  }
  const status=valid?'online':item?.state==='unavailable'?'offline':!hasPrimary&&metrics.length?'online':
    !hasPrimary?'inventory':'unknown';
  const controls=valid?[{entity:main.entity_id,name:'加湿器',available:true,operations:operations(withHumidityStep(item))}]:[];
  // Older Android clients render the generic device card and its read-only rows.
  const readings=metrics.map(({label,value,unit})=>({name:label,value:String(value)+unit,available:true}));
  if(valid)readings.unshift({name:'电源',value:activity==='on'?'开启':'关闭',available:true});
  return {key:'airx:'+device.id,source:'airx',registry:true,image:'generic',status,controls,
    airx:{kind:'humidifier',activity,action,metrics},readings,rules:[],connected};
}

export function airxControlRequest(registry,key,item,control,value){
  const device=registry.devices.find(d=>'airx:'+d.id===key);
  if(!device||!primaryState(item))return null;
  const linked=registry.entities.filter(e=>e.device_id===device.id);
  const configs=new Map(registry.configEntries.map(c=>[c.entry_id,c]));
  const match=airxEntries(device,linked,configs);
  const current=withHumidityStep(item);
  if(match?.main?.entity_id!==item.entity_id||!operations(current).some(op=>op.key===control))return null;
  const command=controlRequest(current,control,value);
  if(!command)return null;
  return {...command,confirmed:observed=>primaryState(observed)&&command.confirmed(observed)};
}
