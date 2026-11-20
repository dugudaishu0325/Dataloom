// js/components/dragSession.js - Multi-drag move session controller
//
// Single source of truth for the "long-press to lift + drag across folders
// + drop on a folder" interaction. The page (dataList.js) hands us the
// selected payload and three callbacks (lift, restore, navigate); we
// own pointermove/up, hit-testing, breadcrumb drill, the drag ghost, and
// the final commit/cancel decision.
//
// Why a separate module?
//   - hit-testing, drill scheduling, and the "self-subtree block" rule
//     all live in ONE place; the page just reacts to onCommit/onCancel.
//   - The ghost, drill timer, and pointer listeners are torn down in a
//     single `cancel()` so we can never leak them across route changes.

import {
  moveFoldersToFolder,
  moveConversationsToFolder,
  getFolderTree,
  isFolderDescendantOf,
  getFolder,
  buildLockedAncestorSet,
} from '../services/db.js';
import { collectDescendantIds } from '../services/db.js';
import { createDragGhost } from './dragGhost.js';
import { openMoveConfirmDialog } from './moveConfirmDialog.js';
import { alertDialog } from './dialog.js';

const DRILL_DELAY_MS = 500;
const DRAG_MOVE_THRESHOLD_PX = 6;

// The session is module-singleton. Only one drag can be active at a time
// (a second pointerdown would just be ignored). Holding the instance on
// window.__dragSession lets a freshly mounted page re-attach hover
// detection after the session navigated it across folders.
let _session = null;

function clearHighlightClasses() {
  document.querySelectorAll(
    '.is-drag-target, .is-drag-blocked'
  ).forEach((el) => {
    el.classList.remove('is-drag-target', 'is-drag-blocked');
  });
}

/**
 * @param {object} opts
 * @param {{kind:'folder'|'data', id:number}} opts.liftedFrom   which card initiated the lift (for ghost sample)
 * @param {{folderIds:number[], convIds:number[]}} opts.payload
 * @param {() => object} opts.getSample                       returns { sampleKind, sampleFolder, sampleData } for the ghost
 * @param {(payload:object) => void} opts.onSourceLifted      mark source cards as .is-lifted
 * @param {(payload:object) => void} opts.onSourceRestored    undo .is-lifted
 * @param {(route:string, params:object) => Promise<void>} opts.navigateTo
 * @param {() => object} opts.getFolders                      returns { folders, tree } — called fresh after every navigation
 * @param {() => number|null} opts.getCurrentFolderId        current folder level (null = root)
 * @param {(result:object) => Promise<void>|void} [opts.onCommit]
 * @param {() => void} [opts.onCancel]
 */
export function startDragSession(opts) {
  if (_session) {
    // Defensive: a second lift while one is in flight is ignored.
    _session.cancel();
  }
  _session = createSession(opts);
  _session.start();
  return _session;
}

export function getActiveDragSession() {
  return _session;
}

/**
 * Lock guard for the drag commit step. Returns null when the payload is
 * safe to move, or { names: string[] } when at least one folder or
 * conversation is "effectively locked" (self-locked OR descendant of a
 * locked ancestor folder). The names list is suitable for an alertDialog
 * message.
 *
 * Pure-ish: it calls getFolders() (the session's existing callback) for
 * the folder tree and reads all conversations via the imported db helper
 * so we can run buildLockedAncestorSet. Both reads happen exactly once
 * per commit; that's already the cost of writing the move, so an extra
 * read here is cheap and keeps the rule single-sourced.
 */
async function getLockBlockingReason(payload, getFolders) {
  const folderIds = Array.isArray(payload.folderIds) ? payload.folderIds : [];
  const convIds = Array.isArray(payload.convIds) ? payload.convIds : [];
  if (folderIds.length === 0 && convIds.length === 0) return null;
  // Pull fresh folder + conversation data so we don't trust stale
  // closures (the user may have toggled a lock during the drag).
  const [{ folders }, conversations] = await Promise.all([
    Promise.resolve(getFolders()),
    import('../services/db.js').then((m) => m.getAllConversations()),
  ]);
  const { lockedFolderIds, lockedConvIds } = buildLockedAncestorSet(conversations, folders);
  const blocked = [];
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const convById = new Map(conversations.map((c) => [c.id, c]));
  for (const id of folderIds) {
    if (lockedFolderIds.has(Number(id))) {
      const f = folderById.get(Number(id));
      blocked.push(f ? `"${f.name}"` : `folder #${id}`);
    }
  }
  for (const id of convIds) {
    if (lockedConvIds.has(Number(id))) {
      const c = convById.get(Number(id));
      blocked.push(c ? `"${c.title || 'Untitled'}"` : `item #${id}`);
    }
  }
  if (blocked.length === 0) return null;
  return { names: blocked };
}

function createSession(opts) {
  const {
    liftedFrom,
    payload,
    getSample,
    onSourceLifted,
    onSourceRestored,
    navigateTo,
    getFolders,
    getCurrentFolderId,
    onCommit,
    onCancel,
  } = opts;

  let active = false;
  let pointer = { x: 0, y: 0 };
  let pointerDown = null; // { x, y, t }
  let hoveredId = null; // folder id currently under the pointer (target)
  let drillTimer = null;
  // Track the last folder we drilled INTO so holding the pointer steady
  // on a freshly-rebuilt breadcrumb doesn't keep firing the drill timer.
  let lastDrilledFolderId = null;
  let ghost = null;
  // Excluded set: ids of every folder in payload + their descendants.
  // Built lazily on first getFolders() call so we have a tree to walk.
  let excludedSet = null;
  let prevBodyUserSelect = '';
  let prevDocCursor = '';

  // ---- helpers ----

  function buildExcludedSet(tree) {
    const set = new Set();
    for (const fid of payload.folderIds) {
      if (fid == null) continue;
      for (const id of collectDescendantIds(tree, Number(fid))) {
        set.add(Number(id));
      }
    }
    return set;
  }

  function ensureExcludedSet() {
    if (excludedSet) return excludedSet;
    const { tree } = getFolders();
    excludedSet = buildExcludedSet(tree);
    return excludedSet;
  }

  function isBlocked(folderId) {
    if (folderId == null) return false;
    const set = ensureExcludedSet();
    return set.has(Number(folderId));
  }

  function applyHoverHighlight() {
    clearHighlightClasses();
    if (hoveredId == null) return;
    // breadcrumb chip first
    const crumb = document.querySelector(
      `.data-breadcrumb-item[data-action="goto-folder"][data-folder-id="${hoveredId}"]`
    );
    if (crumb) {
      crumb.classList.add(isBlocked(hoveredId) ? 'is-drag-blocked' : 'is-drag-target');
    }
    // current-level folder card
    const card = document.querySelector(
      `.data-list-folder-card[data-id="${hoveredId}"]`
    );
    if (card) {
      card.classList.add(isBlocked(hoveredId) ? 'is-drag-blocked' : 'is-drag-target');
    }
  }

  function detectHoverTarget() {
    // elementsFromPoint lets us skip the ghost (which is pointer-events:none)
    // and find the deepest target under the cursor.
    const stack = typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(pointer.x, pointer.y)
      : [];
    for (const el of stack) {
      // 1. folder card on the current page
      const card = el.closest && el.closest('.data-list-folder-card[data-id]');
      if (card) {
        const id = Number(card.dataset.id);
        if (Number.isFinite(id)) return id;
      }
      // 2. breadcrumb chip (skip the Home chip — Home is root, root is a
      //    valid drop target via a separate code path: lift the active
      //    session to root by committing with target=null; we currently
      //    only honor folder-to-folder commits, so the Home chip is
      //    ignored here).
      const crumb = el.closest && el.closest('.data-breadcrumb-item[data-action="goto-folder"][data-folder-id]');
      if (crumb) {
        const id = Number(crumb.dataset.folderId);
        if (Number.isFinite(id)) return id;
      }
    }
    return null;
  }

  function clearDrillTimer() {
    if (drillTimer) {
      clearTimeout(drillTimer);
      drillTimer = null;
    }
  }

  function maybeScheduleDrill() {
    clearDrillTimer();
    if (hoveredId == null) return;
    if (isBlocked(hoveredId)) return;
    const current = getCurrentFolderId();
    // Already in the hovered folder? Nothing to drill into.
    if (current != null && Number(current) === Number(hoveredId)) return;
    // Don't re-schedule if we already drilled into this folder during
    // the current session — otherwise holding the pointer steady on the
    // breadcrumb after a navigation would fire the drill timer every
    // 500ms and bounce us back to the same destination.
    if (lastDrilledFolderId != null && Number(lastDrilledFolderId) === Number(hoveredId)) return;
    drillTimer = setTimeout(() => {
      drillTimer = null;
      if (!active) return;
      if (hoveredId == null) return;
      if (isBlocked(hoveredId)) return;
      lastDrilledFolderId = Number(hoveredId);
      navigateTo('dataList', { folderId: Number(hoveredId) });
    }, DRILL_DELAY_MS);
  }

  function onPointerMove(e) {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    if (ghost) ghost.update(pointer.x, pointer.y);

    // Lift threshold: we don't want to start tracking hover until the
    // user has actually moved the pointer a bit. Until then, treat the
    // press as a single drag origin.
    if (pointerDown) {
      const dx = pointer.x - pointerDown.x;
      const dy = pointer.y - pointerDown.y;
      if ((dx * dx + dy * dy) < (DRAG_MOVE_THRESHOLD_PX * DRAG_MOVE_THRESHOLD_PX)) {
        return;
      }
      pointerDown = null;
    }

    const next = detectHoverTarget();
    if (next !== hoveredId) {
      hoveredId = next;
      applyHoverHighlight();
    }
    maybeScheduleDrill();
    if (ghost) ghost.setBlocked(hoveredId != null && isBlocked(hoveredId));
  }

  async function commit() {
    if (!active) return;
    if (hoveredId == null) {
      // No valid drop target → behave like cancel.
      cancel();
      return;
    }
    if (isBlocked(hoveredId)) {
      // User dropped on a blocked target — silently revert (no commit
      // dialog: the visual block is the warning). DragSession ends.
      cancel();
      return;
    }
    // Lock guard (v6): refuse the move if any selected folder is itself
    // locked, or any selected conversation is locked (self or via a
    // locked ancestor folder). The user has to unlock the source first;
    // we don't auto-unlock anything because a long-press into a drag is
    // an explicit "I want to move this" gesture, not a lock toggle.
    const lockBlock = await getLockBlockingReason(payload, getFolders);
    if (lockBlock) {
      cancel();
      await alertDialog(
        `Cannot move locked items: ${lockBlock.names.join(', ')}. Unlock them first.`,
        { title: 'Items are locked' }
      );
      return;
    }
    // Defensive: re-check conflicts before writing. This catches the
    // case where the folder tree mutated mid-drag (e.g. someone else
    // deleted a folder).
    const { tree, folders } = getFolders();
    const conflictingNames = [];
    const safeFolderIds = [];
    for (const fid of payload.folderIds) {
      if (isFolderDescendantOf(tree, Number(fid), Number(hoveredId))) {
        const f = folders.find((x) => x.id === Number(fid));
        conflictingNames.push(f ? f.name : `#${fid}`);
      } else {
        safeFolderIds.push(fid);
      }
    }
    let folderIdsToMove = safeFolderIds;
    if (conflictingNames.length > 0) {
      const choice = await openMoveConfirmDialog({
        folderNames: conflictingNames,
        dataCount: payload.convIds.length,
      });
      if (choice !== 'skip') {
        cancel();
        return;
      }
    }

    // Capture original parents BEFORE writing, so we can either roll
    // back if commits fail or surface a quick summary on success.
    const originalParents = new Map();
    for (const fid of payload.folderIds) {
      const f = folders.find((x) => x.id === Number(fid));
      originalParents.set(Number(fid), f ? f.parentId : null);
    }
    const folderResults = folderIdsToMove.length
      ? await moveFoldersToFolder(folderIdsToMove, Number(hoveredId))
      : { moved: 0, failures: [], conflicting: [] };
    const convResults = payload.convIds.length
      ? await moveConversationsToFolder(payload.convIds, Number(hoveredId))
      : 0;

    // Tear down UI now; the dataList mount() will re-render.
    teardown();
    if (typeof onCommit === 'function') {
      await onCommit({
        targetFolderId: Number(hoveredId),
        foldersMoved: folderResults.moved,
        foldersSkipped: conflictingNames.length,
        folderFailures: folderResults.failures,
        convsMoved: convResults,
      });
    }
  }

  function cancel() {
    if (!active) return;
    teardown();
    if (typeof onCancel === 'function') onCancel();
  }

  function teardown() {
    active = false;
    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('pointercancel', onPointerCancel, true);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('blur', onWindowBlur);
    clearDrillTimer();
    clearHighlightClasses();
    if (ghost) {
      ghost.destroy();
      ghost = null;
    }
    document.body.style.userSelect = prevBodyUserSelect;
    document.documentElement.style.cursor = prevDocCursor;
    if (_session && _session.__token === token) _session = null;
  }

  function onPointerUp() {
    if (!active) return;
    commit();
  }
  function onPointerCancel() {
    if (!active) return;
    cancel();
  }
  function onKeyDown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  }
  function onWindowBlur() {
    if (active) cancel();
  }

  // Stable identity for the teardown-time session check.
  const token = {};

  function start() {
    active = true;
    pointerDown = pointer;
    const sample = (typeof getSample === 'function' ? getSample() : null) || {};
    ghost = createDragGhost({
      sampleKind: sample.sampleKind || (liftedFrom && liftedFrom.kind) || 'data',
      sampleFolder: sample.sampleFolder,
      sampleData: sample.sampleData,
      totalCount: payload.folderIds.length + payload.convIds.length,
    });
    ghost.mount(pointer.x, pointer.y);
    if (typeof onSourceLifted === 'function') onSourceLifted(payload);
    prevBodyUserSelect = document.body.style.userSelect || '';
    prevDocCursor = document.documentElement.style.cursor || '';
    document.body.style.userSelect = 'none';
    document.documentElement.style.cursor = 'grabbing';
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerCancel, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    // Pre-compute the excluded set if we already have folders available.
    try { ensureExcludedSet(); } catch (_) { /* re-tried on demand */ }
  }

  return {
    __token: token,
    isActive: () => active,
    start,
    // Called after a route change so the page re-attaches to the session.
    refreshHover: () => {
      hoveredId = detectHoverTarget();
      applyHoverHighlight();
      maybeScheduleDrill();
    },
    // Called by dataList after a navigation finishes, so the ghost can
    // adjust if the cursor is over a brand new breadcrumb.
    handleRouteChange: () => {
      hoveredId = detectHoverTarget();
      applyHoverHighlight();
      // After a navigation the user has "arrived" at a new folder, so
      // forget the last drill target. Otherwise holding the pointer
      // steady on the freshly-rendered breadcrumb would never schedule
      // a drill timer for the new folder, even though the user hasn't
      // released the pointer yet.
      try { excludedSet = null; ensureExcludedSet(); } catch (_) {}
      lastDrilledFolderId = null;
      if (hoveredId != null) {
        maybeScheduleDrill();
      }
    },
    cancel,
  };
}
