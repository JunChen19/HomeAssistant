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
  for(const sample of ['打开全屋布局','查看全屋设备','编辑布局','看看缅因猫'])assert.ok(guide.reply.includes(sample));
  assert.match(guide.reply,/单指左右拖动旋转房屋.*双指.*缩放.*平移/);
  assert.equal(guide.choices.length,1);
  const detail=guideVoice({text:guide.choices[0],devices,previous:guide.state});
  assert.match(detail.reply,/实时画面/);
  assert.equal(detail.navigate,undefined);
  assert.equal(guideVoice({text:'打开粮机实时画面',devices}),null);
});
test('alert email settings are an account page and never a spoken update',()=>{
  for(const scope of [[],devices]){
    const guide=guideVoice({text:'操作手册',devices:scope});
    for(const text of ['设置告警邮箱','修改收件邮箱','试发一封告警邮件','关闭邮件提醒'])assert.ok(guide.reply.includes(text));
    for(const text of ['设置告警邮箱','修改收件邮箱','关闭邮件提醒','移除邮箱','请帮我设置设备异常通知邮箱','我的邮箱是什么','打开设备告警邮件设置']){
      const ask=pageVoice({text,devices:scope});
      assert.equal(ask.navigate,undefined);
      assert.deepEqual(ask.choices,['确认跳转','取消']);
      assert.match(ask.reply,/页面.*保存/);
      const confirm=text=>pageVoice({text,devices:scope,previous:ask.state});
      assert.deepEqual(confirm('确认跳转').navigate,{kind:'alert_email'});
      assert.equal(confirm('取消')?.navigate,undefined);
      assert.equal(confirm('不跳转')?.navigate,undefined);
    }
    for(const text of ['不要打开告警邮箱','明天再设置邮箱','邮箱改为 demo@example.org','打开邮箱然后加餐','发一封邮件']){
      const result=pageVoice({text,devices:scope});
      assert.equal(result.state,undefined);
      assert.equal(result.navigate,undefined);
      assert.doesNotMatch(result.reply,/demo@example/);
    }
  }
  assert.equal(pageVoice({text:'关闭邮箱灯',devices:[{id:2,name:'邮箱灯',aliases:['邮箱灯']}]}),null);
});
test('test email requests only offer to show the manual send button',()=>{
  for(const text of ['试发一封告警邮件','测试告警邮件','请帮我发送测试邮件','发封测试邮件','测试一下设备告警邮件']){
    const ask=pageVoice({text,devices});
    assert.equal(ask.navigate,undefined);
    assert.deepEqual(ask.choices,['确认跳转','取消']);
    assert.match(ask.reply,/页面点「发送测试邮件」/);
    const confirm=text=>pageVoice({text,devices,previous:ask.state});
    assert.deepEqual(confirm('确认跳转').navigate,{kind:'alert_email',test:true});
    assert.equal(confirm('取消').navigate,undefined);
    assert.equal(confirm('不跳转').navigate,undefined);
  }
  for(const text of ['不要试发告警邮件','明天再发送测试邮件','试发一封告警邮件然后加餐','发一封测试邮件给 demo@example.org']){
    const result=pageVoice({text,devices});
    assert.equal(result.state,undefined);
    assert.equal(result.navigate,undefined);
    assert.doesNotMatch(result.reply,/demo@example/);
  }
});
test('whole-home views require confirmation and never replace the cleaning map or spoken status',()=>{
  const vacuum={...feeder,roborock:{kind:'vacuum',map:{}}};
  for(const [text,kind] of [
    ['打开全屋布局','home_layout'],['查看全屋设备','home_layout'],['请帮我看看我家的户型图','home_layout'],
    ['看看缅因猫','home_layout'],['查看总览里的两只缅因猫','home_layout'],['看看猫咪动画','home_layout'],
    ['打开全屋地图','home_layout'],['编辑布局','home_layout_edit'],['调整设备摆放位置','home_layout_edit'],
    ['修改全屋设备布局','home_layout_edit'],
  ]){
    const ask=pageVoice({text,devices:[vacuum]});
    assert.equal(ask.navigate,undefined);
    assert.deepEqual(ask.choices,['确认跳转','取消']);
    if(kind==='home_layout_edit')assert.match(ask.reply,/页面.*保存/);
    const confirm=(text,devices)=>pageVoice({text,devices,previous:ask.state});
    const confirmed=confirm('确认跳转',[vacuum]);
    assert.deepEqual(confirmed.navigate,{kind});
    if(kind==='home_layout')assert.match(confirmed.reply,/单指.*旋转.*双指.*缩放.*平移/);
    assert.equal(confirm('确认跳转',[]).navigate,undefined);
    assert.equal(confirm('取消',[vacuum])?.navigate,undefined);
    assert.equal(confirm('不打开',[vacuum])?.navigate,undefined);
    assert.equal(pageVoice({text,devices:[]}).state,undefined);
  }
  for(const text of ['不要打开全屋布局','先不编辑布局','不要看缅因猫','明天再看看缅因猫','看看猫咪动画然后喂食','明天再打开全屋布局','编辑布局然后加餐']){
    assert.equal(pageVoice({text,devices})?.state,undefined);
  }
  for(const text of ['查看全屋设备状态','全屋设备当前状态','打开全屋布局灯','关闭布局灯']){
    assert.equal(pageVoice({text,devices}),null);
  }
  for(const text of ['地图','打开清扫地图']){
    assert.equal(pageVoice({text,devices:[vacuum]}).state.view.kind,'map');
  }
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
  for(const [kind,text,extra] of [['pet_highlights','查看每日回顾',{}],['map','打开清扫地图',{roborock:{kind:'vacuum',map:{}}}],['history','打开洗护记录',{roborock:{kind:'washer'}}],['plan','修改喂食计划',{petkit:{kind:'feeder',plan:{}}}]]){
    const devices=[{...feeder,...extra}];
    const ask=pageVoice({text,devices});
    assert.equal(ask.navigate,undefined);
    assert.deepEqual(pageVoice({text:'确认',devices,previous:ask.state}).navigate,{kind,device:1});
  }
});
test('voice keeps explicitly requested Shanghai dates through device selection',()=>{
  assert.equal(pageVoice({text:'看看猫咪',devices}).state.view.kind,'pet_live');
  assert.equal(pageVoice({text:'看看猫',devices}).state.view.kind,'camera');
  const second={...feeder,id:2,name:'另一台',aliases:['另一台']};
  const both=[feeder,second];
  const pick=pageVoice({text:'查看昨天的小佩每日精彩',devices:both});
  const ask=pageVoice({text:pick.choices[1],devices:both,previous:pick.state});
  assert.match(ask.reply,/昨天/);
  assert.deepEqual(pageVoice({text:'确认',devices:both,previous:ask.state}).navigate,{kind:'pet_highlights',device:2,day:'yesterday'});
  const today=pageVoice({text:'查看今天的进食视频',devices});
  assert.deepEqual(pageVoice({text:'确认',devices,previous:today.state}).navigate,{kind:'pet_eat',device:1,day:'today'});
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
test('Petkit media phrases confirm fixed destinations and require the right device capabilities',()=>{
  const cases=[
    ['看实时视频','pet_live'],['看粮机直播','pet_live'],['看宠物视频','pet_visit'],
    ['看粮机进食视频','pet_eat'],['打开出粮影像','pet_feed'],['看小佩每日精彩','pet_highlights'],
    ['查看粮机已制作好的每日精彩','pet_highlights'],['打开我制作好的每日精彩','pet_highlights'],
  ];
  for(const [text,kind] of cases){
    const ask=pageVoice({text,devices});
    assert.equal(ask.navigate,undefined);
    assert.deepEqual(pageVoice({text:'确认',devices,previous:ask.state}).navigate,{kind,device:1});
    assert.equal(pageVoice({text:'确认',devices:[],previous:ask.state}).navigate,undefined);
    if(kind==='pet_highlights')assert.match(ask.reply,/已导入的小佩原版/);
  }
  for(const text of ['不要看实时视频','别制作每日精彩','看书房粮机进食视频','关闭直播']){
    assert.equal(pageVoice({text,devices}).state,undefined);
  }
});
test('daily highlights remain available offline but confirmation is bound to the selected feeder',()=>{
  const offline={...feeder,status:'offline',petkit:{kind:'feeder'}};
  const ask=pageVoice({text:'播放今天的小佩每日精彩视频',devices:[offline]});
  assert.equal(ask.navigate,undefined);
  assert.deepEqual(ask.choices,['确认跳转','取消']);
  const reply=(text,device=offline)=>pageVoice({text,devices:[device],previous:ask.state});
  assert.deepEqual(reply('确认跳转').navigate,{kind:'pet_highlights',device:1,day:'today'});
  assert.equal(reply('取消')?.navigate,undefined);
  for(const changed of [{...offline,sourceKey:'replacement'},{...offline,petkit:{kind:'fountain'}}]){
    const result=reply('确认跳转',changed);
    assert.equal(result.navigate,undefined);
    assert.match(result.reply,/授权或页面已变化/);
  }
});
test('retrying a feeder live view asks for confirmation and rechecks camera access',()=>{
  const guide=guideVoice({text:'粮机操作手册',devices});
  const retry='重试演示粮机直播';
  assert.ok(guide.examples.includes(retry));
  const missing={...feeder,petkit:{...feeder.petkit,camera:null}};
  assert.ok(!guideVoice({text:'粮机操作手册',devices:[missing]}).examples.includes(retry));
  for(const text of [retry,'重试直播','请重试喂食机实时视频','重新连接小佩喂食机的直播','喂食机直播重试一下']){
    const ask=pageVoice({text,devices});
    assert.deepEqual(ask.choices,['确认跳转','取消']);
    assert.equal(ask.navigate,undefined);
    const confirm=(devices,text='确认跳转')=>pageVoice({text,devices,previous:ask.state});
    assert.deepEqual(confirm(devices).navigate,{kind:'pet_live',device:1});
    assert.equal(confirm(devices,'取消')?.navigate,undefined);
    assert.equal(confirm([{...feeder,sourceKey:'different'}]).navigate,undefined);
    for(const changed of [[],[missing]]){
      assert.equal(confirm(changed).navigate,undefined);
      assert.equal(pageVoice({text,devices:changed}).state,undefined);
    }
  }
  for(const text of ['不要重试直播','重试书房喂食机实时视频','重试进食视频','重试直播然后加餐']){
    assert.equal(pageVoice({text,devices}).state,undefined);
  }
  const pick=pageVoice({text:'重试直播',devices:[feeder,{...feeder,id:2,name:'另一台'}]});
  assert.equal(pageVoice({text:'第一台',devices:[missing],previous:pick.state}).state,undefined);
});
test('only live viewing can retry a camera marked unavailable, after confirmation and revalidation',()=>{
  const retryable={...feeder,petkit:{...feeder.petkit,camera:{available:false,retryable:true},switches:{camera:{on:true}}}};
  const live=pageVoice({text:'重试直播',devices:[retryable]});
  assert.equal(live.navigate,undefined);
  assert.deepEqual(live.choices,['确认跳转','取消']);
  assert.match(live.reply,/相机暂不可用.*重试直播/);
  const confirm=(devices,previous=live.state)=>pageVoice({text:'确认跳转',devices,previous});
  assert.deepEqual(confirm([retryable]).navigate,{kind:'pet_live',device:1});
  assert.equal(confirm([]).navigate,undefined);
  assert.equal(confirm([{...retryable,sourceKey:'different'}]).navigate,undefined);
  const frame=pageVoice({text:'打开实时画面',devices});
  assert.equal(pageVoice({text:'打开实时画面',devices:[retryable]}).state,undefined);
  assert.equal(confirm([retryable],frame.state).navigate,undefined);
  for(const [device,reason] of [
    [{...retryable,status:'offline'},/已离线/],
    [{...retryable,status:'unknown'},/无法确认喂食器状态/],
    [{...retryable,petkit:{...retryable.petkit,stale:true}},/无法确认喂食器状态/],
    [{...retryable,petkit:{...retryable.petkit,switches:{camera:{on:false}}}},/相机已关闭/],
    [{...retryable,petkit:{...retryable.petkit,switches:{camera:{on:null}}}},/相机暂不可用/],
    [{...retryable,petkit:{...retryable.petkit,camera:{available:false,retryable:false}}},/Home Assistant.*相机暂不可用/],
  ]){
    const devices=[device];
    for(const result of [pageVoice({text:'重试直播',devices}),confirm(devices)]){
      assert.match(result.reply,reason);
      assert.equal(result.state,undefined);
      assert.equal(result.navigate,undefined);
    }
    assert.ok(pageVoice({text:'看进食视频',devices}).state);
  }
});
test('requests to make highlights point to the Petkit app without starting work or navigation',()=>{
  for(const text of ['制作每日精彩','生成昨天的每日精彩','制作粮机今日的本地回顾','帮我做每日精彩','把每日精彩制作出来']){
    const reply=pageVoice({text,devices});
    assert.match(reply.reply,/小佩 App 制作.*制作完成后可在小佩 App 播放和下载/);
    assert.equal(reply.state,undefined);
    assert.equal(reply.navigate,undefined);
  }
  const guide=guideVoice({text:'粮机操作手册',devices});
  assert.ok(guide.examples.some(text=>text.includes('查看演示粮机的小佩每日精彩')));
  assert.ok(!guide.examples.some(text=>text.startsWith('制作')));
  assert.equal(pageVoice({text:'不想制作每日精彩',devices}).state,undefined);
  assert.match(pageVoice({text:'不想制作每日精彩',devices}).reply,/已取消/);
  const unavailable=pageVoice({text:'查看小佩每日精彩',devices:[]});
  assert.match(unavailable.reply,/已授权的对应设备没有提供/);
  assert.equal(unavailable.state,undefined);
  assert.equal(unavailable.navigate,undefined);
});
test('only an authorized Android voice request can confirm opening the official Petkit app',()=>{
  const localAndroid={devices,canOpenPetkitApp:true};
  const ask=pageVoice({text:'制作每日精彩',...localAndroid});
  assert.equal(ask.navigate,undefined);
  assert.match(ask.reply,/请在小佩 App 制作.*是否打开小佩 App/s);
  assert.deepEqual(ask.choices,['确认跳转','取消']);
  const confirm=(text,opts)=>pageVoice({text,previous:ask.state,...localAndroid,...opts});
  assert.deepEqual(confirm('确认跳转').navigate,{kind:'petkit_app'});
  assert.equal(confirm('取消')?.navigate,undefined);
  assert.equal(confirm('不想打开')?.navigate,undefined);
  assert.equal(confirm('确认跳转',{devices:[]}).navigate,undefined);
  assert.equal(confirm('确认跳转',{canOpenPetkitApp:false}).navigate,undefined);
  assert.equal(pageVoice({text:'制作每日精彩',devices:[],canOpenPetkitApp:true}).state,undefined);
});
test('highlight lookup and sync voice requests only confirm navigation to the album',()=>{
  for(const [text,kind,action] of [
    ['查询小佩成片','pet_highlight_list','查询小佩成片'],
    ['同步小佩每日精彩','pet_highlight_sync','同步原版'],
  ]){
    const ask=pageVoice({text,devices});
    assert.match(ask.reply,new RegExp('点击「'+action+'」'));
    assert.equal(ask.navigate,undefined);
    assert.deepEqual(pageVoice({text:'确认',devices,previous:ask.state}).navigate,{kind,device:1});
    assert.equal(pageVoice({text:'确认',devices:[],previous:ask.state}).navigate,undefined);
  }
});

test('daily highlights status reads cached authorized results and never starts navigation or a sync',()=>{
  const calls=[];
  let state={enabled:true,lastChecked:Date.parse('2026-12-13T00:00:00Z'),state:'ok',saved:2};
  const autoHighlightsFor=id=>{calls.push(id);return state;};
  const read=(text='查询粮机的每日精彩同步状态',authorized=devices)=>pageVoice({text,devices:authorized,autoHighlightsFor});
  const result=read();
  assert.match(result.reply,/上次检查为北京时间.*08:00.*本轮已归档 2 条/);
  assert.equal(result.navigate,undefined);
  assert.equal(result.state,undefined);
  state={...state,state:'partial',saved:1};
  assert.match(read('上次每日精彩自动获取状态').reply,/本轮已归档 1 条.*部分成片未能同步/);
  state={...state,state:'error',saved:0};
  assert.match(read('每日精彩同步结果').reply,/最近检查失败.*手动同步/);
  state={enabled:true,lastChecked:null,state:'waiting',saved:0};
  assert.match(read('自动获取小佩每日精彩状态').reply,/等待自动检查/);
  state=undefined;
  assert.match(read().reply,/暂未提供.*自动获取状态/);
  assert.equal(read('每日精彩同步状态',[]).navigate,undefined);
  assert.doesNotMatch(read('查看本地回顾').reply,/跳转/);
  assert.deepEqual(calls,[1,1,1,1,1]);
});
