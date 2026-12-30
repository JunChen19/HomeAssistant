import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext, runInContext} from 'node:vm';

const source = readFileSync(new URL('../public/voice-conversation.js', import.meta.url), 'utf8');

function themeConversation() {
  const calls = [], writes = [], spoken = [];
  let mode = 'day';
  const context = createContext({
    window:{}, crypto:webcrypto,
    NestTheme:{get:()=>mode, set(value){writes.push(value); mode=value;}},
    nativeVoice:true, native:{voiceSpeak(text){spoken.push(text);}},
    api(path, body){calls.push(body); return {reply:'请选择设备。', followUp:true, choices:['设备一']};},
    refreshVisible(){throw Error('本地切换不应刷新设备');},
  });
  const run = script => runInContext(script, context);
  run(source);
  run(`
    voiceConversation={id:voiceId(), turns:[], draft:'', followUp:false};
    voicePage={querySelector(){return {};}};
    renderVoiceConversation=showVoiceCaptureStatus=syncVoiceComposer=()=>{};
  `);
  const send = async (text, alternatives=[]) => {
    await context.sendVoiceTurn(text, alternatives);
    return run('voiceConversation.turns.at(-1).reply');
  };
  return {calls,writes,spoken,run,context,send};
}

test('typed and recognized theme requests read back the client mode without contacting the server', async()=>{
  const {calls,writes,spoken,run,context,send}=themeConversation();
  assert.match(await send('现在是什么界面模式？'), /白天模式/);
  run("voiceConversation.capture='recognizing'; finishVoiceRecognition('栖家，切换到夜间模式。', ['开启深色模式'])");
  assert.match(spoken.at(-1), /夜间模式/);
  assert.match(await send('栖家现在是什么模式'), /夜间模式/);
  assert.match(await send('切换到白天模式'), /白天模式/);
  assert.deepEqual(writes,['night','day']);
  context.NestTheme.set=()=> 'night';
  assert.match(await send('切换到夜间模式'), /未能切换.*白天模式/);
  delete context.NestTheme;
  assert.match(await send('切换到夜间模式'), /暂不支持/);
  assert.deepEqual(calls,[]);
});

test('theme commands reject ambiguous input, isolate pending confirmations and preserve device mode requests', async()=>{
  const {calls,writes,run,send}=themeConversation();
  for (const phrase of ['不要切换到夜间模式','明天再切换到夜间模式','切换到夜间模式然后关闭插座','夜间模式']) {
    assert.match(await send(phrase), /可以问/);
  }
  for (const alternative of ['切换到白天模式','别切换到夜间模式','打开空调夜间模式']) {
    assert.match(await send('切换到夜间模式',[alternative]), /未切换/);
  }
  assert.deepEqual(writes,[]);
  assert.deepEqual(calls,[]);
  await send('空调切换到夜间模式');
  assert.equal(calls[0].text,'空调切换到夜间模式');
  assert.equal(run('voiceConversation.followUp'),true);
  await send('切换到日间模式');
  await send('确认');
  assert.equal(calls[1].followUp,false);
  assert.notEqual(calls[1].conversationId,calls[0].conversationId);
  assert.deepEqual(writes,['day']);
  assert.match(await send('操作手册'), /什么界面模式.*白天模式.*夜间模式/);
  assert.equal(run('voiceConversation.turns.at(-1).choices[0]'),'设备一');
});

test('pending requests are sent once, then reuse their conversation ID and follow-up state', async () => {
  const calls = [];
  let respond;
  const context = createContext({
    window:{},
    crypto:webcrypto,
    async api(path, body) {
      calls.push({path, body:JSON.parse(JSON.stringify(body))});
      return new Promise(resolve => { respond = resolve; });
    },
    refreshVisible() {},
  });
  const run = script => runInContext(script, context);
  run(source);
  run("voiceConversation = {id:voiceId(), turns:[], draft:'', followUp:false}");
  const first = run("sendVoiceTurn('演示空条', ['演示空调', '演示空调', '演示空条'])");
  await run("sendVoiceTurn('演示空条')");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, 'voice/command');
  assert.deepEqual(calls[0].body.alternatives, ['演示空调']);
  respond({reply:'哪一台？', correctedText:'演示空调', followUp:true, choices:['客厅空调']});
  await first;
  assert.equal(run('voiceConversation.turns[0].text'), '演示空条');
  assert.equal(run('voiceConversation.turns[0].correctedText'), '演示空调');

  const next = run("sendVoiceTurn('客厅空调')");
  assert.equal(calls[1].body.followUp, true);
  assert.equal(calls[1].body.conversationId, calls[0].body.conversationId);
  assert.notEqual(calls[1].body.requestId, calls[0].body.requestId);
  respond({reply:'已回读确认。'});
  await next;
});

test('swiping cancels a recognition result deferred until the finger lifts', () => {
  const events = {};
  const button = {
    addEventListener(event, callback) { events[event] = callback; },
    setPointerCapture() {},
  };
  let requests = 0;
  let cancels = 0;
  const context = createContext({
    window:{},
    nativeVoice:true,
    native:{voiceCancel() { cancels++; }},
    button,
    api() { requests++; },
  });
  runInContext(source + `
    voicePage = true;
    voiceConversation = {capture:'recording'};
    syncVoiceComposer = () => {};
    showVoiceCaptureStatus = () => {};
    bindVoiceMic(button);
  `, context);
  events.pointerdown({isPrimary:true, button:0, pointerId:1, clientY:160});
  runInContext("finishVoiceRecognition('演示空调', [])", context);
  events.pointerup({pointerId:1, clientY:80});
  assert.equal(cancels, 1);
  assert.equal(requests, 0);
  assert.equal(runInContext('deferredVoiceResult', context), undefined);
});

test('the mobile voice destination opens Petkit only for the current foreground conversation', async() => {
  let opened=0;
  const context=createContext({
    window:{},
    document:{hidden:false},
    native:{openPetkitApp(){opened++;}},
  });
  const run=script=>runInContext(script,context);
  run(source);
  run('voicePage={};voiceConversation={};');
  await run("openVoiceDestination({kind:'petkit_app'},voiceConversation,{})");
  await run("document.hidden=true;openVoiceDestination({kind:'petkit_app'},voiceConversation,voicePage)");
  assert.equal(opened,0);
  await run("document.hidden=false;openVoiceDestination({kind:'petkit_app'},voiceConversation,voicePage)");
  assert.equal(opened,1);
});

test('layout navigation only opens a confirmed view for the active foreground conversation', async()=>{
  const calls=[];
  const context=createContext({
    window:{},document:{hidden:false},
    openHomeLayout(editing){calls.push(editing);},
  });
  const run=script=>runInContext(script,context);
  run(source);
  run('cancelVoiceCapture=()=>{};voicePage={close(){},remove(){}};voiceConversation={};');
  await run("openVoiceDestination({kind:'home_layout'},voiceConversation,{})");
  await run("openVoiceDestination({kind:'home_layout_edit'},{},voicePage)");
  await run("openVoiceDestination({kind:'home_layout_save'},voiceConversation,voicePage)");
  await run("document.hidden=true;openVoiceDestination({kind:'home_layout_edit'},voiceConversation,voicePage)");
  assert.deepEqual(calls,[]);
  await run("document.hidden=false;openVoiceDestination({kind:'home_layout'},voiceConversation,voicePage)");
  assert.equal(run('voicePage'),undefined);
  await run("voicePage={close(){},remove(){}};openVoiceDestination({kind:'home_layout_edit'},voiceConversation,voicePage)");
  assert.equal(run('voicePage'),undefined);
  assert.deepEqual(calls,[false,true]);
});

test('email addresses in the command or recognition alternatives stay out of voice history and requests',async()=>{
  const calls=[];
  const context=createContext({
    window:{},crypto:webcrypto,
    api(path,payload){calls.push(payload);return {reply:'请在设置页填写。'};},
    refreshVisible(){},
  });
  const run=script=>runInContext(script,context);
  run(source);
  run("voiceConversation={id:voiceId(),turns:[],draft:'',followUp:false}");
  await run("sendVoiceTurn('邮箱改为 demo@example.org')");
  await run("sendVoiceTurn('修改收件邮箱',['邮箱改为 demo＠example.org'])");
  assert.equal(calls.length,2);
  for(const payload of calls){
    assert.equal(payload.text,'邮箱地址已隐藏');
    assert.equal(payload.alternatives,undefined);
  }
  assert.doesNotMatch(run('JSON.stringify(voiceConversation.turns)'),/demo|example\.org/);
});

test('email page navigation only focuses the form for the active foreground conversation',async()=>{
  const calls=[];
  const context=createContext({
    window:{},document:{hidden:false},tab:'总览',detail:4,
    draw(){calls.push('draw');},focusAlertEmail(test){calls.push(test?'focusTest':'focus');},
  });
  const run=script=>runInContext(script,context);
  run(source);
  run('cancelVoiceCapture=()=>{};voicePage={close(){},remove(){}};voiceConversation={};');
  await run("openVoiceDestination({kind:'alert_email'},voiceConversation,{})");
  await run("openVoiceDestination({kind:'alert_email'},{},voicePage)");
  await run("document.hidden=true;openVoiceDestination({kind:'alert_email'},voiceConversation,voicePage)");
  await run("openVoiceDestination({kind:'alert_email',test:true},voiceConversation,voicePage)");
  assert.deepEqual(calls,[]);
  await run("document.hidden=false;openVoiceDestination({kind:'alert_email'},voiceConversation,voicePage)");
  assert.equal(run('voicePage'),undefined);
  assert.equal(context.tab,'设置');
  assert.equal(context.detail,0);
  assert.deepEqual(calls,['draw','focus']);
  await run("voicePage={close(){},remove(){}};openVoiceDestination({kind:'alert_email',test:true},voiceConversation,voicePage)");
  assert.deepEqual(calls,['draw','focus','draw','focusTest']);
});

test('cat motion stays local, reports actual state and drops stale confirmations', async()=>{
  const {calls,run,context,send}=themeConversation();
  let state='running';
  context.homeLayout={catMotion(action){
    if(action==='pause')state='paused';
    if(action==='resume')state='running';
    return state;
  }};
  await send('看看缅因猫');
  assert.match(await send('暂停猫咪动画',['暂停缅因猫动画']),/已暂停/);
  assert.match(await send('猫咪动画暂停了吗？'),/已暂停/);
  assert.match(await send('继续猫咪动画',['不要继续猫咪动画']),/未改变/);
  assert.equal(state,'paused');
  assert.match(await send('请继续猫咪动画'),/正在播放/);
  assert.equal(run('voiceConversation.followUp'),false);
  assert.equal(calls.length,1);
  await send('确认');
  assert.notEqual(calls[0].conversationId,calls[1].conversationId);
  context.homeLayout.catMotion=()=> 'editing';
  assert.match(await send('继续猫咪动画'),/编辑布局/);
  context.homeLayout.catMotion=()=> 'reduced';
  assert.match(await send('继续猫咪动画'),/静止/);
  delete context.homeLayout;
  assert.match(await send('暂停猫咪动画'),/无法显示/);
  await send('看看猫咪');
  assert.equal(calls.at(-1).text,'看看猫咪');
  assert.match(await send('操作手册'),/暂停猫咪动画.*继续猫咪动画/);
});
