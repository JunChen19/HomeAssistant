import {randomBytes,timingSafeEqual} from 'node:crypto';
import {cameraStreamPath} from './petkit.mjs';

const idleMs=45_000;
const idPattern=/^[a-f0-9]{32}$/;
const filePattern=/^(?:master_playlist\.m3u8|playlist\.m3u8|init\.mp4|segment\/\d{1,12}(?:\.\d{1,6})?\.m4s)$/;
export const petkitLivePath=/^\/api\/petkit-live\/([a-f0-9]{32})\/(master_playlist\.m3u8|playlist\.m3u8|init\.mp4|segment\/\d{1,12}(?:\.\d{1,6})?\.m4s)$/;

const problem=(status,message)=>Object.assign(new Error(message),{status});
const failed=()=>problem(502,'暂时无法读取小佩直播。请重试，或在 Home Assistant 查看直播。');
const ended=()=>problem(404,'小佩直播已关闭，请重新打开。');
const cookieName=id=>'nest_live_'+id;

function hlsQuery(search,file){
  if(!search.size)return '';
  const sequence=search.get('_HLS_msn'),part=search.get('_HLS_part');
  if(file!=='playlist.m3u8'||!/^\d{1,12}$/.test(sequence)||
     (part!==null&&!/^\d{1,6}$/.test(part))||search.size!==(part===null?1:2))
    throw problem(400,'小佩直播请求无效。');
  return '?'+new URLSearchParams({_HLS_msn:sequence,...(part!==null&&{_HLS_part:part})});
}

function validatedPlaylist(bytes){
  // HA serves relative paths in its master and media playlists. Reject any other
  // playlist shape so a player cannot follow a URL outside the lease.
  const contents=bytes.toString('utf8');
  const lines=contents.trimEnd().split(/\r?\n/);
  if(lines[0]!=='#EXTM3U')throw failed();
  for(const line of lines.slice(1)){
    if(!line)continue;
    if(!line.startsWith('#')){
      if(!filePattern.test(line.replace(/^\.\//,'')))throw failed();
      continue;
    }
    if(/^#EXT-X-(?:MAP|PART|PRELOAD-HINT):/.test(line)){
      const location=/\bURI="([^"]+)"/.exec(line);
      if(!location||!filePattern.test(location[1].replace(/^\.\//,''))||
         (line.match(/URI/gi)||[]).length!==1)throw failed();
      continue;
    }
    if(!/^#(?:EXTINF|EXT-X-(?:STREAM-INF|VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|PROGRAM-DATE-TIME|PART-INF|SERVER-CONTROL|START)):[^\r\n]*$/.test(line)&&
       !/^#EXT-X-(?:DISCONTINUITY|INDEPENDENT-SEGMENTS|GAP)$/.test(line))throw failed();
  }
  return bytes;
}

export function createPetkitLive({authorize,clock=Date.now}){
  const sessions=new Map(),leases=new Map();
  function release(lease){
    if(!lease)return;
    leases.delete(lease.id);
    if(sessions.get(lease.sessionHash)===lease)sessions.delete(lease.sessionHash);
    lease.controller.abort();
  }
  function find(id){
    const lease=leases.get(id);
    if(lease&&lease.until<=clock()){release(lease);return undefined;}
    return lease;
  }
  function stopSession(sessionHash){release(sessions.get(sessionHash));}
  const sweep=setInterval(()=>{
    for(const id of leases.keys())find(id);
  },5000);
  sweep.unref();
  function sessionForMedia(id,cookies=''){
    const lease=find(id);
    if(!lease)return '';
    const prefix=cookieName(id)+'=';
    const value=cookies.split(';').map(item=>item.trim()).find(item=>item.startsWith(prefix))?.slice(prefix.length);
    return idPattern.test(value)&&timingSafeEqual(Buffer.from(value),Buffer.from(lease.cookie))?lease.sessionHash:'';
  }
  async function start(uid,sessionHash,device,requestSignal){
    const connection=authorize(uid,device);
    stopSession(sessionHash);
    if(leases.size>=32)throw problem(503,'小佩直播连接过多，请稍后重试。');
    const lease={id:randomBytes(16).toString('hex'),cookie:randomBytes(16).toString('hex'),uid,device,sessionHash,
      connection,controller:new AbortController(),until:clock()+idleMs};
    leases.set(lease.id,lease);
    sessions.set(sessionHash,lease);
    const signal=AbortSignal.any([requestSignal,lease.controller.signal]);
    try{
      const {url,token,supervisor,entity}=connection;
      const path=await cameraStreamPath(url,token,supervisor,entity,signal);
      if(signal.aborted)throw ended();
      verify(lease,uid,sessionHash);
      lease.directory=path.slice(0,path.lastIndexOf('/')+1);
      return {id:lease.id,cookie:lease.cookie};
    }catch(error){
      release(lease);
      throw error.status?error:failed();
    }
  }
  function stop(sessionHash,id){
    if(typeof id!=='string'||!idPattern.test(id))throw problem(400,'小佩直播编号无效。');
    const lease=find(id);
    if(lease?.sessionHash===sessionHash)release(lease);
  }
  function verify(lease,uid,sessionHash){
    if(!lease||find(lease.id)!==lease||lease.uid!==uid||lease.sessionHash!==sessionHash)throw ended();
    let active;
    try{active=authorize(uid,lease.device);}catch(error){release(lease);throw error;}
    const saved=lease.connection;
    if(active.url!==saved.url||active.secret!==saved.secret||active.entity!==saved.entity){
      release(lease);
      throw ended();
    }
    lease.until=clock()+idleMs;
  }
  async function asset(uid,sessionHash,id,file,search,requestSignal){
    const query=hlsQuery(search,file);
    if(!filePattern.test(file))throw ended();
    const lease=find(id);
    verify(lease,uid,sessionHash);
    if(!lease.directory)throw ended();
    if((lease.requests||0)>=6)throw problem(429,'小佩直播请求过多，请稍后重试。');
    const {url,token}=lease.connection;
    const playlist=file.endsWith('.m3u8');
    const max=playlist?128*1024:file==='init.mp4'?512*1024:12*1024*1024;
    const signal=AbortSignal.any([requestSignal,lease.controller.signal,AbortSignal.timeout(22_000)]);
    lease.requests=(lease.requests||0)+1;
    try{
      const response=await fetch(url+lease.directory+file+query,{
        headers:{Authorization:'Bearer '+token},redirect:'error',signal,
      });
      if(!response.ok||!response.body){
        await response.body?.cancel();
        if(response.status===404)throw ended();
        if(response.status===400)throw problem(400,'实时分片暂不可用。');
        throw failed();
      }
      const parts=[];
      let size=0;
      for await(const part of response.body){
        size+=part.length;
        if(size>max)throw failed();
        parts.push(part);
      }
      verify(lease,uid,sessionHash);
      const bytes=Buffer.concat(parts,size);
      if(!bytes.length)throw failed();
      return {bytes:playlist?validatedPlaylist(bytes):bytes,type:playlist?'application/vnd.apple.mpegurl':'video/mp4'};
    }catch(error){
      throw error.status?error:lease.controller.signal.aborted?ended():failed();
    }finally{
      lease.requests--;
    }
  }
  return {start,stop,stopSession,asset,sessionForMedia};
}

export function petkitLiveCookie(id,value,secure){
  return cookieName(id)+'='+value+'; Max-Age='+(value?7200:0)+'; HttpOnly; SameSite=Strict'+(secure?'; Secure':'');
}
