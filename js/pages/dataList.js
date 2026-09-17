// js/pages/dataList.js - Data list page (home)
//
// Renders a search bar, filter button, mode toggle (folder / global), view
// toggle (list / grid), scrollable list of conversation cards (and folder
// cards when in folder mode), a multi-select action bar (when items are
// checked), and a floating add button that expands into New folder / New
// data options.

import {
  getConversationsByFilter,
  getAllTags,
  getAllConversations,
  getAllFolders,
  getFolderTree,
  buildBreadcrumb,
  cascadeCollect,
  cascadeDeleteFolder,
  duplicateFolderDeep,
  duplicateConversation,
  addFolder,
  batchUpdateTrained,
  batchDeleteConversations,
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
import { openFolderPickerForMove } from '../components/folderSelector.js';
import { confirmDialog, alertDialog, promptDialog } from '../components/dialog.js';

// ---------- Local page state ----------
// Module-scoped handlers so we can re-bind on every mount() without stacking listeners.
let _filterOutsideClickHandler = null;
let _filterEscapeHandler = null;
let _filterHandle = null;          // handle returned by mountFilterPanel
let _fabOutsideClickHandler = null;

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

// ---------- Browse mode (Folder / Global) ----------
const BROWSE_MODE_KEY = 'dataloom_browse_mode';
const BROWSE_MODES = { FOLDER: 'folder', GLOBAL: 'global' };
const CURRENT_FOLDER_KEY = 'dataloom_current_folder_id';

function loadBrowseMode() {
  try {
    const v = localStorage.getItem(BROWSE_MODE_KEY);
    return v === BROWSE_MODES.GLOBAL ? BROWSE_MODES.GLOBAL : BROWSE_MODES.FOLDER;
  } catch (_) {
    return BROWSE_MODES.FOLDER;
  }
}
function saveBrowseMode(mode) {
  try { localStorage.setItem(BROWSE_MODE_KEY, mode); } catch (_) {}
}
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

// Folder-mode icon: stroked folder shape
const FOLDER_MODE_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M2 5a1.5 1.5 0 0 1 1.5-1.5h2.6a1 1 0 0 1 .8.4l.8 1a1 1 0 0 0 .8.4h4A1.5 1.5 0 0 1 14 6.8v4.7A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>
  </svg>`;

// Global-mode icon: stroked globe
const GLOBAL_MODE_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.4" fill="none"/>
    <ellipse cx="8" cy="8" rx="2.5" ry="5.5" stroke="currentColor" stroke-width="1.4" fill="none"/>
    <line x1="2.5" y1="8" x2="13.5" y2="8" stroke="currentColor" stroke-width="1.4"/>
  </svg>`;

function renderViewToggleButton(btn) {
  if (!btn) return;
  const isList = state.viewMode === VIEW_MODES.LIST;
  btn.innerHTML = isList ? GRID_ICON_SVG : LIST_ICON_SVG;
  const label = isList ? 'Switch to grid view' : 'Switch to list view';
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
}

function renderModeToggleButton(btn) {
  if (!btn) return;
  // Folder mode is the resting state; the button shows the OTHER icon so
  // users know what tapping will do.
  const isFolderMode = state.mode === BROWSE_MODES.FOLDER;
  btn.innerHTML = isFolderMode ? GLOBAL_MODE_ICON_SVG : FOLDER_MODE_ICON_SVG;
  const label = isFolderMode ? 'Switch to global view' : 'Switch to folder view';
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
}

const state = {
  search: '',
  filter: clonePreset(),
  selectedIds: new Set(),
  selectedFolderIds: new Set(),  // only meaningful in folder mode
  selectMode: false,
  tags: [],            // tag map id -> tag
  folders: [],         // flat folder list
  folderTree: { byId: new Map(), childrenOf: new Map() },
  conversations: [],
  folderItemCounts: new Map(),  // folderId -> count from full table (not scope-filtered)
  loading: false,
  viewMode: loadViewMode(),
  mode: loadBrowseMode(),
  currentFolderId: loadCurrentFolderId(),
  fabOpen: false,
};

const PRESET_COLORS = [
  '#E8C5C5', '#BFD0DD', '#BFD4C5', '#CFC0D8', '#B8C5D6', '#E8C9B5',
  '#E5DAB8', '#CFC8C0', '#D6C0B8', '#B8D0CC', '#D4BEC5', '#C2D4B8',
];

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
    setupLongPress(card, () => {
      const id = Number(card.dataset.id);
      const kind = card.dataset.kind || 'data';
      if (!state.selectMode) {
        setSelectMode(true);
      }
      // Long press only enters select mode and selects the target item.
      toggleSelect(kind, id, true);
    }, 500);
  });
}

/* ============================================================
   Render
   ============================================================ */
function renderListArea() {
  const filterActive = !isFilterEmpty(state.filter);
  const activeCount = activeFilterCount(state.filter);

  return `
    <section class="data-list-page">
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
                 placeholder="${state.mode === BROWSE_MODES.GLOBAL ? 'Search all data...' : 'Search current folder and subfolders...'}"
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

        <!-- Browse mode toggle: folder <-> global. Same visual weight as the
             filter button, sits directly to its right. -->
        <button class="btn btn-secondary filter-toggle-btn filter-toggle-btn--icon-only mode-toggle-btn"
                id="mode-toggle-btn" type="button"
                aria-label="${state.mode === BROWSE_MODES.FOLDER ? 'Switch to global view' : 'Switch to folder view'}"
                title="${state.mode === BROWSE_MODES.FOLDER ? 'Switch to global view' : 'Switch to folder view'}">
          ${state.mode === BROWSE_MODES.FOLDER ? GLOBAL_MODE_ICON_SVG : FOLDER_MODE_ICON_SVG}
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

      <!-- Breadcrumb (folder mode only) -->
      ${state.mode === BROWSE_MODES.FOLDER ? renderBreadcrumb() : ''}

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
                <button class="batch-dropdown-item" type="button" data-batch-action="duplicate" role="menuitem">Copy</button>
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
  if (state.mode === BROWSE_MODES.FOLDER) {
    return renderFolderViewItems();
  }
  return renderGlobalViewItems();
}

function renderFolderViewItems() {
  const tagMap = new Map(state.tags.map((t) => [t.id, t]));
  const foldersHere = currentLevelFolders();
  const conversationsHere = state.conversations;
  const isRoot = state.currentFolderId == null;
  const empty = foldersHere.length === 0 && conversationsHere.length === 0 && !isRoot;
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
  // Both modes may render the same layout (list vs grid); keep the choice
  // visible at the top level.
  if (state.viewMode === VIEW_MODES.GRID) {
    return renderMasonryGridFolder(foldersHere, conversationsHere, tagMap, isRoot);
  }
  const folderHtml = foldersHere.map((f) => renderFolderCard(f, tagMap)).join('');
  const convHtml = conversationsHere.map((item) => renderListItem(item, tagMap)).join('');
  return folderHtml + convHtml;
}

function renderGlobalViewItems() {
  const tagMap = new Map(state.tags.map((t) => [t.id, t]));
  if (state.conversations.length === 0) {
    return `
      <div class="empty-state">
        <p style="font-size: 17px; margin-bottom: 8px;">No entries yet</p>
        <p style="font-style: normal; color: var(--color-text-tertiary); font-size: 13px;">
          Tap the + button to create your first conversation.
        </p>
      </div>
    `;
  }
  if (state.viewMode === VIEW_MODES.GRID) {
    return renderMasonryGrid(state.conversations, tagMap);
  }
  return state.conversations.map((item) => renderListItem(item, tagMap)).join('');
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
  const bg = softColorFor(folder.color);
  const fg = contrastTextFor(folder.color);
  return `
    <article class="data-list-folder-card ${selected ? 'is-selected' : ''}"
             data-id="${folder.id}" data-kind="folder"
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
        <div class="data-list-folder-card-stripe" style="background:${folder.color};" aria-hidden="true"></div>
        <div class="data-list-folder-card-icon" style="background:${bg};color:${fg};" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
          </svg>
        </div>
        <div class="data-list-folder-card-text">
          <h3 class="data-list-folder-card-title">${escapeHtml(folder.name)}</h3>
          <div class="data-list-folder-card-meta">
            ${childCount > 0 ? `<span>${childCount} subfolder${childCount === 1 ? '' : 's'}</span><span class="data-card-meta-dot" aria-hidden="true">\u00B7</span>` : ''}
            <span>${directCount} item${directCount === 1 ? '' : 's'}</span>
          </div>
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

function renderMasonryGrid(items, tagMap) {
  const columnCount = getColumnCount();
  const columns = distributeToColumns(items, columnCount);
  return columns.map((col) => `
    <div class="masonry-column">
      ${col.items.map((item) => renderListItem(item, tagMap)).join('')}
    </div>
  `).join('');
}

function renderMasonryGridFolder(folders, items, tagMap, _isRoot) {
  const columnCount = getColumnCount();
  const columns = distributeToColumns(folders.concat(items), columnCount);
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

  // Global mode shows the folder label on each card so users know where
  // each entry lives without entering folder mode.
  const showFolderBadge = state.mode === BROWSE_MODES.GLOBAL;
  let folderBadgeHtml = '';
  if (showFolderBadge && item.folderId != null) {
    const folder = state.folderTree.byId.get(item.folderId);
    if (folder) {
      const bg = softColorFor(folder.color);
      const fg = contrastTextFor(folder.color);
      folderBadgeHtml = `
        <span class="data-card-folder-badge" style="background:${bg};color:${fg};" title="${escapeHtml(folder.name)}">
          <span class="data-card-folder-badge-dot" style="background:${folder.color};" aria-hidden="true"></span>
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
    state.conversations = await loadScopedConversations();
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
  if (breadcrumb && state.mode === BROWSE_MODES.FOLDER) {
    breadcrumb.outerHTML = renderBreadcrumb();
  }

  setupLongPressMode();
}

/**
 * Compute the conversation list scoped to the current browse mode and folder
 * position. Centralising this keeps every reload path consistent - search,
 * filter, mode toggle, breadcrumb click all funnel through here.
 */
async function loadScopedConversations() {
  const filter = { ...state.filter };
  // The filter component encodes unfiled as '__null__'; the DB layer accepts
  // that sentinel verbatim. No translation needed at this layer.
  if (state.mode === BROWSE_MODES.GLOBAL) {
    return getConversationsByFilter({
      search: state.search,
      ...filter,
    });
  }
  // Folder mode: show ONLY conversations whose folderId is exactly the
  // current folder. We do NOT recurse into subfolders - subfolders are
  // rendered as folder cards and entered explicitly by clicking them.
  const folderId = state.currentFolderId;
  const scopedIds = new Set([folderId == null ? null : folderId]);
  // Root folder mode still includes unfiled items (folderId === null); the
  // unfiled zone IS the root, so no extra filter needed.
  const all = await getAllConversations();
  const matched = all.filter((item) => {
    const fid = item.folderId || null;
    if (!scopedIds.has(fid)) return false;
    return matchesFilter(item, { ...filter, search: state.search });
  });
  matched.sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    return tb - ta;
  });
  return matched;
}

/**
 * Local copy of the matchesFilter predicate from db.js. We could import it,
 * but keeping a local shallow version here avoids leaking filter semantics
 * into multiple modules and lets us scope by folder id set up-front.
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
  if (Array.isArray(f.folderIds)) {
    if (f.folderIds.length === 0) return false;
    const fid = item.folderId || null;
    const ok = f.folderIds.some((id) => {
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
    if (Array.isArray(state.filter.folderIds)) {
      const validIds = new Set(folders.map((f) => f.id));
      state.filter.folderIds = state.filter.folderIds.filter((id) =>
        id === '__null__' || validIds.has(id)
      );
    }

    state.conversations = await loadScopedConversations();
  } catch (err) {
    console.error('[dataList] refresh failed:', err);
    return;
  }
  const list = document.getElementById('data-list');
  if (list) list.innerHTML = renderListItems();

  // Refresh breadcrumb so newly added subfolders appear in the path chip.
  const oldCrumb = document.querySelector('.data-breadcrumb');
  if (oldCrumb && state.mode === BROWSE_MODES.FOLDER) {
    oldCrumb.outerHTML = renderBreadcrumb();
  }

  setupLongPressMode();

  if (_filterHandle && _filterHandle.isVisible()) {
    _filterHandle.update({ tags: state.tags, folders: state.folders, showFolders: state.mode === BROWSE_MODES.GLOBAL });
  }
}

/* ============================================================
   Event bindings
   ============================================================ */
function bindEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // Guard against duplicate bindings: bindEvents() is called both from the
  // page's mount() and again after the user toggles Folder<->Global mode,
  // and the router keeps the same #page-container around. A naive
  // root.addEventListener would stack one listener per call so the click
  // handler that triggers batch copy / delete / move would run multiple
  // times - that's the source of the "clicking Duplicate copies a folder
  // dozens of times" bug. We mark the root after binding so subsequent
  // calls in this page lifetime are no-ops.
  if (root.dataset.dataListEventsBound === '1') {
    return;
  }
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
      _filterHandle.update({ tags: state.tags, folders: state.folders, showFolders: state.mode === BROWSE_MODES.GLOBAL });
    } else {
      _filterHandle = mountFilterPanel(
        mount,
        state.filter,
        {
          tags: state.tags,
          folders: state.folders,
          // Only show the folder dimension in global mode; in folder mode
          // the user's location already implies the folder.
          showFolders: state.mode === BROWSE_MODES.GLOBAL,
        },
        () => refreshListInPlace(),
      );
    }

    filterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      _filterHandle.toggle();
      const expanded = _filterHandle.isVisible() ? 'true' : 'false';
      filterBtn.setAttribute('aria-expanded', expanded);
    });
  }

  // Mode toggle (Folder <-> Global).
  const modeBtn = root.querySelector('#mode-toggle-btn');
  if (modeBtn) {
    modeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.mode = state.mode === BROWSE_MODES.FOLDER ? BROWSE_MODES.GLOBAL : BROWSE_MODES.FOLDER;
      saveBrowseMode(state.mode);
      // Reset any selection: selection sets only make sense within a mode.
      state.selectedIds.clear();
      state.selectedFolderIds.clear();
      state.selectMode = false;
      // Re-render the entire page area so breadcrumb / search placeholder /
      // list all stay in sync.
      const container = document.getElementById('page-container');
      if (container) {
        container.innerHTML = `
          ${renderListArea()}
          <div class="fab-host" id="fab-host">
            ${renderFab()}
          </div>
        `;
        bindEvents();
        loadScopedConversations().then((convs) => {
          state.conversations = convs;
          const list = document.getElementById('data-list');
          if (list) list.innerHTML = renderListItems();
          setupLongPressMode();
        });
        getConversationFolderCounts().then((counts) => {
          state.folderItemCounts = counts;
          // Re-render folder cards so counts are up to date.
          const list = document.getElementById('data-list');
          if (list) list.innerHTML = renderListItems();
          setupLongPressMode();
        });
      }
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

  // Breadcrumb click
  root.addEventListener('click', (e) => {
    const homeBtn = e.target.closest('[data-action="goto-root"]');
    if (homeBtn) {
      state.currentFolderId = null;
      saveCurrentFolderId(null);
      refreshListInPlace();
      return;
    }
    const crumbBtn = e.target.closest('[data-action="goto-folder"]');
    if (crumbBtn) {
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
      const fid = Number(folderCard.dataset.id);
      state.currentFolderId = fid;
      saveCurrentFolderId(fid);
      refreshListInPlace();
      return;
    }
  });

  // Dismiss the filter popover when clicking anywhere outside the toolbar.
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

  // Responsive masonry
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
      } else if (action === 'duplicate') {
        // Duplicate both conversations and folders as separate sweeps.
        for (const id of folderIds) {
          await duplicateFolderDeep(id);
        }
        for (const id of convIds) {
          await duplicateConversation(id);
        }
      } else if (action === 'delete') {
        let msg;
        if (folderIds.length > 0 && convIds.length > 0) {
          msg = `Delete ${convIds.length} ${convIds.length === 1 ? 'entry' : 'entries'} and ${folderIds.length} folder${folderIds.length === 1 ? '' : 's'} (including everything inside)? This cannot be undone.`;
        } else if (folderIds.length > 0) {
          msg = `Delete ${folderIds.length} folder${folderIds.length === 1 ? '' : 's'} (including everything inside)? This cannot be undone.`;
        } else {
          msg = `Delete ${convIds.length} ${convIds.length === 1 ? 'entry' : 'entries'}? This cannot be undone.`;
        }
        const ok = window.confirm(msg);
        if (!ok) return;
        for (const fid of folderIds) {
          await cascadeDeleteFolder(fid);
        }
        await batchDeleteConversations(convIds);
      } else if (action === 'export-selected') {
        await openExportDialog({ selectedIds: new Set(convIds) });
      } else if (action === 'move') {
        await onBatchMoveClicked(convIds, folderIds);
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

  // Export dropdown toggle
  const exportGroup = document.getElementById('batch-export-group');
  const exportToggleBtn = document.getElementById('export-selected-toggle');
  if (exportGroup && exportToggleBtn) {
    const dropdown = exportGroup.querySelector('.batch-export-dropdown');
    const arrow = exportToggleBtn.querySelector('.batch-export-arrow');
    const closeExportDropdown = () => {
      if (dropdown) dropdown.classList.add('hidden');
      if (arrow) arrow.style.transform = '';
      exportToggleBtn.setAttribute('aria-expanded', 'false');
    };
    exportToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!dropdown) return;
      const willOpen = dropdown.classList.contains('hidden');
      dropdown.classList.toggle('hidden', !willOpen);
      if (arrow) arrow.style.transform = willOpen ? 'rotate(180deg)' : '';
      exportToggleBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#batch-export-group')) closeExportDropdown();
    });
    if (dropdown) {
      dropdown.addEventListener('click', (e) => {
        if (e.target.closest('[data-batch-action]')) closeExportDropdown();
      });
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
      const totalSelectable = state.conversations.length + (state.mode === BROWSE_MODES.FOLDER ? currentLevelFolders().length : 0);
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
  const name = await promptDialog('Name for the new folder', {
    title: 'New folder',
    placeholder: 'e.g. Drafts',
    confirmText: 'Create',
  });
  if (!name || !name.trim()) return;
  try {
    const folder = await addFolder({
      name: name.trim(),
      parentId: state.currentFolderId == null ? null : state.currentFolderId,
      color: PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)],
    });
    // Refresh and drill into the new folder so the user can see it land.
    state.folders = await getAllFolders();
    state.folderTree = await getFolderTree();
    state.currentFolderId = folder.id;
    saveCurrentFolderId(folder.id);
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
  const totalSelectable = state.conversations.length + (state.mode === BROWSE_MODES.FOLDER ? currentLevelFolders().length : 0);
  const totalSelected = state.selectedIds.size + state.selectedFolderIds.size;
  const allSelected = totalSelectable > 0 && totalSelectable === totalSelected;
  btn.textContent = allSelected ? 'Deselect all' : 'Select all';
}

function selectAll(select) {
  if (select) {
    state.conversations.forEach((item) => state.selectedIds.add(item.id));
    if (state.mode === BROWSE_MODES.FOLDER) {
      currentLevelFolders().forEach((f) => state.selectedFolderIds.add(f.id));
    }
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
 * Handle "Move to folder" from the batch action bar. Can move conversations
 * (with optional copy mode in global view) or an entire folder.
 * @param {number[]} convIds  selected conversation ids
 * @param {number[]} folderIds  selected folder ids
 */
async function onBatchMoveClicked(convIds, folderIds) {
  // If exactly one folder is selected (and no conversations), move the folder.
  if (folderIds.length === 1 && convIds.length === 0) {
    const srcId = folderIds[0];
    try {
      const folders = await getAllFolders();
      const tree = await getFolderTree();
      const targetId = await openFolderPickerForMove(folders, tree, srcId);
      if (targetId === undefined) return;
      await moveFolder(srcId, targetId);
      state.folders = await getAllFolders();
      state.folderTree = await getFolderTree();
      await refreshListInPlace();
    } catch (err) {
      console.error('[dataList] batch folder move failed:', err);
      await alertDialog(err && err.message ? err.message : 'Could not move folder.', { title: 'Error' });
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
  const mode = await chooseMoveOrCopy(hasFil, state.mode === BROWSE_MODES.GLOBAL);
  if (!mode) return;

  const targetFolderId = await openFolderPickerForBatch(state.folders, state.folderTree);
  if (targetFolderId === undefined) return;

  try {
    if (mode === 'copy') {
      const newIds = [];
      for (const id of convIds) {
        const created = await duplicateConversation(id);
        newIds.push(created.id);
      }
      await moveConversationsToFolder(newIds, targetFolderId);
    } else {
      await moveConversationsToFolder(convIds, targetFolderId);
    }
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
 * Lightweight inline edit dialog for renaming a folder from the data list.
 */
async function openEditFolderDialogInList(folder) {
  const PRESET_COLORS = [
    '#E8C5C5', '#BFD0DD', '#BFD4C5', '#CFC0D8', '#B8C5D6', '#E8C9B5',
    '#E5DAB8', '#CFC8C0', '#D6C0B8', '#B8D0CC', '#D4BEC5', '#C2D4B8',
  ];
  const name = await promptDialog('New name for this folder', {
    title: 'Rename folder',
    placeholder: folder.name,
    confirmText: 'Save',
  });
  if (!name || !name.trim()) return null;
  const color = PRESET_COLORS[Math.floor(Math.random() * PRESET_COLORS.length)];
  return { name: name.trim(), color };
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
 * - In folder mode the question is suppressed (always move).
 * - In global mode with no item currently filed, the question is suppressed
 *   (always move).
 * Returns 'move' | 'copy' | null.
 */
async function chooseMoveOrCopy(hasFil, isGlobal) {
  if (!isGlobal || !hasFil) return 'move';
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
    state.search = '';
    state.filter = clonePreset();
    state.selectedIds = new Set();
    state.selectedFolderIds = new Set();
    state.selectMode = false;
    state.viewMode = loadViewMode();
    state.mode = loadBrowseMode();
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
      _filterHandle.update({ tags: state.tags, folders: state.folders, showFolders: state.mode === BROWSE_MODES.GLOBAL });
    }
    window.__dataListModule = { refresh: refreshListInPlace };
  },

  refresh: refreshListInPlace,
};
