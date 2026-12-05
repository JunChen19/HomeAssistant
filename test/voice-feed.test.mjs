import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleFeed} from '../voice-feed.mjs';
import {voiceDevice} from '../voice.mjs';

const feeder=(id=1,name='测试喂食器')=>({id,name,source:'petkit',sourceKey:'demo'+id,status:'online',
  aliases:[name,'喂食器'],petkit:{kind:'feeder',hoppers:[{feed:{available:true}},{feed:{available:true}}]}});
function setup(devices=[feeder()]){
  const calls=[];
  const ctx={uid:1,requestId:'same-request',devices,refreshDevices:()=>devices,feedAction:async(id,request)=>{
    calls.push({id,...request});
    return {results:request.servings.map(item=>({...item,recorded:true}))};
  }};
  return {calls,ask:(text,overrides)=>handleFeed({...ctx,text,...overrides})};
}
const both=[{hopper:1,amount:1},{hopper:2,amount:1}];

test('pet snack defaults, explicit amounts, and contextual recognition correction',async()=>{
  const {ask,calls}=setup();
  for(const text of ['给小猫加餐','给小猫加餐1份','给小猫加餐2份','两个粮仓各出一份','给猫咪加餐','加餐一份','加餐2份','小佩加餐，两仓各一份']){
    assert.match((await ask(text)).reply,/已记录1 号仓 1 份、2 号仓 1 份/u);
    assert.deepEqual(calls.at(-1).servings,both);
  }
  assert.equal((await ask('给猫咪夹菜')).correctedText,'给猫咪加餐');
  assert.equal(await ask('帮我夹菜',{alternatives:['帮我加餐']}),null);
  await ask('小佩加餐，一号仓两份，二号仓三份');
  assert.deepEqual(calls.at(-1).servings,[{hopper:1,amount:2},{hopper:2,amount:3}]);
  await ask('加餐，二号仓一份');
  assert.deepEqual(calls.at(-1).servings,[{hopper:2,amount:1}]);
  assert.equal(new Set(calls.map(call=>call.nonce)).size,1);
});

test('ambiguous quantity asks for servings, and unsafe phrasing never dispenses',async()=>{
  const {ask,calls}=setup();
  for(const text of ['加餐三份','给猫咪加餐十克','给猫咪加餐，一号仓','加餐二号仓十一份','加餐1.5份']){
    assert.equal((await ask(text)).followUp,true);
  }
  for(const text of ['加餐了吗','查看出粮记录','不加餐','不要给猫夹菜','晚上八点给猫加餐','怎么给猫加餐','喂食器'])
    await ask(text);
  assert.equal(calls.length,0);
  const {state}=await ask('给猫咪加餐三份');
  await ask('两仓各两份',{previous:state});
  assert.deepEqual(calls[0].servings,[{hopper:1,amount:2},{hopper:2,amount:2}]);
});

test('chooses a named authorized feeder and includes partial or unknown outcomes',async()=>{
  const {ask,calls}=setup([feeder(1,'甲'),feeder(2,'乙')]);
  const {state}=await ask('加餐二号仓两份');
  assert.equal(calls.length,0);
  await ask('第二台',{previous:state});
  assert.equal(calls[0].id,2);
  assert.deepEqual(calls[0].servings,[{hopper:2,amount:2}]);
  await ask('给甲加餐',{refreshDevices:()=>[]});
  assert.equal(calls.length,1);
  const partial=await ask('给甲加餐',{feedAction:async()=>({results:[{hopper:1,amount:1,recorded:true}],error:'下一仓未执行。'})});
  assert.match(partial.reply,/已记录1 号仓 1 份。下一仓未执行/u);
  const unknown=await ask('给甲加餐',{feedAction:async()=>({results:[{hopper:1,amount:1,recorded:false}]})});
  assert.match(unknown.reply,/尚未读到出粮记录。后续粮仓未执行/u);
});

test('only direct utterances execute and competing recognition candidates require clarification',async()=>{
  const {ask,calls}=setup();
  for(const text of ['我说加餐是什么意思','七点给猫加餐','今天出粮次数','加餐然后关灯','刚才喂猫没','不要再喂','三号仓'])
    await ask(text);
  assert.equal(calls.length,0);
  for(const alternatives of [['不要给猫加餐'],['给猫加餐三份'],['二号仓出两份']])
    assert.equal((await ask('给猫加餐一份',{alternatives})).followUp,true);
  assert.equal(calls.length,0);
  for(const text of ['喂一下猫','给猫猫弄点吃的','给主子开饭']){
    await ask(text);
    assert.deepEqual(calls.at(-1).servings,both);
  }
  await ask('二号仓出两份');
  assert.deepEqual(calls.at(-1).servings,[{hopper:2,amount:2}]);
});

test('calls the customized feeder by either name and never treats another device alias as a feeding command',async()=>{
  const makeFeeder=(id,name,originalName,area)=>({...voiceDevice({id,name,customName:name,originalName,source:'petkit',
    snapshot:JSON.stringify({petkit:feeder().petkit,area,status:'online'})}),sourceKey:'demo'+id});
  const devices=[makeFeeder(1,'团团','喂食器甲','客厅'),makeFeeder(2,'团团','喂食器乙','书房'),
    voiceDevice({id:3,name:'加餐',customName:'加餐',originalName:'插座丙',source:'xiaomi_home',snapshot:'{}'})];
  const {ask,calls}=setup(devices);
  assert.equal(await ask('打开加餐'),null);
  assert.equal(calls.length,0);
  assert.equal((await ask('给团团出粮')).followUp,true);
  assert.equal(calls.length,0);
  await ask('给书房的团团出粮');
  assert.equal(calls.at(-1).id,2);
  await ask('给喂食器甲出粮');
  assert.equal(calls.at(-1).id,1);
});
