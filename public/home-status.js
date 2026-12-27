'use strict';

// The scene and the normal list share the same activity, alarm and battery
// semantics. Only add readings that aren't already in the short summary.
globalThis.homeStatus = (() => {
 const products = {
   'zhimi-heater-ma6':'heater1', 'xiaomi-heater-ma3':'heater2', 'xiaomi-heater-ma8':'heater3',
   'xiaomi-airc-h39h00':'ac', 'xiaomi-tv-remote':'tv', 'xiaomi-c700':'camera', 'xiaomi-doorbell-4':'doorbell',
   'xiaomi-plug-3':'plug', 'xiaomi-speaker-pro':'speaker', 'xiaomi-tower-fan-2':'fan', 'xiaomi-dehumidifier-13l':'dryer',
   'petkit-d4sh':'feeder', 'petkit-d4sh-2':'feeder', 'petkit-max':'fountain', 'petkit-max-2':'fountain',
   'neakasa-m1-plus':'litter', 'roborock-p20-pro':'vacuum', 'roborock-p20-pro-dock':'dock', 'roborock-z1':'washer',
 };
 const kinds = new Set(Object.values(products));
 function model(device,product) {
   if (Object.hasOwn(products,product)) return products[product];
   const kind = device.roborock?.kind || device.petkit?.kind || (device.neakasa && 'litter') || device.xiaomi?.kind;
   if (kind === 'heater') {
     if (/airc\.|aircondition|空调/i.test([device.modelId,device.model].join(' '))) return 'ac';
     return 'heater1';
   }
   return kinds.has(kind) ? kind : 'generic';
 }

 const numeric = v => (typeof v === 'string' && v.trim() !== '' || typeof v === 'number') && Number.isFinite(Number(v));
 const level = v => numeric(v) && v >= 0 && v <= 100;
 const count = v => numeric(v) && Number.isInteger(Number(v)) && v >= 0;
 const measure = (label,r) => numeric(r?.value) && [label,r.value,r.unit].filter(v=>v!==undefined && v!=='').join(' ');
 const compact = text => String(text).replace(/，/g,' · ').replace(/\s+%/g,'%');
 const label = (dict,key) => Object.hasOwn(dict,key) && dict[key];
 function when(value,now) {
   const at = typeof value === 'string' ? Date.parse(value) : value;
   if (!Number.isFinite(at) || at <= 0 || at > now) return '';
   const minutes = Math.floor((now-at)/60000);
   return !minutes ? '刚刚' : minutes < 60 ? minutes+' 分钟前' : minutes < 1440 ?
     Math.floor(minutes/60)+' 小时前' : Math.floor(minutes/1440)+' 天前';
 }

 function petkit(p) {
   if (p.kind === 'feeder') {
     const both = p.hoppers?.length === 2;
     const normal = both && p.hoppers.every(h=>h.low === false);
     const total = both && p.hoppers.every(h=>count(h.total)) && p.hoppers.reduce((n,h)=>n+Number(h.total),0);
     return [normal && '两仓粮量正常',count(total) && '今日已出粮 '+total+' 份',
       count(p.dispenses) && '今日出粮 '+p.dispenses+' 次',level(p.bowl) && '食盆余粮 '+p.bowl+'%',
       p.plan?.enabled === false && '喂食计划已关闭'];
   }
   if (p.kind === 'fountain') return [p.waterLow === false && '水量正常',
     count(p.drinkCount) && '今日饮水 '+p.drinkCount+' 次',
     count(p.filterDays) ? '滤芯剩 '+p.filterDays+' 天' : level(p.filter) && '滤芯剩 '+p.filter+'%'];
   return [];
 }

 function litter(p,now) {
   const last = when(p.lastUse,now);
   const bin = p.binFull === true ? '已满' : label({normal:'正常',full:'已满',missing:'未安装'},p.binState) ||
     (p.binFull === false && '未满');
   const sand = !level(p.litterLevel) && label({moderate:'适中',sufficient:'充足',overfilled:'过量'},p.litterState);
   return [bin && '集便仓'+bin, last && '最近使用 '+last, sand && '猫砂'+sand,
     count(p.stayTime) && '停留 '+p.stayTime+' 秒'];
 }

 const decimal = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1,useGrouping:false});
 function rockMeasure(name,reading,consumable=false) {
   if (!numeric(reading?.value)) return '';
   const value=Number(reading.value);
   if (value<0) return consumable ? name+'已到期' : '';
   const amount=value>0 && value<0.05 ? '不足 0.1' : ' '+decimal.format(value || 0);
   return [name+(consumable?'剩余':'')+amount,reading.unit].filter(Boolean).join(' ');
 }

 function rock(p) {
   if (p.kind === 'washer') {
     const program = label({mixing:'混合洗',standard:'标准',quick:'快洗',cotton_linen:'棉麻',wool:'羊毛',silk:'丝绸',
       bedding:'床品',rinse_and_spin:'漂洗＋脱水',down:'羽绒',baby_care:'婴童',gentle:'轻柔',deep_self_clean:'筒自洁'},p.program);
     const mode = label({drain:'排水',dry:'烘干',heavy:'强力洗',pre_wash:'预洗',rinse_spin:'漂洗＋脱水',
       spin:'脱水',treatment:'护理',wash:'洗涤',wash_and_dry:'洗涤＋烘干'},p.mode);
     return [program, mode, numeric(p.temperature) && '水温 '+decimal.format(p.temperature)+' °C'];
   }
   if (p.kind === 'dock') return [p.activity === 'docked' && '扫地机在基座',
     rockMeasure('基座滤网',p.strainer,true),rockMeasure('清洁刷',p.cleaningBrush,true)];
   const cleaning = ['cleaning','paused'].includes(p.activity);
   return [cleaning && p.currentRoom && '所在房间 '+p.currentRoom,cleaning && rockMeasure('已清扫',p.area),
     level(p.battery?.value) && '电量 '+decimal.format(p.battery.value)+'%',
     cleaning && rockMeasure('用时',p.duration),rockMeasure('主刷',p.brush,true),rockMeasure('滤网',p.filter,true)];
 }

 // In Xiaomi Home the first switch may be a light or a lock. Reuse the
 // identified outlet and the unambiguous watt meter from the detail page.
 function plug(device) {
   const p = device.xiaomi;
   const group = p.plug.switch && device.controls?.find(g=>g.entity === p.plug.switch && g.available);
   const power = group?.operations?.find(o=>o.kind==='power')?.value;
   const watts = p.plugUsage?.currentPowerW ?? p.plug.powerW;
   const metrics = (p.metrics || []).filter(r=>r.label!=='当前功率');
   if (numeric(watts) && watts >= 0) metrics.push({label:'当前功率',value:String(watts),unit:'W'});
   return {...device,xiaomi:{...p,metrics,activity:power === true ? 'on' : power === false ? 'off' : ''}};
 }

 function xiaomi(p,now) {
   const metric = key => p.metrics?.find(r=>r.label===key);
   if (p.kind === 'plug') {
     const usage = p.plugUsage;
     const kWh = usage?.todayEnergyKWh;
     return [p.plug && !p.activity && '供电状态未知', numeric(kWh) && kWh >= 0 &&
       '今日用电'+(usage.energySources?.today==='estimated'?'约 ':' ')+Number(kWh).toFixed(2)+' 度'];
   }
   if (p.kind === 'speaker' || p.kind === 'tv') return [measure('音量',metric('音量')),
     p.activity === 'playing' && metric('当前播放')?.value];
   if (p.kind === 'camera' || p.kind === 'doorbell') {
     const latest = p.events?.find(e=>when(e.time,now) && (p.kind==='camera' ||
       /^(?:doorbell|doorbell_pressed|ring)$/i.test(e.event) || /按铃|门铃响/.test(e.label)));
     const recent = latest && when(latest.time,now);
     return [label({on:'已开启',off:'已关闭',recording:'录像中',streaming:'传输中'},p.activity),
       recent && now-latest.time>=300000 && (p.kind==='camera'?'最近事件 ':'最近按铃 ')+recent,
       p.charging === true && '充电中'];
   }
   const labels = p.kind === 'dryer' ? ['当前湿度','当前温度','当前功率'] : ['当前温度','当前湿度','当前功率'];
   return labels.map(key=>measure(key,metric(key)));
 }

 return function homeStatus(device,rules=[],now=Date.now()) {
   const product = deviceThumbnail(device).match(/^products\/(.+)\.jpg$/)?.[1];
   const kind = model(device,product);
   const placeable = !device.hidden && device.service !== 'cloud_session';
   const offline = device.status === 'offline';
   const remote = device.xiaomi?.infrared || device.controls?.some(g=>g.remote) || product==='xiaomi-tv-remote';
   const online = device.status === 'online' && !remote && !device.petkit?.stale;
   const view = online && device.xiaomi?.plug ? plug(device) : device;
   const state = deviceSummary(view,rules,now);
   let summary = remote && !offline ? '红外遥控 · 状态不回传' : compact(state.text);
   if (view.roborock) summary=summary.replace(/(电量 |已完成 )(\d+\.\d+)%/g,(_,name,value)=>name+decimal.format(value)+'%');
   const extras = !online ? [] : view.petkit ? petkit(view.petkit) : view.neakasa ? litter(view.neakasa,now) :
     view.roborock ? rock(view.roborock) : view.xiaomi ? xiaomi(view.xiaomi,now) : [];
   const details = extras.filter(Boolean).map(compact).filter(part=>!summary.includes(part) &&
     !summary.includes(part.replace(/^当前(?:温度|湿度) /,'当前 ')));
   const detail = [...new Set(details)].slice(0,2).join(' · ');
   return {kind,summary,detail,working:online && state.working,online,offline,placeable};
 };
})();
