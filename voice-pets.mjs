import {voiceAliasMatches,withoutVoiceAlias} from './voice.mjs';

const switches={camera:'摄像头',microphone:'麦克风',nightVision:'夜视',tracking:'宠物追踪',videoTimestamp:'视频时间戳',
  indicatorLight:'指示灯',doNotDisturb:'勿扰模式',childLock:'童锁',feedSound:'喂食声音',feedTone:'出粮提示音',
  voiceDispense:'出粮语音',shortageAlarm:'低粮提示音',dispensingNotification:'出粮通知',refillNotification:'补粮通知',
  visitNotification:'到访通知',eatNotification:'进食通知',motionNotification:'移动侦测',batteryNotification:'低电量提醒',
  desiccantNotification:'干燥剂提醒',planEnabled:'喂食计划',lowWaterNotification:'缺水提醒',systemNotification:'系统提示音'};
const settings={surplusLevel:'食盆余粮检测阈值',eatSensitivity:'进食检测灵敏度',
  visitSensitivity:'到访检测灵敏度',motionSensitivity:'移动检测灵敏度'};
const optionNames={disabled:'关闭',less:'较少',moderate:'适中',full:'较多',low:'低',mid:'中',high:'高'};
const litterSettings=['童锁','自动清洁','自动掩埋','自动平整','静音模式','幼猫模式'];
const maintenance=[
  [/^(?:更换|重置)滤芯(?:寿命)?$/,'resetFilter','filter','重置滤芯寿命','请确认已经换上新滤芯。'],
  [/^(?:更换|重置)干燥剂(?:寿命)?$/,'resetDesiccant','desiccant','重置干燥剂寿命','请确认已经更换干燥剂。'],
  [/^(?:(?:通知(?:设备)?)?已补粮|发送补粮完成指令)$/,'foodReplenished','food-replenished','发送补粮完成指令','请确认已经补粮。'],
  [/^播放(?:设备已选|设备|喂食)声音$/,'playSound','play-sound','播放设备已选声音',''],
];
const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const yes=(value,positive,negative)=>value==null?'未知':value?positive:negative;
const number=(value,unit)=>value==null?'未知':value+unit;
const state=(map,value)=>Object.hasOwn(map,value)?map[value]:value??'未知';
const readMeal=meal=>clock.format(meal.at)+' '+(meal.label||'计划喂食')+'，'+meal.values.map((n,i)=>(i+1)+'号仓'+n+'份').join('，');
const skipStates={queued:'已安排取消',sent:'等待设备确认',applied:'已取消出粮',failed:'取消未完成',unconfirmed:'取消结果未确认'};
function describeMeal(meal){
  const words={dispensed:'已出粮',success:'已出粮',failed:'出粮失败',dispensing:'正在出粮',pending:'待执行',skipped:'已跳过'};
  const status=meal.nativeStatus==='cancelled'?'已取消出粮':skipStates[meal.skip]||words[meal.status];
  return readMeal(meal)+(status?'，'+status:'');
}
export function nextMealReply(p){
  if(!p.plan)return '暂未获得设备的喂食计划';
  if(p.plan.enabled===false)return '喂食计划已暂停';
  const pending=[];
  for(const meal of p.timeline?.upcoming??[]){
    if(meal.status==='skipped'||meal.nativeStatus==='cancelled'||meal.skip==='applied')continue;
    if(['queued','sent','unconfirmed'].includes(meal.skip)){
      pending.push(describeMeal(meal)+'，仍需核实是否出粮');
      continue;
    }
    return [...pending,'下一餐 '+describeMeal(meal)].join('。');
  }
  return [...pending,'当前计划内暂无其他待执行餐次'].join('。');
}
const clean=text=>text.normalize('NFKC').toLowerCase().replace(/[\s，,。！？?!、]/gu,'')
  .replace(/^(?:请)?(?:帮我)?(?:把)?/u,'').replace(/(?:一下|吧)$/u,'');
const readText=text=>text.replace(/^(?:查一下|查询|查看|查查|查|告诉我)/u,'').replace(/(?:怎么样|是多少|吗)$/u,'');
const activity={idle:'待机',cleaning:'清洁中',leveling:'正在平整',flipover:'正在翻转',cat_present:'检测到宠物',
  paused:'已暂停',side_bin_locking_panels_missing:'侧板未安装',cleaning_interrupted:'清洁中断'};
const binState={normal:'正常',full:'已满',missing:'未安装'};
const litterState={insufficient:'不足',moderate:'适中',sufficient:'充足',overfilled:'过量'};
const powerSource={main_power:'插电供电',on_battery:'备用电池供电',on_battery_low:'备用电池电量低'};
const ownName=(names,label)=>Object.keys(names).find(key=>names[key]===label);

const reads=[
  ['feeder',/^(?:余粮|剩余粮量|粮量|(?:[12一二]号仓)?(?:还)?有粮|[12一二]号仓(?:余粮|缺粮)|双粮仓|粮仓状态|缺粮)$/, (p,text)=>{
    const hopper={'1':1,'2':2,'一':1,'二':2}[text[0]];
    const hoppers=(p.hoppers??[]).flatMap((row,i)=>!hopper||hopper===i+1?[(i+1)+'号仓'+yes(row.low,'需要补粮','粮量正常')]:[]);
    return hoppers.join('，');
  }],
  ['feeder',/^(?:食盆余粮|食盆还有多少粮)$/,p=>'食盆余粮检测'+number(p.bowl,'%')],
  ['feeder',/^(?:今天|今日)?(?:喂食活动|出粮记录|出(?:了)?多少粮|出粮几次|进食几次)$/,p=>{
    const totals=(p.hoppers??[]).map(row=>row.total);
    return ['今天出粮'+number(p.dispenses,'次'),'进食'+number(p.eats,'次'),
      totals.length&&totals.every(Number.isFinite)?'共出粮'+totals.reduce((a,b)=>a+b,0)+'份':''].filter(Boolean).join('，');
  }],
  ['feeder',/^(?:下[一1]餐|下次喂食)(?:几点|什么时候)?$/,nextMealReply],
  ['feeder',/^(?:上[一1]餐|上次(?:计划)?喂食)(?:几点|什么时候)?$/,p=>p.timeline?.past?'上一餐 '+describeMeal(p.timeline.past):'暂无可显示的上一次计划'],
  ['feeder',/^(?:(?:接下来[五5]次)?(?:计划餐次|计划出粮)|喂食计划(?:状态|安排)?|(?:接下来|未来)(?:几|五|5)餐)$/,p=>{
    if(!p.plan)return '暂未获得设备的喂食计划';
    return ['喂食计划'+yes(p.plan.enabled,'已开启','已暂停'),...p.timeline?.upcoming.map(describeMeal)??[]].join('。');
  }],
  ['feeder',/^(?:干燥剂(?:寿命)?(?:还剩(?:几|多少)天)?|干燥剂状态)$/,p=>'干燥剂剩余'+number(p.desiccant,'天')],
  ['feeder',/^(?:出粮状态|正在出粮|在出粮)$/,p=>yes(p.feeding,'正在出粮','当前未在出粮')],
  ['feeder',/^(?:供电|供电状态)$/,p=>state(powerSource,p.power)],
  ['fountain',/^(?:水量|水位|缺水|还有水|需要加水|水量正常)$/,p=>yes(p.waterLow,'需要加水','水量正常')],
  ['fountain',/^(?:供水状态|供水|水泵(?:状态)?|(?:正在|在)供水)$/,p=>'供水'+yes(p.running,'已开启','已暂停')+'，水泵'+yes(p.pump,'运行中','当前未运行')],
  ['fountain',/^(?:滤芯(?:寿命)?(?:还剩(?:几|多少)天)?|滤芯状态)$/,p=>
    p.filterLow===true?'滤芯需要更换':'滤芯剩余'+(p.filterDays!=null?number(p.filterDays,'天'):number(p.filter,'%'))],
  ['fountain',/^(?:今天|今日)?(?:饮水记录|饮水次数|喝了几次水|喝了多少次水)$/,p=>'今日饮水记录'+number(p.drinkCount,'次')],
  ['fountain',/^(?:近[七7]天饮水记录|饮水趋势)$/,p=>p.trend?.length?
    p.trend.map(row=>row.day.slice(5)+' '+row.count+'次').join('，'):'近七天暂无饮水记录'],
  ['fountain',/^平均饮水时长$/,p=>'平均饮水时长'+number(p.drinkAverage,'秒')],
  ['fountain',/^(?:上次(?:换水|清洁)(?:是什么时候|什么时候)?|维护记录)$/, (p,text)=>{
    const describe=(kind,label)=>'上次'+label+(p.care?.[kind]?clock.format(p.care[kind]):'未记录');
    return text.includes('换水')?describe('water','换水'):text.includes('清洁')?describe('clean','清洁'):
      [describe('water','换水'),describe('clean','清洁')].join('，');
  }],
  ['fountain',/^(?:供电|供电状态)$/,p=>yes(p.ac,'插电供电','电池供电')],
  ['petkit',/^(?:备用)?(?:电量|电池(?:电量)?)(?:还剩多少)?$/, p=>'电量'+number(p.battery,'%')],
  ['petkit',/^(?:设备故障|故障(?:状态)?|有没有故障)$/,p=>p.fault||'暂无故障信息'],
  ['litter',/^(?:猫砂余量|余量|猫砂还有多少|还剩多少猫砂|猫砂状态|猫砂不足|缺猫砂)$/,p=>
    ['猫砂余量'+number(p.litterLevel,'%'),'猫砂状态'+state(litterState,p.litterState)].join('，')],
  ['litter',/^(?:集便仓(?:状态|满了|已满)?|垃圾仓(?:状态|满了)?)$/,p=>
    '集便仓'+(p.binFull===true?'已满':state(binState,p.binState??(p.binFull===false?'未满':null)))],
  ['litter',/^(?:最近|上次)(?:使用|如厕)(?:时间|是什么时候|什么时候)?$|^停留时长$/,p=>{
    const last=Date.parse(p.lastUse);
    return '最近使用'+(Number.isFinite(last)?clock.format(last):'未知')+'，停留时长'+number(p.stayTime,'秒');
  }],
  ['litter',/^(?:设备)?(?:状态|运行状态|工作状态)$|^(?:正在|在)清洁$/,p=>'当前状态'+state(activity,p.activity)],
];

const kindOf=device=>device.petkit?.kind??(device.neakasa?'litter':null);
const settingLabel=value=>state(optionNames,value.toLowerCase());
const listen=(text)=>{
  const toggle=text.match(/^(打开|开启|启用|恢复|关闭|关掉|停用|暂停)(.+)$/u);
  if(toggle){
    const [,verb,label]=toggle;
    const value=/^(打开|开启|启用|恢复)$/.test(verb);
    const key=ownName(switches,label);
    if(key==='planEnabled'&&verb==='打开')return null;
    if(key||litterSettings.includes(label))return {type:'switch',key,label,value};
  }
  const option=text.match(/^设置(.+?)为(.+)$/u)??text.match(/^(.+?)(?:设为|设置为|调到|调成|设置成)(.+)$/u);
  if(option&&ownName(settings,option[1]))return {type:'setting',key:ownName(settings,option[1]),value:option[2]};
  const reset=maintenance.find(([pattern])=>pattern.test(text));
  if(reset)return {type:'maintenance',key:reset[1]};
  if(/^(?:记录|登记)(?:已经?)?(?:换水|清洁)$/.test(text))return {type:'care',key:text.endsWith('换水')?'water':'clean'};
  const meal=text.match(/^(跳过|取消|撤回)(?:计划出粮的|跳过)?(.+?)(?:的)?(?:出粮|跳餐申请|取消申请)?$/);
  if(meal&&(/^(?:下[一1]餐|下次喂食)$/.test(meal[2])||/^\d{1,2}:\d{2}$/.test(meal[2])))
    return {type:'skip',value:meal[1]==='撤回'?'undo-skip':'skip-meal',key:meal[2]};
  return null;
};

function reconcile(d,request,page){
  const {type,key,label,value}=request,p=d.petkit;
  if(type==='switch'){
    const action=value?'开启':'关闭';
    if(d.neakasa){
      const group=d.controls?.find(item=>item.name===label&&item.operations.some(op=>op.key==='power'&&op.enabled!==false&&
        (value?op.canTurnOn!==false:op.canTurnOff!==false)));
      if(group?.available)return {label:action+label,entity:group.entity,control:{device:d.id,entity:group.entity,control:'power',value},
        note:['自动清洁','自动掩埋','自动平整','幼猫模式'].includes(label)?'请先确认设置适合家中宠物。':''};
      return null;
    }
    const target=p?.switches?.[key];
    if(target?.available&&typeof target.on==='boolean')return {label:(key==='planEnabled'&&!value?'暂停':action)+label,entity:target.entity,
      payload:{action:'switch',key,value},note:key==='planEnabled'&&!value?'暂停的是整份喂食计划。':''};
  }
  if(type==='setting'){
    const target=p?.settings?.[key];
    const valid=target?.choices?.filter(item=>item.toLowerCase()===value||settingLabel(item)===value);
    if(target?.available&&valid.length===1)return {label:settings[key]+'设为'+settingLabel(valid[0]),entity:target.entity,
      payload:{action:'setting',key,value:valid[0]}};
  }
  if(type==='maintenance'){
    const [,field,action,label,note]=maintenance.find(item=>item[1]===key);
    const target=p?.[field];
    if(target?.available)return {label,entity:target.entity,note,payload:{action}};
  }
  if(type==='care'&&p?.kind==='fountain')return {label:key==='water'?'记录已换水':'记录已清洁',care:key};
  if(type==='skip'&&p?.kind==='feeder'&&p.switches?.planEnabled?.available){
    const meals=page?.petkit?.timeline?.upcoming??[];
    const available=value==='skip-meal'?meal=>meal.canSkip&&(!meal.skip||meal.skip==='failed'):meal=>meal.skip==='queued';
    const clockAt=at=>new Date(at+8*3600000).toISOString().slice(11,16);
    const atTime=key.padStart(5,'0');
    // Keep the first occurrence's identity even if it is ineligible. A repeated
    // request for the next meal must never silently select the following meal.
    const options=/^下/.test(key)?meals.slice(0,1):meals.filter(meal=>clockAt(meal.at)===atTime);
    const [meal]=options;
    if(options.length===1&&available(meal))return {
      label:(value==='skip-meal'?'取消这一次出粮 ':'撤回取消申请 ')+readMeal(meal),
      note:value==='skip-meal'?'重复计划仍照常执行。':'',
      entity:p.switches.planEnabled.entity,meal:JSON.stringify([meal.at,meal.key,meal.label,meal.values]),
      payload:{action:value,key:meal.key,at:meal.at},
    };
  }
  return null;
}

const identity=d=>JSON.stringify([d.id,d.sourceKey,d.name,kindOf(d)]);
const online=(d,page)=>d.status==='online'&&page?.status!=='offline'&&page?.status!=='unknown'&&!page?.petkit?.stale;
const confirmText=/^(?:确认(?:执行)?|确定|是的|好|好的|可以|嗯)$/u;
const display=d=>[d.area,d.name].filter(Boolean).join(' ');

function readQuery(device,text){
  const kind=kindOf(device),query=readText(text),p=device.petkit??device.neakasa;
  const item=reads.find(([type,pattern])=>(type===kind||type==='petkit'&&device.petkit)&&pattern.test(query));
  if(item)return profile=>item[2](profile,query);
  const label=query.replace(/(?:开着|开启|关闭|状态|是什么)$/u,'');
  const switchKey=ownName(switches,label);
  const settingKey=ownName(settings,label);
  if(p.switches?.[switchKey])return profile=>label+yes(profile.switches[switchKey].on,'已开启','已关闭');
  if(p.settings?.[settingKey])return profile=>label+' '+(profile.settings[settingKey].value==null?'未知':settingLabel(profile.settings[settingKey].value));
  const group=device.neakasa&&device.controls?.find(item=>item.name===label&&litterSettings.includes(label));
  if(group)return ()=>label+yes(group.available?group.operations.find(op=>op.key==='power')?.value:null,'已开启','已关闭');
  return null;
}

function requestFor(d,text){
  const query=readQuery(d,text);
  if(query)return {query};
  const request=listen(text),p=d.petkit;
  if(!request)return null;
  const {type,key,label}=request;
  if(type==='switch'&&(d.neakasa?litterSettings.includes(label):key&&(p.switches?.[key]||key==='planEnabled'&&p.kind==='feeder'))||
     type==='setting'&&p?.kind==='feeder'||
     type==='maintenance'&&(key==='resetFilter'?p?.kind==='fountain':p?.kind==='feeder')||
     type==='care'&&p?.kind==='fountain'||
     type==='skip'&&p?.kind==='feeder')return {request};
  return null;
}

export async function petVoice(ctx){
  const text=clean(ctx.text);
  const devices=ctx.refreshDevices();
  const pending=ctx.previous?.petOperation;
  const pick=ctx.previous?.petPick?.find(item=>item.choice===ctx.text.trim());
  const confirmed=Boolean(pending&&confirmText.test(text));
  const saved=confirmed?pending:pick;
  const named=saved?[]:voiceAliasMatches(text,devices);
  const matches=new Map(named.map(({device,alias})=>[device,alias]));
  if(named.some(({device,alias})=>device.customAliases?.includes(alias))&&matches.size>1)
    return {reply:'有多台设备使用这个名称，请说出原名称或房间。'};
  const options=devices.filter(d=>kindOf(d)).flatMap(d=>{
    const checkedIdentity=identity(d);
    if(saved&&saved.identity!==checkedIdentity||!saved&&matches.size&&!matches.has(d))return [];
    const phrase=saved?.phrase??(matches.has(d)?withoutVoiceAlias(text,matches.get(d)):text);
    const direct=requestFor(d,phrase);
    const parsed=direct??(phrase!==text&&!saved?requestFor(d,text):null);
    return parsed?[{d,identity:checkedIdentity,phrase:direct?phrase:text,...parsed}]:[];
  });
  if(!options.length){
    if(saved)return {reply:'设备名称、授权或可用操作已变化，请重新说明。'};
    const petMatch=named.find(({device})=>kindOf(device));
    return petMatch&&(listen(withoutVoiceAlias(text,petMatch.alias))||listen(text))?
      {reply:petMatch.device.name+'没有提供这项语音操作，请查看设备页面。'}:null;
  }
  if(options.length>1){
    const choices=options.map(({d,identity,phrase},i)=>({identity,phrase,choice:(i+1)+' · '+display(d)}));
    return {reply:'请选择设备。',choices:choices.map(x=>x.choice),followUp:true,state:{petPick:choices}};
  }
  const [option]=options,{d,phrase,request,query}=option;
  const page=ctx.pageDevice?.(d.id);
  if(!online(d,page))return {reply:d.name+(d.status==='offline'?'当前离线。':'当前状态待更新，请检查设备连接。')};
  if(query)return {reply:d.name+'，'+(query({...d.neakasa,...d.petkit,...page?.petkit})||'暂无可读取的数据')+'。'};

  const action=reconcile(d,request,page);
  if(!action)return {reply:d.name+'当前无法执行这项操作，请检查页面中的可用选项和状态。'};
  const fingerprint=JSON.stringify(action);
  if(!confirmed)return {reply:(action.note??'')+'确认对'+d.name+'执行'+action.label+'吗？',choices:['确认执行','取消'],
    followUp:true,state:{petOperation:{identity:option.identity,phrase,fingerprint}}};
  if(fingerprint!==pending.fingerprint||ctx.signal?.aborted)return {reply:'操作参数或状态已变化，请重新发起请求。'};
  if(action.care){
    await ctx.recordCare(d.id,action.care);
    return {reply:d.name+'，'+action.label+'，维护记录已保存。'};
  }
  const check=()=>{
    const current=ctx.refreshDevices().find(item=>identity(item)===option.identity);
    if(!current||!online(current)||JSON.stringify(reconcile(current,request))!==fingerprint)
      throw Object.assign(Error('设备授权或设置已变化。'),{status:409});
  };
  const result=action.control?await ctx.control(action.control,check):await ctx.petAction(d.id,action.payload);
  return {reply:d.name+'，'+(result.message??(result.confirmed?action.label+'，设备状态已更新。':'指令已发送，设备状态待确认。'))};
}

export function petHelp(device){
  const p=device.petkit,litter=device.neakasa,name=device.name;
  const phrases=[];
  const hopper=p?.hoppers?.findIndex(row=>row.feed?.available);
  const add=commands=>phrases.push(...commands.filter(Boolean));
  if(p?.kind==='feeder'){
    add([hopper>=0&&'给'+name+(hopper+1)+'号仓出粮1份',
      p.feeding===true&&p.cancelFeed?.available&&name+'停止手动出粮',
      p.hoppers?.some(row=>row.low!=null)&&'查'+name+'余粮',
      (p.eats!=null||p.dispenses!=null||p.hoppers?.every(row=>row.total!=null))&&name+'今天出了多少粮',
      p.bowl!=null&&'查'+name+'食盆余粮',
      p.plan&&name+'下一餐几点',
      p.plan&&'查'+name+'喂食计划',
      p.plan&&name+'上一餐什么时候',
      p.plan?.enabled&&p.plan.skipToday&&p.switches?.planEnabled?.available&&p.plan.schedule?.some(meal=>meal.key&&meal.enabled&&!meal.readonly)&&'跳过'+name+'下一餐',
      p.desiccant!=null&&name+'干燥剂还剩几天']);
  }
  if(p?.kind==='fountain'){
    add([p.drinkCount!=null&&name+'今天喝了几次水',p.waterLow!=null&&name+'缺水吗',
      (p.pump!=null||p.running!=null)&&'查'+name+'供水状态',
      (p.filter!=null||p.filterDays!=null||p.filterLow!=null)&&name+'滤芯还剩几天',
      p.drinkAverage!=null&&'查'+name+'平均饮水时长',
      (p.trend?.length||p.drinkCount!=null)&&'查'+name+'近七天饮水记录',
      '记录'+name+'已换水','记录'+name+'已清洁','查'+name+'维护记录',
      (p.power?.available||p.pause?.available)&&'暂停'+name,
      (p.power?.available||p.resume?.available)&&'恢复'+name]);
  }
  if(p){
    add([p.battery!=null&&'查'+name+'电量']);
    for(const [key,label] of Object.entries(switches)){
      const item=p.switches?.[key];
      if(item?.available&&typeof item.on==='boolean')phrases.push((item.on?'关闭':'开启')+name+label);
    }
    for(const [key,label] of Object.entries(settings)){
      const item=p.settings?.[key];
      if(item?.available&&item.choices?.length)phrases.push('设置'+name+label+'为'+settingLabel(item.choices.find(value=>value!==item.value)??item.choices[0]));
    }
    for(const [,key,,label] of maintenance){
      if(p[key]?.available)phrases.push(name+label);
    }
  }
  if(litter){
    add([litter.activity!=null&&'查'+name+'状态',
      (litter.litterLevel!=null||litter.litterState!=null)&&'查'+name+'猫砂余量',
      (litter.binState!=null||litter.binFull!=null)&&name+'集便仓满了吗',
      litter.lastUse!=null&&name+'上次使用时间']);
    for(const group of device.controls??[]){
      if(!group.available)continue;
      const op=group.operations.find(item=>item.enabled!==false);
      if(op?.key==='clean')phrases.push('清理'+name);
      if(op?.key==='level')phrases.push('平整'+name);
      if(op?.key==='power'&&litterSettings.includes(group.name))phrases.push((op.value?'关闭':'开启')+name+group.name);
    }
  }
  return phrases;
}
