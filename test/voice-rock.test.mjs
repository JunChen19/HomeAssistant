import test from 'node:test';
import assert from 'node:assert/strict';
import {rockHelp,rockVoice} from '../voice-rock.mjs';

const op=(key,label,kind='action',extra={})=>({key,label,kind,enabled:true,...extra});
const group=(entity,...operations)=>({entity,available:true,operations});
const vacuum={id:1,sourceKey:'roborock:r1',name:'小石头',aliases:['小石头','扫地机'],status:'online',
  roborock:{kind:'vacuum',activity:'docked',status:'charging',area:{value:'13',unit:'m²'},dockKeys:['roborock:base']},controls:[
    group('vacuum.robot',op('spot','定点清扫'),op('locate','查找扫地机'),
      op('suction','吸力档位','choice',{choices:['quiet','turbo'],value:'quiet'})),
    group('number.volume',op('value','提示音音量','number',{min:0,max:100,step:5,unit:'%',value:25})),
    group('time.dnd_start_time',op('value','勿扰开始','time',{value:'22:00:00'})),
  ]};
const dock={id:2,sourceKey:'roborock:base',name:'石头基座',aliases:['石头基座','基座'],status:'online',
  roborock:{kind:'dock',activity:'docked',strainer:{value:'80',unit:'h'}},
  controls:[group('switch.dust_emptying',op('power','集尘','power',{canTurnOn:true,canTurnOff:true,value:false}))]};
const washer={id:3,sourceKey:'roborock:w1',name:'石头洗衣机',aliases:['石头洗衣机','洗衣机'],status:'online',
  roborock:{kind:'washer',activity:'washing',remaining:{value:'34',unit:'min'},program:'mixing'},
  controls:[group('button.shutdown',op('press','关闭洗衣机','action',{confirm:'确认关闭洗衣机？运行中的程序会中止。'})),
    group('select.temperature',op('option','水温','choice',{choices:['30','60'],value:'30'}))]};

function setup(list=[vacuum,dock,washer]){
  let devices=structuredClone(list);
  const sent=[];
  const ask=(text,previous,atSend)=>rockVoice({text,previous,refreshDevices:()=>devices,
    rockRules:ids=>ids.includes(2)?[{device:2,label:'清水箱缺水',available:true,active:true}]:[],
    pageDevice:()=>({roborock:{history:{available:true,rows:[{result:'completed',settings:{program:'mixing'}}]}}}),
    control:async (payload,check)=>{atSend?.();check();sent.push(payload);return {confirmed:true};}});
  return {ask,sent,set:list=>{devices=structuredClone(list);}};
}

test('石头设置使用 HA 选项、时间和数字范围，确认前不下发',async()=>{
  const {ask,sent}=setup();
  for(const [text,entity,value] of [
    ['把小石头的吸力调到强力','vacuum.robot','turbo'],
    ['把小石头勿扰开始时间设为晚上22:15','time.dnd_start_time',null],
    ['把小石头勿扰开始时间设为22:15','time.dnd_start_time','22:15:00'],
    ['把小石头勿扰开始设为二十二点半','time.dnd_start_time','22:30:00'],
    ['把小石头音量设为百分之三十','number.volume',30],
    ['把小石头的音量设为百分之30','number.volume',30],
    ['把石头洗衣机水温设为60度','select.temperature','60'],
  ]){
    const previous=sent.length;
    const plan=await ask(text);
    assert.equal(sent.length,previous,text);
    if(value===null){assert.match(plan.reply,/设置值/);continue;}
    assert.equal(plan?.followUp,true,text);
    assert.match((await ask('确认执行',plan.state)).reply,/状态已更新/);
    assert.equal(sent.at(-1).entity,entity);
    assert.equal(sent.at(-1).value,value);
  }
  assert.match((await ask('把小石头音量设为33')).reply,/不支持/);
  assert.match((await ask('把小石头吸力设为最大')).reply,/设置值/);
});

test('选择设备后仍需确认，失去授权或设置值变化则阻止下发',async()=>{
  const twin={...vacuum,id:4,name:'另一个小石头',sourceKey:'roborock:r2'};
  const {ask,sent,set}=setup([vacuum,twin]);
  const pick=await ask('定点清扫');
  assert.equal(pick.choices.length,2);
  const plan=await ask(pick.choices[1],pick.state);
  assert.match(plan.reply,/另一个小石头/);
  set([vacuum]);
  assert.match((await ask('确认',plan.state)).reply,/授权或状态/);
  const suction=await ask('把小石头的吸力调到强力');
  const changed=structuredClone(vacuum);
  changed.controls[0].operations[2].choices=['quiet'];
  await assert.rejects(ask('确认',suction.state,()=>set([changed])),{status:409});
  assert.equal(sent.length,0);
});

test('查询实际石头读数与关联基座状态，查询不会触发操作',async()=>{
  const {ask,sent}=setup();
  for(const [text,answer] of [
    ['查询小石头状态',/充电中/],['查询小石头清扫面积',/13 m²/],['查询小石头的基座滤网剩余',/80 h/],
    ['查询小石头告警',/清水箱缺水/],['查询石头洗衣机洗护剩余时间',/34 min/],
    ['查询石头洗衣机最近一次洗护',/已完成.*混合洗/],['查询石头基座集尘',/已关闭/],
  ])assert.match((await ask(text))?.reply??'无响应',answer,text);
  const plan=await ask('停止小石头集尘');
  assert.match(plan.reply,/石头基座.*关闭集尘/);
  assert.equal(sent.length,0);
  await ask('确认',plan.state);
  assert.equal(sent[0].value,false);
  assert.match((await ask('关闭石头洗衣机')).reply,/运行中的程序会中止/);
});

test('设备手册只列出已提供的控制，并给出实际选项',()=>{
  const guide=rockHelp(vacuum).join('\n');
  assert.match(guide,/小石头定点清扫/);
  assert.match(guide,/小石头吸力档位设为安静/);
  assert.doesNotMatch(guide,/最大|洗护程序|洗护剩余时间/);
});
