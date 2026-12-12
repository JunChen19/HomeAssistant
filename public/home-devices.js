'use strict';

const homeDeviceStates = {
 on:'开启',off:'关闭',idle:'待机',docked:'在基座',returning:'正在回充',
 cleaning:'清洁中',leveling:'正在平整',flipover:'正在翻转',cat_present:'检测到宠物',
 paused:'已暂停',side_bin_locking_panels_missing:'侧板未安装',cleaning_interrupted:'清洁中断',
 playing:'播放中',standby:'待机',streaming:'传输中',recording:'录像中',
 cool:'制冷',heat:'制热',heat_cool:'冷暖自动',auto:'自动',dry:'除湿',fan_only:'送风',
 opening:'打开中',open:'已打开',closing:'关闭中',closed:'已关闭',
 unavailable:'不可用',unknown:'未知',
};
const homeDeviceSand = {insufficient:'不足',moderate:'适中',sufficient:'充足',overfilled:'过量'};
const homeDeviceBin = {normal:'正常',full:'已满',missing:'未安装'};
const homeDeviceKinds = {
 doorbell:'智能门铃',camera:'智能摄像机',dryer:'湿度设备',
 speaker:'音箱',tv:'电视',heater:'温控设备',plug:'智能插座',fan:'风扇',vacuum:'扫地机器人',generic:'米家设备',
};
const homeDeviceEventNames = {
 doorbell:'有人按铃',doorbell_pressed:'有人按铃',ring:'有人按铃',motion:'检测到移动',
 motion_detected:'检测到移动',person:'检测到人员',person_detected:'检测到人员',no_motion:'未检测到移动',
};

function homeDeviceText(dictionary,value){
 return Object.hasOwn(dictionary,value)?dictionary[value]:value||'';
}

function homeDevicePanel(current,key,title,contents,opened){
 if(!contents)return '';
 const id=current.id+'-'+key;
 return '<details class="home-device-panel" data-home-device-panel="'+id+'"'+(opened?.has(id)?' open':'')+'>'+
   '<summary>'+title+'</summary>'+contents+'</details>';
}

function homeDeviceMetrics(rows){
 if(!rows.length)return '';
 return '<dl class="home-device-metrics">'+rows.map(([label,value])=>
   '<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl>';
}

function neakasaControlsView(current,online){
 const groups=current.controls||[];
 const buttons=groups.filter(group=>group.operations.some(op=>op.kind==='action'));
 const switches=groups.filter(group=>group.operations.some(op=>op.kind==='power'));
 const ready=online&&!controlPending&&!working;
 const buttonsHtml=buttons.map(group=>group.operations.map(operation=>
   controlEditor(current,group,operation,ready&&group.available&&operation.enabled,
     operation.key==='clean'?'primary':'')).join('')).join('');
 const settingsHtml=switches.map(group=>'<div class="home-device-setting">'+
   group.operations.map(operation=>controlEditor(current,group,{...operation,label:group.name},ready&&group.available)).join('')+
   '</div>').join('');
 return {buttonsHtml,settingsHtml};
}

function xiaomiControlsView(current){
 const groups=current.controls||[];
 const remote=groups.filter(group=>group.remote);
 if(!remote.length)return deviceControls(current);
 const normal=groups.filter(group=>!group.remote);
 const ready=!refreshFailed&&!controlPending&&!working;
 const buttons=remote.map(group=>controlEditor(current,group,group.operations[0],ready&&group.available)).join('');
 return '<section class="card"><h3>红外遥控</h3><p class="sub">通过 Home Assistant 发送指令，电视不会回传执行状态。</p>'+
   (controlPending?'<p class="sub" role="status">正在发送指令…</p>':'')+
   '<div class="home-device-remote">'+buttons+'</div></section>'+
   (normal.length?deviceControls({...current,controls:normal}):'');
}

function homeDeviceDetails(current,opened){
 const xiaomi=current.source==='xiaomi_home';
 const airx=current.source==='airx';
 const neakasa=!xiaomi&&!airx;
 const profile=current.xiaomi||current.airx||current.neakasa||{};
 const fresh=airx?!deviceDataStale():!refreshFailed;
 const online=fresh&&current.status==='online';
 const activity=online?homeDeviceText(homeDeviceStates,profile.activity):'';
 const remote=(current.controls||[]).some(group=>group.remote&&group.available);
 const status=fresh&&remote?'遥控已接入':online?'在线':fresh&&current.status==='offline'?'离线':
   fresh&&current.status==='inventory'?'已发现':'状态未知';
 const location=[current.brand,current.area,current.model].filter(Boolean).join(' · ');
 const kind=airx?'加湿器':xiaomi?homeDeviceKinds[profile.kind]:'智能猫砂盆';
 const rules=data.rules.filter(rule=>rule.device===current.id);
 const alerts=rules.filter(rule=>rule.active).map(rule=>rule.label);
 const metrics=[];
 if(xiaomi&&online){
   for(const item of profile.metrics||[])metrics.push([item.label,[item.value,item.unit].filter(Boolean).join(' ')]);
 }
 if(airx&&online){
   const {warning}=airxStatus(profile);
   if(warning&&!alerts.some(label=>label.includes(warning)))alerts.push(warning);
 }
 if(neakasa&&online){
   if(profile.litterLevel!=null)metrics.push(['猫砂余量',profile.litterLevel+' %']);
   if(profile.litterState){
     metrics.push(['猫砂状态',homeDeviceText(homeDeviceSand,profile.litterState)]);
     if(profile.litterState==='insufficient')alerts.push('猫砂不足');
   }
   const bin=profile.binFull?'已满':homeDeviceText(homeDeviceBin,profile.binState)|| (profile.binFull===false?'未满':'');
   if(bin)metrics.push(['集便仓',bin]);
   if(profile.binState==='missing')alerts.push('集便仓未安装');
   if(profile.binState==='full'&&!alerts.includes('集便仓已满'))alerts.push('集便仓已满');
   const lastUse=Date.parse(profile.lastUse);
   if(Number.isFinite(lastUse)&&lastUse>0)metrics.push(['最近使用',when(lastUse)]);
   if(profile.stayTime!=null)metrics.push(['停留时长',profile.stayTime+' 秒']);
 }
 const controls=neakasa?neakasaControlsView(current,online):null;
 const media=xiaomi&&['camera','doorbell'].includes(profile.kind);
 const eventRows=online?(profile.events||[]).map(entry=>[
   entry.label,[homeDeviceText(homeDeviceEventNames,entry.event),when(entry.time)].filter(Boolean).join(' · '),
 ]):[];
 const readings=airx?[]:(current.readings||[]).map(reading=>
   [reading.name,fresh&&reading.available?reading.value:'暂无状态']);
 const alertRows=rules.map(rule=>
   '<div class="line row between"><span>'+esc(rule.label)+'</span>'+ruleState(rule)+'</div>').join('');
 const specialized=airx?xiaomiClimateDetails(current,opened):xiaomi&&typeof xiaomiPlugDetails==='function'&&(
   (profile.kind==='plug'?xiaomiPlugDetails(current,opened):'')||
   xiaomiClimateDetails(current,opened)||xiaomiMediaDetails(current,opened));
 const deviceClass=airx?'airx-device':xiaomi?'xiaomi-device':'neakasa-device';
 return '<article class="home-device-detail '+deviceClass+(specialized?' xiaomi-specialized':'')+'">'+
   '<div class="home-device-heading"><div><p class="sub">'+esc(location)+'</p><h1>'+esc(current.name)+'</h1></div>'+
   badge(status,online?'':'quiet')+'</div>'+
   (alerts.length?'<div class="home-device-alert" role="status">'+alerts.map(alert=>'<strong>'+esc(alert)+'</strong>').join('')+'</div>':'')+
   (specialized?
     specialized+'<p class="sub xiaomi-control-feedback" data-xiaomi-adjust-status role="status">'+
       (controlPending?'正在发送指令并读取状态…':'')+'</p>':
   '<section class="home-device-summary" aria-label="设备概况"><div><small>'+esc(kind||'米家设备')+'</small>'+
   '<strong>'+esc(activity||(status==='已发现'?'等待状态接入':status==='在线'?'设备已连接':status))+'</strong></div>'+
   picture(current)+'</section>'+homeDeviceMetrics(metrics)+
   (media?'<section class="card"><h3>影像与事件</h3><p class="sub">当前米家集成未提供实时画面。</p>'+
     (eventRows.length?homeDeviceMetrics(eventRows):'<p class="sub">暂无可读取的设备事件。</p>')+'</section>':'')+
   (xiaomi?xiaomiControlsView(current):
     (controlPending?'<p class="sub" role="status">正在发送指令并读取设备状态…</p>':'')+
     (controls.buttonsHtml?'<section class="home-device-actions" aria-label="猫砂盆操作">'+controls.buttonsHtml+'</section>':'')+
     homeDevicePanel(current,'settings','猫砂盆设置',controls.settingsHtml,opened)))+
   homeDevicePanel(current,'readings','完整状态',homeDeviceMetrics(readings),opened)+
   homeDevicePanel(current,'alerts','告警监控',alertRows,opened)+
   (neakasa&&!readings.length&&!controls.settingsHtml&&!controls.buttonsHtml?
     '<p class="sub">Home Assistant 暂未提供可读取的猫砂盆状态。</p>':'')+
   (data.bridge?.last_ok?'<p class="sub home-device-sync">状态读取 '+esc(when(data.bridge.last_ok))+'</p>':'')+
   '</article>';
}
