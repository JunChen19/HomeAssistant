import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {planDialog} from '../voice-dialog.mjs';
import {voiceDevice,voiceTargets} from '../voice.mjs';
import {voiceScope} from '../voice-learning.mjs';

function device(id,source,name,data){
  return voiceDevice({id,source,name,snapshot:JSON.stringify({status:'online',...data})});
}
const fan= (value,status='online')=>device(1,'xiaomi_home','风扇',{area:'客厅',status,xiaomi:{kind:'fan'},controls:[
  {entity:'fan.room',operations:[{key:'speed',kind:'number',value,min:0,max:100,step:1,unit:'%'}]},
]});

test('comfort confirms live proposals and learns only after actual execution succeeds',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1),(2);');
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const invoke=(text,devices,previous,uid=1)=>planDialog({text,devices,previous,uid,db,run,one,targets:voiceTargets(devices)});
  const first=await invoke('客厅有点热',[fan(30)]);
  assert.equal(first.followUp,true);
  assert.match(first.reply,/40%/);
  const fresh=await invoke('确认',[fan(42)],first.state);
  assert.match(fresh.reply,/52%/);
  const accepted=await invoke('确认',[fan(42)],fresh.state);
  assert.equal(accepted.decision.value,52);
  assert.equal((await invoke('客厅有点热',[fan(65)])).followUp,true);
  await accepted.onSuccess();
  assert.equal((await invoke('客厅有点热',[fan(66)])).decision.value,76);
  assert.equal((await invoke('客厅有点热',[fan(66)],undefined,2)).followUp,true);
  assert.match((await invoke('客厅有点热',[fan(66,'offline')])).reply,/没有可确认/);
  const catalog=[fan(30),device(2,'petkit','饮水机',{petkit:{kind:'fountain'}})];
  assert.equal((await invoke('客厅有点热',catalog)).followUp,true);
});

test('follow-up resolves the previous device and adjusts a fresh numeric value',async()=>{
  const devices=[fan(40)],targets=voiceTargets(devices);
  const previous={deviceId:1,targetId:targets.find(t=>t.handle.key==='speed').id,scope:voiceScope(targets)};
  assert.equal((await planDialog({text:'再小一点',devices,targets,previous})).decision.value,30);
  assert.match((await planDialog({text:'不要再小一点',devices,targets,previous})).reply,/一次/);
  assert.match((await planDialog({text:'两小时后再小一点',devices,targets,previous})).reply,/一次/);
});

test('pet and whole-house queries read current authorized snapshots across integrations',async()=>{
  const devices=[
    fan(35),
    device(2,'petkit','饮水机',{petkit:{kind:'fountain',waterLow:true}}),
    device(3,'neakasa','猫砂盆',{neakasa:{binFull:true}}),
    device(4,'roborock','扫地机',{status:'offline',roborock:{kind:'vacuum',battery:{value:40,unit:'%'}}}),
  ];
  const targets=voiceTargets(devices);
  const invoke=text=>planDialog({text,devices,targets});
  assert.match((await invoke('宠物设备状态')).reply,/饮水机.*缺水.*猫砂盆.*已满/);
  assert.match((await invoke('家里都还好吗')).reply,/风扇，在线.*扫地机，离线/);
  const fix=await invoke('饮水鸡还有水吗');
  assert.equal(fix.correctedText,'饮水机还有水吗');
  assert.equal(targets.find(t=>t.id===fix.decision.targetId).handle.read,'water');
});

test('temperature follow-up uses the current target value and currently reported mode',async()=>{
  const devices=[device(1,'xiaomi_home','空调',{xiaomi:{kind:'heater'},controls:[
    {entity:'climate.room',operations:[
      {key:'mode',kind:'choice',value:'cool',options:['cool','dry','off']},
      {key:'temperature',kind:'number',value:25.5,min:16,max:30,step:.5},
    ]},
  ]})];
  const targets=voiceTargets(devices);
  const target=targets.find(t=>t.handle.key==='temperature');
  const previous={deviceId:1,targetId:target.id,scope:voiceScope(targets)};
  assert.equal((await planDialog({text:'再低一点',devices,targets,previous})).decision.value,24.5);
  assert.equal((await planDialog({text:'再高一点',devices,targets,previous})).decision.value,26.5);
});

test('natural queries report attention indicators and disclose unavailable consumption',async()=>{
  const devices=[
    device(1,'petkit','喂食器',{petkit:{kind:'feeder',hoppers:[{low:true},{low:false}]}}),
    device(2,'petkit','饮水机',{petkit:{kind:'fountain',waterLow:false}}),
    device(3,'roborock','扫地机',{roborock:{kind:'vacuum',activity:'cleaning'},controls:[
      {entity:'vacuum.room',operations:[{key:'pause',kind:'action'}]},
    ]}),
    device(4,'neakasa','猫砂盆',{neakasa:{litterState:'insufficient'}}),
  ];
  const targets=voiceTargets(devices);
  const invoke=text=>planDialog({text,devices,targets});
  assert.match((await invoke('家里有什么需要处理的吗')).reply,/缺粮.*猫砂不足/);
  assert.match((await invoke('猫今天吃了多少')).reply,/无法确认/);
  assert.match((await invoke('下一顿几点')).reply,/暂未回传/);
  assert.match((await invoke('猫粮还够吗')).reply,/缺粮/);
  assert.match((await invoke('猫还有水喝吗')).reply,/水量正常/);
  assert.equal((await invoke('别扫了')).decision.targetId,targets.find(t=>t.handle.key==='pause').id);
});

test('ambiguous commands accept a follow-up room selection',async()=>{
  const makeFan=(id,area)=>device(id,'xiaomi_home','风扇',{area,xiaomi:{kind:'fan'},controls:[
    {entity:`fan.room${id}`,operations:[{key:'power',kind:'power',value:true,canTurnOff:true}]},
  ]});
  const devices=[makeFan(1,'客厅'),makeFan(2,'卧室')];
  const targets=voiceTargets(devices);
  const first=await planDialog({text:'关掉风扇',devices,targets});
  assert.deepEqual(first.choices,['客厅的风扇','卧室的风扇']);
  const next=await planDialog({text:'卧室',devices,targets,previous:first.state});
  assert.equal(targets.find(t=>t.id===next.decision.targetId).device.id,2);
});
