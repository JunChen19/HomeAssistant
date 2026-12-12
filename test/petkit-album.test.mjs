import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,rm,symlink,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {createPetkitAlbum} from '../petkit-album.mjs';
import {localDay} from '../petkit.mjs';

const ffmpeg=process.env.NEST_TEST_FFMPEG||'ffmpeg';
const hasFfmpeg=spawnSync(ffmpeg,['-version']).status===0;
const ff=(...args)=>execFileSync(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y',...args]);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const photoKey=stamp=>'photo-'+stamp/1000;
const clipKey=stamp=>'clip-'+stamp/1000;
const pending=async read=>{
  for(let i=0;i<600;i++){
    const result=await read();
    if(result)return result;
    await delay(50);
  }
  assert.fail('Timed out waiting for review state');
};
async function store(path,bytes,mtime){
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,bytes);
  if(mtime)await utimes(path,new Date(mtime),new Date(mtime));
}

test('Petkit archives Care+ independent photos and produces a persistent, refreshable local review',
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
  const video=join(folder,'fixture.mp4');
  ff('-f','lavfi','-i','color=c=white:size=160x90:rate=24','-f','lavfi','-i','sine=frequency=800',
     '-t','9','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',video);
  const clip=await readFile(video);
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
  assert.equal(await album.requestReview(device,'2026-02-31'),'invalid');
  assert.equal(await album.requestReview(device,'2026-12-11'),'invalid');
  assert.equal(await album.requestReview(device,'2026-12-08'),'empty');
  assert.equal(await album.requestReview(device,day),'working');
  assert.equal(await album.requestReview(device,day),'working');
  assert.equal(selected().reviewState,'working');
  await pending(()=>selected().reviewState!=='working');
  assert.equal(selected().reviewSource,'local');
  assert.equal(album.overview(device,{calendar:true,day}).selected.review,'review');
  assert.equal(await album.requestReview(device,day),'ready');

  await store(sourcePath(paired,'eat','snapshot','jpg',true),blue,paired);
  await store(sourcePath(paired,'','video','mp4'),clip,paired);
  await store(sourcePath(last,'feed','snapshot','jpg'),green,last);
  // An upstream re-download of identical JPEG bytes preserves the content signature.
  await utimes(sourcePath(first,'pet','snapshot','jpg'),new Date(first+1000),new Date(first+1000));
  await album.refresh();
  assert.deepEqual(selected().photos.map(({stamp,eventType})=>[stamp,eventType]),[[last,'feed'],[first,'pet']]);
  assert.deepEqual(selected().clips,[{name:clipKey(paired),stamp:paired,eventType:'eat'}]);
  assert.ok(await album.asset(device,day,photoKey(paired)));
  assert.equal(await album.requestReview(device,day),'working');
  await pending(()=>selected().reviewState!=='working');
  assert.equal(selected().reviewState,null);
  assert.equal(await album.requestReview(device,day),'ready');
  const review=(await album.asset(device,day,'review')).filename;
  const reviewHash=sha(await readFile(review));
  const probe=spawnSync(ffmpeg,['-nostdin','-hide_banner','-i',review,'-t','0','-f','null','-'],{encoding:'utf8'});
  assert.equal(probe.status,0);
  assert.match(probe.stderr,/Duration: 00:00:10\.00/);
  assert.doesNotMatch(probe.stderr,/Audio:/);
  const [r,g,b]=ff('-ss','9.5','-i',review,'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-');
  assert.ok(g>220&&r<40&&b<40,'late event must appear at the end of the review');
  assert.ok(await album.asset(device,day,'cover'));

  const late=at('23:44');
  await store(sourcePath(late,'eat','snapshot','jpg'),blue,late);
  await album.refresh();
  const lateFile=(await album.asset(device,day,photoKey(late))).filename;
  await rm(lateFile);
  await symlink(video,lateFile);
  assert.equal(await album.asset(device,day,photoKey(late)),null);
  assert.equal(await album.requestReview(device,day),'working');
  await pending(()=>selected().reviewState!=='working');
  assert.equal(selected().reviewState,'error');
  assert.equal(await album.requestReview(device,day),'retry');
  assert.equal(sha(await readFile(review)),reviewHash);

  await rm(source,{recursive:true});
  clock=at('23:50')+3600000;
  await album.refresh();
  assert.equal(sha(await readFile(review)),reviewHash);
  assert.deepEqual(album.overview(device,{calendar:true,eventPhotos:true}).days,['2026-12-11',day,'2026-12-09']);
  assert.ok(await album.asset(device,day,photoKey(first)));
  const importFile=join(source,'petkit-vlog',device.mediaId,day+'.mp4');
  await store(importFile,clip,first);
  await album.refresh();
  assert.equal(selected().reviewSource,'original');
  assert.equal(selected().canReview,false);
  assert.equal(await album.requestReview(device,day),'original');
  assert.equal(sha(await readFile(review)),reviewHash);
  assert.ok(await album.asset(device,day,'original'));
});

test('Petkit photo tickets and review requests remain private to the authorized feeder and date',async t=>{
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
  const canRender=hasFfmpeg&&spawnSync('ffmpeg',['-version']).status===0;
  const photo=canRender?ff('-f','lavfi','-i','color=c=pink:size=160x90','-frames:v','1','-c:v','mjpeg','-f','image2pipe','-'):
    Buffer.from([255,216,255,217]);
  const first=randomBytes(32).toString('hex'),second=randomBytes(32).toString('hex');
  try{
    db.exec("INSERT INTO users VALUES (2,'second-test','',''); INSERT INTO devices VALUES (1,1,'Feeder','petkit',''),(2,2,'Another feeder','petkit',''),(3,1,'Fountain','petkit','');");
    const session=db.prepare('INSERT INTO sessions VALUES (?,?,?)');
    session.run(sha(first),1,Date.now()+60000);
    session.run(sha(second),2,Date.now()+60000);
    const discovered=db.prepare("INSERT INTO discovered VALUES (?,?,?,'petkit',1,?)");
    for(const [uid,id,kind] of [[1,1,'feeder'],[2,2,'feeder'],[1,3,'fountain']])
      discovered.run(uid,id,'fake-'+id,JSON.stringify({petkit:{kind}}));
    db.prepare('INSERT INTO petkit_media VALUES (?,?,?,?,?,?)').run(1,day,name,stamp,'jpeg-v1:test:'+sha(photo),'feed');
  }finally{db.close();}
  await store(join(folder,'petkit-album','1','1',day,name+'.jpg'),photo);
  const call=(route,body,token)=>fetch(base+'/api/'+route,{
    method:'POST',headers:{'Content-Type':'application/json',...(token&&{Authorization:'Bearer '+token})},body:JSON.stringify(body)});
  const get=(path,params='')=>fetch(base+path+params);
  const args={device:1,day,name};
  assert.equal((await call('petkit-review',args)).status,401);
  assert.equal((await call('petkit-review',args,second)).status,404);
  assert.equal((await call('petkit-review',{...args,device:3},first)).status,404);
  assert.equal((await call('petkit-review',{...args,day:'../anything'},first)).status,400);
  assert.equal((await call('petkit-review',{...args,day:'2099-12-31'},first)).status,400);
  assert.equal((await call('petkit-review',{...args,day:'2020-12-31'},first)).status,409);
  assert.equal((await call('petkit-ticket',args,second)).status,404);
  assert.equal((await call('petkit-ticket',{...args,name:'../original'},first)).status,404);
  const {ticket}=await (await call('petkit-ticket',args,first)).json();
  const expanded={...args,calendar:true,eventPhotos:true};
  const {mediaTicket}=await (await call('petkit-album',expanded,first)).json();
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
  if(canRender){
    const request=await call('petkit-review',args,first);
    assert.equal(request.status,202);
    assert.deepEqual(await request.json(),{state:'working'});
    const summary=await pending(async()=>{
      const {selected}=await (await call('petkit-album',expanded,first)).json();
      return selected.reviewState!=='working'&&selected;
    });
    assert.equal(summary.review,'review');
    assert.equal(summary.reviewSource,'local');
    const review=await get(url.replace(name,'review'),'?ticket='+mediaTicket);
    assert.equal(review.headers.get('content-type'),'video/mp4');
    assert.equal(Buffer.from(await review.arrayBuffer()).subarray(4,8).toString(),'ftyp');
  }
  assert.equal((await call('logout',{},first)).status,200);
  assert.equal((await get(url,'?ticket='+ticket)).status,401);
});
