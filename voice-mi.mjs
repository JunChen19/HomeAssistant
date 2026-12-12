import {isAirx,airxSwitches,airxSwitchName,airxHeadWarning,isHeatDevice,amount,localVoice,voiceAliasMatches,withoutVoiceAlias} from './voice.mjs';

const norm = text => String(text??'').normalize('NFKC').toLowerCase().replace(/[\s，,。！？!?、]/gu,'');
const blocked = /门锁|门禁|阀门|报警|防盗|断路器|总闸|燃气|复位|重置|恢复出厂|消毒|lock|valve|alarm|breaker|reset/i;
const auxiliary = /提示音|蜂鸣|屏幕|显示|指示灯|灯光|控制锁|童锁|child.?lock|button.?lock|延时|定时|睡眠|timer|delay|led|display|buzzer|beep/i;
const childLock = /童锁|物理控制锁|child.?lock|button.?lock/i;
const fieldAliases = [
  [/提示音|蜂鸣|buzzer|beep/i,['提示音','按键音']],
  [/屏幕|显示|指示灯|灯光|display|\bled\b/i,['屏幕灯光','屏幕','显示屏','屏幕灯']],
  [childLock,['物理控制锁','童锁','控制锁']],
  [/延时时间|定时时间|(?:delay|timer).*(?:time|duration)/i,['延时时间','延时']],
  [/延时|定时|timer|delay/i,['延时开关','延时']],
  [/自定义睡眠|custom.?sleep/i,['自定义睡眠','睡眠开关']],
];
const groupFields = (device,group) => {
  const full=norm(group.name);
  const prefix=[...(device.aliases??[])].sort((a,b)=>b.length-a.length).find(alias=>full.startsWith(alias));
  const short=prefix?full.slice(prefix.length).replace(/^[-_·:：的]+/u,''):full;
  const aliases=fieldAliases.find(([pattern])=>pattern.test(short))?.[1]??[];
  return [...new Set([short,full,...aliases])].filter(Boolean).sort((a,b)=>b.length-a.length);
};

const modes = {
  cool:['制冷'], heat:['制热','取暖'], dry:['除湿','干燥'], fan_only:['送风','通风'],
  heat_cool:['自动冷暖'], auto:['自动'], manual:['手动'], off:['关闭','关','停止'],
  on:['开启','打开','开'], eco:['节能','经济'], sleep:['睡眠','夜间'], comfort:['舒适'],
  low:['低','低速','低风','低档','低挡'], medium:['中','中速','中风','中档','中挡'],
  high:['高','高速','高风','高档','高挡'], silent:['静音','静音模式'], turbo:['强劲','快速'],
  natural:['自然风','自然'], normal:['普通','标准','直吹'], smart:['智能'],
  vertical:['上下','垂直'], horizontal:['左右','水平'], both:['全向','上下左右'],
  forward:['正转','正向'], reverse:['反转','反向'], continuous:['连续','连续除湿'],
};
const names = {
  temperature:['目标温度','设定温度','温度'], humidity:['目标湿度','设定湿度','湿度'],
  brightness:['亮度'], position:['开合位置','开度','位置','开合比例'], speed:['风速','风力'],
  volume:['音量'], mode:['运行模式','模式'], preset:['预设模式','预设','模式'],
  fan_mode:['风挡','风档','风速','风力'], swing_mode:['摆风','上下摆风'],
  swing_horizontal_mode:['水平摆风','左右摆风'], oscillation:['摇头'], direction:['风向','转向'],
  source:['输入源','信号源'], sound_mode:['播放模式','声音模式'], mute:['静音'],
};
const powerOn=/^(?:打开|开启|启动|开|开机)$/;
const powerOff=/^(?:关闭|关掉|关|关机)$/;
const plugPower=(device,{group,op})=>op.key==='power'&&op.kind==='power'&&
  (group.plugPower===true||device.xiaomi?.plug?.switch===group.entity);
const plugReadings=[
  ['currentPowerW','当前功率','瓦',/^(?:功率|当前功率|实时功率|现在多少瓦)$/],
  ['todayEnergyKWh','今日用电','度',/^(?:今天|今日)(?:用了|用掉了)?(?:用电(?:量)?|耗电(?:量)?|电量|度电|电)$/],
  ['yesterdayEnergyKWh','昨日用电','度',/^(?:昨天|昨日)(?:用了|用掉了)?(?:用电(?:量)?|耗电(?:量)?|电量|度电|电)$/],
  ['monthEnergyKWh','本月用电','度',/^(?:这个月|本月|当月)(?:用了|用掉了)?(?:用电(?:量)?|耗电(?:量)?|电量|度电|电)$/],
  ['last30DaysEnergyKWh','近一个月用电','度',/^(?:近|过去|最近)(?:30天|三十天|一个月|1个月)(?:内)?(?:用了|用掉了)?(?:用电(?:量)?|耗电(?:量)?|电量|度电|电)$/],
  ['todaySwitchTransitions','今日开关次数','次',/^(?:今天|今日)?(?:开关|通断|切换)(?:了)?(?:次数)?$/],
];
function plugReading(device,phrase){
  if(!(device.xiaomi?.plug||device.xiaomi?.plugUsage))return null;
  const query=phrase.replace(/^的/,'').replace(/(?:一共|总共)/,'')
    .replace(/用(?:了|掉了)?(?:多少|几)(?:度电?|电)?$/,'用电')
    .replace(/(?:是多少|多少次|几次|多少瓦|多少度|多少|呢)$/,'');
  const row=plugReadings.find(([,label,,pattern])=>label===query||pattern.test(query)||
    label==='当前功率'&&phrase==='现在多少瓦');
  if(!row)return null;
  const [key,label,unit]=row;
  const usage=device.xiaomi.plugUsage;
  const value=usage?.[key];
  if(device.status!=='online'||!Number.isFinite(value))return `${device.name}的${label}当前状态未知。`;
  const shown=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:unit==='度'?3:1}).format(value);
  const prefix=usage.energySources?.[key.replace('EnergyKWh','')]==='estimated'?'估算为':'';
  return `${device.name}，${label}${prefix} ${shown}${unit}。`;
}
const remote = {
  开机:powerOn,
  关机:powerOff,
  静音:/^(?:静音|开启静音|打开静音)$/,
  取消静音:/^(?:取消静音|关闭静音|解除静音)$/,
  '频道 +':/^(?:频道加|下一个频道|下一台|频道\+)$/,
  '频道 −':/^(?:频道减|上一个频道|上一台|频道[-−])$/,
  '音量 +':/^(?:提高音量|音量加|音量调大|音量\+|调大音量)$/,
  '音量 −':/^(?:降低音量|音量减|音量调小|音量[-−]|调小音量)$/,
  切换输入源:/^(?:切换(?:输入|信号)源)$/,
};
const actionPatterns = {
  open:/^(?:打开|开启|开|拉开)$/, close:/^(?:关闭|关掉|关|拉上|合上)$/, turn_on:remote.开机, turn_off:remote.关机,
  stop:/^(?:停|停止)(?:播放|清扫|扫地|开合|移动)?$/,
  start:/^(?:开始|启动)(?:清扫|扫地)?$/,
  dock:/^(?:回去充电|回基座|返回基座|回充|回充电座)$/,
  play:/^(?:继续播放|开始播放|播放)$/, pause:/^(?:暂停|暂停播放|暂停清扫|暂停扫地)$/,
  next_track:/^(?:下一首|下一曲)$/, previous_track:/^(?:上一首|上一曲)$/,
  volume_up:remote['音量 +'], volume_down:remote['音量 −'],
};
function optionNames(value,op){
  const full=norm(value);
  if(op?.choiceLabels)return Object.hasOwn(op.choiceLabels,value)?[full,norm(op.choiceLabels[value])]:[full];
  const [short,details]=full.split('(');
  const synonyms=String(value).normalize('NFKC').match(/\(([^)]+)\)/)?.[1].split(/[、,，/]/u).map(norm)??[];
  return [...new Set([full,...(modes[full]??[]),...(details?[short,...synonyms]:[])])];
}
const options=op=>op.choices??op.options??[];
const digits='[\\d.〇零一二两三四五六七八九十百]+';
const numeric = new RegExp(`^(?:调(?:节)?到|设置?(?:为|到|成)?|开到|拉到|升到|降到|打开到)(?:百分之)?(${digits})(%|(?:摄氏)?度|.*)?$`);
const increment = new RegExp(`^(?:调高|升温|升高|调低|降温|降低|升|降|暖|凉)(一点儿?|一些|点|${digits}(?:摄氏)?度)$`);
// Parse only a complete temperature expression. Keep questions, schedules and
// compound requests out of the numeric parser, including on a follow-up turn.
const tempNumber='[0-9〇零一二两三四五六七八九十]+(?:[.点][0-9〇零一二两三四五六七八九]+)?';
const setTemp='(?:(?:调(?:整|节)?|设(?:置|定)?|改)(?:到|至|为|成)?|(?:升|降|提高|降低|调高|调低)(?:到|至))';
const tempField='(?:(?:目标|设定)?温度|温控|温)';
const tempUnit='(?:摄氏度|度|°c|°)?';
const absoluteTemp=new RegExp('^(?:'+tempField+')?'+setTemp+'(?:一下)?(?:'+tempField+')?(?:到|至|为|成)?('+tempNumber+')'+tempUnit+'$');
const bareTemp=new RegExp('^('+tempNumber+')'+tempUnit+'$');
const askTemp=new RegExp('^(?:'+setTemp+'(?:一下)?'+tempField+'|'+tempField+setTemp+'(?:一下)?|调温|调一下温度)$');
const relativeTemp=new RegExp('^(?:'+tempField+')?(调高|调低|升高|降低|提高|升温|降温|加|增加|减|减少|升|降)(?:了)?('+tempNumber+')(?:摄氏度|度|°c|°)$');
function temperatureNumber(text){
  const [whole,fraction]=text.split(/[.点]/);
  const decimalDigits=value=>[...value].map(amount).join('');
  const integer=whole.includes('十')?amount(whole):Number(decimalDigits(whole));
  return integer+(fraction?Number('0.'+decimalDigits(fraction)):0);
}
function temperatureRequest(phrase,op){
  const relative=relativeTemp.exec(phrase);
  if(relative){
    const delta=temperatureNumber(relative[2])*(/低|降|减/.test(relative[1])?-1:1);
    return {value:Number.isFinite(op.value)?op.value+delta:NaN,base:op.value,specific:true};
  }
  const absolute=absoluteTemp.exec(phrase);
  return absolute?{value:temperatureNumber(absolute[1]),specific:true}:null;
}
const powerQuery=/^(?:电源|(?:开机|关机|电源|开关)状态|(?:现在)?(?:开|关|开机|关机|开启|关闭)(?:着|了)?吗|(?:现在)?(?:开着|关着)没有)$/;
const switchQuery=/^(?:现在|当前)?(?:的?状态(?:怎么样|是什么)?|打开了吗|关掉了吗|开没开|有没有打开|(?:是|是否)(?:开|关|打开|开启|关闭)着?的?吗?|呢)?$/;
const settingQuery=/^(?:现在|当前)?(.*?)(?:设为多少|设置成什么|是多少|是什么|是多少度|多少度|怎么样|多少|是什么档|吗|呢)?$/;

// Keep H8 control local and confirmed. No writable handle goes into the model's target list.
const supported=device=>device?.source==='xiaomi_home'||isAirx(device);
const airxControls={power:'power',humidity:'number',mode:'choice'};
const airxFields=Object.values(airxSwitches).flat();
function operations(device) {
  if(!supported(device)||airxHeadWarning(device))return [];
  const airx=isAirx(device);
  return (device.controls??[]).flatMap(group=>{
    const domain=group.entity.split('.')[0];
    const switchName=airx&&airxSwitchName(group);
    if(airx&&(group.remote||domain!=='humidifier'&&!switchName))return [];
    if(group.remote!==true&&!['switch','light','fan','humidifier','climate','cover','vacuum','media_player','number','select'].includes(domain))return [];
    if(blocked.test([device.originalName,device.model].join(' '))||
      blocked.test(group.name)&&!childLock.test(group.name))return [];
    if(/热水器|kettle|water.?heater/i.test([device.originalName,device.model].join(' ')))return [];
    const allowed=airx?group.operations.filter(op=>airxControls[op.key]===op.kind&&(!switchName||op.key==='power')):group.operations;
    const fields=switchName?airxSwitches[switchName]:airx?['主电源','电源']:groupFields(device,group);
    return allowed.map(op=>({group,op,domain,switchName,groupFields:fields}));
  });
}

function available(device,{group,op}) {
  return device.status==='online'&&group.available!==false&&op.enabled!==false;
}

function requestFor(item, phrase, allowPower, heater, primaryPlugPower) {
  const {group,op,domain,groupFields}=item;
  const {key,kind}=op;
  if(group.remote)return remote[op.label]?.test(phrase)?{specific:true}:null;
  const fields=['value','option','power'].includes(key)?groupFields:names[key]??[];
  const head=fields.find(field=>phrase.startsWith(field));
  let content=head?phrase.slice(head.length):phrase;
  const tail=!head&&kind==='power'?fields.find(field=>phrase.endsWith(field)):'';
  if(tail)content=phrase.slice(0,-tail.length);
  const specific=Boolean(head||tail);
  if(kind==='power'){
    if(primaryPlugPower&&content==='通电'&&op.canTurnOn)return {value:true,specific};
    if(primaryPlugPower&&content==='断电'&&op.canTurnOff)return {value:false,specific};
    // A lone H8 accessory can never substitute for the main power control.
    if(domain==='switch'&&!specific&&(item.switchName||!allowPower||auxiliary.test(group.name)))return null;
    if(powerQuery.test(content)||specific&&(item.switchName?switchQuery.test(content):
      settingQuery.test(content)&&/状态|吗|呢|开没开/.test(content)))return {read:true,specific};
    if(remote.开机.test(content)&&op.canTurnOn)return {value:true,specific};
    if(remote.关机.test(content)&&op.canTurnOff)return {value:false,specific};
    return null;
  }
  if(kind==='action')return actionPatterns[key]?.test(phrase)?{}:null;
  const query=settingQuery.exec(phrase)?.[1];
  if(fields.includes(query))return {read:true,specific:true};
  if(kind==='number'){
    if(heater&&key==='temperature'){
      const temperature=temperatureRequest(phrase,op);
      if(temperature)return temperature;
    }
    if(!specific&&!['temperature','position'].includes(key))return null;
    const match=numeric.exec(content);
    const units=key==='temperature'?['度','摄氏度']:[op.unit,...(op.unit==='h'?['小时','时']:[])];
    if(match&&(!match[2]||units.includes(match[2])))
      return {value:amount(match[1]),specific};
    const delta=key==='temperature'?increment.exec(content):null;
    if(delta){
      const offset=/^(调低|降|凉)/.test(content)?-1:1;
      const magnitude=/^(一点儿?|一些|点)$/.test(delta[1])?op.step:amount(delta[1].replace(/(?:摄氏)?度$/,''));
      const value=Number.isFinite(op.value)?Number((op.value+offset*magnitude).toFixed(8)):NaN;
      return {value,base:op.value,specific};
    }
    return null;
  }
  if(kind==='choice'){
    if(key==='mode'&&domain==='climate'&&options(op).includes('off')&&remote.关机.test(content))
      return {value:'off',fallback:true};
    if(key==='mode'&&domain==='climate'&&remote.开机.test(content)){
      const runnable=options(op).filter(value=>value!=='off');
      if(runnable.length===1)return {value:runnable[0],fallback:true};
    }
    if(!specific&&['value','option'].includes(key))return null;
    if(/^(?:关闭|关掉|取消|停止)/.test(content)&&!['oscillation','mute'].includes(key))return null;
    const spoken=content.replace(/^(?:切换到|切(?:换)?成|切到|设置?(?:为|到)?|调到|换成|启用|设成|打开|开启|关闭|取消|开)/,'').replace(/模式$/,'');
    const toggle=key==='oscillation'||key==='mute';
    if(toggle&&specific&&!content&&key==='oscillation')return {read:true,specific};
    if(toggle&&specific&&(!content||powerOn.test(content)))return {value:'on',specific};
    if(toggle&&specific&&powerOff.test(content))return {value:'off',specific};
    const choice=options(op).find(value=>optionNames(value,op).includes(spoken)||
      toggle&&phrase===(value==='on'?'打开':'关闭')+fields[0]||
      toggle&&key==='mute'&&value==='off'&&['取消静音','解除静音'].includes(phrase));
    if(choice!==undefined&&(!blocked.test(choice)))return {value:choice,specific};
  }
  return null;
}

function candidates(device,phrase) {
  if(isAirx(device)&&/^(?:调到|设为|设置为)(?:百分之|.*%$)/.test(phrase))phrase='目标湿度'+phrase;
  const capability=operations(device);
  const powerDomain={heater:['climate'],dryer:['humidifier','climate','fan'],fan:['fan'],
    tv:['media_player'],speaker:['media_player'],plug:['switch']}[device.xiaomi?.kind]??[];
  const switches=capability.filter(item=>item.domain==='switch');
  const mainSwitch=!capability.some(item=>powerDomain.includes(item.domain)&&item.domain!=='switch')&&switches.length===1;
  const hasPrimaryPlugPower=capability.some(item=>plugPower(device,item));
  const heater=isHeatDevice(device);
  let rows=capability.flatMap(item=>{
    const primaryPlugPower=plugPower(device,item);
    const result=requestFor(item,phrase,hasPrimaryPlugPower?primaryPlugPower:mainSwitch,heater,primaryPlugPower);
    if(result&&hasPrimaryPlugPower&&!primaryPlugPower&&!result.specific&&item.op.kind==='power')return [];
    if(result&&powerDomain.length&&item.op.kind==='power'&&!result.specific&&
      !powerDomain.includes(item.domain)&&!(item.domain==='switch'&&mainSwitch))return [];
    return result?[{...item,...result}]:[];
  });
  if(rows.some(row=>row.specific))rows=rows.filter(row=>row.specific);
  if(rows.some(row=>!row.fallback))rows=rows.filter(row=>!row.fallback);
  return rows;
}

function valid({value,op,read}) {
  if(read||op.kind!=='number')return true;
  return Number.isFinite(value)&&value>=op.min&&value<=op.max&&
    Math.abs((value-op.min)/op.step-Math.round((value-op.min)/op.step))<1e-6;
}

const confirmRequired=(device,item)=>!item.read&&(isAirx(device)||plugPower(device,item)||Boolean(item.op.confirm)||auxiliary.test(item.group.name)&&['switch','number','select'].includes(item.domain)&&/控制锁|童锁|lock|延时|定时|timer|delay/i.test(item.group.name)||
  isHeatDevice(device)&&!(item.op.key==='power'&&item.value===false||item.op.key==='mode'&&item.value==='off')||
  item.op.key==='mode'&&item.domain==='climate'&&['heat','heat_cool','auto'].includes(item.value));

const sameIdentity=(left,right)=>left.id===right.id&&left.source===right.source&&
  left.sourceKey===right.sourceKey&&left.originalName===right.originalName;
const itemLabel=({group,op,groupFields,switchName})=>switchName||(['value','option'].includes(op.key)||op.kind==='power'&&auxiliary.test(group.name)
  ?groupFields.at(-1)??op.label:op.label);
const itemUnit=op=>op.key==='temperature'?'度':op.unit??'';
const description=item=>{
  const {op,value}=item;
  const label=itemLabel(item);
  if(op.kind==='power')return (value?'打开':'关闭')+label;
  if(value===undefined)return label;
  const shown=typeof value==='number'?value:optionNames(value,op)[1]??value;
  return `${label}设为${shown}${itemUnit(op)}`;
};

function reading(device,item) {
  if(!available(device,item))return `${device.name}当前状态未知。`;
  const {op}=item;
  const displayed=op.kind==='power'?(op.value===true?'已开启':op.value===false?'已关闭':null):
    op.kind==='choice'&&op.value!=null?optionNames(op.value,op)[1]??op.value:op.value;
  return displayed==null?`${device.name}的${itemLabel(item)}当前状态未知。`:
    `${device.name}的${itemLabel(item)}，${displayed}${itemUnit(op)}。`;
}

const clean=text=>norm(text).replace(/^(?:请|帮我|麻烦你?|把|将|给|帮忙)+/,'').replace(/(?:一下|吧)$/,'');
const allowConfirm=/^(?:确认(?:执行)?|确定|可以|好|好的|是的|嗯|行|对)$/;
const multiSplit=/(?:并(?:且)?|然后|接着|顺便|同时)(?=把|将|设|调|开|关|停)|[，,、；;]/u;
const itemKey=item=>[item.group.entity,item.op.key,item.switchName||item.op.label,item.value,item.base];
const sameItem=(a,b)=>JSON.stringify(itemKey(a))===JSON.stringify(itemKey(b));
const needsConfirmedFlag=(device,item)=>Boolean(item.switchName)||plugPower(device,item);
const masksAirxField=(device,alias)=>airxFields.some(field=>alias.endsWith(field))||
  device.aliases.some(name=>alias.includes(name+'的'));
function overlapsAirxSwitch(alias,devices){
  return airxFields.some(field=>alias.endsWith(field)&&devices.some(device=>isAirx(device)&&
    device.aliases.includes(alias.slice(0,-field.length).replace(/的$/,''))));
}

function replay(device,phrases) {
  return phrases.map(phrase=>{
    const rows=candidates(device,phrase);
    return rows.length===1?rows[0]:null;
  });
}

// Only repair a misheard heater name inside an explicit temperature request.
// Keep the original transcript for the conversation's correction disclosure.
const misheardHeater=/(?:吃|去|曲|区)暖[气器]|取暖气/u;
export async function miVoice(ctx) {
  const raw=clean(ctx.text);
  if(misheardHeater.test(raw)){
    const explicit=voiceAliasMatches(raw,ctx.devices).some(({alias})=>misheardHeater.test(alias));
    const fixed=raw.replace(misheardHeater,'取暖器');
    const matches=voiceAliasMatches(fixed,ctx.devices);
    if(!explicit&&matches.length&&matches.every(({device,alias})=>{
      const action=withoutVoiceAlias(fixed,alias);
      return device.source==='xiaomi_home'&&isHeatDevice(device)&&alias.endsWith('取暖器')&&
        (absoluteTemp.test(action)||relativeTemp.test(action)||askTemp.test(action));
    })){
      const result=await handleMi({...ctx,text:fixed});
      if(result)return {...result,correctedText:ctx.text.replace(/\s/gu,'').replace(misheardHeater,'取暖器')};
    }
  }
  return handleMi(ctx);
}

async function handleMi(ctx) {
  const text=clean(ctx.text);
  const guard=ctx.previous?.miGuard;
  let current, phrases, items;
  if(guard&&allowConfirm.test(text)){
    current=ctx.refreshDevices().find(device=>sameIdentity(device,guard.device));
    if(!current)return {reply:'设备授权已变化，请重新说明。'};
    phrases=guard.phrases;
    items=replay(current,phrases);
    if(items.some((item,index)=>!item||JSON.stringify(itemKey(item))!==guard.keys[index]))
      return {reply:'设备能力或设定已变化，请重新说明。'};
  }else{
    if(/(?:别|不要|不许|不用|先不|暂不|不能|不想|不需要|等会|稍后|晚点|如果|假如|之后|再来|或者|以及|能不能|可不可以)/.test(text))return null;
    if(/^(?:你能否|是否可以|可以不可以|能否)(?!查|看)/.test(text)&&
      voiceAliasMatches(text,ctx.devices).some(({device})=>supported(device)))
      return {reply:'请直接说出现在要查询或控制的项目。'};
    const devices=ctx.devices;
    // A pause between the heater name and its setpoint is not a second action.
    const spoken=ctx.text.normalize('NFKC').replace(/(暖[气器])\s*,\s*(?=调|设|温度|目标温度)/gu,'$1');
    const parts=spoken.split(multiSplit).map(clean).filter(Boolean);
    const pending=ctx.previous?.temperaturePrompt;
    let matches;
    if(pending&&parts.length===1&&(bareTemp.test(text)||absoluteTemp.test(text))){
      const device=devices.find(d=>sameIdentity(d,pending));
      if(!device)return {reply:'设备授权已变化，请重新说明。'};
      parts[0]=bareTemp.test(text)?'调到'+text:text;
      matches=[{device,alias:''}];
    }else matches=voiceAliasMatches(parts[0]??'',devices);
    if(!matches.length&&parts.length===1&&ctx.previous?.miDevice){
      const device=devices.find(candidate=>sameIdentity(candidate,ctx.previous.miDevice));
      if(supported(device)&&/^(?:再|还是|也|它|把它|给它|温度|目标温度)/.test(text))matches.push({device,alias:''});
      else if(isAirx(device)&&/^(?:打开|开启|关闭|关掉)它的.+/.test(text))matches.push({device,alias:'它'});
    }
    if(matches.some(({device,alias})=>!isAirx(device)&&overlapsAirxSwitch(alias,devices)))
      return {reply:'设备名称和加湿器设置名称重叠，请加上房间或换用设备原名。'};
    if(!matches.some(({device})=>supported(device)))return null;
    const named=[...new Set(matches.map(({device})=>device))];
    if(named.length!==1){
      if(!named.every(supported)&&!matches.some(({device,alias})=>device.customAliases?.includes(alias)))return null;
      if(named.some(isAirx)||matches.some(({device,alias})=>supported(device)&&(candidates(device,withoutVoiceAlias(parts[0],alias)).length||
        plugReading(device,withoutVoiceAlias(parts[0],alias)))))
        return {reply:'有多台设备匹配这个名称，请加上房间或说出设备的完整名称。'};
      return null;
    }
    current=named[0];
    const other=parts.slice(1).map(part=>voiceAliasMatches(part,devices));
    if(other.some(matches=>matches.some(({device})=>device!==current)))return null;
    const queryOnly=/^(?:请?问(?:一下)?|看(?:看|一下)|查(?:看)?(?:一下)?|告诉我)/.test(parts[0]);
    const first=clean(withoutVoiceAlias(parts[0],matches[0].alias))
      .replace(/^(?:请?问(?:一下)?|看(?:看|一下)|查(?:看)?(?:一下)?|告诉我)/,'')
      .replace(/^(?:再|还是|也|它)+/,'');
    phrases=[first,
      ...parts.slice(1).map((part,index)=>clean(other[index].length?withoutVoiceAlias(part,other[index][0].alias):part))];
    if(isAirx(current)){
      // A custom name can absorb the entire switch name (e.g. “H8的童锁”).
      // Require an explicit field in that case instead of proposing main power.
      const aliases=[matches[0].alias,...other.map(rows=>rows[0]?.alias??'')];
      phrases=phrases.map(phrase=>phrase.replace(/^的/,''));
      if(phrases.some((phrase,index)=>(powerOn.test(phrase)||powerOff.test(phrase)||powerQuery.test(phrase))&&
        masksAirxField(current,aliases[index])))
        return {reply:'设备名称和设置名称可能重叠，请明确说出主电源或具体设置。'};
    }
    if(!queryOnly&&isHeatDevice(current)&&phrases.length===1&&askTemp.test(first)){
      const temps=operations(current).filter(item=>item.op.key==='temperature');
      if(temps.length!==1)return {reply:current.name+'没有唯一可选的目标温度，请查看设备页面。'};
      if(!available(current,temps[0]))return {reply:current.name+'当前离线或温控暂不可用。'};
      const {min,max,step}=temps[0].op;
      const {id,source,sourceKey,originalName}=current;
      return {reply:current.name+'要调到多少度？可设 '+min+' 至 '+max+' 度，步长 '+step+' 度。',followUp:true,
        state:{temperaturePrompt:{id,source,sourceKey,originalName}}};
    }
    const choices=phrases.map(phrase=>candidates(current,phrase));
    const profile=isAirx(current)?current.airx:current.xiaomi;
    const metrics=[...(profile?.metrics??[]),...(profile?.voiceReadings??[])];
    if(parts.length===1){
      const usage=plugReading(current,phrases[0]);
      if(usage)return {reply:usage};
      let query=settingQuery.exec(phrases[0])?.[1];
      if(/^(?:现在|当前)(?:多少度|温度(?:是多少|多少|呢)?)$/.test(phrases[0]))query='当前温度';
      if(/^(?:现在|当前)湿度(?:是多少|多少|呢)?$/.test(phrases[0]))query='当前湿度';
      if(/^(?:有没有|有无|有|出)?故障(?:了吗|吗)?$/.test(phrases[0]))query='故障';
      if(/^(?:在加热吗|在制热吗|正在加热吗|正在制热吗|运行状态)$/.test(phrases[0]))query='工作状态';
      if(/^(?:延时还剩多久|还有多久关闭)$/.test(phrases[0]))query='延时剩余';
      if(isAirx(current)){
        query=query?.replace(/^的/,'');
        if(/^(?:运行状态|工作状态|现在在做什么|(?:现在|正)?在加湿吗)$/.test(first)){
          const status=ctx.statuses?.().find(item=>item.device.id===current.id);
          if(status)return {reply:`${current.name}，${status.text}。`};
        }
        if(query==='湿度'||query==='环境湿度')query='当前湿度';
        if(query==='设定湿度')query='目标湿度';
        if(/^机头(?:的?状态(?:如何)?|(?:是否|有没有)?分离了?|(?:是否)?正常|装好了?)?$/.test(query))query='机头';
        if(query==='模式'||/^(?:现在|当前)?(?:是)?什么模式$/.test(phrases[0]))query='运行模式';
        if(/^(?:水箱)?(?:水位|水量|剩余水量)(?:还?剩|还有)?$/.test(query)||/^(?:水箱)?(?:还剩多少水|还有多少水|还有水吗|缺水吗)$/.test(phrases[0]))query='水位';
      }
      const metric=metrics.find(({label})=>label===query);
      if(metric)return {reply:current.status==='online'&&metric.value!=null
        ?`${current.name}，${metric.label} ${metric.value}${metric.unit??''}。`:'当前状态未知。'};
      if(isAirx(current)&&(['当前湿度','水位','机头'].includes(query)||
        ['目标湿度','运行模式'].includes(query)&&!choices[0].length))
        return {reply:`${current.name}的${query}当前状态未知。`};
    }
    if(parts.length===1&&!choices[0].length){
      const readPower=powerQuery.test(isAirx(current)?phrases[0].replace(/^主电源/,''):phrases[0]);
      if(readPower&&!profile?.activity)return {reply:`${current.name}的电源状态未知。`};
      if(readPower||/^(?:运行状态|工作状态|现在在做什么)$/.test(phrases[0])){
        if(!profile?.activity)return {reply:`${current.name}当前状态未知。`};
        const state=profile.activity;
        const label={on:'已开启',off:'已关闭',idle:'空闲',playing:'正在播放',paused:'已暂停',
          open:'已打开',closed:'已关闭',opening:'正在打开',closing:'正在关闭',
          cleaning:'正在清扫',docked:'已回基座',returning:'正在返回基座'}[state]??optionNames(state)[1]??state;
        return {reply:current.status==='online'?`${current.name}，${label}。`:'当前状态未知。'};
      }
      if(/^(?:打开|开启|关闭|关掉|开机|关机|切换|设置|设为|调到|升温|降温|调高|调低|温度调|运行模式|预设模式)/.test(phrases[0])||
        isAirx(current)&&(/湿度|水位|机头|模式|切到|主电源|灯/.test(phrases[0])||airxFields.some(field=>phrases[0].includes(field)))){
        if(isAirx(current)&&current.status!=='online')return {reply:`${current.name}当前离线或状态未知。`};
        const warning=airxHeadWarning(current);
        if(warning)return {reply:`${current.name}的${warning}，暂时只能查询状态。`};
        return {reply:`${current.name}未提供匹配的控制项，请查看设备页面。`};
      }
      return null;
    }
    if(!choices[0].length)return null;
    if(choices.some(rows=>rows.length>1))return {reply:'这台设备有多个匹配的控制项，请说出设置的完整名称。'};
    items=choices.map(rows=>rows[0]);
    if(items.some(item=>!item)||items.length>5||items.length>1&&items.some(item=>item.read))
      return {reply:'有一项需要单独说明。这次没有执行，请分开说。'};
    if(items.length===1&&items[0].read)return {reply:reading(current,items[0])};
    if(queryOnly)return {reply:`请直接说出要查询的${current.name}状态。`};
    if(items.length===1&&!confirmRequired(current,items[0])&&localVoice(ctx.text,ctx.targets??[])?.targetId)return null;
    if(items.some(item=>!available(current,item)))return {reply:`${current.name}当前离线或不满足操作条件。`};
    if(items.some(item=>!valid(item)))return {reply:`${current.name}的设定值未知、超出范围或不符合调节步长。`};
    if(items.some(item=>confirmRequired(current,item))){
      const {id,source,sourceKey,originalName}=current;
      return {reply:`确认让${current.name}${items.map(description).join('，')}吗？`,followUp:true,
        choices:['确认执行','取消'],state:{miGuard:{device:{id,source,sourceKey,originalName},phrases,keys:items.map(item=>JSON.stringify(itemKey(item)))}}};
    }
  }

  if(items.some(item=>!available(current,item)||!valid(item)))return {reply:`${current.name}当前离线或不满足操作条件。`};
  const replies=[];
  for(const [index,item] of items.entries()){
    if(ctx.signal?.aborted)break;
    let result;
    const confirmed=guard&&allowConfirm.test(text)&&needsConfirmedFlag(current,item);
    try{result=await ctx.control({device:current.id,entity:item.group.entity,control:item.op.key,value:item.value,
      ...(confirmed&&{confirmed:true})},()=>{
      const latest=ctx.refreshDevices().find(device=>sameIdentity(device,current));
      const [match]=latest?replay(latest,[phrases[index]]):[];
      if(!match||!sameItem(match,item)||!available(latest,match)||!valid(match)||confirmed&&!needsConfirmedFlag(latest,match))
        throw Object.assign(Error('设备授权或状态已变化。'),{status:409});
    });}catch(error){
      if(!replies.length)throw error;
      replies.push(error.status?error.message:'后续操作结果未确认，请检查设备。');
      break;
    }
    replies.push(description(item)+(result.confirmed?'，设备状态已更新。':'，指令已发送，设备状态待确认。'));
  }
  const {id,source,sourceKey,originalName}=current;
  return {reply:`${current.name}，${replies.join(' ')}`,state:{miDevice:{id,source,sourceKey,originalName}}};
}

const actionExamples={open:'打开',close:'关闭',stop:'停止',turn_on:'打开',turn_off:'关闭',
  start:'开始清扫',pause:'暂停',dock:'返回基座',play:'播放',next_track:'下一首',previous_track:'上一首',
  volume_up:'提高音量',volume_down:'降低音量'};
const remoteExamples={开机:'开机',关机:'关机',静音:'静音',取消静音:'取消静音','频道 +':'下一个频道',
  '频道 −':'上一个频道','音量 +':'提高音量','音量 −':'降低音量',切换输入源:'切换输入源'};

export function airxNotes(device) {
  if(!isAirx(device))return [];
  const warning=airxHeadWarning(device);
  if(warning)return [warning+'，暂时只能查询状态。'];
  const items=operations(device);
  if(!items.length)return ['当前只支持查询设备上报的状态。'];
  const notes=['语音操作需要确认后才会执行。'];
  for(const {op} of items){
    if(op.key==='humidity')notes.push(`目标湿度可设为 ${op.min}%–${op.max}%，步长 ${op.step}%。`);
    if(op.key==='mode')notes.push('可选模式有'+options(op).map(value=>optionNames(value,op)[1]??value).join('、')+'。');
  }
  return notes;
}

export function miHelp(device) {
  if(!supported(device))return [];
  const label=[device.area,device.name].filter(Boolean).join('的');
  const main=isAirx(device)&&masksAirxField(device,norm(label))?'主电源':'';
  const phrases=new Set();
  if(isAirx(device)){
    for(const metric of device.airx.metrics??[])phrases.add(label+metric.label+
      (metric.label==='机头'?'正常吗':metric.label==='运行模式'?'是什么':'是多少'));
    if(device.airx.activity)phrases.add(label+main+'开了吗');
    if(device.airx.action)phrases.add(label+'运行状态');
  }
  for(const item of operations(device)){
    const {group,op}=item;
    const field=names[op.key]?.[0]??item.groupFields.at(-1);
    const commands=[];
    if(item.switchName){
      if(!available(device,item))continue;
      if(op.canTurnOn)commands.push('打开'+item.switchName);
      if(op.canTurnOff)commands.push('关闭'+item.switchName);
      commands.push(item.switchName+'开了吗');
    }else if(group.remote)commands.push(remoteExamples[op.label]);
    else if(op.kind==='power'){
      if(op.canTurnOn)commands.push('打开'+main);
      if(op.canTurnOff)commands.push('关闭'+main);
      commands.push(main+'开了吗');
      if(plugPower(device,item)){
        if(op.canTurnOn)commands.push('通电');
        if(op.canTurnOff)commands.push('断电');
      }
      if(item.domain==='switch')commands.push('打开'+field,'关闭'+field,field+'状态');
    }else if(op.kind==='action')commands.push(actionExamples[op.key]);
    else if(op.kind==='choice'){
      const value=options(op).find(value=>!['off','on'].includes(value))??options(op)[0];
      if(value!==undefined)commands.push(field+'设为'+(optionNames(value,op)[1]??value));
      commands.push(field+'是什么');
    }else if(op.kind==='number'){
      const sample=Number.isFinite(op.value)&&valid({...item,value:op.value})&&(op.value!==0||op.min!==0)
        ?op.value:Number((Math.min(op.max,op.min+op.step)).toFixed(8));
      commands.push(field+'调到'+sample+(op.key==='temperature'?'度':op.unit??''),field+'是多少');
    }
    for(const command of commands){
      if(!command)continue;
      const [match,...rest]=candidates(device,norm(command));
      if(match&&!rest.length&&match.group===group&&match.op===op&&valid(match)){
        const verb=/^(打开|关闭|暂停|停止|拉开|拉上)(.*)$/.exec(command);
        const subject=label+(item.switchName?'的':'');
        phrases.add(verb?verb[1]+subject+verb[2]:subject+command);
      }
    }
  }
  for(const metric of [...(device.xiaomi?.metrics??[]),...(device.xiaomi?.voiceReadings??[])])phrases.add(label+metric.label+'是多少');
  if(device.xiaomi?.plug||device.xiaomi?.plugUsage)
    for(const [,reading] of plugReadings)phrases.add(label+reading+'是多少');
  if(device.xiaomi?.activity)phrases.add(label+'运行状态');
  return [...phrases];
}
