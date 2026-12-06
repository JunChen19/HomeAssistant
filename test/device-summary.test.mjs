import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/device-summary.js';

const summarize = globalThis.deviceSummary;
const now = Date.parse('2026-12-06T09:00:00+08:00');
const online = data => ({status:'online',...data});

test('washer activity, reservation and completion use distinct windows', () => {
  const dryer = activity => online({roborock:{kind:'washer',activity,
    remaining:{value:'2100',unit:'s'},countdown:{value:'60',unit:'min'},completedAt:now-29*60000}});
  assert.equal(summarize(dryer('washing'),[],now).text,'洗衣中，剩余 35 分钟');
  assert.equal(summarize(dryer('paused'),[],now).working,true);
  assert.equal(summarize(dryer('under_delay_start'),[],now).working,false);
  assert.equal(summarize(dryer('done'),[],now).text,'洗护已完成');
  assert.equal(summarize(dryer('done'),[],now+60000).text,'待机');
});

test('vacuum prioritizes progress and dock tasks use their own duration', () => {
  const vacuum = (activity,status) => online({roborock:{kind:'vacuum',activity,status,progress:{value:'62'},battery:{value:'41'}}});
  assert.equal(summarize(vacuum('cleaning','cleaning')).text,'清理中，已完成 62%');
  assert.equal(summarize(vacuum('returning','going_to_wash_the_mop')).text,'返回基座洗拖布，电量 41%');
  assert.equal(summarize(vacuum('docked','charging')).working,false);
  assert.equal(summarize(vacuum('docked','emptying_the_bin')).working,true);
  assert.equal(summarize(online({roborock:{kind:'dock',mopDryingTime:{value:'600',unit:'s'}}})).text,'拖布烘干中，剩余 10 分钟');
});

test('attention preserves current activity, and offline suppresses stale observations', () => {
  const litter = activity => online({neakasa:{activity,litterLevel:'60'}});
  assert.equal(summarize(litter('idle')).text,'猫砂不足，剩余 60%');
  assert.deepEqual(summarize(litter('cleaning')),{text:'猫砂不足，清洁中',tone:'warn',working:true,attention:true});
  assert.deepEqual(summarize({...litter('cleaning'),status:'offline'},[{active:1,available:1,label:'旧告警'}]),
    {text:'离线',tone:'muted',working:false,attention:false});
});

test('routine supply and charging stay out of working, and low battery follows active rules', () => {
  assert.deepEqual(summarize(online({petkit:{kind:'fountain',pump:true,battery:80}})),
    {text:'供水中，电量 80%',tone:'ok',working:false,attention:false});
  assert.equal(summarize(online({batteryLevel:34})).text,'在线，电量 34%');
  const actual = summarize(online({batteryLevel:17}),[{label:'低电量',active:1,available:1,battery:{value:17}}]);
  assert.deepEqual(actual,{text:'低电量，电量 17%',tone:'warn',working:false,attention:true});
});

test('camera events expire after five minutes and heater idle is not work', () => {
  const camera = online({xiaomi:{kind:'camera',events:[{time:now-4*60000,event:'person_detected'}]}});
  assert.equal(summarize(camera,[],now).text,'4 分钟前检测到人员');
  assert.equal(summarize(camera,[],now+60000).text,'在线');
  const heater = online({xiaomi:{kind:'heater',activity:'heat',
    voiceReadings:[{label:'工作状态',value:'Idle'}],metrics:[{label:'目标温度',value:'24',unit:'°C'}]}});
  assert.deepEqual(summarize(heater),{text:'制热模式 · 待机，设定 24 °C',tone:'ok',working:false,attention:false});
  assert.equal(summarize({status:'unknown',xiaomi:{infrared:true}}).text,'红外遥控，状态不回传');
});

test('feeding schedule, active feeding and drinking retain separate meanings', () => {
  const view = fields => online({petkit:{kind:'feeder',timeline:{upcoming:[{at:now+60*60000}]},...fields}});
  assert.equal(summarize(view({}),[],now).text,'下次喂食 10:00');
  assert.equal(summarize(view({}),[],now).working,false);
  assert.equal(summarize(view({feeding:true}),[],now).text,'正在出粮，下次喂食 10:00');
  assert.equal(summarize(view({eating:true}),[],now).working,true);
  assert.equal(summarize(online({petkit:{kind:'fountain',drinking:true,pump:true}})).working,true);
});

test('Xiaomi uses observed media and power and ignores null heater faults', () => {
  const view = (kind,activity,metrics = [],voiceReadings = []) => online({xiaomi:{kind,activity,metrics,voiceReadings}});
  assert.equal(summarize(view('plug','on',[{label:'当前功率',value:'14',unit:'W'}])).text,'已开启，功率 14 W');
  assert.equal(summarize(view('plug','on')).working,false);
  assert.equal(summarize(view('speaker','playing',[{label:'当前播放',value:'音乐'}])).text,'播放中，音乐');
  assert.equal(summarize(view('heater','heat',[],[{label:'故障',value:'null'},{label:'工作状态',value:'Idle'}])).attention,false);
});

test('litter threshold includes 60, clears above it, and never converts missing levels to zero', () => {
  const view = (litterLevel,extra={}) => summarize(online({neakasa:{activity:'idle',litterLevel,...extra}}));
  for (const level of [0,'60',59.9]) assert.equal(view(level).attention,true);
  for (const level of [60.1,61,100,101,-1,null,false,'','unknown',undefined]) assert.equal(view(level).attention,false);
  assert.equal(view(80,{binFull:true}).attention,true);
  assert.equal(view(80,{litterState:'insufficient'}).attention,true);
});

test('doorbell charging retains battery and recent events use short labels', () => {
  const view = fields => summarize(online({batteryLevel:34,xiaomi:{kind:'doorbell',...fields}}),[],now);
  assert.equal(view({charging:false}).text,'在线，电量 34%');
  assert.equal(view({charging:true}).text,'充电中，电量 34%');
  assert.equal(view({events:[{time:now,label:'演示门铃 可视门铃 门铃响了'}]}).text,'刚刚有人按铃，电量 34%');
  assert.equal(view({storageWarning:'存储卡异常'}).attention,true);
});

test('cancelled meals are skipped and backup batteries are identified', () => {
  const feeder = fields => summarize(online({petkit:{kind:'feeder',...fields}}),[],now);
  const timeline={upcoming:[{at:now+60000,skip:'applied'},{at:now+120000}]};
  assert.equal(feeder({timeline}).text,'下次喂食 09:02');
  assert.equal(feeder({power:'on_battery',battery:80}).text,'备用电池供电，电量 80%');
  assert.equal(feeder({timeline:{past:{status:'failed'}}}).attention,true);
});
