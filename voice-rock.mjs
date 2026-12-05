import {localVoice,amount,voiceAliasMatches,withoutVoiceAlias} from './voice.mjs';

const normalize=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[\s，,。！？!?、]/gu,'');
const clean=text=>normalize(text).replace(/^(?:请)?(?:帮我)?(?:把)?/u,'').replace(/(?:一下|吧)$/u,'');
const say=(label,value)=>label+' '+value;
const lookup=(table,key)=>table&&Object.hasOwn(table,key)?table[key]:undefined;
const states={
  idle:'待机',docked:'在基座',cleaning:'清扫中',paused:'已暂停',returning:'回充中',error:'设备异常',
  charging:'充电中',charging_complete:'已充满',washing_the_mop:'回洗拖布中',emptying_the_bin:'集尘中',
  standby:'待机',off:'已关机',washing:'洗涤中',rinsing:'漂洗中',spinning:'脱水中',drying:'烘干中',
  soaking:'浸泡中',weighing:'称重中',cooling:'冷却中',under_delay_start:'等待预约启动',done:'洗护已完成',
  cloth_ready:'衣物已就绪',aftercare:'护理中',in_care:'护理中',steam_caring:'蒸汽护理中',
  waiting_for_aftercare:'等待护理',waiting_for_drying:'等待烘干',descaling:'除垢中',pre_heating:'预热中',
  pre_heat_complete:'预热完成',updating:'更新中',none:'正常',ok:'正常',no_error:'正常',
  door_lock_error:'门锁异常',drain_error:'排水异常',refill_error:'进水异常',temperature_error:'温度异常',
  main_brush_jammed:'主刷卡住',side_brush_jammed:'边刷卡住',robot_trapped:'扫地机被困',
};
const options={
  烘干模式:{iron:'熨烫',none:'不烘干',quick:'快速烘干',store:'储存',time_dry:'定时烘干'},
  洗护程序:{mixing:'混合洗',standard:'标准',quick:'快洗',cotton_linen:'棉麻',wool:'羊毛',silk:'丝绸',
    bedding:'床品',rinse_and_spin:'漂洗＋脱水',down:'羽绒',baby_care:'婴童',gentle:'轻柔',deep_self_clean:'筒自洁'},
  洗护模式:{drain:'排水',dry:'烘干',heavy:'强力洗',pre_wash:'预洗',rinse_spin:'漂洗＋脱水',
    spin:'脱水',treatment:'护理',wash:'洗涤',wash_and_dry:'洗涤＋烘干'},
  脱水转速:{none:'默认',very_low:'600转/分钟',mid:'800转/分钟',high:'1000转/分钟',very_high:'1200转/分钟',max:'1400转/分钟'},
  漂洗次数:{none:'默认',min:'1次',low:'2次',mid:'3次',high:'4次',max:'5次'},
  清扫次数:{one:'1次',two:'2次'},
  清扫模式:{mop:'仅拖地',vacuum:'仅扫地',vac_and_mop:'扫拖',smart_mode:'智能',custom:'自定义'},
  水温:{auto:'自动',cold:'冷水'},
};
const commonChoices={off:'关闭',on:'开启',auto:'自动',none:'默认',balanced:'均衡',custom:'自定义',gentle:'轻柔',
  max:'最大',max_plus:'最大＋',quiet:'安静',smart:'智能',smart_mode:'智能',standard:'标准',turbo:'强力',
  off_raise_main_brush:'关闭吸力并抬升主刷',light:'轻柔',low:'低',medium:'中',mid:'中',high:'高',
  deep:'深度',deep_plus:'深度＋',fast:'快速',intense:'强力',mild:'轻柔',min:'最小',normal:'普通',
  close:'贴边',default:'默认'};
function display(label,value){
  if(label==='水温'&&/^\d+$/.test(value))return value+'度';
  return lookup(lookup(options,label),value)??lookup(commonChoices,value)??value;
}
const names={
  启动洗护:['开始洗护','开始洗衣','启动洗衣','开始','启动'],
  继续洗护:['继续洗衣','继续'],暂停洗护:['暂停洗衣','暂停'],
  关闭洗衣机:['关闭洗护','关掉洗衣机','停止洗护','关闭','关机','关掉'],
  开始清扫:['启动清扫','开始扫地','开始扫','开始','启动','继续清扫','继续扫地','继续'],
  暂停清扫:['暂停扫地','暂停扫','暂停'],停止清扫:['停止扫地','停止扫','停止'],
  返回基座:['回基座','返回充电','回去充电','回充','返回充电座','回充电座'],
  查找扫地机:['查找','定位','定位扫地机','找找扫地机'],
  定点清扫:['开始定点清扫','定点扫地'],
  清洗拖布:['洗拖布','回洗拖布'],烘干拖布:['拖布烘干'],
  吸力档位:['吸力','吸力大小'],提示音音量:['音量'],洗护程序:['洗衣程序'],
  清扫次数:['清扫遍数'],当前地图:['地图'],勿扰模式:['勿扰'],
  勿扰开始:['勿扰开始时间'],勿扰结束:['勿扰结束时间'],
  错峰充电开始:['错峰充电开始时间'],错峰充电结束:['错峰充电结束时间'],
};
const dockActions=new Set(['清洗拖布','烘干拖布','集尘']);
const fields=[
  ['battery','电量',/^(?:扫地机)?(?:电量|电池|还剩多少电|还有多少电|剩余电量)$/],
  ['area','清扫面积',/^(?:本次|上次)?(?:清扫面积|扫了多大面积)$/],
  ['duration','清扫用时',/^(?:本次|上次)?(?:清扫用时|清扫时长|清扫时间|扫了多久)$/],
  ['progress','清扫进度',/^(?:当前)?清扫进度$/],
  ['brush','主刷剩余',/^主刷(?:剩余|寿命|还能用多久)$/],
  ['sideBrush','边刷剩余',/^边刷(?:剩余|寿命|还能用多久)$/],
  ['filter','滤网剩余',/^滤网(?:剩余|寿命|还能用多久)$/],
  ['sensorLife','传感器清洁剩余',/^传感器(?:清洁剩余|剩余|寿命|多久清洁)$/],
  ['strainer','基座滤网剩余',/^基座滤网(?:剩余|寿命)$/],
  ['cleaningBrush','基座清洁刷剩余',/^(?:基座)?清洁刷(?:剩余|寿命)$/],
  ['mopDryingTime','拖布烘干剩余',/^拖布烘干(?:剩余|还要多久)(?:时间)?$/],
  ['remaining','洗护剩余时间',/^(?:(?:洗护|洗衣|洗涤)(?:剩余时间|还要多久)|剩余时间|还要多久|多久洗完)$/],
  ['countdown','预约启动倒计时',/^(?:预约(?:启动)?倒计时|(?:预约)?还有多久启动)$/],
  ['program','洗护程序',/^(?:洗护|洗衣)程序$/],
  ['mode','洗护模式',/^洗护模式$/],
  ['temperature','水温',/^水温$/],
  ['spin','脱水转速',/^脱水转速$/],
  ['dryingMode','烘干模式',/^烘干模式$/],
  ['rinseTimes','漂洗次数',/^漂洗次数$/],
];
const consumables=new Set(['brush','sideBrush','filter','sensorLife','strainer','cleaningBrush','mopDryingTime']);
const metrics=new Set(['area','duration','progress']);
const washerParameters=new Set(['program','mode','temperature','spin','dryingMode','rinseTimes']);
const qualified=(named,op)=>[op.label,...(lookup(names,op.label)??[]).filter(label=>label.length>2||named)];
const printable=value=>typeof value==='object'&&value!==null?[value.value,value.unit].filter(Boolean).join(' '):value;
const usualQuery=/^(?:查(?:询|看)?|看(?:看|一下)|问一下|告诉我)(?:一下)?/;

function controlValue(op,input){
  if(op.kind==='choice'){
    const measured=/^([\d〇零一二两三四五六七八九十]+)(次|度|摄氏度|°c|转|转\/分钟)$/.exec(input);
    if(measured)input=amount(measured[1])+measured[2].replace(/^(?:摄氏度|°c)$/u,'度');
    const exact=op.choices.filter(value=>normalize(value)===input);
    const matches=exact.length?exact:op.choices.filter(value=>{
      const translated=normalize(display(op.label,value));
      const variants=[translated,translated.replace(/转\/分钟$/u,'转')];
      return variants.includes(input);
    });
    if(matches.length===1)return matches[0];
  }
  if(op.kind==='time'){
    const clock=/^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(input);
    const spoken=/^([\d〇零一二两三四五六七八九十]+)点(?:(半|[\d〇零一二两三四五六七八九十]+)分?)?$/.exec(input);
    if(clock)return clock.slice(1).map(part=>(part??'0').padStart(2,'0')).join(':');
    if(spoken){
      const hour=amount(spoken[1]);
      const minute=spoken[2]==='半'?30:amount(spoken[2]??'0');
      if(hour>=0&&hour<24&&minute>=0&&minute<60)return [hour,minute,0].map(part=>String(part).padStart(2,'0')).join(':');
    }
  }
  if(op.kind==='number'){
    if(op.unit&&normalize(op.unit)!=='%'&&input.endsWith(normalize(op.unit)))input=input.slice(0,-normalize(op.unit).length);
    const number=input.replace(/^(?:百分之)/,'').replace(/[%％]$/,'');
    const value=/^[-+]?\d+(?:\.\d+)?$/.test(number)?Number(number):amount(number);
    if(Number.isFinite(value))return value;
  }
  return null;
}

function allowed(op,value){
  if(op.kind==='action')return value===undefined;
  if(op.kind==='power')return value===true?op.canTurnOn:value===false&&op.canTurnOff;
  if(op.kind==='choice')return op.choices.includes(value);
  if(op.kind==='time')return /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value);
  if(op.kind==='number'){
    const steps=(value-op.min)/op.step;
    return Number.isFinite(value)&&value>=op.min&&value<=op.max&&Math.abs(steps-Math.round(steps))<1e-6;
  }
  return false;
}
function matchControl(text,op,named){
  const labels=qualified(named,op);
  if(op.kind==='action'){
    if(labels.includes(text)&&(!['开始','启动','继续','暂停','停止','关闭','关掉','关机','查找','定位'].includes(text)||named))
      return {value:undefined};
  }
  if(op.kind==='power'){
    if(dockActions.has(op.label)&&labels.some(label=>[label,'开始'+label,'启动'+label].includes(text)))return {value:true};
    const match=/^(打开|开启|启用|关闭|关掉|禁用|停止|暂停)(.+)$/.exec(text);
    if(match&&labels.includes(match[2]))return {value:['打开','开启','启用'].includes(match[1])};
  }
  if(['choice','number','time'].includes(op.kind)){
    for(const label of labels){
      const setting=text.replace(/^(?:设置|设定|设|调节|调整|调|切换|改)/,'');
      if(!setting.startsWith(label))continue;
      const input=setting.slice(label.length).replace(/^(?:设置|设定|设|调节|调整|调|切换|改)?(?:到|成|为)/,'');
      if(input&&setting!==label&&setting.slice(label.length)!==input)return {value:controlValue(op,input)};
    }
  }
  return null;
}

function readRequest(text,named){
  const asked=usualQuery.test(text)||/(?:吗|多少|多久|是什么|怎么样)$/.test(text);
  const query=text.replace(usualQuery,'').replace(/^(?:当前的|现在的)/,'')
    .replace(/(?:还有多久|剩多久|是多少|有多少|是什么|怎么样|是多少度|是多少次|多少度|多少次|多少|吗|几度|几次)$/,'');
  if(/^(?:运行状态|设备状态|状态|清扫状态|洗护阶段|洗护状态|正在做什么|在干什么)$/.test(query))return {key:'status'};
  if(/^(?:耗材|耗材状态|耗材寿命|耗材剩余)$/.test(query))return {key:'consumables'};
  if(/^(?:清扫统计|清扫数据|清扫情况)$/.test(query))return {key:'metrics'};
  if(/^(?:洗护参数|洗护设置)$/.test(query))return {key:'parameters'};
  if(/^(?:告警|异常|故障|设备故障|基座故障|有没有故障|有没有告警)$/.test(query))return {key:'alerts'};
  if(/^(?:最近一次洗护|上次洗护结果)$/.test(query))return {key:'lastWash'};
  const field=fields.find(([,label,pattern])=>label===query||pattern.test(query));
  if(field&&(named||asked||!['battery','program','mode','temperature','remaining','filter'].includes(field[0])))return {key:'field',field};
  return asked?{key:'setting',query}:null;
}
function rowsFor(profile,keys){
  return fields.filter(([key])=>keys.has(key)&&profile[key]!=null)
    .map(([key,label])=>say(label,display(label,printable(profile[key]))));
}
function readDevice(ctx,device,request){
  const p=device.roborock;
  switch(request.key){
    case 'status': {
      const activity=p.activity==='docked'&&p.status?p.status:p.activity;
      return activity?lookup(states,activity)??activity:null;
    }
    case 'consumables':return rowsFor(p,consumables).join('，');
    case 'metrics':return rowsFor(p,metrics).join('，');
    case 'parameters':return rowsFor(p,washerParameters).join('，');
    case 'field':return rowsFor(p,new Set([request.field[0]]))[0];
    case 'alerts': {
      const faults=[p.fault,p.dockFault].filter(Boolean).filter(value=>!['none','ok','no_error'].includes(value))
        .map(value=>lookup(states,value)??value);
      const ownerIds=ctx.refreshDevices().filter(d=>d.id===device.id||p.dockKeys?.includes(d.sourceKey)).map(d=>d.id);
      const rules=ctx.rockRules?.(ownerIds)??[];
      const active=rules.filter(rule=>rule.active).map(rule=>rule.label+(rule.available?'':'（当前状态待确认）'));
      const unknown=rules.filter(rule=>!rule.active&&!rule.available).map(rule=>rule.label);
      return [...faults,...active,...unknown.map(label=>label+'状态待确认')].join('，')||
        (p.fault||p.dockFault||rules.some(rule=>rule.available)?'已读取的项目暂无告警':null);
    }
    case 'lastWash': {
      const history=ctx.pageDevice?.(device.id)?.roborock?.history;
      if(!history?.available)return null;
      const last=history.rows?.[0];
      if(!last)return '暂时没有洗护记录';
      const result={running:'尚未结束',completed:'已完成',unconfirmed:'结束结果未确认'}[last.result]??'结果未知';
      return ['最近一次洗护'+result,...rowsFor(last.settings??{},washerParameters)].join('，');
    }
    case 'setting': {
      const op=(device.controls??[]).filter(group=>group.available!==false).flatMap(group=>group.operations)
        .find(op=>op.kind!=='action'&&[op.label,...(lookup(names,op.label)??[])].includes(request.query));
      if(op?.value==null)return null;
      return say(op.label,op.kind==='power'?(op.value?'已开启':'已关闭'):display(op.label,op.value)+(op.unit??''));
    }
  }
}

const commands=device=>(device.controls??[]).flatMap(group=>group.operations.map(op=>({device,group,op,
  identity:JSON.stringify([device.id,device.sourceKey,device.name,group.entity,op.key,op.label])})));
const enabled=({device,group,op})=>device.status==='online'&&group.available!==false&&op.enabled!==false;
const selectionText=(op,value)=>op.kind==='action'?op.label:op.kind==='power'?(value?'开启':'关闭')+op.label:
  op.label+'设为'+display(op.label,value)+(op.unit??'');
const suffix=/^(?:确认|确认执行|确定|是的|好|好的|可以|嗯)$/;
const unavailable='设备授权或状态已变化，请重新说明操作。';

function confirmControl({device,op,identity,value}){
  return {reply:device.name+'，'+(op.confirm||'确认'+selectionText(op,value)+'吗？'),choices:['确认执行','取消'],
    followUp:true,state:{rock:{identity,value}}};
}

function selectControl(options){
  if(options.length===1)return propose(options[0]);
  const rows=options.map(({device,op,value,identity},index)=>({
    name:(index+1)+' · '+[device.area,device.name,selectionText(op,value)].filter(Boolean).join(' '),identity,value,
  }));
  return {reply:'请选择设备和操作。',choices:rows.map(row=>row.name),followUp:true,state:{rockPick:rows}};
}
function propose(item){
  if(!enabled(item))return {reply:item.device.name+'当前离线或不满足操作条件，请检查设备状态。'};
  if(!allowed(item.op,item.value))return {reply:item.device.name+'不支持这个设置值，请检查设备显示的选项。'};
  return confirmControl(item);
}

export async function rockVoice(ctx){
  const text=clean(ctx.text);
  const devices=ctx.refreshDevices();
  const rock=devices.filter(device=>device.roborock);
  const pending=ctx.previous?.rock;
  const picked=ctx.previous?.rockPick?.find(row=>normalize(row.name)===normalize(ctx.text));
  if((pending&&suffix.test(text))||picked){
    const {identity,value}=picked??pending;
    const item=rock.flatMap(commands).find(command=>command.identity===identity);
    if(!item||!enabled(item)||!allowed(item.op,value))return {reply:unavailable};
    if(picked)return confirmControl({...item,value});
    const {device,group,op}=item;
    const result=await ctx.control({device:device.id,entity:group.entity,control:op.key,value},()=>{
      const latest=ctx.refreshDevices().filter(d=>d.roborock).flatMap(commands).find(command=>command.identity===identity);
      if(!latest||!enabled(latest)||!allowed(latest.op,value))throw Object.assign(Error(unavailable),{status:409});
    });
    return {reply:device.name+'，'+selectionText(op,value)+(result.confirmed?'，设备状态已更新。':
      result.acceptedOnly?'指令已发送。':'指令已发送，设备状态待确认。')};
  }
  // Keep the original start, pause and dock path identical for single and grouped commands.
  const ordinary=localVoice(ctx.text,ctx.targets??[]);
  if(ordinary?.targetId&&ctx.targets.some(t=>t.id===ordinary.targetId&&t.device.roborock?.kind==='vacuum'&&
    ['start','pause','dock'].includes(t.handle.key)))return null;
  const names=voiceAliasMatches(text,devices);
  if(names.length&&names.every(({device})=>!device.roborock))return null;
  if(names.some(({device})=>!device.roborock))
    return {reply:'有多台设备使用这个名称，请说出原名称或房间。'};
  const addressed=new Set(names.map(({device})=>device.id));
  const phrasesFor=device=>{
    const matched=names.filter(row=>row.device.id===device.id||row.device.roborock?.dockKeys?.includes(device.sourceKey));
    return matched.length?[...new Set([text,...matched.map(row=>withoutVoiceAlias(text,row.alias))])]:[text];
  };
  const addressedDevice=device=>addressed.has(device.id)||names.some(row=>row.device.roborock?.dockKeys?.includes(device.sourceKey));
  const scoped=names.length?rock.filter(addressedDevice):rock;
  // A phrase like “查询集尘” must never match the motion command.
  const matches=scoped.flatMap(commands).flatMap(item=>{
    for(const phrase of phrasesFor(item.device)){
      const answer=matchControl(phrase,item.op,addressed.has(item.device.id));
      if(answer)return [{...item,...answer}];
    }
    return [];
  });
  if(matches.length){
    const direct=matches.filter(item=>addressed.has(item.device.id));
    const valid=(direct.length?direct:matches).filter(item=>item.value!==null);
    if(!valid.length)
      return {reply:'没有匹配到已支持的设置值，请查看设备选项后重试。'};
    return selectControl(valid);
  }

  const requests=scoped.flatMap(device=>{
    for(const text of [...phrasesFor(device)].reverse()){
      const request=readRequest(text,addressed.has(device.id));
      if(!request)continue;
      if(request.key==='lastWash'&&device.roborock.kind!=='washer')continue;
      const value=readDevice(ctx,device,request);
      if(value||addressed.has(device.id)&&request.key!=='setting')return [{device,value}];
    }
    return [];
  });
  const direct=requests.filter(item=>addressed.has(item.device.id)&&item.value);
  const readable=requests.filter(item=>item.value);
  const selections=direct.length?direct:readable.length?readable:requests.filter(item=>addressed.has(item.device.id));
  if(!names.length&&devices.some(device=>!device.roborock)&&/^(?:查询|查看)?(?:设备)?(?:状态|故障|告警|电量)$/.test(text))return null;
  if(selections.length>1)return {reply:'请说出要查询的设备名称或房间。'};
  if(selections.length){
    const [{device,value}]=selections;
    if(device.status!=='online')return {reply:device.name+'当前离线，无法确认最新状态。'};
    return {reply:value?device.name+'，'+value+'。':device.name+'暂时没有这项状态，请检查设备页面。'};
  }
  return null;
}

export function rockHelp(device){
  const name=device.name;
  const p=device.roborock;
  if(!p)return [];
  const reads=p.activity?['查询'+name+'状态']:[];
  for(const [key,label] of fields)if(p[key]!=null)reads.push('查询'+name+'的'+label);
  if(p.fault||p.dockFault)reads.push('查询'+name+'告警');
  if(p.history?.available)reads.push('查询'+name+'最近一次洗护');
  const controls=commands(device).filter(enabled).flatMap(({op})=>{
    if(op.kind==='action')return [name+op.label];
    const query='查询'+name+'的'+op.label;
    if(op.kind==='power')return [query,...[true,false].filter(value=>allowed(op,value)).map(value=>name+selectionText(op,value))];
    const value=op.kind==='choice'?op.choices[0]:op.kind==='time'?op.value??'22:00:00':op.min;
    return [query,'把'+name+op.label+'设为'+display(op.label,value)+(op.unit==='%'?'%':'')];
  });
  return [...new Set([...reads,...controls])];
}
