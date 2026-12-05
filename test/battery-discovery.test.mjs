import assert from 'node:assert/strict';
import {test} from 'node:test';
import {discover} from '../discovery.mjs';

const batteryClass={device_class:'battery',unit_of_measurement:'%'};
const percent=(value,charging=false)=>({mode:'percent',value,charging});
const binary=value=>({mode:'binary',value,charging:false});

function fixture(source,model='Test',config={}){
  const states=new Map();
  const registry={
    devices:[{id:'one',model_id:model,identifiers:[[source,'one']],config_entries:['config']}],
    entities:[],areas:[],configEntries:[{entry_id:'config',domain:source,state:'loaded',...config}],
  };
  function add(entity_id,state,attributes={},entry={}){
    registry.entities.push({entity_id,device_id:'one',platform:source,config_entry_id:'config',...entry});
    const item={entity_id,state,attributes};
    states.set(entity_id,item);
    return item;
  }
  return {registry,add,alerts:()=>discover(registry,states).devices.map(device=>device.batteryAlert)};
}

test('Xiaomi uses registered percentage data and ignores cloud-only devices',()=>{
  const {registry,add,alerts}=fixture('xiaomi_home');
  const cloud={id:'one',online:true};
  registry.xiaomi={state:'ok',devices:[cloud,{id:'cloud',online:true,battery_level:5}]};
  const main=add('vacuum.example','docked',{battery_level:7});
  const battery=add('sensor.renamed','42.5',batteryClass);
  add('binary_sensor.example','on',{device_class:'battery'});
  assert.deepEqual(alerts(),[percent(42.5),undefined]);

  battery.state='unavailable';
  assert.deepEqual(alerts(),[percent(7),undefined]);
  main.attributes.battery_level='0';
  assert.deepEqual(alerts(),[percent(0),undefined]);
  cloud.online=false;
  assert.deepEqual(alerts(),[percent(null),undefined]);
});

test('Petkit feeder reads backup power and treats mains supply as unknown',()=>{
  const {add,alerts}=fixture('petkit','D4SH');
  add('switch.vendor_setting','on',{}, {translation_key:'low_battery_notif'});
  assert.deepEqual(alerts(),[undefined]);
  const power=add('sensor.feeder_supply','on_battery_low',{}, {translation_key:'power_type'});
  for(const [state,expected] of [['on_battery_low',true],['on_battery',false],['main_power',null],['unknown',null]]){
    power.state=state;
    assert.deepEqual(alerts(),[binary(expected)]);
  }

  add('sensor.feeder_backup','0',{}, {translation_key:'battery_level'});
  power.state='on_battery';
  assert.deepEqual(alerts(),[percent(0)]);
  add('sensor.feeder_status','offline',{}, {translation_key:'device_status'});
  assert.deepEqual(alerts(),[percent(null)]);
});

test('Petkit fountain uses the native low flag only when no percentage signal exists',()=>{
  const {add,alerts}=fixture('petkit','CTW3');
  const low=add('binary_sensor.vendor_low','on',{}, {translation_key:'low_battery'});
  assert.deepEqual(alerts(),[binary(true)]);
  low.state='off';
  assert.deepEqual(alerts(),[binary(false)]);
  low.state='unknown';
  assert.deepEqual(alerts(),[binary(null)]);
  const battery=add('sensor.vendor_battery','20',{}, {translation_key:'battery'});
  low.state='off';
  assert.deepEqual(alerts(),[percent(20)]);
  battery.state='unavailable';
  assert.deepEqual(alerts(),[percent(null)]);
});

test('Roborock charging pause uses affirmative charging data',()=>{
  const {add,alerts}=fixture('roborock');
  const vacuum=add('vacuum.example','docked',{battery_level:9});
  const battery=add('sensor.example','18',batteryClass,{entity_category:'diagnostic'});
  const status=add('sensor.status','charging_complete',{}, {translation_key:'status'});
  assert.deepEqual(alerts(),[percent(18)]);
  vacuum.state='returning';
  assert.deepEqual(alerts(),[percent(18)]);
  vacuum.state='docked';
  status.state='charging';
  assert.deepEqual(alerts(),[percent(18,true)]);
  status.state='unknown';
  const charging=add('binary_sensor.charging','on',{device_class:'battery_charging'});
  battery.state='unavailable';
  assert.deepEqual(alerts(),[percent(9,true)]);
  charging.state='off';
  vacuum.state='unavailable';
  battery.state='18';
  assert.deepEqual(alerts(),[percent(null)]);
});

test('Neakasa only uses standard battery classes and rejects invalid percentage readings',()=>{
  const {add,alerts}=fixture('neakasa');
  add('sensor.battery_level','5',{friendly_name:'电池电量',unit_of_measurement:'%'}, {translation_key:'battery'});
  add('sensor.litter','12',{unit_of_measurement:'%'}, {translation_key:'sand_percent'});
  assert.deepEqual(alerts(),[undefined]);
  add('binary_sensor.low','on',{device_class:'battery'});
  assert.deepEqual(alerts(),[binary(true)]);

  const battery=add('sensor.charge','0',batteryClass);
  assert.deepEqual(alerts(),[percent(0)]);
  battery.state='100';
  assert.deepEqual(alerts(),[percent(100)]);
  for(const value of ['',' ','-1','101','0x10','15%','NaN','unknown','unavailable',true]){
    battery.state=value;
    assert.deepEqual(alerts(),[percent(null)]);
  }
  battery.state='11';
  battery.attributes={...batteryClass,unit_of_measurement:'V'};
  assert.deepEqual(alerts(),[percent(null)]);
  battery.attributes={...batteryClass,restored:true};
  assert.deepEqual(alerts(),[percent(null)]);
});

test('disabled devices and inactive integrations cannot supply a battery alarm',()=>{
  const {registry,add,alerts}=fixture('xiaomi_home');
  add('sensor.disabled','4',batteryClass,{disabled_by:'user'});
  add('sensor.missing_config','3',batteryClass,{config_entry_id:'missing'});
  assert.deepEqual(alerts(),[undefined]);
  add('sensor.enabled','5',batteryClass,{config_entry_id:null});
  assert.deepEqual(alerts(),[percent(5)]);
  registry.configEntries[0].state='setup_retry';
  assert.deepEqual(alerts(),[undefined]);
  registry.configEntries[0].state='loaded';
  registry.configEntries[0].disabled_by='user';
  assert.deepEqual(alerts(),[undefined]);
  registry.configEntries[0].disabled_by=null;
  registry.devices[0].disabled_by='user';
  assert.deepEqual(alerts(),[undefined]);
});
