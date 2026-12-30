import {createHash} from 'node:crypto';
import {voiceValue} from './voice.mjs';

// Keep numbers, units, word order and negations. A misheard phrase can be learned
// verbatim without guessing that other similar-sounding requests mean the same thing.
function phraseKey(text) {
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
    .replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, '$1').replace(/[。！!]+$/u, '');
}

export function restrictedVoiceRequest(text) {
  return /不要|不许|不用|别[再给帮把开关动调启停扫]|(?:明|后)天|以后|如果|假如|预约|定时|等到|之后/.test(phraseKey(text));
}

function reusable(text, target, provided) {
  const phrase = phraseKey(text);
  if (restrictedVoiceRequest(phrase) || /然后|并且|同时|顺便|刚才|上次|照旧|照常|刚刚|再来|另外|那个就行|还是它|[这那]里|(?:打开|关闭|调节)它/.test(phrase)) return false;
  if (!target.handle.read && stateDependent(phrase)) return false;
  // An absolute setpoint selected in response to a relative request must never
  // become a fixed setpoint for the next time the state has changed.
  if (typeof provided === 'number' && !explicitNumber(phrase, provided)) return false;
  if (target.handle.read) return true;
  if (/了吗|有没有|是不是|能否查|是否|多少|几点/.test(phrase)) return false;
  return !/[吗么呢?？]/.test(phrase) || /能不能|可不可以|能否|能帮|能给|可以帮|麻烦|能把/.test(phrase);
}

function stateDependent(phrase) {
  // A comfort goal, toggle or adjustment may require a different action next time,
  // even when the chosen HA action happens to have no numeric argument.
  return /^(?:冷|热|暗|亮|闷|吵|干|潮)(?:了|啊|呀)?$/.test(phrase) ||
    /(?:我|感觉|觉得|有点|有些|太|好|真|很|屋里|房间里)(?:有点|有些|觉得|感觉|很|太|好)?[冷热闷亮暗吵潮湿干]/.test(phrase) ||
    /[高低大小冷热快慢亮暗强弱暖凉](?:点|些|一点|一些|一点儿|一档|一度)|调[高低大小]|反过来|倒过来|反转|换[一另][种个档]|切换(?:一下|开关|电源|状态|模式)?$|切换开关/.test(phrase);
}

function explicitNumber(phrase, value) {
  if (/比|再|一些|当前|现在的|[高低大小冷热快慢亮暗强弱升降加减][一半两点些\d零三四五六七八九十]/.test(phrase)) return false;
  // Compare the actual requested number, including decimal setpoints and ordinary
  // Chinese numbers. Values produced by context-dependent conversions are skipped.
  const numerals = phrase.replaceAll('百分之', '').replace(/负(?=\d)/g,'-')
    .match(/-?\d+(?:\.\d+)?|负?[零〇一二两三四五六七八九十百]+(?:点[零〇一二两三四五六七八九]+)?/gu) ?? [];
  if (numerals.length !== 1) return false;
  const [word] = numerals;
  if (/^-?\d/.test(word)) return Number(word) === value;
  const digit = '零一二三四五六七八九';
  const [whole, fraction] = word.replace(/^负/, '').replaceAll('两', '二').replaceAll('〇', '零').split('点');
  const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(whole);
  const integer = tens ? (tens[1] ? digit.indexOf(tens[1]) : 1) * 10 + (tens[2] ? digit.indexOf(tens[2]) : 0)
    : whole === '一百' ? 100 : whole.length === 1 ? digit.indexOf(whole) : NaN;
  if (!(integer >= 0)) return false;
  const decimal = fraction ? '.' + [...fraction].map(char => digit.indexOf(char)).join('') : '';
  return Number((word.startsWith('负') ? '-' : '') + integer + decimal) === value;
}

export function targetIdentity({device, handle}) {
  return JSON.stringify([device.id, device.source, device.sourceKey ?? null, handle.entity ?? null, handle.key ?? null,
    handle.fixed ?? null, handle.read ?? null]);
}

// A short request may implicitly refer to the only device of its type. Invalidate
// its learned interpretation if the authorized inventory or naming changes.
export function voiceScope(targets) {
  const options = targets.map(target => JSON.stringify([targetIdentity(target), target.device.name,
    target.device.area ?? '', [...(target.device.aliases || [])].sort(), target.option.value ?? null,
    ...(target.device.customAliases?.length?[[...target.device.customAliases].sort()]:[])]));
  return createHash('sha256').update(JSON.stringify(options.sort())).digest('hex');
}

export function currentVoiceTarget(target, targets) {
  const wanted = targetIdentity(target);
  const matches = targets.filter(candidate => targetIdentity(candidate) === wanted);
  return matches.length === 1 ? matches[0] : null;
}

export function unsupportedDevice({targetId,device}, targets, userPhrases) {
  const selected = targets.find(target => target.id === targetId)?.device;
  if (!selected || selected.name !== device) return null;
  const named = new Map(targets.filter(target => target.device.name === device).map(target => [target.device.id, target.device]));
  if (named.size === 1) return selected;
  for (const phrase of [...userPhrases].reverse()) {
    const matches = [...named.values()].filter(item => item.area && phraseKey(phrase).includes(phraseKey(item.area)));
    if (matches.length) return matches.length === 1 && matches[0].id === selected.id ? selected : null;
  }
  return null;
}

export function createVoiceLearning(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS voice_learned (
    id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL REFERENCES users, phrase TEXT NOT NULL,
    normalized TEXT NOT NULL, target TEXT NOT NULL, argument TEXT NOT NULL, scope TEXT NOT NULL,
    device TEXT NOT NULL, action TEXT NOT NULL, uses INTEGER NOT NULL, UNIQUE(uid,normalized)
  );
  CREATE TABLE IF NOT EXISTS voice_unsupported (
    id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL REFERENCES users, deviceId INTEGER NOT NULL,
    normalized TEXT NOT NULL, device TEXT NOT NULL, action TEXT NOT NULL, phrase TEXT NOT NULL,
    count INTEGER NOT NULL, lastSeen INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','native_supported','native_unsupported')),
    UNIQUE(uid,deviceId,normalized)
  );`);
  const validStatuses = new Set(['pending', 'native_supported', 'native_unsupported']);
  function resolve(row, targets, scope) {
    if (!row || row.scope !== scope) return null;
    const matches = targets.filter(target => targetIdentity(target) === row.target);
    if (matches.length !== 1) return null;
    const value = JSON.parse(row.argument) ?? undefined;
    if (!voiceValue(matches[0], value).valid || !reusable(row.phrase, matches[0], value)) return null;
    return {targetId: matches[0].id, ...(value === undefined ? {} : {value}), learnedId: row.id};
  }
  return {
    recall(uid, phrase, targets, scope) {
      const row = db.prepare('SELECT * FROM voice_learned WHERE uid=? AND normalized=?').get(uid, phraseKey(phrase));
      return resolve(row, targets, scope);
    },
    remember(uid, phrase, target, value, scope) {
      if (!reusable(phrase, target, value) || !voiceValue(target, value).valid) return;
      const argument = JSON.stringify(value ?? null);
      const action = value === undefined ? target.action : target.action + ' ' + value;
      db.prepare(`INSERT INTO voice_learned(uid,phrase,normalized,target,argument,scope,device,action,uses)
        VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(uid,normalized) DO UPDATE SET
        phrase=excluded.phrase, target=excluded.target, argument=excluded.argument, scope=excluded.scope,
        device=excluded.device, action=excluded.action,
        uses=CASE WHEN target=excluded.target AND argument=excluded.argument THEN uses+1 ELSE 1 END`)
        .run(uid, phrase, phraseKey(phrase), targetIdentity(target), argument, scope, target.device.name, action);
    },
    used(uid, id) {
      db.prepare('UPDATE voice_learned SET uses=uses+1 WHERE uid=? AND id=?').run(uid, id);
    },
    report(uid, phrase, device, action) {
      db.prepare(`INSERT INTO voice_unsupported(uid,deviceId,normalized,device,action,phrase,count,lastSeen)
        VALUES(?,?,?,?,?,?,1,?) ON CONFLICT(uid,deviceId,normalized) DO UPDATE SET
        device=excluded.device, phrase=excluded.phrase, count=count+1, lastSeen=excluded.lastSeen`)
        .run(uid, device.id, phraseKey(action), device.name, action, phrase, Date.now());
    },
    list(uid) {
      return {
        learned: db.prepare('SELECT id,phrase,device,action,uses FROM voice_learned WHERE uid=? ORDER BY id DESC').all(uid),
        unsupported: db.prepare(`SELECT id,phrase,device,action,count,lastSeen,status FROM voice_unsupported
          WHERE uid=? ORDER BY lastSeen DESC,id DESC`).all(uid),
      };
    },
    vocabulary(uid, devices, targets, scope) {
      const words = new Set();
      function add(word) {
        if (typeof word !== 'string') return;
        const cleaned = word.normalize('NFKC').trim();
        if (words.size < 256 && cleaned.length >= 2 && cleaned.length <= 24 &&
            /^[\p{L}\p{N} ·-]+$/u.test(cleaned)) words.add(cleaned);
      }
      for (const device of devices) if(device.customAliases?.length)add(device.name);
      if(devices.length){
        for(const word of ['打开全屋布局','查看全屋设备','编辑布局','看看缅因猫','暂停猫咪动画','继续猫咪动画','猫咪动画暂停了吗','全屋设备状态','设置告警邮箱','修改收件邮箱','试发一封告警邮件','测试告警邮件','关闭邮件提醒','确认跳转'])add(word);
      }
      if(devices.some(d=>d.aliases?.includes('取暖器'))){
        for(const word of ['取暖器','取暖器调到','把取暖器调到','取暖器温度','打开取暖器','关闭取暖器'])add(word);
      }
      if(devices.some(d=>d.petkit?.kind==='feeder')){
        for(const word of ['加餐','给小猫加餐','喂猫','猫粮','出粮','一号仓','二号仓','两仓各一份','下一顿','停止出粮'])add(word);
      }
      if(devices.some(d=>d.petkit?.kind==='feeder'&&d.petkit.camera)){
        for(const word of ['看实时视频','重试直播','重试喂食机实时视频'])add(word);
      }
      for (const device of devices) {
        add(device.name);
        for (const alias of device.aliases) add(alias);
      }
      if (devices.length) for (const word of ['有点热','有点冷','屋里有点潮','有点吵','宠物设备状态','家里都还好吗','室内温湿度',
        '再低一点','再高一点','确认','取消','滤芯剩余','垃圾仓满了','猫砂余量','下一餐','洗完了吗']) add(word);
      const byIdentity = new Map(targets.map(target => [targetIdentity(target), target]));
      for (const row of db.prepare('SELECT DISTINCT target FROM voice_learned WHERE uid=? AND scope=?').all(uid, scope)) {
        const target = byIdentity.get(row.target);
        if (target) add(target.action);
      }
      return {words: [...words]};
    },
    remove(uid, id) {
      return db.prepare('DELETE FROM voice_learned WHERE uid=? AND id=?').run(uid, id).changes === 1;
    },
    setStatus(uid, id, status) {
      if (!validStatuses.has(status)) throw Object.assign(new Error('请选择有效的原生功能核实状态。'), {status: 400});
      return db.prepare('UPDATE voice_unsupported SET status=? WHERE uid=? AND id=?').run(status, uid, id).changes === 1;
    },
  };
}
