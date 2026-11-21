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
import {
  state,
  handlerRefs,
  loadViewMode,
  loadCurrentFolderId,
  clearAmbientColor,
  applyAmbientColor,
} from './dataList/state.js';
import { loadAndRender, refreshListInPlace } from './dataList/loaders.js';
import { renderListArea } from './dataList/render.js';
import { bindEvents, renderFab, refreshFilterPanelIfOpen } from './dataList/events.js';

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
    window.__dataListModule = { refresh: refreshListInPlace };
  },

  refresh: refreshListInPlace,
};
