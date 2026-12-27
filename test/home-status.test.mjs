import {test} from 'node:test';
import assert from 'node:assert/strict';
import {discover} from '../discovery.mjs';
import '../public/device-summary.js';
import '../public/device-thumbnail.js';
import '../public/home-status.js';

const now = Date.parse('2026-03-10T12:00:00+08:00');
const view = (fields,rules) => globalThis.homeStatus({status:'online',...fields},rules,now);
const mi = (kind,activity,metrics=[],extra={}) => view({source:'xiaomi_home',xiaomi:{kind,activity,metrics,...extra}});
const metric = (label,value,unit) => ({label,value,unit});
const pet = (kind,extra) => view({petkit:{kind,...extra}});
const rock = (kind,extra) => view({roborock:{kind,...extra}});

test('scene models use stable product codes, not user labels, and hidden devices stay off the map',()=>{
  const models = [
    ['zhimi.heater.ma6','heater1'],['xiaomi.heater.ma3','heater2'],['xiaomi.heater.ma8','heater3'],
    ['xiaomi.airc.h39h00','ac'],['chuangmi.camera.81ac1','camera'],['midr.cateye.db400a','doorbell'],
    ['cuco.plug.v3','plug'],['xiaomi.wifispeaker.oh2p','speaker'],['dmaker.fan.p45','fan'],
    ['xiaomi.derh.13l','dryer'],['miir.tv.ir01','tv'],
  ];
  for (const [modelId,kind] of models) {
    assert.equal(view({source:'xiaomi_home',modelId,name:'演示设备',status:'offline'}).kind,kind);
  }
  assert.equal(rock('vacuum').kind,'vacuum');
  assert.equal(rock('washer').kind,'washer');
  assert.equal(rock('dock').kind,'dock');
  assert.equal(pet('feeder').kind,'feeder');
  assert.equal(pet('fountain').kind,'fountain');
  assert.equal(view({neakasa:{}}).kind,'litter');
  assert.equal(view({model:'other',name:'空调'}).kind,'generic');
  assert.equal(view({hidden:true}).placeable,false);
  assert.equal(view({status:'inventory'}).placeable,true);
});

test('Neakasa cloud sessions remain discoverable but are not mapped as another litter box',()=>{
  const units=['session','unit','partial'];
  const devices=units.map(id=>({id,identifiers:[['neakasa',id]]}));
  const sensor=(device_id,key)=>({device_id,platform:'neakasa',entity_id:'sensor.'+device_id+'_'+key,translation_key:key});
  const entities=[sensor('session','cloud_session_status'),{...sensor('session','refresh_data'),entity_id:'button.refresh_data'},
    sensor('unit','cloud_session_status'),sensor('unit','current_status'),sensor('partial','another_sensor')];
  const found=discover({devices,entities,areas:[],configEntries:[]},new Map()).devices;
  assert.equal(found.length,3);
  assert.equal(JSON.parse(JSON.stringify(found[0])).service,'cloud_session');
  assert.deepEqual(found.map(d=>view(d).placeable),[false,true,true]);
});

test('unavailable, stale, and one-way devices never surface old readings or animations',()=>{
  for (const [status,summary] of [['offline','离线'],['unknown','状态未知'],['inventory','已发现 · 暂无状态']]) {
    const current=view({status,roborock:{kind:'vacuum',activity:'cleaning',area:{value:12,unit:'m²'}}});
    assert.equal(current.summary,summary);
    assert.equal(current.online,false);
    assert.equal(current.offline,status==='offline');
    assert.equal(current.detail,'');
    assert.equal(current.working,false);
  }
  const stale=pet('fountain',{stale:true,drinking:true,drinkCount:5});
  assert.equal(stale.summary,'状态未知');
  assert.equal(stale.detail,'');
  assert.equal(stale.online,false);
  const ir=mi('tv','playing',[metric('音量',30,'%')],{infrared:true});
  assert.equal(ir.summary,'红外遥控 · 状态不回传');
  assert.equal(ir.online,false);
  assert.equal(ir.working,false);
  assert.equal(ir.detail,'');
});

test('Roborock room and cleaned area apply only during a current job, with a charging and dock fallback',()=>{
  const entries = [
    ['vacuum.unit','vacuum','cleaning'],['sensor.zone','current_room','演示区'],
    ['sensor.percent','clean_percent','32'],['sensor.area','cleaning_area','12'],
  ];
  const registry={devices:[{id:'unit',identifiers:[['roborock','unit']]}],areas:[],configEntries:[],
    entities:entries.map(([entity_id,translation_key])=>({device_id:'unit',platform:'roborock',entity_id,translation_key}))};
  const states=new Map(entries.map(([entity_id,,state])=>[entity_id,{entity_id,state,
    attributes:entity_id==='sensor.area'?{unit_of_measurement:'m²'}:{}}]));
  const discovered=()=>discover(registry,states).devices[0];
  const vacuum=view(discovered());
  assert.equal(vacuum.working,true);
  assert.equal(vacuum.summary,'清理中 · 已完成 32%');
  assert.equal(vacuum.detail,'所在房间 演示区 · 已清扫 12 m²');
  registry.entities[1].hidden_by='user';
  assert.equal(discovered().roborock.currentRoom,undefined);
  const charging=rock('vacuum',{activity:'docked',status:'charging',currentRoom:'旧区域',area:{value:21},battery:{value:82}});
  assert.equal(charging.summary,'充电中 · 电量 82%');
  assert.equal(charging.working,false);
  assert.equal(charging.detail,'');
  const dock=rock('dock',{activity:'docked',mopDryingTime:{value:'1200',unit:'s'},strainer:{value:'25',unit:'h'}});
  assert.equal(dock.summary,'拖布烘干中 · 剩余 20 分钟');
  assert.equal(dock.detail,'扫地机在基座 · 基座滤网剩余 25 h');
  const washer=rock('washer',{activity:'rinsing',remaining:{value:'620',unit:'s'},program:'mixing',temperature:'40'});
  assert.equal(washer.summary,'漂洗中 · 剩余 11 分钟');
  assert.equal(washer.detail,'混合洗 · 水温 40 °C');
});

test('Roborock overview rounds readings without changing source values or repeating the battery',()=>{
  const brush=Object.freeze({value:'137.83333333333334',unit:'h'});
  const filter=Object.freeze({value:50.00000000001,unit:'h'});
  const battery=Object.freeze({value:'81.0000',unit:'%'});
  const vacuum=rock('vacuum',{activity:'docked',status:'charging',battery,brush,filter});
  assert.equal(vacuum.summary,'充电中 · 电量 81%');
  assert.equal(vacuum.detail,'主刷剩余 137.8 h · 滤网剩余 50 h');
  const cleaning=rock('vacuum',{activity:'cleaning',area:{value:'13.5999999999',unit:'m²'},
    progress:{value:'32.176'},duration:{value:8.16666666667,unit:'min'}});
  assert.equal(cleaning.summary,'清理中 · 已完成 32.2%');
  assert.equal(cleaning.detail,'已清扫 13.6 m² · 用时 8.2 min');
  const dock=rock('dock',{strainer:filter,cleaningBrush:brush});
  assert.equal(dock.detail,'基座滤网剩余 50 h · 清洁刷剩余 137.8 h');
});

test('Roborock remaining time distinguishes expired, tiny positive, zero and missing readings',()=>{
  const time=value=>({value,unit:'h'});
  assert.equal(rock('vacuum',{brush:time(-0.002),filter:time('0')}).detail,'主刷已到期 · 滤网剩余 0 h');
  assert.equal(rock('dock',{strainer:time('0.00028'),cleaningBrush:time(-4)}).detail,
    '基座滤网剩余不足 0.1 h · 清洁刷已到期');
  assert.equal(rock('vacuum',{activity:'cleaning',area:{value:0,unit:'m²'},duration:time(.01)}).detail,
    '已清扫 0 m² · 用时不足 0.1 h');
  for (const absent of [null,undefined,'','unknown',false,NaN]) {
    assert.equal(rock('dock',{strainer:time(absent),cleaningBrush:time(absent)}).detail,'');
    assert.equal(rock('vacuum',{brush:time(absent),filter:time(absent)}).detail,'');
  }
});

test('Petkit and Neakasa distinguish explicit normal, low, zero and unreported values',()=>{
  const feeder=pet('feeder',{timeline:{upcoming:[{at:now+60000,skip:'sent'},{at:now+120000}]},
    hoppers:[{low:false,total:0},{low:false,total:3}]});
  assert.equal(feeder.summary,'下次喂食 12:02');
  assert.equal(feeder.detail,'两仓粮量正常 · 今日已出粮 3 份');
  assert.equal(pet('feeder',{hoppers:[{low:false,total:0},{low:null,total:null}],bowl:101}).detail,'');
  assert.match(pet('feeder',{hoppers:[{low:true},{low:false}]}).summary,/1 号粮仓缺粮/);
  const water=pet('fountain',{pump:true,battery:70,waterLow:false,drinkCount:0});
  assert.equal(water.summary,'供水中 · 电量 70%');
  assert.equal(water.working,false);
  assert.equal(water.detail,'水量正常 · 今日饮水 0 次');
  assert.equal(pet('fountain',{waterLow:null,drinkCount:null,filterDays:0}).detail,'滤芯剩 0 天');
  const litter=view({neakasa:{activity:'idle',litterLevel:60,binFull:false,lastUse:now-600000}});
  assert.equal(litter.summary,'猫砂不足 · 剩余 60%');
  assert.equal(litter.detail,'集便仓未满 · 最近使用 10 分钟前');
  assert.equal(view({neakasa:{}}).detail,'');
  const mixed=view({neakasa:{binFull:true,binState:'normal',litterLevel:42,litterState:'sufficient'}});
  assert.match(mixed.summary,/集便仓已满/);
  assert.doesNotMatch(mixed.detail,/正常|充足/);
});

test('Xiaomi plug uses its main switch, not a secondary switch or a guessed meter',()=>{
  const xiaomi={kind:'plug',activity:'on',metrics:[metric('当前功率',902,'W')],plug:{switch:'switch.main',powerW:0},
    plugUsage:{todayEnergyKWh:.238,energySources:{today:'estimated'}}};
  const power={available:true,operations:[{kind:'power',value:false}],entity:'switch.main'};
  const plug=view({xiaomi,controls:[power]});
  assert.equal(plug.summary,'已关闭 · 功率 0 W');
  assert.equal(plug.detail,'今日用电约 0.24 度');
  assert.equal(xiaomi.activity,'on');
  const unverified=view({xiaomi:{...xiaomi,plug:{switch:null,powerW:null}},controls:[power]});
  assert.equal(unverified.summary,'在线');
  assert.equal(unverified.detail,'供电状态未知 · 今日用电约 0.24 度');
});

test('Xiaomi climate, media and camera show only reported current values or dated events',()=>{
  const climate=mi('heater','heat',[metric('当前温度',21,'°C'),metric('目标温度',24,'°C')],
    {voiceReadings:[{label:'工作状态',value:'idle'}]});
  assert.equal(climate.summary,'制热模式 · 待机 · 设定 24 °C');
  assert.equal(climate.detail,'当前温度 21 °C');
  assert.equal(climate.working,false);
  assert.equal(mi('dryer','on',[metric('当前湿度',61,'%')]).detail,'');
  assert.equal(mi('fan','on',[metric('风速',41,'%')]).summary,'风扇运行中 · 风速 41%');
  const speaker=mi('speaker','playing',[metric('音量',34,'%'),metric('当前播放','演示曲目')]);
  assert.equal(speaker.summary,'播放中 · 音量 34%');
  assert.equal(speaker.detail,'演示曲目');
  const events=[{event:'motion',time:now-60000},{event:'doorbell_pressed',time:now-3600000}];
  const doorbell=mi('doorbell','',[metric('电量',80,'%')],{events});
  assert.equal(doorbell.detail,'最近按铃 1 小时前');
  const camera=mi('camera','on',[],{events});
  assert.equal(camera.summary,'1 分钟前检测到移动');
  assert.equal(camera.detail,'已开启');
  const warning=view({xiaomi:{kind:'dryer',activity:'on'}},[{active:true,available:true,label:'水箱已满'}]);
  assert.equal(warning.summary,'水箱已满 · 已开启');
});
