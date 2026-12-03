'use strict';

const robotStates={idle:'待机',docked:'在基座',cleaning:'清扫中',paused:'已暂停',returning:'回充中',error:'设备异常'};
const dockStates={charging:'充电中',charging_complete:'已充满',washing_the_mop:'回洗拖布中',emptying_the_bin:'集尘中'};
const washerStates={
 standby:'待机',idle:'待机',off:'已关机',washing:'洗涤中',rinsing:'漂洗中',spinning:'脱水中',drying:'烘干中',soaking:'浸泡中',
 weighing:'称重中',paused:'已暂停',cooling:'冷却中',under_delay_start:'等待预约启动',done:'洗护已完成',
 cloth_ready:'衣物已就绪',aftercare:'护理中',in_care:'护理中',steam_caring:'蒸汽护理中',waiting_for_aftercare:'等待护理',
 waiting_for_drying:'等待烘干',descaling:'除垢中',pre_heating:'预热中',pre_heat_complete:'预热完成',updating:'更新中',
};
const washerModes={
 wash_and_dry:['washing','rinsing','spinning','drying'],wash:['washing','rinsing','spinning'],rinse_spin:['rinsing','spinning'],
 dry:['drying'],spin:['spinning'],
};
const stageLabels={washing:'洗涤',rinsing:'漂洗',spinning:'脱水',drying:'烘干'};
const programLabels={
 mixing:'混合洗',standard:'标准',quick:'快洗',cotton_linen:'棉麻',wool:'羊毛',silk:'丝绸',
 bedding:'床品',rinse_and_spin:'漂洗＋脱水',down:'羽绒',baby_care:'婴童',gentle:'轻柔',deep_self_clean:'筒自洁',
};
const spinLabels={none:'默认',very_low:'600 转/分钟',mid:'800 转/分钟',high:'1000 转/分钟',
 very_high:'1200 转/分钟',max:'1400 转/分钟'};
const rinseLabels={none:'默认',min:'1 次',low:'2 次',mid:'3 次',high:'4 次',max:'5 次'};
const dryingLabels={iron:'熨烫',none:'不烘干',quick:'快速烘干',store:'储存',time_dry:'定时烘干'};
const washerModeLabels={drain:'排水',dry:'烘干',heavy:'强力洗',pre_wash:'预洗',rinse_spin:'漂洗＋脱水',
 spin:'脱水',treatment:'护理',wash:'洗涤',wash_and_dry:'洗涤＋烘干'};
const roborockChoices={
 洗护程序:programLabels,洗护模式:washerModeLabels,漂洗次数:rinseLabels,脱水转速:spinLabels,烘干模式:dryingLabels,
 水温:{auto:'自动',cold:'冷水','30':'30 °C','40':'40 °C','60':'60 °C','90':'90 °C'},
 吸力档位:{balanced:'均衡',custom:'自定义',gentle:'轻柔',max:'最大',max_plus:'最大＋',quiet:'安静',
   off_raise_main_brush:'关闭吸力并抬升主刷',smart_mode:'智能',standard:'标准',turbo:'强力'},
 清扫模式:{custom:'自定义',mop:'仅拖地',smart_mode:'智能',vac_and_mop:'扫拖',vacuum:'仅扫地'},
 清扫次数:{one:'1 次',two:'2 次'},集尘模式:{balanced:'均衡',light:'轻柔',max:'最大',smart:'智能'},
};
const errorLabels={door_lock_error:'门锁异常',drain_error:'排水异常',refill_error:'进水异常',
 temperature_error:'温度异常',main_brush_jammed:'主刷卡住',side_brush_jammed:'边刷卡住',robot_trapped:'扫地机被困'};
const knownText=(dictionary,value)=>Object.hasOwn(dictionary,value)?dictionary[value]:(value||'').replaceAll('_',' ');
const measureText=entry=>entry?[entry.value,entry.unit].filter(Boolean).join(' '):'';

function durationMinutes(entry){
 if(!entry||!entry.value.trim())return null;
 const value=Number(entry.value);
 const factors={s:1/60,min:1,h:60,d:1440,'分钟':1,'小时':60};
 return Number.isFinite(value)&&value>=0&&Object.hasOwn(factors,entry.unit)?Math.ceil(value*factors[entry.unit]):null;
}

function roborockSection(id,key,title,content,open){
 if(!content)return '';
 const identifier=id+'-'+key;
 return '<details class="roborock-panel" data-roborock-panel="'+identifier+'"'+(open.has(identifier)?' open':'')+
   '><summary>'+title+'</summary>'+content+'</details>';
}

function roborockPanel(id,key,title,rows,open){
 const panels=rows.filter(Boolean);
 return roborockSection(id,key,title,panels.length?'<dl>'+panels.map(([label,value])=>
   '<div><dt>'+esc(label)+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>':'',open);
}

function roborockAlerts(profile,rules,online){
 const entries=rules.filter(rule=>rule.active).map(rule=>({
   title:rule.label,description:online&&rule.available?'':'上次异常，当前状态待确认',
 }));
 if(online){
   for(const [title,state] of [['设备故障',profile.fault],['基座故障',profile.dockFault]]){
     if(state&&!['none','ok','no_error'].includes(state))entries.push({title,description:knownText(errorLabels,state)});
   }
 }
 return entries.length?'<div class="roborock-alerts" role="status">'+entries.map(entry=>
   '<div><strong>'+esc(entry.title)+'</strong>'+(entry.description?'<p>'+esc(entry.description)+'</p>':'')+'</div>').join('')+'</div>':'';
}

function robotActionBar(current,profile,online){
 const group=(current.controls||[]).find(row=>row.entity.startsWith('vacuum.'));
 const operation=key=>group?.operations.find(op=>op.key===key);
 const button=(op,label,primary)=>op?
   controlEditor(current,group,{...op,label},online&&group.available&&op.enabled&&!working&&!controlPending,primary?'primary':''):'';
 const start=operation('start'),pause=operation('pause');
 const pausing=profile.activity==='cleaning'&&online;
 const startLabel=online&&profile.activity==='paused'?'继续清扫':online&&profile.activity==='returning'?'正在回充':'启动清扫';
 const primary=pausing?button(pause,'暂停清扫',true):button(start,startLabel,true);
 const actions=primary+button(operation('dock'),'返回基座',!primary);
 return actions?'<div class="roborock-actions">'+actions+'</div>':'<p class="sub">暂无可用的清扫操作</p>';
}

function roborockControls(owner,online,include){
 const choices=[],actions=[];
 for(const group of owner.controls||[]){
   for(const operation of group.operations){
     if(!include(operation,group))continue;
     const enabled=online&&group.available&&operation.enabled!==false&&!working&&!controlPending;
     const input=controlEditor(owner,group,{...operation,choiceLabels:roborockChoices[operation.label]},enabled);
     (operation.kind==='action'?actions:choices).push(input);
   }
 }
 return choices.join('')+(actions.length?'<div class="roborock-actions">'+actions.join('')+'</div>':'');
}

function roborockSettings(current,online,open){
 const controls=roborockControls(current,online,(op,group)=>!group.entity.startsWith('vacuum.')||!['start','pause','dock'].includes(op.key));
 return roborockSection(current.id,'controls','清扫设置与其他操作',controls,open);
}

function dockReadings(profile,online){
 return [['基座滤网剩余',profile.strainer],['基座清洁刷剩余',profile.cleaningBrush],['拖布烘干剩余',profile.mopDryingTime]]
   .filter(([,entry])=>entry).map(([label,entry])=>[label,online?esc(measureText(entry)):'暂无状态']);
}

function robotOverview(current,profile,online,rules,open){
 const activity=online?profile.activity:'';
 const running=['cleaning','paused','returning'].includes(activity);
 const status=activity==='docked'&&Object.hasOwn(dockStates,profile.status)?
   dockStates[profile.status]:knownText(robotStates,activity)||'状态未知';
 const minutes=durationMinutes(profile.duration);
 const metrics=[
   ['清扫面积',profile.area,measureText(profile.area)],
   ['清扫用时',profile.duration,minutes===null?measureText(profile.duration):minutes+' 分钟'],
   ['清扫进度',running&&profile.progress,measureText(profile.progress)],
 ].filter(([,entry])=>entry);
 const metricRows=online?metrics.map(([label,,value])=>'<div><strong>'+esc(value)+'</strong><small>'+label+'</small></div>').join(''):'';
 const alerts=roborockAlerts(profile,rules,online);
 const rows=[...rules.map(rule=>[rule.label,ruleState(rule)]),
   ...[['主刷剩余',profile.brush],['边刷剩余',profile.sideBrush],['滤网剩余',profile.filter],['传感器清洁剩余',profile.sensorLife]]
     .filter(([,value])=>value).map(([label,value])=>[label,online?esc(measureText(value)):'暂无状态']),
   ...dockReadings(profile,online),
 ];
 const dockControls=roborockDocks(current).map(dock=>roborockControls(dock,online&&dock.status==='online',()=>true)).join('');
 return alerts+
   '<figure class="roborock-map" data-robot-map><figcaption><strong>清扫地图</strong><small data-map-caption hidden></small></figcaption>'+
   '<img class="roborock-map-image" alt="扫地机器人清扫地图" hidden><div class="roborock-map-fallback" role="status">'+
   picture(current)+'<div><strong data-map-status>'+
   (online&&profile.map?'正在读取地图…':'地图暂不可用')+'</strong><p class="sub" data-map-note>'+
   (online?(profile.map?'':'Home Assistant 暂未提供可读取的地图'):'连接设备后更新')+'</p></div></div></figure>'+
   '<section class="roborock-quick" aria-label="清扫状态与操作">'+
   (online&&metrics.length?'<p class="sub">'+(running?'本次清扫':['idle','docked'].includes(activity)?'上次清扫':'清扫数据')+'</p>':'')+
   '<div class="roborock-metrics"><div><strong>'+esc(status)+'</strong>'+
   (online&&profile.battery?'<small>电量 '+esc(measureText(profile.battery))+'</small>':'')+'</div>'+metricRows+'</div>'+
   robotActionBar(current,profile,online)+'</section>'+
   roborockSettings(current,online,open)+roborockSection(current.id,'dock-controls','基座控制',dockControls,open)+
   roborockPanel(current.id,'base','基座与耗材',rows,open);
}

let washerOlder=null;
const washerResults={running:'尚未结束',completed:'已完成',unconfirmed:'结束结果未确认'};

function washerHistoryPanel(current,history,open){
 const older=washerOlder?.device===current.id&&washerOlder.anchor===history?.before?washerOlder:null;
 const rows=[...(history?.rows||[]),...(older?.rows||[])];
 const before=older?older.before:history?.before;
 const status=history?.available?'暂时没有洗护记录':'Home Assistant 暂未提供洗护状态实体';
 const content=rows.length?'<ol class="washer-history">'+rows.map(job=>{
   const {program,mode,temperature,rinseTimes,spin,dryingMode}=job.settings;
   const title=[knownText(programLabels,program),knownText(washerModeLabels,mode)].filter(Boolean).join(' · ')||'洗护作业';
   const settings=[knownText(roborockChoices['水温'],temperature),knownText(rinseLabels,rinseTimes),
     knownText(spinLabels,spin),dryingMode&&'烘干 '+knownText(dryingLabels,dryingMode)].filter(Boolean).join(' · ');
   const duration=job.result==='completed'&&job.startKnown?Math.floor((job.endedAt-job.startedAt)/60000):null;
   return '<li><div><strong>'+esc(title)+'</strong><span>'+washerResults[job.result]+'</span></div>'+
     '<small>'+(job.startKnown?'开始 ':'首次观测 ')+esc(when(job.startedAt))+'</small>'+
     (job.endedAt?'<small>'+(job.result==='completed'?'结束 ':'观测到停止 ')+esc(when(job.endedAt))+
       (duration===null?'':duration===0?' · 不足 1 分钟':' · '+duration+' 分钟')+'</small>':'')+
     (settings?'<small>'+esc(settings)+'</small>':'')+'</li>';
 }).join('')+'</ol>':'<p class="sub">'+status+'</p>';
 return roborockSection(current.id,'history','洗护记录',content+(before?
   '<div class="roborock-actions"><button data-washer-older="'+current.id+'"'+(older?.loading?' disabled':'')+'>'+
     (older?.loading?'读取中…':'更早记录')+'</button></div>':''),open);
}

async function loadOlderWasherHistory(id){
 const anchor=device(id)?.roborock?.history?.before;
 if(!anchor)return;
 if(washerOlder?.device!==id||washerOlder.anchor!==anchor)
   washerOlder={device:id,anchor,before:anchor,rows:[],loading:false};
 const page=washerOlder;
 if(!page.before||page.loading)return;
 page.loading=true;
 draw();
 try{
   const next=await api('washer-history',{device:id,before:page.before});
   page.rows.push(...next.rows);
   page.before=next.before;
 }finally{
   page.loading=false;
   if(washerOlder===page&&detail===id)draw();
 }
}

function washerOverview(current,profile,online,rules,open){
 const activity=online?profile.activity:'';
 const finished=['done','cloth_ready'].includes(activity);
 const standby=['standby','idle','off'].includes(activity);
 const delayed=activity==='under_delay_start';
 const running=Object.hasOwn(washerStates,activity)&&!finished&&!standby&&activity!=='updating';
 const estimate=running?durationMinutes(delayed?profile.countdown:profile.remaining):null;
 const stages=Object.hasOwn(washerModes,profile.mode)?washerModes[profile.mode]:[];
 const currentStage=stages.indexOf(activity);
 const program=online?knownText(programLabels,profile.program):'';
 const status=knownText(washerStates,activity)||'状态未知';
 const description=finished?'可以取出衣物':standby?'当前没有运行中的程序':
   !online?'连接设备后更新':estimate!==null?(delayed?'距离启动':'预计剩余'):running?'暂无剩余时间':'';
 const parameters=[['程序',program],
   ['水温',online&&profile.temperature?(/^\d+$/.test(profile.temperature)?profile.temperature+' °C':
     knownText({auto:'自动',cold:'冷水'},profile.temperature)):''],
   ['脱水转速',online?knownText(spinLabels,profile.spin):''],
   ['漂洗次数',online?knownText(rinseLabels,profile.rinseTimes):''],
   ['烘干模式',online?knownText(dryingLabels,profile.dryingMode):''],
 ].filter(([,value])=>value).map(([label,value])=>[label,esc(value)]);
 const actions=roborockControls(current,online,op=>op.kind==='action');
 const controls=roborockControls(current,online,op=>op.kind!=='action');
 return roborockAlerts(profile,rules,online)+
   '<section class="roborock-cycle" aria-label="洗护进度"><div class="roborock-cycle-head"><div>'+
   (estimate===null?'<strong class="roborock-cycle-value">'+esc(status)+'</strong>':
     '<div class="roborock-cycle-state">'+esc(status)+'</div><strong class="roborock-cycle-value">'+estimate+'<small>分钟</small></strong>')+
   (description||program&&running?'<p class="sub">'+esc([description,running&&program].filter(Boolean).join(' · '))+'</p>':'')+
   '</div>'+picture(current)+'</div>'+
   (currentStage>=0?'<ol class="roborock-stages" aria-label="本次洗护阶段">'+stages.map((stage,index)=>
     '<li'+(index===currentStage?' aria-current="step"':index<currentStage?' class="done"':'')+'>'+stageLabels[stage]+'</li>').join('')+'</ol>':'')+
   '</section>'+actions+roborockSection(current.id,'washer-controls','洗护设置',controls,open)+
   (!actions&&!controls?'<p class="sub">Home Assistant 当前提供洗护状态和告警。</p>':'')+
   roborockPanel(current.id,'program','洗护参数',parameters,open)+
   washerHistoryPanel(current,profile.history,open)+
   roborockPanel(current.id,'washer-alerts','耗材与告警',rules.map(rule=>[rule.label,ruleState(rule)]),open);
}

function roborockDocks(current){
 const keys=current.roborock?.dockKeys||[];
 return data.devices.filter(d=>keys.includes(d.key));
}

function dockOverview(current,profile,online,rules,open){
 const controls=roborockControls(current,online,()=>true);
 return roborockAlerts(profile,rules,online)+roborockSection(current.id,'controls','基座控制',controls,open)+
   roborockPanel(current.id,'base','基座与耗材',[...rules.map(rule=>[rule.label,ruleState(rule)]),...dockReadings(profile,online)],open);
}

function roborockRules(current){
 const related=new Set(roborockDocks(current).map(d=>d.id));
 return data.rules.filter(rule=>rule.device===current.id||related.has(rule.device));
}

function roborockDetails(current,open){
 const profile=current.roborock;
 const online=current.status==='online'&&!refreshFailed;
 const status=online?'在线':current.status==='offline'&&!refreshFailed?'离线':'状态未知';
 const location=[current.home,current.area,deviceBrand(current)].filter(Boolean).join(' · ');
 const rules=roborockRules(current);
 return '<article class="roborock-detail"><header class="roborock-heading"><div><p class="sub">'+esc(location)+
   '</p><h1>'+esc(current.name)+'</h1></div><span class="roborock-connection'+(online?' online':'')+'">'+status+'</span></header>'+
   (controlPending?'<p class="sub" role="status">正在发送指令并读取设备状态…</p>':'')+
   (profile.kind==='vacuum'?robotOverview(current,profile,online,rules,open):profile.kind==='dock'?
     dockOverview(current,profile,online,rules,open):washerOverview(current,profile,online,rules,open))+
   roborockPanel(current.id,'status','设备状态',(current.readings||[]).map(entry=>
     [entry.name,esc(online&&entry.available?entry.value:'暂无状态')]),open)+'</article>';
}

let robotMapRequest=null;
function updateRoborockMap(current){
 const pane=app.querySelector('[data-robot-map]');
 const map=current?.roborock?.map;
 if(!pane||!map||current.status!=='online'||refreshFailed){robotMapRequest=null;return;}
 const key=JSON.stringify([current.id,map.entity,map.updated]);
 const sync=data.sync?.at;
 if(robotMapRequest?.key!==key||!robotMapRequest.loading&&!robotMapRequest.src&&robotMapRequest.sync!==sync){
   const request={key,sync,loading:true};
   robotMapRequest=request;
   api('device-map',{device:current.id})
     .then(({src})=>{if(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src))request.src=src;})
     .catch(()=>{})
     .finally(()=>{
       request.loading=false;
       if(robotMapRequest===request)updateRoborockMap(device(detail));
     });
 }
 const request=robotMapRequest;
 const image=pane.querySelector('.roborock-map-image');
 const fallback=pane.querySelector('.roborock-map-fallback');
 const caption=pane.querySelector('[data-map-caption]');
 if(request.src){
   if(image.getAttribute('src')!==request.src){
     image.onerror=()=>{
       if(robotMapRequest!==request)return;
       request.src=null;
       updateRoborockMap(device(detail));
     };
     image.src=request.src;
   }
   image.hidden=false;
   fallback.hidden=true;
   caption.textContent=map.name||'';
   caption.hidden=!map.name;
 }else if(!request.loading){
   image.hidden=true;
   caption.hidden=true;
   fallback.hidden=false;
   pane.querySelector('[data-map-status]').textContent='地图暂不可用';
   pane.querySelector('[data-map-note]').textContent='可点击「立即同步」重试';
 }
}
