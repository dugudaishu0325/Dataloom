// js/pages/dataList.js - Data list page (home)
//
// Renders a search bar, filter button, view toggle (list / grid), scrollable
// list of folder cards + conversation cards, a multi-select action bar
// (when items are checked), and a floating add button that expands into
// New folder / New data options.
//
// Scope model (priority, highest first):
//   1. filter.folders (chips in the filter panel) - explicit user override
//   2. state.search - global across the whole app
//   3. state.currentFolderId - root shows unfiled; folder X shows X's direct children
// All reload paths funnel through loadScopedConversations() so the rule
// above stays consistent across search input, filter chips, breadcrumb
// navigation, and batch actions.

import {
  getAllTags,
  getAllConversations,
  getAllFolders,
  getFolderTree,
  buildBreadcrumb,
  softDeleteFolder,
  copyFolderDeep,
  copyConversation,
  batchUpdateTrained,
  softDeleteConversation,
  moveConversationsToFolder,
  updateFolder,
  moveFolder,
  getConversationFolderCounts,
  // Lock v6
  setConversationLocked,
  setFolderLocked,
  buildLockedAncestorSet,
  findLockedAncestor,
  // Pin v7
  batchUpdatePinned,
} from '../services/db.js';
import { renderTagBadges, softColorFor, contrastTextFor } from '../components/tagBadge.js';
import { renderStarRating } from '../components/starRating.js';
import { escapeHtml } from '../components/layout.js';
import { renderLockCornerBadge } from '../components/lockBadge.js';
import { renderPinCornerBadge } from '../components/pinBadge.js';
import {
  isFilterEmpty,
  activeFilterCount,
  mountFilterPanel,
  clonePreset,
} from '../components/filter.js';
import { openExportDialog } from '../components/exportDialog.js';
import { openFolderPickerForMultiMove } from '../components/folderSelector.js';
import { openNewFolderDialog as openNewFolderDialogComponent, openEditFolderDialog as openEditFolderDialogComponent } from '../components/folderDialog.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';

// ---------- Local page state ----------
// Module-scoped handlers so we can re-bind on every mount() without stacking listeners.
let _filterOutsideClickHandler = null;
let _filterEscapeHandler = null;
let _filterHandle = null;          // handle returned by mountFilterPanel
let _fabOutsideClickHandler = null;
let _exportDropdownOutsideClickHandler = null;
let _exportDropdownItemClickHandler = null;
let _exportToggleClickHandler = null;
let _exportDropdownRef = null;     // current dropdown element (for close fn)
let _exportArrowRef = null;        // current arrow element (for close fn)
let _exportToggleBtnRef = null;    // current toggle button element (for aria updates)

// ---------- View mode (List / Grid) ----------
const STORAGE_KEY = 'dataloom_view_mode';
const VIEW_MODES = { LIST: 'list', GRID: 'grid' };

// Folder-id persistence: remembers which folder the user was browsing
// so they land back on the same level after a navigation away and back.
const CURRENT_FOLDER_KEY = 'dataloom_current_folder_id';

function loadCurrentFolderId() {
  try {
    const raw = localStorage.getItem(CURRENT_FOLDER_KEY);
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch (_) { return null; }
}
function saveCurrentFolderId(id) {
  try {
    if (id == null) localStorage.removeItem(CURRENT_FOLDER_KEY);
    else localStorage.setItem(CURRENT_FOLDER_KEY, String(id));
  } catch (_) {}
}

function loadViewMode() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === VIEW_MODES.GRID ? VIEW_MODES.GRID : VIEW_MODES.LIST;
  } catch (_) {
    return VIEW_MODES.LIST;
  }
}

function saveViewMode(mode) {
  try { localStorage.setItem(STORAGE_KEY, mode); } catch (_) { /* ignore */ }
}

const GRID_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <rect x="2" y="2" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
    <rect x="9" y="2" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
    <rect x="2" y="9" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
    <rect x="9" y="9" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
  </svg>`;

// 当前是 Grid 模式 → 提示「切到列表」→ 显示 List 图标（三横线）
const LIST_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <line x1="2" y1="4" x2="14" y2="4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <line x1="2" y1="12" x2="14" y2="12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  </svg>`;

function renderViewToggleButton(btn) {
  if (!btn) return;
  const isList = state.viewMode === VIEW_MODES.LIST;
  btn.innerHTML = isList ? GRID_ICON_SVG : LIST_ICON_SVG;
  const label = isList ? 'Switch to grid view' : 'Switch to list view';
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
}

const state = {
  search: '',
  filter: clonePreset(),
  selectedIds: new Set(),
  selectedFolderIds: new Set(),
  selectMode: false,
  tags: [],            // tag map id -> tag
  folders: [],         // flat folder list
  folderTree: { byId: new Map(), childrenOf: new Map() },
  conversations: [],
  folderItemCounts: new Map(),  // folderId -> count from full table (not scope-filtered)
  loading: false,
  viewMode: loadViewMode(),
  currentFolderId: loadCurrentFolderId(),
  fabOpen: false,
  // Lock state (v6). Recomputed on every refreshListInPlace() from
  // buildLockedAncestorSet, so the page only stores the projection it
  // needs for the current view. The full lock state lives in db.js.
  lockedConvIds: new Set(),      // convs that are locked or live under a locked folder
  lockedFolderIds: new Set(),    // folders that are locked or live under a locked folder
};

// True when the user is currently searching (text in the search box) OR has
// any active filter dimension. Used by the list renderer to decide whether
// data cards should show their source-folder badge: when results may come
// from outside the currently-visible folder, the badge explains where the
// item lives.
function isShowingSource() {
  const hasSearch = !!state.search && state.search.trim() !== '';
  const filterActive = !isFilterEmpty(state.filter);
  return hasSearch || filterActive;
}

/* ============================================================
   Folder ambient color
   ============================================================ */

// Apply the current folder's "ambient" tint to <body> via the
// --app-ambient CSS variable, so the whole #app (including header)
// softly carries the folder's color. Cleared at root or while
// searching, so the page falls back to the default cream.
function applyAmbientColor() {
  if (typeof document === 'undefined') return;
  const body = document.body;
  if (!body) return;
  // Clear first so a transition away from a previous color still runs.
  body.style.removeProperty('--app-ambient');

  const searching = !!state.search && state.search.trim() !== '';
  if (searching || state.currentFolderId == null) return;
  const folder = state.folderTree.byId.get(state.currentFolderId);
  if (!folder || !folder.color) return;
  const ambient = softColorFor(folder.color);
  if (!ambient) return;
  body.style.setProperty('--app-ambient', ambient);
}

// Clear the ambient tint when leaving the data page, so other pages
// (detail, settings, etc.) start with the default cream surface.
function clearAmbientColor() {
  if (typeof document === 'undefined') return;
  if (document.body) document.body.style.removeProperty('--app-ambient');
}

// ---------- Long press utility ----------
function setupLongPress(element, callback, duration = 500) {
  let timer = null;

  const start = (e) => {
    e.preventDefault();
    timer = setTimeout(() => {
      callback(e);
    }, duration);
  };

  const end = (e) => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  element.addEventListener('pointerdown', start);
  element.addEventListener('pointerup', end);
  element.addEventListener('pointerleave', end);
  element.addEventListener('pointercancel', end);
}

function setupLongPressMode() {
  document.querySelectorAll('.data-card, .data-list-folder-card').forEach((card) => {
    // Each card carries a marker once its long-press listeners are
    // attached, so refreshListInPlace / view toggle / etc. don't pile
    // up duplicate handlers on every re-render.
    if (card.dataset.longPressBound === '1') {
      return;
    }

    card.addEventListener('pointerdown', (e) => {
      // Ignore checkbox-label presses — those are explicit toggle
      // gestures and are handled by the click handler.
      if (e.target.closest('[data-action="select"], [data-action="select-folder"]')) {
        return;
      }
    });

    setupLongPress(card, () => {
      const id = Number(card.dataset.id);
      const kind = card.dataset.kind || 'data';
      if (!state.selectMode) {
        setSelectMode(true);
      }
      toggleSelect(kind, id, true);
    }, 500);
    card.dataset.longPressBound = '1';
  });
}

/* ============================================================
   Render
   ============================================================ */
function renderListArea() {
  const filterActive = !isFilterEmpty(state.filter);
  const activeCount = activeFilterCount(state.filter);
  // Whether the page is "in" a folder for ambient-color purposes.
  // Search keeps the cream surface because search is global.
  const searching = !!state.search && state.search.trim() !== '';
  const inFolder = state.currentFolderId != null && !searching;
  const currentFolder = inFolder ? state.folderTree.byId.get(state.currentFolderId) : null;
  const ambientColorAttr = inFolder && currentFolder ? (currentFolder.color || '') : '';

  return `
    <section class="data-list-page" data-current-folder-color="${escapeHtml(ambientColorAttr)}">
      <!-- Toolbar -->
      <div class="data-toolbar">
        <div class="search-wrap">
          <span class="search-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4" fill="none"/>
              <line x1="10.4" y1="10.4" x2="13.5" y2="13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            </svg>
          </span>
          <input type="search"
                 class="search-input"
                 id="data-search-input"
                 placeholder="Search all data..."
                 value="${escapeHtml(state.search)}"
                 autocomplete="off" />
          ${state.search ? '<button class="search-clear" type="button" id="search-clear" aria-label="Clear search">&times;</button>' : ''}
        </div>
        <button class="btn btn-secondary filter-toggle-btn filter-toggle-btn--icon-only" id="filter-toggle-btn" type="button" aria-expanded="${filterActive ? 'true' : 'false'}" aria-label="Filters">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M2 3h12M4 7h8M6 11h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          ${activeCount > 0 ? `<span class="filter-badge">${activeCount}</span>` : ''}
        </button>

        <!-- View mode toggle: List <-> Grid -->
        <button class="btn btn-secondary filter-toggle-btn filter-toggle-btn--icon-only view-toggle-btn"
                id="view-toggle-btn" type="button"
                aria-label="${state.viewMode === VIEW_MODES.LIST ? 'Switch to grid view' : 'Switch to list view'}"
                title="${state.viewMode === VIEW_MODES.LIST ? 'Switch to grid view' : 'Switch to list view'}">
          ${state.viewMode === VIEW_MODES.LIST ? GRID_ICON_SVG : LIST_ICON_SVG}
        </button>

        <!-- Filter panel popover: anchored under the filter button via absolute positioning. -->
        <div id="filter-panel-mount" class="${filterActive ? '' : 'hidden'}"></div>
      </div>

      <!-- Breadcrumb: always shown. The folder view is the only view. -->
      ${renderBreadcrumb()}

      <!-- Result summary -->
      <div class="data-summary"></div>

      <!-- Action bar (visible when items selected) -->
      <div class="batch-action-bar ${state.selectedIds.size > 0 || state.selectedFolderIds.size > 0 ? 'is-visible' : ''}" id="batch-action-bar">
        <div class="batch-action-bar-right">
          <span class="batch-action-count">
            <strong id="batch-count">${state.selectedIds.size + state.selectedFolderIds.size}</strong> selected
          </span>

          <div class="batch-action-buttons">
            <button class="btn btn-small btn-ghost" type="button" id="select-all-btn">Select all</button>

            <!-- Export group: Move / Rename / Export / Copy / Mark trained / Mark untrained -->
            <div class="batch-export-group" id="batch-export-group">
              <button class="btn btn-small btn-primary batch-export-main" type="button" id="export-selected-btn">
                Export selected
              </button>
              <button class="btn btn-small btn-primary batch-export-arrow-btn" type="button" id="export-selected-toggle"
                      aria-haspopup="true" aria-expanded="false" aria-label="More export options">
                <span class="batch-export-arrow" aria-hidden="true">\u25BC</span>
              </button>
              <div class="batch-export-dropdown hidden" role="menu">
                <button class="batch-dropdown-item" type="button" data-batch-action="move" role="menuitem">Move to folder</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="edit-folder" id="edit-folder-btn" role="menuitem" style="display:none">Edit folder</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="export-selected" role="menuitem">Export selected</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="copy" role="menuitem">Copy</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="lock-selected" role="menuitem">Lock selected</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="unlock-selected" role="menuitem">Unlock selected</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="mark-trained" role="menuitem">Mark trained</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="mark-untrained" role="menuitem">Mark untrained</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="pin-selected" role="menuitem">Pin to top</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="unpin-selected" role="menuitem">Unpin</button>
              </div>
            </div>

            <button class="btn btn-small btn-ghost btn-danger-text" type="button" data-batch-action="delete">Delete</button>
          </div>

          <button class="batch-exit-btn" type="button" id="exit-select-mode-batch" aria-label="Exit selection">
            <span aria-hidden="true">\u00D7</span>
          </button>
        </div>
      </div>

      <!-- List -->
      <div class="data-list ${state.viewMode === VIEW_MODES.GRID ? 'data-list--grid' : ''}" id="data-list">
        ${renderListItems()}
      </div>
    </section>
  `;
}

function renderBreadcrumb() {
  const items = buildBreadcrumb(state.folderTree, state.currentFolderId);
  // Root: just a "Home" link to remind users where they are.
  const homeChip = `
    <button type="button" class="data-breadcrumb-item data-breadcrumb-home" data-action="goto-root" aria-label="Go to root">
      <span class="data-breadcrumb-home-icon" aria-hidden="true">\u2302</span>
      <span>Home</span>
    </button>
  `;
  if (items.length === 0) {
    return `<nav class="data-breadcrumb" aria-label="Breadcrumb">${homeChip}</nav>`;
  }
  const crumbs = items.map((it, idx) => {
    const isLast = idx === items.length - 1;
    const sep = isLast ? '' : '<span class="data-breadcrumb-sep" aria-hidden="true">\u203A</span>';
    if (isLast) {
      const bg = softColorFor(it.color);
      const fg = contrastTextFor(it.color);
      return `
        <span class="data-breadcrumb-item data-breadcrumb-current" style="background:${bg};color:${fg};">
          <span class="data-breadcrumb-dot" style="background:${it.color};" aria-hidden="true"></span>
          <span>${escapeHtml(it.name)}</span>
        </span>${sep}
      `;
    }
    return `
      <button type="button" class="data-breadcrumb-item" data-action="goto-folder" data-folder-id="${it.id}">
        <span class="data-breadcrumb-dot" style="background:${it.color};" aria-hidden="true"></span>
        <span>${escapeHtml(it.name)}</span>
      </button>${sep}
    `;
  }).join('');
  return `<nav class="data-breadcrumb" aria-label="Breadcrumb">${homeChip}<span class="data-breadcrumb-sep" aria-hidden="true">\u203A</span>${crumbs}</nav>`;
}

function renderListItems() {
  if (state.loading) {
    return `<div class="empty-state">Loading...</div>`;
  }
  return renderFolderViewItems();
}

function renderFolderViewItems() {
  const tagMap = new Map(state.tags.map((t) => [t.id, t]));
  // Search is a flat lookup mode: results are matched conversations only,
  // drawn from anywhere in the tree. Folder cards would muddy the result set
  // because they're driven by currentFolderId, not the search query, so we
  // hide them while searching. When the query is empty, browse mode is in
  // charge and folder cards reappear as usual.
  const searching = !!(state.search && state.search.trim());
  const foldersHere = searching ? [] : currentLevelFolders();
  const conversationsHere = state.conversations;
  const isRoot = state.currentFolderId == null;
  // Empty state: only meaningful in browse mode. While searching, "no
  // matches" gets its own render below; we don't want the "this folder is
  // empty" copy to flash up just because the user typed something the
  // current folder doesn't contain.
  const empty = !searching && foldersHere.length === 0 && conversationsHere.length === 0 && !isRoot;
  if (empty) {
    return `
      <div class="empty-state">
        <p style="font-size: 17px; margin-bottom: 8px;">This folder is empty</p>
        <p style="font-style: normal; color: var(--color-text-tertiary); font-size: 13px;">
          Tap the + button to add data or a sub-folder.
        </p>
      </div>
    `;
  }
  if (searching && conversationsHere.length === 0) {
    return `
      <div class="empty-state">
        <p style="font-size: 17px; margin-bottom: 8px;">No matches</p>
        <p style="font-style: normal; color: var(--color-text-tertiary); font-size: 13px;">
          Nothing matches "${escapeHtml(state.search)}". Try a different keyword or clear the search.
        </p>
      </div>
    `;
  }
  if (state.viewMode === VIEW_MODES.GRID) {
    return renderMasonryGridFolder(foldersHere, conversationsHere, tagMap, isRoot);
  }
  const folderHtml = foldersHere.map((f) => renderFolderCard(f, tagMap)).join('');
  const convHtml = conversationsHere.map((item) => renderListItem(item, tagMap)).join('');
  return folderHtml + convHtml;
}

function currentLevelFolders() {
  const pid = state.currentFolderId;
  const ids = state.folderTree.childrenOf.get(pid == null ? null : pid) || [];
  return ids
    .map((id) => state.folderTree.byId.get(id))
    .filter(Boolean)
    .sort((a, b) => {
      // 1) Pinned folders float to the top of the current level. Folders
      //    and data items are rendered in separate passes (folderHtml
      //    first, convHtml second), so this comparator only needs to
      //    order folders relative to other folders.
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      // 2) Fall back to the existing sibling order, then id for stability.
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
}

function renderFolderCard(folder, tagMap) {
  const selected = state.selectedFolderIds.has(folder.id);
  const childCount = (state.folderTree.childrenOf.get(folder.id) || []).length;
  // Use the full-table counts so the item count is correct even when the
  // current scope filter has hidden most conversations (e.g. root view).
  const directCount = state.folderItemCounts.get(folder.id) || 0;
  // Visual redesign: instead of a colored stripe + a square swatch
  // background behind the icon (which felt dated), we now tint the
  // entire card with the folder's Morandi soft color and let a small
  // folder SVG carry the "this is a folder" affordance. CSS reads
  // these as custom properties so we can layer a colored selection
  // ring on top without losing the per-folder identity.
  const cardBg = softColorFor(folder.color);
  // Use the folder's raw color for the icon so it reads as the "true"
  // color of the folder against the softened background.
  const iconColor = folder.color || 'var(--color-accent-deep)';
  // Inline style scopes the per-folder colors to this single card only;
  // it doesn't leak because each card gets its own article element.
  const cardVars = `--folder-card-bg:${cardBg};--folder-card-icon-color:${iconColor};`;
  // Locked-by-ancestor: a parent folder up the tree is locked, so this
  // card is effectively read-only even if the user hasn't locked it
  // directly. We don't show the clickable corner toggle in that case
  // because unlocking the parent is the only way out.
  const isLockedByAncestor = state.lockedFolderIds.has(folder.id) && !folder.locked;
  const lockBadge = renderLockCornerBadge({ locked: !!folder.locked, id: folder.id, kind: 'folder' });
  return `
    <article class="data-list-folder-card ${selected ? 'is-selected' : ''} ${folder.locked ? 'is-locked-ancestor' : ''} ${isLockedByAncestor ? 'is-locked-by-ancestor' : ''}"
             data-id="${folder.id}" data-kind="folder"
             style="${cardVars}"
             tabindex="0">
      <label class="data-card-check ${state.selectMode ? 'is-visible' : ''}">
        <div class="data-card-checkbox">
          <svg class="data-card-check-icon" viewBox="0 0 12 12" aria-hidden="true">
            <polyline points="2,6 5,9 10,3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <input type="checkbox"
               class="data-card-checkbox-input"
               data-action="select-folder"
               data-id="${folder.id}"
               ${selected ? 'checked' : ''} />
      </label>

      <div class="data-list-folder-card-body" data-action="open-folder" data-id="${folder.id}">
        <div class="data-list-folder-card-text">
          <h3 class="data-list-folder-card-title">${escapeHtml(folder.name)}</h3>
          <div class="data-list-folder-card-meta">
            <span>${childCount} ${childCount === 1 ? 'folder' : 'folders'}</span>
            <span class="data-list-folder-card-meta-dot" aria-hidden="true">\u00B7</span>
            <span>${directCount} ${directCount === 1 ? 'item' : 'items'}</span>
          </div>
        </div>
        <div class="data-list-folder-card-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
          </svg>
        </div>
        <div class="data-list-folder-card-chevron" aria-hidden="true">\u203A</div>
      </div>
      ${lockBadge}
      ${renderPinCornerBadge({ pinned: !!folder.pinned })}
    </article>
  `;
}

/* ============================================================
   Masonry (row-first waterfall) layout
   ============================================================ */
const MASONRY_BREAKPOINTS = [
  { minWidth: 1024, columns: 4 },
  { minWidth: 640, columns: 3 },
  { minWidth: 0, columns: 2 },
];

function getColumnCount() {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const match = MASONRY_BREAKPOINTS.find((bp) => width >= bp.minWidth);
  return match ? match.columns : 2;
}

function estimateCardHeight(item) {
  const title = (item.title || '').length;
  const firstTurn = (item.conversations || [])[0];
  const preview = (firstTurn ? firstTurn.content || '' : '').length;
  const tags = (item.tags || []).length;
  const turns = (item.conversations || []).length;

  let height = 88;
  height += Math.ceil(title / 18) * 16;
  const previewLineChars = 32;
  const previewLines = Math.min(2, Math.ceil(preview / previewLineChars));
  height += previewLines * 16;
  if (tags > 0) height += Math.ceil(tags / 6) * 22 + 4;
  if (turns > 1) height += Math.min(20, Math.log2(turns) * 6);
  height += 8;
  return height;
}

function distributeToColumns(items, columnCount) {
  const columns = Array.from({ length: columnCount }, () => ({ height: 0, items: [] }));
  for (const item of items) {
    let targetIdx = 0;
    for (let i = 1; i < columns.length; i++) {
      if (columns[i].height < columns[targetIdx].height) targetIdx = i;
    }
    columns[targetIdx].items.push(item);
    columns[targetIdx].height += estimateCardHeight(item);
  }
  return columns;
}

function renderMasonryGridFolder(folders, items, tagMap, _isRoot) {
  // The caller decides whether to pass folders or an empty list (search
  // mode). This guard keeps the function safe to call on its own and makes
  // the contract obvious: when searching, only data items go into the grid.
  const searching = !!(state.search && state.search.trim());
  const foldersToShow = searching ? [] : (folders || []);
  const itemsToShow = searching ? (items || []) : (items || []).filter((it) => it);
  const columnCount = getColumnCount();
  const columns = distributeToColumns(foldersToShow.concat(itemsToShow), columnCount);
  return columns.map((col) => `
    <div class="masonry-column">
      ${col.items.map((it) => {
        if (it && it.parentId !== undefined) return renderFolderCard(it, tagMap);
        return renderListItem(it, tagMap);
      }).join('')}
    </div>
  `).join('');
}

function renderListItem(item, tagMap) {
  const trained = !!item.trained;
  const selected = state.selectedIds.has(item.id);
  const tagsHtml = renderTagBadges(item.tags || [], tagMap);

  const firstTurn = (item.conversations || [])[0];
  const preview = firstTurn ? truncate(firstTurn.content || '', 90) : '(empty)';

  // Lock state for the corner badge. We surface the closed badge in two
  // cases: the record is directly locked, or a parent folder up the
  // chain is locked (effective-locked via buildLockedAncestorSet).
  // Distinguishing them via the title attribute lets the user see
  // exactly why the badge is showing without having to dig further.
  const isSelfLocked = !!item.locked;
  const isLockedByAncestor = state.lockedConvIds.has(item.id) && !isSelfLocked;
  // When the lock is inherited from a folder, name that folder in the
  // badge title so the user knows where the protection actually lives.
  const lockedAncestor = isLockedByAncestor
    ? findLockedAncestor(state.folderTree, item.folderId)
    : null;
  const lockBadgeTitle = isSelfLocked
    ? 'Locked. Unlock from the detail page.'
    : (lockedAncestor
        ? `Protected by parent folder "${lockedAncestor.name}".`
        : 'Protected by a parent folder.');
  const lockBadgeHtml = (isSelfLocked || isLockedByAncestor)
    ? `<span class="lock-badge lock-badge--closed lock-badge--corner" role="img" aria-label="${escapeHtml(lockBadgeTitle)}" title="${escapeHtml(lockBadgeTitle)}">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="4" y="11" width="16" height="10" rx="2"/>
          <path d="M8 11V7a4 4 0 0 1 8 0v4"/>
        </svg>
      </span>`
    : '';

  // When the user is searching or filtering (so results may come from
  // outside the current folder), each card shows the folder it lives in
  // so users can tell where a result came from. Without a search/filter
  // the list is always just the current folder, so the badge would only
  // be noise. A small folder SVG icon (instead of the colour dot used
  // for tags) helps distinguish folder badges from tag badges at a glance.
  const showFolderBadge = isShowingSource();
  let folderBadgeHtml = '';
  if (showFolderBadge && item.folderId != null) {
    const folder = state.folderTree.byId.get(item.folderId);
    if (folder) {
      const bg = softColorFor(folder.color);
      const fg = contrastTextFor(folder.color);
      folderBadgeHtml = `
        <span class="data-card-folder-badge" style="background:${bg};color:${fg};" title="${escapeHtml(folder.name)}">
          <span class="data-card-folder-badge-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
            </svg>
          </span>
          <span>${escapeHtml(folder.name)}</span>
        </span>
      `;
    }
  }

  return `
    <article class="data-card ${trained ? 'is-trained' : ''} ${selected ? 'is-selected' : ''} ${isSelfLocked ? 'is-locked' : ''} ${isLockedByAncestor ? 'is-locked-by-ancestor' : ''}"
             data-id="${item.id}" data-kind="data"
             tabindex="0">
      <label class="data-card-check ${state.selectMode ? 'is-visible' : ''}">
        <div class="data-card-checkbox">
          <svg class="data-card-check-icon" viewBox="0 0 12 12" aria-hidden="true">
            <polyline points="2,6 5,9 10,3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <input type="checkbox"
               class="data-card-checkbox-input"
               data-action="select"
               data-id="${item.id}"
               ${selected ? 'checked' : ''} />
      </label>

      <div class="data-card-body" data-action="open" data-id="${item.id}">
        <div class="data-card-header">
          <h3 class="data-card-title">${escapeHtml(item.title || '(untitled)')}</h3>
        </div>

        <p class="data-card-preview">${escapeHtml(preview)}</p>

        <div class="data-card-meta">
          <span class="data-card-rating">${renderStarRating(item.starRating || 0)}</span>
          <span class="data-card-meta-dot" aria-hidden="true">\u00B7</span>
          <span class="data-card-date">${formatDate(item.createdAt)}</span>
          <span class="data-card-meta-dot" aria-hidden="true">\u00B7</span>
          <span class="data-card-count">${(item.conversations || []).length} turns</span>
          ${folderBadgeHtml}
        </div>

        ${tagsHtml ? `<div class="data-card-tags">${tagsHtml}</div>` : ''}
      </div>
      ${lockBadgeHtml}
      ${renderPinCornerBadge({ pinned: !!item.pinned })}
    </article>
  `;
}

function truncate(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '\u2026' : s;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/* ============================================================
   Data loaders
   ============================================================ */
async function loadAndRender() {
  state.loading = true;
  const container = document.getElementById('data-list');
  if (container) container.innerHTML = renderListItems();

  // Effective-lock projection (self + ancestor). Recomputed from the
  // un-filtered conversation list so partitionLockedSelection sees every
  // locked id, matching refreshListInPlace(). We declare it before the
  // try block because the catch path can fall through and still need
  // sensible defaults.
  state.lockedConvIds = new Set();
  state.lockedFolderIds = new Set();

  try {
    const [all, tags, folders, tree, folderCounts] = await Promise.all([
      getAllConversations(),
      getAllTags(),
      getAllFolders(),
      getFolderTree(),
      getConversationFolderCounts(),
    ]);
    state.tags = tags;
    state.folders = folders;
    state.folderTree = tree;
    state.folderItemCounts = folderCounts;
    // Reuse the conversations we just fetched instead of triggering another
    // getAllConversations() inside loadScopedConversations().
    state.conversations = await loadScopedConversations(all);

    // Recompute the effective-locked projection (self + ancestor) so the
    // card renderers and the batch guards read the same source of truth.
    // This mirrors the logic in refreshListInPlace() and fixes the bug
    // where locked items were deletable via batch action on fresh page
    // load.
    const locked = buildLockedAncestorSet(all, state.folders);
    state.lockedConvIds = locked.lockedConvIds;
    state.lockedFolderIds = locked.lockedFolderIds;
  } catch (err) {
    console.error('[dataList] failed to load:', err);
    state.conversations = [];
  } finally {
    state.loading = false;
  }

  // Re-render only the list area
  const list = document.getElementById('data-list');
  if (list) list.innerHTML = renderListItems();
  // Also refresh breadcrumb (folder count may have changed).
  const breadcrumb = document.querySelector('.data-breadcrumb');
  if (breadcrumb) {
    breadcrumb.outerHTML = renderBreadcrumb();
  }

  setupLongPressMode();
}

/**
 * Compute the visible conversation list using a priority-based scope:
 *
 *   1. If the user has explicitly picked folders in the filter panel, that
 *      wins — we don't filter by currentFolderId at all. This lets users
 *      compare content across folders without losing their navigation
 *      context (e.g. "show me everything in folder A AND folder B").
 *   2. If the user is searching (any text in the search box), the search is
 *      global across the whole app. Search always wins over currentFolderId
 *      so people can find something by name regardless of where it lives.
 *   3. Otherwise we scope by currentFolderId so each folder view only shows
 *      what it should: root shows unfiled (`folderId === null`), and
 *      folder X shows only its direct children (`folderId === X`).
 *
 * Folder cards shown on the page come from a separate `currentLevelFolders()`
 * pass and are NOT filtered by search.
 *
 * Centralising this keeps every reload path consistent - search input,
 * filter chip toggle, breadcrumb click, batch action, etc. all funnel
 * through here.
 */
async function loadScopedConversations(all) {
  const conversations = Array.isArray(all) ? all : await getAllConversations();

  // Explicit filter.folders always wins (lets the user override currentFolderId).
  // filter.js uses the key `folders` (NOT `folderIds`) in the preset, so we
  // must read the same key here.
  const filterHasFolderDim =
    Array.isArray(state.filter.folders) && state.filter.folders.length > 0;
  const searching = !!(state.search && state.search.trim());

  let pool;
  if (filterHasFolderDim || searching) {
    pool = conversations;
  } else if (state.currentFolderId == null) {
    // Root: only items that aren't filed anywhere.
    pool = conversations.filter((c) => c.folderId == null);
  } else {
    const fid = state.currentFolderId;
    pool = conversations.filter((c) => c.folderId === fid);
  }

  return pool
    .filter((item) => matchesFilter(item, { ...state.filter, search: state.search }))
    .sort((a, b) => {
      // 1) Pinned data items float to the top of the data block. Folders
      //    are rendered in a separate pass before this list, so a pinned
      //    data entry always sits after every folder in the same scope.
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      // 2) Fall back to createdAt descending (newest first).
      const ta = new Date(a.createdAt || 0).getTime();
      const tb = new Date(b.createdAt || 0).getTime();
      return tb - ta;
    });
}

/**
 * Local copy of the matchesFilter predicate from db.js. We could import it,
 * but keeping a local shallow version here avoids leaking filter semantics
 * into multiple modules and lets us scope by folder id set up-front.
 *
 * NOTE: filter.js preset uses the key `folders` for the folder-id list.
 * An older revision of this predicate read `folderIds` instead, which made
 * the folder dimension silently no-op. Read the same key the preset writes.
 */
function matchesFilter(item, f) {
  if (f.search && f.search.trim()) {
    const q = f.search.trim().toLowerCase();
    const inTitle = (item.title || '').toLowerCase().includes(q);
    const inContent = (item.conversations || []).some((t) =>
      (t.content || '').toLowerCase().includes(q)
    );
    if (!inTitle && !inContent) return false;
  }
  if (Array.isArray(f.tags)) {
    if (f.tags.length === 0) return false;
    const itemTags = Array.isArray(item.tags) ? item.tags : [];
    if (!f.tags.some((id) => itemTags.includes(id))) return false;
  }
  if (Array.isArray(f.folders)) {
    if (f.folders.length === 0) return false;
    const fid = item.folderId == null ? null : item.folderId;
    const ok = f.folders.some((id) => {
      if (id === '__null__') return fid === null;
      return fid === id;
    });
    if (!ok) return false;
  }
  {
    const ratedSelected = Array.isArray(f.starRatings) ? f.starRatings : null;
    const includeUnrated = f.includeUnrated !== false;
    const hasAnyRestriction = ratedSelected !== null || includeUnrated === false;
    if (hasAnyRestriction) {
      const r = (typeof item.starRating === 'number') ? item.starRating : 0;
      const isUnrated = r === 0;
      if (isUnrated) {
        if (!includeUnrated) return false;
      } else {
        if (ratedSelected === null) {
          // 'all' for rated but unrated excluded -> rated items still pass.
        } else if (!ratedSelected.includes(r)) {
          return false;
        }
      }
    }
  }
  if (Array.isArray(f.trained)) {
    if (f.trained.length === 0) return false;
    const isTrained = !!item.trained;
    if (isTrained && !f.trained.includes('trained')) return false;
    if (!isTrained && !f.trained.includes('untrained')) return false;
  }
  if (f.dateFrom) {
    const t = new Date(f.dateFrom).getTime();
    if (new Date(item.createdAt).getTime() < t) return false;
  }
  if (f.dateTo) {
    const t = new Date(f.dateTo).getTime();
    if (new Date(item.createdAt).getTime() > t) return false;
  }
  return true;
}

async function refreshListInPlace() {
  try {
    const [all, tags, folders, tree, folderCounts] = await Promise.all([
      getAllConversations(),
      getAllTags(),
      getAllFolders(),
      getFolderTree(),
      getConversationFolderCounts(),
    ]);
    state.tags = tags;
    state.folders = folders;
    state.folderTree = tree;
    state.folderItemCounts = folderCounts;

    if (Array.isArray(state.filter.tags)) {
      const validIds = new Set(tags.map((t) => t.id));
      state.filter.tags = state.filter.tags.filter((id) => validIds.has(id));
    }
    if (Array.isArray(state.filter.folders)) {
      // The folder dimension uses '__null__' as a sentinel for unfiled
      // items; we keep it across refreshes so the user's selection survives.
      const validIds = new Set(folders.map((f) => f.id));
      state.filter.folders = state.filter.folders.filter((id) =>
        id === '__null__' || validIds.has(id)
      );
    }

    state.conversations = await loadScopedConversations(all);

    // Recompute the effective-locked projection (self + ancestor) so the
    // card renderers and the batch guards read the same source of truth.
    const locked = buildLockedAncestorSet(all, folders);
    state.lockedConvIds = locked.lockedConvIds;
    state.lockedFolderIds = locked.lockedFolderIds;
  } catch (err) {
    console.error('[dataList] refresh failed:', err);
    return;
  }
  const list = document.getElementById('data-list');
  if (list) list.innerHTML = renderListItems();

  // Refresh breadcrumb so newly added subfolders appear in the path chip.
  const oldCrumb = document.querySelector('.data-breadcrumb');
  if (oldCrumb) {
    oldCrumb.outerHTML = renderBreadcrumb();
  }

  applyAmbientColor();
  setupLongPressMode();

  if (_filterHandle && _filterHandle.isVisible()) {
    _filterHandle.update({ tags: state.tags, folders: state.folders });
  }
}

/* ============================================================
   Event bindings
   ============================================================ */
function bindEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // Guard against duplicate ROOT-DELEGATION bindings only. The router keeps
  // #page-container around across re-renders (mode toggle, etc.), so the
  // root-level delegated handlers (breadcrumb / card click / batch click /
  // scroll / window resize) MUST be bound exactly once per page lifetime.
  // Re-binding them would fire each batch action multiple times.
  //
  // Child-node listeners (search input, filter/mode/view/fab/selectAll/
  // exportSelected/batchCancel/exportToggle, etc.) are RE-BOUND on every
  // call to bindEvents() because the nodes they attach to are replaced
  // whenever #page-container's innerHTML is rewritten (see the mode-toggle
  // branch below, which calls bindEvents() after a full re-render).
  const _isReentry = root.dataset.dataListEventsBound === '1';
  root.dataset.dataListEventsBound = '1';

  let _lastColumnCount = getColumnCount();

  // Search
  const searchInput = root.querySelector('#data-search-input');
  if (searchInput) {
    let timer = null;
    searchInput.addEventListener('input', (e) => {
      clearTimeout(timer);
      const value = e.target.value;
      timer = setTimeout(() => {
        state.search = value;
        refreshListInPlace();
        const clearBtn = document.getElementById('search-clear');
        if (clearBtn && !value) {
          clearBtn.remove();
        } else if (!clearBtn && value) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.id = 'search-clear';
          btn.className = 'search-clear';
          btn.setAttribute('aria-label', 'Clear search');
          btn.innerHTML = '&times;';
          const wrap = searchInput.parentElement;
          wrap.appendChild(btn);
          btn.addEventListener('click', () => {
            searchInput.value = '';
            state.search = '';
            btn.remove();
            refreshListInPlace();
            searchInput.focus();
          });
        }
      }, 220);
    });
  }

  const clearBtn = root.querySelector('#search-clear');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      const input = root.querySelector('#data-search-input');
      if (input) input.value = '';
      state.search = '';
      clearBtn.remove();
      refreshListInPlace();
    });
  }

  // Filter toggle
  const filterBtn = root.querySelector('#filter-toggle-btn');
  const mount = root.querySelector('#filter-panel-mount');
  if (filterBtn && mount) {
    if (_filterHandle) {
      _filterHandle.update({ tags: state.tags, folders: state.folders });
    } else {
      _filterHandle = mountFilterPanel(
        mount,
        state.filter,
        { tags: state.tags, folders: state.folders },
        (_filter, _changedSection) => {
          // The filter panel mutates `filter` in place; just refresh the
          // list - everything we need (filter dimensions + active count)
          // lives in `state.filter` already.
          refreshListInPlace();
        },
      );
    }

    filterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      _filterHandle.toggle();
      const expanded = _filterHandle.isVisible() ? 'true' : 'false';
      filterBtn.setAttribute('aria-expanded', expanded);
    });
  }

  // View mode toggle (List <-> Grid)
  const viewBtn = root.querySelector('#view-toggle-btn');
  if (viewBtn) {
    viewBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.viewMode = state.viewMode === VIEW_MODES.LIST ? VIEW_MODES.GRID : VIEW_MODES.LIST;
      saveViewMode(state.viewMode);

      const list = document.getElementById('data-list');
      if (list) {
        list.classList.toggle('data-list--grid', state.viewMode === VIEW_MODES.GRID);
        list.innerHTML = renderListItems();
        setupLongPressMode();
        _lastColumnCount = getColumnCount();
      }
      renderViewToggleButton(viewBtn);
    });
  }

  // --- Root delegated handlers: bind only on the first call to bindEvents() ---
  // These listeners live on the #page-container element itself, which is
  // preserved across re-renders. Re-binding would cause batch actions
  // (copy / delete / move) to fire N times, so we guard them with the
  // re-entry flag set above.
  if (!_isReentry) {
    // Breadcrumb click
    root.addEventListener('click', (e) => {
      const homeBtn = e.target.closest('[data-action="goto-root"]');
      if (homeBtn) {
        // Selection scope is bound to the currently-viewed folder level (see
        // clearSelectionAcrossNavigation), so any in-flight selection must
        // be dropped before we navigate away from that level.
        clearSelectionAcrossNavigation('goto-root');
        state.currentFolderId = null;
        saveCurrentFolderId(null);
        refreshListInPlace();
        return;
      }
      const crumbBtn = e.target.closest('[data-action="goto-folder"]');
      if (crumbBtn) {
        clearSelectionAcrossNavigation('goto-folder');
        const fid = Number(crumbBtn.dataset.folderId);
        state.currentFolderId = fid;
        saveCurrentFolderId(fid);
        refreshListInPlace();
        return;
      }
      const folderCard = e.target.closest('[data-action="open-folder"]');
      if (folderCard) {
        // Don't open a folder when we're in select mode - clicking the card
        // body is treated as a no-op so the checkbox is the only way to
        // change selection.
        if (state.selectMode) return;
        clearSelectionAcrossNavigation('open-folder');
        const fid = Number(folderCard.dataset.id);
        state.currentFolderId = fid;
        saveCurrentFolderId(fid);
        refreshListInPlace();
        return;
      }
    });

    // Card body click handler (open detail / select)
    root.addEventListener('click', (e) => {
      // Folder-card selection via the checkbox itself
      const folderCheck = e.target.closest('[data-action="select-folder"]');
      if (folderCheck) {
        const id = Number(folderCheck.dataset.id);
        if (!state.selectMode) setSelectMode(true);
        toggleSelect('folder', id, !state.selectedFolderIds.has(id));
        e.stopPropagation();
        return;
      }
      if (state.selectMode) {
        const dataCard = e.target.closest('.data-card');
        const folderCardEl = e.target.closest('.data-list-folder-card');
        if (dataCard) {
          const id = Number(dataCard.dataset.id);
          toggleSelect('data', id, !state.selectedIds.has(id));
          e.stopPropagation();
          return;
        }
        if (folderCardEl) {
          const id = Number(folderCardEl.dataset.id);
          toggleSelect('folder', id, !state.selectedFolderIds.has(id));
          e.stopPropagation();
          return;
        }
      }

      const openTarget = e.target.closest('[data-action="open"]');
      if (openTarget && !state.selectMode) {
        const id = Number(openTarget.dataset.id);
        window.DataLoom.navigateTo('dataDetail', { params: { id } });
        return;
      }
    });

    // Batch actions
    root.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-batch-action]');
      if (!btn) return;
      const action = btn.dataset.batchAction;
      const convIds = Array.from(state.selectedIds);
      const folderIds = Array.from(state.selectedFolderIds);
      if (convIds.length === 0 && folderIds.length === 0) return;
      // Lock guard: actions that mutate or destroy items refuse to touch
      // anything in the effective-locked set (self-locked OR descendant
      // of a locked ancestor folder). The lock-selected / unlock-selected
      // actions intentionally bypass this — they ARE the lock action.
      const lockMutating = action === 'delete' || action === 'move' || action === 'copy';
      if (lockMutating) {
        const partition = partitionLockedSelection(convIds, folderIds);
        if (partition.blockedConvIds.length > 0 || partition.blockedFolderIds.length > 0) {
          await alertDialog(
            `Cannot ${action} locked items: ${partition.blockedNames.join(', ')}. Unlock them first.`,
            { title: 'Items are locked' }
          );
          return;
        }
      }
      try {
        if (action === 'mark-trained') {
          await batchUpdateTrained(convIds, true);
        } else if (action === 'mark-untrained') {
          await batchUpdateTrained(convIds, false);
        } else if (action === 'copy') {
          // Copy both conversations and folders as separate sweeps.
          for (const id of folderIds) {
            await copyFolderDeep(id);
          }
          for (const id of convIds) {
            await copyConversation(id);
          }
        } else if (action === 'delete') {
          let msg;
          if (folderIds.length > 0 && convIds.length > 0) {
            msg = `Move ${convIds.length} ${convIds.length === 1 ? 'entry' : 'entries'} and ${folderIds.length} folder${folderIds.length === 1 ? '' : 's'} (including everything inside) to Recycle Bin? You can restore them from Settings → Recycle Bin.`;
          } else if (folderIds.length > 0) {
            msg = `Move ${folderIds.length} folder${folderIds.length === 1 ? '' : 's'} (including everything inside) to Recycle Bin? You can restore them from Settings → Recycle Bin.`;
          } else {
            msg = `Move ${convIds.length} ${convIds.length === 1 ? 'entry' : 'entries'} to Recycle Bin? You can restore them from Settings → Recycle Bin.`;
          }
          const ok = await confirmDialog(msg, {
            title: 'Move to Recycle Bin?',
            confirmText: 'Move to Recycle Bin',
            confirmVariant: 'danger',
          });
          if (!ok) return;
          // One deletion event = one recycle-bin card. Mint a shared batchId
          // here and pass it to every soft-delete so all selected items
          // (folders + their cascades + loose conversations) land in a
          // single card. Without this, a multi-select of N items would
          // produce N independent cards and the user could not see at a
          // glance which items were dropped together.
          //
          // The batchId format intentionally matches mintBatchId() in
          // db.js so a multi-select card is visually indistinguishable
          // from any other card. We mint here (rather than reusing the
          // return value of softDeleteFolder) because softDeleteFolder
          // returns the *existing* batchId when the folder is already
          // soft-deleted, which would silently merge a fresh deletion
          // event into an unrelated card.
          const sharedBatchId = (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));
          // Folders go first so the cascade Collect / Share reads consistent state.
          for (const fid of folderIds) {
            await softDeleteFolder(fid, { batchId: sharedBatchId });
          }
          // Conversations share the same deletion event, so reuse sharedBatchId.
          for (const id of convIds) {
            await softDeleteConversation(id, { batchId: sharedBatchId });
          }
        } else if (action === 'export-selected') {
          await openExportDialog({ selectedIds: new Set(convIds) });
        } else if (action === 'move') {
          await onBatchMoveClicked(convIds, folderIds);
          return; // onBatchMoveClicked handles selection clearing and refresh
        } else if (action === 'edit-folder') {
          await onBatchEditFolder(folderIds);
        } else if (action === 'lock-selected') {
          await batchSetLocked(convIds, folderIds, true);
          return; // batchSetLocked already refreshes + reports; skip the generic clear
        } else if (action === 'unlock-selected') {
          await batchSetLocked(convIds, folderIds, false);
          return;
        } else if (action === 'pin-selected') {
          // Pin to top. Folder and data can be mixed in the selection;
          // each is pinned independently and the renderer re-sorts so
          // the data entries float up within the data block (after
          // folders) while pinned folders float up within the folder
          // block. Pin is non-destructive and intentionally allowed on
          // locked items — it only changes sort weight.
          const { convCount, folderCount } = await batchUpdatePinned(convIds, folderIds, true);
          await refreshListInPlace();
          const total = convCount + folderCount;
          await alertDialog(
            `Pinned ${total} item${total === 1 ? '' : 's'} to top `
            + `(${convCount} conversation${convCount === 1 ? '' : 's'}, `
            + `${folderCount} folder${folderCount === 1 ? '' : 's'}).`,
            { title: 'Items pinned' }
          );
          state.selectedIds.clear();
          state.selectedFolderIds.clear();
          setSelectMode(false);
          return;
        } else if (action === 'unpin-selected') {
          // Mirror of pin-selected: clear the `pinned` flag on the same
          // mixed selection. Items return to their default sort order
          // (folder.order, then createdAt desc).
          const { convCount, folderCount } = await batchUpdatePinned(convIds, folderIds, false);
          await refreshListInPlace();
          const total = convCount + folderCount;
          await alertDialog(
            `Unpinned ${total} item${total === 1 ? '' : 's'} `
            + `(${convCount} conversation${convCount === 1 ? '' : 's'}, `
            + `${folderCount} folder${folderCount === 1 ? '' : 's'}).`,
            { title: 'Items unpinned' }
          );
          state.selectedIds.clear();
          state.selectedFolderIds.clear();
          setSelectMode(false);
          return;
        }
        state.selectedIds.clear();
        state.selectedFolderIds.clear();
        setSelectMode(false);
        await refreshListInPlace();
      } catch (err) {
        console.error('[dataList] batch action failed:', err);
        window.alert('Operation failed. Please try again.');
      }
    });

    // Per-card lock toggle. The corner badge is a real button (not a
    // span) so the page can route the click here without intercepting
    // the surrounding card's open / select gestures. We stopPropagation
    // so the click never bubbles up to the card-level click handler that
    // would otherwise navigate to the folder.
    root.addEventListener('click', async (e) => {
      const lockBtn = e.target.closest('[data-action="toggle-folder-lock"]');
      if (!lockBtn) return;
      e.stopPropagation();
      e.preventDefault();
      const id = Number(lockBtn.dataset.id);
      const folder = state.folderTree.byId.get(id);
      if (folder) await toggleLockFolder(folder);
    });

    // Auto-hide scrollbar
    root.addEventListener('scroll', (e) => {
      const panel = e.target.closest('#filter-panel-mount');
      if (!panel) return;
      panel.classList.add('is-scrolling');
      if (panel.__scrollEndTimer) clearTimeout(panel.__scrollEndTimer);
      panel.__scrollEndTimer = setTimeout(() => {
        panel.classList.remove('is-scrolling');
      }, 600);
    }, { passive: true });

    // Responsive masonry (window listener is a root-level singleton)
    let _resizeTimer = null;
    const onResize = () => {
      if (state.viewMode !== VIEW_MODES.GRID) {
        _lastColumnCount = getColumnCount();
        return;
      }
      const next = getColumnCount();
      if (next === _lastColumnCount) return;
      _lastColumnCount = next;
      const list = document.getElementById('data-list');
      if (list) {
        list.innerHTML = renderListItems();
        setupLongPressMode();
      }
    };
    window.addEventListener('resize', () => {
      if (_resizeTimer) clearTimeout(_resizeTimer);
      _resizeTimer = setTimeout(onResize, 150);
    });
  } // end of root delegated handlers block

  // --- Child-node listeners: always re-bind (nodes are recreated by mode toggle) ---

  // Dismiss the filter popover when clicking anywhere outside the toolbar.
  // Document-level listener; replace the previous reference to avoid stacking
  // handlers when bindEvents() is re-entered (mode toggle).
  if (_filterOutsideClickHandler) document.removeEventListener('mousedown', _filterOutsideClickHandler, true);
  if (_filterEscapeHandler) document.removeEventListener('keydown', _filterEscapeHandler);
  _filterOutsideClickHandler = (e) => {
    if (!_filterHandle || !_filterHandle.isVisible()) return;
    if (e.target.closest('.data-toolbar')) return;
    _filterHandle.hide();
    const btn = document.getElementById('filter-toggle-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  };
  _filterEscapeHandler = (e) => {
    if (e.key !== 'Escape') return;
    if (_filterHandle && _filterHandle.isVisible()) {
      _filterHandle.hide();
      const btn = document.getElementById('filter-toggle-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
  };
  document.addEventListener('mousedown', _filterOutsideClickHandler, true);
  document.addEventListener('keydown', _filterEscapeHandler);

  // Export dropdown toggle
  const exportGroup = document.getElementById('batch-export-group');
  const exportToggleBtn = document.getElementById('export-selected-toggle');
  if (exportGroup && exportToggleBtn) {
    const dropdown = exportGroup.querySelector('.batch-export-dropdown');
    const arrow = exportToggleBtn.querySelector('.batch-export-arrow');
    const closeExportDropdown = () => {
      if (_exportDropdownRef) _exportDropdownRef.classList.add('hidden');
      if (_exportArrowRef) _exportArrowRef.style.transform = '';
      if (_exportToggleBtnRef) _exportToggleBtnRef.setAttribute('aria-expanded', 'false');
    };
    _exportDropdownRef = dropdown;
    _exportArrowRef = arrow;
    _exportToggleBtnRef = exportToggleBtn;
    // Detach previous handlers (if any) so we don't stack duplicates on re-entry.
    if (_exportToggleClickHandler) exportToggleBtn.removeEventListener('click', _exportToggleClickHandler);
    _exportToggleClickHandler = (e) => {
      e.stopPropagation();
      if (!dropdown) return;
      const willOpen = dropdown.classList.contains('hidden');
      dropdown.classList.toggle('hidden', !willOpen);
      if (arrow) arrow.style.transform = willOpen ? 'rotate(180deg)' : '';
      exportToggleBtn.setAttribute('aria-expanded', String(willOpen));
    };
    exportToggleBtn.addEventListener('click', _exportToggleClickHandler);
    if (_exportDropdownOutsideClickHandler) document.removeEventListener('click', _exportDropdownOutsideClickHandler);
    _exportDropdownOutsideClickHandler = (e) => {
      if (!e.target.closest('#batch-export-group')) closeExportDropdown();
    };
    document.addEventListener('click', _exportDropdownOutsideClickHandler);
    if (dropdown) {
      if (_exportDropdownItemClickHandler) dropdown.removeEventListener('click', _exportDropdownItemClickHandler);
      _exportDropdownItemClickHandler = (e) => {
        if (e.target.closest('[data-batch-action]')) closeExportDropdown();
      };
      dropdown.addEventListener('click', _exportDropdownItemClickHandler);
    }
  }

  const batchCancelBtn = root.querySelector('#exit-select-mode-batch');
  if (batchCancelBtn) {
    batchCancelBtn.addEventListener('click', () => setSelectMode(false));
  }

  // FAB - opens an upward two-option menu
  const fabHost = document.getElementById('fab-host');
  if (fabHost) {
    const fabBtn = fabHost.querySelector('#fab-add');
    fabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.fabOpen = !state.fabOpen;
      rerenderFab();
    });
  }
  if (_fabOutsideClickHandler) document.removeEventListener('click', _fabOutsideClickHandler);
  _fabOutsideClickHandler = (e) => {
    if (!state.fabOpen) return;
    if (e.target.closest('#fab-host')) return;
    state.fabOpen = false;
    rerenderFab();
  };
  document.addEventListener('click', _fabOutsideClickHandler);

  // Select-all
  const selectAllBtn = root.querySelector('#select-all-btn');
  if (selectAllBtn) {
    selectAllBtn.addEventListener('click', () => {
      const totalSelectable = state.conversations.length + currentLevelFolders().length;
      const totalSelected = state.selectedIds.size + state.selectedFolderIds.size;
      const allSelected = totalSelectable > 0 && totalSelectable === totalSelected;
      selectAll(!allSelected);
    });
  }

  // Export selected button
  const exportSelectedBtn = root.querySelector('#export-selected-btn');
  if (exportSelectedBtn) {
    exportSelectedBtn.addEventListener('click', async () => {
      const convIds = Array.from(state.selectedIds);
      if (convIds.length === 0) {
        window.alert('Select at least one data entry to export. Folders are exported via the export scope on Settings.');
        return;
      }
      await openExportDialog({ selectedIds: new Set(convIds) });
    });
  }

  setupLongPressMode();
}

/* ============================================================
   FAB (expanded menu)
   ============================================================ */
function renderFab() {
  return `
    <button class="fab" id="fab-add" type="button" aria-label="Create new" aria-haspopup="true" aria-expanded="${state.fabOpen ? 'true' : 'false'}">
      <span class="fab-icon" aria-hidden="true">+</span>
    </button>
    <div class="fab-expand ${state.fabOpen ? 'is-open' : ''}" role="menu" aria-label="Create">
      <button type="button" class="fab-expand-item" data-fab-action="new-folder" role="menuitem">
        <span class="fab-expand-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
            <line x1="12" y1="11" x2="12" y2="15"/>
            <line x1="10" y1="13" x2="14" y2="13"/>
          </svg>
        </span>
        <span>New folder</span>
      </button>
      <button type="button" class="fab-expand-item" data-fab-action="new-data" role="menuitem">
        <span class="fab-expand-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/>
            <polyline points="14 3 14 9 20 9"/>
            <line x1="12" y1="13" x2="12" y2="19"/>
            <line x1="9" y1="16" x2="15" y2="16"/>
          </svg>
        </span>
        <span>New data</span>
      </button>
    </div>
  `;
}

function rerenderFab() {
  const host = document.getElementById('fab-host');
  if (!host) return;
  host.innerHTML = renderFab();
  // Re-bind click handler for the FAB button and the two menu items.
  const fabBtn = host.querySelector('#fab-add');
  if (fabBtn) {
    fabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.fabOpen = !state.fabOpen;
      rerenderFab();
    });
  }
  host.querySelectorAll('[data-fab-action]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const action = btn.dataset.fabAction;
      state.fabOpen = false;
      rerenderFab();
      if (action === 'new-folder') {
        await onFabNewFolder();
      } else if (action === 'new-data') {
        window.DataLoom.navigateTo('dataCreate', {
          params: { folderId: state.currentFolderId == null ? null : state.currentFolderId },
        });
      }
    });
  });
}

async function onFabNewFolder() {
  try {
    // Use the shared New-folder dialog so the user gets the same form as
    // the Edit folder flow (Name + Parent + Color). The current folder is
    // pre-selected as the parent so the new folder lands in the right spot.
    const created = await openNewFolderDialogComponent({
      parentId: state.currentFolderId == null ? null : state.currentFolderId,
    });
    if (!created) return;
    // Refresh folders so the new folder appears in the current view.
    state.folders = await getAllFolders();
    state.folderTree = await getFolderTree();
    await refreshListInPlace();
  } catch (err) {
    console.error('[dataList] new folder failed:', err);
    await alertDialog('Could not create folder. Please try again.', { title: 'Error' });
  }
}

/* ============================================================
   Selection
   ============================================================ */
function toggleSelect(kind, id, isSelected) {
  const set = kind === 'folder' ? state.selectedFolderIds : state.selectedIds;
  if (isSelected) set.add(id); else set.delete(id);

  const card = document.querySelector(`.${kind === 'folder' ? 'data-list-folder-card' : 'data-card'}[data-id="${id}"]`);
  if (card) {
    card.classList.toggle('is-selected', isSelected);
    const input = card.querySelector('.data-card-checkbox-input');
    if (input) input.checked = isSelected;
  }

  const bar = document.getElementById('batch-action-bar');
  const count = document.getElementById('batch-count');
  if (bar) bar.classList.toggle('is-visible', state.selectedIds.size > 0 || state.selectedFolderIds.size > 0);
  if (count) count.textContent = String(state.selectedIds.size + state.selectedFolderIds.size);
  updateSelectAllLabel();
  updateEditFolderBtnVisibility();
}

function updateSelectAllLabel() {
  const btn = document.getElementById('select-all-btn');
  if (!btn) return;
  const totalSelectable = state.conversations.length + currentLevelFolders().length;
  const totalSelected = state.selectedIds.size + state.selectedFolderIds.size;
  const allSelected = totalSelectable > 0 && totalSelectable === totalSelected;
  btn.textContent = allSelected ? 'Deselect all' : 'Select all';
}

function selectAll(select) {
  if (select) {
    state.conversations.forEach((item) => state.selectedIds.add(item.id));
    currentLevelFolders().forEach((f) => state.selectedFolderIds.add(f.id));
  } else {
    state.selectedIds.clear();
    state.selectedFolderIds.clear();
  }
  document.querySelectorAll('.data-card, .data-list-folder-card').forEach((card) => {
    const id = Number(card.dataset.id);
    const kind = card.dataset.kind || 'data';
    const set = kind === 'folder' ? state.selectedFolderIds : state.selectedIds;
    const checkbox = card.querySelector('.data-card-checkbox-input');
    const isSelected = set.has(id);
    card.classList.toggle('is-selected', isSelected);
    if (checkbox) checkbox.checked = isSelected;
  });
  const bar = document.getElementById('batch-action-bar');
  const count = document.getElementById('batch-count');
  if (bar) bar.classList.toggle('is-visible', state.selectedIds.size > 0 || state.selectedFolderIds.size > 0);
  if (count) count.textContent = String(state.selectedIds.size + state.selectedFolderIds.size);
  updateSelectAllLabel();
  updateEditFolderBtnVisibility();
}

function setSelectMode(on) {
  state.selectMode = on;
  if (!on) {
    state.selectedIds.clear();
    state.selectedFolderIds.clear();
  }

  const container = document.getElementById('data-list');
  if (container) container.innerHTML = renderListItems();

  document.querySelectorAll('.data-card, .data-list-folder-card').forEach((card) => {
    const id = Number(card.dataset.id);
    const kind = card.dataset.kind || 'data';
    const set = kind === 'folder' ? state.selectedFolderIds : state.selectedIds;
    const isSel = set.has(id);
    card.classList.toggle('is-selected', isSel);
    const checkLabel = card.querySelector('.data-card-check');
    if (checkLabel) checkLabel.classList.toggle('is-visible', on);
    const input = card.querySelector('.data-card-checkbox-input');
    if (input) input.checked = isSel;
  });

  const summary = document.querySelector('.data-summary');
  if (summary) summary.innerHTML = '';
  const bar = document.getElementById('batch-action-bar');
  if (bar) bar.classList.remove('is-visible');
  const count = document.getElementById('batch-count');
  if (count) count.textContent = '0';
  updateEditFolderBtnVisibility();

  setupLongPressMode();
}

/* ============================================================
   Batch actions: move / edit-folder
   ============================================================ */

/**
 * Follow the moved item to its new location. After a move, this navigates
 * to `targetId` so the user can see the moved item in its new context.
 * `targetId === null` means "moved to root" (i.e. the user lands back on the
 * root list).
 *
 * Always jumps to `targetId` because the folder view is the only view —
 * there's no global mode that should suppress this behaviour anymore.
 *
 * This is the single source of truth for the "follow the moved item"
 * behaviour. We always jump to `targetId`, regardless of where the user
 * was before the move, because their intent is "I want to see where the
 * item ended up".
 *
 * Selection is also cleared: the moved folders are no longer on the level
 * we just left, so any in-flight multi-selection from that level is stale.
 *
 * @param {number[]} movedFolderIds  ids of items that were just moved
 *                                   (currently informational only).
 * @param {number|null} targetId    new parent (null = root)
 */
function navigateAfterMove(movedFolderIds, targetId) {
  clearSelectionAcrossNavigation('move');
  state.currentFolderId = targetId;
  saveCurrentFolderId(targetId);
}

/**
 * Clear the multi-select state because the user is about to leave the
 * folder level they were selecting from.
 *
 * Invariant: a folder-card selection set always comes from the SAME level
 * (currentLevelFolders() is the only thing that renders folder cards). As
 * soon as the user navigates to a different level - via breadcrumb, via
 * opening a folder card, via the "Move to folder" action that follows the
 * item to its destination - that selection is no longer meaningful, both
 * because the previously-selected folder cards are no longer rendered
 * and because carrying the selection forward would let the user act on
 * folders they can no longer see.
 *
 * Cross-folder conversation selection is allowed in search / filter mode
 * (those results are inherently cross-folder by design). To preserve that
 * behaviour, this function only clears folder selections; conversations
 * that live in folders on the same level as the new view are kept.
 * However the simplest behaviour that matches the spec is to clear both -
 * the user can re-select on the new level if they need to. We do the
 * strict version here so the spec ("selection set is bound to current
 * folder level") is honoured without exception.
 *
 * @param {string} reason  short tag for logging / future telemetry
 */

/**
 * Lock helpers (v6)
 * -----------------
 * Three routines back the lock UI on the data list:
 *
 *  - `partitionLockedSelection(convIds, folderIds)` answers the question
 *    "given the user's current selection, which items are effectively
 *    locked?" Used by the delete / move / copy batch handlers as a guard
 *    so an attempt to operate on locked items shows a clear message
 *    instead of silently no-op'ing.
 *
 *  - `toggleLockFolder(folder)` flips a single folder's lock flag and
 *    refreshes the list. Bound to the corner badge click.
 *
 *  - `batchSetLocked(convIds, folderIds, locked)` is the workhorse for
 *    the "Lock selected" / "Unlock selected" batch actions. The page's
 *    own state.lockedFolderIds / state.lockedConvIds are recomputed by
 *    the next refreshListInPlace() so we don't need to mutate them here.
 */
function partitionLockedSelection(convIds, folderIds) {
  const blockedConvIds = [];
  const blockedFolderIds = [];
  for (const id of convIds) {
    if (state.lockedConvIds.has(Number(id))) blockedConvIds.push(Number(id));
  }
  for (const id of folderIds) {
    if (state.lockedFolderIds.has(Number(id))) blockedFolderIds.push(Number(id));
  }
  // Build display names so the alert can list offending items by name
  // rather than by id. Conversations are looked up in state.conversations
  // (the current view) and folders in state.folders.
  const blockedNames = [];
  const convById = new Map(state.conversations.map((c) => [c.id, c]));
  const folderById = new Map(state.folders.map((f) => [f.id, f]));
  for (const id of blockedConvIds) {
    const c = convById.get(id);
    blockedNames.push(c ? `"${c.title || 'Untitled'}"` : `#${id}`);
  }
  for (const id of blockedFolderIds) {
    const f = folderById.get(id);
    blockedNames.push(f ? `"${f.name}"` : `#${id}`);
  }
  return { blockedConvIds, blockedFolderIds, blockedNames };
}

async function toggleLockFolder(folder) {
  const next = !folder.locked;
  try {
    await setFolderLocked(folder.id, next);
  } catch (err) {
    console.error('[dataList] toggle folder lock failed:', err);
    await alertDialog('Could not change lock state. Please try again.', { title: 'Lock failed' });
    return;
  }
  // Pull the freshly-saved record so state.folders stays consistent with
  // the DB and we can call refreshListInPlace to recompute
  // lockedFolderIds / lockedConvIds (cascading visibility into
  // descendants).
  state.folders = await getAllFolders();
  state.folderTree = await getFolderTree();
  // Re-derive the effective lock projection so cards that "inherit" the
  // lock (children of the just-locked folder) pick up the visual change
  // on the same render pass.
  const all = await getAllConversations();
  const locked = buildLockedAncestorSet(all, state.folders);
  state.lockedConvIds = locked.lockedConvIds;
  state.lockedFolderIds = locked.lockedFolderIds;
  await refreshListInPlace();
}

async function batchSetLocked(convIds, folderIds, locked) {
  const tasks = [];
  for (const id of convIds) {
    tasks.push(setConversationLocked(Number(id), locked).catch((err) => {
      console.error('[dataList] setConversationLocked failed for', id, err);
    }));
  }
  for (const id of folderIds) {
    tasks.push(setFolderLocked(Number(id), locked).catch((err) => {
      console.error('[dataList] setFolderLocked failed for', id, err);
    }));
  }
  await Promise.all(tasks);
  state.folders = await getAllFolders();
  state.folderTree = await getFolderTree();
  // Recompute the cascading lock set so descendants reflect their new
  // parent's state without requiring a full refreshListInPlace.
  const all = await getAllConversations();
  const lockedSet = buildLockedAncestorSet(all, state.folders);
  state.lockedConvIds = lockedSet.lockedConvIds;
  state.lockedFolderIds = lockedSet.lockedFolderIds;
  await refreshListInPlace();
  const total = convIds.length + folderIds.length;
  await alertDialog(
    `${locked ? 'Locked' : 'Unlocked'} ${total} item${total === 1 ? '' : 's'} `
    + `(${convIds.length} conversation${convIds.length === 1 ? '' : 's'}, `
    + `${folderIds.length} folder${folderIds.length === 1 ? '' : 's'}).`,
    { title: locked ? 'Items locked' : 'Items unlocked' }
  );
}

function clearSelectionAcrossNavigation(reason) {
  if (state.selectedIds.size === 0 && state.selectedFolderIds.size === 0 && !state.selectMode) {
    return;
  }
  state.selectedIds.clear();
  state.selectedFolderIds.clear();
  // setSelectMode(false) does a full DOM re-render and would re-apply
  // any leftover selection state. We only need the side-effects (clear
  // the bar / count / chevron visibility), not the re-render here, so
  // reset the bits that bindEvents() reads on the next render and let
  // refreshListInPlace() rebuild the list with empty selection state.
  state.selectMode = false;
  const bar = document.getElementById('batch-action-bar');
  if (bar) bar.classList.remove('is-visible');
  const count = document.getElementById('batch-count');
  if (count) count.textContent = '0';
  updateEditFolderBtnVisibility();
  // Persist the reason in dev logs; cheap insurance for the inevitable
  // "why did my selection disappear" support ticket.
  if (typeof console !== 'undefined' && console.debug) {
    console.debug('[dataList] cleared multi-select before navigation:', reason);
  }
}

/**
 * Handle "Move to folder" from the batch action bar. Can move conversations
 * (with optional copy mode in global view) or one or more folders.
 * @param {number[]} convIds  selected conversation ids
 * @param {number[]} folderIds  selected folder ids
 */
async function onBatchMoveClicked(convIds, folderIds) {
  // If one or more folders are selected (and no conversations), move the folders.
  if (folderIds.length >= 1 && convIds.length === 0) {
    // Folder-card selection is bound to the current folder level (see
    // clearSelectionAcrossNavigation's contract). In search / filter mode
    // no folder cards are rendered, so a non-empty selectedFolderIds here
    // is stale state from a prior view. Drop it and tell the user why,
    // rather than silently acting on invisible selections.
    const searching = !!(state.search && state.search.trim());
    const filterActive = !isFilterEmpty(state.filter);
    if (searching || filterActive) {
      await alertDialog(
        'Folder moves are only available while browsing a folder, not in search or filter results.',
        { title: 'Move unavailable' }
      );
      state.selectedFolderIds.clear();
      setSelectMode(false);
      await refreshListInPlace();
      return;
    }

    // The selected folders MUST all live on the current level - that's the
    // invariant the new exclusion logic in openFolderPickerForMultiMove
    // relies on (siblings can never form a cycle, so only "self + full
    // descendant subtree" needs to be excluded).
    const currentLevel = currentLevelFolders().map((f) => f.id);
    const currentLevelSet = new Set(currentLevel);
    const staleSelections = folderIds.filter((id) => !currentLevelSet.has(id));
    if (staleSelections.length > 0) {
      console.warn('[dataList] dropping stale folder selection (not on current level):', staleSelections);
      state.selectedFolderIds.clear();
      setSelectMode(false);
      await refreshListInPlace();
      return;
    }

    const targetId = await openFolderPickerForMultiMove(state.folders, state.folderTree, folderIds);
    if (targetId === undefined) return;

    try {
      // 1. Move each folder to the target destination
      for (const srcId of folderIds) {
        await moveFolder(srcId, targetId);
      }
      // 2. Refresh state with new tree
      state.folders = await getAllFolders();
      state.folderTree = await getFolderTree();
      // 3. Navigate to the target folder (or root if null). navigateAfterMove
      //    also calls clearSelectionAcrossNavigation.
      navigateAfterMove(folderIds, targetId);
      // 4. Refresh UI for the new level
      await refreshListInPlace();
    } catch (err) {
      console.error('[dataList] batch folder move failed:', err);
      await alertDialog(err && err.message ? err.message : 'Could not move folders.', { title: 'Error' });
    }
    return;
  }

  // Move conversations.
  if (convIds.length === 0) {
    await alertDialog('Select at least one data entry to move.', { title: 'Nothing to move' });
    return;
  }
  const all = state.conversations.filter((c) => state.selectedIds.has(c.id));
  const hasFil = all.some((c) => c.folderId != null);
  // When the user is browsing inside a folder but the selected items come
  // from multiple folders (search/filter pulled results from outside the
  // current folder), ask move-vs-copy so they don't accidentally drop the
  // original from its home folder.
  const isCrossFolderView = state.currentFolderId != null;
  const mode = await chooseMoveOrCopy(hasFil, isCrossFolderView);
  if (!mode) return;

  const targetFolderId = await openFolderPickerForBatch(state.folders, state.folderTree);
  if (targetFolderId === undefined) return;

  try {
    if (mode === 'copy') {
      const newIds = [];
      for (const id of convIds) {
        const created = await copyConversation(id);
        newIds.push(created.id);
      }
      await moveConversationsToFolder(newIds, targetFolderId);
    } else {
      await moveConversationsToFolder(convIds, targetFolderId);
    }
    // Navigate to the target folder so the user can see where their data
    // landed. navigateAfterMove no-ops in non-folder browse modes (e.g.
    // GLOBAL), so this is safe regardless of the current view.
    navigateAfterMove([], targetFolderId);
    state.selectedIds.clear();
    setSelectMode(false);
    await refreshListInPlace();
  } catch (err) {
    console.error('[dataList] move failed:', err);
    await alertDialog('Could not move selected items. Please try again.', { title: 'Error' });
  }
}

/**
 * Handle "Edit folder" from the batch action bar. Only active when a
 * single folder is selected (no conversations selected).
 * @param {number[]} folderIds
 */
async function onBatchEditFolder(folderIds) {
  if (folderIds.length !== 1) return;
  const folder = state.folders.find((f) => f.id === folderIds[0]);
  if (!folder) return;
  const result = await openEditFolderDialogInList(folder);
  if (!result) return;
  try {
    await updateFolder(folder.id, { name: result.name, color: result.color });
    state.folders = await getAllFolders();
    state.folderTree = await getFolderTree();
    const list = document.getElementById('data-list');
    if (list) list.innerHTML = renderListItems();
    updateEditFolderBtnVisibility();
  } catch (err) {
    console.error('[dataList] edit folder failed:', err);
    await alertDialog('Could not save folder.', { title: 'Error' });
  }
}

/**
 * Edit-folder dialog for the data list. Delegates to the shared component
 * so the form matches the Settings → Edit folder flow (Name + Parent +
 * Color).
 */
async function openEditFolderDialogInList(folder) {
  return await openEditFolderDialogComponent(folder);
}

/**
 * Show or hide the "Edit folder" button depending on whether exactly one
 * folder (and zero conversations) is selected.
 */
function updateEditFolderBtnVisibility() {
  const btn = document.getElementById('edit-folder-btn');
  if (!btn) return;
  const folderIds = Array.from(state.selectedFolderIds);
  const convIds = Array.from(state.selectedIds);
  btn.style.display = folderIds.length === 1 && convIds.length === 0 ? '' : 'none';
}

/**
 * Prompt the user to choose move vs copy.
 * - When the user is browsing inside a specific folder, the question is
 *   shown only if some selected items live in another folder (so they
 *   don't accidentally drop the original from its home folder).
 * - Otherwise (root view, or all selected items belong to the current
 *   folder) we silently move.
 * Returns 'move' | 'copy' | null.
 */
async function chooseMoveOrCopy(hasFil, isCrossFolderView) {
  if (!isCrossFolderView || !hasFil) return 'move';
  const ok = await confirmDialog(
    'Some selected items already live in another folder. Move them (removing from their current folder) or copy them (keep originals and add a copy to the target)?',
    {
      title: 'Move or copy?',
      confirmText: 'Move',
      cancelText: 'Copy',
    }
  );
  // The library's confirmDialog returns true for confirm and false for
  // cancel. We use the cancel button as "Copy" so the most common case
  // (Move) is one click.
  return ok ? 'move' : 'copy';
}

/**
 * Lightweight modal that hosts the folder tree for batch move. Returns:
 *   - a number (folder id) on confirm
 *   - null on "Unfiled" choice
 *   - undefined on cancel
 */
function openFolderPickerForBatch(folders, tree) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-folder-picker" role="dialog" aria-modal="true" aria-labelledby="folder-picker-title">
        <h3 class="dialog-title" id="folder-picker-title">Move to folder</h3>
        <p class="dialog-message">Pick a destination. Choose <strong>Unfiled</strong> to remove from any folder.</p>
        <div class="folder-picker-tree" id="folder-picker-tree"></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
        </div>
      </div>
    `;
    const treeEl = overlay.querySelector('#folder-picker-tree');
    treeEl.innerHTML = renderBatchFolderTree(folders, tree);
    treeEl.addEventListener('click', (e) => {
      const row = e.target.closest('[data-pick-folder]');
      if (!row) return;
      const raw = row.dataset.pickFolder;
      const id = raw === '' ? null : Number(raw);
      cleanup();
      resolve(id);
    });
    function cleanup() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      document.removeEventListener('keydown', onKey);
    }
    function onKey(ev) {
      if (ev.key === 'Escape') {
        cleanup();
        resolve(undefined);
      }
    }
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        cleanup();
        resolve(undefined);
      } else if (e.target.closest('[data-action="cancel"]')) {
        cleanup();
        resolve(undefined);
      }
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
  });
}

function renderBatchFolderTree(folders, tree) {
  const flat = [];
  function walk(parentId, depth) {
    const ids = (tree.childrenOf.get(parentId == null ? null : parentId) || []);
    const kids = ids
      .map((id) => tree.byId.get(id))
      .filter(Boolean)
      .sort((a, b) => {
        const ao = typeof a.order === 'number' ? a.order : 0;
        const bo = typeof b.order === 'number' ? b.order : 0;
        if (ao !== bo) return ao - bo;
        return (a.id || 0) - (b.id || 0);
      });
    for (const k of kids) {
      flat.push({ folder: k, depth });
      walk(k.id, depth + 1);
    }
  }
  walk(null, 0);
  const rows = [
    `<button type="button" class="folder-picker-row" data-pick-folder="">
       <span class="folder-picker-dot folder-picker-dot-none" aria-hidden="true"></span>
       <span>Unfiled</span>
     </button>`,
  ];
  for (const r of flat) {
    const indent = Math.min(r.depth, 4) * 14;
    rows.push(`
      <button type="button" class="folder-picker-row" data-pick-folder="${r.folder.id}" style="padding-left:${indent + 12}px;">
        <span class="folder-picker-dot" style="background:${r.folder.color};" aria-hidden="true"></span>
        <span>${escapeHtml(r.folder.name)}</span>
      </button>
    `);
  }
  return rows.join('');
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  title: 'DataLoom',
  header: { title: 'DataLoom', showBack: false },

  async render() {
    clearAmbientColor(); // reset before returning so other pages start clean
    state.search = '';
    state.filter = clonePreset();
    state.selectedIds = new Set();
    state.selectedFolderIds = new Set();
    state.selectMode = false;
    state.viewMode = loadViewMode();
    state.currentFolderId = loadCurrentFolderId();
    _filterHandle = null;

    return `
      ${renderListArea()}
      <div class="fab-host" id="fab-host">
        ${renderFab()}
      </div>
    `;
  },

  async mount() {
    bindEvents();
    await loadAndRender();
    if (_filterHandle) {
      _filterHandle.update({ tags: state.tags, folders: state.folders });
    }
    applyAmbientColor(); // set tint after data + folder tree are loaded
    window.__dataListModule = { refresh: refreshListInPlace };
  },

  refresh: refreshListInPlace,
};
