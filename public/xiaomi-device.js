'use strict';

let xiaomiUsageDevice=0, xiaomiPowerDialog=null, xiaomiAdjustment=null, xiaomiRemoteResult=null;

function xiaomiAction(device,group,operation,label,value,{className='',ariaLabel,pressed,disabled=false,coalesce=false,step}={}){
 const available=group.available&&!refreshFailed&&!working&&!controlPending&&!disabled&&
   (operation.kind!=='power'||(value?operation.canTurnOn:operation.canTurnOff));
 const typed=value===undefined?'':' data-xiaomi-value="'+esc(JSON.stringify(value))+'"';
 const adjust=coalesce&&Number.isFinite(operation.value)?
   ' data-xiaomi-adjust="'+esc(JSON.stringify([operation.value,operation.min,operation.max,operation.step,step]))+'"':'';
 return '<button type="button" class="'+esc(className)+'" data-control="'+esc(operation.key)+'" data-control-entity="'+esc(group.entity)+
   '" data-target="'+device.id+'"'+typed+adjust+
   (group.remote?' data-xiaomi-remote="'+esc(operation.label)+'"':'')+
   (operation.confirm?' data-control-confirm="'+esc(operation.confirm)+'"':'')+
   (typeof pressed==='boolean'?' aria-pressed="'+pressed+'"':'')+
   (ariaLabel?' aria-label="'+esc(ariaLabel)+'"':'')+(available?'':' disabled')+'>'+esc(label)+'</button>';
}

function xiaomiSettingRows(device,omittedGroups){
 return (device.controls??[]).map(group=>{
   const omitted=omittedGroups?.get?.(group.entity);
   if(omittedGroups instanceof Set&&omittedGroups.has(group.entity))return '';
   const operations=group.operations.filter(op=>!omitted?.has(op.key));
   if(!operations.length)return '';
   return '<div class="xiaomi-setting-group"><h3>'+esc(group.name)+'</h3>'+
     operations.map(op=>controlEditor(device,group,op,group.available&&!working&&!controlPending&&!refreshFailed)).join('')+'</div>';
 }).join('');
}

function xiaomiRemoteMessage(device){
 return xiaomiRemoteResult?.device===device.id?xiaomiRemoteResult.text:'单向红外 · 电视状态不回传';
}

function xiaomiPlugMetric(value,unit){
 if(!Number.isFinite(value))return '<span class="sub">暂无数据</span>';
 const precision=unit==='W'?1:unit==='度'?2:0;
 return esc(new Intl.NumberFormat('zh-CN',{maximumFractionDigits:precision}).format(value))+' <small>'+unit+'</small>';
}

const xiaomiEnergyLabel=Object.freeze({
 today:'今日用电',month:'本月用电',last30Days:'近一个月用电',yesterday:'昨日用电',
});

function xiaomiPlugEnergy(usage,key){
 const label=xiaomiEnergyLabel[key];
 const period=key==='last30Days'?'最近 30 天，含今天':'';
 const value=usage?.[key+'EnergyKWh'];
 const estimated=Number.isFinite(value)&&usage.energySources?.[key]==='estimated';
 const info=[period,estimated?'估算':''].filter(Boolean).join(' · ');
 return '<div><dt>'+label+(info?'<small>'+info+'</small>':'')+'</dt><dd>'+xiaomiPlugMetric(value,'度')+'</dd></div>';
}

function xiaomiPlugDetails(device,opened){
 const group=device.controls?.find(item=>item.entity===device.xiaomi.plug?.switch);
 const power=group?.operations.find(op=>op.key==='power');
 const available=power&&group.available&&!refreshFailed;
 const change=available&&(power.value?power.canTurnOff:power.canTurnOn);
 const usage=device.xiaomi.plugUsage;
 const rows=xiaomiSettingRows(device,new Set(group?[group.entity]:[]));
 return '<section class="xiaomi-plug-hero'+(available&&power.value?' powered':'')+'" aria-label="插座供电">'+
   '<strong>'+(!available?'供电状态未知':power.value?'插座通电':'插座已断电')+'</strong>'+
   (change?'<button type="button" class="primary" data-xiaomi-plug-power="'+device.id+'" aria-haspopup="dialog"'+
     (working||controlPending?' disabled':'')+'>'+(power.value?'断电':'通电')+'</button>':'')+'</section>'+
   '<section class="xiaomi-plug-meters"><div class="row between"><h2>用电概览</h2><button type="button" data-xiaomi-usage="'+device.id+'">查看更多 <span aria-hidden="true">›</span></button></div>'+
   '<dl class="xiaomi-plug-overview">'+xiaomiPlugEnergy(usage,'today')+xiaomiPlugEnergy(usage,'month')+
   '<div><dt>当前功率</dt><dd>'+xiaomiPlugMetric(refreshFailed?null:usage?.currentPowerW,'W')+'</dd></div></dl></section>'+
   homeDevicePanel(device,'xiaomi-plug-settings','设备设置',rows,opened);
}

function xiaomiPlugUsageView(device){
 const usage=device.xiaomi.plugUsage;
 return '<article class="home-device-detail xiaomi-device xiaomi-plug-usage"><div class="home-device-heading"><div>'+
   '<p class="sub">'+esc(device.name)+'</p><h1>用电详情</h1></div></div>'+
   '<section class="xiaomi-plug-current"><h2>当前功率</h2><strong>'+xiaomiPlugMetric(refreshFailed?null:usage?.currentPowerW,'W')+'</strong></section>'+
   '<dl class="xiaomi-plug-usage-list">'+xiaomiPlugEnergy(usage,'today')+xiaomiPlugEnergy(usage,'last30Days')+
   xiaomiPlugEnergy(usage,'yesterday')+'<div><dt>今日开关次数</dt><dd>'+
   xiaomiPlugMetric(usage?.todaySwitchTransitions,'次')+'</dd></div></dl></article>';
}

function openXiaomiPower(deviceId){
 if(xiaomiPowerDialog||working||controlPending||refreshFailed)return;
 const current=device(deviceId);
 const group=current?.controls?.find(item=>item.entity===current.xiaomi?.plug?.switch);
 const power=group?.operations.find(op=>op.key==='power');
 if(!power||!group.available||!(power.value?power.canTurnOff:power.canTurnOn))return;
 const on=!power.value,action=on?'通电':'断电';
 const dialog=document.createElement('dialog');
 dialog.className='xiaomi-power-dialog';
 dialog.setAttribute('aria-labelledby','xiaomi-power-title');
 dialog.innerHTML='<h2 id="xiaomi-power-title">确认'+action+'？</h2><p><strong>'+esc(current.name)+'</strong><br>'+
   (on?'接在插座上的设备可能随即启动。':'插座会停止给连接的设备供电。')+'</p>'+
   '<div class="row"><button type="button" data-cancel autofocus>取消</button>'+
   xiaomiAction(current,group,power,'确认'+action,on,{className:'primary'})+'</div>';
 dialog.dataset.device=String(deviceId);
 dialog.addEventListener('cancel',event=>{event.preventDefault();closeXiaomiPower();});
 dialog.querySelector('[data-cancel]').addEventListener('click',()=>closeXiaomiPower());
 dialog.querySelector('[data-control]').addEventListener('click',event=>{
   const button=event.currentTarget;
   event.stopPropagation();
   closeXiaomiPower(false);
   void sendControl(button,on,true);
 });
 xiaomiPowerDialog=dialog;
 document.body.append(dialog);
 dialog.showModal();
}

function closeXiaomiPower(restore=true){
 if(!xiaomiPowerDialog)return false;
 const dialog=xiaomiPowerDialog;
 xiaomiPowerDialog=null;
 dialog.close();
 dialog.remove();
 if(restore)app.querySelector('[data-xiaomi-plug-power="'+dialog.dataset.device+'"]')?.focus({preventScroll:true});
 return true;
}

function clearXiaomiAdjustment(){
 clearTimeout(xiaomiAdjustment?.timer);
 xiaomiAdjustment=null;
}

function resetXiaomiDevice(){
 xiaomiUsageDevice=0;
 xiaomiRemoteResult=null;
 clearXiaomiAdjustment();
 closeXiaomiPower(false);
}

function queueXiaomiAdjustment(button){
 if(working||controlPending||refreshFailed)return;
 const [initial,min,max,step,direction]=JSON.parse(button.dataset.xiaomiAdjust);
 const field=button.dataset.target+'|'+button.dataset.controlEntity+'|'+button.dataset.control;
 if(xiaomiAdjustment&&xiaomiAdjustment.field!==field)return;
 const previous=xiaomiAdjustment?.value??initial;
 const value=Number(Math.max(min,Math.min(max,previous+step*direction)).toFixed(8));
 clearXiaomiAdjustment();
 const status=app.querySelector('[data-xiaomi-adjust-status]');
 if(value===initial){
   if(status)status.textContent='';
   return;
 }
 if(status)status.textContent='将设为 '+value+'°';
 const timer=setTimeout(()=>{
   clearXiaomiAdjustment();
   if(detail===Number(button.dataset.target))void sendControl(button,value);
 },280);
 xiaomiAdjustment={field,value,timer};
}
