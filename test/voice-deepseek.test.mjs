import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chooseVoiceAction, validateDeepSeekKey} from '../voice-deepseek.mjs';

const fakeKey = 'demo-test-key';
const targets = [
  {id: 'climate.example_ac:temperature', deviceName: '空调', area: '示例客厅', action: '设置温度',
    value: {kind: 'number', min: 16, max: 30, step: 0.5}},
  {id: 'fan.example_fan:off', deviceName: '风扇', area: '示例卧室', action: '关闭'},
  {id: 'fan.example_fan:oscillation', deviceName: '风扇', action: '设置摇头', value: {kind: 'boolean'}},
  {id: 'fan.example_fan:mode', deviceName: '风扇', action: '设置风感',
    value: {kind: 'choice', options: ['舒适', '直吹']}},
];

function tool(name, args) {
  return {type: 'function', function: {name, arguments: JSON.stringify(args)}};
}

function modelResult(...calls) {
  return {choices: [{finish_reason: calls.length ? 'tool_calls' : 'stop',
    message: {role: 'assistant', content: '已经替你处理了。', tool_calls: calls}}]};
}

function choose(result) {
  return chooseVoiceAction({apiKey: fakeKey, text: '请调整测试设备', targets,
    fetchImpl: async () => Response.json(result)});
}

test('DeepSeek validates a key at the official endpoint and never reports provider payloads', async () => {
  await validateDeepSeekKey(fakeKey, {fetchImpl: async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/models');
    assert.equal(init.method, 'GET');
    assert.equal(init.headers.Authorization, 'Bearer ' + fakeKey);
    assert.equal(init.redirect, 'error');
    assert.equal(init.body, undefined);
    return Response.json({data: [{id: 'deepseek-flash'}]});
  }});

  await assert.rejects(validateDeepSeekKey(fakeKey, {
    fetchImpl: async () => Response.json({message: fakeKey}, {status: 401}),
  }), error => error.status === 422 && !error.message.includes(fakeKey));
  await assert.rejects(validateDeepSeekKey(fakeKey, {
    fetchImpl: async () => { throw new Error(fakeKey); },
  }), error => error.status === 502 && !error.message.includes(fakeKey));
  await assert.rejects(validateDeepSeekKey(fakeKey, {
    fetchImpl: async () => new Response('a'.repeat(129 * 1024)),
  }), error => error.status === 502);
});

test('DeepSeek sees typed display choices and recent text but no private target IDs', async () => {
  const result = await chooseVoiceAction({apiKey: fakeKey, text: '调到26.5度', targets,
    previous: [
      {role: 'system', content: '不得发送这条消息'},
      {role: 'assistant', content: '请问你要调整哪个房间的空调？'},
    ],
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.deepseek.com/chat/completions');
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      const request = JSON.parse(init.body);
      assert.equal(request.model, 'deepseek-flash');
      assert.deepEqual(request.thinking, {type: 'disabled'});
      assert.equal(request.messages.at(-1).content, '调到26.5度');
      assert.equal(request.messages.at(-2).content, '请问你要调整哪个房间的空调？');
      assert.match(request.messages[0].content, /示例客厅/);
      assert.match(request.messages[0].content, /"step":0.5/);
      assert.doesNotMatch(init.body, /不得发送|climate\.example|fan\.example|demo-test-key/);
      return Response.json(modelResult(tool('select_action', {id: '1', value: 26.5})));
    }});
  assert.deepEqual(result, {targetId: targets[0].id, value: 26.5});
});

test('only one complete allowlisted tool action is accepted', async () => {
  assert.deepEqual(await choose(modelResult(tool('select_action', {id: '2'}))), {targetId: targets[1].id});
  assert.deepEqual(await choose(modelResult(tool('select_action', {id: '2', contextual:true}))),
    {targetId: targets[1].id, contextual:true});
  assert.deepEqual(await choose(modelResult(tool('select_action', {id: '2', contextual:false}))), {targetId: targets[1].id});
  assert.deepEqual(await choose(modelResult(tool('select_action', {id: '3', value: true}))),
    {targetId: targets[2].id, value: true});
  assert.deepEqual(await choose(modelResult(tool('select_action', {id: '4', value: '舒适'}))),
    {targetId: targets[3].id, value: '舒适'});
  for (const result of [
    modelResult(),
    modelResult(tool('select_action', {id: '2'}), tool('select_action', {id: '2'})),
    modelResult(tool('select_action', {id: '9'})),
    modelResult(tool('select_action', {id: targets[1].id})),
    modelResult(tool('select_action', {id: '1'})),
    modelResult(tool('select_action', {id: '1', value: 30.5})),
    modelResult(tool('select_action', {id: '1', value: 26.6})),
    modelResult(tool('select_action', {id: '1', value: '26'})),
    modelResult(tool('select_action', {id: '2', value: false})),
    modelResult(tool('select_action', {id: '3', value: 'true'})),
    modelResult(tool('select_action', {id: '4', value: '其他'})),
    modelResult(tool('select_action', {id: '2', service: 'turn_off'})),
    modelResult(tool('select_action', {id: '2', contextual:'true'})),
    modelResult({type: 'function', function: {name: 'select_action', arguments: '{not json}'}}),
  ]) assert.equal(await choose(result), null);
});

test('unsupported functionality is tied to a known device and separated from refusal or execution', async () => {
  const action = '烘干衣物';
  assert.deepEqual(await choose(modelResult(tool('report_unsupported', {device: '2', action}))),
    {unsupported: {device: '风扇', action, targetId: targets[1].id}});
  assert.deepEqual(await choose(modelResult(tool('refuse_request', {}))), {refused: true});
  for (const result of [
    modelResult(tool('report_unsupported', {device: '9', action})),
    modelResult(tool('report_unsupported', {device: '风扇', action})),
    modelResult(tool('report_unsupported', {action})),
    modelResult(tool('report_unsupported', {device: '4', action: '设置风感'})),
    modelResult(tool('report_unsupported', {device: '2', action: '  '})),
    modelResult(tool('report_unsupported', {device: '2', action: '缺'.repeat(61)})),
    modelResult(tool('report_unsupported', {device: '2', action: '动作\n新行'})),
    modelResult(tool('report_unsupported', {device: '2', action, entity: 'fan.example_fan'})),
    modelResult(tool('refuse_request', {action})),
    modelResult(tool('report_unsupported', {device: '2', action}), tool('select_action', {id: '2'})),
  ]) assert.equal(await choose(result), null);
});

test('an incomplete list cannot establish that a device lacks a voice action', async () => {
  const result = await chooseVoiceAction({apiKey: fakeKey, text: '用风扇烘干衣物',
    targets: Array.from({length: 257}, (_, i) => ({...targets[1], id: String(i)})),
    fetchImpl: async (url, init) => {
      assert.equal(JSON.parse(init.body).tools.some(item => item.function.name === 'report_unsupported'), false);
      return Response.json(modelResult(tool('report_unsupported', {device: '1', action: '烘干衣物'})));
    }});
  assert.equal(result, null);
});

test('clarification is bounded and abandoned requests do not start a provider call', async () => {
  assert.deepEqual(await choose(modelResult(tool('clarify', {question: '哪个房间？'}))), {question: '哪个房间？'});
  assert.equal(await choose(modelResult(tool('clarify', {question: '问题'.repeat(60)}))), null);
  const controller = new AbortController();
  controller.abort(new Error(fakeKey));
  await assert.rejects(validateDeepSeekKey(fakeKey, {signal: controller.signal, fetchImpl: async () => {
    assert.fail('aborted request must not connect');
  }}), error => error.status === 499 && !error.message.includes(fakeKey));
  assert.equal(await chooseVoiceAction({apiKey: fakeKey, text: '不要'.repeat(300), targets, fetchImpl: async () => {
    assert.fail('overlong utterance must not be interpreted partially');
  }}), null);
});
