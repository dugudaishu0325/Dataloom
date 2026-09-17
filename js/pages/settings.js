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
         addFolder, updateFolder, deleteFolder, cascadeCollect, cascadeDeleteFolder,
         duplicateFolderDeep, moveFolder, flattenFolderTree,
         addTag, updateTag, deleteTag } from '../services/db.js';
import { escapeHtml } from '../components/layout.js';
import { openExportDialog } from '../components/exportDialog.js';
import { openFolderPickerForMove } from '../components/folderSelector.js';
import { confirmDialog, alertDialog, promptDialog } from '../components/dialog.js';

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
  // Set of folder ids whose sub-tree is currently expanded in the settings
  // tree view. Defaults to empty so the list starts collapsed (only root
  // folders are visible, matching the way file managers behave).
  expandedFolderIds: new Set(),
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
          <div class="stats-tile">
            <div class="stats-value" id="stats-tags">${s.tags}</div>
            <div class="stats-label">Tags</div>
          </div>
        </div>

        <div class="settings-actions">
          <div class="settings-actions-row">
            <button type="button" class="btn btn-primary btn-extra-small" id="settings-export-btn">
              <span aria-hidden="true">\u2B07</span> Export to JSONL
            </button>
          </div>
          <div class="settings-actions-row">
            <button type="button" class="btn btn-morandi-blue btn-extra-small" id="settings-seed-btn">Reseed sample data</button>
            <button type="button" class="btn btn-danger btn-extra-small" id="settings-clear-btn">Clear all data</button>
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
      <div class="tag-row-actions">
        <button type="button" class="btn btn-ghost btn-small" data-action="edit-tag" data-id="${tag.id}">Edit</button>
        <button type="button" class="btn btn-ghost btn-small btn-danger-text" data-action="delete-tag" data-id="${tag.id}">Delete</button>
      </div>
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

  root.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-action="edit-tag"]');
    if (editBtn) {
      const id = Number(editBtn.dataset.id);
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
      return;
    }

    const deleteBtn = e.target.closest('[data-action="delete-tag"]');
    if (deleteBtn) {
      const id = Number(deleteBtn.dataset.id);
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
      return;
    }
  });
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
  // Only render rows that are visible: a folder appears if all of its
  // ancestors are expanded (default: nothing expanded, so only roots show).
  return renderVisibleFolderRows(null, 0, new Set([null]));
}

function renderVisibleFolderRows(parentId, depth, ancestors) {
  const kids = state.folders
    .filter((f) => (f.parentId || null) === (parentId || null))
    .sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
  let out = '';
  for (const f of kids) {
    out += renderFolderRow(f, depth, ancestors);
    if (state.expandedFolderIds.has(f.id)) {
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(f.id);
      out += renderVisibleFolderRows(f.id, depth + 1, nextAncestors);
    }
  }
  return out;
}

function renderFolderRow(folder, depth) {
  // Cap visual indentation at 4 levels so deep trees stay readable.
  const indent = Math.min(depth, 4) * 14;
  const hasChildren = folder.subfolderCount > 0;
  const isExpanded = state.expandedFolderIds.has(folder.id);
  // Chevron spacer or toggle button depending on whether the folder has
  // children. Using a span with the same width keeps rows aligned.
  const expandBtn = hasChildren
    ? `<button type="button" class="folder-row-expand ${isExpanded ? 'is-expanded' : ''}"
                data-action="toggle-folder-expand"
                data-id="${folder.id}"
                aria-label="${isExpanded ? 'Collapse' : 'Expand'} subfolders"
                aria-expanded="${String(isExpanded)}">\u25B8</button>`
    : `<span class="folder-row-expand folder-row-expand--none" aria-hidden="true"></span>`;

  const metaParts = [];
  if (folder.subfolderCount > 0) {
    metaParts.push(`${folder.subfolderCount} subfolder${folder.subfolderCount === 1 ? '' : 's'}`);
  }
  metaParts.push(`${folder.itemCount} item${folder.itemCount === 1 ? '' : 's'}`);

  return `
    <article class="folder-row" data-id="${folder.id}" style="padding-left:${indent + 12}px;">
      ${expandBtn}
      <span class="folder-row-dot" style="background:${escapeHtml(folder.color)};" aria-hidden="true"></span>
      <div class="folder-row-body">
        <div class="folder-row-name">${escapeHtml(folder.name)}</div>
        <div class="folder-row-meta">${metaParts.join(' \u00B7 ')}</div>
      </div>
      <div class="folder-row-actions">
        <button type="button" class="btn btn-ghost btn-small" data-action="edit-folder" data-id="${folder.id}">Edit</button>
        <button type="button" class="btn btn-ghost btn-small" data-action="move-folder" data-id="${folder.id}">Move</button>
        <button type="button" class="btn btn-ghost btn-small" data-action="duplicate-folder" data-id="${folder.id}">Duplicate</button>
        <button type="button" class="btn btn-ghost btn-small btn-danger-text" data-action="delete-folder" data-id="${folder.id}">Delete</button>
      </div>
    </article>
  `;
}

async function loadFolders() {
  state.folderLoading = true;
  renderFolderList();
  try {
    state.folders = await getFoldersWithUsage();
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
  const listMod = window.__dataListModule;
  if (listMod && typeof listMod.refresh === 'function') {
    listMod.refresh().catch(() => {});
  }
}

async function openNewFolderDialog() {
  const name = await promptDialog('Name for the new folder', {
    title: 'New folder',
    placeholder: 'e.g. Drafts',
    confirmText: 'Create',
  });
  if (!name || !name.trim()) return null;
  // Color picked at random from the Morandi palette. Settings users can
  // re-color via the Edit action.
  const color = PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)];
  return await addFolder({ name: name.trim(), parentId: null, color });
}

async function openEditFolderDialog(folder) {
  return await openFolderDialog({
    title: 'Edit folder',
    confirmText: 'Save',
    initial: { name: folder.name, color: folder.color },
  });
}

function openFolderDialog({ title, confirmText, initial }) {
  return new Promise((resolve) => {
    closeExistingFolderDialog();
    const seedColor = rgbToHex((initial && initial.color) || PRESET_COLORS[0]);
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'folder-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-tag-create" role="dialog" aria-modal="true">
        <h3 class="dialog-title">${escapeHtml(title)}</h3>
        <div class="tag-dialog-field">
          <label class="dialog-label">Name</label>
          <input type="text" class="dialog-input" id="folder-dialog-name"
                 placeholder="e.g. Drafts" maxlength="40"
                 value="${escapeHtml((initial && initial.name) || '')}" />
        </div>
        <div class="tag-dialog-field">
          <label class="dialog-label">Color</label>
          <div class="color-picker" id="folder-dialog-colors">
            ${renderColorPicker(seedColor)}
          </div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
          <button type="button" class="btn btn-primary" data-action="confirm">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;
    let chosenColor = seedColor;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { closeExistingFolderDialog(); resolve(null); return; }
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
      if (e.target.closest('[data-action="cancel"]')) { closeExistingFolderDialog(); resolve(null); return; }
      if (e.target.closest('[data-action="confirm"]')) {
        const nameInput = overlay.querySelector('#folder-dialog-name');
        const name = (nameInput.value || '').trim();
        if (!name) {
          nameInput.focus();
          nameInput.classList.add('input-error');
          setTimeout(() => nameInput.classList.remove('input-error'), 900);
          return;
        }
        closeExistingFolderDialog();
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
        closeExistingFolderDialog();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      } else if (ev.key === 'Enter' && !ev.shiftKey) {
        if (ev.target && ev.target.id === 'folder-dialog-name') {
          ev.preventDefault();
          overlay.querySelector('[data-action="confirm"]').click();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    setTimeout(() => {
      const nameInput = overlay.querySelector('#folder-dialog-name');
      if (nameInput) {
        nameInput.focus();
        if (initial && initial.name) nameInput.select();
      }
    }, 0);
  });
}

function closeExistingFolderDialog() {
  const existing = document.getElementById('folder-dialog-overlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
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

  root.addEventListener('click', async (e) => {
    // Sub-tree expand/collapse toggle. Placed before the action branches so
    // the click is consumed and doesn't bubble to the row-level buttons.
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

    const editBtn = e.target.closest('[data-action="edit-folder"]');
    if (editBtn) {
      const id = Number(editBtn.dataset.id);
      const folder = state.folders.find((f) => f.id === id);
      if (!folder) return;
      const result = await openEditFolderDialog(folder);
      if (!result) return;
      try {
        await applyFolderChange(() => updateFolder(id, { name: result.name, color: result.color }));
      } catch (err) {
        console.error('[settings] folder edit failed:', err);
        await alertDialog('Could not save folder.', { title: 'Error' });
      }
      return;
    }

    const moveBtn = e.target.closest('[data-action="move-folder"]');
    if (moveBtn) {
      const id = Number(moveBtn.dataset.id);
      try {
        const folders = await getAllFolders();
        const tree = await getFolderTree();
        const targetId = await openFolderPickerForMove(folders, tree, id);
        if (targetId === undefined) return; // user cancelled
        await applyFolderChange(() => moveFolder(id, targetId));
      } catch (err) {
        console.error('[settings] folder move failed:', err);
        await alertDialog(err && err.message ? err.message : 'Could not move folder.', { title: 'Error' });
      }
      return;
    }

    const dupBtn = e.target.closest('[data-action="duplicate-folder"]');
    if (dupBtn) {
      const id = Number(dupBtn.dataset.id);
      try {
        await applyFolderChange(() => duplicateFolderDeep(id));
      } catch (err) {
        console.error('[settings] folder duplicate failed:', err);
        await alertDialog('Could not duplicate folder.', { title: 'Error' });
      }
      return;
    }

    const delBtn = e.target.closest('[data-action="delete-folder"]');
    if (delBtn) {
      const id = Number(delBtn.dataset.id);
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
          `Delete "${folder.name}"${summary}? Everything inside will be removed. A future update will route deletions through a recycle bin.`,
          { title: `Delete folder?`, confirmText: 'Delete', confirmVariant: 'danger' }
        );
        if (!ok) return;
        await applyFolderChange(() => cascadeDeleteFolder(id));
      } catch (err) {
        console.error('[settings] folder delete failed:', err);
        await alertDialog('Could not delete folder.', { title: 'Error' });
      }
      return;
    }
  });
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
  },
};
