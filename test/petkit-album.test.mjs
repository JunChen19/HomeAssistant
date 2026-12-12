import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,rm,symlink,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {createPetkitAlbum} from '../petkit-album.mjs';
import {localDay} from '../petkit.mjs';

const ffmpeg=process.env.NEST_TEST_FFMPEG||'ffmpeg';
const hasFfmpeg=spawnSync(ffmpeg,['-version']).status===0;
const ff=(...args)=>execFileSync(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y',...args]);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const photoKey=stamp=>'photo-'+stamp/1000;
const clipKey=stamp=>'clip-'+stamp/1000;
async function store(path,bytes,mtime){
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,bytes);
  if(mtime)await utimes(path,new Date(mtime),new Date(mtime));
}

test('Petkit keeps event photos, legacy reviews and byte-identical Petkit originals independently',
  {skip:!hasFfmpeg&&'FFmpeg is required for the media integration test'},async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nesthub-album-test-'));
  const root=join(folder,'archive'),source=join(folder,'media');
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE devices(id INTEGER PRIMARY KEY); INSERT INTO devices VALUES(3),(4);');
  t.after(async()=>{db.close();await rm(folder,{recursive:true,force:true});});
  const device={uid:1,device:3,mediaId:'123456789'};
  const other={uid:2,device:4,mediaId:'987654321'};
  const day='2026-12-10';
  const at=time=>Date.parse(day+'T'+time+':00+08:00');
  let clock=at('23:50');
  const album=createPetkitAlbum(db,{root,source,clock:()=>clock,command:ffmpeg,deviceRows:()=>[device,other]});
  const selected=()=>album.overview(device,{calendar:true,eventPhotos:true,day}).selected;
  const sourcePath=(stamp,type,sub,ext,nested=false)=>join(source,...(nested?['petkit']:[]),
    device.mediaId,localDay(stamp).replaceAll('-',''),type,sub,device.mediaId+'_'+stamp/1000+'.'+ext);

  const first=at('07:05'),paired=at('14:30'),last=at('23:01'),broken=at('17:00'),linked=at('18:00');
  const photo=(color)=>ff('-f','lavfi','-i','color=c='+color+':size=160x90','-frames:v','1','-c:v','mjpeg','-f','image2pipe','-');
  const red=photo('red'),green=photo('lime'),blue=photo('blue');
  const video=join(folder,'fixture.mp4'),original=join(folder,'original-fixture.mp4');
  ff('-f','lavfi','-i','color=c=white:size=160x90:rate=24','-f','lavfi','-i','sine=frequency=800',
     '-t','0.75','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',video);
  ff('-f','lavfi','-i','color=c=blue:size=160x90:rate=24','-t','0.75',
     '-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',original);
  const clip=await readFile(video);
  const originalBytes=await readFile(original);
  await store(sourcePath(first,'pet','snapshot','jpg'),red,first);
  const previous=first-86400000;
  await store(sourcePath(previous,'pet','snapshot','jpg'),red,previous);
  await store(sourcePath(broken,'eat','snapshot','jpg'),Buffer.from('unfinished'),broken);
  await symlink(sourcePath(first,'pet','snapshot','jpg'),sourcePath(linked,'eat','snapshot','jpg'));
  await album.refresh();
  assert.deepEqual(selected().photos,[{name:photoKey(first),stamp:first,eventType:'pet'}]);
  assert.deepEqual(album.overview(device).days,[{day,review:null,cover:false,clips:[]}]);
  assert.deepEqual(album.overview(device,{calendar:true}).days,[day]);
  assert.deepEqual(album.overview(device,{calendar:true,eventPhotos:true}).days,[day,'2026-12-09']);
  assert.deepEqual(await readFile((await album.asset(device,day,photoKey(first))).filename),red);
  assert.equal(await album.asset(device,day,'../fixture'),null);
  assert.equal(await album.asset(other,day,photoKey(first)),null);
  clock+=3600000;
  await album.refresh();
  assert.equal(selected().review,null);
  assert.equal(selected().archiveReview,null);
  assert.equal(selected().canReview,false);
  assert.equal(selected().reviewState,null);

  const archiveDay=join(root,'1','3',day);
  const review=join(archiveDay,'review.mp4'),oldCover=join(archiveDay,'cover.jpg');
  await store(review,clip);
  await store(oldCover,red);
  const index=db.prepare('INSERT INTO petkit_media VALUES (?,?,?,?,?,?)');
  index.run(device.device,day,'review',0,'local-v1:historical-test','');
  index.run(device.device,day,'cover',0,'local-v1:historical-test','');

  await store(sourcePath(paired,'eat','snapshot','jpg',true),blue,paired);
  await store(sourcePath(paired,'','video','mp4'),clip,paired);
  await store(sourcePath(last,'feed','snapshot','jpg'),green,last);
  // An upstream re-download of identical JPEG bytes preserves the content signature.
  await utimes(sourcePath(first,'pet','snapshot','jpg'),new Date(first+1000),new Date(first+1000));
  await album.refresh();
  assert.deepEqual(selected().photos.map(({stamp,eventType})=>[stamp,eventType]),[[last,'feed'],[first,'pet']]);
  assert.deepEqual(selected().clips,[{name:clipKey(paired),stamp:paired,eventType:'eat'}]);
  assert.ok(await album.asset(device,day,photoKey(paired)));
  assert.equal(selected().review,'review');
  assert.equal(selected().cover,true);
  assert.deepEqual(selected().archiveReview,{name:'review',source:'legacy-local'});
  assert.deepEqual(await readFile(review),clip);
  assert.equal(album.overview(device,{calendar:true,day}).selected.review,'review');

  const importFile=join(source,'petkit-vlog',device.mediaId,day+'.mp4');
  const corruptFile=join(dirname(importFile),'2026-12-09.mp4');
  await store(importFile,originalBytes,first);
  await store(corruptFile,Buffer.alloc(64),first);
  await album.refresh();
  assert.equal(selected().reviewSource,'original');
  assert.equal(selected().cover,false);
  assert.deepEqual(selected().archiveReview,{name:'review',source:'legacy-local'});
  const imported=await album.asset(device,day,'original');
  assert.deepEqual(await readFile(imported.filename),originalBytes);
  ff('-xerror','-i',imported.filename,'-f','null','-');
  assert.equal(await album.asset(device,'2026-12-09','original'),null);
  assert.deepEqual(await readFile(oldCover),red);

  await store(importFile,clip,first+60000);
  await store(corruptFile,originalBytes,first+60000);
  await album.refresh();
  assert.deepEqual(await readFile(imported.filename),originalBytes);
  const repaired=await album.asset(device,'2026-12-09','original');
  assert.deepEqual(await readFile(repaired.filename),originalBytes);
  assert.equal(album.overview(device,{calendar:true,eventPhotos:true,day:'2026-12-09'}).selected.cover,true);
  await rm(source,{recursive:true});
  await album.refresh();
  assert.deepEqual(await readFile(imported.filename),originalBytes);
  assert.deepEqual(await readFile(review),clip);
  assert.deepEqual(await readFile(oldCover),red);
  assert.deepEqual(album.overview(device,{calendar:true,eventPhotos:true}).days,['2026-12-11',day,'2026-12-09']);
  assert.ok(await album.asset(device,day,photoKey(first)));
});

test('Petkit serves authorized photos and both archived videos, and rejects legacy review creation',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nesthub-album-http-'));
  const child=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{
    env:{...process.env,PORT:'0',HUB_HOST:'127.0.0.1',DATA_DIR:folder,NEST_USER:'album-test',
      NEST_PASSWORD:randomBytes(16).toString('hex'),NEST_HA_APP:'0',PETKIT_MEDIA_DIR:''},
    stdio:['ignore','pipe','pipe']
  });
  t.after(async()=>{
    if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(folder,{recursive:true,force:true});
  });
  const [message]=await once(child.stdout,'data');
  const base='http://127.0.0.1:'+message.toString().trim().split(' ').at(-1);
  const db=new DatabaseSync(join(folder,'nesthub.sqlite'));
  const day=localDay(),yesterday=localDay(Date.now()-86400000);
  const stamp=Date.now()-60000,name=photoKey(Math.floor(stamp/1000)*1000);
  const photo=Buffer.from([255,216,255,217]);
  const original=Buffer.from('0000ftyp-original-bytes');
  const review=Buffer.from('0000ftyp-legacy-review-bytes');
  const first=randomBytes(32).toString('hex'),second=randomBytes(32).toString('hex');
  try{
    db.exec("INSERT INTO users VALUES (2,'second-test','',''); INSERT INTO devices VALUES (1,1,'Feeder','petkit',''),(2,2,'Another feeder','petkit',''),(3,1,'Fountain','petkit','');");
    const session=db.prepare('INSERT INTO sessions VALUES (?,?,?)');
    session.run(sha(first),1,Date.now()+60000);
    session.run(sha(second),2,Date.now()+60000);
    const discovered=db.prepare("INSERT INTO discovered VALUES (?,?,?,'petkit',1,?)");
    for(const [uid,id,kind] of [[1,1,'feeder'],[2,2,'feeder'],[1,3,'fountain']])
      discovered.run(uid,id,'fake-'+id,JSON.stringify({petkit:{kind}}));
    const index=db.prepare('INSERT INTO petkit_media VALUES (?,?,?,?,?,?)');
    index.run(1,day,name,stamp,'jpeg-v1:test:'+sha(photo),'feed');
    index.run(1,day,'original',0,'source-mp4-v1:test','');
    index.run(1,day,'review',0,'local-v1:old-test','');
  }finally{db.close();}
  const archiveDay=join(folder,'petkit-album','1','1',day);
  await Promise.all([[name+'.jpg',photo],['original.mp4',original],['review.mp4',review]]
    .map(([file,bytes])=>store(join(archiveDay,file),bytes)));
  const call=(route,body,token)=>fetch(base+'/api/'+route,{
    method:'POST',headers:{'Content-Type':'application/json',...(token&&{Authorization:'Bearer '+token})},body:JSON.stringify(body)});
  const get=(path,params='')=>fetch(base+path+params);
  const args={device:1,day,name};
  assert.equal((await call('petkit-review',args)).status,401);
  assert.equal((await call('petkit-review',args,first)).status,404);
  assert.equal((await call('petkit-review',args,second)).status,404);
  assert.equal((await call('petkit-ticket',args,second)).status,404);
  assert.equal((await call('petkit-ticket',{...args,name:'../original'},first)).status,404);
  const {ticket}=await (await call('petkit-ticket',args,first)).json();
  const expanded={...args,calendar:true,eventPhotos:true};
  const {mediaTicket,selected}=await (await call('petkit-album',expanded,first)).json();
  assert.equal(selected.review,'original');
  assert.equal(selected.canReview,false);
  assert.equal(selected.reviewState,null);
  assert.deepEqual(selected.archiveReview,{name:'review',source:'legacy-local'});
  const previous=await (await call('petkit-album',{...expanded,day:yesterday},first)).json();
  assert.equal(previous.selected.day,yesterday);
  assert.equal(previous.selected.canReview,false);
  assert.deepEqual(previous.days,[day,yesterday]);
  const {thumbnailTicket}=await (await call('petkit-album',args,first)).json();
  const url='/api/petkit-media/1/'+day+'/'+name;
  assert.equal((await get(url)).status,401);
  assert.equal((await get(url,'?ticket='+thumbnailTicket)).status,401);
  assert.equal((await get(url.replace('/1/','/2/'),'?ticket='+mediaTicket)).status,401);
  assert.equal((await get(url.replace(day,'2020-12-31'),'?ticket='+mediaTicket)).status,401);
  assert.equal((await get(url.replace('photo-','clip-'),'?ticket='+ticket)).status,401);
  const unauthorized=await fetch(base+url+'?ticket='+ticket,{headers:{Authorization:'Bearer '+second}});
  assert.equal(unauthorized.status,404);
  const response=await get(url,'?ticket='+mediaTicket);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'image/jpeg');
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),photo);
  const download=await get(url+'/download','?ticket='+ticket);
  assert.equal(download.status,200);
  assert.match(download.headers.get('content-disposition'),/photo-\d{10}-\d{4}-\d{2}-\d{2}\.jpg/);
  for(const [key,bytes,filename] of [['original',original,'petkit-vlog'],['review',review,'daily-review']]){
    const videoUrl=url.replace(name,key);
    const range=await fetch(base+videoUrl+'?ticket='+mediaTicket,{headers:{Range:'bytes=4-7'}});
    assert.equal(range.status,206);
    assert.equal(range.headers.get('content-type'),'video/mp4');
    assert.equal(await range.text(),'ftyp');
    const saved=await fetch(base+videoUrl+'/download',{headers:{Authorization:'Bearer '+first}});
    assert.equal(saved.status,200);
    assert.equal(saved.headers.get('content-disposition'),`attachment; filename="${filename}-${day}.mp4"`);
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()),bytes);
  }
  assert.equal((await call('logout',{},first)).status,200);
  assert.equal((await get(url,'?ticket='+ticket)).status,401);
});
