import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {copyFile,mkdir,mkdtemp,readFile,rm,utimes} from 'node:fs/promises';
import {feedingPlan,localDay,mealRequest,mealTimeline,nextMeal,petkitCameraProblem,petkitProfile,readCameraAsset} from '../petkit.mjs';
import {createPetkitAlbum,servePetkitAsset} from '../petkit-album.mjs';

test('Petkit profiles use registry keys and retain exact dual-hopper plan and capabilities',()=>{
  const entities=[],states=new Map();
  const add=(domain,key,state,attributes={})=>{
    const entity_id=`${domain}.petkit_${key}`;
    entities.push({entity_id,translation_key:key});
    const item={entity_id,state,attributes};
    states.set(entity_id,item);
    return item;
  };
  add('text','manual_feed_dual_h1','0');
  add('text','manual_feed_dual_h2','unavailable');
  add('binary_sensor','food_level_1','on');
  add('binary_sensor','food_level_2','off');
  add('sensor','total_dispensed_hopper_1','4');
  add('sensor','error_message','No error');
  add('switch','microphone','off');
  add('switch','video_timestamp','on');
  add('button','reset_desiccant','unknown');
  add('button','cancel_manual_feed','unavailable');
  const plan=add('switch','feeding_schedule','on',{device_id:123456,
    schedule:[{key:'24300',hour:6,minute:45,values:[1,2],weekdays:[1,3],enabled:true,label:'早餐',status:'pending',today:true}]});
  const profile=petkitProfile({model_id:'D4SH'},entities,states);
  assert.equal(profile.kind,'feeder');
  assert.equal(profile.mediaId,'123456');
  assert.deepEqual(profile.hoppers.map(({low,total,feed})=>[low,total,feed.available]),[[true,4,true],[false,null,false]]);
  assert.deepEqual([profile.fault,profile.switches.microphone.on,profile.switches.videoTimestamp.on,
    profile.resetDesiccant.available,profile.cancelFeed.available],[null,false,true,true,false]);
  assert.equal(localDay(Date.parse('2026-11-29T16:05:00Z')),'2026-11-30');
  assert.deepEqual(nextMeal(profile.plan,Date.parse('2026-11-29T22:00:00Z')),{at:'2026-11-30',hour:6,minute:45,label:'早餐'});
  const {past,upcoming}=mealTimeline({...profile.plan,skipToday:true},Date.parse('2026-11-29T22:00:00Z'));
  assert.deepEqual([past.day,past.status,past.canSkip],['2026-11-25','',false]);
  assert.deepEqual(upcoming.map(row=>[row.day,row.status,row.canSkip]),[
    ['2026-11-30','pending',true],['2026-12-02','',true],['2026-12-07','',true],
    ['2026-12-09','',true],['2026-12-14','',true]]);
  assert.deepEqual(mealRequest('edit',{...profile.plan.schedule[0],revision:profile.plan.revision},profile.plan),{
    service:'edit_feeding_schedule_entry',data:{device_id:123456,key:'24300',hour:6,minute:45,values:[1,2],weekdays:[1,3],label:'早餐'}});
  plan.attributes.schedule[0].label='早饭';
  assert.equal(mealRequest('remove',{key:'24300',revision:profile.plan.revision},feedingPlan(plan)),null);
  add('binary_sensor','lack_warning','unavailable');
  add('sensor','drink_times','0');
  add('sensor','filter_percent','42');
  add('button','reset_filter','unknown');
  add('button','pause','unknown');
  add('button','resume','unavailable');
  add('switch','indicator_light','off');
  const fountain=petkitProfile({model_id:'CTW3'},entities,states);
  assert.deepEqual([fountain.waterLow,fountain.drinkCount,fountain.filter],[null,0,42]);
  assert.equal(fountain.switches.indicatorLight.on,false);
  assert.equal(fountain.resetFilter.available,true);
  assert.equal(fountain.running,true);
  assert.equal(petkitProfile({model:'Eversweet Max Cordless'},entities,states).kind,'fountain');
});

test('only an online feeder with an enabled, stream-capable camera can retry an unavailable stream',()=>{
  const entries=['camera.preview','switch.camera'].map(entity_id=>({entity_id,translation_key:'camera'}));
  const states=new Map(),profile=()=>petkitProfile({model_id:'D4SH'},entries,states);
  const preview={state:'unavailable',attributes:{supported_features:2}};
  states.set('camera.preview',preview);
  states.set('switch.camera',{state:'on'});
  const canRetry=profile();
  assert.equal(canRetry.camera.retryable,true);
  assert.equal(petkitCameraProblem('online',canRetry,true),undefined);
  assert.match(petkitCameraProblem('online',canRetry),/相机暂不可用/);
  assert.match(petkitCameraProblem('offline',canRetry,true),/离线/);
  assert.match(petkitCameraProblem('unknown',canRetry,true),/同步设备/);
  assert.match(petkitCameraProblem('online',{...canRetry,stale:true},true),/同步设备/);
  for(const item of [{state:'unknown',attributes:preview.attributes},{state:'unavailable'},
    {state:'unavailable',attributes:{supported_features:1}},
    {state:'unavailable',attributes:{supported_features:2,restored:true}},undefined]){
    states.set('camera.preview',item);
    assert.equal(profile().camera.retryable,false);
    assert.match(petkitCameraProblem('online',profile(),true),/相机暂不可用/);
  }
  states.set('camera.preview',preview);
  for(const state of ['off','unknown','unavailable']){
    states.set('switch.camera',{state});
    assert.equal(profile().camera.retryable,false);
    assert.ok(petkitCameraProblem('online',profile(),true));
  }
  states.delete('switch.camera');
  assert.equal(profile().camera.retryable,false);
  preview.state='idle';
  assert.equal(petkitCameraProblem('online',profile(),true),undefined);
});

test('a stream that never sends its first segment reports a safe upstream timeout',async()=>{
  const signal=AbortSignal.abort(new DOMException('private upstream details','TimeoutError'));
  await assert.rejects(readCameraAsset('http://localhost/','test','master_playlist.m3u8',signal),{
    status:504,message:'等待 Home Assistant 提供首段直播画面超时，请检查小佩集成和相机状态。',
  });
});

const command=process.env.NEST_TEST_FFMPEG||'ffmpeg';
let hasFfmpeg=false;
try{execFileSync(command,['-version'],{stdio:'ignore'});hasFfmpeg=true;}catch{}
test('Petkit archive normalizes old and new clips, handles Shanghai midnight and serves seekable private MP4s',
  {skip:!hasFfmpeg&&'FFmpeg is required for the media integration test'},async t=>{
    const temp=await mkdtemp(join(tmpdir(),'nesthub-petkit-qa-'));
    assert.equal(dirname(resolve(temp)),resolve(tmpdir()));
    assert.match(basename(temp),/^nesthub-petkit-qa-/);
    const db=new DatabaseSync(':memory:');
    const src=join(temp,'ha-media'),root=join(temp,'album'),fixture=join(temp,'source.mp4');
    const entry={uid:1,device:3,mediaId:'123456'};
    let clock=Date.parse('2026-11-29T15:59:00Z');
    db.exec('CREATE TABLE devices(id INTEGER PRIMARY KEY); INSERT INTO devices VALUES(3);');
    t.after(async()=>{db.close();await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
    execFileSync(command,['-nostdin','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:size=160x90:rate=24',
      '-f','lavfi','-i','sine=frequency=800','-t','0.75','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',fixture]);
    const directory=join(src,entry.mediaId,'20261129','video');
    await mkdir(directory,{recursive:true});
    const saveClip=async (time,folder=directory)=>{
      const stamp=Date.parse(time);
      const path=join(folder,`${entry.mediaId}_${stamp/1000}.mp4`);
      await copyFile(fixture,path);await utimes(path,new Date(stamp),new Date(stamp));
    };
    await saveClip('2026-11-29T14:00:00Z');
    const categorized=join(src,'petkit',entry.mediaId,'20261129','eat','video');
    await mkdir(categorized,{recursive:true});
    const aviStamp=Date.parse('2026-11-29T14:10:00Z');
    const avi=join(categorized,`${entry.mediaId}_${aviStamp/1000}.avi`);
    execFileSync(command,['-nostdin','-hide_banner','-loglevel','error','-i',fixture,'-c:v','mpeg4','-c:a','libmp3lame',avi]);
    await utimes(avi,new Date(aviStamp),new Date(aviStamp));
    const oldStamp=Date.parse('2026-11-29T13:00:00Z');
    const oldClip='clip-'+oldStamp/1000;
    const oldDir=join(root,'1','3','2026-11-29');
    await mkdir(oldDir,{recursive:true});
    const oldFile=join(oldDir,oldClip+'.mp4');
    await copyFile(avi,oldFile);
    await utimes(oldFile,new Date(oldStamp),new Date(oldStamp));
    const album=createPetkitAlbum(db,{root,source:src,deviceRows:()=>[entry],command,clock:()=>clock});
    db.prepare('INSERT INTO petkit_media VALUES(?,?,?,?,?,?)').run(3,'2026-11-29',oldClip,oldStamp,'old-version','pet');
    await Promise.all([album.refresh(),album.refresh()]);
    assert.deepEqual(album.overview(entry).days.map(row=>[row.day,row.review,row.clips.length]),[['2026-11-29',null,3]]);
    for(const name of [oldClip,'clip-'+aviStamp/1000]){
      const {filename}=await album.asset(entry,'2026-11-29',name);
      const video=await readFile(filename);
      assert.equal(video.subarray(4,8).toString(),'ftyp');
      assert.ok(video.indexOf('moov')<video.indexOf('mdat'));
      execFileSync(command,['-nostdin','-hide_banner','-loglevel','error','-xerror','-i',filename,'-f','null','-']);
    }
    clock=Date.parse('2026-11-29T16:15:00Z');
    await saveClip('2026-11-29T16:05:00Z');
    await album.refresh();
    const result=album.overview(entry);
    assert.equal(result.state,'ready');
    assert.deepEqual(result.days.map(row=>[row.day,row.review,row.clips.length]),[['2026-11-30',null,1],['2026-11-29',null,3]]);
    assert.deepEqual(result.days[1].clips.map(clip=>clip.stamp),[aviStamp,Date.parse('2026-11-29T14:00:00Z'),oldStamp]);
    assert.equal(result.days[1].clips[0].eventType,'eat');
    const thumbName='thumb-'+aviStamp/1000;
    assert.ok(db.prepare('SELECT 1 FROM petkit_media WHERE device=? AND day=? AND name=?').get(entry.device,'2026-11-29',thumbName));
    const [thumbnail,simultaneous]=await Promise.all([album.thumbnail(entry,'2026-11-29',thumbName),album.thumbnail(entry,'2026-11-29',thumbName)]);
    assert.deepEqual(thumbnail,simultaneous);
    const jpeg=await readFile(thumbnail.filename);
    assert.deepEqual([...jpeg.subarray(0,3)],[255,216,255]);
    assert.deepEqual(await album.thumbnail(entry,'2026-11-29',thumbName),thumbnail);
    assert.equal(await album.thumbnail({...entry,device:4},'2026-11-29',thumbName),null);
    const event=await album.asset(entry,'2026-11-29',oldClip);
    const buffer=await readFile(event.filename);
    assert.equal(buffer.subarray(4,8).toString(),'ftyp');
    assert.equal(await album.asset(entry,'2026-11-29','review'),null);
    assert.equal(await album.asset(entry,'2026-11-29','cover'),null);
    await assert.rejects(readFile(join(oldDir,'review.mp4')),{code:'ENOENT'});
    const http=createServer((req,res)=>req.url==='/thumbnail'?servePetkitAsset(req,res,thumbnail,false):servePetkitAsset(req,res,event,true));
    await new Promise(done=>http.listen(0,'127.0.0.1',done));
    try{
      const url=`http://127.0.0.1:${http.address().port}`;
      const stream=await fetch(url,{headers:{Range:'bytes=4-7'}});
      assert.equal(stream.status,206);
      assert.equal(stream.headers.get('content-range'),`bytes 4-7/${buffer.length}`);
      assert.equal(stream.headers.get('content-disposition'),`attachment; filename="${oldClip}-2026-11-29.mp4"`);
      assert.equal(await stream.text(),'ftyp');
      assert.equal((await fetch(url,{headers:{Range:'bytes=-0'}})).status,416);
      const photo=await fetch(url+'/thumbnail');
      assert.equal(photo.headers.get('content-type'),'image/jpeg');
      assert.deepEqual(Buffer.from(await photo.arrayBuffer()),jpeg);
    }finally{await new Promise(done=>http.close(done));}
    await saveClip('2026-11-29T14:15:00Z');
    await album.refresh();
    assert.deepEqual(await readFile(event.filename),buffer);
    await assert.rejects(readFile(join(oldDir,'review.mp4')),{code:'ENOENT'});
    const orig=join(src,'petkit-vlog',entry.mediaId);
    await mkdir(orig,{recursive:true});
    const importPath=join(orig,'2026-11-29.mp4');
    await copyFile(fixture,importPath);
    await utimes(importPath,new Date('2026-11-29T13:00:00Z'),new Date('2026-11-29T13:00:00Z'));
    await album.refresh();
    assert.equal(album.overview(entry).days[1].review,'original');
    assert.ok((await album.asset(entry,'2026-11-29','cover'))?.size>100);
    await rm(src,{recursive:true});
    clock=Date.parse('2027-03-01T01:00:00Z');
    await album.refresh();
    const calendar=album.overview(entry,{calendar:true});
    assert.deepEqual(calendar.days,['2027-03-01','2026-11-30','2026-11-29']);
    assert.equal(calendar.selected.day,'2026-11-30');
    assert.equal(album.overview(entry,{calendar:true,day:'2026-12-30'}).selected.day,'2026-11-30');
    assert.deepEqual(album.overview(entry,{calendar:true,day:calendar.today}).selected,
      {day:calendar.today,review:null,cover:false,clips:[]});
    assert.equal(album.overview(entry,{calendar:true,day:'2026-11-29'}).selected.clips.length,4);
    assert.ok(await album.asset(entry,'2026-11-29','original'));
    assert.ok(await album.asset(entry,'2026-11-29',oldClip));
    assert.deepEqual(await album.thumbnail(entry,'2026-11-29',thumbName),thumbnail);
  });
