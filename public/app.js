'use strict';
const app=document.querySelector('#app'),nav=document.querySelector('nav'),native=window.NestAndroid;
const appVersion='0.1.42';
document.documentElement.dataset.client=native?'android':'web';
let homeLayout=null,layoutStyleFailed=false;
const nativeVoice=['voiceInfo','voicePress','voiceRelease','voiceCancel','voiceSpeak'].every(name=>typeof native?.[name]==='function');
let session=native?native.account():sessionStorage.getItem('nest.name'),data=null,tab='总览',detail=0,filter='',timer,seq=0,working=false;
let controlPending=false, autoRefreshing=false, refreshFailed=false, lastRefresh=0;
let overviewReturn=null;
const voiceControls=document.querySelector('.voice-controls');
let voiceSettings=null, voiceSettingsPending=false, voiceSettingsError='', voiceSettingsRequest=0;
let voiceSettingsDialog=null;
let deviceNameDialog=null;
const pending=new Map();
const tabs=[['总览','House'],['设备','LayoutGrid'],['记录','History'],['设置','Settings2']];
const sourceInfo=[
 {id:'xiaomi_home',name:'米家',integration:'Xiaomi Home',icon:'xiaomi.svg'},
 {id:'petkit',name:'小佩 PETKIT',integration:'Petkit',icon:'products/petkit-d4sh.jpg'},
 {id:'neakasa',name:'Neakasa',integration:'Neakasa',icon:'products/neakasa-m1-plus.jpg'},
 {id:'roborock',name:'石头',integration:'Roborock',icon:'products/roborock-p20-pro.jpg'}
];
const deviceCategories=[
 {id:'xiaomi_home',name:'米家',sources:['xiaomi_home']},
 {id:'pets',name:'宠物',sources:['petkit','neakasa']},
 {id:'roborock',name:'石头',sources:['roborock']}
];
const esc=x=>String(x??'').replace(/[&<>"']/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[k]));
const when=t=>t?new Date(t).toLocaleString('zh-CN',{hour12:false}):'尚未同步';
function toast(s){const t=document.querySelector('.toast');t.hidden=false;t.textContent=s;clearTimeout(timer);timer=setTimeout(()=>t.hidden=true,4500);}
window.nestReply=(id,status,payload)=>{const p=pending.get(id);if(!p)return;pending.delete(id);finish(status,payload,p.resolve,p.reject);};
function finish(status,payload,ok,no){
 if(status>=200&&status<300)return ok(payload);
 if(status===401&&session){clearLogin();loginPage();}
 no(Error(payload.error||'请求失败，请稍后再试。'));
}
function clearLogin(){resetHomeLayout();resetVoice();if(typeof resetXiaomiDevice==='function')resetXiaomiDevice();voiceSettings=null;voiceSettingsPending=false;voiceSettingsError='';voiceSettingsRequest++;if(native)native.signOut();else{sessionStorage.removeItem('nest.token');sessionStorage.removeItem('nest.name');}session='';data=null;detail=0;overviewReturn=null;tab='总览';filter='';refreshFailed=false;lastRefresh=0;robotMapRequest=null;washerOlder=null;resetPetkitDetail();}
async function api(path,body){
 const method=body===undefined?'GET':'POST';
 if(native)return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});native.request(id,path,method,JSON.stringify(body||{}));});
 const r=await fetch('api/'+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+(sessionStorage.getItem('nest.token')||'')},body:body===undefined?undefined:JSON.stringify(body)});
 const result=await r.json();return new Promise((ok,no)=>finish(r.status,result,ok,no));
}
for (const control of document.querySelectorAll('.theme-switch')) NestHome.themeSwitch(control);
function showNavigation(show){
 nav.hidden=!show;
 app.classList.toggle('has-navigation',show);
}
function navBar(){
 showNavigation(!!session);
 nav.innerHTML=tabs.map(([name,icon])=>'<button data-tab="'+name+'"'+(name===tab?' class="selected" aria-current="page"':'')+'>'+
   NestHome.icon(icon)+name+'</button>').join('');
}
function loginPage(){
 alertEmailWrite=null;
 closeVoiceSettings(false);
 closeDeviceName(false);
 showNavigation(false);
 showVoiceControls(false);
 app.innerHTML='<div class="login"><div class="hero"><strong>我的家庭</strong><h1>登录栖家</h1></div><form id="login" class="card">'+
 (native?'<label for="server">家庭服务器地址</label><input id="server" type="url" required placeholder="http://家庭服务器IP:8787" value="'+esc(native.address())+'">':'')+
 '<label for="name">家庭账号</label><input id="name" autocomplete="username" required maxlength="64"><label for="pass">密码</label><input id="pass" type="password" autocomplete="current-password" required><button class="primary">登录</button><div id="error"></div></form>'+
 (native?'<button data-test>测试手机通知</button>':'')+'</div>';
}
function badge(t,cls=''){return '<span class="badge '+cls+'">'+esc(t)+'</span>';}
function ruleState(r){return !r.available?badge('状态未知','quiet'):r.active?badge('需处理','bad'):r.bad?badge('正常'):badge(r.state);}
function deviceStatus(device){
 const rules=data.rules.filter(r=>r.device===device.id);
 if(rules.some(r=>r.active))return badge('需处理','bad');
 if(device.status==='offline')return badge('离线','quiet');
 if(device.status==='online')return badge('在线');
 if(device.status==='inventory')return badge('已发现 · 暂无状态','quiet');
 return badge('状态未知','quiet');
}
const device=id=>data.devices.find(d=>d.id===Number(id));
const deviceBrand=d=>d.source==='roborock'?'石头':d.brand;
const rulesFor=d=>data.rules.filter(r=>r.device===d.id);
const deviceDataStale=()=>refreshFailed||Boolean(data.bridge?.error||data.sync?.error);
const currentSummary=(d,rules)=>deviceDataStale()?{text:'状态暂不可确认',tone:'muted'}:deviceSummary(d,rules);
function summaryText(summary){
 return '<span class="device-summary device-summary-'+esc(summary.tone)+'">'+esc(summary.text)+'</span>';
}
function deviceCard(d){
 return '<button type="button" class="card row device-list-card" data-device="'+d.id+'">'+picture(d)+'<span class="device-card-info"><span class="brand">'+esc(deviceBrand(d))+'</span><strong>'+esc(d.name)+'</strong><span class="sub">'+esc([d.home,d.area,d.model].filter(Boolean).join(' · '))+'</span>'+summaryText(currentSummary(d,rulesFor(d)))+'</span></button>';
}
function visibilityButton(d){
 return '<button data-visibility="'+d.id+'" data-hidden="'+!d.hidden+'">'+(d.hidden?'恢复显示':'隐藏设备')+'</button>';
}
function hiddenDevices(){
 const rows=data.devices.filter(d=>d.hidden);
 const open=app.querySelector('.hidden-devices')?.open?' open':'';
 return '<details class="hidden-devices"'+open+'><summary>隐藏设备 · '+rows.length+' 台</summary>'+
 (rows.length?rows.map(d=>'<div class="row hidden-device">'+deviceCard(d)+visibilityButton(d)+'</div>').join(''):'<p class="sub">暂无隐藏设备。</p>')+'</details>';
}
function alertSummary(rule){
 if(!rule.battery)return rule.available?'请检查设备':'上次异常仍未确认恢复';
 if(!rule.available)return '电量暂不可读取，复提醒已暂停';
 const {value,charging}=rule.battery;
 const level=typeof value==='number'?'当前电量 '+value+'%':'设备报告低电量';
 return charging?level+' · 充电中，复提醒已暂停':level;
}
function alertDetails(r,summary){
 const levelShown=r.available&&typeof r.battery?.value==='number'&&summary.text.includes(r.battery.value+'%');
 const message=levelShown?(r.battery.charging?'充电中，复提醒已暂停':''):alertSummary(r);
 const labelShown=summary.text.includes(r.label);
 const messageShown=summary.text.includes(message)||labelShown&&r.available&&!r.battery;
 if(labelShown&&messageShown)return '';
 return '<span class="overview-alert">'+
   (labelShown?'':'<strong>'+esc(r.label)+'</strong>')+
   (messageShown?'':'<span>'+esc(message)+'</span>')+'</span>';
}
function overviewGroup(rows,kind,title){
 if(!rows.length)return '';
 return '<section class="overview-group '+kind+'" aria-labelledby="overview-'+kind+'">'+
 '<div class="row between overview-group-header"><h3 id="overview-'+kind+'">'+title+'</h3><span>'+rows.length+' 台</span></div>'+
 '<div class="overview-device-grid">'+rows.map(({d,summary,active})=>
   '<button type="button" class="card overview-device" data-device="'+d.id+'">'+
   picture(d)+'<strong>'+esc(d.name)+'</strong>'+summaryText(summary)+
   active.map(r=>alertDetails(r,summary)).join('')+
   '</button>').join('')+'</div></section>';
}
function overview(){
 const attention=[],running=[];
 const stale=deviceDataStale();
 for(const d of data.devices){
   const rules=rulesFor(d),active=rules.filter(r=>r.active);
   if(d.hidden&&!active.length)continue;
   const summary=currentSummary(d,rules);
   const entry={d,summary,active};
   if(active.length||summary.attention)attention.push(entry);
   else if(summary.working)running.push(entry);
 }
 const status=stale?'状态暂不可确认':!data.devices.length?'尚未连接设备':
   attention.length?attention.length+' 台待处理':running.length?running.length+' 台工作中':'暂无待处理';
 return '<div class="dashboard"><section class="hero"><strong>家庭设备监控</strong><h1>'+status+'</h1><small>'+data.devices.length+' 台设备 · '+data.rules.length+' 项监控'+(attention.length?' · '+running.length+' 台工作中':'')+'</small></section>'+
 '<section class="attention">'+
 (!data.devices.length?'<div class="card"><h3>连接你的品牌账号</h3><p class="info">在 Home Assistant 授权一次，设备和支持的告警会自动同步到这个家庭账号。</p><button data-tab="设置" data-brands>连接品牌</button></div>':'')+
 '<h2>需要关注</h2>'+overviewGroup(attention,'warn','需要处理')+overviewGroup(running,'run','正在工作')+
 (!attention.length&&!running.length?'<div class="card overview-empty">'+(stale?'暂时无法确认设备异常和运行状态。':
   data.devices.length?'暂无异常或需要关注的运行任务':'连接并同步设备后，异常和运行任务将在这里显示。')+'</div>':'')+
 '</section><section class="recent"><div class="row between"><h2>最近动态</h2><button class="link" data-tab="记录">全部记录</button></div>'+historyRows(data.events.slice(0,3))+'</section></div>';
}
function historyRows(rows){
 const labels={alarm:'异常',offline:'连接中断',recovery:'恢复',reminder:'复提醒',task_end:'作业结束'};
 return rows.length?rows.map(e=>'<article class="card">'+
   badge(labels[e.kind]||'记录',['alarm','offline','reminder'].includes(e.kind)?'bad':'')+
   '<h3>'+esc(e.title)+'</h3><div>'+esc(e.message)+'</div><small>'+when(e.time)+'</small></article>').join(''):'<div class="card">暂无记录</div>';
}
function picture(d){return '<img src="assets/'+deviceThumbnail(d)+'" alt="">';}
function brandAuthorization(){
 const status=new Map((data.sources||[]).map(s=>[s.id,s]));
 return '<section aria-labelledby="brand-authorization"><h2 id="brand-authorization" tabindex="-1">品牌授权</h2>'+
 '<p class="info">在 Home Assistant 添加对应集成并完成授权，返回栖家同步设备。</p><div class="brands">'+sourceInfo.map(s=>{
   const row=status.get(s.id),count=data.devices.filter(d=>d.source===s.id).length;
   const connection=row?.state==='connected'?'已连接 · '+count+' 台':row?.state==='unavailable'?'授权或集成待检查':'待连接';
   const cloud=s.id==='xiaomi_home'&&row?.state==='connected'
     ?'<div class="sub">'+(row.inventory==='complete'?'米家云端清单已同步':row.inventory==='stale'?'云端清单暂时无法刷新':'当前显示 Xiaomi Home 集成已发现的设备')+'</div>':'';
   return '<section class="card brand-card"><div class="row"><img src="assets/'+s.icon+'" alt=""><div><h3>'+s.name+'</h3><div class="sub">'+connection+'</div>'+cloud+'</div></div><button data-authorize="'+s.id+'">'+(row?.state==='connected'?'管理授权':'连接 '+s.name)+'</button></section>';
 }).join('')+'</div></section>';
}
const optionNames={off:'关闭',on:'开启',auto:'自动',heat:'制热',cool:'制冷',heat_cool:'冷暖自动',
 dry:'除湿',fan_only:'送风',low:'低',medium:'中',high:'高',silent:'静音',sleep:'睡眠',eco:'节能'};
function controlEditor(device,group,operation,enabled,buttonClass=''){
 const attrs=' data-control="'+esc(operation.key)+'" data-control-entity="'+esc(group.entity)+'" data-target="'+device.id+'"'+
   (operation.confirm?' data-control-confirm="'+esc(operation.confirm)+'"':'');
 const disabled=enabled?'':' disabled';
 if(operation.kind==='power'){
   const supported=operation.value?operation.canTurnOff:operation.canTurnOn;
   return '<div class="control-row row between"><strong>'+esc(operation.label)+'</strong><button class="power-control" type="button"'+attrs+
     ' data-value="'+!operation.value+'" aria-pressed="'+operation.value+'"'+(supported?disabled:' disabled')+'>'+
     (supported&&group.available&&!refreshFailed?(operation.value?'关闭':'开启'):'不可用')+'</button></div>';
 }
 if(operation.kind==='action'){
   return '<button type="button"'+(buttonClass?' class="'+buttonClass+'"':'')+attrs+disabled+'>'+esc(operation.label)+'</button>';
 }
 const id='control-'+group.entity+'-'+operation.key;
 let input;
 if(operation.kind==='choice'){
   const choices=operation.choices;
   input='<select id="'+esc(id)+'" name="value" required'+disabled+'>'+
     (!choices.includes(operation.value)?'<option value="" selected disabled>选择'+esc(operation.label)+'</option>':'')+
     choices.map(option=>'<option value="'+esc(option)+'"'+(option===operation.value?' selected':'')+'>'+
       esc(operation.choiceLabels&&Object.hasOwn(operation.choiceLabels,option)?operation.choiceLabels[option]:
         Object.hasOwn(optionNames,option)?optionNames[option]:option)+'</option>').join('')+'</select>';
 }else if(operation.kind==='time'){
   input='<input id="'+esc(id)+'" name="value" type="time" step="1" required value="'+esc(operation.value||'')+'"'+disabled+'>';
 }else{
   const {min,max,step,unit,value}=operation;
   const valid=Number.isFinite(value)&&value>=min&&value<=max;
   input='<input id="'+esc(id)+'" name="value" type="number" inputmode="decimal" required min="'+min+'" max="'+max+
     '" step="'+step+'" value="'+(valid?value:'')+'" placeholder="'+min+'–'+max+'"'+disabled+'>';
   if(unit)input='<div class="row"><span class="control-number">'+input+'</span><span class="sub">'+esc(unit)+'</span></div>';
 }
 return '<form class="control-editor"'+attrs+'><label for="'+esc(id)+'">'+esc(operation.label)+'</label>'+
   '<div class="row control-fields">'+input+'<button type="submit"'+disabled+'>应用</button></div></form>';
}
function deviceControls(current){
 if(current.source!=='xiaomi_home')return '';
 const groups=current.controls||[];
 if(!groups.length)return '<h2>控制</h2><div class="card">Home Assistant 暂未提供此设备的可用控制项。</div>';
 return '<h2>控制</h2>'+(controlPending?'<p class="sub" role="status">正在发送指令并读取设备状态…</p>':'')+
   groups.map(group=>{
     const enabled=group.available&&!refreshFailed&&!controlPending&&!working;
     const actions=group.operations.filter(op=>op.kind==='action');
     const fields=group.operations.filter(op=>op.kind!=='action');
     return '<section class="card control-card"><div class="row between"><h3>'+esc(group.name)+'</h3>'+
       (!group.available||refreshFailed?badge('状态未知','quiet'):'')+'</div>'+
       fields.map(op=>controlEditor(current,group,op,enabled)).join('')+
       (actions.length?'<div class="actions">'+actions.map(op=>controlEditor(current,group,op,enabled)).join('')+'</div>':'')+
       '</section>';
   }).join('');
}
function devicesView(open,openHome){
 const current=device(detail);
 if(current){
   if(typeof xiaomiUsageDevice!=='undefined'&&detail===xiaomiUsageDevice&&current.xiaomi?.kind==='plug')
     return '<div class="row home-device-toolbar"><button type="button" data-back>返回插座</button></div>'+xiaomiPlugUsageView(current);
   const branded=current.source==='xiaomi_home'||current.neakasa;
   const player=current.petkit&&petPage==='player';
   const canRename=typeof current.originalName==='string'&&(!current.petkit||petPage==='device');
   const tools=player?'':'<div class="row device-toolbar-actions">'+
     (canRename?'<button type="button" data-device-name="'+current.id+'" aria-haspopup="dialog">重命名</button>':'')+
     '<button data-sync>立即同步</button></div>';
   const toolbar='<div class="row between device-toolbar'+(current.roborock||current.petkit?' roborock-toolbar':branded?' home-device-toolbar':'')+'">'+
     '<button data-back>'+(player?'返回相册':current.petkit&&petPage==='album'?'返回喂食器':overviewReturn?'返回总览':'返回设备')+'</button>'+tools+'</div>';
   const rs=rulesFor(current);
   const summary=overviewReturn&&(!current.petkit||petPage==='device')?currentSummary(current,rs):null;
   const context=summary&&(summary.attention||rs.some(r=>r.active))?'<div class="card overview-detail-summary">'+summaryText(summary)+
     rs.filter(r=>r.active).map(r=>alertDetails(r,summary)).join('')+'</div>':'';
   const visibility='<div class="actions device-visibility">'+visibilityButton(current)+'</div>';
   if(current.roborock)return toolbar+context+roborockDetails(current,open)+visibility;
   if(current.petkit)return toolbar+context+petkitDetails(current)+(player?'':visibility);
   if(branded)return toolbar+context+homeDeviceDetails(current,openHome)+visibility;
   return toolbar+context+'<section class="card"><div class="row">'+picture(current)+'<div><small>'+esc(deviceBrand(current))+'</small><h2>'+esc(current.name)+'</h2><div class="sub">'+esc([current.home,current.area,current.model].filter(Boolean).join(' · '))+'</div>'+deviceStatus(current)+'</div></div></section>'+
   visibility+
   deviceControls(current)+
   (data.bridge?.last_ok?'<p class="sub">状态读取 '+when(data.bridge.last_ok)+'</p>':'')+
   '<h2>状态</h2>'+(current.readings?.length?'<div class="card">'+current.readings.map(r=>'<div class="line row between"><span>'+esc(r.name)+'</span>'+badge(r.available?r.value:'未知',r.available?'':'quiet')+'</div>').join('')+'</div>':'<div class="card">当前接口没有提供可读取的设备状态。</div>')+
   '<h2>告警</h2><div class="card">'+(rs.length?rs.map(r=>'<div class="line row between"><strong>'+esc(r.label)+'</strong>'+ruleState(r)+'</div>').join(''):'当前接口未提供栖家已支持的告警信号。')+'</div>';
 }
 const categories=deviceCategories.filter(category=>data.devices.some(d=>category.sources.includes(d.source)));
 const selected=categories.find(category=>category.id===filter);
 if(!selected)filter='';
 const rows=data.devices.filter(d=>!d.hidden&&(!selected||selected.sources.includes(d.source)));
 const filters=[{id:'',name:'全部'},...categories].map(({id,name})=>
   '<button data-filter="'+id+'" aria-pressed="'+(filter===id)+'" class="'+(filter===id?'primary':'')+'">'+name+'</button>').join('');
 return '<div class="device-list-header"><div class="row between"><h1>家庭设备</h1><button data-sync>立即同步</button></div>'+
 (data.sync?.at?'<p class="sub">最近同步 '+when(data.sync.at)+'</p>':'')+
 '<h2>设备列表</h2><div class="filters" role="group" aria-label="设备分类">'+filters+'</div></div>'+
 (rows.length?'<div class="grid">'+rows.map(deviceCard).join('')+'</div>':
   data.devices.length?'<div class="card">当前没有可显示的设备。</div>':
   '<div class="card"><p>完成品牌授权并同步后，设备将显示在这里。</p><button data-tab="设置" data-brands>前往品牌授权</button></div>')+
 hiddenDevices();
}
function openDeviceName(id){
 if(deviceNameDialog||working||controlPending)return;
 const current=device(id);
 if(typeof current?.originalName!=='string')return;
 const dialog=document.createElement('dialog');
 dialog.className='device-name-dialog';
 dialog.setAttribute('aria-labelledby','device-name-title');
 dialog.innerHTML='<h2 id="device-name-title">设备重命名</h2><form><fieldset>'+
   '<label for="device-name-input">设备名称</label><input id="device-name-input" type="text" maxlength="40" autocomplete="off" required autofocus aria-describedby="device-name-hint">'+
   '<p class="sub" id="device-name-hint">已授权给语音助手的设备可以用新名称下达指令。</p>'+
   '<p class="sub">原名 · '+esc(current.originalName)+'</p><div class="actions">'+
   '<button type="button" data-cancel-name>取消</button>'+
   (current.customName?'<button type="button" data-reset-name>恢复原名</button>':'')+
   '<button type="submit" class="primary">保存</button></div></fieldset><p role="status" class="info" data-name-message></p></form>';
 const form=dialog.querySelector('form'),input=dialog.querySelector('input');
 input.value=current.name.length<=input.maxLength?current.name:'';
 dialog.addEventListener('cancel',event=>{event.preventDefault();closeDeviceName();});
 dialog.querySelector('[data-cancel-name]').addEventListener('click',()=>closeDeviceName());
 dialog.querySelector('[data-reset-name]')?.addEventListener('click',()=>void saveDeviceName(dialog,current.id,''));
 form.addEventListener('submit',event=>{
   event.preventDefault();event.stopPropagation();
   const name=input.value.trim();
   if(name)void saveDeviceName(dialog,current.id,name);
   else{deviceNameMessage(dialog,'请输入设备名称。',true);input.focus();}
 });
 dialog.dataset.device=String(current.id);
 deviceNameDialog=dialog;
 document.body.append(dialog);
 dialog.showModal();
 input.select();
}
function closeDeviceName(restoreFocus=true){
 const dialog=deviceNameDialog;
 if(!dialog)return false;
 if(restoreFocus&&dialog.querySelector('fieldset').disabled)return true;
 dialog.close();dialog.remove();deviceNameDialog=null;
 if(restoreFocus)app.querySelector('[data-device-name="'+dialog.dataset.device+'"]')?.focus({preventScroll:true});
 return true;
}
function deviceNameMessage(dialog,text,error=false){
 const message=dialog.querySelector('[data-name-message]');
 message.classList.toggle('error',error);
 message.textContent=text;
}
async function saveDeviceName(dialog,id,name){
 const fields=dialog.querySelector('fieldset');
 if(fields.disabled)return;
 fields.disabled=true;deviceNameMessage(dialog,'正在保存…');
 try{
   const {name:displayName,originalName,customName}=await api('device-name',{device:id,name});
   if(dialog!==deviceNameDialog)return;
   data={...data,devices:data.devices.map(item=>item.id===id?{...item,name:displayName,originalName,customName}:item)};
   fields.disabled=false;
   draw();closeDeviceName();
   toast(name?'设备名称已保存':'已恢复原名');
 }catch(error){
   if(dialog===deviceNameDialog){
     fields.disabled=false;
     deviceNameMessage(dialog,error.message,true);
     dialog.querySelector('input').focus();
   }
 }
}
function settings(){
 const b=data.bridge;
 return '<div class="settings-layout"><div><h1>家庭设置</h1><div class="card"><strong>当前账号 · '+esc(session)+'</strong><div class="sub">同一家庭账号的设备、授权和记录由家庭服务器统一管理。</div></div>'+
 (native?.updateInfo?'<section class="card" id="app-update"><h3>应用更新</h3><div class="sub" data-update-version></div><p class="info" role="status"></p><button data-update>检查更新</button></section>':'')+
 '<section class="card" data-alert-email aria-label="设备告警邮件"></section>'+
 '<section class="card row between"><h3>语音助手</h3><button type="button" data-open-voice-settings aria-haspopup="dialog" aria-label="语音助手设置">设置</button></section>'+
 (native?'<section class="card"><h3>手机通知</h3><p class="info">'+esc(native.pushStatus())+'</p><div class="pushrow"><button data-push>开启接收</button><button data-stop>暂停接收</button><button data-test>测试通知</button></div></section>':'')+
 '</div><div class="settings-sources">'+brandAuthorization()+
 (b?.url==='http://supervisor/core'?'<div class="card"><strong>Home Assistant</strong><div class="sub">使用 HAOS 内置连接 · 最近读取 '+when(b.last_ok)+'</div></div>':
 '<details '+(!b?'open':'')+'><summary>Home Assistant 数据源 · '+(b?(b.error?'连接异常':'已配置'):'待配置')+'</summary><form id="bridge"><label for="url">Home Assistant 地址</label><input id="url" type="url" required value="'+esc(b?.url||'')+'"><label for="hatoken">长期访问令牌</label><input id="hatoken" type="password" required autocomplete="off"><button class="primary">验证并保存</button></form></details>')+
 '</div><div class="settings-about"><section class="card"><h3>关于栖家</h3><div class="sub">项目版本 '+appVersion+'</div></section>'+
 '<div class="actions"><button data-logout>退出登录</button></div></div></div>';
}
function openVoiceSettings(openReview=false){
 if(!app.querySelector('[data-open-voice-settings]')||voiceSettingsDialog)return;
 const dialog=document.createElement('dialog');
 dialog.className='voice-settings';
 dialog.setAttribute('aria-labelledby','voice-settings-title');
 dialog.innerHTML='<div class="row between voice-settings-header"><h2 id="voice-settings-title">语音助手设置</h2>'+
   '<button type="button" data-close-voice-settings autofocus>返回</button></div>'+
   '<div class="voice-settings-body"><div data-voice-settings-content></div><div class="voice-learning" data-voice-learning></div></div>';
 dialog.addEventListener('cancel',event=>{event.preventDefault();closeVoiceSettings();});
 voiceSettingsDialog=dialog;
 document.body.append(dialog);
 dialog.showModal();
 if(!voiceSettingsPending){voiceSettings=null;void loadVoiceSettings();}
 else renderVoiceSettings();
 const learning=dialog.querySelector('[data-voice-learning]');
 if(openReview)learning.dataset.openVoiceReview='true';
 initVoiceLearning(learning);
}
function closeVoiceSettings(restoreFocus=true){
 if(!voiceSettingsDialog)return false;
 voiceSettingsDialog.close();
 voiceSettingsDialog.remove();
 voiceSettingsDialog=null;
 if(restoreFocus)app.querySelector('[data-open-voice-settings]')?.focus({preventScroll:true});
 return true;
}
function renderVoiceSettings(){
 const section=voiceSettingsDialog?.querySelector('[data-voice-settings-content]');
 if(!section)return;
 if(!voiceSettings){
   section.innerHTML='<p class="info" role="status">'+esc(voiceSettingsError||'正在读取语音设置…')+'</p>'+
     (voiceSettingsError?'<button type="button" data-voice-settings-retry>重试</button>':'');
   return;
 }
 const selected=new Set(voiceSettings.devices),devices=voiceSettings.candidates;
 const choices=devices.map(item=>{
   const subtitle=[item.area,item.brand,item.summary].filter(Boolean).join(' · ');
   return '<label class="voice-choice"><input type="checkbox" name="device" value="'+esc(item.id)+'"'+(selected.has(item.id)?' checked':'')+'>'+
     '<span><strong>'+esc(item.name)+'</strong>'+(subtitle?'<span class="sub">'+esc(subtitle)+'</span>':'')+'</span></label>';
 }).join('');
 section.innerHTML='<form data-voice-settings-form><fieldset class="voice-config"'+(voiceSettingsPending?' disabled':'')+'>'+
   '<label for="voice-api-key">DeepSeek API Key</label><input id="voice-api-key" name="apiKey" type="password" maxlength="256" autocomplete="off" spellcheck="false" aria-describedby="voice-key-status">'+
   '<p class="sub" id="voice-key-status">'+(voiceSettings.configured?'已保存 Key。留空可保留现有 Key。':'可选，用于补充无法直接匹配的指令。')+'</p>'+
   (Number.isInteger(voiceSettings.habits)?'<p class="sub">冷热、潮湿或噪声等需求首次确认后，栖家会记住成功的调节方式。已记住 '+voiceSettings.habits+' 项。</p>'+
     (voiceSettings.habits?'<button type="button" data-reset-habits>清除调节习惯</button>':''):'')+
   '<fieldset class="voice-device-list"><legend>允许语音控制的设备</legend>'+
     (choices||'<p class="sub">还没有支持语音控制的设备。请先同步设备。</p>')+'</fieldset>'+
   '<div class="actions"><button type="submit" class="primary">保存语音设置</button>'+
     (voiceSettings.configured?'<button type="button" data-voice-key-remove>移除 Key</button>':'')+'</div></fieldset>'+
   '<p class="info" role="status" data-voice-settings-message hidden></p></form>';
}
async function loadVoiceSettings(){
 if(voiceSettingsPending)return;
 const request=++voiceSettingsRequest;
 voiceSettingsPending=true;voiceSettingsError='';renderVoiceSettings();
 try{
   const next=await api('voice/settings');
   if(request===voiceSettingsRequest)voiceSettings=next;
 }catch(error){if(request===voiceSettingsRequest)voiceSettingsError=error.message;}
 if(request===voiceSettingsRequest){voiceSettingsPending=false;renderVoiceSettings();}
}
function voiceSettingsMessage(form, text){
 const status=form?.querySelector('[data-voice-settings-message]');
 if(status){status.textContent=text;status.hidden=!text;}
}
async function saveVoiceSettings(form, removeKey=false){
 if(voiceSettingsPending)return;
 const fields=new FormData(form),devices=fields.getAll('device').map(Number);
 const key=form.elements.apiKey.value.trim(),payload={devices};
 if(removeKey)payload.apiKey=null;
 else if(key)payload.apiKey=key;
 form.elements.apiKey.value='';
 const request=++voiceSettingsRequest;
 voiceSettingsPending=true;form.querySelector('fieldset').disabled=true;
 voiceSettingsMessage(form,'正在保存…');
 try{
   const next=await api('voice/settings',payload);
   if(request!==voiceSettingsRequest)return;
   voiceSettings=next;voiceSettingsPending=false;renderVoiceSettings();
   voiceSettingsMessage(voiceSettingsDialog?.querySelector('[data-voice-settings-form]'),removeKey?'已移除 DeepSeek Key。':'已保存语音设置。');
 }catch(error){
   if(request!==voiceSettingsRequest)return;
   voiceSettingsPending=false;
   const current=voiceSettingsDialog?.querySelector('[data-voice-settings-form]');
   if(current){current.querySelector('fieldset').disabled=false;voiceSettingsMessage(current,error.message);}
 }
}
function resetHomeLayout(){
 homeLayout?.dispose();homeLayout=null;
 document.body.classList?.remove('has-layout');
}
function openHomeLayout(editing){
 if(!session||!data)return;
 tab='总览';detail=0;overviewReturn=null;resetPetkitDetail();draw();
 if(homeLayout)homeLayout.show(editing);
 else toast('请先连接设备并同步家庭服务。');
 window.scrollTo(0,0);
}
function openDeviceFromOverview(id){
 if(!device(id))return;
 overviewReturn={id,scroll:window.scrollY||0};detail=id;
 tab='设备';resetPetkitDetail();draw();window.scrollTo(0,0);
}
function drawHomeLayout(){
 if(tab!=='总览'){
   document.body.classList?.remove('has-layout');
   return false;
 }
 if(layoutStyleFailed||!data.layout||!data.devices.length||!app.attachShadow||!globalThis.NestScene){
   resetHomeLayout();return false;
 }
 const stale=deviceDataStale();
 let host;
 try{
   if(homeLayout&&!homeLayout.update(data,stale))resetHomeLayout();
   document.body.classList.add('has-layout');
   // Keep the shadow stylesheet and canvas connected across tab changes.
   if(app.firstChild)app.replaceChildren();
   if(!homeLayout){
     host=document.createElement('section');
     host.className='home-layout';
     host.hidden=true;
     app.before(host);
     homeLayout=NestHome.mount(host,data,stale,{
       styleError(){
         if(homeLayout?.host!==host)return;
         layoutStyleFailed=true;
         resetHomeLayout();draw();
       },
       open:openDeviceFromOverview,
       tab:name=>nav.querySelector('[data-tab="'+name+'"]').click(),
       voice:openVoiceConversation,refresh:refreshVisible,
       save:changes=>api('home-layout',changes),
     });
   }
   return true;
 }catch(error){
   host?.remove();
   resetHomeLayout();
   console.warn('无法显示户型，保留设备状态。',error.name);
   return false;
 }
}
function draw(){if(!session)return loginPage();navBar();if(!data)return;
 const errors=[data.bridge?.error,data.sync?.error,refreshFailed?'家庭服务刷新失败，当前显示上次数据。':''];
 const current=tab==='设备'&&device(detail);
 const wasFocused=document.activeElement;
 const open=current?.roborock?new Set(Array.from(app.querySelectorAll('[data-roborock-panel][open]'),node=>node.dataset.roborockPanel)):null;
 const openHome=new Set(Array.from(app.querySelectorAll('[data-home-device-panel][open]'),node=>node.dataset.homeDevicePanel));
 const previousPet=app.querySelector('.pet-detail');
 const previousEmail=tab==='设置'&&app.querySelector('[data-alert-email]');
 const openPet=current?.petkit&&Number(previousPet?.dataset.forDevice)===current.id?
   new Set(Array.from(previousPet.querySelectorAll('[data-pet-panel][open]'),node=>node.dataset.petPanel)):null;
 if(typeof petkitLive!=='undefined')petkitLive.detach();
 if(drawHomeLayout()){
   showVoiceControls(true);
   updateRoborockMap(null);
   return;
 }
 app.innerHTML=errors.filter(Boolean).map(e=>'<p class="error">'+esc(e)+'</p>').join('')+
  (tab==='总览'?overview():tab==='设备'?devicesView(open,openHome):tab==='记录'?'<h1>设备记录</h1><div class="history">'+historyRows(data.events)+'</div>':settings());
 showVoiceControls(tab==='总览');
 if(tab==='设置'){
   window.nestUpdateChanged();
   const card=app.querySelector('[data-alert-email]');
   if(previousEmail)card.replaceWith(previousEmail);
   else void loadAlertEmail(card);
 }
 updateRoborockMap(current);
 if(typeof petkitLive!=='undefined')petkitLive.mount(app.querySelector('[data-petkit-live-slot]'),current?.id);
 if(current?.petkit){
   const panel=app.querySelector('.pet-detail');
   if(panel)panel.dataset.forDevice=current.id;
   for(const item of panel?.querySelectorAll('[data-pet-panel]')||[])if(openPet?.has(item.dataset.petPanel))item.open=true;
   petContentReady(current);
 }
 if(current?.roborock&&wasFocused?.dataset.control){
   const next=Array.from(app.querySelectorAll('.roborock-detail button[data-control]')).find(button=>
     !button.disabled&&button.dataset.target===wasFocused.dataset.target&&button.dataset.control===wasFocused.dataset.control&&
     button.dataset.controlEntity===wasFocused.dataset.controlEntity);
   next?.focus({preventScroll:true});
 }
 if(current?.source==='xiaomi_home'&&wasFocused?.dataset?.control&&current.id===Number(wasFocused.dataset.target)){
   const next=Array.from(app.querySelectorAll('button[data-control]')).find(button=>
     !button.disabled&&['target','control','controlEntity','xiaomiValue','xiaomiAdjust'].every(key=>
       button.dataset[key]===wasFocused.dataset[key]));
   next?.focus({preventScroll:true});
 }
}
function leaveDevice(){
 const origin=overviewReturn;
 overviewReturn=null;
 if(typeof resetXiaomiDevice==='function')resetXiaomiDevice();
 detail=0;
 resetPetkitDetail();
 if(origin)tab='总览';
 draw();
 if(origin){
   homeLayout?.focusDevice(origin.id);
   app.querySelector('[data-device="'+origin.id+'"]')?.focus({preventScroll:true});
   window.scrollTo(0,origin.scroll);
 }
}
const editingControl=()=>homeLayout?.editing||deviceNameDialog||editingPetkit()||
 (typeof xiaomiAdjustment!=='undefined'&&(xiaomiAdjustment||xiaomiPowerDialog))||
 document.activeElement?.matches('.control-editor input, .control-editor select');
async function refresh(automatic=false){
 const before=session,previous=data;
 const next=await api('home');
 if(!before||before!==session||data!==previous||automatic&&(working||controlPending||editingControl()))return;
 lastRefresh=Date.now();
 const changed=refreshFailed||JSON.stringify(previous)!==JSON.stringify(next);
 refreshFailed=false;data=next;
 if(!automatic||changed)draw();
}
async function refreshVisible(){
 if(!session||document.hidden||tab==='设置'||working||controlPending||autoRefreshing||editingControl())return;
 autoRefreshing=true;
 try{await refresh(true);}catch{
   if(session&&data&&!refreshFailed&&!working&&!controlPending){refreshFailed=true;if(!editingControl())draw();}
 }finally{autoRefreshing=false;}
}
async function sendControl(element,value,confirmed=false){
 if(working||controlPending||refreshFailed)return;
 if(element.dataset.controlConfirm&&!confirm(element.dataset.controlConfirm))return;
 if(typeof clearXiaomiAdjustment==='function')clearXiaomiAdjustment();
 const before=session;
 const {target,control,controlEntity,xiaomiRemote}=element.dataset;
 controlPending=true;draw();
 try{
   const result=await api('control',{device:Number(target),entity:controlEntity,control,value,...(confirmed&&{confirmed})});
   if(before!==session)return;
   data=result.home;lastRefresh=Date.now();refreshFailed=false;
   if(xiaomiRemote&&detail===Number(target))
     xiaomiRemoteResult={device:Number(target),text:'已发送「'+xiaomiRemote+'」· 电视状态不回传'};
   toast(result.confirmed?'设备状态已更新':result.acceptedOnly?'指令已送达 Home Assistant，设备未回传执行结果':'指令已送达 Home Assistant，等待设备状态更新');
 }catch(error){
   if(before===session){
     if(xiaomiRemote&&detail===Number(target))xiaomiRemoteResult={device:Number(target),text:error.message};
     failure(error);
   }
 }
 finally{
   controlPending=false;
   if(before===session){
     draw();
     if(confirmed&&detail===Number(target))app.querySelector('[data-xiaomi-plug-power="'+target+'"]')?.focus({preventScroll:true});
   }
 }
}
async function changeDeviceVisibility(button){
 if(working||controlPending)return;
 const before=session,device=Number(button.dataset.visibility),hidden=button.dataset.hidden==='true';
 working=true;button.disabled=true;
 let next;
 try{next=await api('device-visibility',{device,hidden});}
 finally{working=false;button.disabled=false;}
 if(before!==session)return;
 data=next;lastRefresh=Date.now();refreshFailed=false;
 if(hidden&&detail===device)leaveDevice();
 else draw();
 toast(hidden?'已移到隐藏设备':'已恢复显示');
}
function failure(e){const node=document.querySelector('#error');if(node){node.className='error';node.textContent=e.message;}else toast(e.message);}
function value(id){return document.getElementById(id).value;}
function authorize(id){
  const brand=sourceInfo.find(s=>s.id===id);if(!brand)return;
  if(!data.bridge)return toast('请先在设置中连接 Home Assistant。');
  const base=new URL(data.haUi||(native?native.address():location.origin));
  if(!data.haUi){base.port='';base.pathname='/';}
  const url=new URL('/config/integrations/dashboard/add?domain='+brand.id,base);
  if(native){
    native.openIntegration(brand.id,data.haUi||'');
  }else window.open(url.href,'_blank','noopener,noreferrer');
}
document.addEventListener('submit',async e=>{
 e.preventDefault();
 if(e.target.matches('[data-voice-settings-form]'))return saveVoiceSettings(e.target);
 if(e.target.matches('form[data-pet-form]'))return petHandleForm(e.target);
 if(e.target.matches('form[data-control]')){
   const field=e.target.elements.namedItem('value');
   return sendControl(e.target,['number','range'].includes(field.type)?field.valueAsNumber:field.value);
 }
 if(working||controlPending)return;working=true;const btn=e.target.querySelector('button');btn.disabled=true;
 try{
  if(e.target.id==='login'){
    const name=value('name').trim(),payload={name,password:value('pass')};
    if(native){
      payload.server=value('server').trim();
      if(payload.server.startsWith('http:')&&!confirm('此连接使用 HTTP。在可信家庭局域网内继续？'))return;
    }
    const r=await api('login',payload);session=name;
    if(!native){sessionStorage.setItem('nest.token',r.token);sessionStorage.setItem('nest.name',name);}
    await loadHome();return;
  }
  if(e.target.id==='bridge'){await api('bridge',{url:value('url').trim(),token:value('hatoken').trim()});toast('已保存数据源');}
  await refresh();
 }catch(error){failure(error);}finally{working=false;btn.disabled=false;}
});
document.addEventListener('input',e=>{
 if(!e.target.matches?.('[data-xiaomi-range]'))return;
 const output=e.target.form?.querySelector('output');
 if(output)output.value=e.target.value+' %';
});
document.addEventListener('change',e=>{
 if(e.target.matches?.('[data-xiaomi-range]')&&e.target.form)void sendControl(e.target.form,e.target.valueAsNumber);
});
document.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b||b.type==='submit'&&b.closest('form'))return;
 try{
  if(b.hasAttribute('data-open-voice-conversation'))return openVoiceConversation();
  if(b.hasAttribute('data-open-voice-settings'))return openVoiceSettings();
  if(b.hasAttribute('data-close-voice-settings'))return closeVoiceSettings();
  if(b.hasAttribute('data-voice-settings-retry'))return await loadVoiceSettings();
  if(b.hasAttribute('data-reset-habits')){
    if(!confirm('清除当前账号的所有调节习惯？下次将重新询问，已学说法和加餐规则会保留。'))return;
    const form=b.closest('form');
    try{
      await api('voice/habits/reset',{});
      if(form.isConnected){voiceSettings.habits=0;b.previousElementSibling.textContent='已清除调节习惯，下次将重新询问。';b.remove();}
    }catch(error){voiceSettingsMessage(form,error.message);}
    return;
  }
  if(b.hasAttribute('data-voice-key-remove')){
    if(confirm('移除 DeepSeek API Key？已匹配的本地指令仍可使用。'))await saveVoiceSettings(b.closest('form'),true);
    return;
  }
  if(b.dataset.pet)return await petHandleClick(b);
  if(b.dataset.washerOlder)return await loadOlderWasherHistory(Number(b.dataset.washerOlder));
  if(b.dataset.xiaomiPlugPower)return openXiaomiPower(Number(b.dataset.xiaomiPlugPower));
  if(b.dataset.xiaomiUsage){
    xiaomiUsageDevice=Number(b.dataset.xiaomiUsage);draw();
    app.querySelector('[data-back]')?.focus({preventScroll:true});window.scrollTo(0,0);return;
  }
  if(b.hasAttribute('data-xiaomi-adjust'))return queueXiaomiAdjustment(b);
  if(b.hasAttribute('data-control'))return await sendControl(b,b.hasAttribute('data-xiaomi-value')?JSON.parse(b.dataset.xiaomiValue):
    b.hasAttribute('data-value')?b.dataset.value==='true':undefined);
  if(b.dataset.tab){
    if(b.dataset.tab==='总览'&&tab==='总览'&&homeLayout){
      homeLayout.show(false);window.scrollTo(0,0);return;
    }
    if(typeof resetXiaomiDevice==='function')resetXiaomiDevice();
    tab=b.dataset.tab;detail=0;overviewReturn=null;resetPetkitDetail();draw();
    const heading=b.hasAttribute('data-brands')&&document.getElementById('brand-authorization');
    if(heading){heading.focus({preventScroll:true});heading.scrollIntoView();}
    else window.scrollTo(0,0);
    return;
  }
  if(b.dataset.device){
    if(typeof resetXiaomiDevice==='function')resetXiaomiDevice();
    detail=Number(b.dataset.device);
    overviewReturn=tab==='总览'?{id:detail,scroll:window.scrollY||0}:null;
    tab='设备';resetPetkitDetail();draw();window.scrollTo(0,0);return;
  }
  if(b.dataset.deviceName)return openDeviceName(Number(b.dataset.deviceName));
  if(Object.hasOwn(b.dataset,'filter')){
    filter=b.dataset.filter;draw();app.querySelector('.filters [aria-pressed="true"]')?.focus({preventScroll:true});return;
  }
  if(b.dataset.visibility)return await changeDeviceVisibility(b);
  if(b.dataset.authorize){authorize(b.dataset.authorize);return;}
  if(b.hasAttribute('data-sync')){
    if(!data.bridge)return toast('请先在设置中连接 Home Assistant。');
    if(working||controlPending)return;working=true;b.disabled=true;b.textContent='同步中…';
    try{data=await api('sync',{});lastRefresh=Date.now();refreshFailed=false;if(!robotMapRequest?.src)robotMapRequest=null;toast(data.bridge?.error||data.sync?.error||'设备已同步');}
    finally{working=false;draw();}return;
  }
  if(b.hasAttribute('data-back')){window.nestBack();return;}
  if(b.hasAttribute('data-retry'))return await loadHome();
  if(b.hasAttribute('data-update')){native.updateAction();return;}
  if(b.hasAttribute('data-logout')){if(!confirm('退出当前手机账号？'))return;await api('logout',{});clearLogin();loginPage();return;}
  if(b.hasAttribute('data-localexit')){clearLogin();loginPage();return;}
  if(b.hasAttribute('data-test')){native.notificationAction('test');return;}
  if(b.hasAttribute('data-push')){native.notificationAction('start');return;}
  if(b.hasAttribute('data-stop')){native.notificationAction('stop');return;}
 }catch(error){failure(error);}
});
window.nestUpdateChanged=()=>{
 const card=app.querySelector('#app-update');
 if(!card)return;
 const {version,phase,summary}=JSON.parse(native.updateInfo());
 card.querySelector('[data-update-version]').textContent='当前版本 '+version;
 const status=card.querySelector('[role="status"]');
 status.textContent=summary;status.hidden=!summary;
 const button=card.querySelector('[data-update]');
 button.disabled=phase==='checking'||phase==='downloading';
 button.textContent=phase==='ready'?'安装更新':'检查更新';
 button.classList.toggle('primary',phase==='ready');
};
window.nestPushChanged=()=>{if(session&&tab==='设置')draw();};
window.nestVoiceChanged=updateNativeVoice;
window.nestResume=()=>{void refreshVisible();};
window.nestBack=()=>{
 if(closeDeviceName()||closeVoiceSettings()||closeVoiceConversation()||typeof closeXiaomiPower==='function'&&closeXiaomiPower())return true;
 if(typeof xiaomiUsageDevice!=='undefined'&&xiaomiUsageDevice===detail&&detail){
   xiaomiUsageDevice=0;draw();
   app.querySelector('[data-xiaomi-usage="'+detail+'"]')?.focus({preventScroll:true});return true;
 }
 if(tab==='总览'&&homeLayout?.back())return true;
 if(petPage==='player'){closePetPlayer();return true;}
 if(petPage==='album'){resetPetkitDetail();draw();return true;}
 if(detail){leaveDevice();return true;}
 if(session&&tab!=='总览'){tab='总览';draw();return true;}
 return false;
};
async function loadHome(){try{await refresh();}catch(e){if(!session)return failure(e);resetVoice();showVoiceControls(false);app.innerHTML='<div class="card"><h2>家庭服务暂时不可达</h2><p>'+esc(e.message)+'</p><button data-retry>重试</button> <button data-localexit>退出本机并更换地址</button></div>';showNavigation(false);}}
if(session)loadHome();else loginPage();
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelVoiceCapture();else void refreshVisible();});
setInterval(()=>{if(tab==='设备'||Date.now()-lastRefresh>=(tab==='总览'?10000:30000))void refreshVisible();},5000);
