const controlsByDomain = {
  light: ['power', 'brightness'], switch: ['power'],
  fan: ['power', 'speed', 'oscillation'], humidifier: ['power', 'humidity'],
  climate: ['power', 'temperature', 'humidity', 'mode'],
  vacuum: ['start', 'pause', 'dock'],
  media_player: ['play', 'pause', 'next_track', 'previous_track', 'volume', 'volume_up', 'volume_down', 'mute'],
};
const actionLabels = {
  power: '电源开关', brightness: '设置亮度', speed: '设置风速', oscillation: '设置摇头',
  temperature: '设置温度', humidity: '设置湿度', mode: '设置运行模式',
  start: '开始清扫', pause: '暂停', dock: '返回基座充电',
  play: '继续播放', next_track: '下一首', previous_track: '上一首', volume: '设置音量',
  volume_up: '提高音量', volume_down: '降低音量', mute: '设置静音',
};
const types = {
  feeder: '喂食器', fountain: '饮水机', litter: '猫砂盆', washer: '洗衣机', vacuum: '扫地机', dock: '扫地机基座', camera: '摄像头', doorbell: '门铃',
  light: '灯', fan: '风扇', plug: '插座', dryer: '除湿机', humidifier: '加湿器', heater: '取暖器', speaker: '音箱', tv: '电视',
};
const xiaomiDomains={plug:['switch'],fan:['fan'],heater:['climate'],dryer:['humidifier','climate','fan','switch'],
  speaker:['media_player'],tv:['media_player'],vacuum:['vacuum'],camera:[],doorbell:[]};

const normalize = value => String(value??'').normalize('NFKC').toLowerCase().replace(/[\s，,。！？!?、]/gu,'');
const has = (map, key) => Object.hasOwn(map,key);
const yesNo = (value, yes='是', no='否') => value===true?yes:value===false?no:null;
const metricText = item => item?.value!=null?[item.value,item.unit].filter(value=>value!=null&&value!=='').join(' '):null;
export const isAirx = device => device?.source==='airx'&&device.airx?.kind==='humidifier';
export const airxSwitches = {
  灯光:['灯光','照明灯','指示灯'],提示音:['提示音','按键音','蜂鸣器'],负离子:['负离子'],
  童锁:['童锁','儿童锁','按键锁'],'UV 灯':['uv灯','紫外灯','紫外线灯'],
};
export function airxHeadWarning(device) {
  const head=isAirx(device)&&device.airx.metrics?.find(item=>item.label==='机头');
  if(!head||head.value==='正常')return '';
  return head.value==='已分离'?'机头已分离':'机头状态未知';
}
export function airxSwitchName(group) {
  return !group.remote&&group.entity.startsWith('switch.')&&has(airxSwitches,group.name)?group.name:null;
}

function readouts(device) {
  const {petkit, neakasa, roborock, xiaomi} = device;
  const state={online:'在线',offline:'离线',unknown:'状态未知',inventory:'暂未同步状态'}[device.status]??null;
  const rows=[['status','设备状态',state],['connection','在线状态',state]];
  if(petkit?.kind==='feeder') {
    const [first,second]=petkit.hoppers??[];
    const next=petkit.next;
    const total=[first?.total,second?.total].every(Number.isFinite)?first.total+second.total:null;
    rows.push(['dispensed','今日出粮',total==null?null:total+' 份'],
      ['eats','今日进食记录',petkit.eats==null?null:petkit.eats+' 次']);
    rows.push(['food','两仓余粮',[first,second].map((row,index)=>`${index+1} 号仓${yesNo(row?.low,'缺粮','余粮正常')??'状态未知'}`).join('，')],
      ['next','下一餐时间',next?`${next.at} ${String(next.hour).padStart(2,'0')}:${String(next.minute).padStart(2,'0')}`:null]);
  }
  if(petkit?.kind==='feeder') rows.push(['activity','出粮状态',yesNo(petkit.feeding,'正在出粮','未在出粮')],
    ['battery','喂食器电量',petkit.battery==null?null:`${petkit.battery} %`]);
  if(petkit?.kind==='fountain') rows.push(['drinks','饮水记录',petkit.drinkCount==null?null:petkit.drinkCount+' 次'],['water','饮水机缺水',yesNo(petkit.waterLow,'缺水','水量正常')],
    ['filter','滤芯剩余天数',petkit.filterDays==null?null:`${petkit.filterDays} 天`],
    ['pump','水泵状态',yesNo(petkit.pump,'正在运行','未运行')],
    ['battery','饮水机电量',petkit.battery==null?null:`${petkit.battery} %`]);
  if(neakasa) rows.push(['bin','集便仓状态',yesNo(neakasa.binFull,'已满','未满')],
    ['litter','猫砂余量',neakasa.litterLevel==null?null:`${neakasa.litterLevel} %`],
    ['activity','猫砂盆运行状态',({idle:'空闲',cleaning:'正在清洁',leveling:'正在平整',occupied:'使用中'})[neakasa.activity]??neakasa.activity]);
  if(roborock?.kind==='vacuum') rows.push(['battery','扫地机电量',metricText(roborock.battery)],['activity','当前清扫状态',roborock.status||roborock.activity]);
  if(roborock?.kind==='washer') rows.push(['remaining','洗衣剩余时间',metricText(roborock.remaining)],['activity','当前洗护阶段',roborock.activity]);
  if(roborock?.kind==='dock') rows.push(['fault','基座故障',roborock.dockFault]);
  if(isAirx(device)) {
    const power={on:'已开启',off:'已关闭'}[device.airx.activity];
    if(power)rows.push(['power','电源状态',power]);
    for(const [key,label] of [['room_humidity','当前湿度'],['target_humidity','目标湿度'],['water_level','水位'],['mode','运行模式'],['head','机头']]) {
      const metric=device.airx.metrics?.find(item=>item.label===label);
      if(metric)rows.push([key,label,metricText(metric)]);
    }
    if(!airxHeadWarning(device))for(const label of Object.keys(airxSwitches)){
      const groups=device.controls?.filter(group=>airxSwitchName(group)===label);
      if(groups?.length!==1||groups[0].available===false)continue;
      const power=groups[0].operations.find(op=>op.key==='power'&&op.kind==='power'&&op.enabled!==false);
      if(power)rows.push(['switch_'+label,label+'状态',yesNo(power.value,'已开启','已关闭')]);
    }
  }
  for(const [key,label] of [['room_temperature','当前温度'],['room_humidity','当前湿度'],['battery','电量']]) {
    const metric=xiaomi?.metrics?.find(item=>item.label===label);
    if(metric) rows.push([key,label,metricText(metric)]);
  }
  return rows;
}

export function isHeatDevice(device) {
  const hardware = [device.originalName, device.model].join(' ');
  if (/空调|aircondition|\.airc\./i.test(hardware)) return false;
  if (/取暖|热水器|电暖|暖风|heater|kettle/i.test(hardware + ' ' + device.name)) return true;
  return (device.controls ?? []).some(group => group.entity.startsWith('climate.') &&
    group.operations.some(op => {
      if (op.key !== 'mode') return false;
      const modes = op.choices ?? op.options ?? [];
      return modes.includes('heat') && modes.every(mode => mode === 'off' || mode === 'heat');
    }));
}

function safeOperations(device, group) {
  if(!['xiaomi_home','roborock'].includes(device.source)||group.remote) return [];
  const domain=group.entity.split('.')[0];
  if(device.source==='roborock'&&!(device.roborock?.kind==='vacuum'&&domain==='vacuum')) return [];
  if(/门锁|门禁|阀门|报警|防盗|断路器|总闸|燃气|lock|valve|alarm|breaker/i.test(`${device.originalName} ${group.name??''}`))return [];
  if(device.source==='xiaomi_home'&&domain==='switch'&&
    /提示音|蜂鸣|屏幕|显示|指示灯|灯光|控制锁|童锁|延时|定时|睡眠|timer|delay|led|display|buzzer|beep/i.test(group.name??''))return [];
  const primary=xiaomiDomains[device.xiaomi?.kind];
  if(primary&&!primary.includes(domain))return [];
  const riskyHeat=isHeatDevice(device);
  if(riskyHeat&&domain!=='climate') return [];
  if(device.source==='xiaomi_home'&&device.xiaomi?.kind!=='plug'&&domain==='switch'&&
    (device.controls??[]).some(row=>/^(?:climate|humidifier|fan|light|media_player|cover)\./.test(row.entity)))return [];
  return group.operations.flatMap(op=>{
    if(!controlsByDomain[domain]?.includes(op.key)||op.confirm) return [];
    if(op.kind==='power')return [
      ...(op.canTurnOn&&!riskyHeat?[{...op,key:'power',fixed:true,label:'打开电源'}]:[]),
      ...(op.canTurnOff?[{...op,key:'power',fixed:false,label:'关闭电源'}]:[]),
    ];
    if(riskyHeat)return [];
    if(op.kind==='choice'&&op.key==='mode'&&domain==='climate') {
      const options=(op.choices??op.options??[]).filter(value=>['cool','dry','fan_only','off'].includes(value));
      return options.length?[{...op,choices:options}]:[];
    }
    return [op];
  });
}

function areaAliases(area, names) {
  return [...new Set(names.filter(Boolean).flatMap(name=>area?[name,area+name,area+'的'+name]:[name]).map(normalize).filter(Boolean))];
}

export function voiceDevice(row) {
  const device={...JSON.parse(row.snapshot),id:row.id,source:row.source,name:row.name,
    originalName:row.originalName??row.name,brand:row.brand};
  const identity=`${device.originalName} ${device.model}`;
  const xiaomiKind=device.xiaomi?.kind==='generic'&&/电暖|暖风|取暖|heater/i.test(identity)
    ?'heater':device.xiaomi?.kind;
  const kind=isAirx(device)?'humidifier':device.roborock?.kind||device.petkit?.kind||(device.neakasa?'litter':xiaomiKind);
  const type=kind==='heater'&&/空调|aircondition|\.airc\./i.test(`${device.originalName} ${device.model}`)?'空调':types[kind];
  const controls=(device.controls??[]).flatMap(group=>safeOperations(device,group).map(operation=>({entity:group.entity,operation})));
  const common={feeder:['粮机'],fountain:['宠物饮水机'],litter:['猫厕所'],washer:['洗烘一体机','洗烘机'],camera:['摄像机'],vacuum:['扫地机器人'],dock:['充电基座'],speaker:['音响']};
  const geometry=(device.controls??[]).some(group=>group.entity.startsWith('cover.'));
  const hardware=String(device.originalName)+' '+String(device.model);
  const applianceAliases=isAirx(device)?['airx','气熙','H8','airx H8','气熙 H8'].flatMap(alias=>[alias,alias+'加湿器']):
    kind==='heater'&&type==='取暖器'&&!/热水器|kettle|water.?heater/i.test(hardware)
    ?['电暖器','暖风机','电暖气','踢脚线取暖器','暖气']:geometry?['窗帘']:[];
  const nameAliases=areaAliases(device.area,[device.name,device.originalName]);
  const customAliases=areaAliases(device.area,[row.customName]);
  const aliases=[...new Set([...nameAliases,...customAliases,...areaAliases(device.area,[type,...(common[kind]??[]),...applianceAliases])])];
  return {...device,nameAliases,customAliases,aliases,reads:readouts(device),voiceControls:controls};
}

function bestVoiceAliases(matches) {
  const longest=Math.max(0,...matches.map(({alias})=>alias.length));
  const longestMatches=matches.filter(({alias})=>alias.length===longest);
  if(longestMatches.some(({device,alias})=>device.customAliases?.includes(alias))) {
    return longestMatches.filter(({device,alias})=>
      device.nameAliases?.includes(alias)||normalize(device.name)===alias);
  }
  return longestMatches;
}

export function voiceAliasMatches(text, devices, minLength=1) {
  const phrase=normalize(text);
  return bestVoiceAliases(devices.flatMap(device=>(device.aliases??[normalize(device.name)])
    .filter(alias=>alias&&(alias.length>=minLength||device.customAliases?.includes(alias))&&phrase.includes(alias))
    .map(alias=>({device,alias}))));
}

export function withoutVoiceAlias(phrase, alias) {
  const offset=phrase.indexOf(alias);
  return offset<0?phrase:phrase.slice(0,offset)+phrase.slice(offset+alias.length).replace(/^的/u,'');
}

export function voiceTargets(devices) {
  const targets=[];
  const add=(device, action, handle, value)=>{
    const {name:deviceName,originalName,area}=device;
    targets.push({id:`a${targets.length+1}`,device,action,handle,option:{deviceName,area,action,
      ...(originalName&&originalName!==deviceName&&{originalDeviceName:originalName}),...(value&&{value})}});
  };
  for(const device of devices) {
    for(const [key,label] of device.reads)add(device,`查询${label}`,{read:key});
    for(const {entity,operation:op} of device.voiceControls) {
      const value=op.kind==='number'?{kind:'number',min:op.min,max:op.max,step:op.step}:
        op.kind==='choice'?{kind:'choice',options:op.choices??op.options??[]}:undefined;
      const action=has(op,'fixed')?op.label:actionLabels[op.key];
      add(device,action,{entity,key:op.key,...(has(op,'fixed')&&{fixed:op.fixed})},value);
    }
  }
  return targets;
}

const readPhrases = {
  status:/^(?:(?:查|查看|查询)?(?:设备)?(?:状态|状态如何|状态怎么样了?)|(?:现在)?怎么样了?)$/,
  connection:/^(?:在线吗|离线了吗|在线不在线)$/,
  food:/^(?:缺粮吗|缺不缺粮|还有粮吗|两仓都有粮吗|粮还够吗|还有猫粮吗|猫粮够吗|猫粮够不够|要添粮吗)$/,
  next:/^(?:下[一]?餐几点|什么时候喂粮|下顿几点|几点喂猫|几点喂饭|下顿什么时候|下次什么时候喂)$/,
  water:/^(?:缺水吗|缺不缺水|水还够吗|还有水吗|水够不够|要加水吗)$/,
  filter:/^(?:滤芯还剩几天|滤芯剩余天数)$/,
  pump:/^(?:水泵在运行吗|水泵开了吗)$/,
  bin:/^(?:集便仓满了吗|垃圾仓满了吗|要倒垃圾吗|要铲屎了吗|该倒垃圾了吗)$/,
  litter:/^(?:猫砂还剩多少|猫砂还有多少|要加猫砂吗|猫砂余量|猫砂够吗)$/,
  remaining:/^(?:还剩多久|还有多久洗完|多久洗完|什么时候洗完)$/,
  activity:/^(?:现在洗到哪一步了|现在在做什么|正在干什么|现在空闲吗|洗完了吗|扫完了吗|在扫地吗|现在在清扫吗|在用吗|现在有人用吗)$/,
  fault:/^(?:有故障吗|出故障了吗|有没有故障|报错了吗)$/,
  battery:/^(?:还有多少电|电量多少|电量还剩多少|还有电吗|电够吗)$/,
  room_temperature:/^(?:现在多少度|当前温度是多少|当前温度)$/,
  room_humidity:/^(?:当前湿度是多少|当前湿度)$/,
};
const commands = {
  start:/^(?:开始清扫|开始扫地|开始|启动清扫)$/,
  dock:/^(?:回去充电|回基座|返回基座|回充|回充电座)$/,
  pause:/^(?:暂停|暂停清扫|暂停播放)$/,
  play:/^(?:继续播放|开始播放|播放)$/,
  next_track:/^下一首$/,
  previous_track:/^上一首$/,
  volume_up:/^(?:音量调大|音量加大|提高音量)$/,
  volume_down:/^(?:音量调小|音量降低|降低音量)$/,
};
const numeric = {
  temperature:/^(?:把)?(?:温度)?(?:调到|设为|设置到|设到)([\d.〇零一二两三四五六七八九十百]+)(?:摄氏)?度$/,
  humidity:/^(?:把)?(?:目标)?湿度(?:调到|设到|设为|设置到)(?:百分之)?([\d〇零一二两三四五六七八九十百]+)%?$/,
  speed:/^(?:把)?(?:风速|风力)?(?:调到|设到|设为)(百分之)?([\d〇零一二两三四五六七八九十百]+)(%)?$/,
  volume:/^(?:把)?音量(?:调到|设到|设为)(?:百分之)?([\d〇零一二两三四五六七八九十百]+)%?$/,
  brightness:/^(?:把)?亮度(?:调到|设到|设为)(?:百分之)?([\d〇零一二两三四五六七八九十百]+)%?$/,
};
const digits={〇:0,零:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
export function amount(text) {
  if(/^\d+(?:\.\d+)?$/.test(text))return Number(text);
  if(text==='一百')return 100;
  if(has(digits,text))return digits[text];
  const tens=/^([一二两三四五六七八九])?十([一二两三四五六七八九])?$/.exec(text);
  return tens?(digits[tens[1]]??1)*10+(digits[tens[2]]??0):NaN;
}

function phraseValue(target, phrase) {
  const {handle,option}=target;
  if(handle.read)return readPhrases[handle.read]?.test(phrase)?{}:null;
  if(has(handle,'fixed')) {
    const pattern=handle.fixed?/^(?:把)?(?:打开|开启|开一下|启动|开)$/ : /^(?:把)?(?:关闭|关掉|关一下|关|停掉)$/;
    return pattern.test(phrase)?{}:null;
  }
  if(option.value?.kind==='number') {
    const part=numeric[handle.key]?.exec(phrase);
    if(!part)return null;
    if(handle.key==='speed'&&!part[1]&&!part[3])return null;
    return {value:amount(handle.key==='speed'?part[2]:part[1])};
  }
  if(handle.key==='mode') {
    const mode=/^(?:切到|设置为|开)?(制冷|除湿|送风)(?:模式)?$/.exec(phrase)?.[1];
    return mode?{value:{制冷:'cool',除湿:'dry',送风:'fan_only'}[mode]}:null;
  }
  if(handle.key==='oscillation'||handle.key==='mute') {
    const pairs=handle.key==='oscillation'?['打开摇头','关闭摇头']:['静音','取消静音'];
    return pairs.includes(phrase)?{value:pairs[0]===phrase?'on':'off'}:null;
  }
  return commands[handle.key]?.test(phrase)?{}:null;
}

export function localVoice(text, targets) {
  const phrase=normalize(text).replace(/^(?:请|帮我)/u,'').replace(/(?:一下|吧)$/u,'');
  const devices=[...new Set(targets.map(target=>target.device))];
  const named=voiceAliasMatches(phrase,devices);
  const explicit=named.some(({device,alias})=>device.customAliases?.includes(alias));
  const allowed=new Set(named.map(({device})=>device));
  const matches=[];
  for(const target of targets) {
    if(named.length&&!allowed.has(target.device))continue;
    for(const alias of target.device.aliases) {
      if(!alias||!phrase.includes(alias))continue;
      const value=phraseValue(target,withoutVoiceAlias(phrase,alias));
      if(value)matches.push({targetId:target.id,...value,device:target.device,alias});
    }
  }
  if(!matches.length)return null;
  const distinct=[...new Map(bestVoiceAliases(matches).map(match=>[match.targetId,match])).values()];
  if(distinct.length===1&&(!explicit||allowed.size===1))return {targetId:distinct[0].targetId,value:distinct[0].value};
  const possible=explicit?allowed:distinct.map(({device})=>device);
  const labels=[...new Set([...possible].map(device=>`${device.area?device.area+'的':''}${device.name}`))].slice(0,4);
  return {question:labels.length>1?`你指的是${labels.join('，还是')}？`:'这台设备有多个同类控制，请说得更具体一些？'};
}

export function voiceValue(target, provided) {
  const {value}=target.option;
  if(!value)return provided===undefined?{valid:true,value:target.handle.fixed}:{valid:false};
  const valid=value.kind==='choice'?value.options.includes(provided):
    Number.isFinite(provided)&&provided>=value.min&&provided<=value.max&&
    Math.abs((provided-value.min)/value.step-Math.round((provided-value.min)/value.step))<0.00001;
  return {valid,value:provided};
}

export function readVoiceTarget(device, key) {
  if(key!=='status'&&key!=='connection'&&['offline','unknown','inventory'].includes(device?.status))return '当前状态未知。';
  const value=device?.reads.find(row=>row[0]===key)?.[2];
  return value==null||value===''?'当前状态未知。':`${device.name}，${value}。`;
}
