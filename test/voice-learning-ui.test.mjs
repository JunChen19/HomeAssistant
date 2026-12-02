import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {createContext, runInContext} from 'node:vm';

const source = readFileSync(new URL('../public/voice-learning.js', import.meta.url), 'utf8');

test('CSV preserves Chinese, embedded quotes and line breaks and neutralizes spreadsheet formulas', () => {
  const context = createContext({rows:[{
    phrase:'  =示例("词",1)', device:'@设备', action:'加餐,一份\r\n测试', count:1, lastSeen:6500, status:'pending',
  }], when: t => new Date(t).toISOString()});
  const result = runInContext(source + '\nvoiceReviewCsv(rows)', context);
  assert.ok(result.startsWith('\uFEFF'));
  assert.ok(result.includes(`"'  =示例(""词"",1)","'@设备","加餐,一份\r\n测试","1","1970-01-01T00:00:06.500Z","待确认"\r\n`));
});

test('the settings panel loads records, saves review status, exports reviewed rows and forgets a rule', async () => {
  let html, answer = false, downloaded = '';
  const calls = [], events = {}, fieldset = {};
  let headingFocused = false, headingScrolled = false;
  const heading = {focus() { headingFocused = true; }, scrollIntoView() { headingScrolled = true; }};
  const panel = {
    isConnected:true, dataset:{openVoiceReview:'true'}, set innerHTML(value) { html = value; },
    querySelector:key => key === '#voice-review-heading' ? heading : fieldset,
    addEventListener:(name, fn) => { events[name] = fn; },
  };
  const records = {
    learned:[{id:2, phrase:'喂猫', device:'测试喂食器', action:'出一份', uses:3}],
    unsupported:[{id:3, phrase:'看看猫', device:'测试摄像机', action:'回放', count:4, lastSeen:6500, status:'pending'}],
  };
  const context = createContext({
    panel, confirm:() => answer, esc:x => String(x ?? ''), when:t => new Date(t).toISOString(),
    native:{saveVoiceReviewCsv:csv => { downloaded = csv; }},
    async api(path, body) {
      calls.push({path, body:body && JSON.parse(JSON.stringify(body))});
      if (path === 'voice/unsupported/status') records.unsupported[0].status = body.status;
      if (path === 'voice/learning/remove') records.learned = [];
      return structuredClone(records);
    },
  });
  runInContext(source + '\ninitVoiceLearning(panel)', context);
  await setImmediate();
  assert.deepEqual(calls, [{path:'voice/learning', body:undefined}]);
  assert.ok(headingFocused && headingScrolled);
  assert.equal(panel.dataset.openVoiceReview, undefined);
  assert.match(html, /喂猫/);
  for (const status of ['native_unsupported', 'native_supported', 'pending']) {
    events.change({target:{closest:() => ({dataset:{reviewStatus:'3'}, value:status})}});
    await setImmediate();
    assert.deepEqual(calls.at(-1), {path:'voice/unsupported/status', body:{id:3, status}});
    assert.ok(html.includes('value="' + status + '" selected'));
  }
  const click = (name, dataset) => events.click({target:{closest:() => ({hasAttribute:k => k === name, dataset})}});
  click('data-export-review', {});
  assert.ok(downloaded.includes('看看猫'));
  click('data-forget-rule', {forgetRule:'2'});
  assert.match(html, /喂猫/);
  assert.equal(calls.length, 4);
  answer = true;
  click('data-forget-rule', {forgetRule:'2'});
  await setImmediate();
  assert.deepEqual(calls.at(-1), {path:'voice/learning/remove', body:{id:2}});
  assert.doesNotMatch(html, /喂猫/);
});
