'use strict';

function airxStatus({activity,action,metrics}) {
 const detached=metrics?.some(row=>row.label==='机头'&&row.value==='已分离')??false;
 const warning=detached?'机头已分离':metrics?.some(row=>row.label==='水位'&&row.value==='缺水')?'缺水':'';
 const working=activity==='on'&&action==='humidifying'&&!warning;
 const state=activity==='off'?'已关闭':working?'正在加湿':activity==='on'?
   (action==='idle'?'待机':'已开启'):'状态未知';
 return {state,warning,working,detached};
}

globalThis.deviceSummary = (() => {
 const minute = 60000;
 const normalize = value => String(value ?? '').trim().toLowerCase().replace(/[-\s]+/g, '_');
 const lookup = (labels, state) => Object.hasOwn(labels, state) ? labels[state] : '';
 const number = value => !['string','number'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
 const percent = value => {
   const n = number(value?.value ?? value);
   return n !== null && n >= 0 && n <= 100 ? n : null;
 };
 const measured = reading => reading && number(reading.value) !== null ? [reading.value, reading.unit].filter(Boolean).join(' ') : '';
 const time = value => typeof value === 'number' ? value : Date.parse(value);
 const fresh = (value, now, minutes) => now - time(value) >= 0 && now - time(value) < minutes * minute;
 const noFault = new Set(['', 'none', 'no_error', 'no_fault', 'normal', 'ok', 'off', 'false', '0',
   'unknown', 'unavailable', 'null', 'n/a', '无故障', '正常', '无异常', '无']);
 const fault = value => !noFault.has(normalize(value));
 function remaining(reading, label = '剩余') {
   const value = number(reading?.value);
   const factor = {s:1/60,min:1,h:60,d:1440,'分钟':1,'小时':60}[reading?.unit || 'min'];
   return value > 0 && factor ? `${label} ${Math.ceil(value * factor)} 分钟` : '';
 }

 function roborock(profile, now) {
   const activity = normalize(profile.activity);
   const errors = {door_lock_error:'门锁异常',drain_error:'排水异常',refill_error:'进水异常',
     temperature_error:'温度异常',main_brush_jammed:'主刷卡住',side_brush_jammed:'边刷卡住',robot_trapped:'扫地机被困'};
   const warning = fault(profile.fault) ? lookup(errors,normalize(profile.fault)) || '设备故障' :
     activity === 'error' ? '设备故障' : fault(profile.dockFault) ? '基座异常' : '';
   if (profile.kind === 'washer') {
     if (['done','cloth_ready'].includes(activity)) {
       const completed = profile.completedAt ?? profile.history?.rows?.find(row => row.result === 'completed')?.endedAt;
       return {parts:[fresh(completed, now, 30) ? '洗护已完成' : '待机'], warning};
     }
     if (activity === 'under_delay_start') return {parts:['等待预约启动', remaining(profile.countdown,'距离启动')], warning};
     const running = lookup({
       washing:'洗衣中', rinsing:'漂洗中', spinning:'脱水中', drying:'烘干中', soaking:'浸泡中',
       weighing:'称重中', cooling:'冷却中', aftercare:'护理中', in_care:'护理中', steam_caring:'蒸汽护理中',
       descaling:'除垢中', pre_heating:'预热中', waiting_for_aftercare:'等待护理',
       waiting_for_drying:'等待烘干', pre_heat_complete:'预热完成',
     }, activity);
     const state = running || lookup({standby:'待机',idle:'待机',off:'已关机',paused:'已暂停',updating:'更新中'},activity);
     return {parts:[state, (running || activity === 'paused') && remaining(profile.remaining)], working:!!running || activity === 'paused', warning};
   }
   if (profile.kind === 'dock') {
     const drying = remaining(profile.mopDryingTime);
     const cleaning = lookup({washing_the_mop:'回洗拖布中',emptying_the_bin:'集尘中',dust_collecting:'集尘中'},normalize(profile.status));
     return {parts:cleaning ? [cleaning] : drying ? ['拖布烘干中',drying] : [], working:!!(drying || cleaning), warning};
   }
   const detail = normalize(profile.status);
   const phases = {cleaning:'清理中',segment_cleaning:'分区清扫中',zone_cleaning:'区域清扫中',zoned_cleaning:'区域清扫中',spot_cleaning:'定点清扫中',
     mapping:'建图中',segment_mopping:'分区拖地中',robot_status_mopping:'拖地中',mopping:'拖地中',
     returning:'回充中',returning_home:'回充中',back_to_dock:'回充中',going_to_wash_the_mop:'返回基座洗拖布',
     washing_the_mop:'回洗拖布中',emptying_the_bin:'集尘中',dust_collecting:'集尘中',cleaning_mop:'回洗拖布中'};
   phases.back_to_dock_washing_duster = phases.going_to_wash_the_mop;
   const specific = ['going_to_wash_the_mop','back_to_dock_washing_duster','washing_the_mop','emptying_the_bin',
     'dust_collecting','cleaning_mop','mapping','segment_mopping','robot_status_mopping','zoned_cleaning','segment_cleaning'];
   const phase = specific.includes(detail) ? detail : lookup(phases,activity) ? activity : detail;
   const running = activity === 'paused' ? '' : lookup(phases,phase);
   const charge = lookup({charging:'充电中',charging_complete:'已充满',charge_complete:'已充满',charging_done:'已充满'},detail);
   const state = running || (['docked','charging','idle',''].includes(activity) && charge) ||
     lookup({charging:'充电中',docked:'在基座',idle:'待机',paused:'已暂停'},activity);
   const progress = percent(profile.progress);
   const showProgress = (running && !/回充|基座|回洗|集尘/.test(running) || activity === 'paused') && progress !== null;
   return {parts:[state, showProgress && `已完成 ${progress}%`],
     working:!!running || activity === 'paused', battery:percent(profile.battery),
     warning:warning || (detail === 'charging_problem' ? '充电异常' : '')};
 }

 function neakasa(profile) {
   const activity = normalize(profile.activity);
   const litter = percent(profile.litterLevel);
   const trouble = lookup({side_bin_locking_panels_missing:'侧板未安装',cleaning_interrupted:'清洁中断',error:'设备故障'},activity);
   const warning = profile.binFull || profile.binState === 'full' ? '集便仓已满' :
     profile.binState === 'missing' ? '集便仓未安装' : trouble || (profile.litterState === 'insufficient' ? '猫砂不足' : '');
   const running = lookup({cleaning:'清洁中',leveling:'平整猫砂中',flipover:'翻转中',burying:'掩埋中',
     cat_present:'检测到宠物',using:'宠物使用中'},activity);
   const low = warning || (litter !== null && litter <= 60 ? '猫砂不足' : '');
   return {parts:[running || (!low && lookup({idle:'待机',paused:'已暂停'},activity)), litter !== null && (low ? `剩余 ${litter}%` : `猫砂 ${litter}%`)],
     working:!!running, warning:low, severe:!!trouble || !!warning && warning !== '猫砂不足'};
 }

 function nextFeeding(profile, now) {
   if (profile.plan?.enabled === false) return '';
   const upcoming = profile.timeline?.upcoming?.find(row => row.at > now && row.status !== 'skipped' &&
     row.nativeStatus !== 'cancelled' && !['queued','sent','applied'].includes(row.skip));
   const next = profile.timeline ? null : profile.next;
   const at = upcoming?.at ?? (next && /^\d{4}-\d{2}-\d{2}$/.test(next.at) ?
     Date.parse(`${next.at}T${String(next.hour).padStart(2,'0')}:${String(next.minute).padStart(2,'0')}:00+08:00`) : NaN);
   if (!(at > now)) return '';
   const date = new Date(at + 8 * 60 * minute).toISOString();
   const today = new Date(now + 8 * 60 * minute).toISOString().slice(0,10);
   return '下次喂食 ' + (date.startsWith(today) ? '' : date.slice(5,10) + ' ') + date.slice(11,16);
 }

 function petkit(profile, now) {
   if (profile.stale) return {parts:['状态未知'], tone:'muted'};
   const warning = fault(profile.fault) ? '设备故障' : '';
   if (profile.kind === 'feeder') {
     const feeding = profile.feeding === true;
     const eating = profile.eating === true;
     const low = (profile.hoppers || []).flatMap((row,i) => row.low === true ? [i+1] : []);
     const shortage = low.length > 1 ? '两仓缺粮' : low.length ? low[0]+' 号粮仓缺粮' : '';
     const failed = profile.timeline?.past?.status === 'failed' ? '上次出粮失败' : '';
     const power = lookup({on_battery:'备用电池供电',on_battery_low:'备用电池供电'},profile.power);
     return {parts:[feeding ? '正在出粮' : eating ? '正在进食' : '', power || nextFeeding(profile,now)],
       working:feeding || eating, battery:percent(profile.battery), warning:warning || failed || shortage, severe:!!(warning || failed)};
   }
   const pump = profile.pump;
   const low = profile.waterLow === true ? '缺水' : profile.filterLow === true ? '请更换滤芯' : '';
   return {parts:[profile.drinking === true ? '饮水中' : profile.running === false ? '已关闭' : pump === true ? '供水中' : pump === false ? '待机' : ''],
     battery:percent(profile.battery), warning:warning || low, severe:!!warning, working:profile.drinking === true};
 }

 function airx(profile) {
   const {state,warning,working,detached}=airxStatus(profile);
   const humidity=percent(profile.metrics?.find(row=>row.label==='当前湿度'));
   return {parts:[state,humidity!==null&&'湿度 '+humidity+'%'],warning,working,severe:detached};
 }

 function xiaomi(device, now) {
   const profile = device.xiaomi;
   const activity = normalize(profile.activity);
   const metric = label => profile.metrics?.find(row => row.label === label);
   const voice = label => profile.voiceReadings?.find(row => row.label === label)?.value;
   const battery = percent(metric('电量'));
   const base = {parts:[], battery, warning:fault(voice('故障')) ? '设备故障' : ''};
   if (profile.infrared || device.controls?.some(group => group.remote) || /miir\.tv\.ir01/i.test(device.model || '')) {
     return {...base, parts:['红外遥控，状态不回传'], tone:'muted'};
   }
   if (['camera','doorbell'].includes(profile.kind)) {
     const events = {doorbell:'有人按铃',doorbell_pressed:'有人按铃',ring:'有人按铃',motion:'检测到移动',
       motion_detected:'检测到移动',person:'检测到人员',person_detected:'检测到人员'};
     const eventLabel = row => {
       const label = [row.event,row.label].join(' ');
       if (/未检测|无人|no_motion/i.test(label)) return '';
       if (/按铃|门铃响/.test(label)) return '有人按铃';
       if (/有人停留/.test(label)) return '有人停留';
       if (/有人经过/.test(label)) return '有人经过';
       if (/宠物出现|检测到宠物/.test(label)) return '检测到宠物';
       if (/有人出现|人形|人员/.test(label)) return '检测到人员';
       return lookup(events,normalize(row.event)) || (/画面变动|检测到移动/.test(label) ? '检测到移动' : '');
     };
     const event = profile.events?.find(row => fresh(row.time,now,5) && eventLabel(row));
     const age = event && Math.floor((now-time(event.time))/minute);
     const recent = event && (age ? age+' 分钟前' : '刚刚') + eventLabel(event);
     const state = lookup({recording:'录像中',streaming:'传输中',off:'已关闭',on:'已开启'},activity);
     return {...base, warning:base.warning || profile.storageWarning,
       parts:[state === '已关闭' ? state : recent || (profile.charging ? '充电中' : state)],
       working:['recording','streaming'].includes(activity)};
   }
   if (['heater','dryer'].includes(profile.kind)) {
     const operation = voice('工作状态');
     const idle = ['idle','standby','off','空闲','待机','已关闭'].includes(normalize(operation));
     const activeMode = lookup({heat:'制热模式',cool:'制冷模式',dry:'除湿模式',fan_only:'送风模式',
       heat_cool:'冷暖自动',auto:'自动模式',heat_pump:'热泵模式'},activity);
     const state = activity === 'off' ? '已关闭' : idle ? (activeMode ? activeMode+' · 待机' : '待机') :
       lookup({busy:'运行中',running:'运行中',working:'运行中',delay:'延时中',heating:'加热中',cooling:'制冷中',drying:'除湿中',fan:'送风中'},normalize(operation)) ||
       (/^([一-龥]+)$/.test(operation) ? operation : activity === 'on' ? '已开启' : activeMode);
     const working = activity !== 'off' && !idle && (['正在制热','正在制冷','正在除湿','正在送风','运行中','busy','working','running','heating','cooling','drying','fan'].includes(normalize(operation)) ||
       !operation && (activity === 'on' || !!activeMode));
     const current = measured(metric(profile.kind === 'heater' ? '当前温度' : '当前湿度'));
     const target = measured(metric(profile.kind === 'heater' ? '目标温度' : '目标湿度'));
     return {...base, parts:[state, target && `设定 ${target}`, current && `当前 ${current}`], working};
   }
   if (profile.kind === 'plug') {
     const power = measured(metric('当前功率'));
     return {...base, parts:[lookup({on:'已开启',off:'已关闭'},activity),power && `功率 ${power}`]};
   }
   if (profile.kind === 'fan') {
     const speed = measured(metric('风速'));
     return {...base, parts:[activity === 'on' ? '风扇运行中' : activity === 'off' ? '已关闭' : '',
       activity === 'on' && speed && `风速 ${speed}`], working:activity === 'on'};
   }
   if (profile.kind === 'speaker' || profile.kind === 'tv') {
     const title = metric('当前播放')?.value;
     return {...base, parts:[lookup({playing:'播放中',paused:'已暂停',idle:'待机',standby:'待机',off:'已关闭',on:'已开启'},activity),
       activity === 'playing' && (measured(metric('音量')) ? '音量 '+measured(metric('音量')) : title)], working:activity === 'playing'};
   }
   return {...base, parts:[lookup({on:'已开启',off:'已关闭',idle:'待机',cleaning:'清扫中',returning:'回充中',docked:'在基座'},activity)],
     working:['cleaning','returning'].includes(activity)};
 }

 return function deviceSummary(device, rules = [], now = Date.now()) {
   const infrared = device.xiaomi?.infrared || device.controls?.some(group => group.remote) ||
     /miir\.tv\.ir01/i.test(device.model || '');
   if (device.status !== 'online') {
     const text = lookup({offline:'离线',inventory:infrared ? '红外遥控，状态不回传' : '已发现 · 暂无状态'},device.status) || (infrared ? '红外遥控，状态不回传' : '状态未知');
     return {text,tone:'muted',working:false,attention:false};
   }
   const detail = device.roborock ? roborock(device.roborock,now) : device.neakasa ? neakasa(device.neakasa) :
     device.petkit ? petkit(device.petkit,now) : device.airx ? airx(device.airx) : device.xiaomi ? xiaomi(device,now) : {parts:[]};
   const activeRules = rules.filter(row => row.active && row.available);
   const rule = activeRules.find(row => !row.battery) || activeRules[0];
   const level = detail.tone === 'muted' ? null : detail.battery ?? percent(device.batteryLevel) ?? percent(rules.find(row=>row.available && row.battery)?.battery.value);
   const warning = rule && !rule.battery && detail.severe === false ? rule.label : detail.warning || rule?.label;
   const working = Boolean(detail.working);
   const attention = Boolean(warning);
   const severe = Boolean(rule && !rule.battery) || Boolean(detail.warning && (detail.severe ?? true));
   const readings = detail.parts.filter(Boolean);
   if (!warning && !readings.length) readings.push('在线');
   const battery = level !== null && (device.petkit?.kind === 'feeder' && !readings.includes('备用电池供电') ? '备用电池 ' : '电量 ') + level + '%';
   const parts = [warning, ...readings, battery].filter(Boolean);
   if (rule?.battery && !working && battery) parts.splice(1,0,battery);
   return {
     text:[...new Set(parts)].slice(0, 2).join('，') || '在线',
     tone:attention ? severe ? 'error' : 'warn' : working ? 'run' : detail.tone || 'ok',
     working,attention,
   };
 };
})();
