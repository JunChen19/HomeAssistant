import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createVoiceLearning,currentVoiceTarget,unsupportedDevice,voiceScope} from '../voice-learning.mjs';

const fan = {id: 3, source: 'xiaomi_home', sourceKey: 'example-fan', name: '风扇', area: '客厅', aliases: ['风扇','客厅风扇']};
const power = {id: 'a1', device: fan, action: '打开电源', handle: {entity: 'fan.example', key: 'power', fixed: true}, option: {}};
const speed = {id: 'a2', device: fan, action: '设置风速', handle: {entity: 'fan.example', key: 'speed'},
  option: {value: {kind: 'number', min: 0, max: 100, step: 0.5}}};
const choices = [power, speed], scope = voiceScope(choices);

function open(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1),(2);');
  return createVoiceLearning(db);
}

test('a learned transcript resolves the stable authorized target, with no voice similarity guesses', t => {
  const memory = open(t);
  const phrase = '让风善转起来';
  memory.remember(1, phrase, power, undefined, scope);
  const reordered = [speed, {...power, id: 'a27'}];
  assert.equal(voiceScope(reordered), scope);
  const recalled = memory.recall(1, phrase + '！', reordered, scope);
  assert.equal(recalled.targetId, 'a27');
  assert.equal(recalled.value, undefined);
  assert.equal(memory.recall(2, phrase, reordered, scope), null);
  assert.equal(memory.recall(1, '不要' + phrase, reordered, scope), null);
  assert.equal(memory.recall(1, '让风散转起来', reordered, scope), null);
  const another = {...power, device: {...fan, id: 8}, id:'a28'};
  for (const updated of [[speed], [...reordered, another], [{...power, device:{...fan, sourceKey:'replacement'}}, speed]]) {
    assert.equal(memory.recall(1, phrase, updated, voiceScope(updated)), null);
  }
  assert.equal(currentVoiceTarget(power, [another]), null);
  memory.used(1, recalled.learnedId);
  assert.equal(memory.list(1).learned[0].uses, 2);
  assert.equal(memory.remove(2, recalled.learnedId), false);
  const words=memory.vocabulary(1,[fan],choices,scope).words;
  for(const word of ['风扇','客厅风扇','打开电源','有点热','确认'])assert.ok(words.includes(word));
  assert.deepEqual(memory.vocabulary(1,[],[],voiceScope([])).words, []);
  assert.equal(memory.remove(1, recalled.learnedId), true);
  assert.equal(memory.recall(1, phrase, choices, scope), null);
});

test('learn validated absolute values; never replay a relative request as a fixed absolute value', t => {
  const memory = open(t);
  for (const phrase of ['风速调高两档','再来一点风','如果热了就开到百分之二十六','把风速改成刚才的一半','我想用 1 5 档','我想要百分之二十二的风']) {
    memory.remember(1, phrase, speed, 26, scope);
    assert.equal(memory.recall(1, phrase, choices, scope), null, phrase);
  }
  const phrase = '风力给我百分之二十六点五';
  memory.remember(1, phrase, speed, 26.5, scope);
  assert.equal(memory.recall(1, phrase, choices, scope).value, 26.5);
  assert.equal(memory.list(1).learned[0].action,'设置风速 26.5');
  const limited = {...speed, option: {value:{kind:'number',min:0,max:20,step:1}}};
  assert.equal(memory.recall(1, phrase, [power,limited], scope), null);
});

test('a confirmed absolute power action for comfort, adjustments and toggles is not learned', t => {
  const memory = open(t);
  for (const phrase of ['冷','我冷','有点热','我觉得屋里好闷','温度调高点','风开大一点','切换开关','反过来']) {
    memory.remember(1,phrase,power,undefined,scope);
    assert.equal(memory.recall(1,phrase,choices,scope),null,phrase);
  }
  memory.remember(1,'能不能帮我让风扇转起来',power,undefined,scope);
  assert.equal(memory.list(1).learned.length,1);
});

test('unsupported functionality groups by account, device and action while preserving manual decisions', t => {
  const memory = open(t);
  memory.report(1,'让风扇转圈',fan,'旋转一圈');
  const row = memory.list(1).unsupported[0];
  assert.equal(row.status,'pending');
  assert.equal(memory.setStatus(2,row.id,'native_supported'),false);
  assert.throws(()=>memory.setStatus(1,row.id,'invalid'));
  assert.equal(memory.setStatus(1,row.id,'native_supported'),true);
  memory.report(1,'风扇转一圈',fan,'旋转一圈');
  const entries = memory.list(1).unsupported;
  assert.equal(entries.length,1);
  assert.equal(entries[0].phrase,'风扇转一圈');
  assert.equal(entries[0].status,'native_supported');
  assert.equal(entries[0].count,2);
  assert.ok(entries[0].lastSeen>=row.lastSeen);
  memory.report(1,'让风扇转圈',{...fan,id:4},'旋转一圈');
  assert.equal(memory.list(1).unsupported.length,2);
  assert.deepEqual(memory.list(2).unsupported,[]);
});

test('unsupported reports about identically named devices require a unique location from the user', () => {
  const bedroom = {...power, id:'a12', device:{...fan,id:4,area:'卧室'}};
  const devices = [...choices, bedroom];
  const report = {targetId:'a12', device:'风扇'};
  assert.equal(unsupportedDevice(report,devices,['风扇转圈']),null);
  assert.equal(unsupportedDevice(report,devices,['客厅的风扇转圈']),null);
  assert.equal(unsupportedDevice(report,devices,['去找客厅和卧室的风扇']),null);
  assert.equal(unsupportedDevice(report,devices,['风扇转圈','卧室的']),bedroom.device);
});
