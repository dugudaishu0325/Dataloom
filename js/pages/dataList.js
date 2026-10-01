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
} from '../services/db.js';
import { renderTagBadges, softColorFor, contrastTextFor } from '../components/tagBadge.js';
import { renderStarRating } from '../components/starRating.js';
import { escapeHtml } from '../components/layout.js';
import {
  isFilterEmpty,
  activeFilterCount,
  mountFilterPanel,
  clonePreset,
} from '../components/filter.js';
import { openExportDialog } from '../components/exportDialog.js';
import { openFolderPickerForMove, openFolderPickerForMultiMove } from '../components/folderSelector.js';
import { openNewFolderDialog as openNewFolderDialogComponent, openEditFolderDialog as openEditFolderDialogComponent } from '../components/folderDialog.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import {
  startDragSession,
  getActiveDragSession,
} from '../components/dragSession.js';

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

// ---------- Legacy cleanup ----------
//
// The previous "current folder / all folders" scope toggle has been
// removed: search is always global and the folders dimension inside the
// filter panel decides the effective range. We keep a one-shot migration
// that removes the obsolete localStorage key so users don't carry dead
// state forward, then drop the constant.
const LEGACY_SEARCH_SCOPE_KEY = 'dataloom_search_scope';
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

// One-time cleanup of legacy LocalStorage keys. The previous "search scope"
// toggle is gone; remove the stored value so it doesn't influence any
// future feature that reuses the key. Also drop the older "browse mode"
// key from a still earlier version.
function migrateLegacyLocalStorage() {
  try {
    localStorage.removeItem(LEGACY_SEARCH_SCOPE_KEY);
    localStorage.removeItem('dataloom_browse_mode');
  } catch (_) { /* ignore */ }
}
migrateLegacyLocalStorage();

// 当前是 List 模式 → 提示「切到网格」→ 显示 Grid 图标（四宫格）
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
      // Re-bind the listener that fires AFTER the 500ms timer so it
      // closes over the freshest wasSelected state. The pointerdown /
      // pointerup capture listeners themselves stay bound.
      return;
    }

    // Capture the pre-press selection state so we can decide whether
    // this long-press is "add a new card to the selection" or "grab
    // an already-selected card to lift". Lifting happens only in the
    // second case; otherwise the user is still building the selection.
    let wasSelected = false;
    card.addEventListener('pointerdown', (e) => {
      // Ignore checkbox-label presses — those are explicit toggle
      // gestures and never lift.
      if (e.target.closest('[data-action="select"], [data-action="select-folder"]')) {
        wasSelected = null;
        return;
      }
      const id = Number(card.dataset.id);
      const kind = card.dataset.kind || 'data';
      const set = kind === 'folder' ? state.selectedFolderIds : state.selectedIds;
      wasSelected = set.has(id);
    });
    const clearFlag = () => { wasSelected = false; };
    card.addEventListener('pointerup', clearFlag);
    card.addEventListener('pointercancel', clearFlag);

    setupLongPress(card, () => {
      // If the press originated on a checkbox, fall through to the
      // default long-press behavior (toggle + maybe lift).
      if (wasSelected === null) {
        wasSelected = false;
      }
      const id = Number(card.dataset.id);
      const kind = card.dataset.kind || 'data';
      const set = kind === 'folder' ? state.selectedFolderIds : state.selectedIds;
      const stillSelected = set.has(id);
      if (!state.selectMode) {
        setSelectMode(true);
      }
      toggleSelect(kind, id, true);

      // Lift only when ALL three hold:
      //   - the pressed card was selected BEFORE the long-press fired
      //   - there are now 2+ items selected (multi-selection exists)
      //   - the user was already in select mode (not entering it for
      //     the first time via this same press)
      const multiSelect = (state.selectedIds.size + state.selectedFolderIds.size) > 1;
      if (wasSelected && stillSelected && multiSelect && state.selectMode) {
        liftDragSession({ kind, id });
      }
      wasSelected = false;
    }, 500);
    card.dataset.longPressBound = '1';
  });
}

/* ============================================================
   Multi-drag: lift / restore / commit plumbing
   ============================================================
   dataList owns three pieces of dragSession glue:
     1. `liftDragSession({ kind, id })` — entry point from the long-press
        fast path. Snapshots the payload, decides the ghost sample, and
        hands control to dragSession.js.
     2. `onSourceLifted` / `onSourceRestored` — toggles .is-lifted on
        every source card so they collapse out of the list and the
        following siblings squeeze upward. Pure CSS handles the motion;
        these callbacks just add/remove the class.
     3. `onCommit` / `onCancel` — final state changes. Commit also kicks
        a refresh so the destination's item counts reflect the move.
*/

function markLiftedClass(payload, liftedKind, liftedId) {
  // Tag every source card with .is-lifted so CSS collapses it out of
  // the flow. We deliberately keep .is-selected (the multi-select
  // indicator) so the lifted cards still show as "held" before their
  // empty slot collapses.
  const allLiftedIds = new Set([
    ...payload.convIds,
    ...payload.folderIds,
  ]);
  const liftedHeights = [];
  document.querySelectorAll('.data-card, .data-list-folder-card').forEach((el) => {
    const id = Number(el.dataset.id);
    if (allLiftedIds.has(id)) {
      const h = el.getBoundingClientRect().height;
      liftedHeights.push(h);
      el.classList.add('is-lifted');
    }
  });
  // Tag the originating card specifically so it can keep a faint
  // "origin" outline for the squeeze-up transition.
  const origin = document.querySelector(
    liftedKind === 'folder'
      ? `.data-list-folder-card[data-id="${liftedId}"]`
      : `.data-card[data-id="${liftedId}"]`
  );
  if (origin) origin.classList.add('is-lifted-origin');

  // Compute total lift height and apply .is-squeeze-up to every sibling
  // that comes AFTER the first lifted card in DOM order. Without this
  // step the cards below the lifted ones would stay put and leave an
  // empty band in the middle of the list.
  const totalLift = liftedHeights.reduce((a, b) => a + b, 0);
  if (totalLift > 0) {
    let seenLifted = false;
    document.querySelectorAll('.data-card, .data-list-folder-card').forEach((el) => {
      if (el.classList.contains('is-lifted')) {
        seenLifted = true;
        return;
      }
      if (seenLifted && !el.classList.contains('is-lifted')) {
        el.classList.add('is-squeeze-up');
        el.style.setProperty('--squeeze-delta', `${totalLift}px`);
      }
    });
  }
}

function unmarkLiftedClass() {
  document.querySelectorAll('.is-lifted, .is-lifted-origin, .is-squeeze-up').forEach((el) => {
    el.classList.remove('is-lifted', 'is-lifted-origin', 'is-squeeze-up');
  });
}

function buildGhostSample() {
  // Prefer a folder sample (looks more distinctive). Otherwise the
  // first data card. Empty objects are fine — the ghost falls back to
  // its default styling.
  const folderId = Array.from(state.selectedFolderIds)[0];
  if (folderId != null) {
    const f = state.folderTree.byId.get(Number(folderId));
    if (f) {
      return {
        sampleKind: 'folder',
        sampleFolder: {
          name: f.name,
          cardBg: softColorFor(f.color),
          iconColor: f.color,
        },
      };
    }
  }
  const convId = Array.from(state.selectedIds)[0];
  const conv = state.conversations.find((c) => c.id === Number(convId));
  if (conv) {
    const firstTurn = (conv.conversations || [])[0];
    return {
      sampleKind: 'data',
      sampleData: {
        title: conv.title || 'Untitled',
        preview: firstTurn ? String(firstTurn.content || '').slice(0, 60) : '',
      },
    };
  }
  return { sampleKind: 'data', sampleData: { title: 'Items' } };
}

function liftDragSession({ kind, id }) {
  const payload = {
    folderIds: Array.from(state.selectedFolderIds),
    convIds: Array.from(state.selectedIds),
  };
  // Empty payload: nothing to drag.
  if (payload.folderIds.length === 0 && payload.convIds.length === 0) return;

  startDragSession({
    liftedFrom: { kind, id },
    payload,
    getSample: buildGhostSample,
    onSourceLifted: (p) => markLiftedClass(p, kind, id),
    onSourceRestored: () => unmarkLiftedClass(),
    navigateTo: (route, params) => {
      // The router already accepts afterMount; we use it to deliver the
      // folderId AFTER dataList.mount() has rebuilt the page. The
      // `afterMount` hook is implemented in js/app.js.
      const promise = window.DataLoom && window.DataLoom.navigateTo
        ? window.DataLoom.navigateTo('dataList', {
            params: {},
            replace: true,
            afterMount: async () => {
              state.currentFolderId = params.folderId == null ? null : Number(params.folderId);
              saveCurrentFolderId(state.currentFolderId);
              await refreshListInPlace();
              // Re-attach hover detection on the freshly rendered page.
              const sess = getActiveDragSession();
              if (sess && typeof sess.handleRouteChange === 'function') {
                sess.handleRouteChange();
              }
            },
          })
        : Promise.resolve();
      return promise;
    },
    getFolders: () => ({ folders: state.folders, tree: state.folderTree }),
    getCurrentFolderId: () => state.currentFolderId,
    onCommit: async (result) => {
      unmarkLiftedClass();
      state.selectedIds.clear();
      state.selectedFolderIds.clear();
      setSelectMode(false);
      // Navigate the user to the destination so they can see their
      // items in context. The afterMount hook does the heavy lifting.
      state.currentFolderId = result.targetFolderId == null ? null : Number(result.targetFolderId);
      saveCurrentFolderId(state.currentFolderId);
      await refreshListInPlace();
    },
    onCancel: () => {
      unmarkLiftedClass();
    },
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
                <button class="batch-dropdown-item" type="button" data-batch-action="edit-folder" id="edit-folder-btn" role="menuitem" style="display:none">Rename folder</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="export-selected" role="menuitem">Export selected</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="copy" role="menuitem">Copy</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="mark-trained" role="menuitem">Mark trained</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="mark-untrained" role="menuitem">Mark untrained</button>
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
  return `
    <article class="data-list-folder-card ${selected ? 'is-selected' : ''}"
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
    <article class="data-card ${trained ? 'is-trained' : ''} ${selected ? 'is-selected' : ''}"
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
          // Folders go first so the cascade Collect / Share reads consistent state.
          for (const fid of folderIds) {
            await softDeleteFolder(fid);
          }
          // Each conversation gets its own soft-delete so each carries an
          // independent batchId (they were not part of the same delete event).
          for (const id of convIds) {
            await softDeleteConversation(id);
          }
        } else if (action === 'export-selected') {
          await openExportDialog({ selectedIds: new Set(convIds) });
        } else if (action === 'move') {
          await onBatchMoveClicked(convIds, folderIds);
          return; // onBatchMoveClicked handles selection clearing and refresh
        } else if (action === 'edit-folder') {
          await onBatchEditFolder(folderIds);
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

  // Batch action bar event delegates (move is now inside the export dropdown too)
  // Note: #move-selected-btn was removed; the move action is now handled via
  // [data-batch-action="move"] in the batch action bar handler above.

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
 * Handle "Rename folder" from the batch action bar. Only active when a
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
    await updateFolder(folder.id, { name: result.name, parentId: result.parentId, color: result.color });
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
 * Show or hide the "Rename folder" button depending on whether exactly one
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
