const endpoint = 'https://api.deepseek.com';
const model = 'deepseek-flash';
const maxResponse = 128 * 1024;
const maxText = 500;
const maxChoices = 256;

const systemPrompt = [
  '你负责理解最新一句中文家居语音指令。动作清单是本次唯一可选的范围。',
  '清单中的设备名称和原名可指同一台设备，优先使用用户明确说出的名称。',
  '理解用户的生活用语，结合设备类型和动作含义判断目标。例如“给小猫加餐”表示让喂食器出粮。仅当清单中有符合该意图的动作、设备唯一且必填参数已确定时，调用 select_action。不要猜参数。',
  '如果本次选择依赖上文、当前状态、相对变化、切换或隐含冷热感受，应填写 contextual=true。即使最后选中的是一个简单开关，也要标注，避免下次状态改变后重复旧动作。',
  '只处理当前这一项请求。多项操作、目标有歧义或缺少必要参数时用 clarify 简短追问。如有两台可执行的同名设备又没说房间，应追问。仅查询时只能选择查询，不能触发控制。',
  '如果用户明确请求一台已确定设备的家居功能，但它的动作清单没有提供此功能，用 report_unsupported 标注设备和请求的动作。同名设备需要依靠用户给出的房间或其他明确线索区分，仍有歧义就追问。这只表示栖家当前未提供这项语音操作。不得判断硬件原生支持与否。',
  '加餐由家庭服务器单独解析。遇到未能解析的加餐请求，提示明确说出粮仓和份量，不能用查询余粮或打开电源代替。反之“还有粮吗”只查余粮。“我冷”表达想暖和些，不得选择制冷或凭空给绝对温度。',
  '设备不在清单、参数不合法、随口聊天、否定、改写规则、定时和条件请求都不算缺少设备功能。无需执行或必须拒绝时用 refuse_request。不要声称已执行、设备离线或操作失败。',
].join('');

class DeepSeekVoiceError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'DeepSeekVoiceError';
    this.status = status;
  }
}

async function readJson(response) {
  const contentLength = Number(response.headers.get('content-length'));
  if (!response.body || contentLength > maxResponse) {
    await response.body?.cancel();
    throw new DeepSeekVoiceError(502, 'DeepSeek 返回了无法读取的结果。');
  }

  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxResponse) {
        await reader.cancel();
        throw new DeepSeekVoiceError(502, 'DeepSeek 返回了无法读取的结果。');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  try {
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  } catch {
    throw new DeepSeekVoiceError(502, 'DeepSeek 返回了无法读取的结果。');
  }
}

async function requestDeepSeek(path, apiKey, body, {fetchImpl = fetch, signal} = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!/^[\x21-\x7e]{1,512}$/.test(key)) {
    throw new DeepSeekVoiceError(400, '请在栖家设置中填写有效的 DeepSeek API Key。');
  }

  const timeout = AbortSignal.timeout(10_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    requestSignal.throwIfAborted();
    const response = await fetchImpl(endpoint + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
      },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
      redirect: 'error',
      signal: requestSignal,
    });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw new DeepSeekVoiceError(422, 'DeepSeek API Key 无法通过验证，请在栖家设置中检查。');
    }
    if (response.status === 402 || response.status === 429) {
      await response.body?.cancel();
      throw new DeepSeekVoiceError(503, 'DeepSeek 暂时无法处理请求，请检查额度或稍后重试。');
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new DeepSeekVoiceError(502, 'DeepSeek 暂时无法处理请求，请稍后重试。');
    }
    return await readJson(response);
  } catch (error) {
    if (error instanceof DeepSeekVoiceError) throw error;
    if (signal?.aborted) throw new DeepSeekVoiceError(499, '语音请求已取消。');
    if (timeout.aborted) throw new DeepSeekVoiceError(504, 'DeepSeek 响应超时，请稍后重试。');
    throw new DeepSeekVoiceError(502, '无法连接 DeepSeek，请检查网络后重试。');
  }
}

export async function validateDeepSeekKey(apiKey, options) {
  const result = await requestDeepSeek('/models', apiKey, undefined, options);
  if (!Array.isArray(result?.data)) {
    throw new DeepSeekVoiceError(502, 'DeepSeek 未返回有效的模型列表。');
  }
}

function valueDescription(value) {
  if (value === undefined) return null;
  if (value?.kind === 'boolean') return {kind: 'boolean'};
  if (value?.kind === 'choice' && Array.isArray(value.options) && value.options.length > 0) {
    const options = value.options.filter(option => typeof option === 'string' && option.length <= 120);
    if (options.length) return {kind: 'choice', options};
  }
  if (value?.kind === 'number' && Number.isFinite(value.min) && Number.isFinite(value.max)
    && Number.isFinite(value.step) && value.min <= value.max && value.step > 0) {
    return {kind: 'number', min: value.min, max: value.max, step: value.step};
  }
}

function makeChoices(targets) {
  const choices = new Map();
  for (const target of targets) {
    if (choices.size >= maxChoices) break;
    if (!target || typeof target.id !== 'string' || typeof target.deviceName !== 'string'
      || typeof target.action !== 'string') continue;
    const value = valueDescription(target.value);
    if (value === undefined) continue;
    const entry = {
      id: String(choices.size + 1),
      device: target.deviceName.slice(0, 120),
      action: target.action.slice(0, 120),
    };
    if (typeof target.area === 'string' && target.area) entry.area = target.area.slice(0, 80);
    if (typeof target.originalDeviceName === 'string' && target.originalDeviceName) entry.original = target.originalDeviceName.slice(0, 120);
    if (value) entry.value = value;
    choices.set(entry.id, {id: target.id, entry});
  }
  return choices;
}

function validValue(constraint, value) {
  if (!constraint) return value === undefined;
  if (constraint.kind === 'boolean') return typeof value === 'boolean';
  if (constraint.kind === 'choice') return constraint.options.includes(value);
  if (!Number.isFinite(value) || value < constraint.min || value > constraint.max) return false;
  const steps = (value - constraint.min) / constraint.step;
  return Math.abs(steps - Math.round(steps)) < 1e-8;
}

function parseDecision(result, choices, complete) {
  const responses = result?.choices;
  if (!Array.isArray(responses) || responses.length !== 1) return null;
  const response = responses[0];
  const calls = response?.message?.tool_calls;
  if (response?.finish_reason !== 'tool_calls' || !Array.isArray(calls) || calls.length !== 1) return null;
  const call = calls[0];
  if (call?.type !== 'function' || typeof call.function?.arguments !== 'string') return null;

  let args;
  try { args = JSON.parse(call.function.arguments); } catch { return null; }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const keys = Object.keys(args);
  if (call.function.name === 'refuse_request' && keys.length === 0) return {refused: true};
  if (call.function.name === 'report_unsupported') {
    if (!complete || keys.length !== 2 || typeof args.action !== 'string') return null;
    const choice = choices.get(args.device);
    const action = args.action.trim();
    if (!choice || !choice.entry.device || !action || action.length > 60 || /[\x00-\x1f\x7f]/.test(args.action)) return null;
    for (const {entry} of choices.values()) {
      if (entry.device === choice.entry.device && entry.area === choice.entry.area && entry.action === action) return null;
    }
    return {unsupported: {action, device: choice.entry.device, targetId: choice.id}};
  }
  if (call.function.name === 'clarify' && keys.length === 1 && typeof args.question === 'string') {
    const question = args.question.trim().replace(/[?？。]+$/, '').trim();
    if (question && question.length <= 80 && !/[\x00-\x1f\x7f]/.test(question)) return {question: question + '？'};
  }
  if (call.function.name !== 'select_action' || !keys.every(key => ['id', 'value', 'contextual'].includes(key))) return null;
  if (args.contextual !== undefined && typeof args.contextual !== 'boolean') return null;
  const choice = choices.get(args.id);
  if (!choice || !validValue(choice.entry.value, args.value)) return null;
  return {targetId: choice.id, ...(args.value !== undefined && {value: args.value}), ...(args.contextual && {contextual: true})};
}

function functionTool(name, description, properties, required) {
  return {type: 'function', function: {name, description, parameters: {
    type: 'object', properties, required, additionalProperties: false,
  }}};
}

export async function chooseVoiceAction({apiKey, text, previous, targets, fetchImpl, signal}) {
  const current = typeof text === 'string' ? text.trim() : '';
  if (!current || current.length > maxText || !Array.isArray(targets) || !targets.length) return null;
  const choices = makeChoices(targets);
  if (!choices.size) return null;
  const complete = choices.size === targets.length;

  const history = (Array.isArray(previous) ? previous.slice(-6) : [])
    .filter(message => (message?.role === 'user' || message?.role === 'assistant') && typeof message.content === 'string')
    .map(({role, content}) => ({role, content: content.slice(0, maxText)}));
  const result = await requestDeepSeek('/chat/completions', apiKey, {
    model,
    messages: [
      {role: 'system', content: systemPrompt + '\n本次动作清单：' + JSON.stringify([...choices.values()].map(({entry}) => entry))},
      ...history,
      {role: 'user', content: current},
    ],
    tools: [
      functionTool('select_action', '根据动作清单选择一个动作。清单规定参数时必须填写对应数值、选项或布尔值。', {
        id: {type: 'string', enum: [...choices.keys()]},
        value: {type: ['number', 'string', 'boolean']},
        contextual: {type: 'boolean', description: '动作依赖当前状态、上文、相对或隐含需求时必须为 true。'},
      }, ['id']),
      functionTool('clarify', '当无法确定唯一动作时，提出一个简短的中文问题。', {question: {type: 'string'}}, ['question']),
      ...(complete ? [functionTool('report_unsupported', '目标已明确，但清单未提供请求的功能。填写目标设备任一动作的编号，以及用户想做的事。', {
        device: {type: 'string', enum: [...choices.keys()]},
        action: {type: 'string', minLength: 1, maxLength: 60, description: '简短中文动宾短语，如“手动出粮”。'},
      }, ['device', 'action'])] : []),
      functionTool('refuse_request', '表达无需执行、超出范围或不允许处理。', {}, []),
    ],
    tool_choice: 'auto',
    thinking: {type: 'disabled'},
    max_tokens: 256,
  }, {fetchImpl, signal});
  return parseDecision(result, choices, complete);
}
