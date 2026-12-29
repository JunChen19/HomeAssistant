import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {createContext,runInContext} from 'node:vm';

const scripts=['petkit.js','petkit-live.js'].map(file=>readFileSync(new URL('../public/'+file,import.meta.url),'utf8'));
const feeder=(petkit={},status='online')=>({id:1,status,petkit:{kind:'feeder',hoppers:[{},{}],
  camera:{available:true},switches:{camera:{on:true}},...petkit}});
const start='petkit-live/start',stop='petkit-live/stop',id='a'.repeat(32);

function element(tag){
  const events={};
  return {
    tag,children:[],classList:{add(){}},
    addEventListener(name,fn){events[name]=fn;},emit(name){events[name]();},
    setAttribute(name,value){this[name]=value;},removeAttribute(name){delete this[name];},
    append(...nodes){
      for(const node of nodes){node.remove();node.parentElement=this;this.children.push(node);}
    },
    remove(){
      const parent=this.parentElement;
      if(parent)parent.children=parent.children.filter(child=>child!==this);
      this.parentElement=null;
    },
    get isConnected(){return !!this.parentElement;},
    contains(){return false;},focus(){},load(){},pause(){},async play(){},
  };
}

function page(initial,reply){
  const calls=[],players=[];
  class Hls {
    static isSupported(){return true;}
    static Events={MANIFEST_PARSED:'parsed',ERROR:'error'};
    constructor(){players.push(this);}
    on(name,fn){this[name]=fn;}
    loadSource(url){this.url=url;}
    attachMedia(video){this.video=video;}
    destroy(){this.destroyed=true;}
  }
  const context=createContext({
    window:{NestAndroid:{},Hls,addEventListener(){}},location:{protocol:'https:'},
    document:{body:element('body'),baseURI:'https://demo.invalid/',createElement:element,addEventListener(){}},
    URL,performance,setInterval(){},clearInterval(){},esc:String,working:false,controlPending:false,
    refreshFailed:false,lastRefresh:0,deviceDataStale:()=>false,detail:initial.id,data:initial,
    device:()=>context.data,draw,
    async api(route,body){calls.push([route,body.device??body.id]);return reply(route);},
  });
  for(const script of scripts)runInContext(script,context);
  const live=runInContext('petkitLive',context);
  let html,slot;
  // Follow the same detach/render/mount lifecycle as the device detail page.
  function draw(){
    live.detach();
    html=context.petFeeder(context.data);
    slot=element('div');
    const [attrs]=html.match(/<div[^>]*data-petkit-live-slot[^>]*>/);
    slot.hasAttribute=name=>attrs.includes(name);
    live.mount(slot,context.detail);
  }
  function open(){
    const [button]=html.match(/<button[^>]*data-pet="start-live"[^>]*>/);
    return context.petHandleClick({dataset:{pet:'start-live'},disabled:button.includes('disabled'),
      hasAttribute:name=>button.includes(name),closest:()=>null});
  }
  const visible=node=>node.hidden?[]:[node,...node.children.flatMap(visible)];
  draw();
  return {calls,players,open,get html(){return html;},
    status:()=>visible(slot).find(node=>node.role==='status')?.textContent,
    button:label=>visible(slot).find(node=>node.tag==='button'&&node.textContent===label),
    switchDevice(){context.data={...feeder(),id:2};context.detail=2;draw();},
  };
}

test('live player shows the server reason, releases the failed stream and refreshes once before retry',async()=>{
  const stopped=Promise.withResolvers(),sync=Promise.withResolvers();
  const secondId='b'.repeat(32);
  let stream=id;
  const ui=page(feeder(),route=>route===stop?stopped.promise:route==='sync'?sync.promise:{id:stream});
  await ui.open();
  const first=ui.players[0];
  first.error('error',{fatal:false,type:'networkError'});
  assert.equal(ui.button('重试'),undefined);
  first.error('error',{fatal:true,type:'networkError',response:{code:502}});
  assert.match(ui.status(),/502/);
  assert.ok(first.destroyed);
  stopped.resolve({reason:'Home Assistant 等待相机出流超时。'});
  await setImmediate();
  assert.match(ui.status(),/等待相机出流超时/);
  const retry=ui.button('重试');
  retry.emit('click');
  retry.emit('click');
  assert.deepEqual(ui.calls,[[start,1],[stop,id],['sync',undefined]]);
  stream=secondId;
  sync.resolve(feeder());
  await setImmediate();
  assert.deepEqual(ui.calls.slice(3),[[start,1]]);
  assert.ok(ui.players[1].url.includes(secondId));
  ui.players[1].video.emit('playing');
  assert.equal(ui.status(),'直播中');
  assert.equal(ui.button('重试'),undefined);
});

test('blocked camera entries explain the cause and retry only refreshes while still blocked',async()=>{
  for(const [device,reason] of [
    [feeder({},'offline'),/离线/],
    [feeder({stale:true}),/最新设备状态/],
    [feeder({camera:null}),/未提供.*相机/],
    [feeder({switches:{camera:{on:false}}}),/摄像头已关闭/],
    [feeder({camera:{available:false}}),/相机暂不可用/],
    [feeder({camera:{available:false,retryable:true},switches:{}}),/相机暂不可用/],
  ]){
    const ui=page(device,()=>device);
    assert.match(ui.html,/实时视频/);
    assert.match(ui.html,reason);
    assert.match(ui.html,/data-pet="start-live"[^>]*>重试/);
    await ui.open();
    assert.deepEqual(ui.calls,[['sync',undefined]]);
    assert.equal(ui.status(),undefined);
    assert.match(ui.html,reason);
  }
});

test('retry uses fresh state and displays a rejected stream request after the feeder reconnects',async()=>{
  const ui=page(feeder({},'offline'),route=>{
    if(route==='sync')return feeder();
    throw Error('Home Assistant 拒绝了直播请求。');
  });
  await ui.open();
  assert.deepEqual(ui.calls,[['sync',undefined],[start,1]]);
  assert.match(ui.status(),/拒绝了直播请求/);
  assert.ok(ui.button('重试'));
});

test('retry can request a stream for an enabled but temporarily unavailable camera',async()=>{
  const device=feeder({camera:{available:false,retryable:true}});
  const ui=page(device,route=>route==='sync'?device:{id});
  await ui.open();
  assert.deepEqual(ui.calls,[['sync',undefined],[start,1]]);
  const video=ui.players[0].video;
  video.error={code:3};
  video.emit('error');
  await setImmediate();
  assert.match(ui.status(),/解码/);
  assert.ok(ui.button('重试'));
});

test('closing a retry cancels a late refresh, and leaving during startup releases the late session',async()=>{
  const sync=Promise.withResolvers(),session=Promise.withResolvers();
  const closed=page(feeder({},'offline'),()=>sync.promise);
  const checking=closed.open();
  closed.button('关闭直播').emit('click');
  sync.resolve(feeder());
  await checking;
  assert.deepEqual(closed.calls,[['sync',undefined]]);
  assert.equal(closed.status(),undefined);

  const changed=page(feeder(),route=>route===start?session.promise:{});
  const connecting=changed.open();
  changed.switchDevice();
  session.resolve({id});
  await connecting;
  assert.deepEqual(changed.calls,[[start,1],[stop,id]]);
  assert.equal(changed.players.length,0);
  assert.equal(changed.status(),undefined);
});
