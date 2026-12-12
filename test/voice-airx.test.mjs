import test from 'node:test';
import assert from 'node:assert/strict';
import {listControls} from '../controls.mjs';
import {voiceDevice,voiceTargets,localVoice,readVoiceTarget} from '../voice.mjs';
import {miVoice} from '../voice-mi.mjs';
import {guideVoice,pageVoice} from '../voice-guide.mjs';
import {planDialog} from '../voice-dialog.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createVoiceLearning,voiceScope} from '../voice-learning.mjs';
import '../public/device-summary.js';

function humidifier(id=1,area='演示区'){
  const entity='humidifier.demo'+id;
  const operations=listControls({entity_id:entity,state:'on',attributes:{
    humidity:50,min_humidity:35,max_humidity:75,target_humidity_step:5,
    supported_features:1,mode:'normal',available_modes:['normal','sleep','boost'],
  }});
  operations.find(op=>op.key==='mode').choiceLabels={normal:'标准',sleep:'睡眠',boost:'强力',auto:'自动'};
  const airx={kind:'humidifier',activity:'on',metrics:[
    {label:'当前湿度',value:42,unit:'%'},{label:'目标湿度',value:50,unit:'%'},
    {label:'运行模式',value:'标准'},{label:'水位',value:0,unit:'%'},
  ]};
  return voiceDevice({id,source:'airx',name:'演示加湿器',snapshot:JSON.stringify({
    area,status:'online',airx,controls:[{entity,name:'演示加湿器',available:true,operations}],
  })});
}

function fixture(devices,confirmed=true){
  const calls=[];
  const request=(text,previous)=>miVoice({text,previous,devices,targets:voiceTargets(devices),refreshDevices:()=>devices,
    statuses:()=>devices.map(device=>({device,...globalThis.deviceSummary(device)})),
    control:async (payload,recheck)=>{recheck();calls.push(payload);return {confirmed};}});
  return {request,calls};
}

const switchLabels=['灯光','提示音','负离子','童锁','UV 灯'];
function withSwitches(labels=switchLabels,customName){
  const {id,source,name,status,area,airx,controls}=humidifier();
  airx.metrics.push({label:'机头',value:'正常',unit:''});
  for(const [index,name] of labels.entries()){
    const entity='switch.demo'+index;
    controls.push({entity,name,available:true,operations:listControls({entity_id:entity,state:'off'})});
  }
  return voiceDevice({id,source,originalName:name,name:customName||name,customName,
    snapshot:JSON.stringify({status,area,airx,controls})});
}

test('airx exposes only named settings and announces the exact switch before and after confirmation',async()=>{
  const d=withSwitches(),devices=[d],{request,calls}=fixture(devices);
  const targets=voiceTargets(devices);
  assert.ok(targets.every(target=>target.handle.read));
  assert.ok(targets.some(target=>target.action==='查询机头'));
  const manual=guideVoice({text:'H8操作手册',devices});
  assert.match(manual.reply,/机头正常吗/);
  assert.match((await request('H8的机头分离了吗')).reply,/机头 正常/);
  for(const [index,label] of switchLabels.entries()){
    assert.ok(targets.some(target=>target.action==='查询'+label+'状态'));
    for(const text of ['打开演示区的演示加湿器的'+label,'关闭演示区的演示加湿器的'+label,'演示区的演示加湿器的'+label+'开了吗']){
      assert.ok(manual.examples.includes(text),text);
      const result=await request(text);
      assert.ok(result?.reply.includes(label),text);
      if(text.endsWith('吗'))assert.match(result.reply,/已关闭/);
      else assert.deepEqual(result.choices,['确认执行','取消']);
    }
    assert.equal(calls.length,index);
    const proposal=await request('打开加湿器的'+label);
    assert.ok(proposal.reply.includes('打开'+label));
    const result=await request('确认执行',proposal.state);
    assert.ok(result.reply.includes('打开'+label+'，设备状态已更新'));
    assert.deepEqual(calls.at(-1),{device:1,entity:'switch.demo'+index,control:'power',value:true,confirmed:true});
    d.controls[index+1].operations[0].value=true;
    assert.match((await request('H8'+label+'状态')).reply,/已开启/);
  }
  const slow=fixture(devices,false);
  const pending=await slow.request('把气熙的紫外线灯关掉');
  const reply=await slow.request('确认',pending.state);
  assert.match(reply.reply,/关闭UV 灯.*待确认/);
  assert.match((await slow.request('打开它的提示音',reply.state)).reply,/确认.*打开提示音/);
  assert.match((await slow.request('它的灯光开了吗',reply.state)).reply,/灯光，已开启/);
  assert.match((await slow.request('打开它的未知开关',reply.state)).reply,/未提供/);
  assert.equal(slow.calls[0].value,false);
  assert.equal(slow.calls[0].entity,'switch.demo4');
  assert.match((await request('打开加湿器')).reply,/打开电源/);
});

test('airx accessory names, missing controls and duplicate settings cannot select main power',async()=>{
  const d=withSwitches(['负离子','未知开关']),{request,calls}=fixture([d]);
  assert.match((await request('打开加湿器')).reply,/打开电源/);
  for(const text of ['打开加湿器的童锁','H8的灯光开了吗','打开H8的未知开关','加湿器的UV灯打开','关闭H8机头']){
    const result=await request(text);
    assert.match(result.reply,/未提供/,text);
    assert.equal(result.followUp,undefined);
  }
  d.controls.shift();
  assert.match((await request('打开加湿器')).reply,/未提供/);
  assert.match((await request('打开加湿器的负离子')).reply,/确认.*打开负离子/);
  d.controls.push({...d.controls[0],entity:'switch.other'});
  assert.match((await request('打开加湿器的负离子')).reply,/多个/);
  assert.deepEqual(calls,[]);
  for(const name of ['H8的童锁','加湿器灯光','负离子','H8的不明设置']){
    const named=fixture([withSwitches(switchLabels,name)]);
    const result=await named.request('打开'+name);
    assert.equal(result.followUp,undefined,name);
    assert.match(result.reply,/名称可能重叠/,name);
    assert.match((await named.request('打开'+name+'的主电源')).reply,/确认.*打开电源/);
    assert.deepEqual(named.calls,[]);
  }
  const lamp=voiceDevice({id:2,source:'xiaomi_home',name:'加湿器的灯光',customName:'加湿器的灯光',originalName:'演示灯',
    snapshot:JSON.stringify({status:'online',xiaomi:{kind:'light'},controls:[{entity:'light.demo',
      name:'演示灯',operations:listControls({entity_id:'light.demo',state:'off'})}]})});
  const conflict=fixture([withSwitches(),lamp]);
  assert.match((await conflict.request('打开加湿器的灯光')).reply,/名称重叠/);
  assert.deepEqual(conflict.calls,[]);
});

test('airx pending settings recheck the selected entity, availability, authorization and detached head',async()=>{
  const d=withSwitches(['童锁']),devices=[d],{request,calls}=fixture(devices);
  const ask=()=>request('打开加湿器的童锁');
  const toggle=d.controls[1];
  const first=await ask();
  toggle.entity='switch.replaced';
  assert.match((await request('确认',first.state)).reply,/已变化/);
  const second=await ask();
  toggle.available=false;
  assert.match((await request('确认',second.state)).reply,/不满足/);
  assert.match((await request('加湿器童锁开了吗')).reply,/未知/);
  assert.doesNotMatch(guideVoice({text:'H8操作手册',devices}).reply,/童锁/);
  toggle.available=true;
  const third=await ask();
  devices.pop();
  assert.match((await request('确认',third.state)).reply,/授权已变化/);
  devices.push(d);
  const fourth=await ask();
  d.airx.metrics.at(-1).value='已分离';
  assert.match((await request('确认',fourth.state)).reply,/已变化/);
  d.controls=[];
  assert.match((await request('加湿器机头状态')).reply,/机头 已分离/);
  assert.match((await ask()).reply,/机头已分离.*查询/);
  assert.match((await request('打开H8')).reply,/机头已分离/);
  assert.doesNotMatch(guideVoice({text:'H8操作手册',devices}).reply,/童锁|调到|设为|步长/);
  d.airx.metrics.at(-1).value='未知';
  assert.match((await ask()).reply,/机头状态未知.*查询/);
  assert.deepEqual(calls,[]);
});

test('airx recognition hotwords include the head and available accessories only for an authorized humidifier',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY)');
  const memory=createVoiceLearning(db);
  function words(devices){
    const targets=voiceTargets(devices);
    return memory.vocabulary(1,devices,targets,voiceScope(targets)).words;
  }
  const loaded=words([withSwitches(['童锁','UV 灯','未知开关'])]);
  for(const name of ['童锁','UV 灯','机头'])assert.ok(loaded.includes(name));
  for(const name of ['提示音','灯光','负离子','未知开关'])assert.ok(!loaded.includes(name));
  assert.deepEqual(words([]),[]);
});

test('airx humidity, tank, mode and power use the authorized readouts and never trigger a dehumidifier action',async()=>{
  const devices=[humidifier()],targets=voiceTargets(devices);
  const {request,calls}=fixture(devices);
  for(const [text,expected] of [
    ['airx H8 开了吗',/已开启/],['加湿器当前湿度是多少',/当前湿度 42%/],
    ['加湿器现在的湿度是多少',/当前湿度 42%/],['H8当前的水位是多少',/水位 0%/],
    ['气熙湿度多少',/当前湿度 42%/],['演示区的加湿器目标湿度是多少',/目标湿度 50%/],
    ['H8 水位还剩多少',/水位 0%/],['H8 水位还有多少',/水位 0%/],['看看加湿器还有多少水',/水位 0%/],
    ['气熙现在是什么模式',/运行模式 标准/],['H8加湿器运行状态',/已开启/],
  ])assert.match((await request(text))?.reply??'',expected,text);
  assert.ok(targets.every(target=>target.handle.read));
  assert.match(readVoiceTarget(devices[0],'water_level'),/0 %/);
  assert.equal(localVoice('打开除湿机',targets),null);
  assert.equal(await request('打开除湿机'),null);
  assert.match((await planDialog({text:'有点潮',devices,targets})).reply,/没有可确认/);
  assert.match((await planDialog({text:'室内温湿度',devices,targets})).reply,/当前湿度为42 %/);
  devices[0].airx.action='humidifying';
  assert.match((await request('加湿器正在加湿吗')).reply,/正在加湿/);
  devices[0].airx.metrics.at(-1).value='缺水';
  devices[0].airx.metrics.at(-1).unit='';
  assert.match((await request('H8工作状态')).reply,/缺水，已开启/);
  assert.match((await request('H8缺水吗')).reply,/水位 缺水/);
  assert.deepEqual(calls,[]);
});

test('airx writes require confirmation and return the actual control outcome',async()=>{
  const devices=[humidifier()];
  const {request,calls}=fixture(devices);
  for(const [text,expected,control,value] of [
    ['打开 H8',/确认.*打开电源/,'power',true],
    ['关闭气熙加湿器',/确认.*关闭电源/,'power',false],
    ['把 airx 目标湿度调到百分之五十五',/确认.*目标湿度设为55%/,'humidity',55],
    ['把加湿器调到55%',/确认.*目标湿度设为55%/,'humidity',55],
    ['加湿器切到睡眠模式',/确认.*运行模式设为睡眠/,'mode','sleep'],
    ['气熙H8运行模式设为强力',/确认.*运行模式设为强力/,'mode','boost'],
  ]){
    const before=calls.length;
    const pending=await request(text);
    assert.match(pending?.reply??'',expected,text);
    assert.deepEqual(pending.choices,['确认执行','取消']);
    assert.equal(calls.length,before);
    assert.match((await request('确认执行',pending.state)).reply,/设备状态已更新/);
    assert.deepEqual(calls.at(-1),{device:1,entity:'humidifier.demo1',control,value});
  }
  const slow=fixture(devices,false);
  const pending=await slow.request('打开加湿器');
  assert.match((await slow.request('确认',pending.state)).reply,/指令已发送，设备状态待确认/);
});

test('airx rejects ambiguous, unsupported, stale and offline requests without dispatch',async()=>{
  const d=humidifier(),devices=[d,humidifier(2,'展区')];
  const {request,calls}=fixture(devices);
  assert.match((await request('打开加湿器')).reply,/多台/);
  assert.match((await request('H8水位多少')).reply,/多台/);
  assert.match((await request('展区加湿器目标湿度是多少')).reply,/50%/);
  devices.pop();
  for(const value of [30,54,80])assert.match((await request('H8湿度调到'+value+'%')).reply,/超出范围.*步长/);
  for(const text of ['加湿器切到自动模式','加湿器除湿模式','打开加湿器童锁','H8湿度调到五十五度'])
    assert.match((await request(text)).reply,/未提供/,text);
  assert.equal(await request('不要打开加湿器'),null);
  const pending=await request('H8切到睡眠模式');
  const mode=d.controls[0].operations.find(op=>op.key==='mode');
  mode.choices=['normal'];
  assert.match((await request('确认',pending.state)).reply,/已变化/);
  const humidity=await request('H8湿度调到60%');
  d.controls[0].operations.find(op=>op.key==='humidity').max=55;
  assert.match((await request('确认',humidity.state)).reply,/不满足/);
  const power=await request('关闭加湿器');
  d.status='offline';
  assert.match((await request('确认',power.state)).reply,/离线/);
  assert.match((await request('H8水位是多少')).reply,/未知/);
  d.controls=[];
  assert.match((await request('打开加湿器')).reply,/离线/);
  devices.pop();
  assert.match((await request('确认',power.state)).reply,/授权已变化/);
  assert.equal(await request('打开H8'),null);
  assert.deepEqual(calls,[]);
});

test('airx manual reflects exposed choices, ranges and read-only metrics, with confirmed navigation',async()=>{
  const device=humidifier(),devices=[device];
  const guide=()=>guideVoice({text:'H8操作手册',devices});
  assert.match(guide().reply,/确认.*\n.*35%–75%.*步长 5%.*\n.*标准、睡眠、强力/);
  assert.doesNotMatch(guide().reply,/自动|除湿/);
  const {request,calls}=fixture(devices);
  for(const text of guide().examples.filter(text=>!/(?:设备详情|状态怎么样|在线吗)$/.test(text))){
    const result=await request(text);
    assert.ok(result?.reply,text);
    assert.doesNotMatch(result.reply,/未知|未提供|请重新/,text);
  }
  const page=pageVoice({text:'打开加湿器设备详情',devices});
  assert.ok(page.followUp);
  assert.equal(page.navigate,undefined);
  assert.deepEqual(pageVoice({text:'确认跳转',devices,previous:page.state}).navigate,{kind:'detail',device:1});
  device.controls=[];
  device.airx.metrics=device.airx.metrics.filter(row=>row.label!=='当前湿度');
  assert.match(guide().reply,/只支持查询/);
  assert.doesNotMatch(guide().reply,/当前湿度|调到|设为|步长/);
  assert.match((await request('加湿器当前湿度是多少')).reply,/未知/);
  assert.match((await request('加湿器目标湿度是多少')).reply,/50%/);
  assert.match((await request('加湿器开了吗')).reply,/已开启/);
  assert.match((await request('加湿器模式是什么')).reply,/标准/);
  assert.match((await request('加湿器湿度调到60%')).reply,/未提供/);
  assert.deepEqual(calls,[]);
});
