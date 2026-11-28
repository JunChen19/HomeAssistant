import {controlRequest, isAvailable, listControls} from './controls.mjs';

const sensors = {
  current_status: 'activity',
  sand_percent: 'litterLevel',
  sand_state: 'litterState',
  bin_state: 'binState',
  last_usage: 'lastUse',
  stay_time: 'stayTime',
};
const switches = {
  child_lock: '童锁',
  auto_clean: '自动清洁',
  auto_bury: '自动掩埋',
  auto_level: '自动平整',
  silent_mode: '静音模式',
  young_cat_mode: '幼猫模式',
};
const actions = {
  clean: {label: '立即清洁', observed: 'cleaning', question: '现在启动清洁？'},
  level: {label: '平整猫砂', observed: 'leveling', question: '现在平整猫砂？'},
};
const aliases = {
  device_status: 'current_status',
  cat_litter_level: 'sand_percent',
  cat_litter_state: 'sand_state',
  garbage_can_full: 'bin_full',
  automatic_cleaning: 'auto_clean',
  automatic_cover: 'auto_bury',
  automatic_leveling: 'auto_level',
};
const keys = [...Object.keys(sensors), ...Object.keys(switches), ...Object.keys(actions), ...Object.keys(aliases), 'bin_full']
  .sort((first, second) => second.length - first.length);
const domainOf = entry => entry.entity_id.split('.')[0];
const visible = entry => !entry.disabled_by && !entry.hidden_by && entry.entity_category !== 'diagnostic';

export function neakasaEntityKey(entry) {
  const key = entry.translation_key ||
    keys.find(key => entry.entity_id.endsWith('_' + key) || entry.entity_id.endsWith('.' + key));
  return Object.hasOwn(aliases, key) ? aliases[key] : key;
}

export function neakasaProfile(entries, states) {
  const profile = {};
  let hardware = false;
  for (const entry of entries.filter(visible)) {
    const domain = domainOf(entry);
    const state = states.get(entry.entity_id);
    const key = neakasaEntityKey(entry);
    if (domain === 'sensor' && Object.hasOwn(sensors, key)) {
      hardware = true;
      if (key === 'current_status') profile.activityEntity = entry.entity_id;
      if (isAvailable(state)) profile[sensors[key]] = state.state;
    }
    if (domain === 'binary_sensor' && key === 'bin_full') {
      hardware = true;
      if (['on', 'off'].includes(state?.state)) profile.binFull = state.state === 'on';
    }
  }
  return hardware ? profile : null;
}

export function neakasaCanMove(profile) {
  return profile?.activity === 'idle' &&
    profile.binFull !== true &&
    !['full', 'missing'].includes(profile.binState) &&
    (profile.binState === 'normal' || profile.binFull === false);
}

export function neakasaMotionEntries(entries) {
  return entries.filter(entry => {
    const domain = domainOf(entry), key = neakasaEntityKey(entry);
    return visible(entry) &&
      (domain === 'sensor' && ['current_status', 'bin_state'].includes(key) ||
       domain === 'binary_sensor' && key === 'bin_full');
  });
}

export function neakasaControls(entry, item, profile) {
  if (entry.platform !== 'neakasa' || !visible(entry) || !item || entry.entity_id !== item.entity_id) return null;
  const key = neakasaEntityKey(entry);
  const domain = domainOf(entry);
  if (domain === 'switch' && Object.hasOwn(switches, key)) {
    return {
      entity: entry.entity_id,
      name: switches[key],
      available: ['on', 'off'].includes(item.state),
      operations: listControls(item),
    };
  }
  if (domain === 'button' && Object.hasOwn(actions, key)) {
    const {label,question} = actions[key];
    return {
      entity: entry.entity_id,
      name: label,
      // Home Assistant buttons have an unknown state until their first press.
      available: typeof item.state === 'string' && item.state !== 'unavailable',
      operations: [{
        key, kind: 'action', label, enabled: neakasaCanMove(profile),
        confirm: '请确认猫砂盆内及周围没有宠物，集便仓已装好。' + question,
      }],
    };
  }
  return null;
}

export function neakasaControlRequest(entry, item, key, value, profile) {
  const group = neakasaControls(entry, item, profile);
  const operation = group?.operations.find(row => row.key === key);
  if (!group?.available || !operation || operation.enabled === false) return null;
  if (operation.kind === 'power') return controlRequest(item, key, value);
  if (value !== undefined) return null;
  return {
    domain: 'button',
    service: 'press',
    data: {entity_id: item.entity_id},
    confirmEntity: profile.activityEntity,
    confirmed: observed => observed?.state === actions[key].observed,
  };
}
