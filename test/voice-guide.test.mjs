import test from 'node:test';
import assert from 'node:assert/strict';
import {guideVoice,pageVoice} from '../voice-guide.mjs';
const feeder={id:1,name:'演示粮机',sourceKey:'demo',aliases:['演示粮机','粮机'],status:'online',petkit:{kind:'feeder',camera:{available:true},switches:{}}};
const devices=[feeder];
test('identity and guide work without devices or a cloud key',()=>{
  for(const text of ['你是谁？','能让你干什么？','你能帮我做什么','操作手册']){
    assert.match(guideVoice({text,devices:[]}).reply,/栖家语音助手.*选择设备/);
  }
  const guide=guideVoice({text:'操作手册',devices});
  assert.equal(guide.choices.length,1);
  const detail=guideVoice({text:guide.choices[0],devices,previous:guide.state});
  assert.match(detail.reply,/实时画面/);
  assert.equal(detail.navigate,undefined);
  assert.equal(guideVoice({text:'打开粮机实时画面',devices}),null);
});
test('frame requires an affirmative next turn with the same authorized camera',()=>{
  const ask=pageVoice({text:'打开实时画面',devices});
  assert.equal(ask.navigate,undefined);
  assert.match(ask.reply,/一帧/);
  const confirm=(devices,text='确认跳转')=>pageVoice({text,devices,previous:ask.state});
  assert.deepEqual(confirm(devices).navigate,{kind:'camera',device:1});
  assert.equal(confirm([]).navigate,undefined);
  assert.equal(confirm([{...feeder,sourceKey:'different'}]).navigate,undefined);
  assert.equal(confirm([{...feeder,status:'offline'}]).navigate,undefined);
  assert.equal(confirm(devices,'不要打开')?.navigate,undefined);
  assert.equal(pageVoice({text:'确认跳转',devices}).navigate,undefined);
  assert.equal(pageVoice({text:'打开摄像头',devices}),null);
});
test('choose between cameras before confirming and never route to a different named device',()=>{
  const second={...feeder,id:2,name:'另一台',aliases:['另一台']};
  const both=[feeder,second];
  const pick=pageVoice({text:'看看实时画面',devices:both});
  const ask=pageVoice({text:pick.choices[1],devices:both,previous:pick.state});
  assert.equal(ask.navigate,undefined);
  assert.equal(pageVoice({text:'确认',devices:both,previous:ask.state}).navigate.device,2);
  assert.equal(pageVoice({text:'打开另一台实时画面',devices:[feeder,{...second,petkit:null}]}).state,undefined);
});
test('album, map, history and plan use only fixed local destinations',()=>{
  for(const [kind,text,extra] of [['album','查看每日回顾',{}],['map','打开清扫地图',{roborock:{kind:'vacuum',map:{}}}],['history','打开洗护记录',{roborock:{kind:'washer'}}],['plan','修改喂食计划',{petkit:{kind:'feeder',plan:{}}}]]){
    const devices=[{...feeder,...extra}];
    const ask=pageVoice({text,devices});
    assert.equal(ask.navigate,undefined);
    assert.deepEqual(pageVoice({text:'确认',devices,previous:ask.state}).navigate,{kind,device:1});
  }
});
test('guide leaves ordinary household questions and map settings to their handlers',()=>{
  for(const text of ['家里有哪些离线设备','家里有什么异常','看看猫咪今天怎么样']){
    assert.equal(guideVoice({text,devices}),null);
    assert.equal(pageVoice({text,devices}),null);
  }
  for(const text of ['把扫地机当前地图设为一楼','把扫地机地图调成一楼','扫地机地图改成一楼'])assert.equal(pageVoice({text,devices}),null);
});
test('page keywords inside custom names do not hijack commands; spoken ordinal opens only help',()=>{
  const lamp={id:2,name:'地图灯',aliases:['地图灯']};
  assert.equal(pageVoice({text:'关闭地图灯',devices:[lamp]}),null);
  const previous=guideVoice({text:'操作手册',devices}).state;
  const answer=guideVoice({text:'第一台',devices,previous});
  assert.ok(answer.examples.length);
  assert.equal(answer.navigate,undefined);
});
test('a negative, conditional or unmatched room cannot propose opening a camera',()=>{
  for(const text of ['不打开粮机实时画面','如果猫来了就打开实时画面','打开厨房粮机实时画面']){
    assert.equal(pageVoice({text,devices}).state,undefined);
  }
});
