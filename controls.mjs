const unavailableStates = new Set(['', 'unknown', 'unavailable']);
const windowCoverings = new Set(['awning', 'blind', 'curtain', 'shade', 'shutter']);
const lightWithBrightness = new Set(['brightness', 'color_temp', 'hs', 'rgb', 'rgbw', 'rgbww', 'white', 'xy']);

export function isAvailable(item) {
  return typeof item?.state === 'string' && !unavailableStates.has(item.state);
}

function operations(item) {
  const domain = item.entity_id.split('.')[0];
  const {state} = item;
  const attrs = item.attributes || {};
  const features = Number(attrs.supported_features) || 0;
  const rows = [];
  const add = (key, label, service, argument, fields, expectedStates) => {
    rows.push({control: {key, label, ...fields}, service, argument, expectedStates});
  };
  const power = (canTurnOn = true, canTurnOff = true, value = state === 'on') => add('power', '电源', null, null, {
    kind: 'power', value, canTurnOn, canTurnOff,
  });
  const choice = (key, label, service, argument, value, options) => {
    if (!Array.isArray(options)) return;
    const choices = [...new Set(options.filter(option =>
      typeof option === 'string' && option.length > 0 && option.length <= 200))];
    if (choices.length) add(key, label, service, argument, {kind: 'choice', value, choices});
  };
  const number = (key, label, service, argument, value, min, max, step, unit = '') => {
    if (![min, max, step].every(Number.isFinite) || min >= max || step <= 0) return;
    add(key, label, service, argument, {
      kind: 'number', value: Number.isFinite(value) ? value : null, min, max, step,
      unit: typeof unit === 'string' ? unit.slice(0, 24) : '',
    });
  };
  const command = (key, label, service, expectedStates) =>
    add(key, label, service, null, {kind: 'action'}, expectedStates);
  const toggle = (key, label, service, argument, value) =>
    choice(key, label, service, argument, typeof value === 'boolean' ? (value ? 'on' : 'off') : null, ['on', 'off']);

  switch (domain) {
    case 'switch':
      power();
      break;
    case 'light':
      power();
      if (Array.isArray(attrs.supported_color_modes) && attrs.supported_color_modes.some(mode => lightWithBrightness.has(mode))) {
        const brightness = Number.isFinite(attrs.brightness) ? Math.round(attrs.brightness * 100 / 255) : null;
        number('brightness', '亮度', 'turn_on', 'brightness_pct', state === 'off' ? 0 : brightness, 1, 100, 1, '%');
      }
      break;
    case 'fan':
      if (features & 48) power(Boolean(features & 32), Boolean(features & 16));
      if (features & 1) number('speed', '风速', 'set_percentage', 'percentage', attrs.percentage, 0, 100, 1, '%');
      if (features & 2) toggle('oscillation', '摇头', 'oscillate', 'oscillating', attrs.oscillating);
      if (features & 4) choice('direction', '风向', 'set_direction', 'direction', attrs.direction, ['forward', 'reverse']);
      if (features & 8) choice('preset', '预设模式', 'set_preset_mode', 'preset_mode', attrs.preset_mode, attrs.preset_modes);
      break;
    case 'climate':
      if (features & 384) power(Boolean(features & 256), Boolean(features & 128), state !== 'off');
      choice('mode', '运行模式', 'set_hvac_mode', 'hvac_mode', state, attrs.hvac_modes);
      if (features & 1) {
        number('temperature', '目标温度', 'set_temperature', 'temperature', attrs.temperature,
          attrs.min_temp, attrs.max_temp, attrs.target_temp_step ?? 1);
      }
      if (features & 4) number('humidity', '目标湿度', 'set_humidity', 'humidity', attrs.humidity,
        attrs.min_humidity, attrs.max_humidity, attrs.target_humidity_step ?? 1, '%');
      if (features & 8) choice('fan_mode', '风挡', 'set_fan_mode', 'fan_mode', attrs.fan_mode, attrs.fan_modes);
      if (features & 16) choice('preset', '预设模式', 'set_preset_mode', 'preset_mode', attrs.preset_mode, attrs.preset_modes);
      if (features & 32) choice('swing_mode', '摆风', 'set_swing_mode', 'swing_mode', attrs.swing_mode, attrs.swing_modes);
      if (features & 512) choice('swing_horizontal_mode', '水平摆风', 'set_swing_horizontal_mode', 'swing_horizontal_mode',
        attrs.swing_horizontal_mode, attrs.swing_horizontal_modes);
      break;
    case 'humidifier':
      power();
      if (Number.isFinite(attrs.humidity) || Number.isFinite(attrs.target_humidity_step)) {
        number('humidity', '目标湿度', 'set_humidity', 'humidity', attrs.humidity,
          attrs.min_humidity, attrs.max_humidity, attrs.target_humidity_step ?? 1, '%');
      }
      if (features & 1) choice('mode', '运行模式', 'set_mode', 'mode', attrs.mode, attrs.available_modes);
      break;
    case 'cover':
      if (!windowCoverings.has(attrs.device_class)) break;
      if (features & 1) command('open', '打开', 'open_cover', ['opening', 'open']);
      if (features & 2) command('close', '关闭', 'close_cover', ['closing', 'closed']);
      if (features & 8) command('stop', '停止', 'stop_cover', ['open', 'closed']);
      if (features & 4) number('position', '开合位置', 'set_cover_position', 'position', attrs.current_position, 0, 100, 1, '%');
      break;
    case 'vacuum':
      if (features & 8192) command('start', '开始清扫', 'start', ['cleaning']);
      if (features & 4) command('pause', '暂停清扫', 'pause', ['paused']);
      if (features & 8) command('stop', '停止清扫', 'stop', ['idle', 'docked']);
      if (features & 16) command('dock', '返回基座', 'return_to_base', ['returning', 'docked']);
      break;
    case 'media_player':
      if (features & 128) command('turn_on', '开启', 'turn_on', ['on', 'idle', 'playing', 'paused']);
      if (features & 256) command('turn_off', '关闭', 'turn_off', ['off', 'standby']);
      if (features & 16384) command('play', '播放', 'media_play', ['playing']);
      if (features & 1) command('pause', '暂停', 'media_pause', ['paused']);
      if (features & 8) toggle('mute', '静音', 'volume_mute', 'is_volume_muted', attrs.is_volume_muted);
      if (features & 16) command('previous_track', '上一首', 'media_previous_track');
      if (features & 32) command('next_track', '下一首', 'media_next_track');
      if (features & 1024) {
        command('volume_down', '降低音量', 'volume_down');
        command('volume_up', '提高音量', 'volume_up');
      }
      if (features & 2048) choice('source', '输入源', 'select_source', 'source', attrs.source, attrs.source_list);
      if (features & 4096) command('stop', '停止播放', 'media_stop', ['idle', 'off']);
      if (features & 65536) choice('sound_mode', '播放模式', 'select_sound_mode', 'sound_mode', attrs.sound_mode, attrs.sound_mode_list);
      if (features & 4) {
        const volume = Number.isFinite(attrs.volume_level) ? Math.round(attrs.volume_level * 100) : null;
        number('volume', '音量', 'volume_set', 'volume_level', volume, 0, 100, 1, '%');
      }
      break;
    case 'number':
      number('value', '设定值', 'set_value', 'value', Number(state), attrs.min, attrs.max, attrs.step, attrs.unit_of_measurement);
      break;
    case 'select':
      choice('option', '选项', 'select_option', 'option', state, attrs.options);
      break;
  }
  return rows;
}

export function listControls(item) {
  return operations(item).map(row => row.control);
}

const roborockVacuumActions = {
  idle: ['start', 'dock'], docked: ['start'], paused: ['start', 'dock'], cleaning: ['pause', 'dock'],
};

export function listRoborockVacuumControls(item) {
  if (!item?.entity_id?.startsWith('vacuum.')) return [];
  const enabled = Object.hasOwn(roborockVacuumActions, item.state) ? roborockVacuumActions[item.state] : [];
  return listControls(item)
    .filter(operation => ['start', 'pause', 'dock'].includes(operation.key))
    .map(operation => ({...operation, enabled: enabled.includes(operation.key)}));
}

export function controlRequest(item, key, value) {
  const operation = operations(item).find(row => row.control.key === key);
  if (!operation) return null;
  const {control, argument, expectedStates} = operation;
  let {service} = operation;
  let argumentValue = value;
  switch (control.kind) {
    case 'power':
      if (typeof value !== 'boolean' || !(value ? control.canTurnOn : control.canTurnOff)) return null;
      service = value ? 'turn_on' : 'turn_off';
      break;
    case 'choice':
      if (!control.choices.includes(value)) return null;
      if (key === 'oscillation' || key === 'mute') argumentValue = value === 'on';
      break;
    case 'number': {
      if (!Number.isFinite(value) || value < control.min || value > control.max) return null;
      const steps = (value - control.min) / control.step;
      if (Math.abs(steps - Math.round(steps)) > 1e-6) return null;
      if (key === 'volume') argumentValue = value / 100;
      break;
    }
    case 'action':
      if (value !== undefined) return null;
      break;
  }
  return {
    domain: item.entity_id.split('.')[0], service,
    data: {entity_id: item.entity_id, ...(argument ? {[argument]: argumentValue} : {})},
    confirmed(observed) {
      if (!isAvailable(observed)) return false;
      if (expectedStates) return expectedStates.includes(observed.state);
      if (control.kind === 'action') {
        const before = item.attributes || {}, after = observed.attributes || {};
        if (key === 'volume_up') return Number.isFinite(before.volume_level) && after.volume_level > before.volume_level;
        if (key === 'volume_down') return Number.isFinite(before.volume_level) && after.volume_level < before.volume_level;
        if (key === 'previous_track' || key === 'next_track') {
          return ['media_content_id', 'media_title'].some(field => after[field] && after[field] !== before[field]);
        }
        return false;
      }
      const actual = listControls(observed).find(row => row.key === key)?.value;
      return typeof value === 'number'
        ? Number.isFinite(actual) && Math.abs(actual - value) <= (key === 'brightness' ? 1 : 1e-6)
        : actual === value;
    },
  };
}
