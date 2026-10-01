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
         getTagsWithUsage, getFoldersWithUsage, getFolderTree, buildBreadcrumb,
         addFolder, updateFolder, softDeleteFolder, cascadeCollect, copyFolderDeep,
         moveFolder, flattenFolderTree,
         addTag, updateTag, deleteTag,
         getTrashItems, restoreConversation, restoreFolder, restoreBatch,
         hardDeleteConversation, hardDeleteConversations, hardDeleteFolderDeep,
         isTrashExpired, TRASH_EXPIRY_DAYS_VALUE } from '../services/db.js';
import { escapeHtml } from '../components/layout.js';
import { openExportDialog } from '../components/exportDialog.js';
import { openFolderPickerForMove } from '../components/folderSelector.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import { openNewFolderDialog as openNewFolderDialogComponent, openEditFolderDialog as openEditFolderDialogComponent } from '../components/folderDialog.js';
import { mountOverflowTrigger } from '../components/overflowMenu.js';
import { softColorFor } from '../components/tagBadge.js';

const state = {
  stats: { total: 0, trained: 0, untrained: 0, tags: 0, folders: 0 },
  busy: false,
  currentFilter: {},
  // Tag manager state (was in tagManager.js, now embedded).
  tags: [],
  tagLoading: false,
  // Folder manager state.
  folders: [],
  folderLoading: false,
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
  // Set of folder ids whose sub-tree is currently expanded in the settings
  // tree view. The default for new visits is "all expanded" so the user
  // sees the full tree on first open; the chevron in each card collapses
  // individual sub-trees that get in the way.
  expandedFolderIds: null,
  // Set of folder ids whose sub-tree is currently expanded inside the
  // Recycle Bin batch tree. Initialized to an empty Set so every folder
  // starts collapsed — the user opens only what they need by tapping the
  // chevron. Mirrors the same Set pattern as expandedFolderIds above, but
  // kept separate so toggling one tree does not affect the other.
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

      <!-- Folders section (new, between Data and Tags) -->
      <div class="card settings-card is-collapsed" id="folders-card">
        <div class="settings-card-header" id="folders-card-header" role="button" aria-expanded="false" tabindex="0">
          <h3 class="settings-card-title">Folders</h3>
          <button type="button" class="settings-card-toggle" aria-label="Toggle folders section" tabindex="-1">
            <span class="settings-card-chevron" aria-hidden="true">\u203A</span>
          </button>
        </div>

        <div class="settings-card-collapsible">
          <p class="settings-card-desc">Create, rename, recolor, and delete folders. Deleting a folder also removes everything inside.</p>

          <div class="tag-manager-toolbar tag-manager-toolbar-embedded">
            <div class="tag-manager-summary" id="folder-manager-summary">
              ${state.folders.length} ${state.folders.length === 1 ? 'folder' : 'folders'}
            </div>
            <button type="button" class="btn btn-primary btn-extra-small" id="folder-new-btn">+ New folder</button>
          </div>

          <div class="folder-manager-tree" id="folder-list">
            ${renderFolderItems()}
          </div>
        </div>
      </div>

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
        await Promise.all([loadStats(), loadTags(), loadFolders()]);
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
  // need a flag here, but we keep one for symmetry with bindFolderEvents.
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
   Embedded folder manager
   ============================================================ */

function renderFolderItems() {
  if (state.folderLoading) {
    return `<div class="empty-state">Loading...</div>`;
  }
  if (state.folders.length === 0) {
    return `
      <div class="empty-state">
        <p style="font-size: 17px; margin-bottom: 8px;">No folders yet</p>
        <p style="font-style: normal; color: var(--color-text-tertiary); font-size: 13px;">
          Tap "+ New folder" to create your first one.
        </p>
      </div>
    `;
  }
  // Render one card per top-level folder; each card hosts its entire
  // descendant tree (expanded by default). Sibling folder cards stack
  // vertically with a small gap, matching the .tag-row visual language.
  return renderFolderCards();
}

function getRootFolders() {
  return state.folders
    .filter((f) => f.parentId == null)
    .slice()
    .sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
}

function getChildFolders(parentId) {
  return state.folders
    .filter((f) => Number(f.parentId) === Number(parentId))
    .slice()
    .sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
}

/**
 * Build the full HTML for every top-level folder card.
 *
 * Each card is structured as:
 *   <article class="folder-card">
 *     <header>...name + meta + ⋯ menu trigger...</header>
 *     <div class="folder-tree">
 *       <div class="folder-tree-row">...</div>
 *       <div class="folder-tree-row">...</div>
 *       <div class="folder-tree-row">...</div>
 *       ...one flat row per (visible) descendant, sibling-after-parent...
 *     </div>
 *   </article>
 *
 * The card body is a flat list of light-weight rows (no nested cards,
 * no nested wrapper elements). Indentation via padding-left is the only
 * visual cue of nesting depth. Visually capped at FOLDER_TREE_MAX_DEPTH
 * layers so deep trees don't overflow on narrow screens, but every folder
 * is still reachable.
 */
const FOLDER_TREE_MAX_DEPTH = 6;
const FOLDER_TREE_INDENT_STEP = 18;

// Cache of recursive totals keyed by folder id, recomputed in loadFolders()
// so the parent card's meta can show how many folders/items live in its
// whole subtree (not just direct children / direct items).
let folderTotalsCache = new Map();

function computeFolderTotals(folders) {
  const byParent = new Map();
  for (const f of folders) {
    const pid = f.parentId || null;
    if (!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(f);
  }
  const totals = new Map();
  function walk(id) {
    let totalFolders = 0;
    let totalItems = 0;
    const kids = byParent.get(id) || [];
    for (const k of kids) {
      totalFolders += 1 + walk(k.id).totalFolders;
      totalItems += (k.itemCount || 0) + walk(k.id).totalItems;
    }
    totals.set(id, { totalFolders, totalItems });
    return totals.get(id);
  }
  // Seed with a null-root pass so top-level folders are counted too.
  for (const f of folders) {
    if (!totals.has(f.id)) walk(f.id);
  }
  return totals;
}

function renderFolderCards() {
  return getRootFolders().map((f) => renderRootFolderCard(f)).join('');
}

/**
 * Render a top-level folder as a self-contained card. The card hosts the
 * folder's whole subtree as light-weight rows inside its body — there is
 * exactly ONE card per top-level folder, regardless of nesting depth.
 */
function renderRootFolderCard(folder) {
  const totals = folderTotalsCache.get(folder.id) || { totalFolders: 0, totalItems: folder.itemCount || 0 };
  const metaParts = [];
  if (totals.totalFolders > 0) {
    metaParts.push(`${totals.totalFolders} ${totals.totalFolders === 1 ? 'folder' : 'folders'}`);
  }
  metaParts.push(`${totals.totalItems} ${totals.totalItems === 1 ? 'item' : 'items'}`);
  // Root-level expand/collapse: hides/shows the entire sub-tree inside
  // this card. Default folded, opens via chevron tap (see
  // bindFolderEvents → toggle-root-folder-expand).
  const hasSubFolders = totals.totalFolders > 0;
  const isRootExpanded = state.expandedFolderIds.has(folder.id);
  const rootChevron = hasSubFolders
    ? `<button type="button" class="folder-card-chevron ${isRootExpanded ? 'is-expanded' : ''}"
                data-action="toggle-root-folder-expand"
                data-id="${folder.id}"
                aria-label="${isRootExpanded ? 'Collapse' : 'Expand'} subfolders"
                aria-expanded="${String(isRootExpanded)}">\u203A</button>`
    : `<span class="folder-card-chevron folder-card-chevron--none" aria-hidden="true"></span>`;
  const rowsHtml = isRootExpanded ? renderFolderRowsInline(folder.id, 1).join('') : '';
  // Per-card Morandi tint: the whole card surface picks up a soft version
  // of the folder's color via --folder-card-bg, and the folder icon takes
  // the raw color via --folder-card-icon-color. Mirrors the visual
  // treatment of .data-list-folder-card on the main page so a folder
  // reads the same in both contexts.
  const cardBg = softColorFor(folder.color);
  return `
    <article class="folder-card" data-id="${folder.id}" data-depth="0"
             style="--folder-card-bg:${escapeHtml(cardBg)};--folder-card-icon-color:${escapeHtml(folder.color)};">
      <header class="folder-card-header">
        <span class="folder-card-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16"
               fill="none" stroke="currentColor"
               stroke-width="1.7" stroke-linejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
          </svg>
        </span>
        <div class="folder-card-info">
          <div class="folder-card-name">${escapeHtml(folder.name)}</div>
          <div class="folder-card-meta">${metaParts.join(' \u00B7 ')}</div>
        </div>
        ${rootChevron}
        <button type="button" class="folder-card-overflow-btn"
                data-action="open-folder-menu"
                data-id="${folder.id}"
                aria-haspopup="true" aria-expanded="false" aria-label="More actions for ${escapeHtml(folder.name)}">\u22EF</button>
      </header>
      ${rowsHtml ? `<div class="folder-tree">${rowsHtml}</div>` : ''}
    </article>
  `;
}

/**
 * Render the descendants of `parentId` as light-weight rows living INSIDE
 * the parent root-folder card.
 *
 * The output is a FLAT list of row HTML strings. Each row's children are
 * appended as additional rows right after their parent, indented one
 * step further. This is critical: an earlier revision embedded each
 * subtree inside its parent <div class="folder-tree-row"> as a flex
 * child, which forced every level's subtree to render alongside the
 * parent's chevron / dot / name / overflow button (because the row is
 * `display: flex`) and made grandchild rows visually overlap with their
 * parent. By returning a flat list and letting the parent
 * <div class="folder-tree"> stack them vertically with `flex-direction:
 * column`, every row sits in its own slot and the tree reads top-to-bottom
 * with clean indentation regardless of nesting depth.
 *
 * The chevron click handler is bound via event delegation on
 * #page-container (see bindFolderEvents), so it keeps working without
 * any change: clicking the chevron only toggles `expandedFolderIds`, and
 * the next render re-emits this function's output reflecting the new
 * expanded set.
 */
function renderFolderRowsInline(parentId, depth) {
  const kids = getChildFolders(parentId);
  if (kids.length === 0) return [];
  const rows = [];
  for (const child of kids) {
    const isExpanded = state.expandedFolderIds.has(child.id);
    const grandchildren = getChildFolders(child.id);
    const hasChildren = grandchildren.length > 0;
    const depthClamped = Math.min(depth, FOLDER_TREE_MAX_DEPTH);
    const indentPx = depthClamped * FOLDER_TREE_INDENT_STEP;
    const chevron = hasChildren
      ? `<button type="button" class="folder-tree-row-chevron ${isExpanded ? 'is-expanded' : ''}"
                  data-action="toggle-folder-expand"
                  data-id="${child.id}"
                  aria-label="${isExpanded ? 'Collapse' : 'Expand'} subfolders"
                  aria-expanded="${String(isExpanded)}">\u203A</button>`
      : `<span class="folder-tree-row-chevron folder-tree-row-chevron--none" aria-hidden="true"></span>`;
    rows.push(`
      <div class="folder-tree-row ${isExpanded ? 'is-expanded' : ''}"
           data-id="${child.id}" data-depth="${depthClamped}"
           style="padding-left:${indentPx}px;">
        ${chevron}
        <span class="folder-tree-row-dot" style="background:${escapeHtml(child.color)};" aria-hidden="true"></span>
        <span class="folder-tree-row-name">${escapeHtml(child.name)}</span>
        <button type="button" class="folder-tree-row-overflow"
                data-action="open-folder-menu"
                data-id="${child.id}"
                aria-haspopup="true" aria-expanded="false"
                aria-label="More actions for ${escapeHtml(child.name)}">\u22EF</button>
      </div>
    `);
    // Append expanded children as their own rows immediately after this
    // parent row, so the rendered tree is a flat sequence rather than a
    // recursive nesting (see the function-level comment above).
    if (isExpanded) {
      const childRows = renderFolderRowsInline(child.id, depth + 1);
      for (const cr of childRows) rows.push(cr);
    }
  }
  return rows;
}

async function loadFolders() {
  state.folderLoading = true;
  renderFolderList();
  try {
    state.folders = await getFoldersWithUsage();
    // Recompute recursive totals (self + all descendants) so the parent
    // card's meta can show "5 folders · 23 items" for the whole subtree.
    folderTotalsCache = computeFolderTotals(state.folders);
    // First-load default: all folders start collapsed so the tree doesn't
    // sprawl open by default — users open what they need by tapping the
    // chevron. Subsequent loads (after a folder change) preserve the
    // existing set so the user keeps their chosen collapsed / expanded
    // state across edits.
    if (state.expandedFolderIds == null) {
      state.expandedFolderIds = new Set();
    }
  } catch (err) {
    console.error('[settings] folder load failed:', err);
    state.folders = [];
  } finally {
    state.folderLoading = false;
  }
}

function renderFolderList() {
  const list = document.getElementById('folder-list');
  if (list) list.innerHTML = renderFolderItems();
}

function updateFolderSummary() {
  const el = document.getElementById('folder-manager-summary');
  if (!el) return;
  const n = state.folders.length;
  el.textContent = `${n} ${n === 1 ? 'folder' : 'folders'}`;
}

async function applyFolderChange(fn) {
  await fn();
  await loadFolders();
  await loadStats();
  renderFolderList();
  updateStatsTiles();
  updateFolderSummary();
  notifyFolderChange();
}

function notifyFolderChange() {
  window.__dataLoomFoldersDirty = true;
  // Drop expanded ids that no longer correspond to a folder (e.g. after a
  // delete) so the next render doesn't try to expand a missing id and
  // add any new folders (created via the dialog) so they show in the tree.
  if (state.expandedFolderIds instanceof Set) {
    const validIds = new Set(state.folders.map((f) => f.id));
    for (const id of Array.from(state.expandedFolderIds)) {
      if (!validIds.has(id)) state.expandedFolderIds.delete(id);
      else state.expandedFolderIds.add(id);
    }
  }
  const listMod = window.__dataListModule;
  if (listMod && typeof listMod.refresh === 'function') {
    listMod.refresh().catch(() => {});
  }
}

async function openNewFolderDialog() {
  // Delegate to the shared dialog so the New / Edit flows show the same
  // form (name + parent + color). We do not know the caller's intent for
  // parent here; settings always creates at the root level.
  return await openNewFolderDialogComponent({ parentId: null });
}

async function openEditFolderDialog(folder) {
  return await openEditFolderDialogComponent(folder);
}

function bindFolderEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // Folders collapsible section (sibling pattern to tags).
  const foldersCard = root.querySelector('#folders-card');
  const foldersHeader = root.querySelector('#folders-card-header');
  if (foldersCard && foldersHeader) {
    const toggle = () => {
      const isCollapsed = foldersCard.classList.contains('is-collapsed');
      foldersCard.classList.toggle('is-collapsed', !isCollapsed);
      foldersCard.classList.toggle('is-expanded', isCollapsed);
      foldersHeader.setAttribute('aria-expanded', String(isCollapsed));
    };
    foldersHeader.addEventListener('click', toggle);
    foldersHeader.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  }

  // Guard against duplicate bindings: this function is called by mount() every
  // time the user navigates back to Settings. Because the router keeps the
  // same #page-container element around, naive addEventListener calls would
  // stack one listener per visit and the click handler would run N times,
  // duplicating folder copies / moves / deletes. We mark the root once.
  if (root.dataset.folderEventsBound === '1') {
    // The chevron/expand/list-toggle handlers from a previous visit still
    // match the current DOM (event delegation makes this safe), so we just
    // return.
    return;
  }
  root.dataset.folderEventsBound = '1';

  // The ⋯ primitive owns click-on-trigger / outside-click / Escape / aria,
  // and routes menu-item clicks back via onAction. All four folder
  // actions (edit / move / copy / delete) are declared up front in one
  // place, so adding a new action is one entry rather than three.
  if (root.dataset.folderOverflowBound !== '1') {
    root.dataset.folderOverflowBound = '1';
    mountOverflowTrigger({
      rootEl: root,
      container: root,
      triggerSelector: '[data-action="open-folder-menu"]',
      items: [
        { id: 'edit-folder',   label: 'Edit'   },
        { id: 'move-folder',   label: 'Move'   },
        { id: 'copy',          label: 'Copy'   },
        { id: 'delete-folder', label: 'Delete', danger: true },
      ],
      onAction: async (actionId, trigger) => {
        const id = Number(trigger.dataset.id);
        if (actionId === 'edit-folder')   return handleFolderEdit(id);
        if (actionId === 'move-folder')   return handleFolderMove(id);
        if (actionId === 'copy')          return handleFolderCopy(id);
        if (actionId === 'delete-folder') return handleFolderDelete(id);
      },
    });
  }

  const newBtn = root.querySelector('#folder-new-btn');
  if (newBtn) {
    newBtn.addEventListener('click', async () => {
      try {
        const created = await openNewFolderDialog();
        if (!created) return;
        await applyFolderChange(async () => {
          // Already created above; this is a no-op for DB consistency.
          return created.id;
        });
      } catch (err) {
        console.error('[settings] folder create failed:', err);
        await alertDialog('Could not create folder. Please try again.', { title: 'Error' });
      }
    });
  }

  // Sub-tree expand/collapse toggle. Lives outside the overflow-trigger
  // primitive because the chevron is conceptually a row-control, not an
  // "actions" affordance; it never opens a menu.
  root.addEventListener('click', (e) => {
    const expandBtn = e.target.closest('[data-action="toggle-folder-expand"]');
    if (expandBtn) {
      e.stopPropagation();
      const id = Number(expandBtn.dataset.id);
      if (state.expandedFolderIds.has(id)) {
        state.expandedFolderIds.delete(id);
      } else {
        state.expandedFolderIds.add(id);
      }
      renderFolderList();
      return;
    }
    // Root-level chevron: hides/shows the entire sub-tree inside the
    // root folder card. Same Set as nested expand ids — a card either
    // holds its sub-tree visible or hides it as a single unit, no need
    // for a separate flag.
    const rootExpandBtn = e.target.closest('[data-action="toggle-root-folder-expand"]');
    if (rootExpandBtn) {
      e.stopPropagation();
      const id = Number(rootExpandBtn.dataset.id);
      if (state.expandedFolderIds.has(id)) {
        state.expandedFolderIds.delete(id);
      } else {
        state.expandedFolderIds.add(id);
      }
      renderFolderList();
    }
  });
}

async function handleFolderEdit(id) {
  const folder = state.folders.find((f) => f.id === id);
  if (!folder) return;
  const result = await openEditFolderDialog(folder);
  if (!result) return;
  try {
    await applyFolderChange(() => updateFolder(id, { name: result.name, parentId: result.parentId, color: result.color }));
  } catch (err) {
    console.error('[settings] folder edit failed:', err);
    await alertDialog('Could not save folder.', { title: 'Error' });
  }
}

/* ============================================================
   Trash events
   ============================================================ */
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

async function handleFolderMove(id) {
  try {
    const folders = await getAllFolders();
    const tree = await getFolderTree();
    const targetId = await openFolderPickerForMove(folders, tree, id);
    if (targetId === undefined) return;
    await applyFolderChange(() => moveFolder(id, targetId));
  } catch (err) {
    console.error('[settings] folder move failed:', err);
    await alertDialog(err && err.message ? err.message : 'Could not move folder.', { title: 'Error' });
  }
}

async function handleFolderCopy(id) {
  try {
    await applyFolderChange(() => copyFolderDeep(id));
  } catch (err) {
    console.error('[settings] folder copy failed:', err);
    await alertDialog('Could not copy folder.', { title: 'Error' });
  }
}

async function handleFolderDelete(id) {
  const folder = state.folders.find((f) => f.id === id);
  if (!folder) return;
  try {
    const { folderIds, conversationIds } = await cascadeCollect(id);
    const subFolderCount = folderIds.length - 1; // excluding self
    const msgParts = [];
    if (conversationIds.length > 0) {
      msgParts.push(`${conversationIds.length} ${conversationIds.length === 1 ? 'item' : 'items'}`);
    }
    if (subFolderCount > 0) {
      msgParts.push(`${subFolderCount} sub-folder${subFolderCount === 1 ? '' : 's'}`);
    }
    const summary = msgParts.length > 0 ? ` (${msgParts.join(' and ')})` : '';
    const ok = await confirmDialog(
      `Move "${folder.name}"${summary} to Recycle Bin? You can restore everything from Settings → Recycle Bin.`,
      { title: `Delete folder?`, confirmText: 'Move to Recycle Bin', confirmVariant: 'danger' }
    );
    if (!ok) return;
    await applyFolderChange(() => softDeleteFolder(id));
  } catch (err) {
    console.error('[settings] folder delete failed:', err);
    await alertDialog('Could not delete folder.', { title: 'Error' });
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
 * pattern used by renderFolderRowsInline above so the two trees feel like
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
  const expired = batch.folders.concat(batch.conversations).some((x) => isTrashExpired(x.deletedAt));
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
        ${expired ? '<span class="trash-expired-pill" title="Older than ' + TRASH_EXPIRY_DAYS_VALUE + ' days">Over ' + TRASH_EXPIRY_DAYS_VALUE + ' days</span>' : ''}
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
 * Unlike applyTagChange / applyFolderChange we never call rerender() here —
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
  // Refresh stats + folder/tag lists too — Empty trash frees items globally.
  await loadStats();
  await loadTags();
  await loadFolders();
  rerender();
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  title: 'Settings',
  header: { title: 'Settings', showBack: true, backRoute: 'dataList' },

  async render() {
    await Promise.all([loadStats(), loadTags(), loadFolders()]);
    return render();
  },

  async mount() {
    bindEvents();
    bindTagEvents();
    bindFolderEvents();
    bindTrashEvents();
    // Initial async load of trash (after the card exists in the DOM).
    await loadTrash();
    renderTrashIntoDom();
  },
};

