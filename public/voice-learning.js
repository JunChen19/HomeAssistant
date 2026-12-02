'use strict';

const voiceReviewStatuses = {
  pending: '待确认',
  native_supported: '原生支持',
  native_unsupported: '原生不支持',
};

function voiceReviewCsv(rows) {
  function cell(value) {
    let text = String(value ?? '');
    if (/^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  }
  const records = [['用户原话', '设备', '动作', '出现次数', '最近出现', '原生 App 核实结果'],
    ...rows.map(row => [row.phrase, row.device, row.action, row.count, when(row.lastSeen), voiceReviewStatuses[row.status]])];
  return '\uFEFF' + records.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

function downloadVoiceReview(rows) {
  const csv = voiceReviewCsv(rows);
  if (native) {
    if (typeof native.saveVoiceReviewCsv !== 'function') throw Error('请更新栖家 Android 后导出 CSV。');
    native.saveVoiceReviewCsv(csv);
    return;
  }
  const url = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = '语音能力核实记录.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function voiceLearningTables({learned, unsupported}) {
  const rules = learned.map(row => `<tr><th scope="row">${esc(row.phrase)}</th>
    <td>${esc(row.device)}<br>${esc(row.action)}</td><td>使用 ${esc(row.uses)} 次</td>
    <td><button type="button" data-forget-rule="${esc(row.id)}" aria-label="遗忘说法「${esc(row.phrase)}」">遗忘</button></td></tr>`).join('');
  const reviews = unsupported.map(row => {
    const choices = Object.entries(voiceReviewStatuses).map(([key, label]) =>
      `<option value="${key}"${key === row.status ? ' selected' : ''}>${label}</option>`).join('');
    return `<tr><th scope="row">${esc(row.phrase)}</th><td>${esc(row.device) || '未识别设备'}<br>${esc(row.action) || '未识别动作'}</td>
      <td>出现 ${esc(row.count)} 次<br><small>${esc(when(row.lastSeen))}</small></td>
      <td><select data-review-status="${esc(row.id)}" aria-label="「${esc(row.phrase)}」的原生 App 核实结果">${choices}</select></td></tr>`;
  }).join('');
  return `<h3>已学会的说法</h3>${rules ? `<div class="voice-table-scroll"><table aria-label="已学会的说法"><thead><tr>
    <th>说法</th><th>设备与动作</th><th>使用次数</th><th>操作</th></tr></thead><tbody>${rules}</tbody></table></div>` :
    '<p class="sub">还没有学会的说法。</p>'}
    <h3 id="voice-review-heading" tabindex="-1">设备能力核实</h3><p class="sub">栖家暂时无法执行的请求会列在这里。可对照品牌原生 App 标记核实结果。</p>
    ${reviews ? `<div class="voice-table-scroll"><table aria-label="设备能力核实记录"><thead><tr><th>用户原话</th>
    <th>设备与动作</th><th>出现记录</th><th>原生 App</th></tr></thead><tbody>${reviews}</tbody></table></div>
    <button type="button" data-export-review>导出核实表 CSV</button>` : '<p class="sub">暂无需要核实的请求。</p>'}`;
}

let pendingVoiceLearningWrite;

function initVoiceLearning(panel) {
  let records, busy = false;
  async function load(path = 'voice/learning', payload, success) {
    if (busy) return;
    busy = true;
    const fieldset = panel.querySelector('fieldset');
    if (fieldset) fieldset.disabled = true;
    let message;
    try {
      if (payload) {
        pendingVoiceLearningWrite = api(path, payload);
        records = await pendingVoiceLearningWrite;
      } else {
        await pendingVoiceLearningWrite?.catch(() => {});
        if (!panel.isConnected) return;
        records = await api(path);
      }
      message = success;
    } catch (error) {
      message = error.message;
    } finally {
      busy = false;
      if (payload) pendingVoiceLearningWrite = null;
    }
    if (!panel.isConnected) return;
    panel.innerHTML = `<fieldset class="voice-config">${records ? voiceLearningTables(records) : ''}
      <button type="button" data-refresh-learning>${records ? '刷新记录' : '重新读取记录'}</button></fieldset>
      <p class="info" role="status">${esc(message)}</p>`;
    if (records && panel.dataset?.openVoiceReview === 'true') {
      delete panel.dataset.openVoiceReview;
      const heading = panel.querySelector('#voice-review-heading');
      heading.focus({preventScroll:true});
      heading.scrollIntoView({block:'start'});
    }
  }
  panel.addEventListener('change', event => {
    const select = event.target.closest('select[data-review-status]');
    if (select) void load('voice/unsupported/status', {id:Number(select.dataset.reviewStatus), status:select.value}, '已保存核实结果。');
  });
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || busy) return;
    if (button.hasAttribute('data-refresh-learning')) void load();
    if (button.hasAttribute('data-export-review')) {
      try { downloadVoiceReview(records.unsupported); }
      catch (error) { panel.querySelector('[role="status"]').textContent = error.message; }
    }
    if (button.hasAttribute('data-forget-rule')) {
      const rule = records.learned.find(row => row.id === Number(button.dataset.forgetRule));
      if (rule && confirm(`遗忘「${rule.phrase}」的设备动作关联？`)) {
        void load('voice/learning/remove', {id:rule.id}, '已遗忘这条说法。');
      }
    }
  });
  panel.innerHTML = '<p class="info" role="status">正在读取语音学习记录…</p>';
  void load();
}
