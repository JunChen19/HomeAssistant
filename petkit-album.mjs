import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {lstat,mkdir,readdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {dayMs,localDay,validDay} from './petkit.mjs';

const ffmpeg=promisify(execFile);
const recentDays=30;
const keys=/^(?:clip-\d{10}|original|review|cover)$/;
const dayName=/^\d{8}$/;
const eventTypes=['feed','eat','pet'];
const playbackVersion='mp4-v1:';
export const petkitThumbnail=/^thumb-\d{10}$/;
const missing=e=>e?.code==='ENOENT'||e?.code==='ENOTDIR';
const names=(root,kind)=>readdir(root,{withFileTypes:true}).then(rows=>rows.filter(row=>kind==='dir'?row.isDirectory():row.isFile()).map(row=>row.name))
  .catch(e=>{if(missing(e))return [];throw e;});
const info=path=>lstat(path).catch(e=>{if(missing(e))return null;throw e;});
const dayPath=(root,{uid,device,day})=>join(root,String(uid),String(device),day);
const extension=key=>key==='cover'||petkitThumbnail.test(key)?'jpg':'mp4';

export function createPetkitAlbum(db,{root,source,deviceRows,command='ffmpeg',clock=Date.now}){
  db.exec(`CREATE TABLE IF NOT EXISTS petkit_media(
    device INTEGER NOT NULL REFERENCES devices(id), day TEXT NOT NULL, name TEXT NOT NULL,
    stamp INTEGER NOT NULL, version TEXT NOT NULL, event_type TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(device,day,name)
  );
  CREATE TABLE IF NOT EXISTS petkit_media_status(
    device INTEGER PRIMARY KEY REFERENCES devices(id), started TEXT NOT NULL, scanned INTEGER NOT NULL, state TEXT NOT NULL
  );`);
  let active=null;
  let thumbnailQueue=Promise.resolve();
  const thumbnails=new Map();
  const rows=(device,day)=>db.prepare('SELECT day,name,stamp,version FROM petkit_media WHERE device=? AND day=? ORDER BY stamp,name').all(device,day);
  const file=(entry,name)=>join(dayPath(root,entry),name+'.'+extension(name));
  const indexedVersion=db.prepare('SELECT version FROM petkit_media WHERE device=? AND day=? AND name=?');
  if(!db.prepare('PRAGMA table_info(petkit_media)').all().some(column=>column.name==='event_type'))
    db.exec("ALTER TABLE petkit_media ADD COLUMN event_type TEXT NOT NULL DEFAULT ''");
  const upsert=db.prepare(`INSERT INTO petkit_media VALUES(?,?,?,?,?,?)
    ON CONFLICT(device,day,name) DO UPDATE SET stamp=excluded.stamp,version=excluded.version,
    event_type=CASE WHEN excluded.event_type='' THEN petkit_media.event_type ELSE excluded.event_type END`);

  async function archiveVideo(input,entry,name,stamp,observed,eventType=''){
    const existing=await info(input);
    if(!existing?.isFile()||existing.size<32||observed-existing.mtimeMs<15000)return false;
    const saved=indexedVersion.get(entry.device,entry.day,name);
    const dest=file(entry,name);
    const version=playbackVersion+(input===dest?saved.version:`${existing.size}:${existing.mtimeMs}`);
    if(saved?.version===version&&(await info(dest))?.isFile()){
      if(eventType)upsert.run(entry.device,entry.day,name,stamp,version,eventType);
      return true;
    }
    await mkdir(dayPath(root,entry),{recursive:true,mode:0o700});
    const temp=dest+'.'+randomUUID()+'.part.mp4';
    try{
      await encode(['-xerror','-i',input,'-map','0:v:0','-map','0:a:0?',
        '-vf',"scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
        '-c:v','libx264','-preset','veryfast','-threads','2','-c:a','aac','-ac','2','-movflags','+faststart',temp]);
      const after=await info(input);
      if(!after?.isFile()||after.size!==existing.size||after.mtimeMs!==existing.mtimeMs)return false;
      await rename(temp,dest);
      upsert.run(entry.device,entry.day,name,stamp,version,eventType);
      if(name.startsWith('clip-'))await thumbnail(entry,entry.day,'thumb-'+name.slice(5)).catch(()=>null);
      return true;
    }finally{await rm(temp,{force:true});}
  }

  async function encode(args,timeout=600000){
    await ffmpeg(command,['-nostdin','-hide_banner','-loglevel','error','-y',...args],{timeout,windowsHide:true});
  }

  async function renderDay(entry){
    const all=rows(entry.device,entry.day);
    const original=all.find(row=>row.name==='original'&&row.version.startsWith(playbackVersion));
    const clips=all.filter(row=>row.name.startsWith('clip-')&&row.version.startsWith(playbackVersion));
    if(!original&&!clips.length)return;
    const signature=createHash('sha256').update(JSON.stringify(original||clips)).digest('hex');
    const output=original?'original':'review';
    const cover=file(entry,'cover');
    const review=file(entry,output);
    const directory=dayPath(root,entry);
    const prefix=join(directory,'.'+randomUUID());
    const tempVideo=prefix+'.mp4',list=prefix+'.txt',tempCover=prefix+'.jpg';
    try{
      if(!original&&(all.find(row=>row.name==='review')?.version!==signature||!(await info(review))?.isFile())){
        await writeFile(list,clips.map(clip=>`file '${clip.name}.mp4'`).join('\n')+'\n',{mode:0o600});
        await encode(['-f','concat','-safe','1','-i',list,'-map','0:v:0','-map','0:a?','-t','180',
          '-vf','scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24',
          '-c:v','libx264','-preset','veryfast','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',tempVideo]);
        await rename(tempVideo,review);
        upsert.run(entry.device,entry.day,'review',0,signature,'');
      }
      if(all.find(row=>row.name==='cover')?.version===signature&&(await info(cover))?.isFile())return;
      await encode(['-i',review,'-frames:v','1','-vf','scale=480:-2','-q:v','4',tempCover],30000);
      await rename(tempCover,cover);
      upsert.run(entry.device,entry.day,'cover',0,signature,'');
    }finally{
      await Promise.all([tempVideo,list,tempCover].map(path=>rm(path,{force:true})));
    }
  }

  async function warmThumbnails(entry){
    const pending=db.prepare(`SELECT c.day, 'thumb-'||substr(c.name,6) AS name FROM petkit_media c
      LEFT JOIN petkit_media t ON t.device=c.device AND t.day=c.day AND t.name='thumb-'||substr(c.name,6) AND t.version=c.version
      WHERE c.device=? AND c.name LIKE 'clip-%' AND c.version LIKE ? AND t.name IS NULL
      ORDER BY c.day DESC,c.stamp DESC LIMIT 24`).all(entry.device,playbackVersion+'%');
    for(const {day,name} of pending)await thumbnail(entry,day,name).catch(()=>null);
  }

  async function scan(entry,now){
    const today=localDay(now),recentFrom=localDay(now-(recentDays-1)*dayMs);
    let status='waiting';
    try{
      const archive=(input,day,name,stamp,eventType)=>archiveVideo(input,{...entry,day},name,stamp,now,eventType).catch(()=>{
        status='error';return false;
      });
      if(source&&/^\d{1,18}$/.test(entry.mediaId||'')){
        const pattern=new RegExp(`^${entry.mediaId}_(\\d{10})\\.(?:mp4|avi)$`,'i');
        const collected=new Set();
        const inputRoots=[source];
        const petkitRoot=join(source,'petkit');
        if((await info(petkitRoot))?.isDirectory())inputRoots.push(petkitRoot);
        for(const inputRoot of inputRoots){
          const input=join(inputRoot,entry.mediaId);
          const days=(await info(input))?.isDirectory()?(await names(input,'dir')).filter(day=>dayName.test(day)).sort().slice(-35).reverse():[];
          for(const folder of days){
            const date=folder.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
            if(!validDay(date)||date<localDay(now-recentDays*dayMs)||date>localDay(now+dayMs))continue;
            for(const eventType of [...eventTypes,'']){
              const eventFolder=join(input,folder,eventType);
              const path=join(eventFolder,'video');
              if(!(await info(eventFolder))?.isDirectory()||!(await info(path))?.isDirectory())continue;
              for(const name of (await names(path,'file')).sort((a,b)=>b.localeCompare(a))){
                const match=pattern.exec(name);
                if(!match||collected.has(match[1]))continue;
                const stamp=Number(match[1])*1000,day=localDay(stamp);
                if(day<recentFrom||day>today)continue;
                if(await archive(join(path,name),day,'clip-'+match[1],stamp,eventType))collected.add(match[1]);
              }
            }
          }
        }
        const originalsRoot=join(source,'petkit-vlog');
        const originals=join(originalsRoot,entry.mediaId);
        if((await info(originalsRoot))?.isDirectory()&&(await info(originals))?.isDirectory()){
          for(const name of await names(originals,'file')){
            const day=name.slice(0,-4);
            if(name.endsWith('.mp4')&&validDay(day)&&day<=today)
              await archive(join(originals,name),day,'original',0);
          }
        }
      }
      const oldVideos=db.prepare(`SELECT day,name,stamp FROM petkit_media WHERE device=? AND version NOT LIKE ?
        AND (name LIKE 'clip-%' OR name='original')`).all(entry.device,playbackVersion+'%');
      for(const {day,name,stamp} of oldVideos){
        if(validDay(day)&&keys.test(name))await archive(file({...entry,day},name),day,name,stamp);
      }
      await warmThumbnails(entry);
      const dates=db.prepare(`SELECT DISTINCT day FROM petkit_media WHERE device=? AND
        ((day>=? AND day<? AND name LIKE 'clip-%') OR name='original') ORDER BY day DESC`).all(entry.device,recentFrom,today);
      for(const {day} of dates){
        try{await renderDay({...entry,day});}catch{status='error';}
      }
      if(status!=='error'&&db.prepare('SELECT 1 FROM petkit_media WHERE device=? LIMIT 1').get(entry.device))status='ready';
    }catch{status='error';}
    finally{
      db.prepare(`INSERT INTO petkit_media_status VALUES(?,?,?,?) ON CONFLICT(device) DO UPDATE SET
        scanned=excluded.scanned,state=excluded.state`).run(entry.device,today,now,status);
    }
  }

  function refresh(){
    if(!active)active=(async()=>{
      const now=clock();
      for(const entry of deviceRows())await scan(entry,now);
    })().finally(()=>{active=null;});
    return active;
  }

  function overview(entry,{calendar=false,day:requested}={}){
    const today=localDay(clock());
    const {scanned=0,state='waiting'}=db.prepare('SELECT scanned,state FROM petkit_media_status WHERE device=?').get(entry.device)||{};
    const recorded=db.prepare(`SELECT DISTINCT day FROM petkit_media WHERE device=? AND day<=?
      AND (name LIKE 'clip-%' OR name IN ('review','original')) ORDER BY day DESC`).all(entry.device,today)
      .map(row=>row.day).filter(validDay);
    const days=recorded[0]===today?recorded:[today,...recorded];
    const details=db.prepare(`SELECT name,stamp,event_type AS eventType FROM petkit_media WHERE device=? AND day=?
      AND name NOT LIKE 'thumb-%' ORDER BY stamp DESC,name`);
    const dayDetails=day=>{
      const items=details.all(entry.device,day);
      const has=name=>items.some(item=>item.name===name);
      const review=has('original')?'original':has('review')?'review':null;
      return {day,review,cover:has('cover'),clips:items.filter(item=>item.name.startsWith('clip-'))};
    };
    if(!calendar)return {today,scanned,state,days:days.map(dayDetails)};
    const selected=days.includes(requested)?requested:recorded[0]||today;
    return {today,scanned,state,days,selected:dayDetails(selected)};
  }

  async function asset(entry,day,name){
    if(!validDay(day)||!keys.test(name)||!db.prepare('SELECT 1 FROM petkit_media WHERE device=? AND day=? AND name=?').get(entry.device,day,name))return null;
    const filename=file({...entry,day},name);
    const stats=await stat(filename).catch(e=>{if(missing(e))return null;throw e;});
    return stats?.isFile()&&stats.size>0?{filename,size:stats.size,day,name}:null;
  }

  async function thumbnail(entry,day,name){
    if(!petkitThumbnail.test(name))return null;
    const clipName='clip-'+name.slice(6),clip=await asset(entry,day,clipName);
    if(!clip)return null;
    const indexed=indexedVersion.get(entry.device,day,clipName);
    if(!indexed)return null;
    const filename=file({...entry,day},name);
    const original=await info(clip.filename);
    if(!original?.isFile())return null;
    const cached=await info(filename);
    const ready=size=>{
      upsert.run(entry.device,day,name,0,indexed.version,'');
      return {filename,size,day,name};
    };
    if(cached?.isFile()&&cached.size>0&&cached.mtimeMs>=original.mtimeMs){
      if(indexedVersion.get(entry.device,day,name)?.version!==indexed.version)return ready(cached.size);
      return {filename,size:cached.size,day,name};
    }
    if(thumbnails.has(filename))return thumbnails.get(filename);
    const pending=thumbnailQueue.then(async()=>{
      const temporary=filename+'.'+randomUUID()+'.part.jpg';
      try{
        for(const seek of ['1.5','0']){
          try{
            await encode(['-ss',seek,'-i',clip.filename,'-frames:v','1','-vf',
              'scale=320:180:force_original_aspect_ratio=decrease,setsar=1','-threads','1','-q:v','3',temporary],8000);
          }catch(error){if(seek==='0'||error.killed||error.code==='ENOENT')throw error;continue;}
          const jpeg=await info(temporary);
          if(!jpeg?.size)continue;
          const video=await info(clip.filename);
          if(!video?.isFile()||video.mtimeMs!==original.mtimeMs||video.size!==original.size)return null;
          await rename(temporary,filename);
          return ready(jpeg.size);
        }
        return null;
      }finally{await rm(temporary,{force:true});}
    }).catch(()=>null).finally(()=>thumbnails.delete(filename));
    thumbnails.set(filename,pending);
    thumbnailQueue=pending.then(()=>{});
    return pending;
  }

  return {refresh,overview,asset,thumbnail};
}

export function servePetkitAsset(req,res,asset,download){
  const {size,filename,day,name}=asset;
  const data=extension(name)==='jpg'?'image/jpeg':'video/mp4';
  const attachment=name==='original'?'petkit-vlog':name==='review'?'daily-review':name;
  const headers={'Content-Type':data,'Accept-Ranges':'bytes','Cache-Control':'private, no-store',
    ...(download&&{'Content-Disposition':`attachment; filename="${attachment}-${day}.${extension(name)}"`})};
  let start=0,end=size-1,status=200;
  const range=req.headers.range;
  if(range){
    const parsed=/^bytes=(\d*)-(\d*)$/.exec(range);
    if(parsed&&(parsed[1]||parsed[2])){
      start=parsed[1]?Number(parsed[1]):Math.max(0,size-Number(parsed[2]));
      end=parsed[1]&&parsed[2]?Math.min(end,Number(parsed[2])):end;
    }else start=-1;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end){
      res.writeHead(416,{...headers,'Content-Range':`bytes */${size}`});res.end();return;
    }
    status=206;
    headers['Content-Range']=`bytes ${start}-${end}/${size}`;
  }
  res.writeHead(status,{...headers,'Content-Length':end-start+1});
  if(req.method==='HEAD'){res.end();return;}
  const stream=createReadStream(filename,{start,end});
  res.once('close',()=>stream.destroy());
  stream.on('error',()=>res.destroy()).pipe(res);
}
