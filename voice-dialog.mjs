import {localVoice, voiceAliasMatches, voiceValue, readVoiceTarget, withoutVoiceAlias} from './voice.mjs';
import {restrictedVoiceRequest, voiceScope, targetIdentity} from './voice-learning.mjs';

const normalize = text => String(text??'').normalize('NFKC').toLowerCase().replace(/[\s，,。！？!?、]/gu,'');
const blocked = /然后|并且|同时|顺便|或者|以及|另外|接着|再把|先不|暂不|不能|不想|不需要|别|稍后|晚点|等会|过(?:半|[\d一二两三四五六七八九十]+)(?:分钟|小时)|[\d一二两三四五六七八九十]+(?:点钟|分钟后|小时后)|今晚再|早上再|下午再/;
const comfort = [
  ['hot', /^(?:我(?:觉得|感觉)?)?(?:有点|有些|好|真|太|很)?热(?:了|啊|呀|得受不了)?$/, [['temperature',-1],['mode','cool'],['speed',1]]],
  ['cold', /^(?:我(?:觉得|感觉)?)?(?:有点|有些|好|真|太|很)?冷(?:了|啊|呀|得受不了)?$/, [['temperature',1]]],
  ['damp', /^(?:我(?:觉得|感觉)?)?(?:有点|有些|好|真|太|很)?(?:潮|潮湿|湿)(?:了|啊|呀)?$/, [['mode','dry'],['dryer',true]]],
  ['loud', /^(?:我(?:觉得|感觉)?)?(?:有点|有些|好|真|太|很)?吵(?:了|啊|呀)?$/, [['volume',-1],['speed',-1],['pause',undefined]]],
];
const relative = [
  ['temperature',-1, /^(?:温度调低|调低温度|降温|凉|降)(?:一点儿?|一些|点|一度)$/],
  ['temperature',1, /^(?:温度调高|调高温度|升温|暖|升)(?:一点儿?|一些|点|一度)$/],
  ['volume',-1,/^(?:音量调低|声音小|音量小|调小|小)(?:一点儿?|一些|点)$/],
  ['volume',1,/^(?:音量调高|声音大|音量大|调大|大)(?:一点儿?|一些|点)$/],
  ['speed',-1,/^(?:风速调低|风小|风速小|慢)(?:一点儿?|一些|点)$/],
  ['speed',1,/^(?:风速调高|风大|风速大|快)(?:一点儿?|一些|点)$/],
  ['brightness',-1,/^(?:亮度调低|调暗|暗)(?:一点儿?|一些|点)$/],
  ['brightness',1,/^(?:亮度调高|调亮|亮)(?:一点儿?|一些|点)$/],
];
const petOverview = /^(?:看看|查(?:看)?(?:一下)?)?(?:宠物设备(?:都)?(?:怎么样|状态(?:怎么样)?|还好吗)|猫咪(?:的)?(?:吃喝拉撒|吃喝)|(?:猫咪|宠物)今天(?:怎么样|还好吗)|看看宠物设备|宠物设备)$/;
const homeAttention = /^(?:家里|家中|全屋)(?:现在)?(?:有(?:没有|什么)|有啥)(?:什么)?(?:需要处理|要处理|要注意|异常)(?:的)?(?:吗)?$/;
const petQuestions = [
  [/^(?:下一顿几点|猫(?:咪)?下一顿几点|(?:猫咪|猫)什么时候吃下一顿|下一餐什么时候)$/, 'next'],
  [/^(?:猫粮还够吗|还有猫粮吗|猫(?:咪)?还有粮吃吗|猫(?:咪)?还缺粮吗)$/, 'food'],
  [/^(?:猫(?:咪)?还有水喝吗|猫(?:咪)?的水还够吗|猫(?:咪)?喝的水够吗)$/, 'water'],
];
const petFoodToday = /^(?:猫(?:咪)?|宠物)今天(?:到底)?吃了(?:多少|几次)(?:克|粮|饭)?$/;
const homeOverview = /^(?:看看|查(?:看)?(?:一下)?)?(?:家里(?:的)?(?:设备)?(?:都还好吗|都怎么样|状态怎么样|设备状态|设备在线吗|有(?:哪些)?离线设备(?:吗)?)|全屋(?:设备状态|设备都在线吗)|哪些设备离线了|设备都在线吗)$/;
const airOverview = /^(?:看看|查(?:看)?(?:一下)?)?(?:家里|室内|屋里)?(?:温湿度|温度和湿度)(?:怎么样|是多少|情况)?$/;
const petReads = ['dispensed','eats','drinks','food','next','water','filter','bin','litter','activity','remaining'];
const displayName = device => device.area ? `${device.area}的${device.name}` : device.name;
const operationFor = target => target.device.voiceControls.find(({entity,operation}) =>
  entity===target.handle.entity&&operation.key===target.handle.key)?.operation;
const unitFor = target => operationFor(target)?.unit||(target.handle.key==='temperature'?'°':'');
const correctionPairs = [['扫地鸡','扫地机'],['饮水鸡','饮水机'],['喂石器','喂食器'],['猫沙盆','猫砂盆'],['空条','空调'],['空掉','空调'],['音响','音箱'],['石投','石头']];
const corrected = text => correctionPairs.reduce((value,[wrong,right])=>value.replaceAll(wrong,right),text);
const noAction = '当前没有可确认的设备状态或可用方案，请检查设备后再试。';

function identify(phrase, devices) {
  const matches=voiceAliasMatches(phrase,devices,2);
  if(matches.length) {
    return {devices:[...new Map(matches.map(row=>[row.device.id,row.device])).values()],
      phrase:withoutVoiceAlias(phrase,matches[0].alias).replace(/^的/,''),
      explicit:matches.some(({device,alias})=>device.customAliases?.includes(alias))};
  }
  const areas=[...new Set(devices.map(device=>normalize(device.area)).filter(Boolean))].sort((a,b)=>b.length-a.length);
  const area=areas.find(item=>phrase.includes(item));
  return area ? {devices:devices.filter(device=>normalize(device.area)===area),phrase:phrase.replace(area,'').replace(/^(?:的|里)/,'')} : {phrase};
}

function candidatesFor(targets, rules, allowed) {
  return rules.flatMap(([key,adjustment])=>targets.flatMap(target=>{
    const {device,handle}=target;
    if(device.status!=='online'||allowed&&!allowed.some(item=>item.id===device.id))return [];
    const op=operationFor(target);
    if(!op)return [];
    if(key==='dryer') {
      return device.xiaomi?.kind==='dryer'&&handle.key==='power'&&handle.fixed===true&&op.value===false ? [{target,value:undefined}] : [];
    }
    if(handle.key!==key)return [];
    let value=adjustment;
    if(typeof adjustment==='number') {
      const current=op.value;
      if(!Number.isFinite(current))return [];
      if(key==='temperature') {
        const mode=device.controls?.find(row=>row.entity===handle.entity)?.operations.find(item=>item.key==='mode')?.value;
        if(!['cool','heat','heat_cool','auto'].includes(mode))return [];
      }
      const {min,max,step}=target.option.value;
      const delta=step*(key==='temperature'?Math.max(1,Math.round(1/step)):Math.max(1,Math.round(10/step)));
      value=Number(Math.min(max,Math.max(min,min+Math.round((current+delta*adjustment-min)/step)*step)).toFixed(6));
      if(adjustment*(value-current)<=0)return [];
    } else if (key==='mode'&&op.value===value) return [];
    else if (key==='pause'&&!/清扫中|正在清扫|\bcleaning\b/i.test([device.roborock?.activity,device.roborock?.status].filter(Boolean).join(' '))) return [];
    return voiceValue(target,value).valid ? [{target,value}] : [];
  }));
}

const targetLabel = ({target,value}) => {
  const {device,action,handle}=target;
  const setting=handle.key==='mode'?({cool:'制冷',dry:'除湿'})[value]:value;
  return `${displayName(device)}${action}${setting===undefined?'':`至${setting}${unitFor(target)}`}`;
};

function summary(devices, keys, empty) {
  if(!devices.length)return {reply:empty};
  return {reply:devices.map(device=>{
    const rows=device.reads.filter(([key])=>keys.includes(key));
    if(device.status!=='online'||keys.length===1&&keys[0]==='status')return readVoiceTarget(device,'status');
    return `${displayName(device)}，${rows.map(([,label,value])=>`${label}${value==null||value===''?'暂未回传':`为${value}`}`).join('，')||'暂无可查询的状态'}。`;
  }).join('')};
}

const createHabits = 'CREATE TABLE IF NOT EXISTS voice_habits (uid INTEGER NOT NULL REFERENCES users, situation TEXT NOT NULL, scope TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY(uid,situation))';
function attention(devices) {
  const alerts=[], unknown=[];
  for(const device of devices) {
    const name=displayName(device);
    if(device.status!=='online') {
      (device.status==='offline'?alerts:unknown).push(`${name}${device.status==='offline'?'离线':'状态未确认'}`);
      continue;
    }
    if(device.batteryRule?.active)alerts.push(name+'电池电量低'+(!device.batteryRule.available?'（待确认）':device.batteryRule.battery.charging?'（充电中）':''));
    const {petkit,neakasa,roborock}=device;
    for(const [index,hopper] of (petkit?.hoppers??[]).entries()) {
      if(hopper.low===true)alerts.push(`${name}的${index+1}号仓缺粮`);
      if(hopper.low==null)unknown.push(`${name}的${index+1}号仓余粮未知`);
    }
    if(petkit?.kind==='fountain') {
      if(petkit.waterLow===true)alerts.push(`${name}缺水`);
      if(petkit.waterLow==null)unknown.push(`${name}水量未知`);
      if(petkit.filterLow===true)alerts.push(`${name}滤芯需要更换`);
    }
    if(petkit?.fault)alerts.push(`${name}报告${petkit.fault}`);
    if(neakasa?.binFull===true||neakasa?.binState==='full')alerts.push(`${name}集便仓已满`);
    if(neakasa?.binState==='missing')alerts.push(`${name}集便仓未安装`);
    if(neakasa?.litterState==='insufficient')alerts.push(`${name}猫砂不足`);
    if(neakasa&&!neakasa.binState&&neakasa.binFull==null)unknown.push(`${name}集便仓状态未知`);
    if(roborock) {
      for(const [label,fault] of [['设备',roborock.fault],['基座',roborock.dockFault]]) {
        if(fault&&!['none','ok','no_error'].includes(fault))alerts.push(`${name}${label}报告故障`);
      }
    }
  }
  if(!devices.length)return {reply:'当前没有授权的家庭设备。'};
  const findings=alerts.length?`需要关注的有${alerts.join('、')}。`:'当前可读的设备状态里暂未发现告警。';
  return {reply:findings+(unknown.length?`${unknown.join('、')}。`:'')};
}

const selectedReply = (target,value,onSuccess) => ({decision:{targetId:target.id,...(value!==undefined&&{value})},onSuccess});
const choicesFor = (targets, request, scope, situation) => {
  const choices=[...new Set(targets.map(row=>targetLabel(row)))].slice(0,4);
  return {reply:`你想${choices.join('，还是')}？`,followUp:true,choices,state:{dialog:'choose',scope,request,situation}};
};
function ask(candidate,request,scope,situation) {
  return {reply:`要我${targetLabel(candidate)}吗？`,followUp:true,choices:['确认','取消'],
    state:{dialog:'confirm',scope,request,situation,target:targetIdentity(candidate.target),value:candidate.value}};
}

export async function planDialog({uid,text,alternatives=[],devices,targets,previous,db,run,one}) {
  const raw=normalize(text);
  if(raw==='别扫了') {
    const active=candidatesFor(targets,[['pause',undefined]]);
    const chosen=previous?.scope===voiceScope(targets)&&active.find(row=>row.target.device.id===previous.deviceId);
    if(chosen||active.length===1)return selectedReply((chosen||active[0]).target,undefined);
    return {reply:active.length?'有多个扫地机正在清扫，请说出要暂停哪一台。':'没有确认到正在清扫的扫地机。'};
  }
  if(restrictedVoiceRequest(text)||blocked.test(raw))return {reply:'请一次说一件现在要查询或控制的事。'};
  const scope=voiceScope(targets);
  const phrase=raw.replace(/^(?:请|帮我|麻烦你?|能不能|可不可以)+/,'').replace(/(?:一下|吧)$/,'');
  if(homeAttention.test(phrase))return attention(devices);
  if(petFoodToday.test(phrase)){
    const feeders=devices.filter(device=>device.petkit?.kind==='feeder');
    if(!feeders.length)return {reply:'当前没有授权的喂食器可供查询。'};
    return {reply:summary(feeders,['dispensed','eats']).reply+'喂食器的数据无法确认猫今天实际吃了多少。'};
  }
  const question=petQuestions.find(([pattern])=>pattern.test(phrase));
  if(question) {
    const key=question[1];
    return summary(devices.filter(d=>d.petkit?.kind===(key==='water'?'fountain':'feeder')),[key],'当前没有对应的授权宠物设备。');
  }
  if(petOverview.test(phrase))return summary(devices.filter(d=>d.petkit||d.neakasa),petReads,'当前没有授权的宠物设备。');
  if(homeOverview.test(phrase))return summary(devices,['status'],'当前没有授权的家庭设备。');
  if(airOverview.test(phrase))return summary(devices.filter(d=>d.reads.some(([key])=>['room_temperature','room_humidity'].includes(key))),['room_temperature','room_humidity'],'当前没有授权设备可以提供温湿度。');

  function getComfort(request) {
    const identified=identify(request,devices);
    const rest=identified.phrase.replace(/^(?:家里|屋里|室内|房间里)(?:面)?/, '');
    const found=comfort.find(([,pattern])=>pattern.test(rest));
    return found&&{situation:JSON.stringify([found[0],identified.devices?.map(item=>item.id).sort()??null]),
      candidates:candidatesFor(targets,found[2],identified.devices)};
  }
  if(previous?.dialog&&previous.scope===scope) {
    const {request,situation}=previous;
    if(previous.dialog==='clarifyDevice') {
      const named=identify(phrase,devices);
      const selected=named.devices?.filter(device=>previous.deviceIds.includes(device.id));
      if(selected?.length===1&&!named.phrase) {
        const decision=localVoice(request,targets.filter(target=>target.device.id===selected[0].id));
        if(decision?.targetId)return {decision};
      }
    }
    const planned=getComfort(request);
    if(previous.dialog==='confirm'&&/^(?:确认|确认执行|嗯|嗯嗯|可以|好|好的|行|对|就这样|执行)$/.test(phrase)) {
      const fresh=planned?.candidates.find(row=>targetIdentity(row.target)===previous.target);
      if(!fresh)return {reply:noAction};
      if(fresh.value!==previous.value)return ask(fresh,request,scope,situation);
      return selectedReply(fresh.target,fresh.value,db&&run?()=>{
        db.exec(createHabits);
        run(`INSERT INTO voice_habits(uid,situation,scope,target) VALUES(?,?,?,?)
          ON CONFLICT(uid,situation) DO UPDATE SET scope=excluded.scope,target=excluded.target`,
        uid,situation,scope,targetIdentity(fresh.target));
      }:undefined);
    }
    if(previous.dialog==='choose') {
      const selected=identify(phrase,devices).devices;
      const matches=planned?.candidates.filter(row=>normalize(targetLabel(row))===phrase||
        selected?.some(device=>device.id===row.target.device.id))??[];
      const unique=matches.filter(row=>row.target.id===matches.find(match=>match.target.device.id===row.target.device.id)?.target.id);
      if(unique.length===1)return ask(unique[0],request,scope,situation);
      if(unique.length>1)return choicesFor(unique,request,scope,situation);
    }
  }

  const goal=getComfort(phrase);
  if(goal) {
    const {situation,candidates}=goal;
    if(!candidates.length)return {reply:noAction};
    if(db&&one) {
      db.exec(createHabits);
      const saved=one('SELECT scope,target FROM voice_habits WHERE uid=? AND situation=?',uid,situation);
      const habit=saved?.scope===scope&&candidates.find(row=>targetIdentity(row.target)===saved.target);
      if(habit)return selectedReply(habit.target,habit.value);
    }
    const firstPerDevice=[...new Map([...candidates].reverse().map(row=>[row.target.device.id,row])).values()].reverse();
    return firstPerDevice.length===1?ask(firstPerDevice[0],phrase,scope,situation):choicesFor(firstPerDevice,phrase,scope,situation);
  }

  const contextDevice=previous?.scope===scope&&devices.find(device=>device.id===previous.deviceId);
  const named=identify(phrase,devices);
  const remainder=named.phrase.replace(/^(?:再|还是|也|把|给)+/,'').replace(/(?:它|这个|那个)/g,'');
  let adjusted=relative.find(([, , pattern])=>pattern.test(remainder));
  if(contextDevice&&!named.devices&&/^(?:再)?[大小高低](?:一点儿?|一些|点)$/.test(phrase)) {
    const prior=targets.find(target=>target.id===previous.targetId);
    if(['speed','brightness','volume','temperature','humidity'].includes(prior?.handle.key))
      adjusted=[prior.handle.key,/[高大]/.test(phrase)?1:-1];
    else if(prior?.handle.entity?.startsWith('climate.')&&/[高低]/.test(phrase))
      adjusted=['temperature',/[高]/.test(phrase)?1:-1];
  }
  if(adjusted&&(named.devices||contextDevice)) {
    if(named.explicit&&named.devices.length>1)return {reply:'有多台设备使用这个名称，请说出原名称或房间。'};
    const matches=candidatesFor(targets,[adjusted],named.devices??[contextDevice]);
    if(matches.length===1)return selectedReply(matches[0].target,matches[0].value);
    if(matches.length>1)return {reply:'请说出要调节的设备全名。'};
    return {reply:noAction};
  }
  const exact=localVoice(text,targets);
  if(exact?.question) {
    const matching=named.explicit&&named.devices.length>1?named.devices:
      devices.filter(device=>localVoice(text,targets.filter(target=>target.device.id===device.id))?.targetId);
    if(matching.length>1) {
      const choices=[...new Set(matching.map(displayName))].slice(0,4);
      if(choices.length===1)return {reply:'有多台设备使用这个名称，请说出原名称或房间。'};
      return {reply:`你指的是${choices.join('，还是')}？`,followUp:true,choices,
        state:{dialog:'clarifyDevice',request:text,scope,deviceIds:matching.map(device=>device.id)}};
    }
  }
  if(exact)return null;
  if(contextDevice&&!named.devices&&(/它|这个|那个/.test(phrase)||/^(?:再|还是|也|把|给|调到|设为|关掉|打开|回去充电|电量呢|还剩多久)/.test(phrase))) {
    const alias=contextDevice.aliases[0];
    const command=remainder==='呢'?'状态':remainder.replace(/^(电量)呢$/,'$1多少');
    const decision=localVoice(alias+command,targets.filter(target=>target.device.id===contextDevice.id));
    if(decision?.targetId)return {decision};
  }
  const fixed=corrected(raw);
  if(fixed!==raw) {
    const decision=localVoice(fixed,targets);
    if(decision?.targetId)return {decision,correctedText:corrected(text)};
    if(decision?.question){
      const clarified=await planDialog({uid,text:fixed,devices,targets,previous,db,run,one});
      if(clarified)return {...clarified,correctedText:corrected(text)};
    }
  }
  // Prefer a supported alternative only when removing politeness and applying
  // known pronunciation substitutions leaves the same device, action and value.
  const semantic = value => corrected(normalize(value)).replace(/^(?:请|帮我|麻烦你?)+/,'');
  for(const alternative of alternatives) {
    if(normalize(alternative)===raw||semantic(alternative)!==semantic(raw))continue;
    const decision=localVoice(alternative,targets);
    if(decision?.targetId)return {decision,correctedText:alternative};
  }
  return null;
}
