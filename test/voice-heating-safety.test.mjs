import test from 'node:test';
import assert from 'node:assert/strict';
import {listControls} from '../controls.mjs';
import {isHeatDevice, localVoice, voiceDevice, voiceTargets} from '../voice.mjs';

function climateDevice(hvacModes, name = '设备一') {
  const entity = 'climate.fixture';
  const operations = listControls({entity_id: entity, state: 'off', attributes: {
    supported_features: 385, hvac_modes: hvacModes, temperature: 22, min_temp: 16, max_temp: 28,
  }});
  return voiceDevice({id: 1, source: 'xiaomi_home', name, snapshot: JSON.stringify({
    status: 'online', xiaomi: {kind: 'heater'}, controls: [{entity, name, operations}],
  })});
}

test('heat-only climate capabilities keep unlabelled heaters out of immediate voice actions', () => {
  const device = climateDevice(['off', 'heat']);
  const targets = voiceTargets([device]);

  assert.equal(isHeatDevice(device), true);
  assert.equal(localVoice('打开取暖器', targets)?.targetId, undefined);
  assert.equal(localVoice('把取暖器调到24度', targets)?.targetId, undefined);
  assert.ok(localVoice('关闭取暖器', targets)?.targetId);
  assert.ok(localVoice('取暖器在线吗', targets)?.targetId);
});

test('generic climate and known air conditioning retain existing voice targets', () => {
  const mixedClimate = climateDevice(['off', 'heat', 'cool']);
  const airConditioner = climateDevice(['off', 'heat'], '卧室空调');

  for (const device of [mixedClimate, airConditioner]) {
    assert.equal(isHeatDevice(device), false);
    assert.ok(localVoice('打开' + device.name, voiceTargets([device]))?.targetId);
    assert.ok(localVoice('把' + device.name + '调到24度', voiceTargets([device]))?.targetId);
  }
});
