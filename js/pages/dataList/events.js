// js/pages/dataList/events.js - Event wiring and the floating action button
//
// Two classes of listeners live here:
//   1. Root-delegated handlers on #page-container, bound exactly once per
//      page lifetime (the router keeps the container across re-renders, so
//      re-binding would fire every batch action N times).
//   2. Child-node listeners, re-bound on every bindEvents() call because a
//      full re-render replaces those nodes.
// The FAB markup + re-render live here too since only these handlers drive it.

import {
  getAllFolders,
  getFolderTree,
  getAllConversations,
  batchUpdateTrained,
  softDeleteFolder,
  softDeleteConversation,
  copyConversation,
  batchUpdatePinned,
  buildLockedAncestorSet,
} from '../../services/db.js';
import { mountFilterPanel, isFilterEmpty } from '../../components/filter.js';
import { openExportDialog } from '../../components/exportDialog.js';
import { openNewFolderDialog as openNewFolderDialogComponent } from '../../components/folderDialog.js';
import { alertDialog, confirmDialog } from '../../components/dialog.js';
import { state, VIEW_MODES, handlerRefs, saveViewMode, saveCurrentFolderId, saveSort, renderViewToggleButton } from './state.js';
import { t } from '../../i18n.js';
import {
  renderListItems,
  renderSortMenu,
  currentLevelFolders,
  getColumnCount,
} from './render.js';
import { refreshListInPlace } from './loaders.js';
import { setupDragSort } from './dragSort.js';
import {
  setupLongPressMode,
  toggleSelect,
  selectAll,
  setSelectMode,
} from './selection.js';
import {
  partitionLockedSelection,
  toggleLockFolder,
  batchSetLocked,
  clearSelectionAcrossNavigation,
  onBatchMoveClicked,
  onBatchEditFolder,
  updateEditFolderBtnVisibility,
} from './batchActions.js';

/* ============================================================
   Filter panel handle
   ============================================================ */

/** Close the sort menu and reset its button's aria state. */
function closeSortMenu() {
  const mount = document.getElementById('sort-menu-mount');
  if (mount && !mount.classList.contains('hidden')) {
    mount.classList.add('hidden');
    mount.innerHTML = '';
  }
  const btn = document.getElementById('sort-toggle-btn');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

/** Re-render the filter panel's data if it is currently mounted. */
export function refreshFilterPanelIfOpen() {
  const handle = handlerRefs.filterHandle;
  if (handle && handle.isVisible()) {
    handle.update({ tags: state.tags, folders: state.folders });
  }
}

/* ============================================================
   Event bindings
   ============================================================ */
export function bindEvents() {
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
          btn.setAttribute('aria-label', t('dataList.clearSearch'));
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
    if (handlerRefs.filterHandle) {
      handlerRefs.filterHandle.update({ tags: state.tags, folders: state.folders });
    } else {
      handlerRefs.filterHandle = mountFilterPanel(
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
      closeSortMenu();
      handlerRefs.filterHandle.toggle();
      const expanded = handlerRefs.filterHandle.isVisible() ? 'true' : 'false';
      filterBtn.setAttribute('aria-expanded', expanded);
    });
  }

  // Sort toggle + option menu
  const sortBtn = root.querySelector('#sort-toggle-btn');
  const sortMount = root.querySelector('#sort-menu-mount');
  if (sortBtn && sortMount) {
    sortBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = sortMount.classList.contains('hidden');
      if (willOpen) {
        if (handlerRefs.filterHandle && handlerRefs.filterHandle.isVisible()) {
          handlerRefs.filterHandle.hide();
          const fb = document.getElementById('filter-toggle-btn');
          if (fb) fb.setAttribute('aria-expanded', 'false');
        }
        sortMount.innerHTML = renderSortMenu();
        sortMount.classList.remove('hidden');
      } else {
        closeSortMenu();
      }
      sortBtn.setAttribute('aria-expanded', String(willOpen));
    });

    sortMount.addEventListener('click', (e) => {
      const opt = e.target.closest('[data-action="set-sort"]');
      if (!opt) return;
      e.stopPropagation();
      const group = opt.dataset.sortGroup;
      const value = opt.dataset.sortValue;
      state.sort = { ...state.sort, [group]: value };
      saveSort(state.sort);
      sortMount.innerHTML = renderSortMenu();
      refreshListInPlace();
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
      // The drag handle is a gesture surface, not a selection target.
      if (e.target.closest('[data-action="drag-handle"]')) {
        e.stopPropagation();
        return;
      }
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
          const actionLabel = action === 'delete'
            ? t('dataList.actionDelete')
            : (action === 'move' ? t('dataList.actionMove') : t('dataList.actionCopy'));
          await alertDialog(
            t('dataList.cannotActOnLocked', { action: actionLabel, names: partition.blockedNames.join(', ') }),
            { title: t('dataList.itemsLockedTitle') }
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
            msg = t('dataList.moveEntriesAndFolders', { entries: convIds.length, folders: folderIds.length });
          } else if (folderIds.length > 0) {
            msg = t('dataList.moveFolders', { folders: folderIds.length });
          } else {
            msg = t('dataList.moveEntries', { entries: convIds.length });
          }
          const ok = await confirmDialog(msg, {
            title: t('dataList.moveToTrashTitle'),
            confirmText: t('dataList.moveToTrashConfirm'),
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
            t('dataList.pinnedMessage', { total, convCount, folderCount }),
            { title: t('dataList.pinnedTitle') }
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
            t('dataList.unpinnedMessage', { total, convCount, folderCount }),
            { title: t('dataList.unpinnedTitle') }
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
        window.alert(t('dataList.operationFailed'));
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
  if (handlerRefs.filterOutsideClick) document.removeEventListener('mousedown', handlerRefs.filterOutsideClick, true);
  if (handlerRefs.filterEscape) document.removeEventListener('keydown', handlerRefs.filterEscape);
  handlerRefs.filterOutsideClick = (e) => {
    if (e.target.closest('#sort-menu-mount') || e.target.closest('#sort-toggle-btn')) return;
    if (!handlerRefs.filterHandle || !handlerRefs.filterHandle.isVisible()) return;
    if (e.target.closest('.data-toolbar')) return;
    handlerRefs.filterHandle.hide();
    const btn = document.getElementById('filter-toggle-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  };
  handlerRefs.filterEscape = (e) => {
    if (e.key !== 'Escape') return;
    if (handlerRefs.filterHandle && handlerRefs.filterHandle.isVisible()) {
      handlerRefs.filterHandle.hide();
      const btn = document.getElementById('filter-toggle-btn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
  };
  document.addEventListener('mousedown', handlerRefs.filterOutsideClick, true);
  document.addEventListener('keydown', handlerRefs.filterEscape);

  // Sort menu dismissal: same document-level pattern, separate refs so a
  // re-entry into bindEvents() replaces rather than stacks handlers.
  if (handlerRefs.sortOutsideClick) document.removeEventListener('mousedown', handlerRefs.sortOutsideClick, true);
  if (handlerRefs.sortEscape) document.removeEventListener('keydown', handlerRefs.sortEscape);
  handlerRefs.sortOutsideClick = (e) => {
    const mount = document.getElementById('sort-menu-mount');
    if (!mount || mount.classList.contains('hidden')) return;
    if (e.target.closest('#sort-menu-mount') || e.target.closest('#sort-toggle-btn')) return;
    closeSortMenu();
  };
  handlerRefs.sortEscape = (e) => {
    if (e.key === 'Escape') closeSortMenu();
  };
  document.addEventListener('mousedown', handlerRefs.sortOutsideClick, true);
  document.addEventListener('keydown', handlerRefs.sortEscape);

  // Export dropdown toggle
  const exportGroup = document.getElementById('batch-export-group');
  const exportToggleBtn = document.getElementById('export-selected-toggle');
  if (exportGroup && exportToggleBtn) {
    const dropdown = exportGroup.querySelector('.batch-export-dropdown');
    const arrow = exportToggleBtn.querySelector('.batch-export-arrow');
    const closeExportDropdown = () => {
      if (handlerRefs.exportDropdown) handlerRefs.exportDropdown.classList.add('hidden');
      if (handlerRefs.exportArrow) handlerRefs.exportArrow.classList.remove('is-open');
      if (handlerRefs.exportToggleBtn) handlerRefs.exportToggleBtn.setAttribute('aria-expanded', 'false');
    };
    handlerRefs.exportDropdown = dropdown;
    handlerRefs.exportArrow = arrow;
    handlerRefs.exportToggleBtn = exportToggleBtn;
    // Detach previous handlers (if any) so we don't stack duplicates on re-entry.
    if (handlerRefs.exportToggleClick) exportToggleBtn.removeEventListener('click', handlerRefs.exportToggleClick);
    handlerRefs.exportToggleClick = (e) => {
      e.stopPropagation();
      if (!dropdown) return;
      const willOpen = dropdown.classList.contains('hidden');
      dropdown.classList.toggle('hidden', !willOpen);
      if (arrow) arrow.classList.toggle('is-open', willOpen);
      exportToggleBtn.setAttribute('aria-expanded', String(willOpen));
    };
    exportToggleBtn.addEventListener('click', handlerRefs.exportToggleClick);
    if (handlerRefs.exportDropdownOutsideClick) document.removeEventListener('click', handlerRefs.exportDropdownOutsideClick);
    handlerRefs.exportDropdownOutsideClick = (e) => {
      if (!e.target.closest('#batch-export-group')) closeExportDropdown();
    };
    document.addEventListener('click', handlerRefs.exportDropdownOutsideClick);
    if (dropdown) {
      if (handlerRefs.exportDropdownItemClick) dropdown.removeEventListener('click', handlerRefs.exportDropdownItemClick);
      handlerRefs.exportDropdownItemClick = (e) => {
        if (e.target.closest('[data-batch-action]')) closeExportDropdown();
      };
      dropdown.addEventListener('click', handlerRefs.exportDropdownItemClick);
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
  if (handlerRefs.fabOutsideClick) document.removeEventListener('click', handlerRefs.fabOutsideClick);
  handlerRefs.fabOutsideClick = (e) => {
    if (!state.fabOpen) return;
    if (e.target.closest('#fab-host')) return;
    state.fabOpen = false;
    rerenderFab();
  };
  document.addEventListener('click', handlerRefs.fabOutsideClick);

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
        window.alert(t('dataList.selectAtLeastOne'));
        return;
      }
      await openExportDialog({ selectedIds: new Set(convIds) });
    });
  }

  setupLongPressMode();
  // Drag-to-reorder (edit mode, list view, no search/filter). The container
  // survives innerHTML re-renders, so setupDragSort() guards itself against
  // double-binding; refresh is injected so the module never imports loaders.
  setupDragSort({ refresh: refreshListInPlace });
}

/* ============================================================
   FAB (expanded menu)
   ============================================================ */
export function renderFab() {
  return `
    <button class="fab" id="fab-add" type="button" aria-label="${t('dataList.createNew')}" aria-haspopup="true" aria-expanded="${state.fabOpen ? 'true' : 'false'}">
      <span class="fab-icon" aria-hidden="true">+</span>
    </button>
    <div class="fab-expand ${state.fabOpen ? 'is-open' : ''}" role="menu" aria-label="${t('dataList.create')}">
      <button type="button" class="fab-expand-item" data-fab-action="new-folder" role="menuitem">
        <span class="fab-expand-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
            <line x1="12" y1="11" x2="12" y2="15"/>
            <line x1="10" y1="13" x2="14" y2="13"/>
          </svg>
        </span>
        <span>${t('dataList.newFolder')}</span>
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
        <span>${t('dataList.newData')}</span>
      </button>
    </div>
  `;
}

export function rerenderFab() {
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

export async function onFabNewFolder() {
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
    await alertDialog(t('dataList.createFolderFailed'), { title: t('common.error') });
  }
}

