'use strict';

function xiaomiMediaVariant(current){
 const profile=current.xiaomi||{};
 if(profile.infrared||current.controls?.some(group=>group.remote))return 'remote';
 return ['speaker','camera','doorbell'].includes(profile.kind)?profile.kind:'';
}

function xiaomiMediaReady(current){
 return !refreshFailed&&current.status==='online';
}

function xiaomiMediaUnavailable(current,missing){
 const message=refreshFailed?'暂时无法读取 Home Assistant 状态。':
   current.status==='offline'?'设备离线。':
   current.status==='online'?missing:'等待 Home Assistant 提供设备状态。';
 return '<p class="xiaomi-media-caption">'+esc(message)+'</p>';
}

function xiaomiMediaSections(title,content){
 return content?'<section class="xiaomi-media-section"><h3>'+esc(title)+'</h3>'+content+'</section>':'';
}

function xiaomiMediaHero(type,contents){
 return '<section class="xiaomi-media-hero xiaomi-media-'+type+'">'+contents+'</section>';
}

function xiaomiMediaSpeaker(current,opened){
 const {activity,metrics=[]}=current.xiaomi;
 const online=xiaomiMediaReady(current);
 const players=(current.controls||[]).filter(group=>group.entity.startsWith('media_player.'));
 const player=players.find(group=>group.available)||players[0];
 const omitted=new Map();
 const used=new Set();
 if(player)omitted.set(player.entity,used);
 const operation=key=>player?.operations.find(candidate=>candidate.key===key);
 const button=key=>{
   const op=operation(key);
   if(!op)return '';
   used.add(key);
   return xiaomiAction(current,player,op,op.label,undefined,{disabled:!online});
 };
 const pause=activity==='playing'&&operation('pause');
 const playback=pause||!operation('play')?'pause':'play';
 const transport=['previous_track',playback,'next_track'].map(button).join('');
 if(operation('play')&&operation('pause')){
   used.add('play');
   used.add('pause');
 }
 const title=online&&metrics.find(item=>item.label==='当前播放')?.value;
 const state=online&&homeDeviceText(homeDeviceStates,activity);
 const hero=xiaomiMediaHero('speaker-player',
   (state?'<div class="xiaomi-media-state">'+esc(state)+'</div>':
     xiaomiMediaUnavailable(current,'暂无可读取的播放状态。'))+
   (title?'<strong class="xiaomi-media-title">'+esc(title)+'</strong>':'')+
   (transport?'<div class="xiaomi-media-controls">'+transport+'</div>':''));

 const volume=operation('volume');
 const volumeMetric=online&&metrics.find(item=>item.label==='音量');
 const level=volumeMetric?[volumeMetric.value,volumeMetric.unit].filter(Boolean).join(' '):'';
 let volumeControls='';
 if(volume){
   used.add(volume.key);
   used.add('volume_down');
   used.add('volume_up');
   const enabled=online&&player.available&&!controlPending&&!working&&volume.enabled!==false;
   if(online&&Number.isFinite(volume.value)&&volume.value>=volume.min&&volume.value<=volume.max){
     const id='xiaomi-volume-'+current.id;
     volumeControls='<form class="control-editor xiaomi-media-volume" data-control="volume" data-control-entity="'+
       esc(player.entity)+'" data-target="'+esc(current.id)+'"><label for="'+esc(id)+'">音量</label>'+
       '<output for="'+esc(id)+'">'+esc(volume.value+' '+volume.unit)+'</output>'+
       '<input id="'+esc(id)+'" data-xiaomi-range type="range" name="value" min="'+esc(volume.min)+
       '" max="'+esc(volume.max)+'" step="'+esc(volume.step)+'" value="'+esc(volume.value)+'"'+
       (enabled?'':' disabled')+'></form>';
   }else{
     volumeControls=controlEditor(current,player,{...volume,value:null},enabled);
   }
 }else{
   const relative=['volume_down','volume_up'].map(button).join('');
   volumeControls=(level?'<p class="xiaomi-media-caption">当前音量 '+esc(level)+'</p>':'')+
     (relative?'<div class="xiaomi-media-controls">'+relative+'</div>':'');
 }
 const mute=operation('mute');
 if(mute&&['on','off'].includes(mute.value)&&mute.choices.includes('on')&&mute.choices.includes('off')){
   used.add(mute.key);
   const muted=mute.value==='on';
   volumeControls+='<div class="xiaomi-media-setting"><span>静音</span>'+
     xiaomiAction(current,player,mute,muted?'取消静音':'静音',muted?'off':'on',{
       pressed:muted,disabled:!online
     })+'</div>';
 }
 return hero+xiaomiMediaSections('音量',volumeControls)+
   homeDevicePanel(current,'media-settings','音箱设置',xiaomiSettingRows(current,omitted),opened);
}

function xiaomiMediaEventName(entry){
 if(Object.hasOwn(homeDeviceEventNames,entry.event))return homeDeviceEventNames[entry.event];
 return entry.label||entry.event||'设备事件';
}

function xiaomiMediaEventTime(entry,prefix=''){
 if(!Number.isFinite(entry.time))return '';
 return '<time datetime="'+esc(new Date(entry.time).toISOString())+'">'+esc(prefix+when(entry.time))+'</time>';
}

function xiaomiMediaCamera(current,opened,doorbell){
 const {activity,events=[],metrics=[],charging,storageWarning,cameraPowerEntity}=current.xiaomi;
 const online=xiaomiMediaReady(current);
 const sorted=online?[...events].filter(entry=>Number.isFinite(entry.time)).sort((a,b)=>b.time-a.time):[];
 const latest=doorbell?sorted.find(entry=>/^(?:doorbell|doorbell_pressed|ring)$/i.test(entry.event)||
   /按铃|门铃响/.test(entry.label)):sorted[0];
 const omitted=new Set();
 const cameraSwitch=!doorbell&&(current.controls||[]).find(group=>
   group.entity.startsWith('switch.')&&group.operations.some(op=>op.kind==='power')&&
   (cameraPowerEntity?group.entity===cameraPowerEntity:/摄像机控制\s*开关$/.test(group.name)));
 const power=cameraSwitch&&cameraSwitch.operations.find(op=>op.kind==='power');
 let primary='';
 if(power){
   const on=power.value===true;
   const supports=on?power.canTurnOff:power.canTurnOn;
   omitted.add(cameraSwitch.entity);
   primary=xiaomiAction(current,cameraSwitch,power,on?'关闭':'开启',!on,{
     className:'xiaomi-media-primary',ariaLabel:on?'关闭摄像机':'开启摄像机',
     pressed:online&&cameraSwitch.available?on:undefined,disabled:!online||!supports
   });
 }
 const battery=online&&metrics.find(item=>item.label==='电量');
 const state=doorbell?[battery?'电量 '+[battery.value,battery.unit].filter(Boolean).join(' '):'',
   online&&typeof charging==='boolean'?(charging?'充电中':'未充电'):''].filter(Boolean).join(' · '):
   online&&({on:'摄像机已开启',off:'摄像机已关闭'}[activity]||homeDeviceText(homeDeviceStates,activity));
 const cameraTop=state||primary?'<div class="xiaomi-media-topline">'+
   (state?'<span class="xiaomi-media-state">'+esc(state)+'</span>':'')+primary+'</div>':'';
 const event=latest?'<div class="xiaomi-media-event"><strong class="xiaomi-media-title">'+
   esc(xiaomiMediaEventName(latest))+'</strong>'+xiaomiMediaEventTime(latest,doorbell?'最近按铃 · ':'最近上报 · ')+'</div>':
   xiaomiMediaUnavailable(current,doorbell?'暂无可读取的按铃事件。':'暂无可读取的设备事件。');
 const warning=online&&storageWarning?'<p class="xiaomi-media-warning">'+esc(storageWarning)+'</p>':'';
 const other=sorted.filter(entry=>entry!==latest).map(entry=>'<div class="xiaomi-media-event-row"><dt>'+
   esc(xiaomiMediaEventName(entry))+'</dt><dd>'+xiaomiMediaEventTime(entry)+'</dd></div>').join('');
 return xiaomiMediaHero('event-preview',cameraTop+event+warning)+
   xiaomiMediaSections(latest?'其他最近事件':'最近事件',other?'<dl class="xiaomi-media-events">'+other+'</dl>':'')+
   homeDevicePanel(current,'media-settings',doorbell?'门铃设置':'监控设置',xiaomiSettingRows(current,omitted),opened);
}

function xiaomiMediaRemote(current){
 const groups=(current.controls||[]).filter(group=>group.remote&&group.operations.some(op=>op.key==='press'&&op.kind==='action'));
 const buttons=new Map(groups.map(group=>[group.name,group]));
 const key=(name,label=name,className='')=>{
   const group=buttons.get(name);
   if(!group)return '';
   const op=group.operations.find(candidate=>candidate.key==='press'&&candidate.kind==='action');
   return xiaomiAction(current,group,op,label,undefined,{className,ariaLabel:name});
 };
 const pair=(className,...contents)=>contents.some(Boolean)?'<div class="xiaomi-remote-pair '+className+'">'+contents.join('')+'</div>':'';
 const rocker=(name,label)=>{
   const up=key(name+' +','+','xiaomi-remote-plus');
   const down=key(name+' −','−','xiaomi-remote-minus');
   return up||down?'<div class="xiaomi-remote-rocker">'+up+'<span>'+label+'</span>'+down+'</div>':'';
 };
 const message=xiaomiRemoteMessage(current);
 const ready=!refreshFailed&&groups.some(group=>group.available);
 const feedback=groups.length&&!ready?'暂时无法发送红外指令。':message||'单向红外 · 电视状态不回传';
 const status='<p class="xiaomi-remote-status" role="status">'+esc(feedback)+'</p>';
 if(!groups.length)return '<p class="xiaomi-media-caption">Home Assistant 暂未提供此设备的红外按键。</p>'+status;
 return '<section class="xiaomi-remote" aria-label="电视遥控器">'+
   pair('xiaomi-remote-power',key('开机'),key('关机','关机','xiaomi-remote-off'))+
   pair('xiaomi-remote-rockers',rocker('音量','VOL'),rocker('频道','CH'))+
   pair('xiaomi-remote-sound',key('静音'),key('取消静音'))+
   key('切换输入源','切换输入源','xiaomi-remote-input')+'</section>'+status;
}

function xiaomiMediaDetails(current,opened){
 switch(xiaomiMediaVariant(current)){
   case 'speaker': return xiaomiMediaSpeaker(current,opened);
   case 'camera': return xiaomiMediaCamera(current,opened,false);
   case 'doorbell': return xiaomiMediaCamera(current,opened,true);
   case 'remote': return xiaomiMediaRemote(current);
   default: return '';
 }
}
