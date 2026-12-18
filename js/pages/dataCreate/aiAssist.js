// js/pages/dataCreate/aiAssist.js - AI Assist card (Manual mode only)
//
// Card that turns a pasted passage into title / system prompt / turns /
// tags via structureSingle(), then overwrites the form below. Suggested
// tags that don't exist yet become "pending" chips in the metadata card
// (renderPendingTags) and are only persisted on Save.
//
// Cross-module: the manual-mode turn list and tag selector are shared, so
// the page shell passes hooks (renderTurns / onResultApplied / refreshExpandButtons)
// rather than this module importing manualMode.js back.

import { getAllAPIs, getAppSettings, resolveEffectiveContextLimit } from '../../services/db.js';
import { escapeHtml } from '../../components/layout.js';
import { renderAiEntryTitle } from '../../components/aiIcon.js';
import { alertDialog } from '../../components/dialog.js';
import { openApiSelectorDialog } from '../../components/apiSelector.js';
import { openApiDetailDialog } from '../../components/apiDetailDialog.js';
import { mountExpandButton } from '../../components/expandEditor.js';
import { syncInteractiveStars } from '../../components/starRating.js';
import { splitJsonFile } from '../../components/segmentEditor.js';
import { countChars, estimateTokens, formatEstimate } from '../../services/tokenEstimate.js';
import { structureSingle, PROMPT_OVERHEAD_TOKENS } from '../../services/aiStructurer.js';
import { state, AI_DEFAULT_LIMIT, saveAiLimit } from './state.js';
import { t } from '../../i18n.js';

/* ============================================================
   Markup
   ============================================================ */

/** Display name of the currently selected API; null when unset. */
function aiSelectedApi() {
  if (state.ai.apiId == null) return null;
  return (state.ai.apis || []).find((a) => Number(a.id) === Number(state.ai.apiId)) || null;
}

export function renderAiAssistCard() {
  const ai = state.ai;
  const chars = countChars(ai.text || '');
  const tokens = estimateTokens(ai.text || '');
  const api = aiSelectedApi();
  const apiLabel = api ? (api.name || t('settingsApis.untitledApi')) : t('createAi.noApiSelected');
  const limit = Number(ai.limit) > 0 ? Number(ai.limit) : AI_DEFAULT_LIMIT;
  const statusHtml = ai.busy
    ? `<span class="ai-assist-status is-busy">${t('createAi.structuring')}</span>`
    : ai.error
      ? `<span class="ai-assist-status is-error">${escapeHtml(ai.error)}</span>`
      : ai.notice
        ? `<span class="ai-assist-status is-ok">${escapeHtml(ai.notice)}</span>`
        : `<span class="ai-assist-status">${t('createAi.idleHint')}</span>`;

  return `
    <div class="card ai-assist-card" id="ai-assist-card">
      <div class="ai-assist-head">
        <span class="ai-assist-title">${renderAiEntryTitle('AI Assist')}</span>
        <button type="button" class="btn btn-ghost btn-extra-small api-pill-btn" id="ai-assist-api-btn">
          <span class="api-pill-label">API</span>
          <span class="api-pill-name ${api ? '' : 'is-empty'}" id="ai-assist-api-name">${escapeHtml(apiLabel)}</span>
        </button>
      </div>
      <div class="ai-assist-body">
        <textarea class="ai-assist-input" id="ai-assist-input" rows="3"
                  placeholder="${t('createAi.inputPlaceholder')}"
                  spellcheck="false">${escapeHtml(ai.text || '')}</textarea>
      </div>
      <div class="ai-assist-meta">
        <span class="ai-assist-count" id="ai-assist-count">${t('createAi.charCount', { chars, limit, tokens: formatEstimate(tokens) })}</span>
        <label class="ai-assist-limit">${t('createAi.limit')}
          <input type="number" class="ai-assist-limit-input" id="ai-assist-limit"
                 min="100" step="100" inputmode="numeric" value="${limit}" />
        </label>
      </div>
      <div class="ai-assist-actions">
        <label class="btn btn-secondary btn-small ai-assist-file-btn">
          ${t('createAi.uploadFile')}
          <input type="file" id="ai-assist-file" accept=".txt,.json,text/plain,application/json" hidden />
        </label>
        <button type="button" class="btn btn-primary btn-small" id="ai-assist-run-btn"
                ${ai.busy ? 'disabled' : ''}>${ai.busy ? t('createAi.working') : t('createAi.generate')}</button>
      </div>
      <div class="ai-assist-status-row" id="ai-assist-status">${statusHtml}</div>
    </div>
  `;
}

/**
 * AI-suggested, not-yet-saved tags: dashed highlight chip + new badge,
 * removable before save. Displayed under the Tags field in the metadata
 * card (not in the AI card) so all confirmation happens in one place next
 * to the saved tags.
 */
export function renderPendingTags() {
  const names = Array.isArray(state.ai.pendingNewTags) ? state.ai.pendingNewTags : [];
  if (names.length === 0) return '';
  return `
    <div class="ai-new-tags" id="ai-new-tags">
      <span class="ai-new-tags-label">${t('createAi.newTagsToConfirm')}</span>
      ${names.map((name) => `
        <span class="ai-tag-new" data-ai-new-tag="${escapeHtml(name)}">
          <span class="ai-tag-new-name">${escapeHtml(name)}</span>
          <span class="ai-tag-new-flag">${t('createAi.newBadge')}</span>
          <button type="button" class="ai-tag-new-remove" data-action="ai-remove-new-tag"
                  data-tag-name="${escapeHtml(name)}" aria-label="${t('createAi.removeName', { name: escapeHtml(name) })}">&times;</button>
        </span>
      `).join('')}
    </div>
  `;
}

/* ============================================================
   Scoped DOM updates
   ============================================================ */

function refreshAiCount() {
  const countEl = document.getElementById('ai-assist-count');
  if (!countEl) return;
  const ai = state.ai;
  const limit = Number(ai.limit) > 0 ? Number(ai.limit) : AI_DEFAULT_LIMIT;
  const chars = countChars(ai.text || '');
  const tokens = estimateTokens(ai.text || '');
  countEl.textContent = t('createAi.charCount', { chars, limit, tokens: formatEstimate(tokens) });
}

function refreshAiApiName() {
  const nameEl = document.getElementById('ai-assist-api-name');
  if (!nameEl) return;
  const api = aiSelectedApi();
  nameEl.textContent = api ? (api.name || t('settingsApis.untitledApi')) : t('createAi.noApiSelected');
  nameEl.classList.toggle('is-empty', !api);
}

function setAiStatus({ error = null, notice = null } = {}) {
  state.ai.error = error;
  state.ai.notice = notice;
  const host = document.getElementById('ai-assist-status');
  if (!host) return;
  if (state.ai.busy) {
    host.innerHTML = `<span class="ai-assist-status is-busy">${t('createAi.structuring')}</span>`;
  } else if (error) {
    host.innerHTML = `<span class="ai-assist-status is-error">${escapeHtml(error)}</span>`;
  } else if (notice) {
    host.innerHTML = `<span class="ai-assist-status is-ok">${escapeHtml(notice)}</span>`;
  } else {
    host.innerHTML = `<span class="ai-assist-status">${t('createAi.idleHint')}</span>`;
  }
}

function setAiBusy(busy) {
  state.ai.busy = !!busy;
  const btn = document.getElementById('ai-assist-run-btn');
  if (btn) {
    btn.disabled = !!busy;
    btn.textContent = busy ? t('createAi.working') : t('createAi.generate');
  }
  if (busy) setAiStatus({});
}

/**
 * Re-sync the pending-tag chips from state.ai.pendingNewTags (used after a
 * save clears them, and by the × remove handler).
 */
export function refreshPendingTags() {
  const host = document.getElementById('ai-new-tags');
  const fresh = renderPendingTags();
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

/**
 * Clicking × on a new-tag chip: only removes the pending item, never
 * touches saved tags.
 */
export function removePendingTag(name) {
  const key = String(name == null ? '' : name);
  state.ai.pendingNewTags = (state.ai.pendingNewTags || []).filter((t) => t !== key);
  refreshPendingTags();
}

/* ============================================================
   Settings / file helpers
   ============================================================ */

/**
 * Default API: Secondary first, then Primary — read once from Settings
 * without writing back globally.
 */
export async function resolveDefaultAiApiId() {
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
  if (!err) return t('createAi.structureFailed');
  if (err.kind === 'config') return err.message || t('createAi.configureApiFirst');
  if (err.kind === 'auth') return t('createAi.authFailed', { message: err.message || '' });
  return err.message || t('createAi.structureFailed');
}

/* ============================================================
   Apply result to form
   ============================================================ */

/**
 * Overwrite the form with the AI record:
 * title / systemPrompt fill the inputs directly; turns replace state.turns;
 * tags are matched against existing ones (case-insensitive), misses go to
 * pendingNewTags for review.
 *
 * @param {object} result  structureSingle() output.
 * @param {{ renderTurns: () => void, refreshExpandButtons: () => void,
 *           mountTagSelector: (host: HTMLElement) => object }} hooks
 *   From the page shell: rebuild the turn list, re-mount its fullscreen
 *   buttons, and re-mount the tag selector for the new selected ids.
 */
function applyResultToForm(result, hooks) {
  const rec = result || {};
  state.title = String(rec.title || '').trim() || t('common.untitled');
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
  hooks.renderTurns();
  hooks.refreshExpandButtons();
  // Tags: the selector re-mounts from the new state.tags (the controller
  // holds its own selected set, so the old instance is destroyed first).
  const tagHost = document.getElementById('create-tag-selector');
  if (tagHost) {
    if (state.tagController && typeof state.tagController.destroy === 'function') {
      try { state.tagController.destroy(); } catch (_) { /* ignore */ }
      state.tagController = null;
    }
    state.tagController = hooks.mountTagSelector(tagHost);
  }
  // Stars: sync the mounted widget instead of rebuilding it (keeps the
  // single click listener intact).
  const starsHost = document.getElementById('create-stars');
  if (starsHost) syncInteractiveStars(starsHost, state.starRating || 0);
  refreshPendingTags();
}

/* ============================================================
   Generate
   ============================================================ */

/**
 * Main AI assist flow: guards (empty text / char limit / context) →
 * structureSingle → overwrite fill.
 */
async function runAiAssist(hooks) {
  if (state.ai.busy) return;
  const text = String(state.ai.text || '').trim();
  if (!text) {
    setAiStatus({ error: t('createAi.pasteTextFirst') });
    return;
  }
  const limit = Number(state.ai.limit) > 0 ? Number(state.ai.limit) : AI_DEFAULT_LIMIT;
  const chars = countChars(text);
  if (chars > limit) {
    setAiStatus({ error: t('createAi.exceedsLimit', { chars, limit }) });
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
    setAiStatus({ error: t('createAi.noApiConfigured') });
    await alertDialog(t('createAi.noApiAvailableMessage'), { title: t('createAi.missingApi') });
    return;
  }
  // Context-window guard: fail fast when the prompt cannot fit the model.
  try {
    const resolved = await resolveEffectiveContextLimit(api);
    if (resolved && resolved.limit > 0) {
      const needed = estimateTokens(text) + PROMPT_OVERHEAD_TOKENS;
      if (needed > resolved.limit) {
        setAiStatus({ error: t('createAi.overContextLimit', { needed, limit: resolved.limit }) });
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
    applyResultToForm(result, hooks);
    const turnCount = Array.isArray(result.conversations) ? result.conversations.length : 0;
    const newCount = (state.ai.pendingNewTags || []).length;
    setAiStatus({
      notice: t('createAi.filledNotice', { turns: turnCount, newTags: newCount }),
    });
  } catch (err) {
    console.error('[create] AI assist failed:', err);
    setAiStatus({ error: describeAiError(err) });
  } finally {
    setAiBusy(false);
  }
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * AI assist card events: input syncs the count, limit persists, file read,
 * API switch, generate.
 *
 * @param {HTMLElement} root  #page-container
 * @param {object} hooks      See applyResultToForm.
 */
export function bindAiAssistEvents(root, hooks) {
  const input = root.querySelector('#ai-assist-input');
  if (input) {
    mountExpandButton(input, { label: t('createAi.cardTitle') });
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
      saveAiLimit(state.ai.limit);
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
          await alertDialog(t('createAi.emptyFileMessage'), { title: t('createAi.emptyFile') });
          return;
        }
        state.ai.text = text;
        if (input) input.value = text;
        refreshAiCount();
        setAiStatus({ notice: t('createAi.loadedFile', { name: file.name }) });
      } catch (err) {
        console.error('[create] AI file read failed:', err);
        await alertDialog(t('createAi.readFailedMessage'), { title: t('createAi.readFailed') });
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
        await alertDialog(t('createAi.noApiConfiguredYet'), { title: t('createAi.missingApi') });
        return;
      }
      let contextGroups = [];
      try {
        const mod = await import('../../components/contextLimitsCard.js');
        contextGroups = mod.getContextGroups();
      } catch (err) {
        console.warn('[create] context groups unavailable:', err);
      }
      await openApiSelectorDialog({
        apis: state.ai.apis,
        contextGroups,
        selectedId: state.ai.apiId,
        title: t('createAi.apiDialogTitle'),
        confirmText: t('createAi.apiDialogConfirm'),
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
      runAiAssist(hooks);
    });
  }
}
