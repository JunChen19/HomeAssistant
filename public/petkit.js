'use strict';

const petSwitchNames={camera:'摄像头',microphone:'麦克风',nightVision:'夜视',childLock:'童锁',tracking:'宠物追踪',
 videoTimestamp:'视频时间戳',indicatorLight:'指示灯',doNotDisturb:'勿扰模式',feedSound:'喂食声音',feedTone:'出粮提示音',
 voiceDispense:'出粮语音',shortageAlarm:'低粮提示音',dispensingNotification:'出粮通知',refillNotification:'补粮通知',
 visitNotification:'到访通知',eatNotification:'进食通知',motionNotification:'移动侦测',batteryNotification:'低电量提醒',
 desiccantNotification:'干燥剂提醒',lowWaterNotification:'缺水提醒',systemNotification:'系统提示音',planEnabled:'喂食计划'};
const petEventNames={all:'全部',pet:'宠物到访',eat:'进食',feed:'出粮'};
const petHighlightStatuses={ready:'成片可用',expired:'已过期',unavailable:'暂无播放地址',unsupported:'请在小佩 App 查看'};
const petPowerNames={main_power:'插电供电',on_battery:'备用电池供电',on_battery_low:'备用电池电量低'};
const petSettingNames={surplusLevel:'食盆余粮检测阈值',eatSensitivity:'进食检测灵敏度',
 visitSensitivity:'到访检测灵敏度',motionSensitivity:'移动检测灵敏度'};
const petOptionNames={disabled:'关闭',less:'较少',moderate:'适中',full:'较多',low:'低',mid:'中',high:'高'};
let petPage='device',petAlbum=null,petDate='',petAlbumError='',petVideo=null,petCamera=null,petMeal=null,petFeed=false;
let petAlbumRequest=null,petFeedRequest=null,petHighlights=null;
let petFilter='all';
const petClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const petMediaClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const petAutoClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const petDay=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric'});
const petTime=(h,m)=>`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
const petStatus=condition=>condition==null?'状态未知':condition?'开启':'关闭';
function resetPetkitDetail(){
 if(typeof petkitLive!=='undefined')petkitLive.close();
 petPage='device';petAlbum=null;petDate='';petAlbumError='';petVideo=null;petCamera=null;petMeal=null;petFeed=false;
 petAlbumRequest=null;petFeedRequest=null;petHighlights=null;petFilter='all';
}
function editingPetkit(){
 return typeof petkitLive!=='undefined'&&petkitLive.isFullscreen()||
   Boolean(app.querySelector('.pet-detail'))&&(petPage!=='device'||petFeed||petMeal||petCamera||
     document.activeElement?.matches('.pet-detail input, .pet-detail select'));
}

function petButton(action,label,options={}){
 const {primary=false,disabled=false,attrs=''}=options;
 return `<button type="button" data-pet="${action}"${primary?' class="primary"':''}${disabled?' disabled':''}${attrs?' '+attrs:''}>${esc(label)}</button>`;
}
function petMetric(label,value,unit=''){
 return `<div><span class="sub">${esc(label)}</span><strong>${esc(value??'—')}</strong>${value!=null&&unit?`<span class="sub">${esc(unit)}</span>`:''}</div>`;
}
function petLine(label,value){return `<div class="line row between"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;}
function petControlDisabled(d,item){return d.status!=='online'||!item?.available||controlPending||working||refreshFailed;}
function petNav(d){
 const sibling=data.devices.find(item=>item.petkit&&item.petkit.kind!==d.petkit.kind&&!item.hidden);
 const option=(kind,label)=>d.petkit.kind===kind?petButton('device',label,{primary:petPage==='device'}):
   sibling?`<button type="button" data-device="${sibling.id}">${label}</button>`:'';
 const feeder=d.petkit.kind==='feeder'?d:sibling;
 return `<div class="pet-tabs" aria-label="宠物区">${option('feeder','喂食器')}${option('fountain','饮水机')}${feeder?petButton('album','影像相册',{primary:petPage==='album',attrs:`data-feeder="${feeder.id}"`}):''}</div>`;
}
function petkitDetails(d){
 const p=d.petkit;
 const subtitle=p.kind==='fountain'?(p.stale||p.waterLow==null?'水位未知':p.waterLow?'需要加水':'水量正常'):
   p.stale?'状态待更新':p.feeding===true?'正在出粮':Object.hasOwn(petPowerNames,p.power)?petPowerNames[p.power]:'';
 return `<section class="pet-detail">${petPage==='player'?petPlayerView():petNav(d)+(petPage==='album'?petAlbumView(d):`
   <div class="pet-hero ${p.kind}"><div><span class="sub">${esc(d.brand)}${d.model?' · '+esc(d.model):''}</span><h1>${esc(d.name)}</h1><div class="row">${deviceStatus(d)}${subtitle?`<span class="sub">${esc(subtitle)}</span>`:''}</div></div>${picture(d)}</div>
   ${p.kind==='feeder'?petFeeder(d):petFountain(d)}
   ${p.fault&&!p.stale?`<p class="pet-warning" role="status">${esc(p.fault)}</p>`:''}
   ${d.readings?.length?`<details class="pet-box" data-pet-panel="raw"><summary>设备状态明细</summary>${d.readings.map(row=>petLine(row.name,row.available?row.value:'未知')).join('')}</details>`:''}`)}</section>`;
}

function petFeeder(d){
 const p=d.petkit, h=p.hoppers, total=h.every(row=>row.total!=null)?h.reduce((n,row)=>n+row.total,0):null;
 const next=p.next&&!p.stale?petTime(p.next.hour,p.next.minute):null;
 const shanghaiDay=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 const nextLabel=p.next&&[p.next.at!==shanghaiDay?p.next.at.slice(5):'',p.next.label].filter(Boolean).join(' · ');
 const canFeed=h.some(row=>row.feed?.available)&&p.feeding!==true&&!petControlDisabled(d,{available:true});
 const flags=[p.dispenses!=null?`今日出粮 ${p.dispenses} 次`:'',p.eats!=null?`进食 ${p.eats} 次`:''].filter(Boolean);
 return `<section class="pet-box pet-metrics">${petMetric('今日已出粮',p.stale?null:total,'份')}${petMetric('下一餐',next,nextLabel)}</section>
  <section class="pet-box"><h2>双粮仓</h2><div class="pet-pair">${h.map((row,i)=>{
    const low=p.stale?null:row.low;
    return `<div class="pet-bin${low===true?' low':''}"><span class="sub">${i+1} 号仓</span><strong>${low==null?'余粮未知':low?'需要补粮':'粮量正常'}</strong>${row.planned!=null&&!p.stale?`<small>今日计划 ${row.planned} 份</small>`:''}</div>`;
  }).join('')}</div><div class="pet-pair pet-actions">${p.feeding===true&&p.cancelFeed?petButton('cancel-feed-command','停止手动出粮',{disabled:petControlDisabled(d,p.cancelFeed)}):petButton('feed','手动加餐',{primary:true,disabled:!canFeed})}</div>
  ${petFeed?`<form data-pet-form="feed" class="pet-form"><div class="pet-pair"><label>粮仓<select name="hopper" required>${h.map((row,i)=>row.feed?.available?`<option value="${i+1}">${i+1} 号仓</option>`:'').join('')}</select></label><label>份量<select name="amount" required><option value="">选择份量</option>${Array.from({length:10},(_,i)=>`<option value="${i+1}">${i+1} 份</option>`).join('')}</select></label></div><div class="pet-pair pet-actions">${petButton('cancel-feed','取消')}<button class="primary" type="submit">核对并加餐</button></div></form>`:''}</section>
  ${petCameraView(d)}
  <section class="pet-box row between"><div><h2>影像相册</h2><span class="sub">按日期查看事件照片与视频</span></div>${petButton('album','打开相册',{attrs:`data-feeder="${d.id}"`})}</section>
  ${flags.length&&!p.stale?`<section class="pet-box"><h2>今日喂食活动</h2><p>${esc(flags.join(' · '))}</p>${p.bowl!=null?`<p class="sub">食盆余粮检测 ${p.bowl}%</p>`:''}</section>`:''}
  ${petPlanView(d)}
  <details class="pet-box" data-pet-panel="settings"><summary>相机、耗材与设备设置</summary>${petSwitchRows(d)}${petSettingRows(d)}
    ${p.desiccant!=null?petLine('干燥剂',p.stale?'状态未知':`剩余 ${p.desiccant} 天`):''}${p.battery!=null?petLine('备用电池',p.stale?'状态未知':`${p.battery}%`):''}
    <div class="actions">${p.resetDesiccant?petButton('desiccant','更换干燥剂',{disabled:petControlDisabled(d,p.resetDesiccant)}):''}
    ${p.foodReplenished?petButton('food-replenished','通知设备已补粮',{disabled:petControlDisabled(d,p.foodReplenished)}):''}
    ${p.playSound?petButton('play-sound','播放设备已选声音',{disabled:petControlDisabled(d,p.playSound)}):''}</div></details>`;
}
function petCameraIssue(d,live=false){
 const p=d.petkit;
 if(p.stale||deviceDataStale())return '无法获取最新设备状态，请检查家庭服务和 Home Assistant 的连接。';
 if(d.status==='offline')return '喂食器已离线，请检查电源和网络。';
 if(d.status!=='online')return '暂时无法确认喂食器是否在线。';
 if(p.switches?.camera?.on===false)return '摄像头已关闭。请在下方「相机、耗材与设备设置」中开启。';
 if(!p.camera)return 'Home Assistant 未提供喂食器相机，请检查小佩集成。';
 if(!p.camera.available){
  if(p.camera.retryable&&p.switches?.camera?.on===true)
   return live?'':'摄像头已开，Home Assistant 报告相机暂不可用。';
  return 'Home Assistant 报告相机暂不可用，请检查小佩集成。';
 }
 return '';
}
function petCameraView(d){
 const issue=petCameraIssue(d),enabled=!issue;
 const canStream=!petCameraIssue(d,true);
 return `<section class="pet-box pet-camera-card"><h2>实时视频</h2>
  ${issue?`<p class="pet-warning" data-pet-live-hint role="status">${esc(issue)}</p>`:''}
  <div data-petkit-live-slot${canStream?'':' data-blocked'}></div>
  <div class="pet-pair pet-actions">${petButton('start-live',issue?'重试':'开始直播',{primary:true,disabled:working,attrs:issue?'data-retry-live':''})}${petButton('camera',petCamera?'刷新画面':'查看单帧',{disabled:!enabled||working||petCamera?.loading})}</div>
  ${d.petkit.haDevice?`<div class="actions">${petButton('ha-live','在 Home Assistant 看直播',{disabled:!canStream})}</div>`:''}
  ${petCamera?`<div class="pet-camera">${petCamera.src&&enabled?`<img src="${esc(petCamera.src)}" alt="喂食器相机画面">${Number.isFinite(petCamera.captured)?`<p class="sub">上次更新 ${petMediaClock.format(petCamera.captured)}</p>`:''}`:''}
   ${petCamera.error||petCamera.loading?`<p class="sub" role="status">${esc(petCamera.error||'正在从实时流获取画面…')}</p>`:''}${petButton('close-camera','关闭画面')}</div>`:''}
 </section>`;
}

function petSwitchRows(d){
 return Object.entries(d.petkit.switches||{}).filter(([key])=>Object.hasOwn(petSwitchNames,key)&&key!=='planEnabled').map(([key,item])=>
  `<div class="line row between"><span>${petSwitchNames[key]} · ${d.petkit.stale?'状态未知':petStatus(item.on)}</span>${petToggle(d,key,item,item.on)}</div>`).join('');
}
function petSettingRows(d){
 return Object.entries(d.petkit.settings||{}).filter(([key])=>Object.hasOwn(petSettingNames,key)).map(([key,item])=>{
  const disabled=petControlDisabled(d,item)?' disabled':'';
  return `<form data-pet-form="setting" data-key="${key}" class="control-editor"><label for="pet-${key}">${petSettingNames[key]}</label>
   <div class="row control-fields"><select id="pet-${key}" name="value" required${disabled}>
   ${item.choices.includes(item.value)?'':'<option value="" selected disabled>选择设置</option>'}
   ${item.choices.map(value=>`<option value="${esc(value)}"${value===item.value?' selected':''}>${esc(petOptionNames[value.toLowerCase()]||value)}</option>`).join('')}
   </select><button type="submit"${disabled}>应用</button></div></form>`;
 }).join('');
}
function petToggle(d,key,item,on){
 return petButton('switch',on?'关闭':'开启',{disabled:on==null||petControlDisabled(d,item),attrs:`data-key="${key}" data-value="${!on}"`});
}
function petPlanView(d){
 const p=d.petkit,plan=p.plan;
 if(!plan)return '<section class="pet-box"><h2>喂食计划</h2><p class="sub">暂未获得设备的计划。</p></section>';
 const canEdit=plan.editable&&!petControlDisabled(d,p.switches.planEnabled);
 const names=['一','二','三','四','五','六','日'];
 const statuses={dispensed:'已出粮',success:'已出粮',failed:'出粮失败',skipped:'今天跳过',disabled:'已停用',pending:'待执行'};
 const timeline=p.timeline||{past:null,upcoming:[]};
 return `<details class="pet-box" data-pet-panel="plan"${petMeal?' open':''}><summary>喂食计划 · ${p.stale?'状态待更新':plan.enabled?'已开启':'已暂停'}</summary>
  <h3 class="pet-plan-heading">上一次计划</h3>${timeline.past?petOccurrence(d,timeline.past,true):'<p class="sub">暂无可显示的计划餐次。</p>'}
  <h3 class="pet-plan-heading">接下来 5 次</h3>${timeline.upcoming.map(meal=>petOccurrence(d,meal,false)).join('')||'<p class="sub">暂无待执行的餐次。</p>'}
  <details class="pet-plan-edit" data-pet-panel="plan-edit"${petMeal?' open':''}><summary>编辑重复计划</summary>
  ${plan.schedule.length?plan.schedule.map((row,index)=>`<div class="line row between"><div><strong>${petTime(row.hour,row.minute)}　${esc(row.label||'计划喂食')}</strong><div class="sub">${esc(row.weekdays?.length===7||!row.weekdays?'每天':row.weekdays.map(day=>'周'+names[day-1]).join('、'))} · ${row.values.map((value,i)=>`${i+1} 号仓 ${value} 份`).join(' · ')}${row.today&&statuses[row.status]?' · '+statuses[row.status]:''}</div></div>${canEdit&&!row.readonly?petButton('edit-meal','编辑',{attrs:`data-index="${index}"`}):''}</div>`).join(''):'<p class="sub">暂未设置餐次。</p>'}
  <div class="actions">${petToggle(d,'planEnabled',p.switches.planEnabled,plan.enabled)}${canEdit?petButton('add-meal','添加餐次'):''}</div>${petMeal?petMealForm(names):''}</details></details>`;
}
function petOccurrence(d,meal,past){
 const words={dispensed:'已出粮',failed:'出粮失败',dispensing:'正在出粮',skipped:'已跳过'};
 const skip={queued:'已安排取消',sent:'等待设备确认',applied:'已取消出粮',failed:'取消未完成',unconfirmed:'取消结果未确认'};
 const disabled=petControlDisabled(d,d.petkit.switches.planEnabled);
 const action=!past&&(meal.skip==='queued'?'undo-skip':meal.canSkip&&(!meal.skip||meal.skip==='failed')?'skip-meal':'');
 const attrs=`data-at="${meal.at}" data-key="${esc(meal.key)}"`;
 return `<div class="line row between pet-meal-row"><div><strong>${esc(meal.day.slice(5))} ${petClock.format(meal.at)}　${esc(meal.label||'计划喂食')}</strong><div class="sub">${meal.values.map((n,i)=>`${i+1} 号仓 ${n} 份`).join(' · ')} · ${meal.nativeStatus==='cancelled'?'已取消出粮':skip[meal.skip]||words[meal.status]||(past?'执行状态未知':'待执行')}</div></div>${action?petButton(action,action==='undo-skip'?'撤回申请':'取消这次出粮',{disabled,attrs}):''}</div>`;
}
function petMealForm(names){
 const row=petMeal.row;
 return `<form data-pet-form="meal" class="pet-form"><div class="pet-pair"><label>餐次名称<input required name="label" maxlength="30" value="${esc(row?.label||'')}"></label><label>时间<input required type="time" name="time" value="${row?petTime(row.hour,row.minute):''}"></label>
  ${[1,2].map((n,i)=>`<label>${n} 号仓（份）<input required type="number" min="0" max="10" name="hopper${n}" value="${row?.values[i]??0}"></label>`).join('')}</div>
  <fieldset class="pet-weekdays"><legend>重复日期</legend>${names.map((day,i)=>`<label><input type="checkbox" name="weekdays" value="${i+1}"${(!row?.weekdays||row.weekdays.includes(i+1))?' checked':''}>周${day}</label>`).join('')}</fieldset>
  <div class="actions"><button class="primary" type="submit">保存</button>${petButton('cancel-meal','取消')}${row?petButton('remove-meal','删除餐次'):''}</div></form>`;
}

function petFountain(d){
 const p=d.petkit;
 const water=p.stale?'状态未知':p.waterLow==null?'状态未知':p.waterLow?'需要加水':'水量正常';
 const pump=p.stale||p.pump==null?'状态未知':p.pump?'运行中':'当前未运行';
 const updated=p.updated?`<span class="sub">设备同步 ${when(p.updated)}</span>`:'';
 const peak=Math.max(1,...p.trend.map(row=>row.count));
 const filter=p.stale?'状态未知':p.filterDays!=null?`剩 ${p.filterDays} 天`:p.filter!=null?`剩余 ${p.filter}%`:'状态未知';
 const power=p.power?.available?p.power:p.running?p.pause:p.resume;
 const settings=petSwitchRows(d);
 return `<section class="pet-box pet-metrics">${petMetric('今日饮水记录',p.stale?null:p.drinkCount,'次')}${petMetric('滤芯',filter)}</section>
  ${p.trend.length?`<section class="pet-box"><h2>近 7 天饮水记录</h2><div class="pet-chart">${p.trend.map(({day,count})=>`<div><span>${count}</span><span class="pet-bar" aria-hidden="true"><meter min="0" max="${peak}" value="${count}"></meter></span><small>${esc(day.slice(5))}</small></div>`).join('')}</div></section>`:''}
  <section class="pet-box"><h2>换水和清洁</h2>${p.filterLow===true&&!p.stale?'<p class="pet-warning">滤芯需要更换</p>':''}
  ${petLine('上次换水',p.care.water?when(p.care.water):'未记录')}${petLine('上次清洁',p.care.clean?when(p.care.clean):'未记录')}
  <div class="actions">${petButton('clean','记录已清洁',{primary:true,disabled:working||controlPending})}${petButton('water','记录已换水',{disabled:working||controlPending})}${p.resetFilter?petButton('filter','更换滤芯',{disabled:petControlDisabled(d,p.resetFilter)}):''}</div></section>
  <section class="pet-box"><h2>供水状态</h2>${petLine('水量',water)}${petLine('水泵',pump)}${p.ac!=null&&!p.stale?petLine('供电',p.ac?'插电':'电池'):''}
  ${p.battery!=null&&!p.stale?petLine('电量',`${p.battery}%${p.batteryLow?' · 需要充电':''}`):''}
  ${p.drinkAverage!=null&&!p.stale?petLine('平均饮水时长',`${p.drinkAverage} 秒`):''}${updated}
  ${p.power||p.pause||p.resume?`<div class="actions">${petButton('switch',p.running==null?'供水控制':p.running?'暂停供水':'恢复供水',{disabled:p.running==null||petControlDisabled(d,power),attrs:`data-key="power" data-value="${!p.running}"`})}</div>`:''}</section>
  ${settings?`<details class="pet-box" data-pet-panel="settings"><summary>设备设置</summary>${settings}</details>`:''}`;
}

function petDatePicker(){
 const [year,month,day]=petDate.split('-');
 const days=petAlbum.days.filter(date=>date.startsWith(`${year}-${month}-`));
 const years=[...new Set(petAlbum.days.map(date=>date.slice(0,4)))];
 const months=[...new Set(petAlbum.days.filter(date=>date.startsWith(year+'-')).map(date=>date.slice(5,7)))];
 const fields=[['year','年',years,year],['month','月',months,month],['day','日',days.map(date=>date.slice(8,10)),day]];
 return `<div class="row between pet-date-heading"><h2>选择日期</h2>${petButton('album-today','今天',{disabled:petDate===petAlbum.today})}</div>
 <div class="pet-date-picker">${fields.map(([id,label,values,selected])=>`<div><label for="pet-date-${id}">${label}</label>
 <select id="pet-date-${id}" data-pet-date="${id}">${values.map(value=>`<option value="${esc(value)}"${value===selected?' selected':''}>${Number(value)}${label}</option>`).join('')}</select></div>`).join('')}</div>`;
}
function petAlbumView(d){
 const selected=petAlbum?.selected?.day===petDate?petAlbum.selected:null;
 const status=petAlbumError||(!petAlbum?'正在读取相册…':!selected?'正在读取所选日期…':petAlbum.state==='error'?'部分素材处理失败，已归档的影像仍可查看。':'');
 return `<section class="pet-box"><div class="row between pet-album-heading"><div><h1>影像相册</h1><p class="sub">${esc(d.name)} · 按北京时间归档</p></div>${petButton('reload-album','刷新')}</div>
  ${status?`<p class="sub" role="status">${esc(status)}</p>`:''}
  ${petAlbum?petDatePicker():''}</section>
  ${selected?petReviewView(selected)+petHighlightsView()+petEventView(d,selected):''}
  <details class="pet-box" data-pet-panel="album-settings"><summary>自动归档</summary><p class="sub">事件照片、视频和小佩原版成片保存在家庭服务器。已归档的影像可随时回看，并会占用本地存储空间。</p>${petAlbum?.scanned?`<p class="sub">最近处理 ${when(petAlbum.scanned)}</p>`:''}</details>`;
}
function petAutoHighlightsView(){
 const info=petAlbum?.autoHighlights;
 if(typeof info?.enabled!=='boolean')return '';
 if(!info.enabled)return '<p class="sub">自动获取暂不可用，可检查 Home Assistant 的小佩每日精彩桥接。</p>';
 const checked=Number.isFinite(info.lastChecked)?petAutoClock.format(info.lastChecked):'';
 const saved=info.saved>0?`本轮已归档 ${info.saved} 条。`:'本轮暂无新归档。';
 const message={waiting:'等待检查。',ok:saved,partial:saved+'部分成片未能同步，可查询后手动同步。',
   error:'最近检查失败，可查询成片后手动同步。'}[info.state]||'';
 return `<div class="pet-auto-highlights"><div class="row between"><strong>每日自动获取</strong><span class="sub">北京时间 08:00</span></div>
  <p class="sub" role="status">${checked?`上次检查 ${esc(checked)} · `:''}${esc(message)}</p></div>`;
}
function petReviewView(selected){
 const original=selected.review==='original';
 const cover=original&&selected.cover?'<img data-pet-cover alt="小佩每日精彩封面" hidden>':'';
 const status=original?'已归档小佩原版。':'当天暂无已归档的成片。如尚未制作，可前往小佩 App 制作。';
 return `<section class="pet-box pet-player pet-review" data-pet-review tabindex="-1">${cover}
   <div class="row between"><h2>小佩每日精彩</h2>
    ${original?petMediaButton('preview','播放原版','original',true):''}</div>
   <p class="sub">${status}</p>
   ${!original&&typeof native?.openPetkitApp==='function'?`<div class="actions">${petButton('open-petkit-app','打开小佩 App')}</div>`:''}
   ${petAutoHighlightsView()}</section>`;
}
function petHighlightsView(){
 if(petAlbum?.canListHighlights!==true)return '';
 const state=petHighlights;
 const job=state?.sync;
 const canSync=petAlbum.canSyncOriginal===true&&state?.items?.some(item=>item.status==='ready'&&!petHighlightArchived(item));
 const message=state&&(state.loading?'正在查询小佩成片…':state.error||(!state.items?.length?'暂无近期成片记录。':''));
 return `<section class="pet-box pet-highlights" aria-label="小佩成片" data-pet-highlights tabindex="-1">
  <div class="row between">${petButton('list-highlights',state?.items?'重新查询':'查询小佩成片',{disabled:state?.loading||job?.busy})}
  ${state?petButton('close-highlights','收起'):''}</div>
  ${message?`<p class="sub" role="status">${esc(message)}</p>`:''}
  ${canSync?'<p class="sub" id="pet-highlight-sync-help">同步会将原版保存到家庭服务器。</p>':''}
  ${state?.items?.length?`<ul>${state.items.map(item=>{
   const {day,status}=item;
   const archived=petHighlightArchived(item);
   const attrs=`data-day="${day}" aria-describedby="pet-highlight-sync-help"`;
   return `<li class="line row between"><div><time datetime="${day}">${day}</time>
    <small class="sub">${archived?'已归档':petHighlightStatuses[status]}</small></div>
    ${archived?petButton('view-highlight','查看',{attrs:`data-day="${day}"`}):
      canSync&&status==='ready'?petButton('sync-highlight','同步原版',{disabled:job?.busy||job?.day===day&&job?.pending,attrs}):''}</li>`;
  }).join('')}</ul>`:''}
  ${job?`<p class="sub" role="status">${esc(job.day+' · '+job.message)}</p>
   ${job.pending?petButton('refresh-highlight-sync','刷新结果',{disabled:job.busy}):''}`:''}</section>`;
}
function petHighlightArchived(item){
 return item.archived===true||petAlbum?.selected?.day===item.day&&petAlbum.selected.review==='original';
}
function petEventView(d,selected){
 const items=petEventList(selected);
 const visible=petFilteredItems(items);
 const filters=Object.entries(petEventNames).map(([key,label])=>{
  const count=key==='all'?items.length:items.filter(item=>item.eventType===key).length;
  return petButton('album-filter',label+' '+count,{primary:petFilter===key,attrs:`data-pet-filter="${key}" aria-pressed="${petFilter===key}"`});
 }).join('');
 const empty=items.length?`当天暂无${petEventNames[petFilter]}影像。`:
   '当天暂无事件照片或视频。可在 Home Assistant 的 Petkit 媒体设置中核对图片和录像下载。';
 return `<section class="pet-box"><h2>当天事件</h2><div class="pet-filters" role="group" aria-label="按事件筛选">${filters}</div>
   ${visible.length?visible.map(item=>{
    const src=item.photo?petReadyMediaUrl(assetPath(d,selected.day,item.name),selected.day):petThumbnailUrl(d,selected.day,item.name);
    return `<button type="button" class="line pet-clip-row" data-pet="preview" data-name="${esc(item.name)}">
     <span class="pet-clip-thumb${item.photo?' photo':''}">${src?`<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-pet-thumb>`:''}</span>
     <span><strong>${esc(item.time)}</strong><small>${esc(item.eventLabel)} · ${item.photo?'照片':'视频'}</small></span>
     <span class="pet-clip-action">${item.photo?'查看':'播放'}</span></button>`;
   }).join(''):`<p class="sub" role="status">${esc(empty)}</p>`}</section>`;
}
function petEventList(selected){
 return [...(selected.photos||[]),...(selected.clips||[])].sort((a,b)=>b.stamp-a.stamp).map(({name,stamp,eventType})=>{
  const time=petMediaClock.format(stamp),eventLabel=(eventType!=='all'&&petEventNames[eventType])||'其他事件';
  const photo=name.startsWith('photo-');
  return {name,time,eventType,eventLabel,photo,label:`${time} · ${eventLabel} · ${photo?'照片':'视频'}`};
 });
}
function petFilteredItems(items){
 return petFilter==='all'?items:items.filter(item=>item.eventType===petFilter);
}
function petPlayerView(){
 const {items,index,url,error,day}=petVideo;
 const item=items[index],multiple=items.length>1;
 const itemType=items.every(item=>item.photo)?'照片':'影像';
 const stage=item.photo?`<img src="${esc(url)}" alt="${esc(item.label)}">`:
   `<video src="${esc(url)}"${petVideo.poster?` poster="${esc(petVideo.poster)}"`:''} controls preload="metadata" playsinline aria-label="${esc(item.label)}"></video>`;
 return `<section class="pet-box pet-player"><div class="row between"><div><h1>${esc(item.label)}</h1><p class="sub">${esc(day)}${multiple?` · ${index+1} / ${items.length}`:''}</p></div></div>
 <div class="pet-video-stage${item.photo?' pet-photo-stage':''}">${url?stage:''}
 <p class="sub" role="status" data-pet-video-error${url?' hidden':''}>${esc(error||(item.photo?'正在加载照片…':'正在加载视频…'))}</p></div>
 ${multiple?`<div class="pet-pair pet-actions">${petButton('previous-clip','较新'+itemType,{disabled:index===0})}${petButton('next-clip','较旧'+itemType,{disabled:index===items.length-1})}</div><p class="sub pet-swipe-hint">左右滑动切换${itemType}</p>`:''}
 ${item.photo?'':`<div class="actions">${petMediaButton('download',native?'保存到相册':'下载 MP4',item.name,true)}</div>`}</section>`;
}
function petMediaButton(action,label,name,primary=false){return petButton(action,label,{primary,attrs:`data-name="${esc(name)}"`});}
function assetPath(d,day,name){return `petkit-media/${d.id}/${day}/${name}`;}
function petDayTicket(day){
 const ticket=petAlbum?.selected?.day===day?petAlbum.mediaTicket:'';
 return Number(ticket?.split('.')[1])>Date.now()+10000?ticket:'';
}
function petThumbnailUrl(d,day,name){
 if(!/^clip-\d{10}$/.test(name))return '';
 const path='api/'+assetPath(d,day,'thumb-'+name.slice(5));
 const ticket=petDayTicket(day)||petAlbum?.thumbnailTicket;
 return native?path:ticket?`${path}?ticket=${encodeURIComponent(ticket)}`:'';
}
function petReadyMediaUrl(path,day){
 if(native)return `api/${path}`;
 const ticket=petDayTicket(day);
 return ticket?`api/${path}?ticket=${encodeURIComponent(ticket)}`:'';
}
async function petMediaUrl(d,day,name,download){
 const path=assetPath(d,day,name)+(download?'/download':'');
 const ready=petReadyMediaUrl(path,day);
 if(ready)return ready;
 const {ticket}=await api('petkit-ticket',{device:d.id,day,name});
 return `api/${path}?ticket=${encodeURIComponent(ticket)}`;
}
async function showPetCover(d){
 const image=app.querySelector('[data-pet-cover]'),day=petDate;
 if(!image)return;
 try{
  const url=await petMediaUrl(d,day,'cover',false);
  if(image.isConnected&&petDate===day){image.onload=()=>{image.hidden=false;};image.src=url;}
 }catch{/* The selected video remains available without the cover. */}
}
async function selectPetClip(d,index){
 if(!petVideo?.items[index]||index===petVideo.index&&petVideo.url)return;
 const state={...petVideo,index,error:''},item=state.items[index];
 state.url=petReadyMediaUrl(assetPath(d,state.day,item.name),state.day);
 state.poster=petThumbnailUrl(d,state.day,item.name);
 petVideo=state;
 if(!state.url){
  draw();
  try{state.url=await petMediaUrl(d,state.day,item.name,false);}
  catch(error){state.error=error.message;}
 }
 if(petVideo!==state||petPage!=='player'||detail!==d.id||!session)return;
 draw();app.querySelector('.pet-video-stage video')?.play().catch(()=>{});
}
function petOpenPlayer(d,name){
 const selected=petAlbum?.selected;
 if(selected?.day!==petDate)return;
 let items=name==='original'&&selected.review==='original'?[{name,label:'小佩每日精彩'}]:petFilteredItems(petEventList(selected));
 if(native)items=items.filter(item=>Boolean(item.photo)===name.startsWith('photo-'));
 const index=items.findIndex(item=>item.name===name);
 if(index<0)return;
 if(native?.playPetkitPlaylist&&!items.some(item=>item.photo)){
  const ticket=petDayTicket(petDate);
  native.playPetkitPlaylist(JSON.stringify(items.map(item=>({...item,path:assetPath(d,petDate,item.name),ticket}))),index);
  return;
 }
 if(native?.playPetkitMedia&&items.length===1&&!items[index].photo){native.playPetkitMedia(assetPath(d,petDate,name));return;}
 petVideo={items,index,day:petDate};petPage='player';window.scrollTo(0,0);
 return selectPetClip(d,index);
}
function closePetPlayer(){
 petVideo=null;petPage='album';draw();
}
function drawPetAlbum(){
 const focus=document.activeElement?.closest('[data-pet-date], [data-pet-filter]');
 draw();
 if(focus?.id)document.getElementById(focus.id)?.focus({preventScroll:true});
 if(focus?.dataset.petFilter)app.querySelector(`[data-pet-filter="${focus.dataset.petFilter}"]`)?.focus({preventScroll:true});
}
async function refreshPetAlbum(d,day=petDate){
 const request={session,device:d.id};petAlbumRequest=request;
 const current=()=>petAlbumRequest===request&&request.session===session&&detail===request.device&&petPage==='album';
 let loaded=false;
 if(day!==petDate){petDate=day;petAlbumError='';drawPetAlbum();}
 try{
  const result=await api('petkit-album',{device:d.id,calendar:true,eventPhotos:true,highlights:true,day});
  if(!current())return;
  if(!result.selected){
   const hasMedia=row=>row.review==='original'||row.clips?.length||row.photos?.length;
   const available=result.days.filter(row=>row.day===result.today||hasMedia(row));
   result.selected=available.find(row=>row.day===day)||available.find(hasMedia)||available[0];
   result.days=available.map(row=>row.day);
  }
  petAlbum=result;petAlbumError=day&&result.selected?.day!==day?'所选日期暂无归档，已显示最近可查看的日期。':'';
  petDate=result.selected?.day||result.today;
  if(petAlbum.canListHighlights!==true)petHighlights=null;
  loaded=true;
 }catch(error){
  if(!current())return;
  petAlbumError=error.message;
 }
 drawPetAlbum();
 return loaded;
}
async function listPetHighlights(d){
 if(petPage!=='album'||petAlbum?.canListHighlights!==true||petHighlights?.loading||petHighlights?.sync?.busy)return;
 const state={session,device:d.id,loading:true};
 petHighlights=state;drawPetAlbum();
 try{
  const {items}=await api('petkit-highlights',{device:d.id});
  if(!Array.isArray(items))throw Error('暂时无法读取小佩成片。');
  state.items=items.filter(row=>typeof row?.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(row.day)&&
    Object.hasOwn(petHighlightStatuses,row.status)).sort((a,b)=>b.day.localeCompare(a.day));
 }catch(error){state.error=error.message;}
 state.loading=false;
 if(currentPetHighlights(state))drawPetAlbum();
}
function currentPetHighlights(state){
 return state&&petHighlights===state&&state.session===session&&detail===state.device&&petPage==='album';
}
async function syncPetHighlight(d,day){
 const state=petHighlights;
 if(!currentPetHighlights(state)||petAlbum?.canSyncOriginal!==true||state.sync?.busy||
   state.sync?.day===day&&state.sync.pending||
   !state.items?.some(item=>item.day===day&&item.status==='ready'&&!petHighlightArchived(item)))return;
 const dateAtStart=petDate;
 const job={day,busy:true,message:'正在同步小佩原版…'};
 state.sync=job;drawPetAlbum();
 try{
  const result=await api('petkit-highlights/sync',{device:d.id,day});
  if(!currentPetHighlights(state))return;
  if(result.state==='ready'&&petDate===dateAtStart)return readPetHighlightSync(d,state);
  if(result.state!=='pending'&&result.state!=='ready')throw Error('暂时无法确认小佩原版同步结果。');
  Object.assign(job,{pending:true,message:'请稍后点击「刷新结果」查看归档。'});
 }catch(error){job.message=error.message;}
 job.busy=false;
 if(currentPetHighlights(state))drawPetAlbum();
}
async function readPetHighlightSync(d,state){
 const job=state.sync;
 const loaded=await refreshPetAlbum(d,job.day);
 if(!currentPetHighlights(state))return;
 const archived=loaded&&petAlbum?.selected?.day===job.day&&petAlbum.selected.review==='original';
 if(archived)state.items.find(item=>item.day===job.day).archived=true;
 Object.assign(job,{busy:false,pending:!archived,message:archived?'小佩原版已归档，可以播放。':'暂未读到归档，请稍后刷新结果。'});
 drawPetAlbum();
 if(archived)app.querySelector('[data-pet-review]')?.focus();
}
async function viewArchivedPetHighlight(d,day){
 const state=petHighlights;
 if(!currentPetHighlights(state)||!state.items?.some(item=>item.day===day&&petHighlightArchived(item)))return;
 const loaded=await refreshPetAlbum(d,day);
 if(!loaded||!currentPetHighlights(state))return;
 if(petAlbum?.selected?.day===day&&petAlbum.selected.review==='original')app.querySelector('[data-pet-review]')?.focus();
 else toast('暂未读取到当天归档的小佩原版。');
}
function openPetAlbum(d,filter='all',day=''){
 petFilter=Object.hasOwn(petEventNames,filter)?filter:'all';
 petPage='album';draw();window.scrollTo(0,0);
 return refreshPetAlbum(d,day);
}

async function petSend(path,payload){
 if(working||controlPending)return false;
 const before=session;
 controlPending=true;
 try{
  const result=await api(path,payload);
  if(before!==session)return false;
  data=result.home||result;refreshFailed=false;lastRefresh=Date.now();
  if(path==='petkit-action')toast(result.message||(result.recorded?'出粮记录已有更新':result.confirmed?'设备状态已更新':'已提交，请以设备状态为准。'));
  else toast('维护记录已保存');
  return true;
 }finally{controlPending=false;}
}
async function petHandleForm(form){
 const d=device(detail);
 if(!d?.petkit||working||controlPending)return;
 const before=session,submit=form.querySelector('button[type="submit"]'),fields=new FormData(form);
 submit.disabled=true;
 try{
  if(form.dataset.petForm==='feed'){
   const hopper=Number(fields.get('hopper')),amount=Number(fields.get('amount'));
   if(!confirm(`现在从 ${hopper} 号仓加餐 ${amount} 份？`))return;
   if(!petFeedRequest||petFeedRequest.hopper!==hopper||petFeedRequest.amount!==amount){
    const nonce=globalThis.crypto?.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(18)),x=>x.toString(16).padStart(2,'0')).join('');
    petFeedRequest={device:d.id,action:'feed',hopper,amount,nonce};
   }
   if(await petSend('petkit-action',petFeedRequest)&&detail===d.id){petFeed=false;petFeedRequest=null;}
  }else if(form.dataset.petForm==='setting'){
   await petSend('petkit-action',{device:d.id,action:'setting',key:form.dataset.key,value:fields.get('value')});
  }else{
   const [hour,minute]=String(fields.get('time')).split(':').map(Number);
   const weekdays=fields.getAll('weekdays').map(Number);
   if(!weekdays.length)return toast('请选择至少一个重复日期。');
   if(await petSend('petkit-action',{device:d.id,action:'meal',kind:petMeal.row?'edit':'add',key:petMeal.row?.key,
     revision:petMeal.revision,label:fields.get('label'),hour,minute,weekdays,
     values:[Number(fields.get('hopper1')),Number(fields.get('hopper2'))]})&&detail===d.id)petMeal=null;
  }
  if(detail===d.id&&before===session)draw();
 }catch(error){if(before===session)failure(error);}
 finally{submit.disabled=false;}
}

async function petHandleClick(button){
 const current=device(detail),action=button.dataset.pet;
 if(!current?.petkit)return;
 if(action==='album'){
  const d=device(button.dataset.feeder);
  if(!d)return;
  const same=detail===d.id&&petPage==='album';
  if(same)return;
  resetPetkitDetail();detail=d.id;return openPetAlbum(d);
 }
 if(action==='device'){resetPetkitDetail();draw();return;}
 if(action==='reload-album'){petVideo=null;return refreshPetAlbum(current);}
 if(action==='album-today')return refreshPetAlbum(current,petAlbum.today);
 if(action==='open-petkit-app'){native?.openPetkitApp?.();return;}
 if(action==='list-highlights')return listPetHighlights(current);
 if(action==='close-highlights'){petHighlights=null;drawPetAlbum();return;}
 if(action==='sync-highlight')return syncPetHighlight(current,button.dataset.day);
 if(action==='view-highlight')return viewArchivedPetHighlight(current,button.dataset.day);
 if(action==='refresh-highlight-sync'){
  const state=petHighlights;
  if(!currentPetHighlights(state)||!state.sync?.pending||state.sync.busy)return;
  state.sync.busy=true;drawPetAlbum();
  return readPetHighlightSync(current,state);
 }
 if(action==='album-filter'){
  if(Object.hasOwn(petEventNames,button.dataset.petFilter)){petFilter=button.dataset.petFilter;drawPetAlbum();}
  return;
 }
 if(action==='start-live'){
  if(button.disabled||typeof petkitLive==='undefined')return;
  const starting=petkitLive.start(current.id,{retry:button.hasAttribute('data-retry-live')});
  button.closest('.pet-camera-card')?.scrollIntoView({block:'start'});
  return starting;
 }
 if(action==='feed'||action==='cancel-feed'){petFeed=action==='feed';petFeedRequest=null;draw();return;}
 if(action==='add-meal'||action==='edit-meal'||action==='cancel-meal'){
  petMeal=action==='cancel-meal'?null:{row:current.petkit.plan.schedule[Number(button.dataset.index)],revision:current.petkit.plan.revision};draw();return;
 }
 if(action==='camera'){
  if(petCamera?.loading||button.disabled)return;
  const state={...petCamera,loading:true,error:''};petCamera=state;draw();
  try{Object.assign(state,await api('petkit-camera',{device:current.id}));}catch(error){state.error=error.message;}
  state.loading=false;
  if(petCamera===state&&detail===current.id)draw();
  return;
 }
 if(action==='close-camera'){petCamera=null;draw();return;}
 if(action==='ha-live'){
  const address=new URL(data.haUi||(native?native.address():location.origin));
  if(!data.haUi)address.port='8123';
  if(native?.viewPetkitCamera){native.viewPetkitCamera(address.href,current.petkit.haDevice);return;}
  const target=new URL('/config/devices/device/'+current.petkit.haDevice,address);
  if(['http:','https:'].includes(target.protocol))window.open(target.href,'_blank','noopener,noreferrer');
  return;
 }
 if(action==='preview')return petOpenPlayer(current,button.dataset.name);
 if(action==='previous-clip'||action==='next-clip')return selectPetClip(current,petVideo.index+(action==='next-clip'?1:-1));
 if(action==='download'){
  const playing=petVideo,day=playing.day,name=button.dataset.name;
  if(native){
   if(!native.savePetkitToGallery)return toast('请更新栖家 Android 后将视频保存到系统相册。');
   native.savePetkitToGallery(assetPath(current,day,name)+'/download',`${name}-${day}.mp4`);
   return;
  }
  button.disabled=true;
  try{
   const url=await petMediaUrl(current,day,name,true);
   if(petVideo!==playing||detail!==current.id||petPage!=='player')return;
   const link=document.createElement('a');link.href=url;link.download='';link.click();
  }catch(error){
   if(session)toast(error.message);
  }finally{button.disabled=false;}
  return;
 }
 if(working||controlPending)return;
 const deviceId=current.id;
 let path='petkit-action',payload={device:deviceId,action};
 if(action==='clean'||action==='water'){path='petkit-care';payload={device:deviceId,kind:action};}
 if(action==='filter'&&!confirm('请确认已经换上新滤芯。继续会重置滤芯寿命。'))return;
 if(action==='desiccant'&&!confirm('请确认已更换干燥剂。继续会重置剩余天数。'))return;
 if(action==='cancel-feed-command'&&!confirm('停止这次手动出粮？'))return;
 if(action==='food-replenished'&&!confirm('请确认已向喂食器补粮。继续会向设备发送补粮完成指令。'))return;
 if(action==='skip-meal'||action==='undo-skip'){
  payload.at=Number(button.dataset.at);payload.key=button.dataset.key;
  if(action==='skip-meal'&&!confirm(`取消 ${petDay.format(payload.at)} ${petClock.format(payload.at)} 这一次出粮？重复计划仍照常执行。`))return;
 }
 if(action==='switch'){
  payload.key=button.dataset.key;payload.value=button.dataset.value==='true';
  if(!payload.value&&payload.key==='power'&&!confirm('暂停供水？请确保宠物可以喝到水。'))return;
  if(!payload.value&&payload.key==='planEnabled'&&!confirm('暂停整份喂食计划？'))return;
 }
 if(action==='remove-meal'){
  if(!petMeal?.row||!confirm(`删除「${petMeal.row.label||'这次喂食'}」？`))return;
  payload={device:deviceId,action:'meal',kind:'remove',revision:petMeal.revision,key:petMeal.row.key};
 }
 button.disabled=true;
 try{
  if(await petSend(path,payload)&&detail===deviceId){
   if(action==='remove-meal')petMeal=null;
   if(action==='switch'&&payload.key==='camera'&&!payload.value)petCamera=null;
  }
 }
 finally{button.disabled=false;if(detail===deviceId&&session)draw();}
}

function petContentReady(current){
 if(!current?.petkit)return;
 if(petPage==='album'){
  void showPetCover(current);
  for(const image of app.querySelectorAll('[data-pet-thumb]')){
   image.addEventListener('error',()=>{image.hidden=true;},{once:true});
   if(image.complete&&!image.naturalWidth)image.hidden=true;
  }
  for(const field of app.querySelectorAll('[data-pet-date]'))field.addEventListener('change',()=>{
   const [year,month]=petDate.split('-'),value=field.value;
   const prefix={year:value+'-',month:`${year}-${value}-`,day:`${year}-${month}-${value}`}[field.dataset.petDate];
   const date=petAlbum.days.find(date=>date.startsWith(prefix));
   if(date&&date!==petDate)void refreshPetAlbum(current,date);
  });
  return;
 }
 if(petPage!=='player')return;
 const stage=app.querySelector('.pet-video-stage'),media=stage.querySelector('video, img');
 const mediaError=()=>{
  const message=app.querySelector('[data-pet-video-error]');
  if(message){message.hidden=false;message.textContent=media?.tagName==='IMG'?'照片暂时无法显示，可切换影像或返回相册重试。':'视频暂时无法播放，可切换影像或返回相册重试。';}
 };
 media?.addEventListener('error',mediaError);
 if(media?.tagName==='IMG'&&media.complete&&!media.naturalWidth)mediaError();
 let touch=null;
 stage.addEventListener('touchstart',event=>{
  const start=event.touches[0];
  touch=event.touches.length===1&&(media?.tagName==='IMG'||start.clientY<stage.getBoundingClientRect().bottom-40)?start:null;
 },{passive:true});
 stage.addEventListener('touchend',event=>{
  if(!touch)return;
  const end=event.changedTouches[0],dx=end.clientX-touch.clientX,dy=end.clientY-touch.clientY;
  touch=null;
  if(Math.abs(dx)>=50&&Math.abs(dx)>Math.abs(dy)*1.5)void selectPetClip(current,petVideo.index+(dx<0?1:-1));
 },{passive:true});
 stage.addEventListener('touchcancel',()=>{touch=null;},{passive:true});
}
