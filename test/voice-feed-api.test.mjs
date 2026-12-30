import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';


const devices=['main','partial'].map((id,index)=>({
  id, name:index?'演示乙':'演示甲', model:'D4SH', model_id:'D4SH', config_entries:['p'], identifiers:[['petkit',id]],
}));
const entities=devices.flatMap(({id})=>[1,2].flatMap(hopper=>[
  {device_id:id,translation_key:'manual_feed_dual_h'+hopper,entity_id:`text.${id}_${hopper}`},
  {device_id:id,translation_key:'manual_dispensed_hopper_'+hopper,entity_id:`sensor.${id}_${hopper}`},
])).map(row=>({...row,platform:'petkit',config_entry_id:'p'}));
for(const {id} of devices)for(const domain of ['camera','switch']){
  entities.push({device_id:id,translation_key:'camera',entity_id:domain+'.'+id,platform:'petkit',config_entry_id:'p'});
}

function installTestTransports(devices,entities) {
  const fetchRequest=globalThis.fetch;
  globalThis.fetch=(url,init)=>{
    if(new URL(url).origin===process.env.VOICE_TEST_ORIGIN)return fetchRequest(url,init);
    throw Error('Unexpected origin in voice Petkit test');
  };
  const registry={
    'config_entries/get':[{entry_id:'p',domain:'petkit',state:'loaded'}],
    'config/area_registry/list':[],
    'config/device_registry/list':devices,
    'config/entity_registry/list':entities,
    get_config:{unit_system:{temperature:'°C'}},
  };
  globalThis.WebSocket=class extends EventTarget{
    constructor(){super();this.respond({type:'auth_required'});}
    respond(data){queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)})));}
    send(json){
      const {id,type}=JSON.parse(json);
      this.respond(type==='auth'?{type:'auth_ok'}:{type:'result',id,success:Object.hasOwn(registry,type),result:registry[type]});
    }
    close(){}
  };
}

test('voice API executes two observed hoppers serially, suppresses replays and reports partial results',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nesthub-voice-petkit-'));
  const password='voice-fixture-pass';
  const services=[];
  const states=new Map(entities.map(({entity_id})=>{
    const camera=entity_id.startsWith('camera.');
    const state=camera?'idle':entity_id.startsWith('switch.')?'on':'0';
    return [entity_id,{entity_id,state,attributes:camera?{supported_features:2}:{}}];
  }));
  const fixture=createServer(async(req,res)=>{
    const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    if(req.url==='/api/states')return send([...states.values()]);
    if(req.url.startsWith('/api/states/')){
      const row=states.get(req.url.split('/').at(-1));
      return row?send(row):send({},404);
    }
    if(req.url!=='/api/services/text/set_value')return send({},404);
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const {entity_id,value}=JSON.parse(Buffer.concat(chunks));
    services.push(entity_id);
    if(entity_id==='text.partial_2')return send({},502);
    const sensor=states.get(entity_id.replace('text.','sensor.'));
    sensor.state=String(Number(sensor.state)+Number(value));
    send([]);
  });
  let child;
  t.after(async()=>{
    if(child&&child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
    fixture.closeAllConnections();
    if(fixture.listening)await new Promise(resolve=>fixture.close(resolve));
    await rm(folder,{recursive:true,force:true});
  });
  fixture.listen(0,'127.0.0.1');
  await once(fixture,'listening');
  const origin='http://127.0.0.1:'+fixture.address().port;
  const preload='data:text/javascript,'+encodeURIComponent(`(${installTestTransports})(${JSON.stringify(devices)},${JSON.stringify(entities)})`);
  child=spawn(process.execPath,['--import',preload,fileURLToPath(new URL('../server.mjs',import.meta.url))],{
    env:{...process.env,NEST_HA_APP:'0',HUB_HOST:'127.0.0.1',PORT:'0',NEST_USER:'owner',NEST_PASSWORD:password,
      DATA_DIR:folder,POLL_MS:'60000',VOICE_TEST_ORIGIN:origin},stdio:['ignore','pipe','inherit'],
  });
  const [line]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('Server exited');})]);
  const base='http://127.0.0.1:'+ /listening on (\d+)/u.exec(line.toString())[1]+'/api/';
  let token='';
  const api=async(path,body)=>{
    const response=await fetch(base+path,{method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,200,path+' '+JSON.stringify(result));
    return result;
  };
  token=(await api('login',{name:'owner',password})).token;
  await api('bridge',{url:origin,token:'fixture-ha'});
  const synced=await api('sync',{});
  assert.equal(synced.devices.length,2);
  const turn=(text,conversationId='guide')=>api('voice/command',{text,conversationId,followUp:true});
  assert.match((await turn('你是谁')).reply,/选择设备/);
  assert.match((await turn('查看全屋设备')).reply,/选择语音设备/);
  const only=synced.devices[0];
  await api('voice/settings',{devices:[only.id]});
  for(const [text,kind] of [['打开全屋布局','home_layout'],['看看缅因猫','home_layout'],['编辑布局','home_layout_edit']]){
    const ask=await turn(text);
    assert.equal(ask.navigate,undefined);
    assert.deepEqual(ask.choices,['确认跳转','取消']);
    assert.equal((await turn('确认跳转','other')).navigate,undefined);
    assert.deepEqual((await turn('确认跳转')).navigate,{kind});
    assert.equal((await turn('确认跳转')).navigate,undefined);
    await turn(text);
    await turn('取消');
    assert.equal((await turn('确认跳转')).navigate,undefined);
  }
  await turn('编辑布局');
  await api('voice/settings',{devices:[synced.devices[1].id]});
  assert.equal((await turn('确认跳转')).navigate,undefined);
  await api('voice/settings',{devices:[only.id]});
  const current=await turn('查看全屋设备状态');
  assert.equal(current.navigate,undefined);
  assert.ok(current.reply.includes(only.name));
  assert.ok(!current.reply.includes(synced.devices[1].name));
  const guide=await turn('能让你干什么？');
  assert.equal(guide.choices.length,1);
  const manual=await turn(guide.choices[0]);
  assert.ok(manual.examples.includes('打开'+only.name+'影像相册'));
  assert.ok(manual.examples.includes('重试'+only.name+'直播'));
  const live=await turn('重试喂食机实时视频');
  assert.deepEqual(live.choices,['确认跳转','取消']);
  assert.equal(live.navigate,undefined);
  assert.equal((await turn('确认跳转','another')).navigate,undefined);
  assert.deepEqual((await turn('确认跳转')).navigate,{kind:'pet_live',device:only.id});
  await turn('重试直播');
  const camera=states.get(only.petkit.camera.entity);
  camera.state='unavailable';
  await api('sync',{});
  assert.deepEqual((await turn('确认跳转')).navigate,{kind:'pet_live',device:only.id});
  assert.equal((await turn('看实时画面')).followUp,false);
  assert.match((await turn('重试直播')).reply,/相机暂不可用.*重试直播/);
  const cameraSwitch=states.get(only.petkit.switches.camera.entity);
  cameraSwitch.state='off';
  await api('sync',{});
  const unavailable=await turn('确认跳转');
  assert.match(unavailable.reply,/相机已关闭/);
  assert.equal(unavailable.navigate,undefined);
  cameraSwitch.state='on';
  camera.state='idle';
  await api('sync',{});
  assert.equal((await turn('打开相册')).navigate,undefined);
  assert.equal((await turn('确认跳转','another')).navigate,undefined);
  assert.deepEqual((await turn('确认跳转')).navigate,{kind:'album',device:only.id});
  await turn('打开相册');
  const refusal=await api('voice/command',{text:'确认跳转',conversationId:'guide',followUp:true,alternatives:['别跳转']});
  assert.equal(refusal.navigate,undefined);
  assert.equal((await turn('确认跳转')).navigate,undefined);
  await turn('打开相册');
  await turn('取消');
  assert.equal((await turn('确认跳转')).navigate,undefined);
  await turn('打开相册');
  await api('voice/settings',{devices:synced.devices.map(device=>device.id)});
  assert.equal((await turn('确认跳转')).navigate,undefined);
  assert.deepEqual(services,[]);
  const say=(text,requestId)=>api('voice/command',{text,requestId});
  const vocab=await fetch(base+'voice/vocabulary',{headers:{Authorization:'Bearer '+token}}).then(r=>r.json());
  assert.ok(vocab.words.includes('给小猫加餐'));
  assert.ok(vocab.words.includes('重试直播'));
  for(const phrase of ['打开全屋布局','查看全屋设备','编辑布局','看看缅因猫','暂停猫咪动画','继续猫咪动画','确认跳转'])assert.ok(vocab.words.includes(phrase));
  const first=await say('演示甲给小猫夹菜','one');
  assert.equal(first.correctedText,'演示甲给小猫加餐');
  assert.match(first.reply,/已记录1 号仓 1 份、2 号仓 1 份/u);
  assert.match((await say('演示甲加餐','one')).reply,/近期已提交/u);
  assert.deepEqual(services,['text.main_1','text.main_2']);
  assert.match((await say('演示乙加餐','two')).reply,/已记录1 号仓 1 份。下一仓的指令结果暂未确认/u);
  assert.match((await say('演示乙加餐','two')).reply,/近期已提交/u);
  assert.deepEqual(services,['text.main_1','text.main_2','text.partial_1','text.partial_2']);
});
