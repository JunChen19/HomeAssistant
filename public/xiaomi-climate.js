'use strict';

function xiaomiClimateVariant(current) {
 if(current.source==='airx')return 'humidifier';
 const identity=[current.model,current.originalName||current.name].filter(Boolean).join(' ');
 if(current.source!=='xiaomi_home')return '';
 if(/油汀|\boil[- ](?:filled[- ])?radiator\b/i.test(identity))return 'radiator';
 if((/除湿|\bdehumidifier\b|\.derh\./i.test(identity))&&/13\s*(?:l\b|升)/i.test(identity))return 'dehumidifier';
 return '';
}

function xiaomiClimateOperation(groups, matchGroup, matchOperation) {
 const candidates=groups.filter(matchGroup).flatMap(group=>
   group.operations.filter(matchOperation).map(operation=>({group,operation})));
 return candidates.length===1?candidates[0]:null;
}

function xiaomiClimatePower(groups, domain) {
 const independent=xiaomiClimateOperation(groups,group=>group.entity.startsWith('switch.')&&
   /^(?:开关|电源|设备开关|设备电源|主开关|主电源|power)$|(?:油汀|除湿机|取暖器)(?:控制)?\s*(?:开关|电源)$/i.test(group.name),
   operation=>operation.kind==='power');
 const integrated=xiaomiClimateOperation(groups,group=>group.entity.startsWith(domain+'.'),
   operation=>operation.kind==='power');
 return domain==='climate'?independent||integrated:integrated||independent;
}

function xiaomiClimateReading(profile,label) {
 return profile.metrics?.find(item=>item.label===label);
}

function xiaomiClimateValue(value,unit,label) {
 const available=value!=null&&value!=='';
 return '<div class="xiaomi-climate-value"><strong>'+esc(available?value:'—')+
   (available&&unit?'<span>'+esc(unit)+'</span>':'')+'</strong><small>'+esc(label)+'</small></div>';
}

function xiaomiClimateTarget(current,target,ready,unit,label,value,radiator) {
 if(!target)return xiaomiClimateValue(value,unit,label);
 const {group,operation}=target;
 const {min,max,step}=operation;
 const steps=(value-min)/step;
 const valid=Number.isFinite(value)&&value>=min&&value<=max&&Math.abs(steps-Math.round(steps))<1e-6;
 const button=(direction,caption,symbol)=>{
   const next=valid?Number((value+direction*step).toFixed(10)):null;
   return xiaomiAction(current,group,operation,symbol,next,{
     className:'xiaomi-climate-step',ariaLabel:label+caption+step+unit,
     disabled:!ready||!group.available||!valid||next<min||next>max,coalesce:radiator,step:direction,
   });
 };
 return '<div class="xiaomi-climate-target" role="group" aria-label="'+esc(label)+'">'+
   button(-1,'降低','−')+xiaomiClimateValue(value,unit,label)+button(1,'升高','+')+
   '</div><p class="xiaomi-climate-range">可调范围 '+esc(min+'–'+max+unit)+'</p>'+
   (!valid&&ready&&group.available?controlEditor(current,group,{...operation,label,unit,value:null},true):'');
}

function xiaomiClimateMode(current,mode,ready,online,radiator) {
 if(!mode)return '';
 const {group,operation}=mode;
 const title=radiator?'取暖档位':'运行模式';
 const options=operation.choices.filter(value=>current.source==='airx'||operation.key!=='mode'||value!=='off');
 if(!options.length)return '';
 const names={low:'弱暖',medium:'正常',high:'强暖','低热':'弱暖','暖风':'弱暖','高热':'强暖','热风':'强暖',
   normal:'正常',continuous:current.source==='airx'?'连续加湿':'连续除湿'};
 const label=value=>operation.choiceLabels?.[value]??(radiator?names[value]:value==='continuous'?names[value]:null)??
   (Object.hasOwn(optionNames,value)?optionNames[value]:value);
 return '<section class="xiaomi-climate-mode"><h2>'+title+'</h2>'+
   '<div class="xiaomi-climate-segments" role="group" aria-label="'+title+'">'+
   options.map(value=>xiaomiAction(current,group,operation,label(value),value,{
     className:'xiaomi-climate-mode-button',disabled:!ready||!group.available,pressed:online&&group.available&&operation.value===value,
   })).join('')+'</div></section>';
}

function airxSwitchRows(device,groups,online) {
 const settings=['灯光','提示音','负离子','童锁','UV 灯'];
 return settings.map(name=>{
   const entry=xiaomiClimateOperation(groups,group=>group.entity.startsWith('switch.')&&group.name===name,
     op=>op.kind==='power'&&op.key==='power');
   if(!entry)return '';
   const {group,operation}=entry;
   const known=online&&group.available&&typeof operation.value==='boolean';
   const action=operation.value?'关闭':'开启';
   const confirm='确认'+action+'「'+device.name+'」的'+name+'吗？';
   const button=xiaomiAction(device,group,{...operation,confirm},known?action:'不可用',!operation.value,{
     className:'power-control',ariaLabel:known?action+name:name+'不可用',
     pressed:known?operation.value:undefined,disabled:!known,
   });
   return '<div class="home-device-setting"><div class="control-row row between"><strong>'+name+'</strong>'+
     '<div class="row"><span class="sub">'+(known?(operation.value?'已开启':'已关闭'):'状态未知')+'</span>'+
     button+'</div></div></div>';
 }).join('');
}

function xiaomiClimateDetails(current,opened) {
 const variant=xiaomiClimateVariant(current);
 if(!variant)return '';
 const radiator=variant==='radiator';
 const humidifier=variant==='humidifier';
 const profile=current.airx||current.xiaomi||{};
 const fresh=humidifier?!deviceDataStale():!refreshFailed;
 const online=fresh&&current.status==='online';
 const airx=humidifier&&online?airxStatus(profile):null;
 const headMessage=airx?.detached?'请装好机头，待设备状态更新后再操作。':
   airx&&xiaomiClimateReading(profile,'机头')?.value==='未知'?'机头状态未知，待设备状态更新后再操作。':'';
 const controls=headMessage?[]:current.controls||[];
 const groups=humidifier?controls.filter(group=>group.entity.startsWith('humidifier.')):controls;
 const ready=online&&!controlPending&&!working;
 const domain=radiator?'climate':'humidifier';
 const label=radiator?'目标温度':'目标湿度';
 const currentLabel=radiator?'当前温度':'当前湿度';
 const target=xiaomiClimateOperation(groups,group=>group.entity.startsWith(domain+'.'),
   operation=>operation.key===(radiator?'temperature':'humidity')&&operation.kind==='number')||
   xiaomiClimateOperation(groups,group=>group.entity.startsWith('number.')&&
     (radiator?/目标温度|设定温度|target temperature/i:/目标湿度|设定湿度|target humidity/i).test(group.name),
   operation=>operation.kind==='number');
 const mode=xiaomiClimateOperation(groups,group=>group.entity.startsWith(domain+'.'),
   operation=>operation.key===(radiator?'preset':'mode')&&operation.kind==='choice')||
   xiaomiClimateOperation(groups,group=>group.entity.startsWith('select.')&&
     (radiator?/取暖档位|加热档位|功率档|取暖模式|加热模式|工作模式/i:/运行模式|除湿模式|工作模式/i).test(group.name),
   operation=>operation.kind==='choice');
 const power=xiaomiClimatePower(groups,domain);
 const omitted=new Map();
 for(const entry of [target,mode,power]) {
   if(!entry)continue;
   if(!omitted.has(entry.group.entity))omitted.set(entry.group.entity,new Set());
   omitted.get(entry.group.entity).add(entry.operation.key);
 }
 const supporting=(profile.voiceReadings||[]);
 const operationStatus=supporting.find(row=>row.label==='工作状态'&&row.value)?.value;
 const fault=supporting.find(row=>row.label==='故障'&&row.value)?.value;
 const remaining=supporting.find(row=>row.label==='延时剩余'&&row.value!=null);
 const powered=power?.group.available?power.operation.value:undefined;
 const activity=homeDeviceText(homeDeviceStates,profile.activity);
 const state=online?(airx?airx.state:powered===false?'已关闭':operationStatus||
   (powered===true?'已开启':activity||'设备已连接')):!fresh?'状态未知':
   current.status==='offline'?'离线':current.status==='inventory'?'等待状态接入':'状态未知';
 const powerLabel=humidifier&&(!online||powered===undefined)?'不可用':powered?'关闭':'开启';
 const powerButton=power?xiaomiAction(current,power.group,power.operation,powerLabel,!powered,{
   className:'xiaomi-climate-power',ariaLabel:powerLabel+(radiator?'取暖器':humidifier?'加湿器':'除湿机'),
   ...(online&&powered!==undefined&&{pressed:powered}),
   disabled:!ready||powered===undefined||!(powered?power.operation.canTurnOff:power.operation.canTurnOn),
 }):'';
 const currentMetric=xiaomiClimateReading(profile,currentLabel);
 const targetMetric=xiaomiClimateReading(profile,label);
 const value=online?(target?(target.group.available?target.operation.value:null):targetMetric?.value):null;
 const unit=target?.operation.unit||targetMetric?.unit||currentMetric?.unit||(radiator?'':'%');
 const settingsDevice=online?current:{...current,controls:groups.map(group=>({...group,available:false}))};
 const settings=humidifier?airxSwitchRows(current,controls,online):xiaomiSettingRows(settingsDevice,omitted);
 const shownLabels=[currentLabel,label];
 if(humidifier&&mode?.group.available&&mode.operation.choices.includes(mode.operation.value))shownLabels.push('运行模式');
 const otherMetrics=online?(profile.metrics||[]).filter(row=>!shownLabels.includes(row.label))
   .map(row=>[row.label,[row.value,row.unit].filter(value=>value!=null&&value!=='').join(' ')]):[];
 if(online&&remaining)otherMetrics.push([remaining.label,[remaining.value,remaining.unit].filter(Boolean).join(' ')]);
 if(online&&fault)otherMetrics.push(['故障状态',fault]);
 const readyForSettings=ready&&(!radiator||powered!==false);
 const targetHtml=xiaomiClimateTarget(current,target,readyForSettings,unit,label,value,radiator);
 const modeHtml=xiaomiClimateMode(current,mode,readyForSettings,online,radiator);
 return '<div class="xiaomi-climate xiaomi-climate-'+variant+'">'+
   '<section class="xiaomi-climate-hero" aria-label="设备概况"><div class="xiaomi-climate-top">'+
   '<strong class="xiaomi-climate-state">'+esc(state)+'</strong>'+powerButton+'</div>'+
   (radiator?'<p class="xiaomi-climate-room">室温 <strong>'+
     esc(online&&currentMetric?[currentMetric.value,currentMetric.unit].filter(Boolean).join(' '):'暂无状态')+
     '</strong></p>'+targetHtml:xiaomiClimateValue(online?currentMetric?.value:null,currentMetric?.unit,currentLabel))+
   '</section>'+
   (controlPending?'<p class="sub" role="status">正在执行并读取设备状态…</p>':'')+
   (radiator?modeHtml:((target||targetMetric?'<section class="xiaomi-climate-mode"><h2>湿度设定</h2>'+targetHtml+'</section>':'')+modeHtml))+
   homeDeviceMetrics(otherMetrics)+homeDevicePanel(current,'settings','设备设置',settings,opened)+
   (headMessage?'<p class="sub">'+headMessage+'</p>':
     groups.length||settings||humidifier&&!online?'':'<p class="sub">Home Assistant 暂未提供此设备的可用控制项。</p>')+'</div>';
}
