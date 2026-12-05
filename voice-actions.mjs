import {localVoice,voiceAliasMatches,voiceValue,withoutVoiceAlias} from './voice.mjs';
import {neakasaCanMove} from './neakasa.mjs';

// Only these specific device-page operations may be proposed. The model never
// receives their handles. Confirmation re-resolves the same hardware and action.
const actions=[
  ['neakasa',/^(?:清理|清洁|铲)(?:一下)?(?:猫砂盆|猫砂|屎)$/, 'clean','立即清洁',/^(?:清理|清洁)(?:一下)?$/],
  ['neakasa',/^平整(?:一下)?猫砂(?:盆)?$/, 'level','平整猫砂',/^平整(?:一下)?$/],
  ['washer',/^(?:开始|启动)洗(?:衣|护)(?:机)?$/, 'press','启动洗护',/^(?:开始|启动)(?:洗衣|洗护)?$/],
  ['washer',/^继续洗(?:衣|护)(?:机)?$/, 'press','继续洗护',/^继续(?:洗衣|洗护)?$/],
  ['washer',/^暂停洗(?:衣|护)(?:机)?$/, 'press','暂停洗护',/^暂停(?:洗衣|洗护)?$/],
  ['dock',/^(?:开始)?清?洗(?:一下)?拖布$/, 'power','清洗拖布'],
  ['dock',/^(?:开始)?烘干拖布$/, 'power','烘干拖布'],
  ['dock',/^(?:开始)?集尘$/, 'power','集尘'],
];
const clean=s=>s.normalize('NFKC').toLowerCase().replace(/[\s，,。！!、]/gu,'').replace(/^(?:请)?(?:帮我)?(?:把)?/u,'').replace(/(?:一下|吧)$/u,'');
const supportsKind=(device,kind)=>kind==='neakasa'?Boolean(device.neakasa):
  device.roborock?.kind===kind||kind==='dock'&&device.roborock?.kind==='vacuum';
function candidates(devices,index){
  const [kind,,key,label]=actions[index];
  return devices.flatMap(device=>{
    if(!supportsKind(device,kind))return [];
    return (device.controls??[]).flatMap(group=>group.operations.filter(op=>op.key===key&&op.label===label)
      .map(op=>({device,group,op,identity:JSON.stringify([device.id,device.sourceKey,device.name,group.entity,key,label])})));
  });
}
function available({device,group,op}){
  return device.status==='online'&&group.available!==false&&op.enabled!==false&&
    (!device.neakasa||neakasaCanMove(device.neakasa));
}
export async function guardedAction(ctx){
  const {devices,previous,refreshDevices,control}=ctx;
  const text=clean(ctx.text);
  const confirm=previous?.guard&&/^(确认|确认执行|确定|是的|好|好的|可以|嗯)$/.test(text);
  const named=voiceAliasMatches(text,devices);
  const addressed=new Set(named.map(({device})=>device));
  const explicit=named.some(({device,alias})=>device.customAliases?.includes(alias));
  let index=confirm?previous.guard.index:actions.findIndex(([kind,pattern,,,namedPattern])=>{
    if(!explicit&&pattern.test(text))return true;
    return named.some(({device,alias})=>{
      if(!supportsKind(device,kind))return false;
      const request=withoutVoiceAlias(text,alias);
      return pattern.test(request)||namedPattern?.test(request);
    });
  });
  let selected=confirm?previous.guard.identity:null;
  if(!confirm&&previous?.pick){
    const match=previous.pick.options.find(x=>x.name===ctx.text);
    if(match){index=previous.pick.index;selected=match.identity;}
  }
  if(index<0)return null;
  if(!selected&&explicit&&[...addressed].some(device=>!supportsKind(device,actions[index][0])))
    return {reply:'有多台设备使用这个名称，请说出原名称或房间。'};
  const options=candidates(devices,index).filter(x=>selected?x.identity===selected:!named.length||addressed.has(x.device));
  if(!options.length)return {reply:'没有找到已授权且支持此操作的设备，请检查设备页面。'};
  if(options.length>1){
    const rows=options.map(({device,identity},i)=>({name:(i+1)+' · '+[device.area,device.name].filter(Boolean).join(' '),identity}));
    return {reply:'请选择要操作的设备。',choices:rows.map(x=>x.name),followUp:true,state:{pick:{index,options:rows}}};
  }
  const item=options[0],{device,group,op,identity}=item;
  if(!available(item))return {reply:device.name+'当前离线或不满足操作条件，请检查设备状态。'};
  if(!confirm)return {reply:device.name+'，'+(op.confirm||'确认'+op.label+'吗？'),choices:['确认执行','取消'],
    followUp:true,state:{guard:{index,identity}}};
  const result=await control({device:device.id,entity:group.entity,control:op.key,value:op.key==='power'?true:undefined},()=>{
    const latest=candidates(refreshDevices(),index).find(x=>x.identity===identity);
    if(!latest||!available(latest))throw Object.assign(Error('设备授权或状态已变化。'),{status:409});
  });
  return {reply:device.name+'，'+op.label+(result.confirmed?'，设备状态已更新。':'指令已发送，设备状态待确认。')};
}

// Resolve all clauses before executing any. Only ordinary, fully specified
// local actions can be combined. Feeding and guarded actions stay separate.
export function localBatch(text,targets){
  const parts=text.split(/(?:[，,、。；;]\s*)?(?:然后|并且|顺便|同时|接着)|[，,、。；;]/u).map(s=>s.trim()).filter(Boolean);
  if(parts.length<2)return null;
  const partial=parts.map(s=>localVoice(s,targets));
  if(!partial.some(x=>x?.targetId))return null;
  const valid=parts.length<=5&&partial.every(d=>{
    const t=targets.find(x=>x.id===d?.targetId);
    return t&&voiceValue(t,d.value).valid;
  });
  return valid?{steps:partial}:{reply:'有一项需要单独说明。这次没有执行，请分开说。'};
}

// These actions share the Petkit page's command validation and result readback.
export async function petCare(ctx){
  const text=clean(ctx.text);
  const pending=ctx.previous?.care;
  const accepting=pending&&/^(确认|确认执行|确定|是的|好|好的|可以|嗯)$/.test(text);
  const devices=ctx.refreshDevices();
  const named=voiceAliasMatches(text,devices);
  const addressed=new Set(named.map(({device})=>device));
  const fountainName=named.find(({device})=>device.petkit?.kind==='fountain');
  const feederName=named.find(({device})=>device.petkit?.kind==='feeder');
  const water=fountainName?withoutVoiceAlias(text,fountainName.alias):text;
  const feed=feederName?withoutVoiceAlias(text,feederName.alias):text;
  const action=accepting?pending.action:/^(?:打开|开启|恢复)(?:宠物饮水机|饮水机)$/.test(text)||
      fountainName&&/^(?:打开|开启|恢复)(?:供水)?$/.test(water)?'on':
    /^(?:关闭|关掉|暂停)(?:宠物饮水机|饮水机)$/.test(text)||fountainName&&/^(?:关闭|关掉|暂停)(?:供水)?$/.test(water)?'off':
    /^(?:停止|暂停)(?:这次)?(?:手动)?出粮$/.test(feed)?'stop':null;
  if(!action)return null;
  const kind=action==='stop'?'feeder':'fountain';
  const explicit=named.some(({device,alias})=>device.customAliases?.includes(alias));
  if(!accepting&&explicit&&[...addressed].some(device=>device.petkit?.kind!==kind))
    return addressed.size>1?{reply:'有多台设备使用这个名称，请说出原名称或房间。'}:null;
  const enabled=action==='on';
  const pool=devices.filter(d=>d.petkit?.kind===kind&&(accepting||!named.length||addressed.has(d))).map(d=>{
    const profile=d.petkit;
    const target=action==='stop'?profile.cancelFeed:profile.power?.available?profile.power:enabled?profile.resume:profile.pause;
    return {d,profile,target,identity:JSON.stringify([d.id,d.sourceKey,d.name,target?.entity])};
  }).filter(item=>!accepting||item.identity===pending.identity);
  if(pool.length!==1)return {reply:pool.length?'有多台设备，请说出要操作的设备名称。':'没有找到已授权的对应设备。'};
  const [{d,profile,target,identity}]=pool;
  if(d.status!=='online'||!target?.available||action==='stop'&&profile.feeding!==true)
    return {reply:d.name+'当前无法执行这项操作，请查看设备状态。'};
  const label={on:'开启供水',off:'暂停供水',stop:'停止本次手动出粮'}[action];
  if(!accepting)return {reply:`确认让${d.name}${label}吗？`,choices:['确认执行','取消'],
    followUp:true,state:{care:{action,identity}}};
  const result=await ctx.petAction(d.id,action==='stop'?{action:'cancel-feed-command'}:{action:'switch',key:'power',value:enabled});
  return {reply:result.confirmed?d.name+'已'+label+'。':'指令已发送，设备状态待确认。'};
}
