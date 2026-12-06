import test from 'node:test';
import assert from 'node:assert/strict';
import {xiaomiProfile} from '../xiaomi.mjs';
import {listControls} from '../controls.mjs';
import {voiceDevice,voiceTargets,localVoice} from '../voice.mjs';
import {miVoice,miHelp} from '../voice-mi.mjs';

const control=(entity,name,state,attributes={})=>({
  entity,name,available:true,operations:listControls({entity_id:entity,state,attributes}),
});
const device=(id,name,kind,controls,extra={})=>voiceDevice({id,name,source:'xiaomi_home',
  snapshot:JSON.stringify({status:'online',xiaomi:{kind},controls,...extra})});
const heater=()=>device(1,'米家电暖器','heater',[
  control('climate.heater','米家电暖器','heat',{supported_features:401,hvac_modes:['off','heat'],
    temperature:22,min_temp:16,max_temp:28,preset_modes:['正常','弱暖(低热、暖风)','强暖(高热、热风)']}),
  control('switch.beep','米家电暖器 提示音','on'),
  control('switch.child_lock','米家电暖器 物理控制锁','off'),
  control('number.delay','米家电暖器 延时时间','0',{min:0,max:12,step:1,unit_of_measurement:'h'}),
]);
function fixture(devices) {
  const calls=[];
  const request=(text,previous)=>miVoice({text,previous,devices,targets:voiceTargets(devices),refreshDevices:()=>devices,
    control:async (payload,recheck)=>{recheck();calls.push(payload);return {confirmed:true};}});
  return {request,calls};
}

test('heater confirms start and setpoint together, resolves real preset names and recognizes auxiliary controls',async()=>{
  const central=heater();
  const {request,calls}=fixture([central]);
  let pending=await request('请打开取暖器并设为二十四度');
  assert.match(pending?.reply,/确认.*打开电源.*24/);
  assert.deepEqual(calls,[]);
  assert.match((await request('确认执行',pending.state)).reply,/设备状态已更新/);
  assert.deepEqual(calls.map(({control,value})=>[control,value]),[['power',true],['temperature',24]]);
  pending=await request('把暖气切到强暖模式');
  await request('确认',pending.state);
  assert.equal(calls.at(-1).value,'强暖(高热、热风)');
  pending=await request('关闭电暖器童锁');
  assert.match(pending.reply,/确认.*(?:童锁|控制锁)/);
  assert.match((await request('确认',pending.state)).reply,/关闭(?:童锁|控制锁)/);
  assert.equal(calls.at(-1).entity,'switch.child_lock');
  pending=await request('取暖器延时调到两小时');
  assert.match(pending.reply,/确认/);
  await request('确认',pending.state);
  assert.deepEqual([calls.at(-1).entity,calls.at(-1).value],['number.delay',2]);
  assert.match((await request('请问取暖器目标温度是多少')).reply,/22度/);
  assert.match((await request('取暖器提示音开了吗')).reply,/已开启/);
  assert.ok(miHelp(central).some(phrase=>phrase.includes('预设模式')));
});

test('relative adjustments are rejected if the current heater setpoint changed before confirming',async()=>{
  const central=heater();
  const {request,calls}=fixture([central]);
  const pending=await request('取暖器温度调高两度');
  assert.match(pending?.reply,/24/);
  central.controls[0].operations.find(op=>op.key==='temperature').value=23;
  assert.match((await request('确认',pending.state)).reply,/已变化/);
  assert.deepEqual(calls,[]);
  assert.equal(await request('别打开暖气'),null);
  assert.equal(await request('如果冷就打开暖气'),null);
  assert.match((await request('你能否打开暖气')).reply,/请直接说出/);
  assert.deepEqual(calls,[]);
});

test('climate choices are normalized and a secondary light cannot impersonate plug power',async()=>{
  const ac=device(2,'客厅空调','heater',[control('climate.ac','客厅空调','cool',{supported_features:256,
    hvac_modes:['off','cool','dry','heat']})]);
  const plug=device(3,'智能插座','plug',[control('switch.plug','智能插座','on'),
    control('light.indicator','智能插座 指示灯','on')]);
  const options=voiceTargets([ac,plug]);
  assert.deepEqual(options.find(target=>target.handle.key==='mode').option.value.options,['off','cool','dry']);
  assert.ok(localVoice('智能插座关闭',options)?.targetId);
  const {request,calls}=fixture([ac,plug]);
  assert.equal(await request('关闭插座'),null);
  const heat=await request('空调制热');
  assert.match(heat.reply,/确认/);
  assert.deepEqual(calls,[]);
});

test('voice operations and status follow actually exposed curtain and infrared capabilities',async()=>{
  const curtain=device(4,'遮光布','generic',[control('cover.window','遮光布','open',{supported_features:15,
    device_class:'curtain',current_position:80})]);
  const tv=device(5,'电视','tv',[{entity:'button.tv',remote:true,available:true,
    operations:[{kind:'action',key:'press',label:'频道 +'}]}]);
  const {request,calls}=fixture([curtain,tv]);
  assert.match((await request('窗帘开度是多少')).reply,/80%/);
  await request('窗帘开到百分之五十');
  assert.deepEqual([calls.at(-1).control,calls.at(-1).value],['position',50]);
  await request('电视下一台');
  assert.equal(calls.at(-1).entity,'button.tv');
  assert.ok(miHelp(tv).every(command=>!command.includes('开机')));
});

test('heater command reports a confirmed power change before a later step fails',async()=>{
  const devices=[heater()];
  const request=(text,previous)=>miVoice({text,previous,devices,targets:voiceTargets(devices),refreshDevices:()=>devices,
    control:async (payload,recheck)=>{
      recheck();
      if(payload.control==='temperature')throw Object.assign(Error('温度设置失败。'),{status:409});
      return {confirmed:true};
    }});
  const pending=await request('打开取暖器并设置到二十四度');
  assert.match((await request('确认',pending.state)).reply,/打开电源，设备状态已更新。.*温度设置失败/);
});

test('heater voice readings distinguish indoor temperature, heating, delay and fault sensors',async()=>{
  const values=[
    {entity_id:'climate.heater',state:'heat',attributes:{current_temperature:20,hvac_action:'heating'}},
    {entity_id:'sensor.remaining_delay',state:'2',attributes:{unit_of_measurement:'h'}},
    {entity_id:'binary_sensor.fault',state:'off'},
  ];
  const entries=values.map(({entity_id})=>({entity_id}));
  const profile=xiaomiProfile('电暖器','demo.heater',entries,new Map(values.map(value=>[value.entity_id,value])),'°C');
  const current=heater();
  current.xiaomi=profile;
  const {request}=fixture([current]);
  assert.match((await request('取暖器现在多少度')).reply,/当前温度 20°C/);
  assert.match((await request('取暖器正在加热吗')).reply,/正在制热/);
  assert.match((await request('取暖器延时还剩多久')).reply,/2h/);
  assert.match((await request('取暖器有故障吗')).reply,/无故障/);
});

test('negative mode wording cannot enable heating, and auxiliary locks are never advertised as device power',async()=>{
  const {request,calls}=fixture([heater()]);
  assert.equal((await request('关闭取暖器强暖模式'))?.followUp,undefined);
  assert.deepEqual(calls,[]);
  const lock=device(3,'演示盒','generic',[control('switch.child','童锁','off')]);
  assert.ok(!miHelp(lock).includes('演示盒开了吗'));
});

test('spoken heater setpoints, adjustments and a missing number require the same confirmation',async()=>{
  const {request,calls}=fixture([heater()]);
  for(const phrase of ['把取暖器温度调整到25度','将取暖器的温度调为二十五度','取暖器调至二五度',
    '把取暖器调到25℃','调节取暖器温度到25度','取暖器温度加三度','取暖器调高到25度']){
    const result=await request(phrase);
    assert.match(result?.reply,/确认.*25度/,phrase);
  }
  const ask=await request('调节取暖器温度');
  assert.match(ask.reply,/多少度.*16.*28/);
  const proposal=await request('二十五度',ask.state);
  assert.match(proposal.reply,/确认.*25度/);
  assert.deepEqual(calls,[]);
  await request('确认',proposal.state);
  assert.deepEqual(calls.map(c=>[c.control,c.value]),[['temperature',25]]);
  for(const text of ['取暖器调整到29度','不要把取暖器调至25度','如果冷就调节取暖器温度到25度','取暖器温度减十度']){
    assert.equal((await request(text))?.state?.miGuard,undefined,text);
  }
  assert.equal(calls.length,1);
});

test('misheard heater names require a clear authorized target and an explicit temperature request',async()=>{
  const one=heater(),two={...heater(),id:2};
  const {request,calls}=fixture([one,two]);
  assert.match((await request('吃暖气调到二十五度')).reply,/多台/);
  two.aliases=['另一台'];
  const proposal=await request('请把吃 暖气，调到二十五度。');
  assert.equal(proposal.correctedText,'请把取暖器，调到二十五度。');
  assert.match(proposal.reply,/确认.*25度/);
  for(const phrase of ['不要把吃暖气调到二十五度','吃暖气调到二十九度','吃暖气调到二十五度吗','明天吃暖气调到二十五度']){
    assert.equal((await request(phrase))?.state?.miGuard,undefined,phrase);
  }
  one.status='offline';
  assert.match((await request('吃暖气调到二十五度')).reply,/离线/);
  assert.equal(calls.length,0);
  assert.equal((await fixture([]).request('吃暖气调到二十五度'))?.correctedText,undefined);
});

test('temperature follow-up stays bound to the original device even with a polite-sounding name',async()=>{
  const device={...heater(),name:'帮我取暖'};
  const {request}=fixture([device]);
  const prompt=await request('调节取暖器温度');
  assert.match((await request('二十五度',prompt.state)).reply,/确认.*帮我取暖.*25度/);
  device.id=2;
  assert.match((await request('二十五度',prompt.state)).reply,/授权已变化/);
});

test('plug usage queries report available, unknown and estimated readings',async()=>{
  const plug=device(8,'米家智能插座','plug',[],{xiaomi:{kind:'plug',plug:{switch:'switch.main'},plugUsage:{
    currentPowerW:8.5,todayEnergyKWh:.239,yesterdayEnergyKWh:null,monthEnergyKWh:2.423,last30DaysEnergyKWh:11.2,
    todaySwitchTransitions:0,energySources:{last30Days:'estimated'},
  }}});
  const {request,calls}=fixture([plug]);
  for(const [command,reported] of [
    ['米家智能插座现在多少瓦',/当前功率.*8\.5瓦/],
    ['查一下米家智能插座今天用了多少电',/今日用电.*0\.239度/],
    ['插座昨天耗电量是多少',/昨日用电.*未知/],
    ['插座这个月一共用了多少度',/本月用电.*2\.423度/],
    ['插座最近三十天电量多少',/近一个月用电估算为.*11\.2度/],
    ['插座今天开关了几次',/今日开关次数.*0次/],
  ])assert.match((await request(command))?.reply??'',reported,command);
  assert.ok(miHelp(plug).includes('米家智能插座今日开关次数是多少'));
  plug.status='offline';
  assert.match((await request('插座当前功率')).reply,/当前功率.*未知/);
  assert.deepEqual(calls,[]);
});

test('only primary plug power is confirmed as a plug operation',async()=>{
  const plug=device(9,'米家智能插座','plug',[
    control('switch.main','米家智能插座 开关','on'),
    control('switch.indicator','米家智能插座 指示灯','on'),
  ],{xiaomi:{kind:'plug',plug:{switch:'switch.main'}}});
  const {request,calls}=fixture([plug]);
  assert.match((await request('插座开了吗')).reply,/已开启/);
  for(const [command,value] of [['关闭插座',false],['插座通电',true]]){
    const pending=await request(command);
    assert.deepEqual(pending?.choices,['确认执行','取消']);
    assert.equal(calls.length,value?1:0);
    await request('确认执行',pending.state);
    assert.deepEqual(calls.at(-1),{device:9,entity:'switch.main',control:'power',value,confirmed:true});
  }
  await request('关闭插座指示灯');
  assert.deepEqual(calls.at(-1),{device:9,entity:'switch.indicator',control:'power',value:false});
  const pending=await request('插座断电');
  plug.xiaomi.plug.switch='switch.other';
  assert.match((await request('确认执行',pending.state)).reply,/已变化/);
  assert.equal(calls.length,3);
});
