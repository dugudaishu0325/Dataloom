// js/pages/dataList/state.js - Page state, view-mode persistence, ambient tint
//
// Module-scoped memory shared by the dataList submodules: the page state
// object, the localStorage-backed view mode and current folder, the view
// toggle icons, the ambient folder tint, and the document-level handler
// references that events.js re-binds on every mount without stacking.

import { clonePreset, isFilterEmpty } from '../../components/filter.js';
import { softColorFor } from '../../services/palette.js';
import { t } from '../../i18n.js';

// ---------- Document-level handler refs ----------
// Kept here rather than in events.js so a re-entry into bindEvents() can
// remove the previous listener before adding a new one.
export const handlerRefs = {
  filterOutsideClick: null,
  filterEscape: null,
  filterHandle: null,          // handle returned by mountFilterPanel
  fabOutsideClick: null,
  exportDropdownOutsideClick: null,
  exportDropdownItemClick: null,
  exportToggleClick: null,
  exportDropdown: null,        // current dropdown element (for close fn)
  exportArrow: null,           // current arrow element (for close fn)
  exportToggleBtn: null,       // current toggle button element (for aria updates)
  sortOutsideClick: null,
  sortEscape: null,
  dragEscape: null,
};

// ---------- View mode (List / Grid) ----------
const STORAGE_KEY = 'dataloom_view_mode';
export const VIEW_MODES = { LIST: 'list', GRID: 'grid' };

// Folder-id persistence: remembers which folder the user was browsing
// so they land back on the same level after a navigation away and back.
const CURRENT_FOLDER_KEY = 'dataloom_current_folder_id';

export function loadCurrentFolderId() {
  try {
    const raw = localStorage.getItem(CURRENT_FOLDER_KEY);
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch (_) { return null; }
}

export function saveCurrentFolderId(id) {
  try {
    if (id == null) localStorage.removeItem(CURRENT_FOLDER_KEY);
    else localStorage.setItem(CURRENT_FOLDER_KEY, String(id));
  } catch (_) {}
}

export function loadViewMode() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === VIEW_MODES.GRID ? VIEW_MODES.GRID : VIEW_MODES.LIST;
  } catch (_) {
    return VIEW_MODES.LIST;
  }
}

export function saveViewMode(mode) {
  try { localStorage.setItem(STORAGE_KEY, mode); } catch (_) { /* ignore */ }
}

// ---------- Sort (field + direction) ----------
// Persisted like the view mode so the user's list order survives a
// navigation away and back. Default keeps the historical behaviour:
// newest first.
const SORT_STORAGE_KEY = 'dataloom_sort';
export const SORT_FIELDS = { DATE: 'date', NAME: 'name', MANUAL: 'manual' };
export const SORT_DIRECTIONS = { ASC: 'asc', DESC: 'desc' };
export const DEFAULT_SORT = { field: SORT_FIELDS.DATE, direction: SORT_DIRECTIONS.DESC };

function isValidSort(s) {
  return !!s
    && (s.field === SORT_FIELDS.DATE || s.field === SORT_FIELDS.NAME || s.field === SORT_FIELDS.MANUAL)
    && (s.direction === SORT_DIRECTIONS.ASC || s.direction === SORT_DIRECTIONS.DESC);
}

export function loadSort() {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SORT };
    const parsed = JSON.parse(raw);
    return isValidSort(parsed) ? parsed : { ...DEFAULT_SORT };
  } catch (_) {
    return { ...DEFAULT_SORT };
  }
}

export function saveSort(sort) {
  try { localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sort)); } catch (_) { /* ignore */ }
}

// Single comparator shared by conversations and folders. Pinned items
// always float first within their own group; the selected field and
// direction break ties. Folders-vs-data ordering is handled by the
// callers (folders are rendered in a separate pass before data), so this
// comparator never needs to know about item kind.
export function compareBySort(a, b, sort) {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  const s = sort || DEFAULT_SORT;
  const dir = s.direction === SORT_DIRECTIONS.ASC ? 1 : -1;
  if (s.field === SORT_FIELDS.MANUAL) {
    // Conversations carry `manualOrder`; folders reuse their existing
    // `order`. Missing values sort last so new/legacy records don't jump
    // ahead of a curated order. Manual order is always ascending - the
    // direction control is hidden for this field - because the user sets
    // the order by dragging, not by flipping a comparator.
    const ao = typeof a.manualOrder === 'number' ? a.manualOrder
      : (typeof a.order === 'number' ? a.order : Number.MAX_SAFE_INTEGER);
    const bo = typeof b.manualOrder === 'number' ? b.manualOrder
      : (typeof b.order === 'number' ? b.order : Number.MAX_SAFE_INTEGER);
    if (ao !== bo) return ao - bo;
    return (a.id || 0) - (b.id || 0);
  }
  if (s.field === SORT_FIELDS.NAME) {
    const an = (a.name != null ? a.name : a.title) || '';
    const bn = (b.name != null ? b.name : b.title) || '';
    const cmp = String(an).localeCompare(String(bn), undefined, { sensitivity: 'base' });
    if (cmp !== 0) return cmp * dir;
    return (a.id || 0) - (b.id || 0);
  }
  const ta = new Date(a.createdAt || 0).getTime();
  const tb = new Date(b.createdAt || 0).getTime();
  if (ta !== tb) return (ta - tb) * dir;
  return (a.id || 0) - (b.id || 0);
}

// 当前是 Grid 模式 → 提示「切到列表」→ 显示 List 图标（三横线）
export const GRID_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <rect x="2" y="2" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
    <rect x="9" y="2" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
    <rect x="2" y="9" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
    <rect x="9" y="9" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.5"/>
  </svg>`;

export const LIST_ICON_SVG = `
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <line x1="2" y1="4" x2="14" y2="4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    <line x1="2" y1="12" x2="14" y2="12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  </svg>`;

export function renderViewToggleButton(btn) {
  if (!btn) return;
  const isList = state.viewMode === VIEW_MODES.LIST;
  btn.innerHTML = isList ? GRID_ICON_SVG : LIST_ICON_SVG;
  const label = isList ? t('dataList.switchToGrid') : t('dataList.switchToList');
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
}

export const state = {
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
  sort: loadSort(),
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
export function isShowingSource() {
  const hasSearch = !!state.search && state.search.trim() !== '';
  const filterActive = !isFilterEmpty(state.filter);
  return hasSearch || filterActive;
}

// Drag-to-reorder is only meaningful when the visible list is exactly one
// sibling scope in a stable, linear layout: list view (grid mode is a
// height-balanced masonry, not a single order), edit mode (the handles live
// there), and no search/filter (results can span folders and pinned items
// float, so a drop index would not map onto one persisted scope).
export function isManualReorderAvailable() {
  return state.selectMode
    && state.viewMode === VIEW_MODES.LIST
    && !isShowingSource();
}

/* ============================================================
   Folder ambient color
   ============================================================ */

// Apply the current folder's "ambient" tint to <body> via the
// --app-ambient CSS variable, so the whole #app (including header)
// softly carries the folder's color. Cleared at root or while
// searching, so the page falls back to the default cream.
// The CSS side of this contract lives in css/base.css: #app and
// .app-header read --app-ambient directly, so the tint applies to
// the whole shell.
//
// The is-ambient-tinted class is the second half of the same contract:
// it tells the data cards that a folder tint is active, so their shadow
// transition can ride the same 500ms curve as the page surface. Both
// channels are written here so they can never disagree.
export function applyAmbientColor() {
  if (typeof document === 'undefined') return;
  const body = document.body;
  if (!body) return;
  // Clear first so a transition away from a previous color still runs.
  body.style.removeProperty('--app-ambient');
  body.classList.remove('is-ambient-tinted');

  const searching = !!state.search && state.search.trim() !== '';
  if (searching || state.currentFolderId == null) return;
  const folder = state.folderTree.byId.get(state.currentFolderId);
  if (!folder || !folder.color) return;
  const ambient = softColorFor(folder.color);
  if (!ambient) return;
  body.style.setProperty('--app-ambient', ambient);
  body.classList.add('is-ambient-tinted');
}

// Clear the ambient tint when leaving the data page, so other pages
// (detail, settings, etc.) start with the default cream surface.
export function clearAmbientColor() {
  if (typeof document === 'undefined') return;
  if (!document.body) return;
  document.body.style.removeProperty('--app-ambient');
  document.body.classList.remove('is-ambient-tinted');
}
