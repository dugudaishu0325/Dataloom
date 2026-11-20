// js/components/contextLimitsCard.js - "Model context limits" settings card
//
// A user-editable reference catalogue of model context windows, grouped
// by context size. One group = one context value + the model names that
// share it. The user can add / remove groups, add / remove model names,
// and edit the context value of any group.
//
// The card renders its own body and patches only its own DOM region —
// the Settings page never does a full rerender for these edits, because
// that would reset the surrounding `.app-main` scroll position.

import { getContextLimits, saveContextLimits } from '../services/db.js';
import { formatTokens } from '../services/contextLimits.js';
import { escapeHtml } from './layout.js';
import { confirmDialog } from './dialog.js';

// Module-level state. The groups live in the DB; this is just the
// working copy used for rendering between loads.
let groups = [];
let loading = true;

/**
 * Fired after every successful catalogue save, so other surfaces that
 * render context limits (the Primary / Secondary API slot rows in
 * settings.js) can refresh without polling. The payload is the new group
 * list. Registered via `onContextLimitsChanged()`.
 */
const changeListeners = new Set();

/**
 * Subscribe to catalogue changes. Returns an unsubscribe function.
 * @param {(groups: Array) => void} listener
 * @returns {() => void} unsubscribe
 */
export function onContextLimitsChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

function notifyChanged() {
  changeListeners.forEach((fn) => {
    try {
      fn(groups);
    } catch (err) {
      console.error('[contextLimitsCard] change listener threw:', err);
    }
  });
}

/**
 * Load the catalogue from storage into the module state.
 */
export async function loadContextLimits() {
  loading = true;
  try {
    groups = await getContextLimits();
  } catch (err) {
    console.error('[contextLimitsCard] load failed:', err);
    groups = [];
  } finally {
    loading = false;
  }
  return groups;
}

/**
 * The loaded catalogue, for other modules that want to render a context
 * limit for an API record without re-reading storage (e.g. the Primary /
 * Secondary slot rows in settings.js). Returns the current working copy;
 * call `loadContextLimits()` first if you need it fresh.
 */
export function getContextGroups() {
  return groups;
}

/**
 * The card markup (collapsible, mirrors the API / Tags cards).
 */
export function renderContextLimitsCard() {
  const modelCount = groups.reduce((sum, g) => sum + (g.models ? g.models.length : 0), 0);
  return `
    <div class="card settings-card is-collapsed" id="context-limits-card">
      <div class="settings-card-header" id="context-limits-card-header" role="button" aria-expanded="false" tabindex="0">
        <h3 class="settings-card-title">Model context limits</h3>
        <button type="button" class="settings-card-toggle" aria-label="Toggle model context limits section" tabindex="-1">
          <span class="settings-card-chevron" aria-hidden="true">&#8250;</span>
        </button>
      </div>

      <div class="settings-card-collapsible">
        <p class="settings-card-desc">
          Reference context windows for common models, grouped by size. Used as a rough guide when
          preparing data for an API call &mdash; values may change, so verify with your provider.
        </p>

        <div class="context-limits-toolbar">
          <div class="context-limits-summary" id="context-limits-summary">
            ${modelCount} ${modelCount === 1 ? 'model' : 'models'} &middot; ${groups.length} ${groups.length === 1 ? 'group' : 'groups'}
          </div>
          <button type="button" class="btn btn-primary btn-extra-small" id="context-limits-new-group">+ New group</button>
        </div>

        <div class="context-limits-list" id="context-limits-list">
          ${renderGroups()}
        </div>
      </div>
    </div>
  `;
}

/**
 * Render the list of groups.
 */
function renderGroups() {
  if (loading) {
    return `<div class="empty-state">Loading...</div>`;
  }
  if (groups.length === 0) {
    return `
      <div class="empty-state">
        <p style="font-size: 15px; margin-bottom: 6px;">No groups yet</p>
        <p style="font-style: normal; color: var(--color-text-tertiary); font-size: 12px;">
          Tap "+ New group" to add a context size and its models.
        </p>
      </div>
    `;
  }
  return groups.map(renderGroup).join('');
}

function renderGroup(group) {
  const gid = escapeHtml(group.id);
  const models = Array.isArray(group.models) ? group.models : [];
  return `
    <article class="context-limit-group" data-group-id="${gid}">
      <div class="context-limit-head">
        <div class="context-limit-value-wrap">
          <input type="number" class="context-limit-value" data-action="edit-limit"
                 data-group-id="${gid}"
                 min="1" step="1000" inputmode="numeric"
                 aria-label="Context limit in tokens"
                 value="${escapeHtml(String(group.limit))}" />
          <span class="context-limit-unit">tokens</span>
        </div>
        <span class="context-limit-compact">${escapeHtml(formatTokens(group.limit))}</span>
        <button type="button" class="context-limit-remove-group"
                data-action="remove-group"
                data-group-id="${gid}"
                aria-label="Remove group">&times;</button>
      </div>

      <input type="text" class="context-limit-note" data-action="edit-note"
             data-group-id="${gid}"
             maxlength="80"
             placeholder="Add a note (optional)"
             aria-label="Group note"
             value="${escapeHtml(group.note || '')}" />

      <div class="context-limit-models">
        ${models.map((m) => `
          <span class="context-limit-chip" data-model="${escapeHtml(m)}">
            <span class="context-limit-chip-name">${escapeHtml(m)}</span>
            <button type="button" class="context-limit-chip-remove"
                    data-action="remove-model"
                    data-group-id="${gid}"
                    data-model="${escapeHtml(m)}"
                    aria-label="Remove ${escapeHtml(m)}">&times;</button>
          </span>
        `).join('')}
      </div>

      <div class="context-limit-add-row">
        <input type="text" class="context-limit-add-input" data-action="add-model"
               data-group-id="${gid}"
               maxlength="60"
               placeholder="Add model name &mdash; press Enter"
               aria-label="Add a model name to this group" />
        <button type="button" class="context-limit-add-btn" data-action="add-model-btn"
                data-group-id="${gid}">Add</button>
      </div>
    </article>
  `;
}

/**
 * Patch only the list + summary inside the card.
 */
export function renderContextLimitsIntoDom() {
  const list = document.getElementById('context-limits-list');
  if (list) list.innerHTML = renderGroups();
  const summary = document.getElementById('context-limits-summary');
  if (summary) {
    const modelCount = groups.reduce((sum, g) => sum + (g.models ? g.models.length : 0), 0);
    summary.innerHTML = `${modelCount} ${modelCount === 1 ? 'model' : 'models'} &middot; ${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`;
  }
}

/**
 * Persist the working copy and refresh the card body.
 */
async function commit() {
  try {
    groups = await saveContextLimits(groups);
  } catch (err) {
    console.error('[contextLimitsCard] save failed:', err);
  }
  renderContextLimitsIntoDom();
  // The API slot rows show these numbers too — let them re-read the
  // catalogue so a corrected limit appears without leaving Settings.
  notifyChanged();
}

function findGroup(id) {
  return groups.find((g) => g.id === id) || null;
}

/**
 * Wire up the card. Everything is delegated from `#page-container` so
 * the bindings survive a full page re-render (the card markup is
 * rebuilt, but the delegated listeners are not).
 */
export function bindContextLimitsEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;
  if (root.dataset.contextBound === '1') return;
  root.dataset.contextBound = '1';

  // --- Collapsible header ---
  root.addEventListener('click', (e) => {
    const header = e.target.closest('#context-limits-card-header');
    if (!header) return;
    const card = header.closest('#context-limits-card');
    if (!card) return;
    const isCollapsed = card.classList.contains('is-collapsed');
    card.classList.toggle('is-collapsed', !isCollapsed);
    card.classList.toggle('is-expanded', isCollapsed);
    header.setAttribute('aria-expanded', String(isCollapsed));
  });

  root.addEventListener('keydown', async (e) => {
    // --- Header keyboard toggle ---
    if (e.key === 'Enter' || e.key === ' ') {
      const header = e.target.closest('#context-limits-card-header');
      if (header && e.target === header) {
        e.preventDefault();
        header.click();
        return;
      }
    }

    if (e.key !== 'Enter') return;

    // --- Enter commits an inline "add model" input ---
    const addInput = e.target.closest('[data-action="add-model"]');
    if (addInput) {
      e.preventDefault();
      await addModelToGroup(addInput.dataset.groupId, addInput);
      return;
    }

    // --- Enter on the limit input commits the edit ---
    const limitInput = e.target.closest('[data-action="edit-limit"]');
    if (limitInput) {
      e.preventDefault();
      limitInput.blur();
    }
  });

  // --- Clicks inside the card body ---
  root.addEventListener('click', async (e) => {
    // Remove a model name from a group.
    const removeModelBtn = e.target.closest('[data-action="remove-model"]');
    if (removeModelBtn) {
      e.stopPropagation();
      const group = findGroup(removeModelBtn.dataset.groupId);
      if (!group) return;
      const name = removeModelBtn.dataset.model;
      group.models = group.models.filter((m) => m !== name);
      await commit();
      return;
    }

    // Remove a whole group.
    const removeGroupBtn = e.target.closest('[data-action="remove-group"]');
    if (removeGroupBtn) {
      e.stopPropagation();
      const group = findGroup(removeGroupBtn.dataset.groupId);
      if (!group) return;
      if (group.models.length > 0) {
        const ok = await confirmDialog(
          `Remove the ${formatTokens(group.limit)} group and its ${group.models.length} model${group.models.length === 1 ? '' : 's'}?`,
          { title: 'Remove group?', confirmText: 'Remove', confirmVariant: 'danger' }
        );
        if (!ok) return;
      }
      groups = groups.filter((g) => g.id !== group.id);
      await commit();
      return;
    }

    // Add a model name via the "Add" button.
    const addBtn = e.target.closest('[data-action="add-model-btn"]');
    if (addBtn) {
      e.stopPropagation();
      const input = addBtn.parentElement
        ? addBtn.parentElement.querySelector('[data-action="add-model"]')
        : null;
      await addModelToGroup(addBtn.dataset.groupId, input);
      return;
    }

    // Create a new group.
    const newGroupBtn = e.target.closest('#context-limits-new-group');
    if (newGroupBtn) {
      e.stopPropagation();
      const id = `g_${Date.now().toString(36)}`;
      groups = groups.concat([{ id, limit: 1000000, note: '', models: [] }]);
      await commit();
      // Focus the freshly created group's limit input.
      const input = document.querySelector(`.context-limit-group[data-group-id="${id}"] .context-limit-value`);
      if (input) { input.focus(); input.select(); }
    }
  });

  // --- Write-through edits: context value + note ---
  root.addEventListener('change', async (e) => {
    const limitInput = e.target.closest('[data-action="edit-limit"]');
    if (limitInput) {
      const group = findGroup(limitInput.dataset.groupId);
      if (!group) return;
      const value = Math.round(Number(limitInput.value));
      if (!Number.isFinite(value) || value <= 0) {
        limitInput.value = String(group.limit);
        return;
      }
      group.limit = value;
      await commit();
      return;
    }

    const noteInput = e.target.closest('[data-action="edit-note"]');
    if (noteInput) {
      const group = findGroup(noteInput.dataset.groupId);
      if (!group) return;
      group.note = noteInput.value.trim();
      await commit();
    }
  });
}

/**
 * Add the typed model name to the given group and persist.
 */
async function addModelToGroup(groupId, inputEl) {
  const group = findGroup(groupId);
  if (!group) return;
  const raw = ((inputEl && inputEl.value) || '').trim();
  if (!raw) {
    if (inputEl) inputEl.focus();
    return;
  }
  // A model name may only live in one group — remove any earlier
  // occurrence so the catalogue stays unambiguous.
  groups.forEach((g) => {
    if (g.id === group.id) return;
    g.models = g.models.filter((m) => m.toLowerCase() !== raw.toLowerCase());
  });
  if (!group.models.some((m) => m.toLowerCase() === raw.toLowerCase())) {
    group.models.push(raw);
  }
  if (inputEl) inputEl.value = '';
  await commit();
  const next = document.querySelector(`.context-limit-group[data-group-id="${groupId}"] [data-action="add-model"]`);
  if (next) next.focus();
}
