'use strict';
const petkitLive=(()=>{
 let slot,device,active,focused;
 const secure=location.protocol==='https:';
 const parking=document.createElement('div');
 parking.hidden=true;
 document.body.append(parking);

 function move(parent,node){
  if(parent.moveBefore&&node.isConnected)parent.moveBefore(node,null);
  else parent.append(node);
 }
 function detach(){
  focused=active?.panel.contains(document.activeElement)?document.activeElement:null;
  if(active?.panel.isConnected)move(parking,active.panel);
  slot=null;
 }
 function updateButton(){
  const button=slot?.parentElement?.querySelector('[data-pet="start-live"]');
  if(button)button.hidden=!!active;
 }
 function mount(next,id){
  slot=next;device=id;
  if(!active)return;
  if(!slot||id!==active.device){close();return;}
  if(active.panel.parentElement!==slot){
   move(slot,active.panel);
   focused?.focus({preventScroll:true});
   if(active.id&&active.video.paused&&!active.failed)play(active);
  }
  updateButton();
 }
 function action(text,call){
  const button=document.createElement('button');
  button.type='button';
  button.textContent=text;
  button.addEventListener('click',call);
  return button;
 }
 function isFullscreen(){
  return !!active&&(document.fullscreenElement===active.panel||active.video.webkitDisplayingFullscreen===true);
 }
 function stop(id){
  if(!id)return;
  const body={id,secure};
  if(window.NestAndroid){void api('petkit-live/stop',body).catch(()=>{});return;}
  const token=sessionStorage.getItem('nest.token');
  if(token)void fetch('api/petkit-live/stop',{method:'POST',keepalive:true,
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)}).catch(()=>{});
 }
 function release(state){
  clearInterval(state.timer);
  state.hls?.destroy();
  state.hls=null;
  state.video.pause();
  if(document.fullscreenElement===state.panel)void document.exitFullscreen().catch(()=>{});
  if(state.video.webkitDisplayingFullscreen)state.video.webkitExitFullscreen?.();
  state.video.removeAttribute('src');
  state.video.load();
  stop(state.id);
  state.id=null;
 }
 function close(){
  if(!active)return;
  const state=active;
  active=null;
  release(state);
  state.panel.remove();
  updateButton();
 }
 function fail(state,message){
  if(active!==state||state.failed)return;
  state.failed=true;
  release(state);
  state.video.hidden=true;
  state.audio.hidden=true;
  state.full.hidden=true;
  state.resume.hidden=true;
  state.retry.hidden=false;
  state.status.textContent=message;
 }
 function play(state){
  void state.video.play().catch(error=>{
   if(active!==state||state.failed||error.name==='AbortError')return;
   if(error.name!=='NotAllowedError'){fail(state,'当前设备无法播放这路直播，请重试。');return;}
   state.status.textContent='点击「播放」继续';
   state.resume.hidden=false;
  });
 }
 async function start(id,{fromFailure=false}={}){
  if(!slot||device!==id||active?.device===id&&!fromFailure)return;
  close();
  const panel=document.createElement('section'),status=document.createElement('p'),video=document.createElement('video');
  panel.className='petkit-live';
  status.className='petkit-live-status';
  status.setAttribute('role','status');
  status.textContent='正在连接直播…';
  video.muted=true;
  video.playsInline=true;
  video.autoplay=true;
  video.disableRemotePlayback=true;
  video.setAttribute('aria-label','喂食器实时视频');
  const actions=document.createElement('div');
  actions.className='petkit-live-actions';
  const audio=action('开启声音',()=>{video.muted=!video.muted;audio.textContent=video.muted?'开启声音':'静音';});
  const full=action('全屏',async()=>{
   try{
    if(isFullscreen()){
     if(document.fullscreenElement===panel)await document.exitFullscreen();
     else video.webkitExitFullscreen?.();
    }else if(document.fullscreenEnabled&&panel.requestFullscreen)await panel.requestFullscreen();
    else video.webkitEnterFullscreen?.();
   }catch{
    if(video.webkitSupportsFullscreen)video.webkitEnterFullscreen();
   }
  });
  const retry=action('重试直播',()=>void start(id,{fromFailure:true}));
  const resume=action('播放',()=>play(state));
  const finish=action('关闭直播',()=>{close();slot?.parentElement?.querySelector('[data-pet="start-live"]')?.focus();});
  const state={device:id,panel,status,video,audio,full,retry,resume};
  audio.disabled=true;
  full.disabled=true;
  retry.hidden=true;
  resume.hidden=true;
  actions.append(audio,full,resume,retry,finish);
  panel.append(status,video,actions);
  active=state;
  slot.append(panel);
  updateButton();
  finish.focus({preventScroll:true});
  panel.addEventListener('fullscreenchange',()=>{full.textContent=isFullscreen()?'退出全屏':'全屏';});
  video.addEventListener('playing',()=>{
   if(active!==state||state.failed)return;
   audio.disabled=false;
   full.disabled=!(document.fullscreenEnabled&&panel.requestFullscreen)&&!video.webkitSupportsFullscreen;
   resume.hidden=true;
   status.textContent='直播中';
  });
  video.addEventListener('waiting',()=>{
   if(status.textContent==='直播中')status.textContent='直播正在缓冲…';
  });
  video.addEventListener('ended',()=>fail(state,'直播已中断，请重试。'));
  video.addEventListener('error',()=>fail(state,'直播暂时无法播放，请重试。'));
  const useNative=!window.NestAndroid&&video.canPlayType('application/vnd.apple.mpegurl');
  if(!useNative&&!window.Hls?.isSupported()){
   fail(state,'此设备暂不支持内嵌直播，可在 Home Assistant 查看直播。');
   return;
  }
  let time=0,lastProgress=performance.now();
  state.timer=setInterval(()=>{
   if(video.currentTime!==time){time=video.currentTime;lastProgress=performance.now();}
   if(performance.now()-lastProgress>(state.id?25_000:15_000))
    fail(state,'直播连接超时或已中断，请重试。');
  },1000);
  try{
   const result=await api('petkit-live/start',{device:id,secure});
   if(!/^[a-f0-9]{32}$/.test(result.id))throw Error('暂时无法连接小佩直播。');
   if(active!==state||state.failed){stop(result.id);return;}
   state.id=result.id;
   lastProgress=performance.now();
   const source=new URL('api/petkit-live/'+state.id+'/master_playlist.m3u8',document.baseURI).href;
   if(useNative){video.src=source;play(state);return;}
   const hls=new window.Hls({enableWorker:false,backBufferLength:12,liveSyncDurationCount:2});
   state.hls=hls;
   hls.on(window.Hls.Events.MANIFEST_PARSED,()=>play(state));
   hls.on(window.Hls.Events.ERROR,(_event,error)=>{
    if(error.fatal)fail(state,'直播已中断或当前设备无法解码，请重试。');
   });
   hls.loadSource(source);
   hls.attachMedia(video);
  }catch(error){fail(state,error.message||'暂时无法连接小佩直播，请重试。');}
 }
 window.addEventListener('pagehide',close);
 document.addEventListener('visibilitychange',()=>{if(document.hidden&&!isFullscreen())close();});
 return {detach,mount,close,start,isFullscreen};
})();
