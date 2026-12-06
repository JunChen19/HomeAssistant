import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import '../public/device-summary.js';


const entity_id='fan.demo';
const devices=[{id:'fan',name:'演示风扇',model:'demo.fan.fixture',config_entries:['x'],
  identifiers:[['xiaomi_home','demo-fan']]}];
const entities=[{id:'fan',device_id:'fan',platform:'xiaomi_home',config_entry_id:'x',entity_id}];

devices.push({id:'heat',name:'演示油汀取暖器',model:'demo.heater',config_entries:['x'],identifiers:[['xiaomi_home','demo-heat']]});
entities.push({id:'heat',device_id:'heat',platform:'xiaomi_home',config_entry_id:'x',entity_id:'climate.demo'});
function installTestTransports(devices,entities) {
  const fetchRequest=globalThis.fetch;
  globalThis.fetch=(url,init)=>{
    if(new URL(url).origin===process.env.VOICE_TEST_ORIGIN)return fetchRequest(url,init);
    throw Error('Unexpected origin in voice habit test');
  };
  const registry={
    'config_entries/get':[{entry_id:'x',domain:'xiaomi_home',state:'loaded'}],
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

test('voice habits confirm within a conversation, use live values and reset through HTTP',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'nesthub-voice-habits-'));
  const password='voice-fixture-pass';
  const services=[];
  const fan={entity_id,state:'on',attributes:{supported_features:1,percentage:25,friendly_name:'演示风扇'}};
  const heater={entity_id:'climate.demo',state:'off',attributes:{supported_features:401,temperature:21,min_temp:16,max_temp:28,
    target_temp_step:1,current_temperature:20,hvac_modes:['heat','off'],preset_modes:['正常','强暖']}};
  const heating=[];
  const fixture=createServer(async(req,res)=>{
    const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    if(req.url==='/api/states')return send([fan,heater]);
    if(req.url==='/api/states/climate.demo')return send(heater);
    if(req.url.startsWith('/api/services/climate/')){
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const command=JSON.parse(Buffer.concat(chunks));
      assert.equal(command.entity_id,heater.entity_id);
      heating.push(req.url);
      if(req.url.endsWith('/turn_on'))heater.state='heat';
      else if(req.url.endsWith('/turn_off'))heater.state='off';
      else if(req.url.endsWith('/set_temperature'))heater.attributes.temperature=command.temperature;
      else return send({},404);
      return send([]);
    }
    if(req.url==='/api/states/'+entity_id)return send(fan);
    if(req.url!=='/api/services/fan/set_percentage')return send({},404);
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const command=JSON.parse(Buffer.concat(chunks));
    services.push(command);
    fan.attributes.percentage=command.percentage;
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
  await api('voice/settings',{devices:synced.devices.map(device=>device.id)});
  const say=(text,requestId,conversationId,options={})=>api('voice/command',{text,requestId,conversationId,...options});

  const demoFan=synced.devices.find(device=>device.name==='演示风扇');
  const fanOnly=await api('voice/settings',{devices:[demoFan.id]});
  assert.deepEqual(fanOnly.devices,[demoFan.id]);
  const summary=globalThis.deviceSummary(demoFan,synced.rules.filter(rule=>rule.device===demoFan.id));
  const status=await say('演示风扇状态怎么样','fan-status','status');
  assert.equal(status.reply,`演示风扇，${summary.text}。`);
  assert.equal(status.followUp,false);
  const working=await say('家里哪些设备正在工作','working','status');
  assert.equal(working.reply,status.reply);
  assert.match((await say('哪些设备需要处理','no-alerts','status')).reply,/没有确认需要处理的授权设备/);
  assert.doesNotMatch((await say('家里设备状态','authorized-only','status')).reply,/取暖器/);
  assert.match((await say('演示风扇在线吗','fan-online','status')).reply,/在线/);

  fan.state='unavailable';
  const unavailable=await say('演示风扇状态怎么样','fan-unavailable','status');
  assert.match(unavailable.reply,/离线|未知|待确认|不可用/);
  assert.match((await say('哪些设备正在工作','no-working','status')).reply,/没有确认正在工作的授权设备/);
  fan.state='on';
  const monitor='演示风扇监控告警';
  await api('rule',{device:demoFan.id,label:monitor,entity:entity_id,bad:'on',good:'off'});
  fan.state='unavailable';
  const pending=await say('哪些设备需要处理','pending-alert','status');
  assert.match(pending.reply,/演示风扇.*演示风扇监控告警（状态待确认）/);
  const demoHeater=synced.devices.find(device=>device.id!==demoFan.id);
  await api('voice/settings',{devices:[demoHeater.id]});
  assert.doesNotMatch((await say('哪些设备需要处理','unauthorized-alert','status')).reply,/演示风扇/);
  await api('voice/settings',{devices:synced.devices.map(device=>device.id)});
  await api('device-visibility',{device:demoFan.id,hidden:true});
  assert.doesNotMatch((await say('哪些设备需要处理','hidden-alert','status')).reply,/演示风扇/);
  await api('device-visibility',{device:demoFan.id,hidden:false});
  fan.state='off';
  assert.doesNotMatch((await say('哪些设备需要处理','recovered-alert','status')).reply,/演示风扇监控告警/);
  fan.state='on';
  assert.deepEqual(services,[]);
  assert.deepEqual(heating,[]);

  const proposal=await say('有点热','first','initial');
  assert.equal(proposal.followUp,true);
  assert.match(proposal.reply,/35%/);
  const unrelated=await say('确认','other','unrelated',{followUp:true});
  assert.equal(unrelated.followUp,false);
  assert.deepEqual(services,[]);
  const negated=await say('确认','blocked','initial',{followUp:true,alternatives:['不确认']});
  assert.match(negated.reply,/否定或取消/);
  assert.deepEqual(services,[]);

  const repeated=await say('有点热','second','training');
  assert.equal(repeated.followUp,true);
  const confirmed=await say('确认','accepted','training',{followUp:true});
  assert.match(confirmed.reply,/已执行/);
  assert.deepEqual(services,[{entity_id,percentage:35}]);

  fan.attributes.percentage=62;
  const learned=await say('有点热','learned','ordinary');
  assert.equal(learned.followUp,false);
  assert.match(learned.reply,/已执行/);
  assert.deepEqual(services,[{entity_id,percentage:35},{entity_id,percentage:72}]);
  const replay=await say('有点热','learned','ordinary');
  assert.match(replay.reply,/已处理/);
  assert.deepEqual(services,[{entity_id,percentage:35},{entity_id,percentage:72}]);

  const reset=await api('voice/habits/reset',{});
  assert.equal(reset.habits,0);
  const afterReset=await say('有点热','after-reset','ordinary');
  assert.equal(afterReset.followUp,true);
  assert.match(afterReset.reply,/82%/);
  assert.deepEqual(services,[{entity_id,percentage:35},{entity_id,percentage:72}]);

  const help=await say('我可以如何操作取暖器？','how','heat');
  assert.ok(help.examples.some(s=>s.includes('目标温度')));
  assert.match(help.reply,/16.*28/);
  assert.match((await say('家里有哪些离线设备','overview','heat')).reply,/在线/);
  const ask=await say('打开取暖器并设为24度','heat-ask','heat');
  assert.equal(ask.followUp,true);
  await say('取消','cancel','heat');
  await say('确认执行','stale','heat');
  assert.deepEqual(heating,[]);
  await say('打开取暖器并设为24度','heat-again','heat');
  await say('确认执行','heat-yes','heat');
  assert.deepEqual(heating,['/api/services/climate/turn_on','/api/services/climate/set_temperature']);
  assert.match((await say('取暖器目标温度是多少','read','heat')).reply,/24/);
  const words=await (await fetch(base+'voice/vocabulary',{headers:{Authorization:'Bearer '+token}})).json();
  assert.ok(words.words.includes('取暖器调到'));
  const heard='吃暖气调到二十五度';
  const repaired=await say(heard,'misheard','heat');
  assert.equal(repaired.text,heard);
  assert.equal(repaired.correctedText,'取暖器调到二十五度');
  assert.match(repaired.reply,/确认.*取暖器.*25度/);
  assert.equal(heating.length,2);
  await say('取消','cancel-repair','heat');
  await say('确认执行','expired-repair','heat');
  assert.equal(heating.length,2);
  await say(heard,'retry-repair','heat');
  assert.match((await say('确认执行','accept-repair','heat')).reply,/状态已更新/);
  assert.equal(heating.length,3);
  assert.equal(heater.attributes.temperature,25);
  assert.match((await say('取暖器目标温度是多少','read-repair','heat')).reply,/25/);
  assert.match((await say('调节取暖器温度','missing','heat')).reply,/多少度/);
  assert.match((await say('二十四度','supply','heat')).reply,/确认.*24度/);
  assert.equal(heating.length,3);
  await say('确认','accept-supply','heat');
  assert.equal(heater.attributes.temperature,24);
  await say('关闭取暖器','stop','heat');
  assert.equal(heater.state,'off');
  await say('把取暖器调到27度','before-revoke','heat');
  await api('voice/settings',{devices:[synced.devices.find(d=>d.name==='演示风扇').id]});
  await say('确认执行','revoked','heat');
  assert.equal(heater.attributes.temperature,24);
});
