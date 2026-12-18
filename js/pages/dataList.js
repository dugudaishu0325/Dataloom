// js/pages/dataList.js - Data list page (home)
//
// Route shell only. The page itself is split by responsibility under
// js/pages/dataList/:
//
//   state.js        page state, view-mode persistence, ambient folder tint
//   loaders.js      data loading + the scope rule that picks conversations
//   render.js       markup for the toolbar, breadcrumb, cards and masonry
//   selection.js    multi-select, select-all and the long-press gesture
//   batchActions.js move / copy / edit-folder / lock batch operations
//   events.js       listener wiring and the floating action button
//
// Scope model (priority, highest first), implemented in loaders.js:
//   1. filter.folders (chips in the filter panel) - explicit user override
//   2. state.search - global across the whole app
//   3. state.currentFolderId - root shows unfiled; folder X shows X's direct children

import { clonePreset } from '../components/filter.js';
import { t } from '../i18n.js';
import {
  state,
  handlerRefs,
  loadViewMode,
  loadCurrentFolderId,
  clearAmbientColor,
  applyAmbientColor,
  saveViewMode,
  saveSort,
  renderViewToggleButton,
  VIEW_MODES,
} from './dataList/state.js';
import { loadAndRender, refreshListInPlace } from './dataList/loaders.js';
import { renderListArea } from './dataList/render.js';
import { bindEvents, renderFab, refreshFilterPanelIfOpen } from './dataList/events.js';

export default {
  titleKey: 'app.brand',
  header: { title: t('app.brand'), showBack: false },

  async render() {
    clearAmbientColor(); // reset before returning so other pages start clean
    state.search = '';
    state.filter = clonePreset();
    state.selectedIds = new Set();
    state.selectedFolderIds = new Set();
    state.selectMode = false;
    state.viewMode = loadViewMode();
    state.currentFolderId = loadCurrentFolderId();
    handlerRefs.filterHandle = null;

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
    refreshFilterPanelIfOpen();
    applyAmbientColor(); // set tint after data + folder tree are loaded
    window.__dataListModule = {
      refresh: refreshListInPlace,
      snapshotState,
      restoreState,
    };
  },

  refresh: refreshListInPlace,
};

/* ============================================================
   State snapshot / restore (language switch re-render)
   ============================================================ */

/**
 * Capture the user-visible browsing state that render() resets. The
 * language switch re-runs the route, then restores this so search text,
 * filters, folder and view mode survive the re-render.
 */
export function snapshotState() {
  return {
    search: state.search,
    filter: JSON.parse(JSON.stringify(state.filter)),
    currentFolderId: state.currentFolderId,
    viewMode: state.viewMode,
    sort: { ...state.sort },
  };
}

/**
 * Re-apply a snapshot taken before a re-render and refresh the list.
 * Folder / sort / view-mode persistence keys are written back too, so the
 * restored state matches what the next natural navigation would load.
 */
export async function restoreState(snap) {
  if (!snap) return;
  state.search = snap.search || '';
  if (snap.filter) state.filter = snap.filter;
  state.currentFolderId = snap.currentFolderId == null ? null : snap.currentFolderId;
  if (snap.viewMode) {
    state.viewMode = snap.viewMode;
    saveViewMode(state.viewMode);
  }
  if (snap.sort) {
    state.sort = snap.sort;
    saveSort(state.sort);
  }
  const searchInput = document.getElementById('data-search-input');
  if (searchInput) searchInput.value = state.search;
  const list = document.getElementById('data-list');
  if (list) list.classList.toggle('data-list--grid', state.viewMode === VIEW_MODES.GRID);
  const viewBtn = document.getElementById('view-toggle-btn');
  if (viewBtn) renderViewToggleButton(viewBtn);
  await refreshListInPlace();
  applyAmbientColor();
  if (snap.scrollY != null) {
    try { window.scrollTo(0, snap.scrollY); } catch (_) { /* no-op */ }
  }
}
