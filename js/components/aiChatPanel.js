// js/components/aiChatPanel.js - Bottom AI chat for the fullscreen editor
//
// Mounted by expandEditor.js into each fullscreen overlay. The panel owns a
// per-overlay state object: collapsing only hides markup (history stays),
// closing the overlay destroys the instance together with its history.
//
// HARD RULE: model replies are rendered as chat messages only. This module
// writes to the editor textarea exclusively inside the three explicit user
// actions (replace / insert / copy leaves the editor untouched).

import { escapeHtml } from './layout.js';
import { confirmDialog, alertDialog } from './dialog.js';
import { openApiSelectorDialog } from './apiSelector.js';
import { openApiDetailDialog } from './apiDetailDialog.js';
import { getAllAPIs, getAppSettings, resolveEffectiveContextLimit } from '../services/db.js';
import { callApiForText } from '../services/api.js';
import { resolveDefaultAiApiId } from '../pages/dataCreate/aiAssist.js';
import {
  DEFAULT_QUICK_ACTIONS,
  normalizeQuickActions,
  buildRewritePrompt,
  normalizeRewriteText,
} from '../services/aiChat.js';
import { estimateTokens } from '../services/tokenEstimate.js';
import { PROMPT_OVERHEAD_TOKENS } from '../services/aiStructurer.js';

const QUICK_ACTIONS_KEY = 'dloom_ai_chat_quick_actions';
const PLACEHOLDER = '问问 AI 怎么改…';

/* ============================================================
   Quick-action persistence
   ============================================================ */

function loadQuickActions() {
  try {
    const raw = window.localStorage ? window.localStorage.getItem(QUICK_ACTIONS_KEY) : null;
    if (raw == null) return normalizeQuickActions(DEFAULT_QUICK_ACTIONS);
    return normalizeQuickActions(JSON.parse(raw));
  } catch (_) {
    return normalizeQuickActions(DEFAULT_QUICK_ACTIONS);
  }
}

function saveQuickActions(actions) {
  try {
    if (window.localStorage) window.localStorage.setItem(QUICK_ACTIONS_KEY, JSON.stringify(actions));
  } catch (_) { /* storage unavailable — session-only */ }
}

/* ============================================================
   Markup
   ============================================================ */

const CHEVRON_UP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"></polyline></svg>';
const CHEVRON_DOWN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';

function renderMessage(msg) {
  if (!msg) return '';
  const isAssistant = msg.role === 'assistant';
  const kind = isAssistant ? 'assistant' : 'user';
  const actions = isAssistant && msg.kind !== 'error' && msg.text ? `
    <div class="ai-chat-msg-actions">
      <button type="button" class="btn btn-ghost btn-extra-small" data-ai-action="replace" data-msg-id="${escapeHtml(msg.id)}">替换全文</button>
      <button type="button" class="btn btn-ghost btn-extra-small" data-ai-action="insert" data-msg-id="${escapeHtml(msg.id)}">插入到光标处</button>
      <button type="button" class="btn btn-ghost btn-extra-small" data-ai-action="copy" data-msg-id="${escapeHtml(msg.id)}">复制</button>
    </div>
  ` : '';
  return `
    <article class="ai-chat-message ai-chat-message--${kind}${msg.kind === 'error' ? ' is-error' : ''}">
      <div class="ai-chat-message-text">${escapeHtml(msg.text)}</div>
      ${actions}
    </article>
  `;
}

function renderQuickActions(state) {
  return state.quickActions.map((a) => `
    <button type="button" class="btn btn-secondary btn-extra-small ai-chat-quick-chip"
            data-ai-action="quick" data-quick-id="${escapeHtml(a.id)}"
            title="${escapeHtml(a.instruction)}">${escapeHtml(a.label)}</button>
  `).join('');
}

function apiLabel(api) {
  return api ? (api.model || api.name || 'Untitled API') : 'No API selected';
}

/* ============================================================
   Component
   ============================================================ */

/**
 * Mount the AI chat into a fullscreen editor overlay.
 *
 * @param {HTMLElement} overlay  The `.expand-editor-overlay` element.
 * @param {HTMLTextAreaElement} textarea  The overlay's own textarea.
 * @returns {{destroy: () => void}}  Controller; destroy() clears timers.
 */
export function mountAiChatPanel(overlay, textarea) {
  if (!overlay || !(textarea instanceof HTMLTextAreaElement)) return { destroy() {} };

  const state = {
    expanded: false,
    apiId: null,
    apis: [],
    messages: [],
    draft: '',
    quickActions: loadQuickActions(),
    busy: false,
    error: null,
    abortController: null,
    lastSelection: 0,
    msgSeq: 0,
  };

  const panel = document.createElement('div');
  panel.className = 'ai-chat-panel is-collapsed';
  panel.innerHTML = `
    <div class="ai-chat-collapsed-row">
      <textarea class="ai-chat-input ai-chat-input-collapsed" rows="1"
                placeholder="${PLACEHOLDER}" aria-label="Ask AI to rewrite"></textarea>
      <button type="button" class="ai-chat-toggle-btn ai-chat-expand-btn"
              data-ai-action="expand" aria-label="展开 AI 助手" aria-expanded="false">${CHEVRON_UP}</button>
    </div>
    <div class="ai-chat-expanded-body">
      <header class="ai-chat-header">
        <button type="button" class="btn btn-ghost btn-extra-small ai-chat-api-btn"
                data-ai-action="pick-api" aria-haspopup="dialog">
          <span class="ai-chat-api-dot" aria-hidden="true"></span>
          <span class="ai-chat-api-name" data-role="api-name">No API selected</span>
        </button>
        <button type="button" class="ai-chat-toggle-btn ai-chat-collapse-btn"
                data-ai-action="collapse" aria-label="收起 AI 助手" aria-expanded="true">${CHEVRON_DOWN}</button>
      </header>
      <div class="ai-chat-history" data-role="history"></div>
      <div class="ai-chat-quick-bar">
        <div class="ai-chat-quick-list" data-role="quick-list">${renderQuickActions(state)}</div>
        <button type="button" class="btn btn-ghost btn-extra-small ai-chat-quick-edit-btn"
                data-ai-action="edit-quick" aria-label="编辑快捷动作">编辑</button>
      </div>
      <footer class="ai-chat-composer">
        <textarea class="ai-chat-input ai-chat-input-composer" rows="2"
                  placeholder="${PLACEHOLDER}" aria-label="Ask AI to rewrite"></textarea>
        <button type="button" class="btn btn-primary btn-small ai-chat-send-btn"
                data-ai-action="send">发送</button>
      </footer>
    </div>
  `;
  overlay.appendChild(panel);

  const collapsedInput = panel.querySelector('.ai-chat-input-collapsed');
  const composerInput = panel.querySelector('.ai-chat-input-composer');
  const historyEl = panel.querySelector('[data-role="history"]');
  const quickListEl = panel.querySelector('[data-role="quick-list"]');
  const apiNameEl = panel.querySelector('[data-role="api-name"]');
  const sendBtn = panel.querySelector('[data-ai-action="send"]');

  /* ---- DOM sync ---- */

  function syncDraft() {
    if (collapsedInput.value !== state.draft) collapsedInput.value = state.draft;
    if (composerInput.value !== state.draft) composerInput.value = state.draft;
  }

  function syncExpanded() {
    panel.classList.toggle('is-expanded', state.expanded);
    panel.classList.toggle('is-collapsed', !state.expanded);
    panel.querySelector('[data-ai-action="expand"]').setAttribute('aria-expanded', String(state.expanded));
    panel.querySelector('[data-ai-action="collapse"]').setAttribute('aria-expanded', String(state.expanded));
    if (state.expanded) {
      state.lastSelection = textarea.selectionStart || 0;
      renderHistory();
    }
  }

  function syncApi() {
    const api = state.apis.find((a) => Number(a.id) === Number(state.apiId));
    apiNameEl.textContent = apiLabel(api);
    apiNameEl.classList.toggle('is-empty', !api);
  }

  function renderHistory() {
    const parts = state.messages.map(renderMessage);
    if (state.busy) {
      parts.push('<div class="ai-chat-typing" role="status"><span></span><span></span><span></span><span class="ai-chat-typing-label">AI 正在思考…</span></div>');
    } else if (state.error) {
      parts.push(`<p class="ai-chat-status is-error">${escapeHtml(state.error)}</p>`);
    }
    historyEl.innerHTML = parts.join('');
    historyEl.scrollTop = historyEl.scrollHeight;
  }

  function renderQuick() {
    quickListEl.innerHTML = renderQuickActions(state);
  }

  /* ---- Editor changes ---- */

  function pushMessage(role, text, kind = 'chat') {
    state.msgSeq += 1;
    state.messages.push({ id: `msg-${state.msgSeq}`, role, text, kind });
  }

  function syncEditor() {
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) { /* fall through to legacy path */ }
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.className = 'ai-chat-copy-helper';
    document.body.appendChild(helper);
    helper.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    helper.remove();
    return ok;
  }

  /* ---- API loading / switching ---- */

  async function ensureApis() {
    if (state.apis.length > 0) return state.apis;
    try {
      state.apis = await getAllAPIs();
    } catch (err) {
      console.warn('[aiChat] failed to load APIs:', err);
      state.apis = [];
    }
    if (state.apiId == null) state.apiId = await resolveDefaultAiApiId();
    // A stale default (the binding may have changed since page load) must not
    // leave a phantom label in the header.
    if (state.apiId != null && !state.apis.some((a) => Number(a.id) === Number(state.apiId))) {
      state.apiId = null;
    }
    syncApi();
    return state.apis;
  }

  async function pickApi() {
    const apis = await ensureApis();
    if (apis.length === 0) {
      await alertDialog('No API configured yet. Add one in Settings → API first.', { title: 'Missing API' });
      return;
    }
    await openApiSelectorDialog({
      apis,
      selectedId: state.apiId,
      title: 'API used for this chat',
      confirmText: 'Use this API',
      onSelect: (api) => {
        state.apiId = api ? Number(api.id) : null;
        syncApi();
      },
      onEdit: async (api) => {
        await openApiDetailDialog({ api });
        await reloadApisAfterApiDialog(api && api.id);
      },
      onNew: async () => {
        const created = await openApiDetailDialog({});
        await reloadApisAfterApiDialog(created && created.id);
      },
    });
  }

  async function reloadApisAfterApiDialog(preferredId) {
    try {
      state.apis = await getAllAPIs();
    } catch (err) {
      console.warn('[aiChat] failed to reload APIs:', err);
      state.apis = [];
    }
    if (preferredId != null && state.apis.some((a) => Number(a.id) === Number(preferredId))) {
      state.apiId = Number(preferredId);
    } else if (state.apiId != null && !state.apis.some((a) => Number(a.id) === Number(state.apiId))) {
      state.apiId = null;
    }
    syncApi();
  }

  /* ---- Quick-action editing ---- */

  function openQuickEditor() {
    // Reuse the shared modal shell rather than building a second dialog
    // primitive; the body is a compact list of label/instruction fields.
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog ai-chat-quick-dialog" role="dialog" aria-modal="true" aria-labelledby="ai-chat-quick-title">
        <h3 class="dialog-title" id="ai-chat-quick-title">编辑快捷动作</h3>
        <div class="ai-chat-quick-rows" data-role="quick-rows"></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">Cancel</button>
          <button type="button" class="btn btn-primary" data-dialog-action="save">Save</button>
        </div>
      </div>
    `;
    const rowsHost = overlay.querySelector('[data-role="quick-rows"]');

    function renderRows(rows) {
      rowsHost.innerHTML = rows.map((r, idx) => `
        <div class="ai-chat-quick-row" data-row="${idx}">
          <input class="dialog-input ai-chat-quick-label" data-field="label" placeholder="名称" value="${escapeHtml(r.label)}" />
          <input class="dialog-input ai-chat-quick-instruction" data-field="instruction" placeholder="提示词" value="${escapeHtml(r.instruction)}" />
          <button type="button" class="btn btn-ghost btn-extra-small" data-row-action="remove" aria-label="删除">×</button>
        </div>
      `).join('');
    }

    const rows = state.quickActions.map((a) => ({ ...a }));
    renderRows(rows);

    function collectRows() {
      const collected = [];
      rowsHost.querySelectorAll('.ai-chat-quick-row').forEach((row) => {
        const label = row.querySelector('[data-field="label"]').value;
        const instruction = row.querySelector('[data-field="instruction"]').value;
        collected.push({
          id: rows[Number(row.dataset.row)].id,
          label,
          instruction,
        });
      });
      return collected;
    }

    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    }

    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || (e.target.dataset && e.target.dataset.dialogAction === 'cancel')) {
        close();
        return;
      }
      const removeBtn = e.target.closest('[data-row-action="remove"]');
      if (removeBtn) {
        // Collect first so in-progress edits in other rows are not lost.
        const current = collectRows();
        current.splice(Number(removeBtn.closest('.ai-chat-quick-row').dataset.row), 1);
        rows.length = 0;
        rows.push(...current);
        renderRows(rows);
        return;
      }
      if (e.target.dataset && e.target.dataset.dialogAction === 'save') {
        const next = normalizeQuickActions(collectRows());
        state.quickActions = next;
        saveQuickActions(next);
        renderQuick();
        close();
      }
    });

    document.body.appendChild(overlay);
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-secondary btn-small ai-chat-quick-add-btn';
    addBtn.textContent = '+ 新增';
    addBtn.addEventListener('click', () => {
      const current = collectRows();
      current.push({ id: `custom-${Date.now()}`, label: '', instruction: '' });
      rows.length = 0;
      rows.push(...current);
      renderRows(rows);
      rowsHost.lastElementChild.querySelector('[data-field="label"]').focus();
    });
    overlay.querySelector('.ai-chat-quick-dialog').insertBefore(addBtn, overlay.querySelector('.dialog-actions'));
    setTimeout(() => {
      const first = rowsHost.querySelector('[data-field="label"]');
      if (first) first.focus();
    }, 0);
  }

  /* ---- Send ---- */

  async function send() {
    if (state.busy) return;
    const instruction = state.draft.trim();
    if (!instruction) {
      state.error = '请输入你的修改要求。';
      renderHistory();
      return;
    }
    const apis = await ensureApis();
    const api = apis.find((a) => Number(a.id) === Number(state.apiId));
    if (!api) {
      state.error = '尚未选择 API，请在设置中添加并绑定 API。';
      renderHistory();
      return;
    }

    // Context guard: reuse the same estimator and overhead as the New Data
    // AI assist card so a prompt cannot silently overflow the model window.
    try {
      const resolved = await resolveEffectiveContextLimit(api);
      if (resolved && resolved.limit > 0) {
        const needed = estimateTokens(instruction) + estimateTokens(textarea.value) + PROMPT_OVERHEAD_TOKENS;
        if (needed > resolved.limit) {
          state.error = `内容约需 ${needed} tokens，超过模型上限 ${resolved.limit}。请缩短正文或换一个模型。`;
          renderHistory();
          return;
        }
      }
    } catch (err) {
      console.warn('[aiChat] context guard failed:', err);
    }

    pushMessage('user', instruction);
    state.draft = '';
    syncDraft();
    state.error = null;
    state.busy = true;
    renderHistory();
    sendBtn.disabled = true;

    const controller = new AbortController();
    state.abortController = controller;
    try {
      const prompt = buildRewritePrompt({
        instruction,
        body: textarea.value,
        history: state.messages.slice(0, -1),
      });
      const reply = await callApiForText(api, prompt, { signal: controller.signal });
      const text = normalizeRewriteText(reply);
      if (!text) throw new Error('The model returned an empty reply. Please retry.');
      pushMessage('assistant', text);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        state.error = '已取消。';
      } else {
        const raw = err && err.message ? err.message : 'AI 请求失败，请重试。';
        pushMessage('assistant', raw, 'error');
      }
    } finally {
      state.busy = false;
      state.abortController = null;
      sendBtn.disabled = false;
      renderHistory();
    }
  }

  /* ---- Message actions ---- */

  function findMessage(id) {
    return state.messages.find((m) => m.id === id);
  }

  async function applyMessageAction(action, msgId) {
    const msg = findMessage(msgId);
    if (!msg || !msg.text) return;
    if (action === 'replace') {
      const confirmed = await confirmDialog('确定用这条 AI 回复替换编辑器中的全部正文吗？此操作无法撤销。', {
        title: '替换全文？',
        confirmText: '替换',
        cancelText: '取消',
        confirmVariant: 'danger',
      });
      if (!confirmed) return;
      textarea.value = msg.text;
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      state.lastSelection = textarea.selectionStart;
      syncEditor();
      return;
    }
    if (action === 'insert') {
      // setRangeText keeps the browser undo stack intact and inserts at the
      // last known caret when the editor is not focused (chat buttons pull
      // focus away from the textarea).
      const len = textarea.value.length;
      const fallback = Math.min(Math.max(state.lastSelection, 0), len);
      const focused = document.activeElement === textarea;
      const start = focused ? textarea.selectionStart : fallback;
      const end = focused ? textarea.selectionEnd : fallback;
      textarea.focus();
      textarea.setSelectionRange(start, end);
      textarea.setRangeText(msg.text, start, end, 'end');
      state.lastSelection = textarea.selectionStart;
      syncEditor();
      return;
    }
    if (action === 'copy') {
      const ok = await copyText(msg.text);
      state.error = ok ? null : '复制失败，请手动选择文本复制。';
      renderHistory();
    }
  }

  /* ---- Events ---- */

  function onInput(e) {
    if (!e.target.classList.contains('ai-chat-input')) return;
    state.draft = e.target.value;
    syncDraft();
    if (state.error) {
      state.error = null;
      renderHistory();
    }
  }

  function onEditorSelection() {
    if (document.activeElement === textarea) state.lastSelection = textarea.selectionStart;
  }

  function onPanelClick(e) {
    const btn = e.target.closest('[data-ai-action]');
    if (!btn || !panel.contains(btn)) return;
    const action = btn.dataset.aiAction;
    if (action === 'expand' || action === 'collapse') {
      state.expanded = action === 'expand';
      syncExpanded();
      if (state.expanded) composerInput.focus();
      return;
    }
    if (action === 'pick-api') { pickApi(); return; }
    if (action === 'edit-quick') { openQuickEditor(); return; }
    if (action === 'send') { send(); return; }
    if (action === 'quick') {
      const quick = state.quickActions.find((a) => a.id === btn.dataset.quickId);
      if (!quick) return;
      // Fill only — the user reviews and sends explicitly.
      state.draft = quick.instruction;
      syncDraft();
      (state.expanded ? composerInput : collapsedInput).focus();
      return;
    }
    if (action === 'replace' || action === 'insert' || action === 'copy') {
      applyMessageAction(action, btn.dataset.msgId);
    }
  }

  function onComposerKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey && e.target === composerInput) {
      e.preventDefault();
      send();
    }
  }

  panel.addEventListener('input', onInput);
  panel.addEventListener('click', onPanelClick);
  composerInput.addEventListener('keydown', onComposerKeydown);
  collapsedInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); state.expanded = true; syncExpanded(); composerInput.focus(); }
  });
  textarea.addEventListener('keyup', onEditorSelection);
  textarea.addEventListener('click', onEditorSelection);
  document.addEventListener('selectionchange', onEditorSelection);

  syncExpanded();
  syncApi();
  renderHistory();
  ensureApis();

  return {
    destroy() {
      if (state.abortController) state.abortController.abort();
      document.removeEventListener('selectionchange', onEditorSelection);
      panel.remove();
    },
  };
}
