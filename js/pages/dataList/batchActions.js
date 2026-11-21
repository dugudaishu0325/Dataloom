// js/pages/dataList/batchActions.js - Batch mutations, locking and move flow
//
// All the destructive / mutating operations the batch action bar exposes:
// move (with move-vs-copy prompt), edit-folder, lock toggles, and the
// navigation helper they share so the post-move state is consistent.

import {
  getAllConversations,
  getAllFolders,
  getFolderTree,
  moveFolder,
  copyFolderDeep,
  copyConversation,
  moveConversationsToFolder,
  updateFolder,
  setConversationLocked,
  setFolderLocked,
  buildLockedAncestorSet,
} from '../../services/db.js';
import { openFolderPickerForMultiMove } from '../../components/folderSelector.js';
import { openEditFolderDialog as openEditFolderDialogComponent } from '../../components/folderDialog.js';
import { confirmDialog, alertDialog } from '../../components/dialog.js';
import { isFilterEmpty } from '../../components/filter.js';
import { escapeHtml } from '../../components/layout.js';
import { state } from './state.js';
import { currentLevelFolders, renderListItems } from './render.js';
import { refreshListInPlace } from './loaders.js';
import { setSelectMode } from './selection.js';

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
export function partitionLockedSelection(convIds, folderIds) {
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

export async function toggleLockFolder(folder) {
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

export async function batchSetLocked(convIds, folderIds, locked) {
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

export function clearSelectionAcrossNavigation(reason) {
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
export async function onBatchMoveClicked(convIds, folderIds) {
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
export async function onBatchEditFolder(folderIds) {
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
export function updateEditFolderBtnVisibility() {
  const btn = document.getElementById('edit-folder-btn');
  if (!btn) return;
  const folderIds = Array.from(state.selectedFolderIds);
  const convIds = Array.from(state.selectedIds);
  // Shown only when the selection is exactly one folder. `.hidden` is the
  // shared utility so this matches every other conditional control.
  btn.classList.toggle('hidden', !(folderIds.length === 1 && convIds.length === 0));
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
      <button type="button" class="folder-picker-row" data-pick-folder="${r.folder.id}" style="--picker-indent:${indent + 12}px;">
        <span class="folder-picker-dot" style="--dot-color:${r.folder.color};" aria-hidden="true"></span>
        <span>${escapeHtml(r.folder.name)}</span>
      </button>
    `);
  }
  return rows.join('');
}
