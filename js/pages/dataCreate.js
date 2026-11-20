// js/pages/dataCreate.js - New conversation page
//
// Two modes:
//   1) Manual:    a stack of editable turns (role toggle + content + optional thinking),
//                 plus shared metadata (title, tags, star rating, trained).
//   2) Paste bulk: a textarea where the user drops pre-formatted text and we parse it
//                  into turns.

import {
  addConversation,
  addTag,
  getAllTags,
  getAllFolders,
  getFolderTree,
  getAllAPIs,
  getAppSettings,
  resolveEffectiveContextLimit,
} from '../services/db.js';
import { escapeHtml } from '../components/layout.js';
import { renderInteractiveStars, bindInteractiveStars, syncInteractiveStars } from '../components/starRating.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import { moveTurn } from '../components/turnUtils.js';
import { renderTurnCard as renderSharedTurnCard } from '../components/turnCard.js';
import { mountEditFab } from '../components/editFab.js';
import { mountTagSelector } from '../components/tagSelector.js';
import { mountExpandButton } from '../components/expandEditor.js';
import { mountFolderSelector } from '../components/folderSelector.js';
import { renderLockToggleButton } from '../components/lockBadge.js';
import { openApiSelectorDialog } from '../components/apiSelector.js';
import { openApiDetailDialog } from '../components/apiDetailDialog.js';
import { splitJsonFile } from '../components/segmentEditor.js';
import { countChars, estimateTokens, formatEstimate } from '../services/tokenEstimate.js';
import { structureSingle, PROMPT_OVERHEAD_TOKENS } from '../services/aiStructurer.js';

const AI_LIMIT_STORAGE_KEY = 'dloom_ai_limit';
const AI_DEFAULT_LIMIT = 2000;

function loadAiLimit() {
  try {
    const raw = window.localStorage
      ? window.localStorage.getItem(AI_LIMIT_STORAGE_KEY)
      : null;
    const n = Math.round(Number(raw));
    if (Number.isFinite(n) && n > 0) return n;
  } catch (_) {
    /* storage unavailable — use default */
  }
  return AI_DEFAULT_LIMIT;
}

const state = {
  mode: 'manual',          // 'manual' | 'paste'
  turns: [
    { role: 'user', content: '', thinking: '' },
    { role: 'assistant', content: '', thinking: '' },
  ],
  title: '',
  systemPrompt: '',
  tags: [],
  starRating: 0,
  trained: false,
  folderId: null,          // current folder destination; pre-filled by caller
  locked: false,           // v6 — passed through to addConversation on save
  availableTags: [],
  availableFolders: [],
  saving: false,
  // New Data is always editing: every field is enabled on open and the
  // floating Save pill is always visible (no read-only mode, no toggle).
  // Local state for the AI assist card (Manual mode only; reset on page enter)
  ai: {
    text: '',
    limit: AI_DEFAULT_LIMIT,
    apiId: null,           // API used for this assist run (default Secondary → Primary)
    apis: [],
    busy: false,
    error: null,
    notice: null,
    pendingNewTags: [],    // AI-suggested new tag names, not yet saved (pending review)
    limitLoaded: false,
  },
};

/**
 * Shared turn renderer. New Data is always editing, so reorder/delete
 * controls always render and fields are never disabled.
 */
function renderTurnCard(turn, idx, totalCount) {
  return renderSharedTurnCard(turn, idx, totalCount, {
    editable: true,
    readonly: false,
  });
}

/* ============================================================
   Render
   ============================================================ */
function render() {
  return `
    <section class="create-page">
      <!-- Mode tabs -->
      <div class="create-tabs" role="tablist">
        <button type="button" class="create-tab ${state.mode === 'manual' ? 'is-active' : ''}"
                data-action="set-mode" data-mode="manual" role="tab"
                aria-selected="${state.mode === 'manual'}">Manual</button>
        <button type="button" class="create-tab ${state.mode === 'paste' ? 'is-active' : ''}"
                data-action="set-mode" data-mode="paste" role="tab"
                aria-selected="${state.mode === 'paste'}">Paste bulk</button>
      </div>

      ${state.mode === 'manual' ? renderManualMode() : renderPasteMode()}

      ${state.mode === 'manual'
        ? '<div id="create-edit-fab-host"></div>'
        : `<!-- Footer (paste mode keeps the plain Cancel/Save row) -->
      <div class="detail-footer">
        <button type="button" class="btn btn-ghost" id="create-cancel-btn" data-action="create-cancel">Cancel</button>
        <div class="detail-footer-right">
          <button type="button" class="btn btn-primary" id="create-save-btn" data-action="create-save">${state.saving ? 'Saving...' : 'Save'}</button>
        </div>
      </div>`}
    </section>
  `;
}

function renderManualMode() {
  return `
    <!-- AI assist: small standalone card that fills the form below (overwrite) -->
    ${renderAiAssistCard()}

    <!-- Metadata card -->
    <div class="card detail-meta-card">
      <div class="detail-field">
        <label class="detail-label">Title</label>
        <input type="text" class="detail-title-input" id="create-title"
               placeholder="Untitled..."
               value="${escapeHtml(state.title)}" />
      </div>

      <div class="detail-field">
        <label class="detail-label">Main system prompt</label>
        <textarea class="detail-textarea detail-system-prompt-area" id="create-system-prompt"
                  rows="3"
                  placeholder="e.g. You are a thoughtful story narrator. Stay in character and describe scenes vividly...">${escapeHtml(state.systemPrompt)}</textarea>
      </div>

      <div class="detail-grid">
        <div class="detail-field">
          <label class="detail-label">Star rating</label>
          <div id="create-stars">${renderInteractiveStars(state.starRating, { size: 'md' })}</div>
        </div>
      </div>

      <div class="detail-field">
        <label class="detail-label">Tags</label>
        <div class="tag-selector" id="create-tag-selector"></div>
        ${renderAiNewTags()}
      </div>

      <div class="detail-field">
        <label class="detail-label">Folder</label>
        <div class="folder-selector" id="create-folder-selector"></div>
      </div>

      <div class="detail-field detail-trained-row">
        <label class="detail-checkbox-label">
          <input type="checkbox" id="create-trained" ${state.trained ? 'checked' : ''} />
          <span>Mark as trained</span>
        </label>
      </div>
    </div>

    <!-- Turn editors (always editable on this page) -->
    <div class="detail-turns" id="create-turns">
      <div class="turns-list" id="create-turns-list">
        ${state.turns.map((turn, idx) => renderTurnCard(turn, idx, state.turns.length)).join('')}
      </div>
    </div>

    <div class="detail-turns-actions">
      <button type="button" class="btn btn-secondary" id="create-add-turn-btn">+ Add turn</button>
      <button type="button" class="btn btn-ghost btn-small" id="create-clear-turns-btn">Clear all turns</button>
    </div>
  `;
}

/* ============================================================
   AI assist card (Manual mode only)
   ============================================================ */

/**
 * Display name of the currently selected API; placeholder when unset. */
function aiSelectedApi() {
  if (state.ai.apiId == null) return null;
  return (state.ai.apis || []).find((a) => Number(a.id) === Number(state.ai.apiId)) || null;
}

function renderAiAssistCard() {
  const ai = state.ai;
  const chars = countChars(ai.text || '');
  const tokens = estimateTokens(ai.text || '');
  const api = aiSelectedApi();
  const apiLabel = api ? (api.name || 'Untitled API') : 'No API selected';
  const limit = Number(ai.limit) > 0 ? Number(ai.limit) : AI_DEFAULT_LIMIT;
  const statusHtml = ai.busy
    ? '<span class="ai-assist-status is-busy">Structuring…</span>'
    : ai.error
      ? `<span class="ai-assist-status is-error">${escapeHtml(ai.error)}</span>`
      : ai.notice
        ? `<span class="ai-assist-status is-ok">${escapeHtml(ai.notice)}</span>`
        : '<span class="ai-assist-status">Paste text or upload a .txt / .json file, then click Generate.</span>';

  return `
    <div class="card ai-assist-card" id="ai-assist-card">
      <div class="ai-assist-head">
        <span class="ai-assist-title">AI Assist</span>
        <button type="button" class="btn btn-ghost btn-extra-small ai-assist-api-btn" id="ai-assist-api-btn">
          <span class="ai-assist-api-label">API</span>
          <span class="ai-assist-api-name ${api ? '' : 'is-empty'}" id="ai-assist-api-name">${escapeHtml(apiLabel)}</span>
        </button>
      </div>
      <div class="ai-assist-body">
        <textarea class="ai-assist-input" id="ai-assist-input" rows="3"
                  placeholder="Paste a passage — AI will structure it into title / system prompt / turns / tags…"
                  spellcheck="false">${escapeHtml(ai.text || '')}</textarea>
      </div>
      <div class="ai-assist-meta">
        <span class="ai-assist-count" id="ai-assist-count">Chars ${chars}/${limit} · ${formatEstimate(tokens)} tokens</span>
        <label class="ai-assist-limit">Limit
          <input type="number" class="ai-assist-limit-input" id="ai-assist-limit"
                 min="100" step="100" inputmode="numeric" value="${limit}" />
        </label>
      </div>
      <div class="ai-assist-actions">
        <label class="btn btn-secondary btn-small ai-assist-file-btn">
          Upload .txt / .json
          <input type="file" id="ai-assist-file" accept=".txt,.json,text/plain,application/json" hidden />
        </label>
        <button type="button" class="btn btn-primary btn-small" id="ai-assist-run-btn"
                ${ai.busy ? 'disabled' : ''}>${ai.busy ? 'Working…' : 'Generate'}</button>
      </div>
      <div class="ai-assist-status-row" id="ai-assist-status">${statusHtml}</div>
    </div>
  `;
}

/**
 * AI-suggested, not-yet-saved tags: dashed highlight chip + new badge, removable before save.
 * Displayed under the Tags field in the metadata card (not in the AI card)
 * so all confirmation happens in one place next to the saved tags.
 */
function renderAiNewTags() {
  const names = Array.isArray(state.ai.pendingNewTags) ? state.ai.pendingNewTags : [];
  if (names.length === 0) return '';
  return `
    <div class="ai-new-tags" id="ai-new-tags">
      <span class="ai-new-tags-label">New tags to confirm</span>
      ${names.map((name) => `
        <span class="ai-tag-new" data-ai-new-tag="${escapeHtml(name)}">
          <span class="ai-tag-new-name">${escapeHtml(name)}</span>
          <span class="ai-tag-new-flag">new</span>
          <button type="button" class="ai-tag-new-remove" data-action="ai-remove-new-tag"
                  data-tag-name="${escapeHtml(name)}" aria-label="Remove ${escapeHtml(name)}">&times;</button>
        </span>
      `).join('')}
    </div>
  `;
}

function refreshAiCount() {
  const countEl = document.getElementById('ai-assist-count');
  if (!countEl) return;
  const ai = state.ai;
  const limit = Number(ai.limit) > 0 ? Number(ai.limit) : AI_DEFAULT_LIMIT;
  const chars = countChars(ai.text || '');
  const tokens = estimateTokens(ai.text || '');
  countEl.textContent = `Chars ${chars}/${limit} · ${formatEstimate(tokens)} tokens`;
}

function refreshAiApiName() {
  const nameEl = document.getElementById('ai-assist-api-name');
  if (!nameEl) return;
  const api = aiSelectedApi();
  nameEl.textContent = api ? (api.name || 'Untitled API') : 'No API selected';
  nameEl.classList.toggle('is-empty', !api);
}

function setAiStatus({ error = null, notice = null } = {}) {
  state.ai.error = error;
  state.ai.notice = notice;
  const host = document.getElementById('ai-assist-status');
  if (!host) return;
  if (state.ai.busy) {
    host.innerHTML = '<span class="ai-assist-status is-busy">Structuring…</span>';
  } else if (error) {
    host.innerHTML = `<span class="ai-assist-status is-error">${escapeHtml(error)}</span>`;
  } else if (notice) {
    host.innerHTML = `<span class="ai-assist-status is-ok">${escapeHtml(notice)}</span>`;
  } else {
    host.innerHTML = '<span class="ai-assist-status">Paste text or upload a .txt / .json file, then click Generate.</span>';
  }
}

function setAiBusy(busy) {
  state.ai.busy = !!busy;
  const btn = document.getElementById('ai-assist-run-btn');
  if (btn) {
    btn.disabled = !!busy;
    btn.textContent = busy ? 'Working…' : 'Generate';
  }
  if (busy) setAiStatus({});
}

function refreshAiNewTags() {
  const host = document.getElementById('ai-new-tags');
  const fresh = renderAiNewTags();
  if (host) {
    if (!fresh) {
      host.remove();
    } else {
      const tmp = document.createElement('div');
      tmp.innerHTML = fresh;
      host.replaceWith(tmp.firstElementChild);
    }
    return;
  }
  // First appearance: insert right after the Tags selector in the
  // metadata card so review happens next to the saved tags.
  if (fresh) {
    const tagSelector = document.getElementById('create-tag-selector');
    if (tagSelector) {
      const tmp = document.createElement('div');
      tmp.innerHTML = fresh;
      tagSelector.after(tmp.firstElementChild);
    }
  }
}

function persistAiLimit() {
  try {
    if (window.localStorage) {
      window.localStorage.setItem(AI_LIMIT_STORAGE_KEY, String(state.ai.limit));
    }
  } catch (_) {
    /* storage unavailable — ignore */
  }
}

/**
 * Default API: Secondary first, then Primary — read once from Settings
 * without writing back globally.
 */
async function resolveDefaultAiApiId() {
  try {
    const settings = await getAppSettings();
    if (settings.secondaryApiId != null) return Number(settings.secondaryApiId);
    if (settings.primaryApiId != null) return Number(settings.primaryApiId);
  } catch (err) {
    console.warn('[create] failed to read app settings:', err);
  }
  return null;
}

/**
 * Upload parsing: .txt is read as-is; .json reuses splitJsonFile, joining
 * multiple segments with blank lines.
 */
async function readAiUploadFile(file) {
  const raw = await file.text();
  if (/\.json$/i.test(file.name || '')) {
    const parts = splitJsonFile(raw).map((p) => String(p == null ? '' : p).trim()).filter(Boolean);
    if (parts.length === 0) return '';
    return parts.join('\n\n');
  }
  return raw;
}

function describeAiError(err) {
  if (!err) return 'Structuring failed. Please try again.';
  if (err.kind === 'config') return err.message || 'Please configure an API in Settings → API first.';
  if (err.kind === 'auth') return `${err.message || 'Authentication failed. '}Please check the key in Settings → API.`;
  return err.message || 'Structuring failed. Please try again.';
}

/**
 * Overwrite the form with the AI record:
 * title / systemPrompt fill the inputs directly; turns replace state.turns;
 * tags are matched against existing ones (case-insensitive), misses go to
 * pendingNewTags for review.
 */
function applyAiResultToForm(result) {
  const rec = result || {};
  state.title = String(rec.title || '').trim() || 'Untitled';
  state.systemPrompt = String(rec.systemPrompt || '');

  const turns = Array.isArray(rec.conversations) ? rec.conversations : [];
  state.turns = turns.length > 0
    ? turns.map((t) => ({
        role: ['system', 'user', 'assistant'].includes(t.role) ? t.role : 'user',
        content: t.content || '',
        thinking: t.role === 'assistant' ? (t.thinking || '') : '',
      }))
    : [{ role: 'user', content: '', thinking: '' }];

  // tags: hits become ids, misses go to pending review
  const nameOf = (t) => String((t && t.name) || '').trim();
  const lowerOf = (t) => nameOf(t).toLowerCase();
  const matchedIds = [];
  const pending = [];
  const seenPending = new Set();
  for (const rawName of rec.tags || []) {
    const name = String(rawName == null ? '' : rawName).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const hit = (state.availableTags || []).find((t) => lowerOf(t) === key);
    if (hit) {
      if (!matchedIds.includes(hit.id)) matchedIds.push(hit.id);
      continue;
    }
    if (!seenPending.has(key)) {
      seenPending.add(key);
      pending.push(name);
    }
  }
  state.tags = matchedIds;
  state.ai.pendingNewTags = pending;

  // Fill the visible controls
  const titleInput = document.getElementById('create-title');
  if (titleInput) titleInput.value = state.title;
  const sysInput = document.getElementById('create-system-prompt');
  if (sysInput) sysInput.value = state.systemPrompt;
  rerenderTurns();
  rerenderTurnExpandButtons();
  // Tags: the mount below rebuilds the row.
  const tagHost = document.getElementById('create-tag-selector');
  if (tagHost) {
    tagHost.innerHTML = '';
    if (state.tagController && typeof state.tagController.destroy === 'function') {
      try { state.tagController.destroy(); } catch (_) { /* ignore */ }
      state.tagController = null;
    }
    state.tagController = mountTagSelector({
      container: tagHost,
      allTags: state.availableTags || [],
      selectedIds: state.tags || [],
      onChange: (ids) => {
        state.tags = ids;
      },
      onTagCreated: (tag) => {
        if (!state.availableTags.some((t) => t.id === tag.id)) state.availableTags.push(tag);
        window.__dataLoomTagsDirty = true;
      },
    });
  }
  // Stars: sync the mounted widget instead of rebuilding it (keeps the
  // single click listener intact).
  const starsHost = document.getElementById('create-stars');
  if (starsHost) syncInteractiveStars(starsHost, state.starRating || 0);
  refreshAiNewTags();
}

/**
 * Main AI assist flow: guards (empty text / char limit / context) → structureSingle → overwrite fill.
 */
async function runAiAssist() {
  if (state.ai.busy) return;
  const text = String(state.ai.text || '').trim();
  if (!text) {
    setAiStatus({ error: 'Paste or upload some text first.' });
    return;
  }
  const limit = Number(state.ai.limit) > 0 ? Number(state.ai.limit) : AI_DEFAULT_LIMIT;
  const chars = countChars(text);
  if (chars > limit) {
    setAiStatus({ error: `Chars ${chars} exceed the limit ${limit}. Trim the text or raise the limit.` });
    return;
  }
  if ((state.ai.apis || []).length === 0) {
    try {
      state.ai.apis = await getAllAPIs();
    } catch (err) {
      console.warn('[create] failed to load apis:', err);
      state.ai.apis = [];
    }
  }
  const api = aiSelectedApi();
  if (!api) {
    setAiStatus({ error: 'No API configured. Add one in Settings → API and bind Secondary (or Primary) first.' });
    await alertDialog('No API available. Please configure one in Settings → API first.', { title: 'Missing API' });
    return;
  }
  // Context-window guard: fail fast when the prompt cannot fit the model.
  try {
    const resolved = await resolveEffectiveContextLimit(api);
    if (resolved && resolved.limit > 0) {
      const needed = estimateTokens(text) + PROMPT_OVERHEAD_TOKENS;
      if (needed > resolved.limit) {
        setAiStatus({ error: `This text needs ~${needed} tokens, over the model limit ${resolved.limit}. Please trim it.` });
        return;
      }
    }
  } catch (err) {
    console.warn('[create] context guard failed:', err);
  }

  setAiBusy(true);
  try {
    const existingTags = (state.availableTags || [])
      .map((t) => String((t && t.name) || '').trim())
      .filter(Boolean);
    const result = await structureSingle(api, text, { existingTags });
    applyAiResultToForm(result);
    const turnCount = Array.isArray(result.conversations) ? result.conversations.length : 0;
    const newCount = (state.ai.pendingNewTags || []).length;
    setAiStatus({
      notice: `Filled: ${turnCount} turn${turnCount === 1 ? '' : 's'}${newCount > 0 ? `, ${newCount} new tag${newCount === 1 ? '' : 's'} to confirm` : ''}. Please review before saving.`,
    });
  } catch (err) {
    console.error('[create] AI assist failed:', err);
    setAiStatus({ error: describeAiError(err) });
  } finally {
    setAiBusy(false);
  }
}

/**
 * Clicking × on a new-tag chip: only removes the pending item, never touches saved tags.
 */
function removeAiPendingTag(name) {
  const key = String(name == null ? '' : name);
  state.ai.pendingNewTags = (state.ai.pendingNewTags || []).filter((t) => t !== key);
  refreshAiNewTags();
}

/**
 * Re-mount the fullscreen buttons on all turn textareas (DOM is rebuilt after AI fill).
 */
function rerenderTurnExpandButtons() {
  const root = document.getElementById('page-container');
  if (!root) return;
  root.querySelectorAll('#create-turns textarea[data-field]').forEach((ta) => {
    const field = ta.dataset.field;
    mountExpandButton(ta, { label: field === 'thinking' ? 'Thinking' : 'Content' });
  });
}

function renderPasteMode() {
  return `
    <div class="card create-paste-card">
      <p style="color: var(--color-text-secondary); font-size: var(--text-sm); line-height: var(--leading-relaxed); margin-bottom: var(--space-md);">
        Drop a role-play transcript below. Each line that starts with a role prefix will start a new turn; lines
        without a prefix continue the current turn. Tags can be set after parsing.
      </p>
      <textarea id="create-paste-input" class="create-paste-input"
                placeholder="Paste transcript here..."
                rows="14"></textarea>
      <div style="display: flex; gap: var(--space-sm); margin-top: var(--space-md); flex-wrap: wrap;">
        <button type="button" class="btn btn-secondary" id="create-parse-btn">Parse \u2192 preview</button>
        <button type="button" class="btn btn-ghost btn-small" id="create-clear-paste-btn">Clear input</button>
      </div>

      <div id="create-paste-preview" class="create-paste-preview"></div>
    </div>
  `;
}

function parseBulkText(raw) {
  const turns = [];
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');

  // Patterns we accept as role prefixes
  const userPatterns      = /^(?:user|u|user::|User|USER|\u7528\u6237|\uFF0Auser|\[user\]|\u3010user\u3010)\s*[:\uff1a]\s*/i;
  const assistantPatterns = /^(?:assistant|a|ai|Assistant|ASSISTANT|\u52a9\u624b|\uFF0Aassistant|\[assistant\]|\u3010assistant\u3010)\s*[:\uff1a]\s*/i;
  const systemPatterns    = /^(?:system|s|sys|system::|System|SYSTEM|\u7cfb\u7edf|\uFF0Asystem|\[system\]|\u3010system\u3010)\s*[:\uff1a]\s*/i;
  const thinkPatterns     = /^(?:thinking|think|t|ooc|\u601d\u7ef4\u94fe|\u3010think\u3010|\[think\]|cot)\s*[:\uff1a]\s*/i;

  let current = null;
  function flush() {
    if (current) {
      current.content = current.content.trim();
      current.thinking = current.thinking.trim();
      if (current.content || current.thinking) turns.push(current);
    }
  }
  function newTurn(role) {
    flush();
    current = { role, content: '', thinking: '' };
  }

  for (const line of lines) {
    if (line.trim() === '' && current && current.content === '') {
      // Skip leading blank lines (do not start a new turn)
      continue;
    }
    if (userPatterns.test(line)) {
      const content = line.replace(userPatterns, '');
      newTurn('user');
      if (current.content) current.content += '\n';
      current.content += content;
    } else if (assistantPatterns.test(line)) {
      const content = line.replace(assistantPatterns, '');
      newTurn('assistant');
      if (current.content) current.content += '\n';
      current.content += content;
    } else if (systemPatterns.test(line)) {
      const content = line.replace(systemPatterns, '');
      newTurn('system');
      if (current.content) current.content += '\n';
      current.content += content;
    } else if (thinkPatterns.test(line)) {
      const content = line.replace(thinkPatterns, '');
      // Thinking only belongs to assistant turns. If the current turn is
      // null or is a user / system turn, flush it and start a new
      // assistant turn so the think: prefix always lands on an assistant.
      if (!current || current.role !== 'assistant') {
        newTurn('assistant');
      }
      if (current.thinking) current.thinking += '\n';
      current.thinking += content;
    } else {
      if (!current) current = { role: 'user', content: '', thinking: '' };
      if (current.content) current.content += '\n';
      current.content += line;
    }
  }
  flush();

  // Drop empty turns
  return turns.filter((t) => t.content || t.thinking);
}

function renderPastePreview(turns) {
  const container = document.getElementById('create-paste-preview');
  if (!container) return;
  if (!turns || turns.length === 0) {
    container.innerHTML = `<p style="color: var(--color-text-tertiary); font-style: italic; margin-top: var(--space-md);">No turns detected. Add some lines prefixed with <code>user:</code> or <code>assistant:</code>.</p>`;
    container.dataset.turns = '[]';
    return;
  }

  container.innerHTML = `
    <div class="create-paste-preview-header">
      <strong>Preview</strong> &middot; ${turns.length} ${turns.length === 1 ? 'turn' : 'turns'} detected
      <button type="button" class="btn btn-secondary btn-small create-paste-preview-apply" id="create-paste-apply">Use these turns</button>
    </div>
    <div class="create-paste-preview-list">
      ${turns.map((t, i) => `
        <div class="create-paste-preview-item">
          <span class="create-paste-preview-role" data-role="${escapeHtml(t.role)}">${escapeHtml(t.role)}</span>
          <div class="create-paste-preview-text">
            ${t.thinking ? `<div class="create-paste-preview-thinking">${escapeHtml(t.thinking)}</div>` : ''}
            <div>${escapeHtml(t.content)}</div>
          </div>
        </div>
      `).join('')}
    </div>
  `;
  container.dataset.turns = JSON.stringify(turns);
}

/* ============================================================
   Event bindings
   ============================================================ */
// Module-scoped handler references so we can re-attach the root delegated
// click listener on every bindEvents() call without stacking duplicates.
// Root delegated handlers survive #page-container innerHTML replacement
// (only the children change, not the root element), so they must be bound
// exactly once per page lifetime.
let _rootClickHandler = null;

async function onCreateCancel(root) {
  const hasContent = state.title || state.tags.length > 0 ||
    state.turns.some((t) => t.content || t.thinking) ||
    (state.mode === 'paste' && root.querySelector('#create-paste-input')?.value.trim());
  if (hasContent) {
    const ok = await confirmDialog('Discard this new conversation?', {
      title: 'Discard?',
      confirmText: 'Discard',
      confirmVariant: 'danger',
    });
    if (!ok) return;
  }
  window.DataLoom.navigateTo('dataList', { replace: true });
}

async function onCreateSave(root) {
  if (state.saving) return;
  // Save can come from the paste-mode footer (has data-action) or the
  // manual-mode FAB (no footer in DOM). Prefer the in-DOM button when
  // present so its label flips; otherwise just drive the FAB state.
  const saveBtn = root ? root.querySelector('#create-save-btn') : null;
  let turnsToSave = [];
  let titleToSave = state.title;
  if (state.mode === 'manual') {
    turnsToSave = state.turns.filter((t) => t.content && t.content.trim());
  } else {
    const dataset = document.getElementById('create-paste-preview');
    const json = dataset && dataset.dataset && dataset.dataset.turns;
    turnsToSave = json ? JSON.parse(json) : [];
    if (!titleToSave && turnsToSave.length > 0) {
      const firstUser = turnsToSave.find((t) => t.role === 'user');
      titleToSave = firstUser && firstUser.content ? firstUser.content.split('\n')[0].slice(0, 50) : 'New conversation';
    }
  }

  if (!titleToSave || !titleToSave.trim()) {
    await alertDialog('Please add a title first.', { title: 'Title required' });
    return;
  }
  if (turnsToSave.length === 0) {
    await alertDialog('Add at least one turn with content first.', { title: 'No turns' });
    return;
  }

  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
  }
  state.saving = true;
  mountFab();
  try {
    // Manual + AI assist: first persist the kept pending new tags, then merge with existing tag ids.
    // A new-tag chip deleted before save is never created — discarding the assist leaves no orphan tags.
    let tagIdsToSave = Array.isArray(state.tags) ? state.tags.slice() : [];
    if (state.mode === 'manual') {
      const created = new Map();
      for (const name of state.ai.pendingNewTags || []) {
        const trimmed = String(name == null ? '' : name).trim();
        if (!trimmed) continue;
        const key = trimmed.toLowerCase();
        if (created.has(key)) {
          if (!tagIdsToSave.includes(created.get(key))) tagIdsToSave.push(created.get(key));
          continue;
        }
        const existing = (state.availableTags || []).find(
          (t) => String(t.name || '').trim().toLowerCase() === key
        );
        if (existing) {
          created.set(key, existing.id);
          if (!tagIdsToSave.includes(existing.id)) tagIdsToSave.push(existing.id);
          continue;
        }
        try {
          const tag = await addTag(trimmed);
          state.availableTags.push(tag);
          window.__dataLoomTagsDirty = true;
          created.set(key, tag.id);
          tagIdsToSave.push(tag.id);
        } catch (err) {
          // Race / duplicate-name fallback: on DUPLICATE_TAG fall back to matching existing
          if (err && err.code === 'DUPLICATE_TAG') {
            const dupe = (state.availableTags || []).find(
              (t) => String(t.name || '').trim().toLowerCase() === key
            );
            if (dupe && !tagIdsToSave.includes(dupe.id)) tagIdsToSave.push(dupe.id);
          } else {
            throw err;
          }
        }
      }
      state.ai.pendingNewTags = [];
      refreshAiNewTags();
    }
    await addConversation({
      title: titleToSave.trim(),
      systemPrompt: state.systemPrompt || '',
      conversations: turnsToSave.map((t) => ({
        role: t.role,
        content: t.content || '',
        // thinking only persists for assistant turns; force-empty for
        // user / system so the DB doesn't keep stale values from before
        // this rule existed.
        thinking: t.role === 'assistant' ? (t.thinking || '') : '',
      })),
      tags: tagIdsToSave,
      starRating: state.starRating || 0,
      trained: !!state.trained,
      folderId: state.folderId == null ? null : state.folderId,
      // v6: pass the user-set lock flag through to the new record. The
      // user can always toggle it from the detail page after save.
      locked: !!state.locked,
    });

    const listMod = window.__dataListModule;
    if (listMod && typeof listMod.refresh === 'function') {
      await listMod.refresh();
    }
    if (saveBtn) saveBtn.textContent = 'Saved \u2713';
    state.saving = false;
    mountFab();
    setTimeout(() => {
      window.DataLoom.navigateTo('dataList', { replace: true });
    }, 350);
  } catch (err) {
    console.error('[create] save failed:', err);
    state.saving = false;
    mountFab();
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
    await alertDialog('Failed to save. Please try again.', { title: 'Error' });
  }
}

function bindEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // --- Root delegated handlers: bind once per page lifetime. ---
  // The root element (#page-container) itself is preserved across re-renders
  // (mode toggle, parse-then-rerender), so re-binding would fire handlers
  // multiple times. Only the inner HTML is replaced, so we use a single
  // delegated click handler that dispatches by [data-action].
  if (!_rootClickHandler) {
    _rootClickHandler = (e) => {
      // Mode tab switch (manual / paste). rerender() rebinds
      // mode-specific listeners itself, so no extra bindEvents() here.
      const tab = e.target.closest('[data-action="set-mode"]');
      if (tab) {
        const newMode = tab.dataset.mode;
        if (newMode === state.mode) return;
        if (newMode === 'manual' && state.mode === 'paste') {
          // leave it; just swap view
        }
        state.mode = newMode;
        rerender();
        return;
      }

      // Footer buttons (paste mode only — manual mode uses the FAB)
      const cancelBtn = e.target.closest('[data-action="create-cancel"]');
      if (cancelBtn) {
        e.preventDefault();
        onCreateCancel(root);
        return;
      }
      const saveBtn = e.target.closest('[data-action="create-save"]');
      if (saveBtn) {
        e.preventDefault();
        onCreateSave(root);
        return;
      }

      // Removing a pending AI new-tag chip (delegated on root, survives card re-render)
      const aiRemove = e.target.closest('[data-action="ai-remove-new-tag"]');
      if (aiRemove) {
        e.preventDefault();
        removeAiPendingTag(aiRemove.dataset.tagName);
        return;
      }
    };
    root.addEventListener('click', _rootClickHandler);
  }

  // Mode-specific bindings (always re-bind; children are recreated on rerender)
  if (state.mode === 'manual') {
    bindManualEvents(root);
  } else {
    bindPasteEvents(root);
  }
}

function bindManualEvents(root) {
  // Title
  const titleInput = root.querySelector('#create-title');
  titleInput.addEventListener('input', () => {
    state.title = titleInput.value;
  });

  // Main system prompt
  const systemPromptInput = root.querySelector('#create-system-prompt');
  if (systemPromptInput) {
    systemPromptInput.addEventListener('input', () => {
      state.systemPrompt = systemPromptInput.value;
    });
  }

  // Trained
  const trainedCheckbox = root.querySelector('#create-trained');
  trainedCheckbox.addEventListener('change', () => {
    state.trained = trainedCheckbox.checked;
  });

  // Stars: always interactive on this page.
  const starsContainer = root.querySelector('#create-stars');
  starsContainer.innerHTML = renderInteractiveStars(state.starRating, { size: 'md' });
  starsContainer.dataset.ratingValue = String(state.starRating || 0);
  bindInteractiveStars(starsContainer, (val) => {
    state.starRating = val;
  });

  // (Tag toggle + Add tag button have been replaced by mountTagSelector in mount().)

  // Turn-level events. All controls always render (see renderTurnCard),
  // so no edit-mode guard is needed.
  const turnsRoot = root.querySelector('#create-turns');
  turnsRoot.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-action="remove-turn"]');
    if (removeBtn) {
      const card = removeBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      state.turns.splice(idx, 1);
      rerenderTurns();
      return;
    }
    const toggleBtn = e.target.closest('[data-action="toggle-thinking"]');
    if (toggleBtn) {
      const card = toggleBtn.closest('.turn-card');
      const area = card.querySelector('.turn-thinking-area');
      if (!area) return;
      // Pure view toggle: fold/unfold without touching data.
      const isHidden = area.classList.toggle('hidden');
      const chevron = toggleBtn.querySelector('.turn-thinking-chevron');
      if (chevron) chevron.textContent = isHidden ? '\u25B8' : '\u25BE';
      toggleBtn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
      return;
    }
    const roleBtn = e.target.closest('[data-action="set-role"]');
    if (roleBtn) {
      const card = roleBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const role = roleBtn.dataset.role;
      state.turns[idx].role = role;
      // Rerender the whole turns list so the thinking field appears or
      // disappears based on the new role (only assistant renders it).
      // The thinking string is intentionally NOT cleared here so a user
      // who writes thinking while in assistant, then accidentally flips
      // to user, doesn't lose the text - flipping back restores it.
      rerenderTurns();
      return;
    }

    // Reorder: move the current turn up (delta = -1) or down (delta = +1)
    // by swapping with its neighbour in state.turns. Boundary buttons
    // carry aria-disabled="true" so we can no-op without a separate
    // "is this the first / last card" check. After the swap we
    // rerender the whole list so the per-card "Turn N" label, the new
    // aria-disabled state, and the .turn-reorder-btn data-turn-idx
    // attributes all line up again. Unlike dataDetail.js we do NOT
    // call markDirty() here because the New Data page has no dirty
    // concept — the form is always "the in-progress record" until the
    // user presses Save.
    const moveUp = e.target.closest('[data-action="move-turn-up"]');
    const moveDown = e.target.closest('[data-action="move-turn-down"]');
    if (moveUp || moveDown) {
      e.preventDefault();
      const btn = moveUp || moveDown;
      if (btn.getAttribute('aria-disabled') === 'true') return;
      const idx = Number(btn.dataset.turnIdx);
      const delta = moveUp ? -1 : 1;
      if (moveTurn(state.turns, idx, delta)) {
        rerenderTurns();
      }
      return;
    }
  });

  turnsRoot.addEventListener('input', (e) => {
    if (e.target.matches('textarea[data-field]')) {
      const card = e.target.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const field = e.target.dataset.field;
      state.turns[idx][field] = e.target.value;
    }
  });

  // Add turn
  const addTurnBtn = root.querySelector('#create-add-turn-btn');
  if (addTurnBtn) {
    addTurnBtn.addEventListener('click', () => {
      const lastTurn = state.turns[state.turns.length - 1];
      const newRole = lastTurn && lastTurn.role === 'user' ? 'assistant' : 'user';
      state.turns.push({ role: newRole, content: '', thinking: '' });
      rerenderTurns();
    });
  }

  // Clear all turns
  const clearBtn = root.querySelector('#create-clear-turns-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      const ok = await confirmDialog('Clear all current turns?', {
        title: 'Clear turns?',
        confirmText: 'Clear',
        confirmVariant: 'danger',
      });
      if (!ok) return;
      state.turns = [{ role: 'user', content: '', thinking: '' }];
      rerenderTurns();
    });
  }

  // Mount tag chip selector (popover-driven add/remove).
  const tagSelectorEl = root.querySelector('#create-tag-selector');
  if (tagSelectorEl) {
    if (state.tagController && typeof state.tagController.destroy === 'function') {
      try { state.tagController.destroy(); } catch (_) { /* ignore */ }
    }
    state.tagController = mountTagSelector({
      container: tagSelectorEl,
      allTags: state.availableTags || [],
      selectedIds: state.tags || [],
      onChange: (ids) => {
        state.tags = ids;
      },
      onTagCreated: (tag) => {
        if (!state.availableTags.some((t) => t.id === tag.id)) state.availableTags.push(tag);
        window.__dataLoomTagsDirty = true;
      },
    });
  }

  // Mount folder selector
  const folderSelectorEl = root.querySelector('#create-folder-selector');
  if (folderSelectorEl) {
    if (state.folderController && typeof state.folderController.destroy === 'function') {
      try { state.folderController.destroy(); } catch (_) { /* ignore */ }
    }
    state.folderController = mountFolderSelector({
      container: folderSelectorEl,
      allFolders: state.availableFolders || [],
      selectedId: state.folderId,
      onChange: (id) => {
        state.folderId = id == null ? null : id;
      },
      onFolderCreated: (folder) => {
        if (!state.availableFolders.some((f) => f.id === folder.id)) state.availableFolders.push(folder);
        window.__dataLoomFoldersDirty = true;
      },
    });
  }

  // Fullscreen edit buttons
  const systemPromptTa = root.querySelector('#create-system-prompt');
  if (systemPromptTa) mountExpandButton(systemPromptTa, { label: 'Main system prompt' });

  root.querySelectorAll('#create-turns textarea[data-field]').forEach((ta) => {
    const field = ta.dataset.field;
    const label = field === 'thinking' ? 'Thinking' : 'Content';
    mountExpandButton(ta, { label });
  });

  bindAiAssistEvents(root);
}

/**
 * AI assist card events: input syncs the count, limit persists, file read, API switch, generate.
 */
function bindAiAssistEvents(root) {
  const input = root.querySelector('#ai-assist-input');
  if (input) {
    // Restore the _expandMounted marker: AI fill rebuilds the textarea, stale markers
    // on destroyed nodes are harmless; mount once here for the current card input.
    mountExpandButton(input, { label: 'AI Assist' });
    input.addEventListener('input', () => {
      state.ai.text = input.value;
      refreshAiCount();
      if (state.ai.error || state.ai.notice) setAiStatus({});
    });
  }

  const limitInput = root.querySelector('#ai-assist-limit');
  if (limitInput) {
    limitInput.addEventListener('change', () => {
      const n = Math.round(Number(limitInput.value));
      if (Number.isFinite(n) && n > 0) {
        state.ai.limit = n;
      } else {
        state.ai.limit = AI_DEFAULT_LIMIT;
      }
      limitInput.value = String(state.ai.limit);
      persistAiLimit();
      refreshAiCount();
    });
  }

  const fileInput = root.querySelector('#ai-assist-file');
  if (fileInput) {
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const text = await readAiUploadFile(file);
        if (!String(text || '').trim()) {
          await alertDialog('This file is empty — nothing to structure.', { title: 'Empty file' });
          return;
        }
        state.ai.text = text;
        if (input) input.value = text;
        refreshAiCount();
        setAiStatus({ notice: `Loaded “${file.name}”. Check the char count, then click Generate.` });
      } catch (err) {
        console.error('[create] AI file read failed:', err);
        await alertDialog('Failed to read the file. Please try again.', { title: 'Read failed' });
      }
      fileInput.value = '';
    });
  }

  const apiBtn = root.querySelector('#ai-assist-api-btn');
  if (apiBtn) {
    apiBtn.addEventListener('click', async () => {
      try {
        if ((state.ai.apis || []).length === 0) {
          state.ai.apis = await getAllAPIs();
        }
      } catch (err) {
        console.warn('[create] failed to load apis:', err);
        state.ai.apis = [];
      }
      if ((state.ai.apis || []).length === 0) {
        await alertDialog('No API configured yet. Add one in Settings → API first.', { title: 'Missing API' });
        return;
      }
      let contextGroups = [];
      try {
        const mod = await import('../components/contextLimitsCard.js');
        contextGroups = mod.getContextGroups();
      } catch (err) {
        console.warn('[create] context groups unavailable:', err);
      }
      await openApiSelectorDialog({
        apis: state.ai.apis,
        contextGroups,
        selectedId: state.ai.apiId,
        title: 'API used for this assist',
        confirmText: 'Use this API',
        onSelect: async (api) => {
          // Session-only choice; never writes back the global Primary / Secondary binding
          state.ai.apiId = api ? Number(api.id) : null;
          refreshAiApiName();
        },
        onEdit: async (api) => {
          await openApiDetailDialog({ api });
          try {
            state.ai.apis = await getAllAPIs();
          } catch (err) {
            console.warn('[create] failed to reload apis:', err);
            state.ai.apis = [];
          }
          // The edited API may have been deleted — clear the selection if it's gone.
          if (state.ai.apiId != null && !(state.ai.apis || []).some((a) => Number(a.id) === Number(state.ai.apiId))) {
            state.ai.apiId = null;
          }
          refreshAiApiName();
        },
        onNew: async () => {
          const created = await openApiDetailDialog({});
          try {
            state.ai.apis = await getAllAPIs();
          } catch (err) {
            console.warn('[create] failed to reload apis:', err);
            state.ai.apis = [];
          }
          // Auto-pick the API the user just created.
          if (created && created.id != null) state.ai.apiId = Number(created.id);
          refreshAiApiName();
        },
      });
    });
  }

  const runBtn = root.querySelector('#ai-assist-run-btn');
  if (runBtn) {
    runBtn.addEventListener('click', () => {
      runAiAssist();
    });
  }
}

function bindPasteEvents(root) {
  const parseBtn = root.querySelector('#create-parse-btn');
  const input = root.querySelector('#create-paste-input');
  const clearBtn = root.querySelector('#create-clear-paste-btn');

  parseBtn.addEventListener('click', () => {
    const turns = parseBulkText(input.value);
    renderPastePreview(turns);

    // Re-bind apply button after re-rendering preview
    const applyBtn = document.getElementById('create-paste-apply');
    if (applyBtn) {
      applyBtn.addEventListener('click', () => {
        const dataset = document.getElementById('create-paste-preview');
        const json = dataset && dataset.dataset && dataset.dataset.turns;
        const parsed = json ? JSON.parse(json) : [];
        if (parsed.length === 0) {
          alertDialog('Nothing parsed yet.', { title: 'Hint' });
          return;
        }
        state.turns = parsed;
        state.mode = 'manual';
        rerender();
      });
    }
  });

    if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      input.value = '';
      const preview = document.getElementById('create-paste-preview');
      if (preview) {
        preview.innerHTML = '';
        delete preview.dataset.turns;
      }
      input.focus();
    });
  }

  // Fullscreen edit button
  const pasteTa = root.querySelector('#create-paste-input');
  if (pasteTa) mountExpandButton(pasteTa, { label: 'Paste bulk' });
}

function rerender() {
  const container = document.getElementById('page-container');
  if (!container) return;
  // Tear down tag / folder selector controllers before swapping innerHTML
  // (they hold document-level listeners + popover roots).
  if (state.tagController && typeof state.tagController.destroy === 'function') {
    try { state.tagController.destroy(); } catch (_) { /* ignore */ }
    state.tagController = null;
  }
  if (state.folderController && typeof state.folderController.destroy === 'function') {
    try { state.folderController.destroy(); } catch (_) { /* ignore */ }
    state.folderController = null;
  }
  const tagHost = container.querySelector('#create-tag-selector');
  if (tagHost && tagHost.dataset.tagSelectorId) delete tagHost.dataset.tagSelectorId;
  const folderHost = container.querySelector('#create-folder-selector');
  if (folderHost && folderHost.dataset.folderSelectorId) delete folderHost.dataset.folderSelectorId;
  container.innerHTML = render();
  // Mode tabs live inside the replaced HTML; bind first so the
  // delegated root handler exists before mountFab/sync touch the DOM.
  // (bindEvents guards the root listener against duplicates.)
  bindEvents();
  mountFab();
}

function rerenderTurns() {
  const wrap = document.getElementById('create-turns-list');
  if (!wrap) return;
  wrap.innerHTML = state.turns.map((turn, idx) => renderTurnCard(turn, idx, state.turns.length)).join('');
  // Re-mount fullscreen buttons on the fresh textareas (same reason as detail).
  const root = document.getElementById('page-container');
  if (root) {
    root.querySelectorAll('#create-turns textarea[data-field]').forEach((ta) => {
      mountExpandButton(ta, { label: ta.dataset.field === 'thinking' ? 'Thinking' : 'Content' });
    });
  }
}

// Floating Save pill (manual mode only): New Data is always editing,
// so there is no toggle button and no Cancel — just a persistent Save.
// Paste mode keeps its own footer row.
function mountFab() {
  const host = document.getElementById('create-edit-fab-host');
  if (!host) return;
  if (state.mode !== 'manual') {
    host.innerHTML = '';
    return;
  }
  mountEditFab({
    host,
    isEditing: true,
    toggle: false,
    includeDelete: false,
    includeCancel: false,
    canSave: !state.saving,
    saving: state.saving,
    disabled: false,
    callbacks: {
      onAction: (action) => {
        if (action !== 'save') return;
        const root = document.getElementById('page-container');
        onCreateSave(root);
      },
    },
  });
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  title: 'New Data',
  // The lock toggle is rendered into a slot on mount (see mount()) so
  // the SVG + aria-pressed reflect the current state.locked. The slot
  // is empty in the static rightHtml because we don't have a record id
  // until the user has saved.
  header: {
    title: 'New Data',
    showBack: true,
    backRoute: 'dataList',
    rightHtml: '<span id="create-lock-toggle-slot"></span>',
  },

  async render(params = {}) {
    // Reset state when entering: always editing, no read-only mode.
    state.mode = 'manual';
    state.turns = [
      { role: 'user', content: '', thinking: '' },
      { role: 'assistant', content: '', thinking: '' },
    ];
    state.title = '';
    state.tags = [];
    state.starRating = 0;
    state.trained = false;
    state.saving = false;
    state.locked = false; // v6 — every fresh New Data page starts unlocked
    // Folder pre-fill: caller passes folderId in params (used by dataList
    // when "+ New data" is tapped inside a folder view). Falls back to
    // null when there's no context.
    state.folderId = params && params.folderId != null ? Number(params.folderId) : null;
    // AI card local state: clear input + result on each page enter, limit reads the persisted value
    state.ai = {
      text: '',
      limit: loadAiLimit(),
      apiId: null,
      apis: [],
      busy: false,
      error: null,
      notice: null,
      pendingNewTags: [],
      limitLoaded: true,
    };

    try {
      const [tags, folders, apis] = await Promise.all([
        getAllTags(),
        getAllFolders(),
        getAllAPIs().catch(() => []),
      ]);
      state.availableTags = tags;
      state.availableFolders = folders;
      state.ai.apis = Array.isArray(apis) ? apis : [];
    } catch (err) {
      console.warn('[create] failed to load tags/folders:', err);
      state.availableTags = [];
      state.availableFolders = [];
      state.ai.apis = [];
    }
    state.ai.apiId = await resolveDefaultAiApiId();

    return render();
  },

  async mount() {
    bindEvents();
    mountFab();
    // Render the lock toggle into the header slot. The toggle is purely
    // client-side here (no DB id yet) — the click handler flips
    // state.locked and re-renders the button so the SVG/aria-pressed
    // match the new state. The actual persistence happens in save() via
    // the `locked` field passed to addConversation.
    mountCreateLockToggle();
  },
};

/**
 * Mount (or re-mount) the lock toggle button in the New Data header.
 * Bound separately so the click handler can re-call itself after each
 * toggle without depending on arguments.callee (which is disallowed in
 * strict mode under modules).
 */
function mountCreateLockToggle() {
  const slot = document.getElementById('create-lock-toggle-slot');
  if (!slot) return;
  slot.innerHTML = renderLockToggleButton({
    locked: !!state.locked,
    id: 'create-lock-toggle',
    kind: 'conversation',
  });
  const btn = document.getElementById('create-lock-toggle');
  if (!btn) return;
  btn.addEventListener('click', () => {
    state.locked = !state.locked;
    mountCreateLockToggle();
  });
}
