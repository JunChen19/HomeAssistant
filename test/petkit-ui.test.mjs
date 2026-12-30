import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext,runInContext} from 'node:vm';

const source=readFileSync(new URL('../public/petkit.js',import.meta.url),'utf8');
const day='2026-12-13';
const stamp=Date.parse(day+'T11:00:00+08:00');
const selected={
  day,review:null,
  clips:[
    {name:'clip-1797130800',stamp,eventType:'eat'},
    {name:'clip-1797130801',stamp:stamp+1000,eventType:'pet'},
  ],
  photos:[
    {name:'photo-1797130800',stamp,eventType:'eat'},
    {name:'photo-1797130802',stamp:stamp+2000,eventType:'eat'},
  ],
};

function renderer(overrides={}){
  const context=createContext({
    selected,day,detail:1,session:'demo',d:{id:1,petkit:{kind:'feeder'}},
    draw(){},esc:String,native:null,working:false,controlPending:false,
    document:{activeElement:null},app:{querySelector(){return null;}},
    window:{scrollTo(){}},clearTimeout(){},setTimeout(){},
    ...overrides,
  });
  const run=script=>runInContext(script,context);
  run(source);
  run("petAlbum={selected};petDate=day;petPage='album';");
  return run;
}

test('Petkit album counts all events and renders only the active category',async()=>{
  const run=renderer({device(){return {id:1,petkit:{kind:'feeder'}};}});
  await run("petHandleClick({dataset:{pet:'album-filter',petFilter:'eat'}})");
  const html=run('petEventView(d,selected)');
  assert.match(html,/全部 4.*宠物到访 1.*进食 3.*出粮 0/);
  assert.match(html,/进食 · 照片/);
  assert.match(html,/进食 · 视频/);
  assert.doesNotMatch(html,/宠物到访 · 视频/);
});

test('Android keeps video playback native and browses photos from the current category',async()=>{
  const plays=[];
  const run=renderer({native:{playPetkitPlaylist(value,index){plays.push({paths:JSON.parse(value).map(item=>item.path),index});}}});
  run("petFilter='eat';petOpenPlayer(d,'clip-1797130800');");
  assert.deepEqual(plays,[{paths:[`petkit-media/1/${day}/clip-1797130800`],index:0}]);
  await run("petOpenPlayer(d,'photo-1797130802')");
  assert.match(run('petPlayerView()'),/较新照片.*较旧照片/);
  assert.doesNotMatch(run('petPlayerView()'),/保存到相册|<video/);
  assert.equal(plays.length,1);
});

test('new clients request photo dates and can still use a video-only server response',async()=>{
  const requests=[];
  const run=renderer({async api(route,payload){
    requests.push({route,payload:JSON.parse(JSON.stringify(payload))});
    return {days:[day],today:day,selected:{day,review:null,clips:selected.clips}};
  }});
  await run('refreshPetAlbum(d)');
  assert.deepEqual(requests,[{route:'petkit-album',payload:{device:1,calendar:true,eventPhotos:true,highlights:true,day}}]);
  const html=run('petEventView(d,petAlbum.selected)');
  assert.match(html,/全部 2.*宠物到访 1.*进食 1.*出粮 0/);
  assert.match(html,/进食 · 视频/);
  const legacyReview=run('petReviewView(petAlbum.selected)');
  assert.match(legacyReview,/小佩每日精彩.*当天暂无已归档的成片/s);
  assert.doesNotMatch(legacyReview,/每日自动获取|data-pet="preview"/);
  assert.equal(run('petHighlightsView()'),'');
});

test('MAX2 filter replacement still asks before sending the existing action',async()=>{
  const requests=[],confirmations=[];
  let accepted=false;
  const run=renderer({
    confirm(text){confirmations.push(text);return accepted;},
    async api(route,payload){requests.push({route,payload:JSON.parse(JSON.stringify(payload))});return {};},
    device(){return {id:1,petkit:{kind:'fountain'}};},
    data:null,lastRefresh:0,refreshFailed:false,toast(){},
  });
  await run("petHandleClick({dataset:{pet:'filter'}})");
  assert.equal(requests.length,0);
  accepted=true;
  await run("petHandleClick({dataset:{pet:'filter'}})");
  assert.equal(confirmations.length,2);
  assert.match(confirmations[0],/重置滤芯寿命/);
  assert.deepEqual(requests,[{route:'petkit-action',payload:{device:1,action:'filter'}}]);
});

test('only imported Petkit highlights are shown or played with legacy album responses',()=>{
  const plays=[];
  const run=renderer({native:{playPetkitPlaylist(value){plays.push(JSON.parse(value)[0]);}}});
  const local=run("petReviewView({day,review:'review',cover:true,canReview:true,reviewState:'working'})");
  assert.match(local,/小佩每日精彩.*当天暂无已归档的成片/s);
  assert.doesNotMatch(local,/本地回顾|data-pet-cover|data-pet="preview"|正在制作/);

  run("petAlbum.selected={day,review:'original',archiveReview:{name:'review',source:'legacy-local'}}");
  const both=run('petReviewView(petAlbum.selected)');
  assert.match(both,/小佩每日精彩.*data-name="original"/s);
  assert.doesNotMatch(both,/本地回顾|data-name="review"/);
  run("petOpenPlayer(d,'original');petOpenPlayer(d,'review')");
  assert.deepEqual(plays.map(({label,path})=>[label,path]),[
    ['小佩每日精彩',`petkit-media/1/${day}/original`],
  ]);
});

test('confirmed highlights focus the album and wait for an explicit Android playback request',async()=>{
  const requests=[],plays=[];
  let focused=false;
  const run=renderer({
    tab:'总览',detail:0,refresh(){},
    device(id){if(id===1)return {id,petkit:{kind:'feeder'}};},
    app:{querySelector(selector){
      if(selector==='[data-pet-review]')return {focus(){focused=true;}};
    }},
    async api(route,payload){
      requests.push([route,payload.device]);
      return {days:[day],today:day,selected:{...selected,review:'original'},mediaTicket:'demo.1.expired'};
    },
    native:{playPetkitPlaylist(value,index){plays.push({items:JSON.parse(value),index});}},
  });
  run(readFileSync(new URL('../public/voice-conversation.js',import.meta.url),'utf8'));
  run("resetPetkitDetail();cancelVoiceCapture=()=>{};voicePage={close(){},remove(){}};voiceConversation={};");
  await run("openVoiceDestination({kind:'pet_highlights',device:1},voiceConversation,{})");
  assert.deepEqual(requests,[]);
  await run("openVoiceDestination({kind:'pet_highlights',device:1},voiceConversation,voicePage)");
  assert.deepEqual(requests,[['petkit-album',1]]);
  assert.equal(focused,true);
  assert.equal(plays.length,0);
  assert.match(run('petReviewView(petAlbum.selected)'),/data-pet="preview"[^>]+data-name="original">播放原版/);
  await run("petHandleClick({dataset:{pet:'preview',name:'original'}})");
  assert.deepEqual(plays,[{items:[{
    name:'original',label:'小佩每日精彩',path:`petkit-media/1/${day}/original`,ticket:'',
  }],index:0}]);
  assert.equal(run('petPage'),'album');
});

test('stale original playback taps cannot open event clips or a previous day',async()=>{
  const plays=[];
  const run=renderer({
    device(){return {id:1,petkit:{kind:'feeder'}};},
    native:{playPetkitPlaylist(value){plays.push(value);}},
  });
  const play=()=>run("petHandleClick({dataset:{pet:'preview',name:'original'}})");
  await play();
  run("petAlbum.selected={...selected,review:'original'};petDate='2026-12-12'");
  await play();
  assert.deepEqual(plays,[]);
  assert.equal(run('petPage'),'album');
});

test('daily synchronization status is displayed only when provided by the server',()=>{
  const run=renderer();
  assert.equal(run('petAutoHighlightsView()'),'');
  run("petAlbum.autoHighlights={enabled:true,lastChecked:Date.parse(day+'T00:00:00Z'),state:'ok',saved:2}");
  assert.match(run('petAutoHighlightsView()'),/北京时间 08:00.*上次检查.*08:00.*本轮已归档 2 条/s);
  run("Object.assign(petAlbum.autoHighlights,{state:'partial',saved:1})");
  assert.match(run('petAutoHighlightsView()'),/归档 1 条.*部分成片未能同步.*手动同步/s);
  run("Object.assign(petAlbum.autoHighlights,{state:'error',saved:0})");
  assert.match(run('petAutoHighlightsView()'),/最近检查失败.*手动同步/);
  run("Object.assign(petAlbum.autoHighlights,{state:'waiting',lastChecked:null})");
  assert.match(run('petAutoHighlightsView()'),/等待检查/);
  assert.doesNotMatch(run('petAutoHighlightsView()'),/上次检查/);
  run('petAlbum.autoHighlights.enabled=false');
  assert.match(run('petAutoHighlightsView()'),/暂不可用.*检查 Home Assistant/);
});

test('only the Android bridge can offer the official Petkit app from the album',async()=>{
  assert.doesNotMatch(renderer()('petReviewView(selected)'),/打开小佩 App/);
  let opened=0;
  const run=renderer({
    native:{openPetkitApp(){opened++;}},
    device(){return {id:1,petkit:{kind:'feeder'}};},
  });
  assert.match(run('petReviewView(selected)'),/打开小佩 App/);
  assert.equal(opened,0);
  await run("petHandleClick({dataset:{pet:'open-petkit-app'}})");
  assert.equal(opened,1);
});

test('highlight lookup requires capability and ignores a result arriving after the panel is closed',async()=>{
  let respond;
  const requests=[];
  const run=renderer({
    device(){return {id:1,petkit:{kind:'feeder'}};},
    api(route,payload){requests.push([route,payload.device]);return new Promise(resolve=>{respond=resolve;});},
  });
  assert.equal(run('petHighlightsView()'),'');
  await run('listPetHighlights(d)');
  assert.equal(requests.length,0);
  run('petAlbum.canListHighlights=true;');
  const looking=run('listPetHighlights(d)');
  assert.match(run('petHighlightsView()'),/正在查询/);
  await run("petHandleClick({dataset:{pet:'close-highlights'}})");
  respond({items:[{day,status:'ready'}]});
  await looking;
  assert.deepEqual(requests,[['petkit-highlights',1]]);
  assert.doesNotMatch(run('petHighlightsView()'),/成片可用/);
});

test('highlight lookup displays recent dates, status and archived playback without exposing URLs',async()=>{
  const run=renderer({async api(){
    return {items:[
      {day:'2026-12-09',status:'unsupported',url:'https://demo.invalid/manifest.mp4'},
      {day:'2026-12-12',status:'ready',archived:true},
      {day:'2026-12-11',status:'expired'},
      {day:'2026-12-10',status:'unavailable'},
    ]};
  }});
  run('petAlbum.canListHighlights=true;');
  await run('listPetHighlights(d)');
  const html=run('petHighlightsView()');
  assert.match(html,/12-12.*已归档.*查看.*12-11.*已过期.*12-10.*暂无播放地址.*12-09.*请在小佩 App 查看/s);
  assert.doesNotMatch(html,/demo\.invalid|制作中|同步原版/);
});

test('sync requires explicit eligible selection and reports completion only after a read-back',async()=>{
  const prior='2026-12-12',requests=[];
  let imported=false;
  const run=renderer({
    prior,device(){return {id:1,petkit:{kind:'feeder'}};},
    async api(route,payload){
      requests.push([route,payload.day]);
      if(route==='petkit-highlights')return {items:[{day:prior,status:'ready'},{day,status:'expired'}]};
      if(route==='petkit-highlights/sync')return {state:'pending'};
      return {days:[day,prior],today:day,canListHighlights:true,canSyncOriginal:true,
        selected:{day:payload.day,review:imported?'original':null,clips:[]}};
    },
  });
  run('Object.assign(petAlbum,{canListHighlights:true,canSyncOriginal:true});');
  await run('listPetHighlights(d)');
  assert.match(run('petHighlightsView()'),/同步会将原版保存到家庭服务器/);
  await run('syncPetHighlight(d,day)');
  assert.deepEqual(requests,[['petkit-highlights',undefined]]);
  await run('syncPetHighlight(d,prior)');
  assert.match(run('petHighlightsView()'),/请稍后点击「刷新结果」/);
  assert.doesNotMatch(run('petHighlightsView()'),/小佩原版已归档/);
  imported=true;
  await run("petHandleClick({dataset:{pet:'refresh-highlight-sync'}})");
  assert.equal(run('petDate'),prior);
  assert.match(run('petHighlightsView()'),/小佩原版已归档，可以播放/);
  assert.deepEqual(requests,[['petkit-highlights',undefined],['petkit-highlights/sync',prior],['petkit-album',prior]]);
});
