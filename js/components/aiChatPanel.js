// js/components/aiChatPanel.js - Bottom AI assistant for the fullscreen editor
//
// Mounted by expandEditor.js into each fullscreen overlay. The panel owns a
// per-overlay state object: folding it away only hides the body (the draft
// and the messages stay), closing the overlay destroys the instance together
// with its history.
//
// Layout: the panel sits below the editor textarea as a flex sibling and
// folds down to a slim title bar, so the text area reclaims the space.
//
// HARD RULE: model replies are rendered as chat messages only. This module
// writes to the editor textarea exclusively inside the three explicit user
// actions (replace / insert / copy leaves the editor untouched).

import { escapeHtml } from './layout.js';
import { renderAiEntryTitle } from './aiIcon.js';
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
import { t } from '../i18n.js';

const QUICK_ACTIONS_KEY = 'dloom_ai_chat_quick_actions_v2';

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

/**
 * Display label for a quick action. Built-in chips whose label is still the
 * shipped English text are shown in the interface language; user-renamed
 * chips keep their own wording.
 * @param {{id:string,label:string}} action
 * @returns {string}
 */
function displayQuickLabel(action) {
  const builtin = DEFAULT_QUICK_ACTIONS.find((a) => a.id === action.id);
  if (builtin && action.label === builtin.label) return t(`aiChat.builtinQuickActions.${action.id}`);
  return action.label;
}

/**
 * Inverse of displayQuickLabel for the editor: an untouched localized label
 * saves back as the canonical English one.
 * @param {string} id
 * @param {string} value
 * @returns {string}
 */
function canonicalQuickLabel(id, value) {
  const builtin = DEFAULT_QUICK_ACTIONS.find((a) => a.id === id);
  if (builtin && value.trim() === t(`aiChat.builtinQuickActions.${id}`).trim()) return builtin.label;
  return value;
}

/* ============================================================
   Markup
   ============================================================ */

const CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';

/* Message action glyphs. Inline SVG with `currentColor` so the buttons
   inherit their colour from CSS and need no per-state artwork. */
const ICON_REPLACE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h11a4 4 0 0 1 0 8H8"/><polyline points="7 6 4 9 7 12"></polyline></svg>';
const ICON_INSERT = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v9"/><polyline points="8 10 12 14 16 10"></polyline><path d="M5 18h14"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>';

const SPEAKER = { user: () => t('aiChat.you'), assistant: () => t('aiChat.aiAssistant') };

function renderMessage(msg) {
  if (!msg) return '';
  const isAssistant = msg.role === 'assistant';
  const kind = isAssistant ? 'assistant' : 'user';
  const who = (SPEAKER[kind] || SPEAKER.assistant)();
  const actions = isAssistant && msg.kind !== 'error' && msg.text ? `
    <div class="ai-chat-msg-actions">
      <button type="button" class="ai-chat-msg-action"
              data-ai-action="replace" data-msg-id="${escapeHtml(msg.id)}"
              title="${t('aiChat.replaceAll')}" aria-label="${t('aiChat.replaceAllAria')}">${ICON_REPLACE}</button>
      <button type="button" class="ai-chat-msg-action"
              data-ai-action="insert" data-msg-id="${escapeHtml(msg.id)}"
              title="${t('aiChat.insertAtCursor')}" aria-label="${t('aiChat.insertAtCursorAria')}">${ICON_INSERT}</button>
      <button type="button" class="ai-chat-msg-action"
              data-ai-action="copy" data-msg-id="${escapeHtml(msg.id)}"
              title="${t('common.copy')}" aria-label="${t('aiChat.copyReply')}">${ICON_COPY}</button>
    </div>
  ` : '';
  return `
    <article class="ai-chat-message ai-chat-message--${kind}${msg.kind === 'error' ? ' is-error' : ''}">
      <div class="ai-chat-who">${who}</div>
      <div class="ai-chat-bubble">
        <div class="ai-chat-message-text">${escapeHtml(msg.text)}</div>
      </div>
      ${actions}
    </article>
  `;
}

function renderQuickActions(state) {
  return state.quickActions.map((a) => `
    <button type="button" class="btn btn-secondary btn-extra-small ai-chat-quick-chip"
            data-ai-action="quick" data-quick-id="${escapeHtml(a.id)}"
            title="${escapeHtml(a.instruction)}">${escapeHtml(displayQuickLabel(a))}</button>
  `).join('');
}

function apiLabel(api) {
  return api ? (api.model || api.name || t('settingsApis.untitledApi')) : t('aiChat.noApiSelected');
}

/* ============================================================
   Component
   ============================================================ */

/**
 * Mount the AI assistant into a fullscreen editor overlay.
 *
 * @param {HTMLElement} overlay  The `.expand-editor-overlay` element.
 * @param {HTMLTextAreaElement} textarea  The overlay's own textarea.
 * @returns {{destroy: () => void}}  Controller; destroy() clears timers.
 */
export function mountAiChatPanel(overlay, textarea) {
  if (!overlay || !(textarea instanceof HTMLTextAreaElement)) return { destroy() {} };
  // The panel is a flex sibling of the textarea, so it must live in the
  // same body — appending it to the overlay would float it over the text.
  const host = textarea.parentElement || overlay;

  const state = {
    historyCollapsed: true,   // the conversation starts folded away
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
  panel.className = 'ai-chat-panel is-history-collapsed';
  panel.innerHTML = `
    <div class="ai-chat-head">
      <span class="ai-chat-title">${renderAiEntryTitle(t('aiChat.aiAssistant'))}</span>
      <button type="button" class="ai-chat-toggle"
              data-ai-action="toggle" aria-expanded="false"
              aria-label="${t('aiChat.expandAria')}">${CHEVRON}</button>
    </div>
    <div class="ai-chat-history-wrap" data-role="history-wrap">
      <div class="ai-chat-history" data-role="history"></div>
    </div>
    <div class="ai-chat-status-row" data-role="status"></div>
    <div class="ai-chat-quick-bar">
      <div class="ai-chat-quick-list" data-role="quick-list">${renderQuickActions(state)}</div>
      <button type="button" class="btn btn-ghost btn-extra-small ai-chat-quick-edit-btn"
              data-ai-action="edit-quick" aria-label="${t('aiChat.editQuickActions')}">${t('common.edit')}</button>
    </div>
    <div class="ai-chat-composer">
      <textarea class="ai-chat-input" rows="2"
                placeholder="${t('aiChat.placeholder')}" aria-label="${t('aiChat.askAria')}"></textarea>
      <button type="button" class="btn btn-ghost btn-extra-small api-pill-btn ai-chat-api-btn"
              data-ai-action="pick-api" aria-haspopup="dialog">
        <span class="api-pill-label">API</span>
        <span class="api-pill-name is-empty" data-role="api-name">${t('aiChat.noApiSelected')}</span>
      </button>
      <button type="button" class="btn btn-primary btn-small ai-chat-send-btn"
              data-ai-action="send">${t('aiChat.send')}</button>
    </div>
  `;
  host.appendChild(panel);

  const composerInput = panel.querySelector('.ai-chat-input');
  const historyEl = panel.querySelector('[data-role="history"]');
  const statusEl = panel.querySelector('[data-role="status"]');
  const quickListEl = panel.querySelector('[data-role="quick-list"]');
  const apiNameEl = panel.querySelector('[data-role="api-name"]');
  const sendBtn = panel.querySelector('[data-ai-action="send"]');
  const toggleBtn = panel.querySelector('[data-ai-action="toggle"]');

  /* ---- DOM sync ---- */

  function syncHistory() {
    panel.classList.toggle('is-history-collapsed', state.historyCollapsed);
    panel.classList.toggle('is-history-open', !state.historyCollapsed);
    toggleBtn.setAttribute('aria-expanded', String(!state.historyCollapsed));
    toggleBtn.setAttribute('aria-label', state.historyCollapsed ? t('aiChat.expandAria') : t('aiChat.collapseAria'));
    if (!state.historyCollapsed) {
      state.lastSelection = textarea.selectionStart || 0;
    }
    renderHistory();
  }

  function syncApi() {
    const api = state.apis.find((a) => Number(a.id) === Number(state.apiId));
    apiNameEl.textContent = apiLabel(api);
    apiNameEl.classList.toggle('is-empty', !api);
  }

  function renderHistory() {
    historyEl.innerHTML = state.messages.map(renderMessage).join('');
    historyEl.scrollTop = historyEl.scrollHeight;
  }

  /* The error line and the "thinking" indicator live outside the
     collapsible history so feedback is never hidden by a folded panel. */
  function renderStatus() {
    if (state.busy) {
      statusEl.innerHTML = `<div class="ai-chat-typing" role="status"><span></span><span></span><span></span><span class="ai-chat-typing-label">${t('aiChat.thinking')}</span></div>`;
      return;
    }
    if (state.error) {
      statusEl.innerHTML = `<p class="ai-chat-status is-error">${escapeHtml(state.error)}</p>`;
      return;
    }
    statusEl.innerHTML = '';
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
      await alertDialog(t('createAi.noApiConfiguredYet'), { title: t('createAi.missingApi') });
      return;
    }
    await openApiSelectorDialog({
      apis,
      selectedId: state.apiId,
      title: t('aiChat.apiDialogTitle'),
      confirmText: t('createAi.apiDialogConfirm'),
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
        <h3 class="dialog-title" id="ai-chat-quick-title">${t('aiChat.editQuickTitle')}</h3>
        <div class="ai-chat-quick-rows" data-role="quick-rows"></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${t('common.cancel')}</button>
          <button type="button" class="btn btn-primary" data-dialog-action="save">${t('common.save')}</button>
        </div>
      </div>
    `;
    const rowsHost = overlay.querySelector('[data-role="quick-rows"]');

    function renderRows(rows) {
      rowsHost.innerHTML = rows.map((r, idx) => `
        <div class="ai-chat-quick-row" data-row="${idx}">
          <input class="dialog-input ai-chat-quick-label" data-field="label" placeholder="${t('aiChat.labelPlaceholder')}" value="${escapeHtml(displayQuickLabel(r))}" />
          <input class="dialog-input ai-chat-quick-instruction" data-field="instruction" placeholder="${t('aiChat.promptPlaceholder')}" value="${escapeHtml(r.instruction)}" />
          <button type="button" class="btn btn-ghost btn-extra-small" data-row-action="remove" aria-label="${t('common.remove')}">&times;</button>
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
          label: canonicalQuickLabel(rows[Number(row.dataset.row)].id, label),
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
    addBtn.textContent = t('aiChat.addQuick');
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
    const instruction = composerInput.value.trim();
    if (!instruction) {
      state.error = t('aiChat.typeRequestFirst');
      renderStatus();
      return;
    }
    const apis = await ensureApis();
    const api = apis.find((a) => Number(a.id) === Number(state.apiId));
    if (!api) {
      state.error = t('aiChat.noApiSelectedError');
      renderStatus();
      return;
    }

    // Context guard: reuse the same estimator and overhead as the New Data
    // AI assist card so a prompt cannot silently overflow the model window.
    try {
      const resolved = await resolveEffectiveContextLimit(api);
      if (resolved && resolved.limit > 0) {
        const needed = estimateTokens(instruction) + estimateTokens(textarea.value) + PROMPT_OVERHEAD_TOKENS;
        if (needed > resolved.limit) {
          state.error = t('aiChat.overContextLimit', { needed, limit: resolved.limit });
          renderStatus();
          return;
        }
      }
    } catch (err) {
      console.warn('[aiChat] context guard failed:', err);
    }

    pushMessage('user', instruction);
    composerInput.value = '';
    state.error = null;
    state.busy = true;
    // A reply is about to arrive — unfold the history so the user sees it.
    if (state.historyCollapsed) {
      state.historyCollapsed = false;
      syncHistory();
    } else {
      renderHistory();
    }
    renderStatus();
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
      if (!text) throw new Error(t('aiChat.emptyReply'));
      pushMessage('assistant', text);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        state.error = t('aiChat.cancelled');
      } else {
        const raw = err && err.message ? err.message : t('aiChat.requestFailed');
        pushMessage('assistant', raw, 'error');
      }
    } finally {
      state.busy = false;
      state.abortController = null;
      sendBtn.disabled = false;
      renderHistory();
      renderStatus();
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
      const confirmed = await confirmDialog(t('aiChat.replaceConfirmMessage'), {
        title: t('aiChat.replaceConfirmTitle'),
        confirmText: t('aiChat.replace'),
        cancelText: t('common.cancel'),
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
      state.error = ok ? null : t('aiChat.copyFailed');
      renderStatus();
    }
  }

  /* ---- Events ---- */

  function onEditorSelection() {
    if (document.activeElement === textarea) state.lastSelection = textarea.selectionStart;
  }

  function onPanelClick(e) {
    const btn = e.target.closest('[data-ai-action]');
    if (!btn || !panel.contains(btn)) return;
    const action = btn.dataset.aiAction;
    if (action === 'toggle') {
      state.historyCollapsed = !state.historyCollapsed;
      syncHistory();
      return;
    }
    if (action === 'pick-api') { pickApi(); return; }
    if (action === 'edit-quick') { openQuickEditor(); return; }
    if (action === 'send') { send(); return; }
    if (action === 'quick') {
      const quick = state.quickActions.find((a) => a.id === btn.dataset.quickId);
      if (!quick) return;
      // Fill only — the user reviews and sends explicitly.
      composerInput.value = quick.instruction;
      composerInput.focus();
      return;
    }
    if (action === 'replace' || action === 'insert' || action === 'copy') {
      applyMessageAction(action, btn.dataset.msgId);
    }
  }

  panel.addEventListener('click', onPanelClick);
  composerInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  });
  textarea.addEventListener('keyup', onEditorSelection);
  textarea.addEventListener('click', onEditorSelection);
  document.addEventListener('selectionchange', onEditorSelection);

  syncHistory();
  syncApi();
  renderHistory();
  renderStatus();
  ensureApis();

  return {
    destroy() {
      if (state.abortController) state.abortController.abort();
      document.removeEventListener('selectionchange', onEditorSelection);
      panel.remove();
    },
  };
}
