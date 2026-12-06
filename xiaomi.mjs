import {isAvailable} from './controls.mjs';

const namedKinds = [
  ['doorbell', /doorbell|cateye|门铃|猫眼/i],
  ['camera', /camera|摄像|\bc700\b/i],
  ['dryer', /dehumidifier|humidifier|\.derh\.|除湿|加湿/i],
  ['speaker', /speaker|音箱/i],
  ['tv', /\.tv\.|电视/i],
  ['heater', /heater|aircondition|\.airc\.|取暖|空调|热水器/i],
  ['plug', /plug|outlet|插座/i],
  ['fan', /\.fan\.|电风扇|塔扇|循环扇/i],
  ['vacuum', /vacuum|扫地/i],
];
const domainKinds = [
  ['camera', ['camera']],
  ['vacuum', ['vacuum']],
  ['dryer', ['humidifier']],
  ['heater', ['climate', 'water_heater']],
  ['speaker', ['media_player']],
  ['fan', ['fan']],
];
const primaryDomains = {
  camera: ['camera'],
  doorbell: ['camera'],
  dryer: ['humidifier', 'climate', 'fan', 'switch'],
  heater: ['climate', 'water_heater', 'switch'],
  speaker: ['media_player'],
  tv: ['media_player'],
  plug: ['switch'],
  fan: ['fan'],
  vacuum: ['vacuum'],
  generic: ['climate', 'humidifier', 'fan', 'light', 'switch', 'cover', 'media_player'],
};
const sensorClasses = {
  temperature: '当前温度',
  humidity: '当前湿度',
  power: '当前功率',
  energy: '累计用电',
  battery: '电量',
  pm25: 'PM2.5',
  aqi: '空气质量指数',
};
const readingAttributes = [
  ['current_temperature', '当前温度', null],
  ['temperature', '目标温度', null],
  ['current_humidity', '当前湿度', '%'],
  ['humidity', '目标湿度', '%'],
  ['battery_level', '电量', '%'],
  ['percentage', '风速', '%'],
];
const tvButtons = new Map([
  ['channel_down_a_2_1', '频道 −'],
  ['channel_up_a_2_2', '频道 +'],
  ['volume_down_a_2_3', '音量 −'],
  ['volume_up_a_2_4', '音量 +'],
  ['turn_on_a_2_5', '开机'],
  ['turn_off_a_2_6', '关机'],
  ['mute_on_a_2_7', '静音'],
  ['mute_off_a_2_8', '取消静音'],
  ['source_switch_a_2_9', '切换输入源'],
]);

const plugAuxiliary = /指示灯|灯光|延时|定时|童锁|控制锁|提示音|断电记忆|过载|充电保护|indicator|led|delay|timer|lock|beep|protect|memory|power.on.state/i;

function plugEntities(entries,states,model){
  const identity=entry=>[entry.name,entry.original_name,states.get(entry.entity_id)?.attributes?.friendly_name,entry.entity_id].join(' ');
  const switches=entries.filter(entry=>!entry.entity_category&&entry.entity_id.startsWith('switch.')&&!plugAuxiliary.test(identity(entry)));
  const explicit=switches.filter(entry=>/电源|主开关|供电|通断|power.?switch|outlet/i.test(identity(entry)));
  const supply=explicit.length===1?explicit[0]:switches.length===1?switches[0]:null;
  const meter=(deviceClass,units)=>{
    const matches=entries.filter(entry=>{
      const attributes=states.get(entry.entity_id)?.attributes;
      return entry.entity_id.startsWith('sensor.')&&attributes?.device_class===deviceClass&&units.includes(attributes?.unit_of_measurement);
    });
    return matches.length===1?matches[0].entity_id:null;
  };
  const power=meter('power',['W','kW']);
  const powerState=states.get(power);
  const value=isAvailable(powerState)?Number(powerState.state):NaN;
  return {
    model,switch:supply?.entity_id??null,power,energy:meter('energy',['Wh','kWh']),
    powerW:Number.isFinite(value)&&value>=0?value*(powerState.attributes.unit_of_measurement==='kW'?1000:1):null,
  };
}

export function xiaomiProfile(name, model, entries, states, temperatureUnit) {
  const visible = entries.filter(entry => !entry.disabled_by && !entry.hidden_by && entry.entity_category !== 'diagnostic');
  const domains = new Set(visible.map(entry => entry.entity_id.split('.')[0]));
  const identity = [model, name].filter(Boolean).join(' ');
  const kind = namedKinds.find(([, pattern]) => pattern.test(identity))?.[0] ??
    domainKinds.find(([, candidates]) => candidates.some(domain => domains.has(domain)))?.[0] ??
    'generic';
  const active = primaryDomains[kind].flatMap(domain => visible
    .filter(entry => entry.entity_id.startsWith(domain + '.'))
    .map(entry => states.get(entry.entity_id))).find(isAvailable);
  const metrics = new Map();
  const put = (label, value, unit = '') => {
    if (value == null || value === '' || metrics.has(label)) return;
    metrics.set(label, {label, value: String(value).slice(0, 100), unit: String(unit || '').slice(0, 16)});
  };
  const attributes = active?.attributes || {};
  for (const [key, label, unit] of readingAttributes) {
    if (Number.isFinite(attributes[key])) put(label, attributes[key], unit ?? attributes.temperature_unit ?? temperatureUnit);
  }
  if (kind === 'speaker' || kind === 'tv') {
    if (Number.isFinite(attributes.volume_level)) put('音量', Math.round(attributes.volume_level * 100), '%');
    if (typeof attributes.media_title === 'string') put('当前播放', attributes.media_title);
  }
  for (const entry of visible.filter(entry => entry.entity_id.startsWith('sensor.'))) {
    const state = states.get(entry.entity_id);
    const label = sensorClasses[state?.attributes?.device_class];
    if (label && isAvailable(state)) put(label, state.state, state.attributes.unit_of_measurement);
  }
  const voiceReadings=[];
  const climate=active?.entity_id?.startsWith('climate.');
  if(climate&&typeof attributes.hvac_action==='string'){
    const localized={heating:'正在制热',cooling:'正在制冷',drying:'正在除湿',fan:'正在送风',idle:'空闲',off:'已关闭'};
    if(localized[attributes.hvac_action])voiceReadings.push({label:'工作状态',value:localized[attributes.hvac_action]});
  }
  const voiceSensors=[
    ['延时剩余',/延时剩余|剩余延时|定时剩余|remaining.?delay|delay.?remaining|timer.?remaining/i],
    ['故障',/故障|fault|error.?code/i],
    ['工作状态',/工作状态|运行状态|working.?state|working.?status|work.?status/i],
  ];
  for(const entry of visible){
    if(!/^(?:sensor|binary_sensor)\./.test(entry.entity_id))continue;
    const item=states.get(entry.entity_id);
    const identity=[entry.name,entry.original_name,item?.attributes?.friendly_name,entry.entity_id].join(' ');
    const [label]=voiceSensors.find(([,pattern])=>pattern.test(identity))??[];
    if(!label||voiceReadings.some(reading=>reading.label===label))continue;
    let value=isAvailable(item)?String(item.state).slice(0,100):null;
    if(label==='故障'&&entry.entity_id.startsWith('binary_sensor.'))
      value={on:'有故障',off:'无故障'}[value]??value;
    voiceReadings.push({label,value,unit:String(item?.attributes?.unit_of_measurement??'').slice(0,16)});
  }
  const events = visible.filter(entry => entry.entity_id.startsWith('event.')).flatMap(entry => {
    const value = states.get(entry.entity_id);
    const time = Date.parse(value?.state);
    return Number.isFinite(time) ? [{
      label: String(entry.name || value.attributes?.friendly_name || entry.original_name || '设备事件').slice(0, 180),
      event: typeof value.attributes?.event_type === 'string' ? value.attributes.event_type.slice(0, 100) : '',
      time,
    }] : [];
  }).sort((a, b) => b.time - a.time).slice(0, 6);
  const chargingStates = visible.flatMap(entry => {
    const item = states.get(entry.entity_id);
    if (!isAvailable(item)) return [];
    if (item.attributes?.device_class === 'battery_charging') {
      return item.state === 'on' ? [true] : item.state === 'off' ? [false] : [];
    }
    const identity = [entry.name,entry.original_name,item.attributes?.friendly_name,entry.entity_id].join(' ');
    if (!entry.entity_id.startsWith('sensor.') || !/charg(?:e|ing)|充电/i.test(identity)) return [];
    const value = item.state.trim().toLowerCase().replace(/[-_]+/g,' ');
    if (['charging','充电中','正在充电'].includes(value)) return [true];
    if (['not charging','discharging','未充电','未在充电'].includes(value)) return [false];
    return [];
  });
  // Xiaomi Home exposes camera power separately from tracking and indicator switches.
  let cameraPower, cameraPowerEntity, storageWarning;
  if (kind === 'camera' || kind === 'doorbell') {
    for (const entry of visible) {
      const item = states.get(entry.entity_id);
      if (!isAvailable(item)) continue;
      const label = item.attributes?.friendly_name || entry.original_name || '';
      if (kind === 'camera' && entry.entity_id.startsWith('switch.') &&
          /摄像机控制\s*开关$/.test(label) && ['on','off'].includes(item.state)) {
        cameraPower = item.state;
        cameraPowerEntity = entry.entity_id;
      }
      if (entry.entity_id.startsWith('sensor.') && /存储卡.*工作状态/.test(label)) {
        if (['卡已满','空间不足','容量低（SD卡）'].includes(item.state)) storageWarning = '存储卡空间不足';
        if (['存在异常文件','不兼容','卡损坏','异常','异常（SD卡）','格式不兼容（SD卡）'].includes(item.state)) storageWarning = '存储卡异常';
      }
    }
  }
  return {kind, activity: cameraPower || active?.state || '', ...(storageWarning&&{storageWarning}), metrics: [...metrics.values()].slice(0, 6), events,
    ...(chargingStates.length&&{charging:chargingStates.includes(true)}),
    ...(kind==='plug'&&{plug:plugEntities(visible,states,model)}),...(cameraPowerEntity&&{cameraPowerEntity}),
    ...(xiaomiIsInfraredTv(model)&&{infrared:true}), ...(voiceReadings.length&&{voiceReadings})};
}

export function xiaomiImage(kind) {
  if (kind === 'fan' || kind === 'tv') return 'generic';
  return kind;
}

export function xiaomiIsInfraredTv(model) {
  return /(?:^|\()miir\.tv\.ir01(?:$|\))/i.test(model);
}

export function xiaomiRemoteControl(entry, item, model) {
  if (!xiaomiIsInfraredTv(model) || entry?.platform !== 'xiaomi_home' ||
      entry.disabled_by || entry.hidden_by || entry.entity_category ||
      !entry.entity_id.startsWith('button.') || entry.entity_id !== item?.entity_id) return null;
  const id = (entry.unique_id || entry.entity_id).toLowerCase();
  const suffix = [...tvButtons.keys()].find(key => id.endsWith('_' + key));
  const label = tvButtons.get(suffix);
  if (!label) return null;
  return {
    entity: entry.entity_id,
    name: label,
    available: typeof item.state === 'string' && item.state !== '' && item.state !== 'unavailable',
    remote: true,
    operations: [{key: 'press', kind: 'action', label}],
  };
}

export function xiaomiRemoteRequest(entry, item, model, control, value) {
  if (control !== 'press' || value !== undefined || !xiaomiRemoteControl(entry, item, model)?.available) return null;
  return {
    domain: 'button',
    service: 'press',
    data: {entity_id: item.entity_id},
    acceptedOnly: true,
    confirmed: () => false,
  };
}
