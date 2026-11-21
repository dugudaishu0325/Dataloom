// js/pages/dataList/loaders.js - Data loading and scoped filtering
//
// Every reload path funnels through these functions so the scope rule
// (filter.folders > state.search > state.currentFolderId) stays consistent
// across search input, filter chips, breadcrumb navigation, and batch
// actions.

import {
  getAllConversations,
  getAllTags,
  getAllFolders,
  getFolderTree,
  getConversationFolderCounts,
  buildLockedAncestorSet,
} from '../../services/db.js';
import { state, applyAmbientColor } from './state.js';
import { renderListItems, renderBreadcrumb } from './render.js';
import { setupLongPressMode } from './selection.js';
import { refreshFilterPanelIfOpen } from './events.js';

/* ============================================================
   Data loaders
   ============================================================ */
export async function loadAndRender() {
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
export async function loadScopedConversations(all) {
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

export async function refreshListInPlace() {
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
  refreshFilterPanelIfOpen();
}
