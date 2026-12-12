import test from 'node:test';
import assert from 'node:assert/strict';
import {listControls} from '../controls.mjs';
import {voiceDevice,voiceTargets,localVoice,readVoiceTarget} from '../voice.mjs';
import {miVoice} from '../voice-mi.mjs';
import {guideVoice,pageVoice} from '../voice-guide.mjs';
import {planDialog} from '../voice-dialog.mjs';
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
