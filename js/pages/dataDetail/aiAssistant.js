// js/pages/dataDetail/aiAssistant.js - AI assistant card for the Detail page
//
// Mounted by dataDetail.js above the Title field; only visible while the
// page is in edit mode (and unlocked). Lets the user pick an API, either
// describe a fix in their own words or run a preliminary check, then review
// the proposed revision in a per-field/per-turn preview and apply the
// selected parts. Applying only mutates the in-memory record through the
// onApplySelection callback — persisting stays with the page's Save FAB.
//
// HARD RULE (same as aiChatPanel): nothing here writes to the page fields
// directly. The single write path is the explicit "Apply selected" button.

import { escapeHtml } from '../../components/layout.js';
import { renderAiEntryTitle } from '../../components/aiIcon.js';
import { alertDialog } from '../../components/dialog.js';
import { openApiSelectorDialog } from '../../components/apiSelector.js';
import { openApiDetailDialog } from '../../components/apiDetailDialog.js';
import { mountExpandButton } from '../../components/expandEditor.js';
import { getAllAPIs, resolveEffectiveContextLimit } from '../../services/db.js';
import { estimateTokens } from '../../services/tokenEstimate.js';
import { PROMPT_OVERHEAD_TOKENS } from '../../services/aiStructurer.js';
import { resolveDefaultAiApiId } from '../dataCreate/aiAssist.js';
import {
  DEFAULT_CHECKS,
  normalizeChecks,
  serializeRecord,
  buildRevisionPreview,
  mergeRevision,
  reviseRecord,
  checkRecord,
} from '../../services/aiReviser.js';
import { t } from '../../i18n.js';

const CHECKS_KEY = 'dloom_detail_ai_checks_v1';
const PREVIEW_SNIPPET_LIMIT = 280;

/* ============================================================
   Checks persistence (same localStorage pattern as quick actions)
   ============================================================ */

function loadChecks() {
  try {
    const raw = window.localStorage ? window.localStorage.getItem(CHECKS_KEY) : null;
    if (raw == null) return normalizeChecks(DEFAULT_CHECKS);
    return normalizeChecks(JSON.parse(raw));
  } catch (_) {
    return normalizeChecks(DEFAULT_CHECKS);
  }
}

function saveChecks(checks) {
  try {
    if (window.localStorage) window.localStorage.setItem(CHECKS_KEY, JSON.stringify(checks));
  } catch (_) { /* storage unavailable — session-only */ }
}

/**
 * Display label for a check row. Built-in checks whose label is still the
 * shipped English text are shown in the interface language; anything the
 * user renamed keeps their own wording.
 * @param {{id:string,label:string}} check
 * @returns {string}
 */
export function displayCheckLabel(check) {
  const builtin = DEFAULT_CHECKS.find((c) => c.id === check.id);
  if (builtin && check.label === builtin.label) return t(`aiAssistant.builtinChecks.${check.id}`);
  return check.label;
}

/**
 * Inverse of displayCheckLabel: if the user left a built-in row's localized
 * label untouched, store the canonical English label again.
 * @param {string} id
 * @param {string} value  label as edited in the dialog
 * @returns {string}
 */
export function canonicalCheckLabel(id, value) {
  const builtin = DEFAULT_CHECKS.find((c) => c.id === id);
  if (builtin && value.trim() === t(`aiAssistant.builtinChecks.${id}`).trim()) return builtin.label;
  return value;
}

/* ============================================================
   Markup helpers
   ============================================================ */

function locationLabel(location) {
  if (location === 'title') return t('aiAssistant.locationTitle');
  if (location === 'systemPrompt') return t('aiAssistant.locationSystemPrompt');
  const match = /^turn:(\d+)$/.exec(location || '');
  if (match) return t('aiAssistant.turnLabel', { n: Number(match[1]) + 1 });
  return '';
}

function truncate(text, limit = PREVIEW_SNIPPET_LIMIT) {
  const s = String(text == null ? '' : text);
  return s.length > limit ? `${s.slice(0, limit)}…` : s;
}

function entryPreview(entry) {
  if (entry.kind === 'field') {
    return entry.after && entry.after.text ? truncate(entry.after.text) : t('common.empty');
  }
  if (entry.after) {
    const parts = [];
    if (entry.after.content) parts.push(entry.after.content);
    if (entry.after.thinking) parts.push(t('aiAssistant.thinkingLine', { text: entry.after.thinking }));
    return parts.length > 0 ? truncate(parts.join('\n')) : t('common.empty');
  }
  const parts = [];
  if (entry.before && entry.before.content) parts.push(entry.before.content);
  if (entry.before && entry.before.thinking) parts.push(t('aiAssistant.thinkingLine', { text: entry.before.thinking }));
  return parts.length > 0 ? truncate(parts.join('\n')) : t('common.empty');
}

function renderIssues(issues) {
  if (!issues || issues.length === 0) return '';
  const groups = new Map();
  for (const issue of issues) {
    const key = issue.category || t('aiAssistant.generalCategory');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(issue);
  }
  let html = `<div class="detail-ai-issues" role="list" aria-label="${t('aiAssistant.checkFindings')}">`;
  for (const [category, items] of groups) {
    html += `<div class="detail-ai-issue-group"><div class="detail-ai-group-label">${escapeHtml(category)}</div>`;
    for (const issue of items) {
      const where = locationLabel(issue.location);
      html += `
        <div class="detail-ai-issue" role="listitem">
          ${where ? `<span class="detail-ai-issue-where">${escapeHtml(where)}</span>` : ''}
          <span class="detail-ai-issue-body">
            ${issue.message ? `<span class="detail-ai-issue-message">${escapeHtml(issue.message)}</span>` : ''}
            ${issue.suggestion ? `<span class="detail-ai-issue-suggestion">${escapeHtml(issue.suggestion)}</span>` : ''}
          </span>
        </div>`;
    }
    html += '</div>';
  }
  return html + '</div>';
}

function renderEntries(entries, selected) {
  if (entries.length === 0) {
    return `<p class="detail-ai-status">${t('aiAssistant.noChanges')}</p>`;
  }
  return entries.map((entry) => {
    const checked = selected.has(entry.key) ? ' checked' : '';
    const role = entry.after ? entry.after.role : (entry.before ? entry.before.role : '');
    const flag = entry.status === 'new' ? t('aiAssistant.newFlag')
      : entry.status === 'removed' ? t('aiAssistant.removedFlag') : '';
    return `
      <label class="detail-ai-entry is-${escapeHtml(entry.status)}">
        <input type="checkbox" class="detail-ai-entry-check" data-entry-key="${escapeHtml(entry.key)}"${checked} />
        <span class="detail-ai-entry-main">
          <span class="detail-ai-entry-head">
            <span class="detail-ai-entry-label">${escapeHtml(entry.label)}</span>
            ${role ? `<span class="detail-ai-entry-role detail-ai-entry-role--${escapeHtml(role)}">${escapeHtml(role)}</span>` : ''}
            ${flag ? `<span class="detail-ai-entry-flag">${escapeHtml(flag)}</span>` : ''}
          </span>
          <span class="detail-ai-entry-preview">${escapeHtml(entryPreview(entry))}</span>
        </span>
      </label>`;
  }).join('');
}

/* ============================================================
   Component
   ============================================================ */

/**
 * Mount the Detail AI assistant card into a host element.
 *
 * @param {object} opts
 * @param {HTMLElement} opts.host
 * @param {() => object|null} opts.getRecord  Live record (read at send time).
 * @param {(patch: object) => void} opts.onApplySelection  Receives the merged
 *   { title, systemPrompt, conversations } patch after the user applies.
 * @returns {{ setEditingVisible: (visible: boolean) => void, reset: () => void, destroy: () => void }}
 */
export function mountDetailAiAssistant({ host, getRecord, onApplySelection } = {}) {
  if (!host || typeof getRecord !== 'function') {
    return { setEditingVisible() {}, reset() {}, destroy() {} };
  }

  const state = {
    apiId: null,
    apis: [],
    checks: loadChecks(),
    busy: false,
    error: null,
    preview: null,       // { entries, selected:Set<string>, issues }
    abortController: null,
  };

  const card = document.createElement('section');
  card.className = 'card detail-ai-card';
  card.hidden = true;
  card.innerHTML = `
    <div class="detail-ai-head">
      <span class="detail-ai-title">${renderAiEntryTitle(t('aiAssistant.title'))}</span>
      <span class="detail-ai-head-actions">
        <button type="button" class="btn btn-ghost btn-extra-small" data-detail-ai-action="checks" title="${t('aiAssistant.editChecksTitle')}">
          ${t('aiAssistant.checks')}
        </button>
        <button type="button" class="btn btn-ghost btn-extra-small api-pill-btn" data-detail-ai-action="pick-api" aria-haspopup="dialog">
          <span class="api-pill-label">API</span>
          <span class="api-pill-name is-empty" data-role="api-name">${t('aiAssistant.noApiSelected')}</span>
        </button>
      </span>
    </div>
    <textarea class="detail-ai-input" rows="2" spellcheck="false"
              placeholder="${t('aiAssistant.placeholder')}"
              aria-label="${t('aiAssistant.describeAria')}"></textarea>
    <div class="detail-ai-actions">
      <button type="button" class="btn btn-secondary btn-small" data-detail-ai-action="check">${t('aiAssistant.preliminaryCheck')}</button>
      <button type="button" class="btn btn-primary btn-small" data-detail-ai-action="refine">${t('aiAssistant.refine')}</button>
    </div>
    <div class="detail-ai-status-row" data-role="status"></div>
    <div class="detail-ai-preview" data-role="preview" hidden>
      <div class="detail-ai-preview-head">
        <span class="detail-ai-preview-title">${t('aiAssistant.proposedChanges')}</span>
        <span class="detail-ai-preview-hint">${t('aiAssistant.tickToApply')}</span>
      </div>
      <div data-role="issues"></div>
      <div class="detail-ai-entries" data-role="entries"></div>
      <div class="detail-ai-preview-actions">
        <button type="button" class="btn btn-ghost btn-small" data-detail-ai-action="discard">${t('aiAssistant.discard')}</button>
        <button type="button" class="btn btn-primary btn-small" data-detail-ai-action="apply">${t('aiAssistant.applySelected')}</button>
      </div>
    </div>
  `;
  host.appendChild(card);

  const input = card.querySelector('.detail-ai-input');
  const statusEl = card.querySelector('[data-role="status"]');
  const apiNameEl = card.querySelector('[data-role="api-name"]');
  const previewEl = card.querySelector('[data-role="preview"]');
  const issuesEl = card.querySelector('[data-role="issues"]');
  const entriesEl = card.querySelector('[data-role="entries"]');
  const checkBtn = card.querySelector('[data-detail-ai-action="check"]');
  const refineBtn = card.querySelector('[data-detail-ai-action="refine"]');
  const applyBtn = card.querySelector('[data-detail-ai-action="apply"]');

  mountExpandButton(input, { label: t('aiAssistant.title') });

  /* ---- DOM sync ---- */

  function syncApi() {
    const api = state.apis.find((a) => Number(a.id) === Number(state.apiId));
    apiNameEl.textContent = api ? (api.model || api.name || t('aiAssistant.untitledApi')) : t('aiAssistant.noApiSelected');
    apiNameEl.classList.toggle('is-empty', !api);
  }

  function renderStatus() {
    if (state.busy) {
      statusEl.innerHTML = `<span class="detail-ai-status is-busy" role="status">${t('aiAssistant.thinking')}</span>`;
    } else if (state.error) {
      statusEl.innerHTML = `<span class="detail-ai-status is-error">${escapeHtml(state.error)}</span>`;
    } else {
      statusEl.innerHTML = '';
    }
  }

  function syncButtons() {
    checkBtn.disabled = state.busy;
    refineBtn.disabled = state.busy;
    refineBtn.textContent = state.busy ? t('aiAssistant.working') : t('aiAssistant.refine');
    applyBtn.disabled = state.busy || !state.preview || state.preview.selected.size === 0;
  }

  function renderPreview() {
    const preview = state.preview;
    if (!preview) {
      previewEl.hidden = true;
      issuesEl.innerHTML = '';
      entriesEl.innerHTML = '';
      syncButtons();
      return;
    }
    previewEl.hidden = false;
    issuesEl.innerHTML = renderIssues(preview.issues);
    entriesEl.innerHTML = renderEntries(preview.entries, preview.selected);
    syncButtons();
  }

  function setBusy(busy) {
    state.busy = !!busy;
    renderStatus();
    syncButtons();
  }

  /* ---- API loading / switching ---- */

  async function ensureApis() {
    if (state.apis.length > 0) return state.apis;
    try {
      state.apis = await getAllAPIs();
    } catch (err) {
      console.warn('[detail-ai] failed to load APIs:', err);
      state.apis = [];
    }
    if (state.apiId == null) state.apiId = await resolveDefaultAiApiId();
    if (state.apiId != null && !state.apis.some((a) => Number(a.id) === Number(state.apiId))) {
      state.apiId = null;
    }
    syncApi();
    return state.apis;
  }

  async function reloadApisAfterApiDialog(preferredId) {
    try {
      state.apis = await getAllAPIs();
    } catch (err) {
      console.warn('[detail-ai] failed to reload APIs:', err);
      state.apis = [];
    }
    if (preferredId != null && state.apis.some((a) => Number(a.id) === Number(preferredId))) {
      state.apiId = Number(preferredId);
    } else if (state.apiId != null && !state.apis.some((a) => Number(a.id) === Number(state.apiId))) {
      state.apiId = null;
    }
    syncApi();
  }

  async function pickApi() {
    const apis = await ensureApis();
    if (apis.length === 0) {
      await alertDialog(t('aiAssistant.missingApiMessage'), { title: t('aiAssistant.missingApiTitle') });
      return;
    }
    let contextGroups = [];
    try {
      const mod = await import('../../components/contextLimitsCard.js');
      contextGroups = mod.getContextGroups();
    } catch (err) {
      console.warn('[detail-ai] context groups unavailable:', err);
    }
    await openApiSelectorDialog({
      apis,
      contextGroups,
      selectedId: state.apiId,
      title: t('aiAssistant.apiDialogTitle'),
      confirmText: t('aiAssistant.useThisApi'),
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

  /* ---- Checks settings dialog ---- */

  function openChecksEditor() {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog detail-ai-checks-dialog" role="dialog" aria-modal="true" aria-labelledby="detail-ai-checks-title">
        <h3 class="dialog-title" id="detail-ai-checks-title">${t('aiAssistant.checksDialogTitle')}</h3>
        <p class="detail-ai-checks-hint">${t('aiAssistant.checksHint')}</p>
        <div class="detail-ai-check-rows" data-role="check-rows"></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-dialog-action="reset">${t('aiAssistant.resetToDefaults')}</button>
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${t('common.cancel')}</button>
          <button type="button" class="btn btn-primary" data-dialog-action="save">${t('common.save')}</button>
        </div>
      </div>
    `;
    const rowsHost = overlay.querySelector('[data-role="check-rows"]');
    const rows = state.checks.map((c) => ({ ...c }));

    function renderRows() {
      rowsHost.innerHTML = rows.map((r, idx) => `
        <div class="detail-ai-check-row" data-row="${idx}">
          <input type="checkbox" class="detail-ai-check-enabled" data-field="enabled" ${r.enabled ? 'checked' : ''} aria-label="${t('aiAssistant.enableCheckAria', { label: escapeHtml(displayCheckLabel(r)) })}" />
          <input class="dialog-input detail-ai-check-label" data-field="label" placeholder="${t('aiAssistant.labelPlaceholder')}" value="${escapeHtml(displayCheckLabel(r))}" />
          <input class="dialog-input detail-ai-check-prompt" data-field="prompt" placeholder="${t('aiAssistant.promptPlaceholder')}" value="${escapeHtml(r.prompt)}" />
          <button type="button" class="btn btn-ghost btn-extra-small" data-row-action="remove" aria-label="${t('common.remove')}">&times;</button>
        </div>
      `).join('');
    }

    function collectRows() {
      const collected = [];
      rowsHost.querySelectorAll('.detail-ai-check-row').forEach((row, idx) => {
        const labelInput = row.querySelector('[data-field="label"]');
        collected.push({
          id: rows[idx].id,
          enabled: row.querySelector('[data-field="enabled"]').checked,
          // Round-trip the localized built-in label back to its canonical
          // English form so switching languages never rewrites stored data.
          label: canonicalCheckLabel(rows[idx].id, labelInput.value),
          instruction: row.querySelector('[data-field="prompt"]').value,
          prompt: row.querySelector('[data-field="prompt"]').value,
        });
      });
      return collected.map(({ instruction, ...rest }) => rest);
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
      if (e.target.dataset && e.target.dataset.dialogAction === 'reset') {
        rows.length = 0;
        rows.push(...DEFAULT_CHECKS.map((c) => ({ ...c })));
        renderRows();
        return;
      }
      if (e.target.dataset && e.target.dataset.dialogAction === 'save') {
        state.checks = normalizeChecks(collectRows());
        saveChecks(state.checks);
        close();
        return;
      }
      const removeBtn = e.target.closest('[data-row-action="remove"]');
      if (removeBtn) {
        const current = collectRows();
        current.splice(Number(removeBtn.closest('.detail-ai-check-row').dataset.row), 1);
        rows.length = 0;
        rows.push(...current);
        renderRows();
      }
    });

    document.body.appendChild(overlay);
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-secondary btn-small detail-ai-check-add-btn';
    addBtn.textContent = t('aiAssistant.addCheck');
    addBtn.addEventListener('click', () => {
      const current = collectRows();
      current.push({ id: `custom-${Date.now()}`, label: '', prompt: '', enabled: true });
      rows.length = 0;
      rows.push(...current);
      renderRows();
      const last = rowsHost.lastElementChild;
      if (last) last.querySelector('[data-field="label"]').focus();
    });
    overlay.querySelector('.detail-ai-checks-dialog').insertBefore(addBtn, overlay.querySelector('.dialog-actions'));
    renderRows();
    setTimeout(() => {
      const first = rowsHost.querySelector('[data-field="label"]');
      if (first) first.focus();
    }, 0);
  }

  /* ---- Send (refine / preliminary check) ---- */

  function describeError(err) {
    if (!err) return t('aiAssistant.requestFailed');
    if (err.kind === 'config') return err.message || t('aiAssistant.configureApiFirst');
    if (err.kind === 'auth') return `${err.message || t('aiAssistant.authFailed')} ${t('aiAssistant.pleaseCheckKey')}`;
    return err.message || t('aiAssistant.requestFailed');
  }

  async function send(mode) {
    if (state.busy) return;
    const record = getRecord();
    if (!record) return;
    const instruction = input.value.trim();
    if (mode === 'refine' && !instruction) {
      state.error = t('aiAssistant.describeFirst');
      renderStatus();
      return;
    }

    const apis = await ensureApis();
    const api = apis.find((a) => Number(a.id) === Number(state.apiId));
    if (!api) {
      state.error = t('aiAssistant.noApiSelectedError');
      renderStatus();
      return;
    }

    // Context guard: same estimator + overhead as the other AI surfaces.
    try {
      const resolved = await resolveEffectiveContextLimit(api);
      if (resolved && resolved.limit > 0) {
        const needed =
          estimateTokens(JSON.stringify(serializeRecord(record))) +
          estimateTokens(instruction) +
          PROMPT_OVERHEAD_TOKENS;
        if (needed > resolved.limit) {
          state.error = t('aiAssistant.overContextLimit', { needed, limit: resolved.limit });
          renderStatus();
          return;
        }
      }
    } catch (err) {
      console.warn('[detail-ai] context guard failed:', err);
    }

    state.error = null;
    setBusy(true);
    const controller = new AbortController();
    state.abortController = controller;
    try {
      const proposal = mode === 'check'
        ? await checkRecord(api, record, state.checks, { signal: controller.signal })
        : await reviseRecord(api, record, instruction, { signal: controller.signal });
      const entries = buildRevisionPreview(record, proposal);
      state.preview = {
        entries,
        selected: new Set(entries.map((e) => e.key)),
        issues: proposal.issues || [],
        proposal,
      };
      if (mode === 'refine') input.value = '';
    } catch (err) {
      if (err && err.name === 'AbortError') {
        state.error = t('aiAssistant.cancelled');
      } else {
        console.error('[detail-ai] request failed:', err);
        state.error = describeError(err);
      }
      renderStatus();
    } finally {
      state.busy = false;
      state.abortController = null;
      renderStatus();
      syncButtons();
      renderPreview();
    }
  }

  /* ---- Preview actions ---- */

  function applySelected() {
    const record = getRecord();
    const preview = state.preview;
    if (!record || !preview || preview.selected.size === 0) return;
    const patch = mergeRevision(record, preview.proposal, preview.selected);
    if (typeof onApplySelection === 'function') onApplySelection(patch);
    state.preview = null;
    state.error = null;
    renderStatus();
    renderPreview();
  }

  function discardPreview() {
    state.preview = null;
    state.error = null;
    renderStatus();
    renderPreview();
  }

  /* ---- Events ---- */

  function onCardClick(e) {
    const check = e.target.closest('[data-entry-key]');
    if (check && check.type === 'checkbox' && state.preview) {
      if (check.checked) state.preview.selected.add(check.dataset.entryKey);
      else state.preview.selected.delete(check.dataset.entryKey);
      syncButtons();
      return;
    }
    const btn = e.target.closest('[data-detail-ai-action]');
    if (!btn || !card.contains(btn)) return;
    const action = btn.dataset.detailAiAction;
    if (action === 'pick-api') { pickApi(); return; }
    if (action === 'checks') { openChecksEditor(); return; }
    if (action === 'check') { send('check'); return; }
    if (action === 'refine') { send('refine'); return; }
    if (action === 'apply') { applySelected(); return; }
    if (action === 'discard') { discardPreview(); }
  }

  card.addEventListener('click', onCardClick);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send('refine');
    }
  });
  input.addEventListener('input', () => {
    if (state.error) {
      state.error = null;
      renderStatus();
    }
  });

  syncApi();
  renderStatus();
  syncButtons();
  ensureApis();

  return {
    setEditingVisible(visible) {
      card.hidden = !visible;
      if (!visible) {
        if (state.abortController) state.abortController.abort();
        discardPreview();
      }
    },
    reset() {
      if (state.abortController) state.abortController.abort();
      state.busy = false;
      discardPreview();
    },
    destroy() {
      if (state.abortController) state.abortController.abort();
      card.removeEventListener('click', onCardClick);
      card.remove();
    },
  };
}
