import test from 'node:test';
import assert from 'node:assert/strict';
import {discover} from '../discovery.mjs';
import {airxControlRequest,airxGuardEntities} from '../airx.mjs';

function fixture(platform='tuya_local'){
  const device={id:'demo',manufacturer:'airx',model:'H8',name:'加湿器',config_entries:['demo']};
  const config={entry_id:'demo',domain:platform,state:'loaded'};
  const entry=entity_id=>({entity_id,device_id:device.id,platform,config_entry_id:'demo'});
  const main=entry('humidifier.demo');
  const water={...entry('sensor.demo_water'),translation_key:'water_level',entity_category:'diagnostic'};
  const aux={...entry('switch.demo_clean'),entity_category:'config'};
  const registry={devices:[device],entities:[main,water,aux],configEntries:[config],areas:[]};
  const state={entity_id:main.entity_id,state:'on',attributes:{device_class:'humidifier',current_humidity:42,humidity:55,
    min_humidity:35,max_humidity:70,target_humidity_step:5,mode:'auto',available_modes:['auto','sleep'],supported_features:1}};
  const level={entity_id:water.entity_id,state:'medium',attributes:{}};
  const other={entity_id:aux.entity_id,state:'on',attributes:{}};
  const states=new Map([state,level,other].map(row=>[row.entity_id,row]));
  const result=()=>discover(registry,states);
  const read=()=>result().devices[0];
  const source=()=>result().sources.find(s=>s.id==='airx').state;
  const command=(control,value,item=state)=>airxControlRequest(registry,'airx:demo',item,control,value);
  return {device,config,main,water,state,level,other,registry,states,entry,read,source,command};
}

test('airx requires H8 identity and never claims a dehumidifier or an unrelated Tuya device',()=>{
  for(const domain of ['tuya','tuya_local','localtuya']){
    const {device,main,state,read,source}=fixture(domain);
    assert.equal(source(),'connected');
    assert.equal(read().source,'airx');
    device.manufacturer='Tuya';
    assert.equal(read(),undefined);
    assert.equal(source(),'disconnected');
    device.model='Generic';
    device.name_by_user='演示 AIRX-H8 加湿器';
    assert.equal(read().source,'airx');
    for(const name of ['airx H80','AirX H8S','Airmx H8','H8 加湿器','airx A8']){
      device.name_by_user=name;
      assert.equal(read(),undefined,name);
    }
    device.name_by_user='气熙H8';
    assert.equal(read().source,'airx');
    state.attributes.device_class='dehumidifier';
    assert.equal(read(),undefined);
    delete state.attributes.device_class;
    main.original_device_class='dehumidifier';
    assert.equal(read(),undefined);
  }
  assert.equal(fixture('xiaomi_home').read().source,'xiaomi_home');
});

test('airx reads humidity and water separately, retaining only reported measurements and supported operations',()=>{
  const {state,level,read,command,other,registry,entry,states}=fixture();
  const values=()=>Object.fromEntries(read().airx.metrics.map(m=>[m.label,m.value]));
  assert.deepEqual(values(),{当前湿度:42,目标湿度:55,运行模式:'自动',水位:'中等'});
  assert.equal(read().airx.action,'');
  assert.equal(read().controls.length,1);
  assert.deepEqual(read().controls[0].operations.map(op=>op.key),['power','humidity','mode']);
  assert.deepEqual(read().controls[0].operations[2].choiceLabels,{auto:'自动',sleep:'睡眠'});
  assert.equal(command('power',true,other),null);
  for(const [key,value] of [['mode','boost'],['humidity',34],['humidity',56],['humidity',75],['humidity','55'],['power',1]])
    assert.equal(command(key,value),null);
  const set=command('humidity',60);
  assert.deepEqual(set.data,{entity_id:'humidifier.demo',humidity:60});
  assert.equal(set.confirmed(state),false);
  state.attributes.humidity=60;
  assert.equal(set.confirmed(state),true);
  assert.equal(set.confirmed({...state,attributes:{...state.attributes,restored:true}}),false);
  level.state='empty';assert.equal(values().水位,'缺水');
  level.state='0';assert.equal(values().水位,undefined);
  level.attributes.unit_of_measurement='%';assert.equal(values().水位,0);
  level.state='unknown';state.attributes.current_humidity=null;
  delete state.attributes.min_humidity;
  state.attributes.supported_features=0;
  assert.deepEqual(values(),{目标湿度:60,运行模式:'自动'});
  assert.deepEqual(read().controls[0].operations.map(op=>op.key),['power']);
  registry.entities=[entry('sensor.demo_humidity')];
  states.set('sensor.demo_humidity',{state:'39',attributes:{device_class:'humidity',unit_of_measurement:'%'}});
  assert.deepEqual(values(),{当前湿度:39});
  assert.deepEqual(read().controls,[]);
  registry.entities=[];
  assert.equal(read().status,'inventory');
});

test('airx ignores stale, offline, disabled, hidden or ambiguous primary controls even with live sensors',()=>{
  const {state,main,config,read,command,source,entry,registry}=fixture();
  const blocked=()=>{
    assert.deepEqual(read().controls,[]);
    assert.equal(command('power',false),null);
  };
  state.state='unavailable';blocked();
  assert.equal(read().status,'offline');
  assert.deepEqual(read().airx.metrics,[]);
  state.state='unknown';blocked();assert.equal(read().status,'unknown');
  state.state='off';state.attributes.restored=true;blocked();
  delete state.attributes.restored;
  config.state='setup_error';blocked();assert.equal(source(),'unavailable');
  config.state='loaded';config.disabled_by='user';blocked();
  delete config.disabled_by;
  main.hidden_by='user';blocked();delete main.hidden_by;
  main.disabled_by='user';blocked();delete main.disabled_by;
  registry.entities.push(entry('humidifier.other'));blocked();
});

test('H8 raw water states and a missing humidity step retain explicit integration overrides',()=>{
  const {state,level,read,command}=fixture('localtuya');
  const humidity=()=>read().controls[0].operations.find(op=>op.key==='humidity');
  Object.assign(state.attributes,{min_humidity:30,max_humidity:80});
  delete state.attributes.target_humidity_step;
  assert.equal(humidity().step,5);
  assert.equal(command('humidity',56),null);
  assert.equal(command('humidity',60).data.humidity,60);
  state.attributes.target_humidity_step=1;
  assert.equal(humidity().step,1);
  assert.equal(command('humidity',56).data.humidity,56);
  for(const [raw,expected] of [['Have_water','有水'],['Have_water2','有水'],['No_water','缺水'],['Full_water','已满']]){
    level.state=raw;
    assert.equal(read().airx.metrics.find(m=>m.label==='水位').value,expected);
  }
});

function localH8(){
  const data=fixture('localtuya');
  const {main,device,registry,states,entry}=data;
  Object.assign(device,{manufacturer:'Tuya',name:'airx H8',model:'Tuya generic (demo)'});
  main.unique_id='local_demo_1';
  const add=(id,name,entity_id,state,attributes={})=>{
    const row={...entry(entity_id),unique_id:'local_demo_'+id,original_name:name};
    registry.entities.push(row);
    states.set(entity_id,{entity_id,state,attributes});
    return row;
  };
  const head=add(22,'Head detached','binary_sensor.head','off',{raw_state:0});
  const switches=[[5,'Light'],[8,'Sound'],[25,'Anion'],[29,'Child lock'],[102,'UV light']]
    .map(([id,name])=>add(id,name,'switch.demo_'+id,'off'));
  const request=(entity,value=true,key='power')=>
    airxControlRequest(registry,'airx:demo',states.get(entity.entity_id),key,value,states);
  return {...data,head,switches,request};
}

test('ordinary LocalTuya H8 resolves its template by DP identity and omits the private device identifier',()=>{
  const {switches,head,main,states,read,registry,request,device}=localH8();
  assert.equal(read().model,'H8');
  assert.deepEqual(read().controls.map(c=>c.name),['加湿器','灯光','提示音','负离子','童锁','UV 灯']);
  assert.deepEqual(airxGuardEntities(registry,'airx:demo'),[main.entity_id,head.entity_id]);
  for(const entry of switches){
    const command=request(entry);
    assert.equal(command.domain,'switch');
    assert.equal(command.service,'turn_on');
    assert.deepEqual(command.data,{entity_id:entry.entity_id});
    assert.equal(request(entry,'on'),null);
    assert.equal(request(entry,true,'mode'),null);
    const state=states.get(entry.entity_id);
    assert.equal(command.confirmed(state),false);
    assert.equal(command.confirmed({...state,state:'on'}),true);
    assert.equal(request(entry,false).service,'turn_off');
    assert.equal(command.confirmed({...state,state:'mismatch'}),false);
    state.state='unknown';
    assert.equal(request(entry),null);
    state.state='off';
    for(const override of [{hidden_by:'user'},{disabled_by:'user'},{unique_id:'local_other_5'},
      {original_name:'Cleaning'},{platform:'tuya'},{config_entry_id:'other'},{device_id:'other'}]){
      const saved={...entry};
      Object.assign(entry,override);
      assert.equal(request(entry),null);
      assert.ok(!read().controls.some(g=>g.entity===entry.entity_id));
      for(const field in override)delete entry[field];
      Object.assign(entry,saved);
    }
  }
  device.model='H8Pro';
  assert.equal(read().model,'H8 Pro');
  assert.equal(read().controls.length,1);
  assert.equal(request(switches[0]),null);
});

test('a detached or unverified LocalTuya head makes the H8 read-only, even for cached controls',()=>{
  const {switches,head,main,states,read,request,state}=localH8();
  const sensor=states.get(head.entity_id);
  for(const [status,raw,expected] of [['on',1,'已分离'],['off',2,'未知'],['off',undefined,'未知'],
    ['unavailable',0,'未知'],['unknown',1,'未知']]){
    sensor.state=status;
    sensor.attributes.raw_state=raw;
    assert.equal(read().airx.metrics.find(m=>m.label==='机头').value,expected);
    assert.deepEqual(read().controls,[]);
    for(const entry of [main,...switches])assert.equal(request(entry),null);
  }
  sensor.state='off';sensor.attributes.raw_state='0';
  assert.equal(read().controls.length,6);
  state.state='unavailable';
  assert.equal(request(switches[2]),null);
  assert.deepEqual(read().controls,[]);
});
