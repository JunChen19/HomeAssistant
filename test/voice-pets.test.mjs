import test from 'node:test';
import assert from 'node:assert/strict';
import {petVoice,petHelp} from '../voice-pets.mjs';
import {guardedAction,petCare} from '../voice-actions.mjs';
import {handleFeed} from '../voice-feed.mjs';

const match=(reply,pattern)=>assert.match(reply.reply,pattern);
const entity=(id,extra={})=>({entity:id,available:true,...extra});
const feeder={id:1,sourceKey:'feeder',source:'petkit',status:'online',name:'双子星',aliases:['双子星','喂食器'],petkit:{
  kind:'feeder',hoppers:[{low:false},{low:true,feed:entity('text.feed2')}],
  plan:{enabled:true,skipToday:true,schedule:[{key:'meal',enabled:true}]},
  switches:{planEnabled:entity('switch.plan',{on:true})},
  settings:{eatSensitivity:entity('select.eat',{value:'low',choices:['low','mid','high']})},
}};
const fountain={id:2,sourceKey:'fountain',status:'online',name:'小佩饮水机',aliases:['小佩饮水机','饮水机'],petkit:{
  kind:'fountain',waterLow:false,drinkCount:0,resetFilter:entity('button.filter'),
}};
const litter={id:3,sourceKey:'litter',status:'online',name:'猫厕所',aliases:['猫厕所'],neakasa:{litterLevel:0,binFull:false},controls:[
  {entity:'switch.auto_clean',name:'自动清洁',available:true,operations:[{key:'power',value:false}]},
]};
const meal={at:Date.UTC(2030,0,1,2),key:'meal',label:'早餐',values:[1,2],canSkip:true};
const scenario=()=>{
  const devices=structuredClone([feeder,fountain,litter]);
  const enriched=structuredClone(devices);
  enriched[0].petkit.timeline={upcoming:[structuredClone(meal)]};
  enriched[1].petkit.trend=[{day:'2030-01-01',count:0}];
  const calls=[];
  const ctx={refreshDevices:()=>devices,pageDevice:id=>enriched.find(d=>d.id===id),
    petAction:async(id,p)=>{calls.push([id,p]);return {confirmed:true};},
    recordCare:async(id,kind)=>{calls.push([id,kind]);},
    control:async(p,check)=>{check();calls.push(p);return {confirmed:true};}};
  const say=(text,previous)=>petVoice({...ctx,text,previous});
  return {devices,enriched,calls,say,ctx};
};
test('pet queries retain zero values and use authorized detail data',async()=>{
  const {say,devices}=scenario();
  match(await say('双子星二号仓有粮吗'),/2号仓需要补粮/);
  match(await say('双子星下一餐几点'),/10:00.*早餐.*2号仓2份/);
  match(await say('小佩饮水机今天喝了几次水'),/0次/);
  match(await say('查小佩饮水机近七天饮水记录'),/01-01 0次/);
  match(await say('猫厕所集便仓满了吗'),/集便仓未满/);
  match(await say('查猫厕所猫砂余量'),/0%/);
  devices[2].status='offline';
  match(await say('查猫厕所猫砂余量'),/离线/);
});
test('skip, withdraw and revalidate the target occurrence',async()=>{
  const {say,calls,enriched}=scenario();
  const proposal=await say('跳过双子星下一餐');
  match(proposal,/早餐.*1号仓1份.*2号仓2份/);
  assert.equal(calls.length,0);
  enriched[0].petkit.timeline.upcoming[0].values=[2,2];
  match(await say('确认',proposal.state),/参数或状态已变化/);
  assert.equal(calls.length,0);
  enriched[0].petkit.timeline.upcoming[0].values=[1,2];
  const skip=await say('跳过双子星下一餐');
  await say('确认',skip.state);
  assert.deepEqual(calls,[[1,{action:'skip-meal',key:'meal',at:meal.at}]]);
  enriched[0].petkit.timeline.upcoming[0].skip='queued';
  match(await say('跳过双子星下一餐'),/当前无法执行/);
  const undo=await say('撤回双子星下一餐的取消申请');
  await say('确认',undo.state);
  assert.deepEqual(calls[1],[1,{action:'undo-skip',key:'meal',at:meal.at}]);
});
test('settings and maintenance require confirmation and use existing page operations',async()=>{
  const {say,calls}=scenario();
  for(const [request,word] of [
    ['设置双子星进食检测灵敏度为高',/设为高/],['暂停双子星喂食计划',/整份喂食计划/],
    ['小佩饮水机重置滤芯寿命',/换上新滤芯/],['记录小佩饮水机已换水',/记录已换水/],
    ['开启猫厕所自动清洁',/适合家中宠物/],
  ]){
    const proposal=await say(request);
    match(proposal,word);
    const before=calls.length;
    await say('确认执行',proposal.state);
    assert.equal(calls.length,before+1);
  }
  assert.deepEqual(calls,[
    [1,{action:'setting',key:'eatSensitivity',value:'high'}],[1,{action:'switch',key:'planEnabled',value:false}],
    [2,{action:'filter'}],[2,'water'],{device:3,entity:'switch.auto_clean',control:'power',value:true},
  ]);
});
test('ambiguous and changed device identities cannot perform writes',async()=>{
  const {say,devices,calls}=scenario();
  devices.push({...structuredClone(fountain),id:5,sourceKey:'second',name:'另一台饮水机'});
  const resolve=await say('记录已换水');
  assert.equal(resolve.choices.length,2);
  const proposal=await say(resolve.choices[1],resolve.state);
  devices[3].sourceKey='replacement';
  match(await say('确认',proposal.state),/已变化/);
  assert.equal(calls.length,0);
});
test('help examples reflect available page actions',()=>{
  const help=petHelp(feeder);
  assert.ok(help.includes('给双子星2号仓出粮1份'));
  assert.ok(help.includes('设置双子星进食检测灵敏度为中'));
  assert.ok(!help.some(phrase=>phrase.includes('摄像头')));
});

test('every help example reaches its authorized voice handler',async()=>{
  const {devices,enriched,ctx,calls}=scenario();
  const [,water,box]=devices;
  Object.assign(water.petkit,{pump:true,running:true,power:entity('switch.water'),filterDays:3,drinkAverage:2});
  Object.assign(box.neakasa,{activity:'idle',binState:'normal',lastUse:'2030-01-01T10:00:00Z'});
  box.controls.push({entity:'button.clean',available:true,operations:[{key:'clean',label:'立即清洁'}]},
    {entity:'button.level',available:true,operations:[{key:'level',label:'平整猫砂'}]});
  Object.assign(enriched[1].petkit,water.petkit);
  for(const d of devices){
    for(const text of petHelp({...d,petkit:d.petkit&&{...d.petkit,trend:enriched.find(item=>item.id===d.id).petkit.trend}})){
      const message={...ctx,text,devices,requestId:'guide-test',feedAction:async(id,p)=>{
        assert.equal(id,feeder.id);
        assert.deepEqual(p.servings,[{hopper:2,amount:1}]);
        return {results:[{...p.servings[0],recorded:true}]};
      }};
      const reply=await petVoice(message)??await guardedAction(message)??await petCare(message)??await handleFeed(message);
      assert.ok(reply?.reply,text);
      assert.doesNotMatch(reply.reply,/无法执行|没有找到|没有提供|请一次说|请说出要加餐/,text);
      if(text.startsWith('给'))match(reply,/已记录2 号仓 1 份/);
      if(/^(?:暂停|恢复|开启|关闭|记录|跳过|清理|平整|设置)|重置滤芯寿命/.test(text))assert.equal(reply.followUp,true,text);
    }
  }
  assert.equal(calls.length,0);
});
