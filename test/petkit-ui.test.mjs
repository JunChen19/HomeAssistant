import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext,runInContext} from 'node:vm';

const source=readFileSync(new URL('../public/petkit.js',import.meta.url),'utf8');
const day='2026-12-13';
const stamp=Date.parse(day+'T11:00:00+08:00');
const selected={
  day,review:null,canReview:true,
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
  assert.deepEqual(requests,[{route:'petkit-album',payload:{device:1,calendar:true,eventPhotos:true,day}}]);
  const html=run('petEventView(d,petAlbum.selected)');
  assert.match(html,/全部 2.*宠物到访 1.*进食 1.*出粮 0/);
  assert.match(html,/进食 · 视频/);
  const legacyReview=run('petReviewView(petAlbum.selected)');
  assert.match(legacyReview,/当前家庭服务器暂不支持手动制作回顾/);
  assert.doesNotMatch(legacyReview,/当天暂无可用于制作回顾的素材|data-pet="make-review"/);
  assert.match(run('petReviewView({day,canReview:false})'),/当天暂无可用于制作回顾的素材/);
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

test('an unfinished local review can be retried after two minutes',()=>{
  const run=renderer();
  run("selected={...selected,reviewState:'working'};petReviewRequest={day,started:Date.now()-120001,working:true}");
  const html=run('petReviewView(selected)');
  assert.match(html,/暂未收到制作结果/);
  assert.match(html,/<button type="button" data-pet="make-review">重试制作/);
});
