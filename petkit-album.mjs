import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {constants,createReadStream} from 'node:fs';
import {lstat,mkdir,mkdtemp,open,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {dayMs,localDay,validDay} from './petkit.mjs';

const ffmpeg=promisify(execFile);
const recentDays=30;
const keys=/^(?:clip-\d{10}|photo-\d{10}|original|review|cover)$/;
const dayName=/^\d{8}$/;
const eventTypes=['feed','eat','pet'];
const playbackVersion='mp4-v1:';
const photoVersion='jpeg-v1:';
const localReviewVersion='local-v1:';
const maxPhotoBytes=8*1024*1024;
const maxReviewItems=30;
const noFollow=constants.O_RDONLY|constants.O_NOFOLLOW;
export const petkitThumbnail=/^thumb-\d{10}$/;
const missing=e=>e?.code==='ENOENT'||e?.code==='ENOTDIR';
const names=(root,kind)=>readdir(root,{withFileTypes:true}).then(rows=>rows.filter(row=>kind==='dir'?row.isDirectory():row.isFile()).map(row=>row.name))
  .catch(e=>{if(missing(e))return [];throw e;});
const info=path=>lstat(path).catch(e=>{if(missing(e))return null;throw e;});
const dayPath=(root,{uid,device,day})=>join(root,String(uid),String(device),day);
const extension=key=>key==='cover'||key.startsWith('photo-')||petkitThumbnail.test(key)?'jpg':'mp4';
const sameFile=(first,second)=>second?.isFile()&&first.dev===second.dev&&first.ino===second.ino&&
  first.size===second.size&&first.mtimeMs===second.mtimeMs;
const versionHash=items=>createHash('sha256').update(JSON.stringify(items)).digest('hex');

async function archiveDirectory(root,{uid,device,day},create=false){
  if(!Number.isSafeInteger(uid)||uid<1||!Number.isSafeInteger(device)||device<1||!validDay(day))return false;
  if(create)await mkdir(root,{recursive:true,mode:0o700});
  if(!(await info(root))?.isDirectory())return false;
  let directory=root;
  for(const name of [String(uid),String(device),day]){
    directory=join(directory,name);
    if(create)await mkdir(directory,{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
    if(!(await info(directory))?.isDirectory())return false;
  }
  return true;
}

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
  let manualReview=null;
  const automaticReviews=new Set();
  const reviewFailures=new Map();
  const failedVideoInputs=new Map();
  let thumbnailQueue=Promise.resolve();
  const thumbnails=new Map();
  const rows=(device,day)=>db.prepare('SELECT day,name,stamp,version,event_type AS eventType FROM petkit_media WHERE device=? AND day=? ORDER BY stamp,name').all(device,day);
  const file=(entry,name)=>join(dayPath(root,entry),name+'.'+extension(name));
  const indexedVersion=db.prepare('SELECT version FROM petkit_media WHERE device=? AND day=? AND name=?');
  if(!db.prepare('PRAGMA table_info(petkit_media)').all().some(column=>column.name==='event_type'))
    db.exec("ALTER TABLE petkit_media ADD COLUMN event_type TEXT NOT NULL DEFAULT ''");
  const upsert=db.prepare(`INSERT INTO petkit_media VALUES(?,?,?,?,?,?)
    ON CONFLICT(device,day,name) DO UPDATE SET stamp=excluded.stamp,version=excluded.version,
    event_type=CASE WHEN excluded.event_type='' THEN petkit_media.event_type ELSE excluded.event_type END`);

  async function archiveVideo(input,entry,name,stamp,observed,eventType,budget){
    const existing=await info(input);
    if(!existing?.isFile()||existing.size<32||observed-existing.mtimeMs<15000)return false;
    const saved=indexedVersion.get(entry.device,entry.day,name);
    const dest=file(entry,name);
    const version=playbackVersion+(input===dest?saved?.version:`${existing.size}:${existing.mtimeMs}`);
    if(!await archiveDirectory(root,entry,true))return false;
    if(saved?.version===version&&(await info(dest))?.isFile()){
      if(eventType)upsert.run(entry.device,entry.day,name,stamp,version,eventType);
      return true;
    }
    const failed=failedVideoInputs.get(input);
    if(failed?.version===version&&observed-failed.at<10*60000)return false;
    if(budget.video<=0)return false;
    budget.video--;
    const temp=dest+'.'+randomUUID()+'.part.mp4';
    try{
      await encode(['-xerror','-protocol_whitelist','file','-format_whitelist','mov,avi,mpegts','-max_pixels','16777216',
        '-threads','2','-i',input,'-map','0:v:0','-map','0:a:0?','-filter_threads','1',
        '-vf',"scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
        '-c:v','libx264','-preset','veryfast','-threads','2','-c:a','aac','-ac','2','-movflags','+faststart',temp],60000);
      if(!sameFile(existing,await info(input)))return false;
      await rename(temp,dest);
      upsert.run(entry.device,entry.day,name,stamp,version,eventType);
      failedVideoInputs.delete(input);
      return true;
    }catch(error){
      failedVideoInputs.set(input,{version,at:observed});
      if(failedVideoInputs.size>256)failedVideoInputs.delete(failedVideoInputs.keys().next().value);
      throw error;
    }finally{await rm(temp,{force:true});}
  }

  async function archivePhoto(input,entry,name,stamp,observed,eventType,budget){
    const existing=await info(input);
    if(!existing?.isFile()||existing.size<4||existing.size>maxPhotoBytes||observed-existing.mtimeMs<15000)return false;
    const saved=indexedVersion.get(entry.device,entry.day,name);
    const metadata=`${photoVersion}${existing.size}:${existing.mtimeMs}:`;
    const dest=file(entry,name);
    if(!await archiveDirectory(root,entry,true))return false;
    const archived=await info(dest);
    if(archived?.isFile()&&saved?.version.startsWith(metadata)){
      upsert.run(entry.device,entry.day,name,stamp,saved.version,eventType);
      return true;
    }
    if(budget.photo<=0)return false;
    budget.photo--;
    const inputFile=await open(input,noFollow);
    let bytes;
    try{
      if(!sameFile(existing,await inputFile.stat()))return false;
      bytes=Buffer.alloc(existing.size);
      let offset=0;
      while(offset<bytes.length){
        const {bytesRead}=await inputFile.read(bytes,offset,bytes.length-offset,offset);
        if(!bytesRead)return false;
        offset+=bytesRead;
      }
      if(!sameFile(existing,await inputFile.stat()))return false;
    }finally{await inputFile.close();}
    if(bytes[0]!==0xff||bytes[1]!==0xd8||bytes.at(-2)!==0xff||bytes.at(-1)!==0xd9)return false;
    const hash=createHash('sha256').update(bytes).digest('hex');
    const version=metadata+hash;
    if(!archived?.isFile()||!saved?.version.endsWith(':'+hash)){
      const temporary=dest+'.'+randomUUID()+'.part';
      try{
        await writeFile(temporary,bytes,{mode:0o600,flag:'wx'});
        await rename(temporary,dest);
      }finally{await rm(temporary,{force:true});}
    }
    upsert.run(entry.device,entry.day,name,stamp,version,eventType);
    return true;
  }

  async function encode(args,timeout=600000){
    await ffmpeg(command,['-nostdin','-hide_banner','-loglevel','error','-y',...args],{timeout,killSignal:'SIGKILL',windowsHide:true});
  }

  async function renderAutomaticReview(entry){
    const all=rows(entry.device,entry.day);
    const original=all.find(row=>row.name==='original'&&row.version.startsWith(playbackVersion));
    const saved=all.find(row=>row.name==='review');
    if(!original&&saved?.version.startsWith(localReviewVersion))return;
    const clips=all.filter(row=>row.name.startsWith('clip-')&&row.version.startsWith(playbackVersion));
    if(!original&&!clips.length)return;
    if(!await archiveDirectory(root,entry))return;
    // Keep legacy clip-based signatures stable for existing archived reviews.
    const legacyRow=({day,name,stamp,version})=>({day,name,stamp,version});
    const signature=versionHash(original?legacyRow(original):clips.map(legacyRow));
    const output=original?'original':'review';
    const cover=file(entry,'cover');
    const review=file(entry,output);
    const directory=dayPath(root,entry);
    const prefix=join(directory,'.'+randomUUID());
    const tempVideo=prefix+'.mp4',list=prefix+'.txt',tempCover=prefix+'.jpg';
    try{
      if(!original&&(saved?.version!==signature||!(await info(review))?.isFile())){
        for(const clip of clips)if(!await asset(entry,entry.day,clip.name))throw Error('Missing archived clip');
        await writeFile(list,clips.map(clip=>`file '${clip.name}.mp4'`).join('\n')+'\n',{mode:0o600});
        await encode(['-protocol_whitelist','file','-f','concat','-safe','1','-i',list,'-map','0:v:0','-map','0:a?','-t','180',
          '-vf','scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24',
          '-c:v','libx264','-preset','veryfast','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',tempVideo],90000);
        await rename(tempVideo,review);
        upsert.run(entry.device,entry.day,'review',0,signature,'');
      }
      if(all.find(row=>row.name==='cover')?.version===signature&&(await info(cover))?.isFile())return;
      if(!(await info(review))?.isFile())return;
      await encode(['-protocol_whitelist','file','-i',review,'-frames:v','1','-vf','scale=480:-2','-q:v','4',tempCover],30000);
      await rename(tempCover,cover);
      upsert.run(entry.device,entry.day,'cover',0,signature,'');
    }finally{
      await Promise.all([tempVideo,list,tempCover].map(path=>rm(path,{force:true})));
    }
  }

  function reviewSources(items){
    const events=new Map();
    for(const item of items){
      if(item.name.startsWith('clip-')&&item.version.startsWith(playbackVersion))events.set(item.stamp,item);
      else if(item.name.startsWith('photo-')&&item.version.startsWith(photoVersion)&&!events.has(item.stamp))events.set(item.stamp,item);
    }
    return [...events.values()];
  }

  async function renderLocalReview(entry,sources,signature){
    if(!await archiveDirectory(root,entry))throw Error('Missing media directory');
    const temporary=await mkdtemp(join(dayPath(root,entry),'.review-'));
    const end=performance.now()+90000;
    const step=(args,limit)=>{
      const remaining=Math.floor(end-performance.now());
      if(remaining<=0)throw Error('Petkit review timed out');
      return encode(args,Math.min(limit,remaining));
    };
    const segments=[];
    try{
      for(const source of sources){
        const input=await asset(entry,entry.day,source.name);
        if(!input)throw Error('Missing review asset');
        const photo=source.name.startsWith('photo-');
        const segment=`segment-${segments.length}.mp4`;
        await step(['-xerror','-protocol_whitelist','file','-max_pixels','16777216','-threads','1',
          ...(photo?['-f','image2','-pattern_type','none','-loop','1','-framerate','24']:['-f','mov']),
          '-i',input.filename,'-map','0:v:0','-an','-t',photo?'2':'6',
          '-filter_threads','1','-vf','scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24',
          '-c:v','libx264','-preset','veryfast','-threads','1','-pix_fmt','yuv420p',join(temporary,segment)],15000);
        segments.push(segment);
      }
      const list=join(temporary,'inputs.txt'),video=join(temporary,'review.mp4'),cover=join(temporary,'cover.jpg');
      await writeFile(list,segments.map(name=>`file '${name}'`).join('\n')+'\n',{mode:0o600});
      await step(['-protocol_whitelist','file','-f','concat','-safe','1','-i',list,'-an','-c:v','copy','-movflags','+faststart',video],15000);
      await step(['-protocol_whitelist','file','-i',video,'-frames:v','1','-vf','scale=480:-2','-q:v','4',cover],8000);
      if(indexedVersion.get(entry.device,entry.day,'original'))return;
      await rename(video,file(entry,'review'));
      upsert.run(entry.device,entry.day,'review',0,signature,'');
      await rename(cover,file(entry,'cover'));
      upsert.run(entry.device,entry.day,'cover',0,signature,'');
    }finally{await rm(temporary,{recursive:true,force:true});}
  }

  async function requestReview(entry,day){
    if(!validDay(day)||day>localDay(clock()))return 'invalid';
    const all=rows(entry.device,day);
    if(all.some(item=>item.name==='original'))return 'original';
    const items=reviewSources(all);
    if(!items.length)return 'empty';
    // Sample the chronological sequence from the first to the last event.
    const sources=items.length<=maxReviewItems?items:Array.from({length:maxReviewItems},(_,i)=>
      items[Math.round(i*(items.length-1)/(maxReviewItems-1))]);
    const signature=localReviewVersion+versionHash(sources.map(({name,version})=>
      [name,name.startsWith('photo-')?version.split(':').at(-1):version]));
    if(all.some(item=>item.name==='review'&&item.version===signature)&&await asset(entry,day,'review')){
      reviewFailures.delete(entry.device);
      return 'ready';
    }
    if(manualReview)return manualReview.device===entry.device&&manualReview.day===day?'working':'busy';
    if(automaticReviews.has(entry.device+'/'+day))return 'busy';
    const failed=reviewFailures.get(entry.device);
    if(failed?.day===day&&clock()-failed.at<15000)return 'retry';
    const job={device:entry.device,day};
    manualReview=job;
    reviewFailures.delete(entry.device);
    void renderLocalReview({...entry,day},sources,signature).catch(()=>{
      reviewFailures.set(entry.device,{day,at:clock()});
    }).finally(()=>{manualReview=null;});
    return 'working';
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
    const budget={photo:150,video:12};
    const archive=(method,input,day,name,stamp,eventType='')=>
      method(input,{...entry,day},name,stamp,now,eventType,budget).catch(()=>{
        status='error';return false;
      });
    try{
      if(source&&/^\d{1,18}$/.test(entry.mediaId||'')){
        const folders=[];
        const petkitRoot=join(source,'petkit');
        const inputRoots=(await info(source))?.isDirectory()?[source]:[];
        if(inputRoots.length&&(await info(petkitRoot))?.isDirectory())inputRoots.push(petkitRoot);
        for(const inputRoot of inputRoots){
          const input=join(inputRoot,entry.mediaId);
          const days=(await info(input))?.isDirectory()?(await names(input,'dir')).filter(day=>dayName.test(day)).sort().slice(-35).reverse():[];
          for(const folder of days){
            const date=folder.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
            if(!validDay(date)||date<localDay(now-recentDays*dayMs)||date>localDay(now+dayMs))continue;
            for(const eventType of [...eventTypes,'']){
              const eventFolder=join(input,folder,eventType);
              if((await info(eventFolder))?.isDirectory())folders.push({eventFolder,eventType});
            }
          }
        }
        folders.sort((a,b)=>Number(!!b.eventType)-Number(!!a.eventType));
        for(const [subdir,extensions,prefix,method] of [
          ['snapshot','jpg|jpeg','photo-',archivePhoto],['video','mp4|avi','clip-',archiveVideo]
        ]){
          const pattern=new RegExp(`^${entry.mediaId}_(\\d{10})\\.(?:${extensions})$`,'i');
          const collected=new Set();
          for(const {eventFolder,eventType} of folders){
            // Jezza stores snapshots under event categories, while old videos can be unclassified.
            if(subdir==='snapshot'&&!eventType)continue;
            const path=join(eventFolder,subdir);
            if(!(await info(path))?.isDirectory())continue;
            for(const name of (await names(path,'file')).sort((a,b)=>b.localeCompare(a))){
              const match=pattern.exec(name);
              if(!match||collected.has(match[1]))continue;
              const stamp=Number(match[1])*1000,day=localDay(stamp);
              if(day<recentFrom||day>today||stamp>now)continue;
              if(await archive(method,join(path,name),day,prefix+match[1],stamp,eventType))collected.add(match[1]);
            }
          }
        }
        const originalsRoot=join(source,'petkit-vlog');
        const originals=join(originalsRoot,entry.mediaId);
        if(inputRoots.length&&(await info(originalsRoot))?.isDirectory()&&(await info(originals))?.isDirectory()){
          for(const name of await names(originals,'file')){
            const day=name.slice(0,-4);
            if(name.endsWith('.mp4')&&validDay(day)&&day<=today)
              await archive(archiveVideo,join(originals,name),day,'original',0);
          }
        }
      }
      const oldVideos=db.prepare(`SELECT day,name,stamp FROM petkit_media WHERE device=? AND version NOT LIKE ?
        AND (name LIKE 'clip-%' OR name='original')`).all(entry.device,playbackVersion+'%');
      for(const {day,name,stamp} of oldVideos){
        if(validDay(day)&&keys.test(name)&&await archiveDirectory(root,{...entry,day}))
          await archive(archiveVideo,file({...entry,day},name),day,name,stamp);
      }
      await warmThumbnails(entry);
      const dates=db.prepare(`SELECT DISTINCT media.day FROM petkit_media media WHERE media.device=? AND
        ((media.day>=? AND media.day<? AND media.name LIKE 'clip-%' AND NOT EXISTS(
          SELECT 1 FROM petkit_media review WHERE review.device=media.device AND review.day=media.day
            AND review.name='review' AND review.version LIKE ?)) OR media.name='original')
        ORDER BY media.day DESC`).all(entry.device,recentFrom,today,localReviewVersion+'%');
      for(const {day} of dates){
        if(manualReview?.device===entry.device&&manualReview.day===day)continue;
        const key=entry.device+'/'+day;
        automaticReviews.add(key);
        try{await renderAutomaticReview({...entry,day});}catch{status='error';}
        finally{automaticReviews.delete(key);}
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

  function overview(entry,{calendar=false,eventPhotos=false,day:requested}={}){
    const extended=calendar&&eventPhotos;
    const now=clock(),today=localDay(now),yesterday=localDay(now-dayMs);
    const {scanned=0,state='waiting'}=db.prepare('SELECT scanned,state FROM petkit_media_status WHERE device=?').get(entry.device)||{};
    const recorded=db.prepare(`SELECT DISTINCT day FROM petkit_media WHERE device=? AND day<=?
      AND (name LIKE 'clip-%' OR name IN ('review','original') OR (?=1 AND name LIKE 'photo-%'))
      ORDER BY day DESC`).all(entry.device,today,extended?1:0)
      .map(row=>row.day).filter(validDay);
    const days=recorded[0]===today?recorded:[today,...recorded];
    if(extended&&requested===yesterday&&!days.includes(yesterday))days.splice(1,0,yesterday);
    const dayDetails=day=>{
      const items=rows(entry.device,day).reverse();
      const has=name=>items.some(item=>item.name===name);
      const review=has('original')?'original':has('review')?'review':null;
      const media=({name,stamp,eventType})=>({name,stamp,eventType});
      const clips=items.filter(item=>item.name.startsWith('clip-')).map(media);
      const details={day,review,cover:has('cover'),clips};
      if(!extended)return details;
      const photoByStamp=new Map(items.filter(item=>item.name.startsWith('photo-')).map(item=>[item.stamp,item]));
      for(const clip of clips){
        if(!clip.eventType)clip.eventType=photoByStamp.get(clip.stamp)?.eventType||'';
        photoByStamp.delete(clip.stamp);
      }
      const reviewState=manualReview?.device===entry.device&&manualReview.day===day?'working':
        reviewFailures.get(entry.device)?.day===day?'error':null;
      return {...details,photos:[...photoByStamp.values()].map(media),
        reviewSource:review==='review'?'local':review,canReview:review!=='original'&&reviewSources(items).length>0,reviewState};
    };
    if(!calendar)return {today,scanned,state,days:days.map(dayDetails)};
    const selected=days.includes(requested)?requested:recorded[0]||today;
    return {today,scanned,state,days,selected:dayDetails(selected)};
  }

  async function asset(entry,day,name){
    if(typeof name!=='string'||!keys.test(name)||!validDay(day)||
      !db.prepare('SELECT 1 FROM petkit_media WHERE device=? AND day=? AND name=?').get(entry.device,day,name)||
      !await archiveDirectory(root,{...entry,day}))return null;
    const filename=file({...entry,day},name);
    const stats=await info(filename);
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

  return {refresh,overview,asset,thumbnail,requestReview};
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
  const stream=createReadStream(filename,{start,end,flags:noFollow});
  res.once('close',()=>stream.destroy());
  stream.on('error',()=>res.destroy()).pipe(res);
}
