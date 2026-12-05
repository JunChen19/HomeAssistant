import test from 'node:test';
import assert from 'node:assert/strict';
import {guardedAction,localBatch,petCare} from '../voice-actions.mjs';
import {voiceTargets,voiceDevice} from '../voice.mjs';

const litter=id=>({id,name:'测试盆'+id,status:'online',sourceKey:'fixture'+id,neakasa:{activity:'idle',binFull:false},
  controls:[{entity:'button.clean',available:true,operations:[{key:'clean',label:'立即清洁',enabled:true,confirm:'确认周围没有宠物？'}]}]});
test('guarded litter actions require a specific device, explicit confirmation and a fresh safety check',async()=>{
  let devices=[litter(1),litter(2)],calls=0;
  const say=(text,previous)=>guardedAction({text,previous,devices,refreshDevices:()=>devices,
    control:async(payload,verify)=>{verify();calls++;assert.equal(payload.device,2);return {confirmed:true};}});
  const choice=await say('清理猫砂盆');
  const question=await say(choice.choices[1],choice.state);
  assert.match(question.reply,/周围没有宠物/);
  assert.equal(calls,0);
  devices[1].neakasa.activity='occupied';
  assert.match((await say('确认执行',question.state)).reply,/不满足/);
  devices[1].neakasa.activity='idle';
  assert.equal(await say('确认执行'),null);
  assert.match((await say('确认执行',question.state)).reply,/已更新/);
  assert.equal(calls,1);
});
test('washer and dock actions use only mapped controls and report unconfirmed sends',async()=>{
  for(const [text,kind,label,key] of [['启动洗衣机','washer','启动洗护','press'],['洗一下拖布','dock','清洗拖布','power']]){
    const devices=[{id:1,name:'测试设备',status:'online',roborock:{kind},controls:[{entity:'fixture.action',operations:[{label,key}]}]}];
    const ctx={devices,refreshDevices:()=>devices,control:async(p,check)=>{check();assert.equal(p.control,key);return {confirmed:false};}};
    const q=await guardedAction({...ctx,text});
    assert.equal(q.followUp,true);
    assert.match((await guardedAction({...ctx,text:'确认',previous:q.state})).reply,/待确认/);
  }
});
test('compound local requests resolve every clause before dispatch',()=>{
  const device=voiceDevice({id:1,name:'插座',source:'xiaomi_home',snapshot:JSON.stringify({xiaomi:{kind:'plug'},
    controls:[{entity:'switch.fixture',operations:[{key:'power',kind:'power',canTurnOn:true,canTurnOff:true}]}]})});
  const targets=voiceTargets([device]);
  assert.equal(localBatch('打开插座，然后插座在线吗',targets).steps.length,2);
  assert.match(localBatch('打开插座，给猫加餐',targets).reply,/没有执行/);
  assert.equal(localBatch('插座在线吗？',targets),null);
});
test('water and stop-feed commands confirm the exact Petkit device before using its page action',async()=>{
  for(const [text,petkit,expected] of [
    ['打开饮水机',{kind:'fountain',resume:{available:true,entity:'button.resume'}},{action:'switch',key:'power',value:true}],
    ['停止出粮',{kind:'feeder',feeding:true,cancelFeed:{available:true,entity:'button.stop'}},{action:'cancel-feed-command'}],
  ]){
    const device={id:1,name:'测试设备',status:'online',petkit};
    let calls=0;
    const ctx={refreshDevices:()=>[device],petAction:async(id,p)=>{calls++;assert.deepEqual(p,expected);return {confirmed:true};}};
    const q=await petCare({...ctx,text});
    assert.equal(q.followUp,true);
    assert.equal(calls,0);
    await petCare({...ctx,text:'确认',previous:q.state});
    assert.equal(calls,1);
  }
});

test('custom names select the corresponding guarded device and confirmation cannot switch devices',async()=>{
  const decorate=(device,source,name,originalName)=>voiceDevice({...device,source,name,originalName,customName:name,
    snapshot:JSON.stringify(device)});
  const litterBoxes=[decorate(litter(1),'neakasa','团团厕所','猫砂盆甲'),
    decorate(litter(2),'neakasa','球球厕所','猫砂盆乙')];
  const calls=[];
  const guarded={devices:litterBoxes,refreshDevices:()=>litterBoxes,control:async({device},verify)=>{
    verify();calls.push(device);return {confirmed:true};
  }};
  const cleanup=await guardedAction({...guarded,text:'清理球球厕所'});
  assert.match(cleanup.reply,/球球厕所/);
  assert.deepEqual(calls,[]);
  await guardedAction({...guarded,text:'确认',previous:cleanup.state});
  assert.deepEqual(calls,[2]);

  const fountain=(id,name)=>decorate({id,status:'online',petkit:{kind:'fountain',
    resume:{available:true,entity:'button.resume'+id}}},'petkit',name,'饮水机'+id);
  let fountains=[fountain(3,'小白'),fountain(4,'小蓝')];
  const care={refreshDevices:()=>fountains,petAction:async id=>{calls.push(id);return {confirmed:true};}};
  const water=await petCare({...care,text:'打开小蓝供水'});
  assert.match(water.reply,/小蓝/);
  fountains=[fountain(3,'小白'),fountain(4,'小灰')];
  await petCare({...care,text:'确认',previous:water.state});
  assert.deepEqual(calls,[2]);
});
