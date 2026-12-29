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
  const hint=slot?.parentElement?.querySelector('[data-pet-live-hint]');
  if(hint)hint.hidden=!!active;
 }
 function mount(next,id){
  slot=next;device=id;
  if(!active)return;
  if(!slot||id!==active.device||slot.hasAttribute('data-blocked')&&!active.checking){close();return;}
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
 function stop(id,failed=false){
  if(!id)return;
  const body={id,secure};
  if(failed||window.NestAndroid)return api('petkit-live/stop',body).catch(()=>{});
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
  const stopped=stop(state.id,state.failed);
  state.id=null;
  return stopped;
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
  const stopped=release(state);
  // Android and native HLS players don't expose media response bodies.
  stopped?.then(result=>{
   if(active===state&&result?.reason)state.status.textContent=result.reason;
  });
  state.video.hidden=true;
  state.audio.hidden=true;
  state.full.hidden=true;
  state.resume.hidden=true;
  state.status.classList.add('pet-warning');
  state.retry.hidden=false;
  state.status.textContent=message;
 }
 function mediaIssue(video){
  switch(video.error?.code){
   case 1:return '直播播放已取消。';
   case 2:return '网络中断，无法继续加载直播画面。';
   case 3:return '当前设备无法解码这路直播视频。';
   case 4:return '无法加载直播源，或当前设备不支持该视频格式。';
   default:return '播放器无法播放这路直播。';
  }
 }
 function streamIssue(error){
  const code=error.response?.code;
  if(code===401||code===403)return '直播访问被拒绝，请检查登录状态。';
  if(code===404)return '直播地址已失效或相机未提供视频流。';
  if(code===429)return '直播请求过多，请稍后重试。';
  if(code===426)return '请先更新栖家应用再观看直播。';
  if(error.type==='mediaError')return '播放器无法解码直播数据，请检查视频格式。';
  if(/timeout/i.test(error.details))return '加载直播数据超时，请检查网络和相机状态。';
  if(/parsing/i.test(error.details))return '播放器无法解析直播清单。';
  if(error.type==='networkError')return code?'加载直播数据失败（HTTP '+code+'）。':'无法加载直播数据，请检查网络连接。';
  return '播放器处理直播数据时出错。';
 }
 function play(state){
  if(active!==state||state.failed)return;
  void state.video.play().catch(error=>{
   if(active!==state||state.failed||error.name==='AbortError')return;
   if(error.name!=='NotAllowedError'){fail(state,mediaIssue(state.video));return;}
   state.status.textContent='点击「播放」继续';
   state.resume.hidden=false;
  });
 }
 async function start(id,{retry=false}={}){
  if(document.hidden||!slot||device!==id||active&&(!retry||!active.failed))return;
  close();
  const panel=document.createElement('section'),status=document.createElement('p'),video=document.createElement('video');
  panel.className='petkit-live';
  status.className='petkit-live-status';
  status.setAttribute('role','status');
  status.textContent=retry?'正在重新检查相机状态…':'正在连接直播…';
  video.hidden=retry;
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
  const retryButton=action('重试',()=>{
   if(active===state&&state.failed)void start(id,{retry:true});
  });
  retryButton.className='primary';
  const resume=action('播放',()=>play(state));
  const finish=action('关闭直播',()=>{close();slot?.parentElement?.querySelector('[data-pet="start-live"]')?.focus();});
  const state={device:id,panel,status,video,audio,full,retry:retryButton,resume,checking:retry};
  audio.disabled=true;
  full.disabled=true;
  retryButton.hidden=true;
  resume.hidden=true;
  actions.append(audio,full,resume,retryButton,finish);
  panel.append(status,video,actions);
  active=state;
  slot.append(panel);
  updateButton();
  finish.focus({preventScroll:true});
  panel.addEventListener('fullscreenchange',()=>{full.textContent=isFullscreen()?'退出全屏':'全屏';});
  video.addEventListener('playing',()=>{
   if(active!==state||state.failed)return;
   state.played=true;
   audio.disabled=false;
   full.disabled=!(document.fullscreenEnabled&&panel.requestFullscreen)&&!video.webkitSupportsFullscreen;
   resume.hidden=true;
   status.textContent='直播中';
  });
  video.addEventListener('waiting',()=>{
   if(status.textContent==='直播中')status.textContent='直播正在缓冲…';
  });
  video.addEventListener('ended',()=>fail(state,'相机直播流已结束。'));
  video.addEventListener('error',()=>fail(state,mediaIssue(video)));
  const useNative=!window.NestAndroid&&video.canPlayType('application/vnd.apple.mpegurl');
  if(!useNative&&!window.Hls?.isSupported()){
   fail(state,'此设备暂不支持内嵌直播，可在 Home Assistant 查看直播。');
   return;
  }
  let time=0,lastProgress=performance.now();
  state.timer=setInterval(()=>{
   if(video.currentTime!==time){time=video.currentTime;lastProgress=performance.now();}
   if(performance.now()-lastProgress>(state.id?30_000:state.checking?25_000:15_000))
    fail(state,state.checking?'刷新设备状态超时，请检查家庭服务连接。':
     !state.id?'请求直播地址超时，请检查家庭服务连接。':
     state.played?'直播画面长时间未更新，请检查网络和相机状态。':'等待首帧画面超时，请检查小佩集成和相机状态。');
  },1000);
  try{
   if(retry){
    const next=await api('sync',{});
    if(active!==state||state.failed)return;
    state.checking=false;
    data=next;lastRefresh=Date.now();refreshFailed=false;
    draw();
    if(active!==state)return;
    if(document.hidden){close();return;}
    video.hidden=false;
    status.textContent='正在重新连接直播…';
    lastProgress=performance.now();
   }
   const result=await api('petkit-live/start',{device:id,secure});
   if(!/^[a-f0-9]{32}$/.test(result.id))throw Error('家庭服务未返回有效的直播地址。');
   if(active!==state||state.failed){stop(result.id);return;}
   state.id=result.id;
   status.textContent='正在等待相机画面…';
   lastProgress=performance.now();
   const source=new URL('api/petkit-live/'+state.id+'/master_playlist.m3u8',document.baseURI).href;
   if(useNative){video.src=source;play(state);return;}
   // Allow the server's 22-second first-segment timeout to report the cause.
   const hls=new window.Hls({enableWorker:false,backBufferLength:12,liveSyncDurationCount:2,
    manifestLoadPolicy:{default:{maxTimeToFirstByteMs:26_000,maxLoadTimeMs:28_000,timeoutRetry:null,errorRetry:null}}});
   state.hls=hls;
   hls.on(window.Hls.Events.MANIFEST_PARSED,()=>play(state));
   hls.on(window.Hls.Events.ERROR,(_event,error)=>{
    if(error.fatal)fail(state,streamIssue(error));
   });
   hls.loadSource(source);
   hls.attachMedia(video);
  }catch(error){
   const reason=error.name==='Error'&&error.message||'无法连接家庭服务，请检查网络后重试。';
   fail(state,state.id?'当前设备无法启动直播播放器。':reason);
  }
 }
 window.addEventListener('pagehide',close);
 document.addEventListener('visibilitychange',()=>{if(document.hidden&&!isFullscreen())close();});
 return {detach,mount,close,start,isFullscreen};
})();
