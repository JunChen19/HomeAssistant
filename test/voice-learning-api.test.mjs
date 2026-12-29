import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// Only the spawned server sees these transports. HA states, commands and cloud requests
// go to the test's HTTP fixture; discovery gets the corresponding registry inventory.
function installTestTransports() {
  const fetchRequest = globalThis.fetch;
  const fixture = process.env.VOICE_TEST_ORIGIN;
  globalThis.fetch = (url, init) => {
    const target = new URL(url);
    if (target.origin === 'https://api.deepseek.com') return fetchRequest(fixture + target.pathname, init);
    if (target.origin === fixture) return fetchRequest(url, init);
    throw new Error('Unexpected origin in voice test');
  };
  const registry = {
    'config_entries/get': [{entry_id:'x', domain:'xiaomi_home', state:'loaded'}],
    'config/area_registry/list': [],
    'config/device_registry/list': [{id:'plug', name:'测试插座', model:'chuangmi.plug.v3',
      config_entries:['x'], identifiers:[['xiaomi_home','demo-plug']]}],
    'config/entity_registry/list': [{id:'power', device_id:'plug', platform:'xiaomi_home', config_entry_id:'x', entity_id:'switch.demo_plug'}],
    'nesthub/xiaomi/inventory': {state:'ok', devices:[{id:'demo-plug', name:'测试插座', online:true}]},
    get_config: {unit_system:{temperature:'°C'}},
  };
  globalThis.WebSocket = class extends EventTarget {
    constructor() {super(); this.respond({type:'auth_required'});}
    respond(data) {queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', {data:JSON.stringify(data)})));}
    send(json) {
      const {id, type} = JSON.parse(json);
      this.respond(type === 'auth' ? {type:'auth_ok'} : {type:'result', id, success:Object.hasOwn(registry,type), result:registry[type]});
    }
    close() {}
  };
}

test('voice learning reuses confirmed commands and keeps review and vocabulary scoped to the account', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'nesthub-voice-learning-'));
  const password = 'voice-fixture-pass';
  const phrase = '让书桌上的东西通上电吧';
  const missing = '我想查这个插座本月的电费';
  const unclear = '帮我调调那个';
  const failed = '让工作台恢复供电';
  const invocations = [];
  let power = 'off', allowControl = true, serviceCalls = 0;
  const state = () => ({entity_id:'switch.demo_plug', state:power, attributes:{friendly_name:'测试插座'}});
  const fixture = createServer(async (req, res) => {
    function send(body, status = 200) {res.writeHead(status, {'Content-Type':'application/json'}); res.end(JSON.stringify(body));}
    if (req.url === '/api/states') return send([state()]);
    if (req.url === '/api/states/switch.demo_plug') return send(state());
    if (req.url === '/api/services/switch/turn_on') {
      serviceCalls++;
      if (!allowControl) return send({}, 403);
      power = 'on';
      return send([]);
    }
    if (req.url === '/models') return send({data:[{id:'deepseek-flash'}]});
    if (req.url !== '/chat/completions') return send({}, 404);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {messages} = JSON.parse(Buffer.concat(chunks));
    const text = messages.at(-1).content;
    invocations.push(text);
    const catalog = JSON.parse(messages[0].content.split('本次动作清单：').at(-1));
    const target = catalog.find(row => row.device === '测试插座' && row.action === '打开电源');
    let name, args;
    if (text === unclear) {name = 'clarify'; args = {question:'你想调整什么？'};}
    else if (text === missing) {name = 'report_unsupported'; args = {device:target.id, action:'查询电费'};}
    else if (text === phrase || text === failed) {name = 'select_action'; args = {id:target.id};}
    else return send({}, 400);
    send({choices:[{finish_reason:'tool_calls', message:{tool_calls:[{type:'function', function:{name, arguments:JSON.stringify(args)}}]}}]});
  });
  let child, base;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  t.after(async () => {
    await stop();
    fixture.closeAllConnections();
    if (fixture.listening) await new Promise(resolve => fixture.close(resolve));
    await rm(folder, {recursive:true, force:true});
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const origin = 'http://127.0.0.1:' + fixture.address().port;
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + installTestTransports.toString() + ')()');
  async function start(name) {
    child = spawn(process.execPath, ['--import', preload, fileURLToPath(new URL('../server.mjs', import.meta.url))], {
      env:{...process.env, NEST_HA_APP:'0', HUB_HOST:'127.0.0.1', PORT:'0', NEST_USER:name, NEST_PASSWORD:password,
        DATA_DIR:folder, POLL_MS:'60000', VOICE_TEST_ORIGIN:origin}, stdio:['ignore','pipe','pipe'],
    });
    const [line] = await Promise.race([once(child.stdout,'data'), once(child,'exit').then(() => {throw Error('Server exited before startup');})]);
    base = 'http://127.0.0.1:' + /listening on (\d+)/.exec(line.toString())[1] + '/api/';
    return (await api('login', '', {name,password})).token;
  }
  async function api(path, token, body, expected = 200) {
    const res = await fetch(base + path, {method:body === undefined ? 'GET' : 'POST',
      headers:{Authorization:'Bearer ' + token, 'Content-Type':'application/json'}, body:JSON.stringify(body)});
    const data = await res.json();
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(data));
    return data;
  }

  const owner = await start('owner');
  const mailTurn=(text,conversationId='mail',alternatives=[])=>api('voice/command',owner,{text,conversationId,alternatives});
  for(const [request,destination] of [['设置告警邮箱',{kind:'alert_email'}],['测试告警邮件',{kind:'alert_email',test:true}]]){
    const ask=await mailTurn(request);
    assert.deepEqual(ask.choices,['确认跳转','取消']);
    assert.equal(ask.navigate,undefined);
    assert.equal((await mailTurn('确认跳转','other')).navigate,undefined);
    assert.deepEqual((await mailTurn('确认跳转')).navigate,destination);
    assert.equal((await mailTurn('确认跳转')).navigate,undefined);
    for(const [text,alternatives] of [['取消',[]],['确认跳转',['不要打开']]]){
      await mailTurn(request);
      assert.equal((await mailTurn(text,'mail',alternatives)).navigate,undefined);
      assert.equal((await mailTurn('确认跳转')).navigate,undefined);
    }
  }
  await api('bridge', owner, {url:origin, token:'fixture-ha'});
  const home = await api('sync', owner, {});
  const plug = home.devices.find(device => device.name === '测试插座');
  assert.ok(plug);
  await api('voice/settings', owner, {devices:[plug.id], apiKey:'fixture-voice-key'});
  const say = (text, expected) => api('voice/command', owner, {text}, expected);
  const confirm = (expected) => api('voice/command', owner, {text:'确认执行',followUp:true}, expected);
  const memory = () => api('voice/learning', owner);
  for(const text of ['邮箱改成 demo@example.org','我的邮箱是什么','关闭邮件提醒','试发一封告警邮件']){
    const result=await say(text);
    assert.equal(result.navigate,undefined);
    assert.doesNotMatch(JSON.stringify(result),/demo@example/);
  }
  assert.deepEqual((await memory()).learned, []);
  const {words}=await api('voice/vocabulary',owner);
  for(const text of ['设置告警邮箱','试发一封告警邮件','测试告警邮件'])assert.ok(words.includes(text));
  for(const text of ['晚上八点打开测试插座','不打开测试插座','今天七点打开测试插座']){
    assert.match((await say(text)).reply,/没有执行/);
  }
  assert.equal(invocations.length,0);
  assert.equal(serviceCalls,0);
  assert.equal((await say(phrase)).followUp,true);
  assert.equal(serviceCalls,0);
  await confirm();
  assert.equal((await memory()).learned[0].phrase, phrase);
  assert.equal(serviceCalls, 1);
  power = 'off';
  assert.equal((await say(phrase)).followUp,true);
  assert.equal(serviceCalls,1);
  await confirm();
  assert.equal(serviceCalls, 2);
  assert.deepEqual(invocations, [phrase]);
  assert.equal((await memory()).learned[0].uses, 2);
  assert.ok((await api('voice/vocabulary', owner)).words.includes('打开电源'));

  assert.equal((await say(unclear)).followUp, true);
  allowControl = false;
  assert.equal((await say(failed)).followUp,true);
  await confirm(502);
  const callsBeforeFeedback = serviceCalls;
  await say(missing);
  await say(missing);
  const saved = await memory();
  assert.equal(saved.learned.length, 1);
  assert.equal(saved.unsupported.length, 1);
  const [report] = saved.unsupported;
  assert.deepEqual([report.phrase, report.device, report.action, report.count, report.status],
    [missing, '测试插座', '查询电费', 2, 'pending']);
  assert.ok(report.lastSeen > 0);
  const review = {id:report.id, status:'native_supported'};
  const reviewed = await api('voice/unsupported/status', owner, review);
  assert.equal(reviewed.unsupported[0].status, review.status);
  assert.equal(serviceCalls, callsBeforeFeedback);
  const requestsBeforeRevocation = invocations.length;
  await api('voice/settings', owner, {devices:[]});
  await say(phrase);
  assert.equal(serviceCalls, callsBeforeFeedback);
  assert.equal(invocations.length, requestsBeforeRevocation);
  assert.ok(!(await api('voice/vocabulary', owner)).words.includes('测试插座'));

  await stop();
  const other = await start('guest');
  assert.deepEqual((await api('voice/learning', other)).learned, []);
  assert.deepEqual((await api('voice/learning', other)).unsupported, []);
  assert.ok(!(await api('voice/vocabulary', other)).words.includes('打开电源'));
  await api('voice/learning/remove', other, {id:saved.learned[0].id}, 404);
  await api('voice/unsupported/status', other, review, 404);
  assert.equal((await memory()).unsupported[0].status, 'native_supported');
  await api('voice/learning/remove', owner, {id:saved.learned[0].id});
  assert.deepEqual((await memory()).learned, []);
});
