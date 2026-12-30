'use strict';

const VoiceRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const localWebRecognition = typeof VoiceRecognition?.available === 'function' &&
  'processLocally' in VoiceRecognition.prototype;
let voiceConversation, voicePage, voiceGesture, webVoiceCapture, deferredVoiceResult;

function voiceId() {
  // randomUUID is restricted to secure contexts, while local HAOS may use HTTP.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function showVoiceControls(show) {
  voiceControls.hidden = !show;
  app.classList.toggle('has-voice-controls', show);
}

function openVoiceConversation() {
  if (voicePage) return;
  voiceConversation ||= {id:voiceId(), turns:[], draft:'', followUp:false, pending:false};
  const dialog = document.createElement('dialog');
  dialog.className = 'voice-conversation';
  dialog.setAttribute('aria-labelledby', 'voice-conversation-title');
  dialog.innerHTML = '<div class="conversation-heading"><button type="button" data-conversation-back>返回</button>' +
    '<h2 id="voice-conversation-title">语音助手</h2><button type="button" data-conversation-new>新对话</button></div>' +
    '<div class="conversation-log" role="log" aria-label="对话记录"></div>' +
    '<div class="conversation-composer"><p role="status" data-capture-status hidden></p>' +
    '<form class="conversation-form"><input aria-label="输入指令" placeholder="输入指令" maxlength="240" autocomplete="off" required>' +
    '<button type="submit" class="primary">发送</button></form>' +
    '<div class="conversation-voice"><button type="button" class="voice-mic" data-conversation-mic aria-label="开始说话"><img src="assets/microphone.svg" alt=""></button>' +
    '<small data-capture-hint>点击说话</small></div></div>';
  voicePage = dialog;
  const input = dialog.querySelector('input');
  input.value = voiceConversation.draft;
  input.addEventListener('input', () => { voiceConversation.draft = input.value; });
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeVoiceConversation(); });
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    event.stopPropagation();
    void sendVoiceTurn(input.value);
  });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-guide')) return void sendVoiceTurn('操作手册');
    if (button.hasAttribute('data-conversation-back')) return closeVoiceConversation();
    if (button.hasAttribute('data-conversation-new')) {
      if (voiceConversation.pending) return;
      cancelVoiceCapture();
      voiceConversation = {id:voiceId(), turns:[], draft:'', followUp:false, pending:false};
      input.value = '';
      return renderVoiceConversation();
    }
    const turn = voiceConversation.turns[Number(button.dataset.turn)];
    if (!turn || voiceConversation.pending || voiceConversation.capture) return;
    if (button.hasAttribute('data-example')) {
      input.value = turn.examples[Number(button.dataset.example)];
      voiceConversation.draft = input.value;
      input.focus();
      return showVoiceCaptureStatus('已填入示例，请核对后发送。');
    }
    if (button.hasAttribute('data-voice-edit')) {
      input.value = turn.correctedText || turn.text;
      voiceConversation.draft = input.value;
      input.focus();
      input.select();
      return showVoiceCaptureStatus('修改后点击发送，将作为一条新指令。');
    }
    if (button.hasAttribute('data-voice-choice') && turn === voiceConversation.turns.at(-1)) {
      return void sendVoiceTurn(turn.choices[Number(button.dataset.voiceChoice)]);
    }
    if (button.hasAttribute('data-voice-review')) {
      closeVoiceConversation();
      tab = '设置';
      detail = 0;
      draw();
      openVoiceSettings(true);
    }
  });
  const mic = dialog.querySelector('[data-conversation-mic]');
  if (nativeVoice || localWebRecognition) bindVoiceMic(mic);
  else {
    dialog.querySelector('.conversation-voice').hidden = true;
    showVoiceCaptureStatus('当前环境可使用文字指令。');
  }
  document.body.append(dialog);
  dialog.showModal();
  renderVoiceConversation();
}

function closeVoiceConversation(restoreFocus=true) {
  if (!voicePage) return false;
  cancelVoiceCapture();
  voicePage.close();
  voicePage.remove();
  voicePage = undefined;
  if (restoreFocus) voiceControls.firstElementChild.focus({preventScroll:true});
  return true;
}

function resetVoice() {
  closeVoiceConversation(false);
  voiceConversation = undefined;
}

function renderVoiceConversation() {
  if (!voicePage) return;
  const {turns, pending, capture} = voiceConversation;
  const log = voicePage.querySelector('.conversation-log');
  log.innerHTML = turns.length ? turns.map((turn, index) => {
    const button = (attribute, label) => '<button type="button" data-turn="' + index + '" ' + attribute + '>' + esc(label) + '</button>';
    const correction = turn.correctedText && turn.correctedText !== turn.text
      ? '<details><summary>已纠错 · 查看原文</summary><p>' + esc(turn.text) + '</p>' + button('data-voice-edit', '修改识别结果') + '</details>' :
        '<div class="conversation-edit">' + button('data-voice-edit', '修改') + '</div>';
    const choices = index === turns.length - 1 && turn.choices?.length
      ? '<div class="conversation-choices">' + turn.choices.map((choice, i) => button('data-voice-choice="' + i + '"', choice)).join('') + '</div>' : '';
    const answer = turn.examples?.length
      ? '<strong>' + esc(turn.reply.split('\n')[0]) + '</strong>' +
        (turn.notes || []).map(note=>'<p>'+esc(note)+'</p>').join('') + '<p>点选说法填入输入框，核对后再发送。</p>' +
        '<div class="guide-examples">' + turn.examples.map((example,i)=>button('data-example="'+i+'"',example)).join('') +
        '</div><p>需要确认时，请说“确认”或“取消”。</p>'
      : esc(turn.reply || '正在处理…');
    return '<div class="conversation-turn"><div class="conversation-bubble conversation-user"><span class="conversation-sr">你：</span>' +
      esc(turn.correctedText || turn.text) + correction + '</div><div class="conversation-bubble conversation-assistant"><span class="conversation-sr">栖家：</span>' +
      answer + choices + (turn.reviewAvailable ? button('data-voice-review', '查看待确认表') : '') + '</div></div>';
  }).join('') : '<div class="conversation-empty"><h3>我是栖家语音助手</h3><p>可以问我“家里有哪些设备离线”，也可以问“我可以如何操作取暖器”。</p><button type="button" data-guide>查看操作手册</button></div>';
  const last = log.lastElementChild;
  if (last && last.offsetHeight > log.clientHeight) last.scrollIntoView({block:'start'});
  else log.scrollTop = log.scrollHeight;
  voicePage.querySelector('[data-conversation-new]').disabled = pending;
  for (const button of log.querySelectorAll('button')) button.disabled = Boolean(pending || capture);
  syncVoiceComposer();
}

function syncVoiceComposer() {
  if (!voicePage) return;
  const {pending, capture} = voiceConversation;
  const mic = voicePage.querySelector('[data-conversation-mic]');
  const active = ['starting', 'recording'].includes(capture);
  mic.disabled = pending || capture === 'recognizing';
  mic.setAttribute('aria-pressed', String(active));
  mic.setAttribute('aria-label', active ? '结束录音' : '开始说话');
  mic.classList.toggle('is-canceling', Boolean(voiceGesture?.cancel));
  voicePage.querySelector('[data-capture-hint]').textContent = voiceGesture?.cancel ? '松手取消' :
    active ? '点击结束 · 上划取消' : capture === 'recognizing' ? '正在识别' : '点击说话';
  voicePage.querySelector('button[type=submit]').disabled = Boolean(pending || capture);
}

function showVoiceCaptureStatus(message) {
  if (!voicePage) return;
  const status = voicePage.querySelector('[data-capture-status]');
  status.textContent = message;
  status.hidden = !message;
}

const themeVoiceHelp = '可以问“现在是什么界面模式”，也可以说“切换到白天模式”或“切换到夜间模式”。只影响本机的栖家界面。';
const catVoiceHelp = '可以问“猫咪动画暂停了吗”，也可以说“暂停猫咪动画”或“继续猫咪动画”。只影响本机总览。';

function catVoiceIntent(text) {
  const phrase = text.normalize('NFKC').replace(/[\s，,。！？!?、]/gu, '').replace(/^(?:请问|请|帮我|麻烦|把|总览的?)+/u, '');
  const match = /^(暂停|继续|恢复|播放)?(?:缅因猫|猫咪|小猫)动画(暂停了吗|在播放吗|什么状态|暂停|继续|恢复)?$/u.exec(phrase);
  if (!match) return;
  if (match[1] && match[2]) return 'help';
  const action = match[1] || match[2];
  if (action === '暂停') return 'pause';
  if (['继续', '恢复', '播放'].includes(action)) return 'resume';
  return 'query';
}

function catVoiceReply(intent, alternatives) {
  if (intent === 'help') return catVoiceHelp;
  if (intent !== 'query' && alternatives.some(value => catVoiceIntent(value) !== intent))
    return '识别结果不一致，未改变猫咪动画。请重新说明。';
  const state = typeof homeLayout !== 'undefined' && homeLayout?.catMotion?.(intent);
  if (state === 'editing') return '正在编辑布局，请先保存或取消编辑。';
  if (state === 'reduced') return '本机开启了减少动态效果，猫咪保持静止。';
  if (state === 'running') return '本机总览的猫咪动画正在播放。';
  if (state === 'paused') return '本机总览的猫咪动画已暂停。';
  return '当前总览无法显示猫咪动画。请检查设备同步、立体显示支持和户型空间。';
}

function voiceThemeIntent(text) {
  // Match a whole app command. A named device can have its own night mode.
  const command = text.normalize('NFKC').toLowerCase().replace(/[\s，,。！？!?、]/gu, '').replace(/^(?:请问|请|帮我|麻烦)+/u, '');
  const phrase = command.replace(/^(?:把|将)?(?:(?:栖家(?:app)?|app)的?(?:界面)?|界面)/u, '');
  if (phrase !== command && /^(?:现在|当前)?是(?:什么|哪种)模式$/u.test(phrase)) return 'query';
  if (/^(?:现在|当前)?是(?:什么|哪种)(?:界面模式|主题模式|主题)$/u.test(phrase)) return 'query';
  const change = /^(不要|别|取消|稍后|明天再?)?(?:界面|主题)?(切换到?|切到|打开|开启|换成|改为|设为)?(白天|日间|浅色|夜间|深色)模式吧?(吗|然后.*|并且.*)?$/u.exec(phrase);
  if (!change) return;
  const [, blocked, verb, mode, extra] = change;
  if (blocked || !verb || extra) return 'help';
  return ['夜间','深色'].includes(mode) ? 'night' : 'day';
}

function voiceThemeReply(intent, alternatives) {
  const theme = globalThis.NestTheme;
  if (!theme) return '此版本暂不支持语音切换界面，请更新栖家。';
  if (intent === 'help') return themeVoiceHelp;
  if (intent !== 'query') {
    if (alternatives.some(value => voiceThemeIntent(value) !== intent)) return '识别结果不一致，未切换界面。请重新说明。';
    theme.set(intent);
  }
  const actual = theme.get();
  if (actual !== 'day' && actual !== 'night') return '暂时无法读取本机界面模式。';
  const failed = intent !== 'query' && actual !== intent;
  return (failed ? '未能切换。' : '') + '本机栖家界面当前为' + (actual === 'night' ? '夜间' : '白天') + '模式。';
}

async function sendVoiceTurn(text, alternatives=[], fromCapture=false) {
  const conversation = voiceConversation;
  text = text?.trim();
  if (!conversation || conversation.pending || conversation.capture || !text) return;
  if ([text, ...alternatives].some(value => /[@＠]|艾特/u.test(value))) {
    text = '邮箱地址已隐藏';
    alternatives = [];
  }
  if (text.length > 240) return showVoiceCaptureStatus('指令过长，请分开说。');
  const originPage = voicePage;
  const turn = {text};
  const payload = {text, followUp:conversation.followUp, conversationId:conversation.id, requestId:voiceId()};
  if(typeof native!=='undefined'&&typeof native?.openPetkitApp==='function')payload.canOpenPetkitApp=true;
  const candidates = [...new Set(alternatives.filter(value => typeof value === 'string').map(value => value.trim()))]
    .filter(value => value && value !== text && value.length <= 240).slice(0, 4);
  if (candidates.length) payload.alternatives = candidates;
  conversation.turns.push(turn);
  conversation.pending = true;
  if (!fromCapture) {
    conversation.draft = '';
    if (voicePage) voicePage.querySelector('input').value = '';
  }
  showVoiceCaptureStatus('');
  renderVoiceConversation();
  try {
    const themeIntent = voiceThemeIntent(text);
    const catIntent = catVoiceIntent(text);
    if (themeIntent || catIntent) {
      // The server keys pending confirmations by conversation ID even when followUp is false.
      conversation.id = voiceId();
      conversation.followUp = false;
      turn.reply = catIntent ? catVoiceReply(catIntent, candidates) : voiceThemeReply(themeIntent, candidates);
      if (voicePage) speakVoiceReply(turn.reply);
      return;
    }
    const result = await api('voice/command', payload);
    turn.reply = result.reply || '家庭服务器未返回回复。请先查看设备状态。';
    if (globalThis.NestTheme && /^(?:语音助手)?(?:操作手册|使用说明|使用帮助|帮助)[。！？!?]?$/u.test(text)) {
      turn.reply += '\n\n' + themeVoiceHelp + '\n' + catVoiceHelp;
    }
    turn.correctedText = result.correctedText;
    turn.notes = Array.isArray(result.notes) ? result.notes.filter(s=>typeof s==='string') : [];
    turn.examples = Array.isArray(result.examples) ? result.examples.filter(s=>typeof s==='string' && s.length<=240) : [];
    turn.choices = Array.isArray(result.choices) ? result.choices.filter(choice => typeof choice === 'string') : [];
    turn.reviewAvailable = result.reviewAvailable === true;
    conversation.followUp = result.followUp === true;
    if (conversation === voiceConversation && voicePage && voicePage === originPage) {
      speakVoiceReply(result.speech || turn.reply);
      if (result.navigate) {
        await openVoiceDestination(result.navigate, conversation, originPage);
        return;
      }
    }
    if (!conversation.followUp && conversation === voiceConversation) void refreshVisible();
  } catch (error) {
    turn.reply = error.message || '未收到执行结果。请先查看设备状态。';
    conversation.followUp = false;
  } finally {
    conversation.pending = false;
    if (conversation === voiceConversation) renderVoiceConversation();
  }
}

// Only navigate to local, known views. A late response must never reopen a dismissed conversation.
async function openVoiceDestination({kind,device:id,day,test}, conversation, originPage) {
  if(kind==='home_layout'||kind==='home_layout_edit'||kind==='alert_email'){
    if(document.hidden||!voicePage||voicePage!==originPage||conversation!==voiceConversation)return;
    closeVoiceConversation(false);
    if(kind==='alert_email'){
      tab='设置';
      detail=0;
      draw();
      return focusAlertEmail(test===true);
    }
    return openHomeLayout(kind==='home_layout_edit');
  }
  if(kind==='petkit_app'){
    if(!document.hidden&&voicePage&&voicePage===originPage&&conversation===voiceConversation)native?.openPetkitApp?.();
    return;
  }
  const albumFilters = {album:'all', pet_eat:'eat', pet_visit:'pet', pet_feed:'feed', pet_highlights:'all',
    pet_highlight_list:'all',pet_highlight_sync:'all'};
  if (!Number.isSafeInteger(id) || !Object.hasOwn(albumFilters, kind) &&
      !['camera','pet_live','map','history','plan','plug_usage','detail'].includes(kind)) return;
  await refresh();
  if (!voicePage || voicePage !== originPage || conversation !== voiceConversation) return;
  const current = device(id);
  if (!current || current.hidden) throw Error('设备已不可见，请重新选择。');
  closeVoiceConversation(false);
  tab = '设备';
  detail = id;
  resetPetkitDetail();
  if(typeof resetXiaomiDevice==='function'){
    resetXiaomiDevice();
    if(kind==='plug_usage'&&current.xiaomi?.kind==='plug')xiaomiUsageDevice=id;
  }
  draw();
  window.scrollTo(0,0);
  if (Object.hasOwn(albumFilters, kind)) {
    if(current.petkit?.kind!=='feeder')return toast('此设备暂未提供影像相册');
    const date = day==='today'||day==='yesterday' ?
      new Date(Date.now()+8*3600000-(day==='yesterday'?86400000:0)).toISOString().slice(0,10) : '';
    await openPetAlbum(current, albumFilters[kind], date);
    if(detail!==id||petPage!=='album')return;
    if(kind==='pet_highlights')app.querySelector('[data-pet-review]')?.focus();
    if(kind==='pet_highlight_list'||kind==='pet_highlight_sync'){
      const panel=app.querySelector('[data-pet-highlights]');
      if(kind==='pet_highlight_sync'&&petAlbum?.canSyncOriginal!==true)toast('当前家庭服务暂未提供同步小佩原版。');
      else if(!panel)toast('当前家庭服务暂未提供小佩成片查询。');
      (panel||app.querySelector('[data-pet-review]'))?.focus();
    }
    return;
  }
  if(kind === 'pet_live'){
    const button = app.querySelector('[data-pet="start-live"]');
    const issue=current.petkit?.kind==='feeder'?petCameraIssue(current,true):'此设备未提供喂食器直播。';
    if (issue || !button || button.disabled) {
      app.querySelector('.pet-camera-card')?.scrollIntoView({block:'start'});
      return toast(issue||'暂时无法开始直播，请稍后重试。');
    }
    return petHandleClick(button);
  }
  if (kind === 'camera') {
    const button = app.querySelector('[data-pet="camera"]');
    if (!button || button.disabled) return toast('相机暂不可用，请检查设备状态');
    await petHandleClick(button);
    if (detail === id) app.querySelector('.pet-camera')?.scrollIntoView({block:'center'});
    return;
  }
  const selector = {plan:'[data-pet-panel="plan"]',history:'[data-roborock-panel="'+id+'-history"]',map:'[data-robot-map]'}[kind];
  if (!selector) return;
  const panel = app.querySelector(selector);
  if (!panel) return toast('此设备暂未提供该页面');
  if (panel.tagName === 'DETAILS') panel.open = true;
  const edit = panel.querySelector('[data-pet-panel="plan-edit"]');
  if (edit) edit.open = true;
  (edit || panel).scrollIntoView({block:'start'});
}

function speakVoiceReply(reply) {
  if (nativeVoice) return native.voiceSpeak(reply);
  const tts = window.speechSynthesis;
  const voice = tts?.getVoices().find(item => item.localService && /^zh[-_]/i.test(item.lang));
  if (!voice) return;
  const speech = new SpeechSynthesisUtterance(reply);
  speech.voice = voice;
  tts.speak(speech);
}

function bindVoiceMic(mic) {
  mic.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || voiceGesture) return;
    voiceGesture = {id:event.pointerId, y:event.clientY, ending:Boolean(voiceConversation.capture)};
    mic.setPointerCapture(event.pointerId);
    if (!voiceGesture.ending) void startVoiceCapture();
  });
  mic.addEventListener('pointermove', event => {
    if (voiceGesture?.id !== event.pointerId) return;
    voiceGesture.cancel = voiceGesture.y - event.clientY >= 56;
    syncVoiceComposer();
  });
  mic.addEventListener('pointerup', event => {
    if (voiceGesture?.id !== event.pointerId) return;
    const {ending, y} = voiceGesture;
    const result = deferredVoiceResult;
    voiceGesture = deferredVoiceResult = undefined;
    if (y - event.clientY >= 56) cancelVoiceCapture('已取消语音输入');
    else if (result) finishVoiceRecognition(...result);
    else if (ending) stopVoiceCapture();
    syncVoiceComposer();
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    mic.addEventListener(type, event => {
      if (voiceGesture?.id === event.pointerId) cancelVoiceCapture('已取消语音输入');
    });
  }
  mic.addEventListener('click', event => {
    if (event.detail !== 0) return;
    if (voiceConversation.capture) stopVoiceCapture();
    else void startVoiceCapture();
  });
}

async function startVoiceCapture() {
  const conversation = voiceConversation;
  if (!voicePage || conversation.pending || conversation.capture) return;
  conversation.capture = 'starting';
  showVoiceCaptureStatus('正在准备麦克风…');
  syncVoiceComposer();
  if (nativeVoice) return native.voicePress();
  const recognizer = new VoiceRecognition();
  webVoiceCapture = recognizer;
  recognizer.lang = 'zh-CN';
  recognizer.processLocally = true;
  recognizer.maxAlternatives = 5;
  recognizer.onstart = () => {
    if (webVoiceCapture !== recognizer) return;
    conversation.capture = 'recording';
    showVoiceCaptureStatus('正在听…');
    syncVoiceComposer();
  };
  recognizer.onresult = event => {
    if (webVoiceCapture !== recognizer) return;
    const candidates = Array.from(event.results[0], candidate => candidate.transcript);
    finishVoiceRecognition(candidates[0], candidates.slice(1));
  };
  recognizer.onerror = () => {
    if (webVoiceCapture === recognizer) cancelVoiceCapture('本机语音识别未完成，请重试或输入文字。');
  };
  recognizer.onend = () => {
    if (webVoiceCapture === recognizer && !deferredVoiceResult) cancelVoiceCapture('未识别到语音，请重试。');
  };
  try {
    const availability = await VoiceRecognition.available({langs:['zh-CN'], processLocally:true});
    if (webVoiceCapture !== recognizer) return;
    if (availability !== 'available') return cancelVoiceCapture('浏览器的离线中文识别尚未就绪，请输入文字。');
    recognizer.start();
  } catch {
    if (webVoiceCapture === recognizer) cancelVoiceCapture('浏览器无法启动离线识别，请输入文字。');
  }
}

function stopVoiceCapture() {
  if (!voiceConversation?.capture) return;
  if (voiceConversation.capture === 'starting') return cancelVoiceCapture('已取消语音输入');
  if (voiceConversation.capture !== 'recording') return;
  if (nativeVoice) native.voiceRelease();
  else {
    voiceConversation.capture = 'recognizing';
    syncVoiceComposer();
    webVoiceCapture?.stop();
  }
}

function cancelVoiceCapture(message='') {
  voiceGesture = deferredVoiceResult = undefined;
  const recognizer = webVoiceCapture;
  webVoiceCapture = undefined;
  if (voiceConversation) voiceConversation.capture = undefined;
  if (recognizer) recognizer.abort();
  if (voicePage && nativeVoice) native.voiceCancel();
  if (voicePage && !nativeVoice) window.speechSynthesis?.cancel();
  showVoiceCaptureStatus(message);
  syncVoiceComposer();
}

function finishVoiceRecognition(text, alternatives) {
  if (!voicePage || !voiceConversation.capture) return;
  if (voiceGesture) {
    deferredVoiceResult = [text, alternatives];
    return;
  }
  voiceConversation.capture = webVoiceCapture = undefined;
  syncVoiceComposer();
  if (typeof text !== 'string' || !text.trim()) return showVoiceCaptureStatus('未识别到语音，请重试。');
  void sendVoiceTurn(text, alternatives, true);
}

function updateNativeVoice() {
  if (!voicePage || !nativeVoice || !voiceConversation.capture) return;
  let state;
  try { state = JSON.parse(native.voiceInfo()); } catch { state = {phase:'error', message:'语音助手暂时无法使用。'}; }
  if (state.phase === 'recognized') return finishVoiceRecognition(state.text, state.alternatives || []);
  voiceConversation.capture = ['starting', 'recording', 'recognizing'].includes(state.phase) ? state.phase : undefined;
  showVoiceCaptureStatus(state.text || state.message);
  syncVoiceComposer();
}
