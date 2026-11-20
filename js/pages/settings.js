// js/pages/settings.js - Settings page
//
// Provides:
//   - Tags management (embedded here, no longer a top-level route)
//   - Data export (full + filtered + scoped to trained / untrained / all)
//   - Summary stats (total entries, trained vs untrained, tag count)
//   - Reset / maintenance hooks (seed data, clear data) gated behind confirmation
//
// Tag CRUD (add / edit / delete) deliberately does NOT call rerender().
// The surrounding `.app-main` is `overflow-y: auto`, so rebuilding the
// whole `#page-container` resets its scrollTop to 0 and jumps the user
// to the top of the settings page on every tag change. Instead, tag
// operations update only #tag-list, the stats tiles, and the tags
// summary �?see renderTagList() and applyTagChange() for the contract.

import { getAllConversations, getAllTags, getAllFolders, seedSampleData, clearAll,
         getTagsWithUsage,
         addTag, updateTag, deleteTag,
         getTrashItems, restoreConversation, restoreFolder, restoreBatch,
         hardDeleteConversation, hardDeleteConversations, hardDeleteFolderDeep,
         isTrashExpired, TRASH_EXPIRY_DAYS_VALUE,
         getAllAPIs, getAppSettings, updateAppSettings } from '../services/db.js';
import { escapeHtml } from '../components/layout.js';
import { openExportDialog } from '../components/exportDialog.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import { mountOverflowTrigger } from '../components/overflowMenu.js';
import { openApiSelectorDialog } from '../components/apiSelector.js';
import { openApiDetailDialog } from '../components/apiDetailDialog.js';
import {
  loadContextLimits,
  getContextGroups,
  onContextLimitsChanged,
  renderContextLimitsCard,
  bindContextLimitsEvents,
} from '../components/contextLimitsCard.js';
import { renderApiContextBadge } from '../components/apiContextBadge.js';

const state = {
  stats: { total: 0, trained: 0, untrained: 0, tags: 0, folders: 0 },
  busy: false,
  currentFilter: {},
  // Tag manager state (was in tagManager.js, now embedded).
  tags: [],
  tagLoading: false,
  // API settings state. `apis` is the full list of saved APIs, `appSettings`
  // holds the per-slot bindings (primary / secondary). Loaded once per page
  // mount and refreshed after each API mutation.
  apis: [],
  appSettings: { primaryApiId: null, secondaryApiId: null },
  apiLoading: false,
  // Trash (soft-deleted conversations + folders), grouped by deleteBatchId
  // for display only. Operations always act on individual records (single
  // restore / hard-delete) or on a single batchId; the grouping never
  // bleeds into logic.
  trash: {
    conversations: [],
    folders: [],
    loading: false,
  },
  // Derived: true when there are no trash items, used to disable the
  // "Empty trash now" button without re-computing in the render path.
  trashEmptyDisabled: true,
  // Set of folder ids whose sub-tree is currently expanded inside the
  // Recycle Bin batch tree. Initialized to an empty Set so every folder
  // starts collapsed — the user opens only what they need by tapping the
  // chevron.
  expandedTrashFolderIds: null,
};

// Morandi preset palette for the color picker (was in tagManager.js).
const PRESET_COLORS = [
  '#E8C5C5', '#BFD0DD', '#BFD4C5', '#CFC0D8', '#B8C5D6', '#E8C9B5',
  '#E5DAB8', '#CFC8C0', '#D6C0B8', '#B8D0CC', '#D4BEC5', '#C2D4B8',
];

// Normalize any color value (hex / rgb() / rgba()) into the #RRGGBB form that
// <input type="color"> requires. Falls back to the Morandi pink default.
function rgbToHex(value) {
  if (!value) return '#E8C5C5';
  const v = String(value).trim();
  if (v.startsWith('#')) {
    // Normalize 3-digit #abc �?#aabbcc and uppercase.
    if (v.length === 4) {
      return ('#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]).toUpperCase();
    }
    return v.toUpperCase();
  }
  const m = v.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return '#E8C5C5';
  return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/* ============================================================
   Render
   ============================================================ */
function render() {
  const s = state.stats;
  return `
    <section class="settings-page">
      <!-- Data section (first) -->
      <div class="card settings-card">
        <h3 class="settings-card-title">Data</h3>
        <p class="settings-card-desc">Export your conversations as <code>.jsonl</code> for fine-tuning, or wipe local storage.</p>

        <div class="stats-grid">
          <div class="stats-tile">
            <div class="stats-value" id="stats-total">${s.total}</div>
            <div class="stats-label">Total entries</div>
          </div>
          <div class="stats-tile stats-tile-trained">
            <div class="stats-value" id="stats-trained">${s.trained}</div>
            <div class="stats-label">Trained</div>
          </div>
          <div class="stats-tile stats-tile-untrained">
            <div class="stats-value" id="stats-untrained">${s.untrained}</div>
            <div class="stats-label">Untrained</div>
          </div>
        </div>

        <div class="settings-actions">
          <div class="settings-actions-row">
            <button type="button" class="btn btn-morandi-blue btn-extra-small" id="settings-seed-btn">Reseed sample data</button>
          </div>
          <div class="settings-actions-row settings-actions-row-between">
            <button type="button" class="btn btn-danger btn-extra-small" id="settings-clear-btn">Clear all data</button>
            <button type="button" class="btn btn-primary btn-extra-small" id="settings-export-btn">
              <span aria-hidden="true">\u2B07</span> Export to JSONL
            </button>
          </div>
        </div>
      </div>

      <!-- API section (settings/keys live here) -->
      <div class="card settings-card is-collapsed" id="api-card">
        <div class="settings-card-header" id="api-card-header" role="button" aria-expanded="false" tabindex="0">
          <h3 class="settings-card-title">API</h3>
          <button type="button" class="settings-card-toggle" aria-label="Toggle API section" tabindex="-1">
            <span class="settings-card-chevron" aria-hidden="true">&#8250;</span>
          </button>
        </div>

        <div class="settings-card-collapsible">
          <p class="api-section-desc">
            Configure API endpoints for AI-assisted tasks in DataLoom. Your keys are stored locally on this device.
          </p>

          <div class="api-slot" data-slot="primary">
            <div class="api-slot-label">Primary API</div>
            <div class="api-slot-hint">Used for quality-sensitive work: filling in thinking, rewriting copy, generating data from prompts.</div>
            <button type="button" class="api-slot-btn" data-action="select-api" data-slot-key="primaryApiId">
              ${renderApiSlot('primary')}
            </button>
          </div>

          <div class="api-slot" data-slot="secondary">
            <div class="api-slot-label">Secondary API</div>
            <div class="api-slot-hint">Used for lightweight jobs: splitting text, adding titles, creating and assigning tags.</div>
            <button type="button" class="api-slot-btn" data-action="select-api" data-slot-key="secondaryApiId">
              ${renderApiSlot('secondary')}
            </button>
          </div>
        </div>
      </div>

      <!-- Model context limits (user-editable reference catalogue) -->
      ${renderContextLimitsCard()}

      <!-- Tags section (collapsible, default collapsed) -->
      <div class="card settings-card is-collapsed" id="tags-card">
        <div class="settings-card-header" id="tags-card-header" role="button" aria-expanded="false" tabindex="0">
          <h3 class="settings-card-title">Tags</h3>
          <button type="button" class="settings-card-toggle" aria-label="Toggle tags section" tabindex="-1">
            <span class="settings-card-chevron" aria-hidden="true">\u203A</span>
          </button>
        </div>

        <div class="settings-card-collapsible">
          <p class="settings-card-desc">Create, rename, recolor, and delete tags. Changes apply everywhere instantly.</p>

          <div class="tag-manager-toolbar tag-manager-toolbar-embedded">
            <div class="tag-manager-summary" id="tag-manager-summary">
              ${state.tags.length} ${state.tags.length === 1 ? 'tag' : 'tags'}
            </div>
            <button type="button" class="btn btn-primary btn-extra-small" id="tag-new-btn">+ New tag</button>
          </div>

          <div class="tag-manager-list" id="tag-list">
            ${renderTagItems()}
          </div>
        </div>
      </div>

      <!-- Recycle Bin section (default collapsed). Batches are a display grouping
           only; operations always act on either a single item or a single
           deleteBatchId. Nothing here silently collapses across batches. -->
      <div class="card settings-card is-collapsed" id="trash-card">
        <div class="settings-card-header" id="trash-card-header" role="button" aria-expanded="false" tabindex="0">
          <h3 class="settings-card-title">Recycle Bin</h3>
          <button type="button" class="settings-card-toggle" aria-label="Toggle Recycle Bin section" tabindex="-1">
            <span class="settings-card-chevron" aria-hidden="true">&#8250;</span>
          </button>
        </div>

        <div class="settings-card-collapsible">
          <p class="settings-card-desc">
            Soft-deleted entries live here. Restore individual items or entire deletion batches;
            permanently delete anything that should not come back. Nothing is removed automatically.
          </p>

          <div class="tag-manager-toolbar tag-manager-toolbar-embedded">
            <div class="tag-manager-summary" id="trash-summary">
              ${renderTrashSummary()}
            </div>
            <button type="button" class="btn btn-danger btn-extra-small" id="trash-empty-btn" ${state.trashEmptyDisabled ? 'disabled' : ''}>
              Empty Recycle Bin
            </button>
          </div>

          <div class="trash-list" id="trash-list">
            ${renderTrashList()}
          </div>
        </div>
      </div>

      <!-- About (last) -->
      <div class="card settings-card">
        <h3 class="settings-card-title">About</h3>
        <p class="settings-about-text">
          <strong>DataLoom</strong> is a small workshop for fine-tuning data. Everything is stored locally in your
          browser (IndexedDB); nothing leaves this device until you export it.
        </p>
        <p class="settings-about-version">v1.0 &middot; Morandi palette</p>
      </div>
    </section>
  `;
}

/* ============================================================
   Data load
   ============================================================ */
async function loadStats() {
  try {
    const [convs, tags, folders] = await Promise.all([
      getAllConversations(),
      getAllTags(),
      getAllFolders(),
    ]);
    const trained = convs.filter((c) => !!c.trained).length;
    state.stats = {
      total: convs.length,
      trained,
      untrained: convs.length - trained,
      tags: tags.length,
      folders: folders.length,
    };
  } catch (err) {
    console.error('[settings] load stats failed:', err);
    state.stats = { total: 0, trained: 0, untrained: 0, tags: 0, folders: 0 };
  }
}

/**
 * Load the full API catalog plus the per-slot bindings (primary /
 * secondary). Cheap enough to run on every page mount; if it grows,
 * add a granular loader and only re-fetch what the user actually
 * touched.
 */
async function loadApis() {
  state.apiLoading = true;
  try {
    const [apis, appSettings] = await Promise.all([
      getAllAPIs(),
      getAppSettings(),
    ]);
    state.apis = apis;
    state.appSettings = appSettings;
  } catch (err) {
    console.error('[settings] load APIs failed:', err);
    state.apis = [];
    state.appSettings = { primaryApiId: null, secondaryApiId: null };
  } finally {
    state.apiLoading = false;
  }
}

/**
 * Render a single API slot row. Looks up the bound API id from
 * `state.appSettings`, finds its record from `state.apis`, and emits the
 * matching name + colored swatch. Falls back to a neutral placeholder
 * when the slot is empty.
 *
 * The bound API's context limit rides along as a pill next to the model
 * name, so the user can see at a glance how much room the model has —
 * without opening the API dialog. Source of truth for the number is
 * `resolveApiContextLimit()` (see components/apiContextBadge.js); when
 * it resolves nothing, the pill is omitted and the row looks as before.
 */
function renderApiSlot(kind) {
  const slotKey = kind === 'primary' ? 'primaryApiId' : 'secondaryApiId';
  const boundId = state.appSettings[slotKey];
  const api = boundId == null ? null : state.apis.find((a) => Number(a.id) === Number(boundId));
  if (!api) {
    return `
      <span class="api-slot-icon is-empty" aria-hidden="true">?</span>
      <span class="api-slot-name is-empty">Not configured</span>
      <span class="api-slot-meta">tap to set</span>
      <span class="api-slot-arrow" aria-hidden="true">&#8250;</span>
    `;
  }
  const ctxBadge = renderApiContextBadge(api, getContextGroups(), { className: 'api-slot-ctx' });
  return `
    <span class="api-slot-icon" style="background-color:${escapeHtml(api.color || '#E8C5C5')};">${escapeHtml(api.icon || 'A')}</span>
    <span class="api-slot-name">${escapeHtml(api.name || 'Untitled API')}</span>
    <span class="api-slot-meta">${escapeHtml(api.model || (api.protocol || ''))}</span>
    ${ctxBadge}
    <span class="api-slot-arrow" aria-hidden="true">&#8250;</span>
  `;
}

/**
 * Scoped DOM update for the API card. Replaces the inner HTML of both
 * slot rows from `state.apis` + `state.appSettings`. No rerender() — we
 * keep the surrounding `.app-main` scroll position and avoid tearing
 * down event listeners on the rest of the page.
 */
function renderApisIntoDom() {
  const container = document.getElementById('page-container');
  if (!container) return;
  const primaryBtn = container.querySelector('[data-slot="primary"] .api-slot-btn');
  if (primaryBtn) primaryBtn.innerHTML = renderApiSlot('primary');
  const secondaryBtn = container.querySelector('[data-slot="secondary"] .api-slot-btn');
  if (secondaryBtn) secondaryBtn.innerHTML = renderApiSlot('secondary');
}

/**
 * Re-fetch both the full API list and the slot bindings, then patch the
 * rendered slots in place. Used after every CRUD operation that could
 * change either side of the relation.
 */
async function refreshApis() {
  await loadApis();
  renderApisIntoDom();
}

function rerender() {
  const container = document.getElementById('page-container');
  if (!container) return;
  container.innerHTML = render();
  bindEvents();
}

/* ============================================================
   Event bindings
   ============================================================ */
function bindEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // Tags collapsible section
  const tagsCard = root.querySelector('#tags-card');
  const tagsHeader = root.querySelector('#tags-card-header');
  if (tagsCard && tagsHeader) {
    const toggle = () => {
      const isCollapsed = tagsCard.classList.contains('is-collapsed');
      tagsCard.classList.toggle('is-collapsed', !isCollapsed);
      tagsCard.classList.toggle('is-expanded', isCollapsed);
      tagsHeader.setAttribute('aria-expanded', String(isCollapsed));
    };
    tagsHeader.addEventListener('click', toggle);
    tagsHeader.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  }

  // Recycle Bin collapsible section
  const trashCard = root.querySelector('#trash-card');
  const trashHeader = root.querySelector('#trash-card-header');
  if (trashCard && trashHeader) {
    const toggle = () => {
      const isCollapsed = trashCard.classList.contains('is-collapsed');
      trashCard.classList.toggle('is-collapsed', !isCollapsed);
      trashCard.classList.toggle('is-expanded', isCollapsed);
      trashHeader.setAttribute('aria-expanded', String(isCollapsed));
    };
    trashHeader.addEventListener('click', toggle);
    trashHeader.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  }

  // API collapsible section (same pattern as the other settings cards)
  const apiCard = root.querySelector('#api-card');
  const apiHeader = root.querySelector('#api-card-header');
  if (apiCard && apiHeader) {
    const toggle = () => {
      const isCollapsed = apiCard.classList.contains('is-collapsed');
      apiCard.classList.toggle('is-collapsed', !isCollapsed);
      apiCard.classList.toggle('is-expanded', isCollapsed);
      apiHeader.setAttribute('aria-expanded', String(isCollapsed));
    };
    apiHeader.addEventListener('click', toggle);
    apiHeader.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  }

  // API slot clicks — delegated once, so we don't re-bind across rerenders.
  if (root.dataset.apiSlotBound !== '1') {
    root.dataset.apiSlotBound = '1';
    root.addEventListener('click', async (e) => {
      const slotBtn = e.target.closest('[data-action="select-api"]');
      if (!slotBtn) return;
      e.stopPropagation();
      e.preventDefault();
      const slotKey = slotBtn.dataset.slotKey; // 'primaryApiId' | 'secondaryApiId'
      if (!slotKey) return;
      await handleApiSlotClick(slotKey);
    });
  }

  const exportBtn = root.querySelector('#settings-export-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      if (state.busy) return;
      const result = await openExportDialog({
        currentFilter: {}, // settings page does not own a filter
        applyFilterDefault: false,
        scope: 'untrained',
      });
      if (result && result.count > 0) {
        // Light feedback - refresh list in case it was on screen
        const listMod = window.__dataListModule;
        if (listMod && typeof listMod.refresh === 'function') {
          try { await listMod.refresh(); } catch (_) {}
        }
      }
    });
  }

  const seedBtn = root.querySelector('#settings-seed-btn');
  if (seedBtn) {
    seedBtn.addEventListener('click', async () => {
      const ok = await confirmDialog(
        'This adds the bundled sample data to your library. Existing items will be kept.',
        { title: 'Reseed sample data?', confirmText: 'Reseed', confirmVariant: 'primary' }
      );
      if (!ok) return;
      try {
        state.busy = true;
        seedBtn.disabled = true;
        seedBtn.textContent = 'Working...';
        await seedSampleData({ force: false });
        await loadStats();
        rerender();
      } catch (err) {
        console.error('[settings] seed failed:', err);
        await alertDialog('Failed to reseed sample data.', { title: 'Error' });
      } finally {
        state.busy = false;
      }
    });
  }

  const clearBtn = root.querySelector('#settings-clear-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      const ok = await confirmDialog(
        'Delete every conversation, tag, and folder from this browser? This cannot be undone.',
        { title: 'Clear all data?', confirmText: 'Clear everything', confirmVariant: 'danger' }
      );
      if (!ok) return;
      const ok2 = await confirmDialog(
        'Really wipe everything? Consider exporting first.',
        { title: 'Are you sure?', confirmText: 'Yes, wipe', confirmVariant: 'danger' }
      );
      if (!ok2) return;
      try {
        state.busy = true;
        clearBtn.disabled = true;
        await clearAll();
        await Promise.all([loadStats(), loadTags()]);
        rerender();
        const listMod = window.__dataListModule;
        if (listMod && typeof listMod.refresh === 'function') {
          try { await listMod.refresh(); } catch (_) {}
        }
      } catch (err) {
        console.error('[settings] clear failed:', err);
        await alertDialog('Failed to clear data.', { title: 'Error' });
      } finally {
        state.busy = false;
      }
    });
  }
}

/* ============================================================
   Embedded tag manager (was tagManager.js)
   ============================================================ */
function renderTagItems() {
  if (state.tagLoading) {
    return `<div class="empty-state">Loading...</div>`;
  }
  if (state.tags.length === 0) {
    return `
      <div class="empty-state">
        <p style="font-size: 17px; margin-bottom: 8px;">No tags yet</p>
        <p style="font-style: normal; color: var(--color-text-tertiary); font-size: 13px;">
          Tap "+ New tag" to create your first one.
        </p>
      </div>
    `;
  }
  return state.tags.map((tag) => renderTagItem(tag)).join('');
}

function renderTagItem(tag) {
  return `
    <article class="tag-row" data-id="${tag.id}">
      <span class="tag-row-swatch" style="background:${escapeHtml(tag.color)};" aria-hidden="true"></span>
      <div class="tag-row-body">
        <div class="tag-row-name">${escapeHtml(tag.name)}</div>
        <div class="tag-row-meta">${tag.count} ${tag.count === 1 ? 'use' : 'uses'}</div>
      </div>
      <button type="button" class="tag-row-overflow-btn"
              data-action="open-tag-menu"
              data-id="${tag.id}"
              aria-haspopup="true" aria-expanded="false"
              aria-label="More actions for ${escapeHtml(tag.name)}">&#8943;</button>
    </article>
  `;
}

async function loadTags() {
  state.tagLoading = true;
  renderTagList();
  try {
    state.tags = await getTagsWithUsage();
  } catch (err) {
    console.error('[settings] tag load failed:', err);
    state.tags = [];
  } finally {
    state.tagLoading = false;
  }
}

/**
 * Re-render ONLY the tag list region (#tag-list) inside the tags card.
 *
 * This is deliberately a scoped DOM update �?we replace innerHTML of the
 * list container only, never #page-container or any parent. Scoped updates
 * are required because the surrounding `.app-main` is `overflow-y: auto`;
 * rebuilding the whole page-container would reset its scrollTop to 0 and
 * jump the user back to the top of the settings page every time they add,
 * edit, or delete a tag.
 *
 * Note: event handlers inside the tag list (edit / delete buttons) use
 * event delegation on #page-container (see bindTagEvents), so replacing
 * #tag-list's innerHTML does not lose any click handlers.
 */
function renderTagList() {
  const list = document.getElementById('tag-list');
  if (list) list.innerHTML = renderTagItems();
}

/**
 * Run a tag-mutating DB operation and apply all DOM updates that should
 * follow a successful tag change. Centralising this here means there is
 * exactly one place that decides "after a tag changes, which pieces of the
 * UI need to update" �?and exactly one place where we promise never to
 * call rerender().
 *
 * Scoped DOM updates only (renderTagList, updateStatsTiles,
 * updateTagSummary) �?never rerender(). This keeps the surrounding
 * `.app-main` scrollTop untouched.
 *
 * @param {() => Promise<void>} fn  The DB write to perform (may throw on
 *   duplicate tag / validation errors; callers handle the error).
 */
async function applyTagChange(fn) {
  await fn();
  await loadTags();
  await loadStats();
  renderTagList();
  updateStatsTiles();
  updateTagSummary();
  notifyTagChange();
}

/**
 * Update only the stats numbers and the tags summary text instead of
 * rebuilding the whole page-container. Rebuilding innerHTML on
 * `#page-container` resets the scroll position of the surrounding
 * `.app-main` (`overflow-y: auto`) to 0, which made deleting a tag jump
 * the user back to the top of the settings page.
 */
function updateStatsTiles() {
  const s = state.stats;
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  set('stats-total', s.total);
  set('stats-trained', s.trained);
  set('stats-untrained', s.untrained);
  set('stats-tags', s.tags);
}

function updateTagSummary() {
  const el = document.getElementById('tag-manager-summary');
  if (!el) return;
  const n = state.tags.length;
  el.textContent = `${n} ${n === 1 ? 'tag' : 'tags'}`;
}

function bindTagEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // The ⋯ primitive owns click-on-trigger / outside-click / Escape / aria.
  // It also routes each menu item's click back via onAction(actionId, trigger).
  // Bind once per page mount — the delegated listener is idempotent across
  // re-renders (re-rendered rows are picked up automatically), so we don't
  // need a flag here.
  if (root.dataset.tagOverflowBound !== '1') {
    root.dataset.tagOverflowBound = '1';
    mountOverflowTrigger({
      rootEl: root,
      container: root,
      triggerSelector: '[data-action="open-tag-menu"]',
      items: [
        { id: 'edit-tag',   label: 'Edit' },
        { id: 'delete-tag', label: 'Delete', danger: true },
      ],
      onAction: async (actionId, trigger) => {
        const id = Number(trigger.dataset.id);
        if (actionId === 'edit-tag') {
          await handleEditTag(id);
        } else if (actionId === 'delete-tag') {
          await handleDeleteTag(id);
        }
      },
    });
  }

  const newBtn = root.querySelector('#tag-new-btn');
  if (newBtn) {
    newBtn.addEventListener('click', async () => {
      const result = await openNewTagDialog();
      if (!result) return;
      try {
        await applyTagChange(() => addTag(result.name, result.color));
      } catch (err) {
        console.error('[settings] tag add failed:', err);
        const message = err && err.code === 'DUPLICATE_TAG'
          ? err.message
          : 'Could not create tag. A tag with that name may already exist.';
        await alertDialog(message, { title: 'Error' });
      }
    });
  }
}

async function handleEditTag(id) {
  const tag = state.tags.find((t) => t.id === id);
  if (!tag) return;
  const result = await openEditTagDialog(tag);
  if (!result) return;
  try {
    await applyTagChange(() => updateTag(id, { name: result.name, color: result.color }));
  } catch (err) {
    console.error('[settings] tag edit failed:', err);
    const message = err && err.code === 'DUPLICATE_TAG'
      ? `A tag named "${result.name}" already exists.`
      : 'Could not save tag. A tag with that name may already exist.';
    await alertDialog(message, { title: 'Error' });
  }
}

async function handleDeleteTag(id) {
  const tag = state.tags.find((t) => t.id === id);
  if (!tag) return;
  const ok = await confirmDialog(
    tag.count > 0
      ? `This tag is used on ${tag.count} ${tag.count === 1 ? 'conversation' : 'conversations'}. It will be removed from those conversations.`
      : 'This tag is not currently in use.',
    { title: `Delete "${tag.name}"?`, confirmText: 'Delete', confirmVariant: 'danger' }
  );
  if (!ok) return;
  try {
    await applyTagChange(() => deleteTag(id));
  } catch (err) {
    console.error('[settings] tag delete failed:', err);
    await alertDialog('Failed to delete tag.', { title: 'Error' });
  }
}

function notifyTagChange() {
  window.__dataLoomTagsDirty = true;
  const listMod = window.__dataListModule;
  if (listMod && typeof listMod.refresh === 'function') {
    listMod.refresh().catch(() => {});
  }
}

/* ============================================================
   Trash events
   ============================================================ */

/* Shared by the Recycle Bin tree: visual cap on indent depth + per-level
 * indent step. Kept as constants because the Recycle Bin still emits
 * nested rows that need both for layout. */
const FOLDER_TREE_MAX_DEPTH = 6;
const FOLDER_TREE_INDENT_STEP = 18;

function bindTrashEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // One-time banner shown when app startup auto-purged some batches. The
  // notice is cleared so a later Settings visit in the same session does
  // not re-show it; the dataset flag additionally prevents the banner from
  // re-rendering on every re-bind of events after a trash mutation.
  const notice = window.__trashPurgeNotice;
  if (notice && !root.dataset.trashPurgeBannerShown) {
    root.dataset.trashPurgeBannerShown = '1';
    window.__trashPurgeNotice = null;
    const card = root.querySelector('#trash-card .settings-card-collapsible');
    if (card) {
      const banner = document.createElement('div');
      banner.className = 'trash-purge-banner';
      const parts = [];
      if (notice.batches) parts.push(`${notice.batches} batch${notice.batches === 1 ? '' : 'es'}`);
      if (notice.conversations) parts.push(`${notice.conversations} conversation${notice.conversations === 1 ? '' : 's'}`);
      if (notice.folders) parts.push(`${notice.folders} folder${notice.folders === 1 ? '' : 's'}`);
      banner.textContent = `Auto-purged: ${parts.join(', ')} (older than ${TRASH_EXPIRY_DAYS_VALUE} days).`;
      card.prepend(banner);
    }
  }

  // Recycle Bin tree expand/collapse toggle for individual folder rows.
  // Mirrors the main folder-tree chevron pattern (data-action="toggle-folder-expand"):
  // only mutates state.expandedTrashFolderIds and re-renders the trash list
  // region in place. Bound once via a dataset flag so it survives the
  // multiple bindEvents() calls that happen after a trash mutation
  // (applyTrashChange → renderTrashIntoDom does not rebind events itself,
  // but a full rerender does call bindEvents again).
  if (root.dataset.trashFolderExpandBound !== '1') {
    root.dataset.trashFolderExpandBound = '1';
    root.addEventListener('click', (e) => {
      const expandBtn = e.target.closest('[data-action="toggle-trash-folder-expand"]');
      if (!expandBtn) return;
      e.stopPropagation();
      const id = Number(expandBtn.dataset.id);
      if (!Number.isFinite(id)) return;
      if (!(state.expandedTrashFolderIds instanceof Set)) {
        state.expandedTrashFolderIds = new Set();
      }
      if (state.expandedTrashFolderIds.has(id)) {
        state.expandedTrashFolderIds.delete(id);
      } else {
        state.expandedTrashFolderIds.add(id);
      }
      renderTrashIntoDom();
    });
  }

  // Restore entire batch button (header)
  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-trash-restore-batch]');
    if (!btn) return;
    const batchId = btn.dataset.trashRestoreBatch;
    if (!batchId) return;
    if (state.busy) return;
    await handleRestoreBatch(batchId);
  });

  // Empty trash now button
  const emptyBtn = root.querySelector('#trash-empty-btn');
  if (emptyBtn) {
    emptyBtn.addEventListener('click', async () => {
      if (state.busy) return;
      await handleEmptyTrash();
    });
  }

  // Per-batch ⋯ overflow menu (Restore batch / Delete batch permanently)
  if (root.dataset.trashBatchOverflowBound !== '1') {
    root.dataset.trashBatchOverflowBound = '1';
    mountOverflowTrigger({
      rootEl: root,
      container: root,
      triggerSelector: '[data-action="open-batch-menu"]',
      items: [
        { id: 'restore-batch', label: 'Restore batch' },
        { id: 'delete-batch',  label: 'Delete permanently', danger: true },
      ],
      onAction: async (actionId, trigger) => {
        if (state.busy) return;
        const batchId = trigger.dataset.batchId;
        if (!batchId) return;
        if (actionId === 'restore-batch') return handleRestoreBatch(batchId);
        if (actionId === 'delete-batch')  return handleDeleteBatchPermanently(batchId);
      },
    });
  }

  // Per-item ⋯ overflow menu (Restore this item)
  if (root.dataset.trashItemOverflowBound !== '1') {
    root.dataset.trashItemOverflowBound = '1';
    mountOverflowTrigger({
      rootEl: root,
      container: root,
      triggerSelector: '[data-action="open-trash-item-menu"]',
      items: [
        { id: 'restore-item', label: 'Restore' },
      ],
      onAction: async (actionId, trigger) => {
        if (state.busy) return;
        const id = Number(trigger.dataset.id);
        const kind = trigger.dataset.kind;
        if (actionId === 'restore-item') return handleRestoreItem(kind, id);
      },
    });
  }
}

/* ----- Tag dialog (used by both create and edit flows) -----
 *
 * The same dialog body, color picker, and keyboard/click handling is
 * shared between the create-new-tag and edit-tag flows. The two thin
 * wrappers below (openNewTagDialog / openEditTagDialog) only choose the
 * title / confirm label / initial values �?there is no behaviour
 * branching inside the body itself, so changes to the layout or the
 * picker cannot accidentally diverge between the two flows.
 */
function openTagDialog({ title, confirmText, initial }) {
  return new Promise((resolve) => {
    closeExistingTagDialog();

    const seedColor = (initial && initial.color) || PRESET_COLORS[0];
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'tag-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-tag-create" role="dialog" aria-modal="true">
        <h3 class="dialog-title">${escapeHtml(title)}</h3>
        <div class="tag-dialog-field">
          <label class="dialog-label">Name</label>
          <input type="text" class="dialog-input" id="tag-dialog-name"
                 placeholder="e.g. Romance" maxlength="40"
                 value="${escapeHtml((initial && initial.name) || '')}" />
        </div>
        <div class="tag-dialog-field">
          <label class="dialog-label">Color</label>
          <div class="color-picker" id="tag-dialog-colors">
            ${renderColorPicker(seedColor)}
          </div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
          <button type="button" class="btn btn-primary" data-action="confirm" id="tag-dialog-confirm">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    let chosenColor = rgbToHex(seedColor);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { closeExistingTagDialog(); resolve(null); return; }
      const pick = e.target.closest('[data-action="pick-color"]');
      if (pick) {
        chosenColor = pick.dataset.color;
        overlay.querySelectorAll('[data-action="pick-color"]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.color && b.dataset.color.toLowerCase() === chosenColor.toLowerCase());
        });
        const customInput = overlay.querySelector('[data-action="pick-custom-color"]');
        if (customInput) customInput.value = chosenColor;
        return;
      }
      if (e.target.closest('[data-action="cancel"]')) { closeExistingTagDialog(); resolve(null); return; }
      if (e.target.closest('[data-action="confirm"]')) {
        const nameInput = overlay.querySelector('#tag-dialog-name');
        const name = (nameInput.value || '').trim();
        if (!name) {
          nameInput.focus();
          nameInput.classList.add('input-error');
          setTimeout(() => nameInput.classList.remove('input-error'), 900);
          return;
        }
        closeExistingTagDialog();
        resolve({ name, color: chosenColor });
      }
    });

    overlay.addEventListener('change', (e) => {
      if (e.target.matches('[data-action="pick-custom-color"]')) {
        chosenColor = e.target.value;
        overlay.querySelectorAll('[data-action="pick-color"]').forEach((b) => b.classList.remove('is-active'));
      }
    });

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeExistingTagDialog();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      } else if (ev.key === 'Enter' && !ev.shiftKey) {
        if (ev.target && ev.target.id === 'tag-dialog-name') {
          ev.preventDefault();
          const confirmBtn = overlay.querySelector('[data-action="confirm"]');
          if (confirmBtn) confirmBtn.click();
        }
      }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    setTimeout(() => {
      const nameInput = overlay.querySelector('#tag-dialog-name');
      if (nameInput) {
        nameInput.focus();
        if (initial && initial.name) nameInput.select();
      }
    }, 0);
  });
}

export function openNewTagDialog() {
  return openTagDialog({
    title: 'New tag',
    confirmText: 'Create',
  });
}

export function openEditTagDialog(tag) {
  return openTagDialog({
    title: 'Edit tag',
    confirmText: 'Save',
    // tag.color may be stored as rgb(...) in the DB, but <input type="color">
    // only accepts #rrggbb. Normalise here so the picker never receives an
    // invalid CSS colour (which would log "does not conform to the required
    // format").
    initial: { name: tag.name, color: rgbToHex(tag.color) },
  });
}

function closeExistingTagDialog() {
  const existing = document.getElementById('tag-dialog-overlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
}

function renderColorPicker(current) {
  return PRESET_COLORS.map((c) => `
    <button type="button"
            class="color-swatch ${c.toLowerCase() === (current || '').toLowerCase() ? 'is-active' : ''}"
            style="background:${c};"
            data-action="pick-color"
            data-color="${c}"
            aria-label="Pick color ${c}"></button>
  `).join('') + `
    <label class="color-swatch color-swatch-custom" title="Custom color">
      <input type="color" class="color-swatch-input"
             value="${escapeHtml(current || '#E8C5C5')}"
             data-action="pick-custom-color" />
      <span aria-hidden="true">+</span>
    </label>
  `;
}

/* ============================================================
   Trash section (Phase 2)
   ============================================================ */

/**
 * Group current trash records by deleteBatchId for display only.
 *
 * deleteBatchId is minted at the deletion site (dataList multi-select,
 * dataDetail single delete, folderDialog single delete, softDeleteFolder
 * cascade). All items that share the same deleteBatchId were dropped in
 * the SAME user-initiated deletion event, so they appear together in one
 * recycle-bin card. Items soft-deleted independently (e.g. multi-select
 * of N conversations) intentionally share the batchId to land in one card.
 *
 * IMPORTANT: the returned groups are a view. Every operation below acts on
 * either a single item id or a single batchId — never on a "cross-batch
 * aggregate". The grouping never enters the logic path.
 */
function groupTrashByBatch() {
  const { conversations, folders } = state.trash;
  const byBatch = new Map();
  for (const f of folders) {
    if (f.deleteBatchId == null) continue;
    if (!byBatch.has(f.deleteBatchId)) byBatch.set(f.deleteBatchId, { folders: [], conversations: [] });
    byBatch.get(f.deleteBatchId).folders.push(f);
  }
  for (const c of conversations) {
    if (c.deleteBatchId == null) continue;
    if (!byBatch.has(c.deleteBatchId)) byBatch.set(c.deleteBatchId, { folders: [], conversations: [] });
    byBatch.get(c.deleteBatchId).conversations.push(c);
  }
  return Array.from(byBatch.entries())
    .map(([batchId, items]) => {
      const all = [...items.folders, ...items.conversations];
      const minDeletedAt = all
        .map((x) => new Date(x.deletedAt).getTime())
        .reduce((a, b) => Math.min(a, b), Date.now());
      // Folder sub-tree within the batch — root first, then children sorted
      // by parent order so the UI displays a familiar tree.
      const sortedFolders = items.folders.slice().sort((a, b) => {
        const pa = a.parentId == null ? -1 : a.parentId;
        const pb = b.parentId == null ? -1 : b.parentId;
        if (pa !== pb) return pa - pb;
        const oa = typeof a.order === 'number' ? a.order : 0;
        const ob = typeof b.order === 'number' ? b.order : 0;
        if (oa !== ob) return oa - ob;
        return (a.id || 0) - (b.id || 0);
      });
      return {
        batchId,
        folders: sortedFolders,
        conversations: items.conversations,
        sortKey: minDeletedAt,
      };
    })
    .sort((a, b) => b.sortKey - a.sortKey);
}

function renderTrashSummary() {
  const { conversations, folders } = state.trash;
  const total = conversations.length + folders.length;
  if (total === 0) return 'Recycle Bin is empty.';
  return `${total} item${total === 1 ? '' : 's'} in Recycle Bin`;
}

function formatRelativeTime(deletedAt) {
  if (!deletedAt) return '';
  const t = new Date(deletedAt).getTime();
  if (Number.isNaN(t)) return '';
  const diffMs = Date.now() - t;
  if (diffMs < 60_000) return 'just now';
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

function renderTrashItemRow({ kind, item }) {
  const title = kind === 'folder' ? item.name : (item.title || 'Untitled');
  const meta = kind === 'folder'
    ? 'Folder'
    : `${Array.isArray(item.conversations) ? item.conversations.length : 0} turn${Array.isArray(item.conversations) && item.conversations.length === 1 ? '' : 's'}`;
  const expired = isTrashExpired(item.deletedAt);
  return `
    <div class="trash-item" data-trash-item-kind="${kind}" data-trash-item-id="${item.id}" data-trash-batch-id="${escapeHtml(item.deleteBatchId || '')}">
      <span class="trash-item-icon" aria-hidden="true">${kind === 'folder' ? '\u{1F4C1}' : '\u{1F4AC}'}</span>
      <span class="trash-item-title">${escapeHtml(title)}</span>
      <span class="trash-item-meta">${escapeHtml(meta)}</span>
      ${expired ? '<span class="trash-expired-pill" title="Older than ' + TRASH_EXPIRY_DAYS_VALUE + ' days">Over ' + TRASH_EXPIRY_DAYS_VALUE + ' days</span>' : ''}
      <button type="button" class="btn btn-ghost btn-extra-small trash-item-overflow-btn"
              data-action="open-trash-item-menu" data-id="${item.id}" data-kind="${kind}"
              aria-label="More actions for ${escapeHtml(title)}"
              aria-expanded="false">&ctdot;</button>
    </div>
  `;
}

/**
 * Render a folder row within the trash batch tree as a flat list.
 *
 * Reuses renderTrashItemRow for the folder itself (kept as a single shared
 * renderer for both folder and conversation rows), but wraps it in a
 * .trash-folder-tree-row container with a chevron toggle. Mirrors the
 * pattern used by the main folders tree so the two trees feel like
 * one primitive.
 *
 * Each folder starts COLLAPSED: the user opens only what they need by
 * tapping the chevron. When collapsed, child rows and the folder's own
 * conversations are NOT emitted; tapping the chevron toggles the folder
 * id in state.expandedTrashFolderIds and the next render emits the
 * children inline below the parent row.
 *
 * Returns an array of HTML strings (one per row) so the caller can flatten
 * them under .trash-batch-tree. Recurses with depth+1.
 */
function renderTrashFolderTreeRow(folder, depth, folders, conversations) {
  const folderId = Number(folder.id);
  const isExpanded = state.expandedTrashFolderIds instanceof Set && state.expandedTrashFolderIds.has(folderId);
  const childFolders = folders.filter((f) => Number(f.parentId) === folderId);
  const folderConvs = conversations.filter((c) => Number(c.folderId) === folderId);
  // "Has children" = sub-folders OR conversations directly inside it.
  // Either one justifies a chevron so the user can drill into the folder.
  const hasChildren = childFolders.length > 0 || folderConvs.length > 0;
  const depthClamped = Math.min(depth, FOLDER_TREE_MAX_DEPTH);
  const indentPx = depthClamped * FOLDER_TREE_INDENT_STEP;
  const chevron = hasChildren
    ? `<button type="button" class="folder-tree-row-chevron ${isExpanded ? 'is-expanded' : ''}"
                data-action="toggle-trash-folder-expand"
                data-id="${folderId}"
                aria-label="${isExpanded ? 'Collapse' : 'Expand'} folder contents"
                aria-expanded="${String(isExpanded)}">\u203A</button>`
    : `<span class="folder-tree-row-chevron folder-tree-row-chevron--none" aria-hidden="true"></span>`;
  const folderRowHtml = renderTrashItemRow({ kind: 'folder', item: folder });
  const rows = [`
    <div class="trash-folder-tree-row ${isExpanded ? 'is-expanded' : ''}"
         data-folder-id="${folderId}" data-depth="${depthClamped}"
         style="padding-left:${indentPx}px;">
      ${chevron}
      <div class="trash-folder-tree-row-inner">${folderRowHtml}</div>
    </div>
  `];
  if (isExpanded) {
    // Conversations belonging to this folder (by folderId match).
    for (const c of folderConvs) {
      rows.push(`
        <div class="trash-folder-conversation-row" style="padding-left:${indentPx + FOLDER_TREE_INDENT_STEP}px;">
          ${renderTrashItemRow({ kind: 'conversation', item: c })}
        </div>
      `);
    }
    // Recurse for child folders — same flat-list pattern, indented one
    // step further so the tree reads top-to-bottom regardless of depth.
    for (const child of childFolders) {
      const childRows = renderTrashFolderTreeRow(child, depth + 1, folders, conversations);
      for (const cr of childRows) rows.push(cr);
    }
  }
  return rows;
}

/**
 * Render conversations that don't belong to any folder in this batch
 * (unfiled items: folderId is null or the referenced folder is not in this batch).
 */
function renderTrashOrphanConversations(conversations, folders) {
  const folderIds = new Set(folders.map((f) => f.id));
  const orphans = conversations.filter(
    (c) => c.folderId == null || !folderIds.has(Number(c.folderId))
  );
  if (orphans.length === 0) return '';
  return orphans.map((c) => renderTrashItemRow({ kind: 'conversation', item: c })).join('');
}

function renderTrashBatch(batch) {
  const fCount = batch.folders.length;
  const cCount = batch.conversations.length;
  const counts = [];
  if (fCount > 0) counts.push(`${fCount} folder${fCount === 1 ? '' : 's'}`);
  if (cCount > 0) counts.push(`${cCount} conversation${cCount === 1 ? '' : 's'}`);
  const countsLabel = counts.length > 0 ? counts.join(' \u00b7 ') : 'Empty batch';
  // Expiry is now evaluated per item (see purgeExpiredTrashBatches) so a
  // card can contain a mix of expired and non-expired items. The per-row
  // pill in renderTrashItemRow is the single source of truth; the header
  // used to surface a "Over N days" pill when ANY item was expired, which
  // became misleading under the new semantics and is intentionally omitted.
  // Root folders: those with parentId null or whose parent is not in this batch
  const folderIds = new Set(batch.folders.map((f) => f.id));
  const rootFolders = batch.folders.filter(
    (f) => f.parentId == null || !folderIds.has(Number(f.parentId))
  );
  // Sort root folders: parent first, then by order/id
  const sortedRootFolders = rootFolders.slice().sort((a, b) => {
    const oa = typeof a.order === 'number' ? a.order : 0;
    const ob = typeof b.order === 'number' ? b.order : 0;
    if (oa !== ob) return oa - ob;
    return (a.id || 0) - (b.id || 0);
  });
  // Flatten the per-folder row arrays into a single string under the batch.
  // Each folder starts collapsed (state.expandedTrashFolderIds starts empty)
  // so on first open each row stands alone — children only show after the
  // user taps the chevron. This keeps a long batch from sprawling open
  // immediately and matches the "open only what you need" pattern used by
  // the main folders tree.
  const treeRowsHtml = sortedRootFolders
    .flatMap((f) => renderTrashFolderTreeRow(f, 0, batch.folders, batch.conversations))
    .join('');
  const orphanRowsHtml = renderTrashOrphanConversations(batch.conversations, batch.folders);
  return `
    <article class="trash-batch" data-batch-id="${escapeHtml(batch.batchId)}">
      <header class="trash-batch-header">
        <span class="trash-batch-counts">${escapeHtml(countsLabel)}</span>
        <span class="trash-batch-time">${escapeHtml(formatRelativeTime(new Date(batch.sortKey).toISOString()))}</span>
        <button type="button" class="btn btn-primary btn-extra-small"
                data-trash-restore-batch="${escapeHtml(batch.batchId)}"
                aria-label="Restore entire batch">Restore</button>
        <button type="button" class="btn btn-ghost btn-extra-small trash-batch-overflow-btn"
                data-action="open-batch-menu" data-batch-id="${escapeHtml(batch.batchId)}"
                aria-label="More actions for this batch"
                aria-expanded="false">&ctdot;</button>
      </header>
      <div class="trash-batch-tree">
        ${treeRowsHtml}
        ${orphanRowsHtml ? `<div class="trash-orphan-conversations">${orphanRowsHtml}</div>` : ''}
      </div>
    </article>
  `;
}

function renderTrashList() {
  const groups = groupTrashByBatch();
  if (groups.length === 0) {
    return `<div class="trash-empty">The Recycle Bin is empty.</div>`;
  }
  return groups.map(renderTrashBatch).join('');
}

async function loadTrash() {
  state.trash.loading = true;
  try {
    const { conversations, folders } = await getTrashItems();
    state.trash.conversations = conversations;
    state.trash.folders = folders;
    state.trashEmptyDisabled = (conversations.length + folders.length) === 0;
    // Initialize the trash expand-state Set on first load (subsequent
    // loads keep whatever the user already chose). Empty by default so
    // every folder starts collapsed, matching the "open only what you
    // need" affordance of the chevron in each row.
    if (state.expandedTrashFolderIds == null) {
      state.expandedTrashFolderIds = new Set();
    }
  } catch (err) {
    console.error('[settings] load trash failed:', err);
    state.trash.conversations = [];
    state.trash.folders = [];
    state.trashEmptyDisabled = true;
  } finally {
    state.trash.loading = false;
  }
}

/**
 * Run an async mutation, then refresh ONLY the trash list region in-place.
 * Unlike applyTagChange we never call rerender() here —
 * the user is typically browsing this very card and we don't want to lose
 * scroll position.
 */
async function applyTrashChange(fn) {
  try {
    state.busy = true;
    await fn();
  } catch (err) {
    console.error('[settings] trash operation failed:', err);
    await alertDialog('Recycle Bin operation failed. Please try again.', { title: 'Error' });
  } finally {
    state.busy = false;
    await loadTrash();
    renderTrashIntoDom();
  }
}

/**
 * In-place refresh of the trash list region. Reads state.trash and writes
 * into #trash-list and #trash-summary (if present).
 */
function renderTrashIntoDom() {
  const list = document.getElementById('trash-list');
  if (list) list.innerHTML = renderTrashList();
  const summary = document.getElementById('trash-summary');
  if (summary) summary.innerHTML = renderTrashSummary();
  const emptyBtn = document.getElementById('trash-empty-btn');
  if (emptyBtn) {
    if (state.trashEmptyDisabled) emptyBtn.setAttribute('disabled', 'disabled');
    else emptyBtn.removeAttribute('disabled');
  }
}

/* ----- Trash actions ----- */

async function handleRestoreBatch(batchId) {
  await applyTrashChange(async () => {
    await restoreBatch(batchId);
  });
}

async function handleRestoreItem(kind, id) {
  await applyTrashChange(async () => {
    if (kind === 'folder') await restoreFolder(id);
    else await restoreConversation(id);
  });
}

/* ============================================================
   API slot handlers
   ============================================================ */

/**
 * Open the API selector dialog for the given slot, then dispatch the
 * user's choice to either the slot binding (Select / Clear) or the
 * detail dialog (New / Edit). Selecting an API both writes to
 * `state.appSettings` AND patches the DOM in place so the user sees
 * the change immediately without a full page rerender.
 */
async function handleApiSlotClick(slotKey) {
  await loadApis();
  const currentId = state.appSettings[slotKey];
  await openApiSelectorDialog({
    apis: state.apis,
    // Show each candidate's context window in the list, so the user can
    // compare models before committing the slot to one of them.
    contextGroups: getContextGroups(),
    selectedId: currentId == null ? null : Number(currentId),
    onSelect: async (api) => {
      const patch = {};
      patch[slotKey] = api == null ? null : Number(api.id);
      await updateAppSettings(patch);
      await loadApis();
      renderApisIntoDom();
    },
    onEdit: async (api) => {
      const result = await openApiDetailDialog({ api });
      // result is the saved API or null (cancel / delete).
      // Always refresh — the user may have added/deleted/edited
      // through this dialog.
      await refreshApis();
      void result;
    },
    onNew: async () => {
      await openApiDetailDialog({});
      await refreshApis();
    },
  });
}

async function handleDeleteBatchPermanently(batchId) {
  // Locate the batch root (a folder with this batchId, or the first folder in the batch).
  const folderInBatch = state.trash.folders.find((f) => f.deleteBatchId === batchId);
  const convsInBatch = state.trash.conversations.filter((c) => c.deleteBatchId === batchId);
  const fCount = state.trash.folders.filter((f) => f.deleteBatchId === batchId).length;
  const cCount = convsInBatch.length;
  const msgParts = [];
  if (fCount > 0) msgParts.push(`${fCount} folder${fCount === 1 ? '' : 's'} (with everything inside)`);
  if (cCount > 0) msgParts.push(`${cCount} conversation${cCount === 1 ? '' : 's'}`);
  const ok = await confirmDialog(
    `Permanently delete ${msgParts.join(' and ')}? This cannot be undone.`,
    { title: 'Delete this batch permanently?', confirmText: 'Delete forever', confirmVariant: 'danger' }
  );
  if (!ok) return;
  await applyTrashChange(async () => {
    // Hard-delete conversations first (order matches cascadeDeleteFolder).
    if (cCount > 0) {
      await hardDeleteConversations(convsInBatch.map((c) => c.id));
    }
    // Hard-delete the folder subtree starting at the root.
    if (folderInBatch) {
      await hardDeleteFolderDeep(folderInBatch.id);
    }
  });
}

async function handleEmptyTrash() {
  const { conversations, folders } = state.trash;
  const cCount = conversations.length;
  const fCount = folders.length;
  if (cCount === 0 && fCount === 0) return;
  const msgParts = [];
  if (cCount > 0) msgParts.push(`${cCount} conversation${cCount === 1 ? '' : 's'}`);
  if (fCount > 0) msgParts.push(`${fCount} folder${fCount === 1 ? '' : 's'} (with everything inside)`);
  const ok = await confirmDialog(
    `Permanently delete ${msgParts.join(' and ')} from the trash? This cannot be undone.`,
    { title: 'Empty trash now?', confirmText: 'Empty trash', confirmVariant: 'danger' }
  );
  if (!ok) return;
  await applyTrashChange(async () => {
    // Group by batch to drive hardDeleteFolderDeep per batch root.
    const groups = groupTrashByBatch();
    for (const g of groups) {
      if (g.conversations.length > 0) {
        await hardDeleteConversations(g.conversations.map((c) => c.id));
      }
      const rootFolder = g.folders.find((f) => f.parentId == null) || g.folders[0];
      if (rootFolder) {
        await hardDeleteFolderDeep(rootFolder.id);
      }
    }
  });
  // Refresh stats + tag list too — Empty trash frees items globally.
  await loadStats();
  await loadTags();
  rerender();
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  title: 'Settings',
  header: { title: 'Settings', showBack: true, backRoute: 'dataList' },

  async render() {
    // Load APIs before render() so the slot rows show the right bindings
    // on the first paint; tags/stats are also read in parallel.
    await Promise.all([loadStats(), loadTags(), loadApis(), loadContextLimits()]);
    return render();
  },

  async mount() {
    bindEvents();
    bindTagEvents();
    bindTrashEvents();
    bindContextLimitsEvents();
    // Editing the catalogue changes the estimated context limits shown on
    // the API slot rows, so re-patch them in place. Guarded by a dataset
    // flag because the router keeps the same #page-container element
    // across navigations (it only swaps its innerHTML), so without this
    // every visit to Settings would stack another listener.
    const container = document.getElementById('page-container');
    if (container && container.dataset.ctxLimitSyncBound !== '1') {
      container.dataset.ctxLimitSyncBound = '1';
      onContextLimitsChanged(() => renderApisIntoDom());
    }
    // Initial async load of trash (after the card exists in the DOM).
    await loadTrash();
    renderTrashIntoDom();
    // Render API slots with the data we loaded in render(). bindEvents()
    // already wired the click handlers.
    renderApisIntoDom();
  },
};

