import assert from 'node:assert/strict';
import {test} from 'node:test';
import {controlRequest, listControls} from '../controls.mjs';
import {discover} from '../discovery.mjs';
import {neakasaControlRequest, neakasaControls, neakasaProfile} from '../neakasa.mjs';
import {xiaomiProfile, xiaomiRemoteControl, xiaomiRemoteRequest} from '../xiaomi.mjs';

const state = (entity_id, value, attributes = {}) => ({entity_id, state: value, attributes});
const entry = (entity_id, translation_key, platform = 'neakasa') => ({entity_id, translation_key, platform});
const stateMap = rows => new Map(rows.map(row => [row.entity_id, row]));

test('Xiaomi recognizes device families from inventory without inventing media or controls', () => {
  const models = [
    ['test.wifispeaker.example', 'speaker'], ['test.camera.example', 'camera'],
    ['test.cateye.example', 'doorbell'], ['test.airc.example', 'heater'],
    ['test.plug.example', 'plug'], ['test.derh.example', 'dryer'],
    ['test.heater.example', 'heater'], ['test.tv.example', 'tv'],
    ['test.fan.example', 'fan'],
  ];
  const cloud = models.map(([model], index) => ({id: 'cloud-' + index, model, online: index !== 5}));
  const registry = {devices: [], entities: [], areas: [], configEntries: [], xiaomi: {state: 'ok', devices: cloud}};
  const result = discover(registry, new Map()).devices;
  assert.deepEqual(result.map(device => device.xiaomi.kind), models.map(([, kind]) => kind));
  assert.ok(result.every(device => device.registry === false && !device.controls?.length));
  assert.equal(result[5].status, 'offline');
  assert.equal(result[2].status, 'inventory');
});

test('Xiaomi profiles report measurements and only registered recent events', () => {
  const heater = entry('climate.test', null, 'xiaomi_home');
  const reading = state(heater.entity_id, 'heat', {current_temperature: 19.5});
  const temperature = xiaomiProfile('温控设备', '', [heater], stateMap([reading]), '°C');
  assert.equal(temperature.activity, 'heat');
  assert.deepEqual(temperature.metrics, [{label: '当前温度', value: '19.5', unit: '°C'}]);

  const bell = entry('event.bell', null, 'xiaomi_home');
  const hidden = {...entry('event.hidden', null, 'xiaomi_home'), hidden_by: 'user'};
  const states = stateMap([
    state(bell.entity_id, '2026-11-29T00:00:00.000Z', {friendly_name: '按铃', event_type: 'doorbell_pressed'}),
    state(hidden.entity_id, '2026-11-29T00:01:00.000Z', {event_type: 'hidden'}),
  ]);
  const profile = xiaomiProfile('测试门铃', '', [bell, hidden], states);
  assert.deepEqual(profile.events, [{label: '按铃', event: 'doorbell_pressed', time: Date.UTC(2026, 10, 29)}]);
  assert.equal(profile.activity, '');
});

test('Xiaomi fan, climate and speaker capabilities route to HA and confirm observed changes', () => {
  const fan = state('fan.sample', 'on', {supported_features: 59, percentage: 50, oscillating: false});
  assert.ok(listControls(fan).some(operation => operation.key === 'oscillation'));
  const swing = controlRequest(fan, 'oscillation', 'on');
  assert.equal(swing.service, 'oscillate');
  assert.deepEqual(swing.data, {entity_id: fan.entity_id, oscillating: true});
  assert.equal(swing.confirmed(fan), false);
  assert.equal(swing.confirmed({...fan, attributes: {...fan.attributes, oscillating: true}}), true);
  assert.equal(controlRequest(fan, 'oscillation', true), null);

  const heater = state('climate.sample', 'heat', {supported_features: 401, hvac_modes: ['heat', 'off']});
  const power = controlRequest(heater, 'power', false);
  assert.equal(power.service, 'turn_off');
  assert.equal(power.confirmed(heater), false);
  assert.equal(power.confirmed({...heater, state: 'off'}), true);
  const ac = state('climate.air', 'cool', {supported_features: 429, humidity: 55, min_humidity: 30, max_humidity: 80,
    swing_modes: ['off', 'on'], swing_mode: 'off'});
  assert.deepEqual(controlRequest(ac, 'humidity', 60).data, {entity_id: ac.entity_id, humidity: 60});
  assert.equal(controlRequest(ac, 'swing_mode', 'on').service, 'set_swing_mode');

  const speaker = state('media_player.sample', 'playing', {
    supported_features: 17469, is_volume_muted: false, volume_level: 0.4, media_title: '示例音频',
  });
  const mute = controlRequest(speaker, 'mute', 'on');
  assert.deepEqual(mute.data, {entity_id: speaker.entity_id, is_volume_muted: true});
  const volumeUp = controlRequest(speaker, 'volume_up');
  assert.equal(volumeUp.confirmed(speaker), false);
  assert.equal(volumeUp.confirmed({...speaker, attributes: {...speaker.attributes, volume_level: 0.5}}), true);
  const next = controlRequest(speaker, 'next_track');
  assert.equal(next.service, 'media_next_track');
  assert.equal(next.confirmed(speaker), false);
  assert.equal(next.confirmed({...speaker, attributes: {...speaker.attributes, media_title: '第二条音频'}}), true);
});

test('Xiaomi infrared remote is callable before the first press and never reports TV state', () => {
  const model = 'miir.tv.ir01';
  const action = entry('button.test_channel_down_a_2_1', null, 'xiaomi_home');
  const current = state(action.entity_id, 'unknown');
  const group = xiaomiRemoteControl(action, current, model);
  assert.equal(group.available, true);
  assert.equal(group.operations[0].label, '频道 −');
  const command = xiaomiRemoteRequest(action, current, model, 'press');
  assert.deepEqual(command.data, {entity_id: action.entity_id});
  assert.equal(command.acceptedOnly, true);
  assert.equal(command.confirmed(state(action.entity_id, '2026-11-29T00:00:00Z')), false);
  assert.equal(xiaomiRemoteRequest(action, current, model, 'press', true), null);
  assert.equal(xiaomiRemoteRequest(action, {...current, state: 'unavailable'}, model, 'press'), null);
  assert.equal(xiaomiRemoteRequest(action, current, 'test.other.tv', 'press'), null);
  const reset = entry('button.test_factory_reset_a_2_1', null, 'xiaomi_home');
  assert.equal(xiaomiRemoteControl(reset, state(reset.entity_id, 'unknown'), model), null);
  const renamed = {...action, entity_id: 'button.test_rename', unique_id: 'xiaomi_home_sample_channel_down_a_2_1'};
  assert.equal(xiaomiRemoteControl(renamed, state(renamed.entity_id, 'unknown'), model).operations[0].label, '频道 −');
});

test('Neakasa displays separate units and checks litter status and bin before motion', () => {
  const activity = entry('sensor.sample_device_status');
  const bin = entry('binary_sensor.sample_garbage_can_full');
  const litter = entry('sensor.sample_cat_litter_level');
  const level = entry('button.sample_level');
  const automaticCover = entry('switch.sample_automatic_cover');
  const unsafeOverride = entry('switch.sample_unstoppable_cycle', 'unstoppable_cycle');
  const items = stateMap([
    state(activity.entity_id, 'idle'), state(bin.entity_id, 'off'), state(litter.entity_id, '68'),
    state(level.entity_id, 'unknown'), state(automaticCover.entity_id, 'on'), state(unsafeOverride.entity_id, 'on'),
  ]);
  const profile = neakasaProfile([activity, bin, litter, level], items);
  assert.deepEqual(profile, {activityEntity: activity.entity_id, activity: 'idle', binFull: false, litterLevel: '68'});
  const button = neakasaControls(level, items.get(level.entity_id), profile);
  assert.equal(button.available, true);
  assert.equal(button.operations[0].enabled, true);
  const command = neakasaControlRequest(level, items.get(level.entity_id), 'level', undefined, profile);
  assert.equal(command.service, 'press');
  assert.equal(command.confirmEntity, activity.entity_id);
  assert.equal(command.confirmed(state(activity.entity_id, 'leveling')), true);
  assert.equal(command.confirmed(state(level.entity_id, '2026-11-29T00:00:00Z')), false);
  for (const unsafe of [{activity: 'cat_present'}, {binFull: true}, {binState: 'missing'}, {binFull: undefined}]) {
    assert.equal(neakasaControlRequest(level, items.get(level.entity_id), 'level', undefined, {...profile, ...unsafe}), null);
  }
  assert.equal(neakasaControls(automaticCover, items.get(automaticCover.entity_id), profile).name, '自动掩埋');
  assert.equal(neakasaControls(unsafeOverride, items.get(unsafeOverride.entity_id), profile), null);

  const devices = ['unit-a', 'unit-b', 'service'].map(id => ({
    id, name: id, model: id === 'service' ? '' : 'same-model', identifiers: [['neakasa', id]],
  }));
  const entities = [
    {...activity, device_id: devices[0].id}, {...bin, device_id: devices[0].id},
    {...litter, device_id: devices[1].id}, {...entry('button.refresh_data_now'), device_id: devices[2].id},
  ];
  const result = discover({devices, entities, areas: [], configEntries: []}, items).devices;
  assert.deepEqual(result.map(device => device.key), ['neakasa:unit-a', 'neakasa:unit-b', 'neakasa:service']);
  assert.equal(result[0].neakasa.activity, 'idle');
  assert.equal(result[1].neakasa.litterLevel, '68');
  assert.equal(result[2].neakasa, undefined);
  assert.deepEqual(result[2].controls, []);
});

test('camera summary separates main power, tracking, and explicit storage warnings', () => {
  const rows=[state('switch.tracking','on',{friendly_name:'摄像机控制 人形追踪'}),
    state('switch.camera','off',{friendly_name:'摄像机控制 开关'}),
    state('sensor.card','卡损坏',{friendly_name:'存储卡管理 工作状态'})];
  const view=items=>xiaomiProfile('摄像机','',items.map(row=>entry(row.entity_id,null,'xiaomi_home')),stateMap(items));
  assert.equal(view(rows).activity,'off');
  assert.equal(view(rows).storageWarning,'存储卡异常');
  assert.equal(view(rows.slice(0,1)).activity,'');
  assert.equal(view(rows.slice(0,1)).storageWarning,undefined);
});
