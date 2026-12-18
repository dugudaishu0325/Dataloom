// js/pages/dataList/dragSort.js - Manual drag reordering for the data list
//
// Gesture layer only: it owns the pointer session, the lifted ghost, the
// "hole closes" shifts and the insertion line. Persistence is delegated to
// reorderSiblings() in services/db.js and the page refresh is injected by
// events.js, so this module never reaches back into the loaders.
//
// Design notes
// - Pointer Events unify touch, mouse and pen; setPointerCapture on the
//   list container keeps the session alive when the pointer leaves it.
// - The card is never moved in the DOM during the drag. We only shift the
//   other cards with transforms and draw a line at the insertion slot, so
//   the existing full innerHTML re-render is not fighting a live reorder.
// - Layout math uses offsetTop/offsetHeight (unaffected by transforms),
//   which keeps the computed insertion index stable frame to frame.
// - A dragged card only reorders inside its own group (folders with
//   folders, data with data) because the list always renders folders first
//   and each group persists to a different sibling scope.

import { reorderSiblings } from '../../services/db.js';
import { t } from '../../i18n.js';
import { state, saveSort, SORT_FIELDS, handlerRefs } from './state.js';
import {
  computeShiftOffsets,
  computeSlotLayout,
  computeInsertIndex,
  computeLineY,
  buildReorderedIds,
} from './dragSortMath.js';

const HANDLE_SELECTOR = '[data-action="drag-handle"]';
const CARD_SELECTOR = '.data-card, .data-list-folder-card';
const ACTIVATE_DISTANCE = 5;
const AUTOSCROLL_EDGE = 88;
const AUTOSCROLL_MAX = 18;

/* ============================================================
   DOM helpers
   ============================================================ */

function groupCards(container, kind, exclude) {
  return Array.from(container.children).filter((el) => (
    el.matches(CARD_SELECTOR)
    && el.dataset.kind === kind
    && el !== exclude
    && !el.classList.contains('is-drag-source')
  ));
}

function groupIndex(container, card, kind) {
  const all = Array.from(container.children).filter((el) => el.matches(CARD_SELECTOR) && el.dataset.kind === kind);
  return all.indexOf(card);
}

function readGap(container) {
  const style = getComputedStyle(container);
  const rowGap = parseFloat(style.rowGap);
  if (Number.isFinite(rowGap)) return rowGap;
  return 8;
}

function cardsMetrics(cards) {
  return cards.map((el) => ({ top: el.offsetTop, height: el.offsetHeight }));
}

/* ============================================================
   Session
   ============================================================ */

let session = null;

function clearCardTransforms(cards) {
  cards.forEach((el) => { el.style.transform = ''; });
}

function endSession({ cancelled = false } = {}) {
  if (!session) return;
  const s = session;
  session = null;
  if (s.raf) cancelAnimationFrame(s.raf);
  s.container.classList.remove('is-dragging');
  s.card.classList.remove('is-drag-source');
  clearCardTransforms(s.groupCards || []);
  if (s.ghost) s.ghost.remove();
  if (s.line) s.line.remove();
  try {
    if (s.container.hasPointerCapture(s.pointerId)) s.container.releasePointerCapture(s.pointerId);
  } catch (_) { /* no-op */ }
  if (!cancelled) {
    // A click is synthesized after pointerup; swallow it so the drop never
    // opens the detail page or toggles selection.
    s.container.dataset.dragJustEnded = '1';
    setTimeout(() => {
      if (s.container.isConnected) delete s.container.dataset.dragJustEnded;
    }, 350);
  }
}

function activateSession() {
  const s = session;
  const { container, card } = s;
  const kind = card.dataset.kind;
  const sourceIndex = groupIndex(container, card, kind);
  const others = groupCards(container, kind, card);
  if (sourceIndex < 0 || others.length === 0) {
    endSession({ cancelled: true });
    return;
  }
  const gap = readGap(container);
  const rect = card.getBoundingClientRect();

  s.kind = kind;
  s.sourceIndex = sourceIndex;
  s.groupIds = Array.from(container.children)
    .filter((el) => el.matches(CARD_SELECTOR) && el.dataset.kind === kind)
    .map((el) => Number(el.dataset.id));
  s.groupCards = others;
  s.metrics = cardsMetrics(others);
  s.sourceHeight = card.offsetHeight;
  s.extent = s.sourceHeight + gap;
  s.gap = gap;
  s.insertIndex = sourceIndex;
  s.pointerOffsetX = s.startX - rect.left;
  s.pointerOffsetY = s.startY - rect.top;

  const ghost = card.cloneNode(true);
  ghost.classList.add('drag-ghost');
  ghost.classList.remove('is-selected');
  ghost.removeAttribute('tabindex');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  ghost.style.width = `${rect.width}px`;
  ghost.style.left = `${rect.left}px`;
  ghost.style.top = `${rect.top}px`;
  document.body.appendChild(ghost);
  s.ghost = ghost;

  const line = document.createElement('div');
  line.className = 'data-list-insert-line';
  line.setAttribute('aria-hidden', 'true');
  container.appendChild(line);
  s.line = line;

  card.classList.add('is-drag-source');
  container.classList.add('is-dragging');
  s.active = true;
  positionGhost();
  updateSlot();
  startAutoScroll();
}

function positionGhost() {
  const s = session;
  if (!s || !s.ghost) return;
  const rect = s.ghost.getBoundingClientRect();
  const containerRect = s.container.getBoundingClientRect();
  // Horizontal clamp: the card stays visually inside the list even if the
  // pointer wanders off to the side. Vertical freedom is intentional - the
  // card follows the finger while the insertion slot stays in range.
  const left = Math.min(
    Math.max(s.lastX - s.pointerOffsetX, containerRect.left),
    containerRect.right - rect.width,
  );
  s.ghost.style.left = `${left}px`;
  s.ghost.style.top = `${s.lastY - s.pointerOffsetY}px`;
}

function updateSlot() {
  const s = session;
  if (!s || !s.active) return;
  if (!s.card.isConnected) {
    endSession({ cancelled: true });
    return;
  }
  const containerRect = s.container.getBoundingClientRect();
  const pointerY = s.lastY - containerRect.top;
  const metrics = () => ({
    tops: s.metrics.map((m) => m.top),
    heights: s.metrics.map((m) => m.height),
    sourceIndex: s.sourceIndex,
    extent: s.extent,
  });

  const insertIndex = computeInsertIndex(pointerY, computeSlotLayout({ ...metrics(), insertIndex: s.insertIndex }));
  if (insertIndex !== s.insertIndex) {
    s.insertIndex = insertIndex;
    const shifts = computeShiftOffsets({
      count: s.metrics.length,
      sourceIndex: s.sourceIndex,
      insertIndex,
      extent: s.extent,
    });
    s.groupCards.forEach((el, i) => { el.style.transform = shifts[i] ? `translateY(${shifts[i]}px)` : ''; });
  }
  const slotLayout = computeSlotLayout({ ...metrics(), insertIndex: s.insertIndex });
  const y = computeLineY(slotLayout, s.insertIndex, s.gap);
  const maxY = Math.max(0, s.container.scrollHeight - 2);
  s.line.style.top = `${Math.min(y, maxY)}px`;
}

function startAutoScroll() {
  const s = session;
  if (!s) return;
  const tick = () => {
    if (!session || session !== s) return;
    const y = s.lastY;
    const topEdge = AUTOSCROLL_EDGE;
    const bottomEdge = window.innerHeight - AUTOSCROLL_EDGE;
    let dy = 0;
    if (y < topEdge) dy = -Math.min(AUTOSCROLL_MAX, Math.ceil((topEdge - y) / 4));
    else if (y > bottomEdge) dy = Math.min(AUTOSCROLL_MAX, Math.ceil((y - bottomEdge) / 4));
    if (dy !== 0) {
      const before = window.scrollY;
      window.scrollBy(0, dy);
      // Only recompute when the page actually moved (or at an edge).
      if (window.scrollY !== before) {
        positionGhost();
        updateSlot();
      }
    }
    s.raf = requestAnimationFrame(tick);
  };
  s.raf = requestAnimationFrame(tick);
}

async function commitDrop(refresh) {
  const s = session;
  if (!s || !s.active) return;
  const finalIds = buildReorderedIds(s.groupIds, s.sourceIndex, s.insertIndex);
  const changed = finalIds.some((id, i) => id !== s.groupIds[i]);
  const kind = s.kind;
  const parentId = state.currentFolderId == null ? null : state.currentFolderId;
  endSession();
  if (!changed) return;

  // A drop expresses a manual intent: switch the list to manual sort so the
  // new order is what the user sees immediately.
  if (state.sort.field !== SORT_FIELDS.MANUAL) {
    state.sort = { ...state.sort, field: SORT_FIELDS.MANUAL };
    saveSort(state.sort);
  }
  try {
    await reorderSiblings({ kind, parentId, orderedIds: finalIds });
  } catch (err) {
    console.error('[dragSort] failed to persist order:', err);
    window.alert(t('dataList.reorderFailed'));
  }
  if (typeof refresh === 'function') await refresh();
}

/* ============================================================
   Wiring
   ============================================================ */

/**
 * Bind the drag gesture to the list container. `#data-list` survives
 * innerHTML re-renders, so this is guarded to bind once per element; a new
 * page render creates a new element and bindEvents() calls us again.
 * @param {{refresh?: () => Promise<void>|void}} [options]
 */
export function setupDragSort({ refresh } = {}) {
  const container = document.getElementById('data-list');
  if (!container || container.dataset.dragSortBound === '1') return;
  container.dataset.dragSortBound = '1';

  container.addEventListener('pointerdown', (e) => {
    if (session) return;
    if (e.button !== undefined && e.button !== 0) return;
    const handle = e.target.closest(HANDLE_SELECTOR);
    if (!handle || handle.disabled || handle.getAttribute('aria-disabled') === 'true') return;
    const card = handle.closest(CARD_SELECTOR);
    if (!card) return;
    session = {
      container,
      card,
      sourceCardId: Number(card.dataset.id),
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      active: false,
      insertIndex: 0,
    };
    try { container.setPointerCapture(e.pointerId); } catch (_) { /* no-op */ }
    // Stop the browser from starting a text selection / native drag; touch
    // scrolling is already disabled on the handle via touch-action: none.
    e.preventDefault();
  });

  container.addEventListener('pointermove', (e) => {
    const s = session;
    if (!s || e.pointerId !== s.pointerId) return;
    s.lastX = e.clientX;
    s.lastY = e.clientY;
    if (!s.active) {
      if (Math.hypot(s.lastX - s.startX, s.lastY - s.startY) < ACTIVATE_DISTANCE) return;
      activateSession();
      if (!session || !session.active) return;
    }
    positionGhost();
    updateSlot();
  });

  const finish = (e) => {
    const s = session;
    if (!s || e.pointerId !== s.pointerId) return;
    if (!s.active) {
      endSession({ cancelled: true });
      return;
    }
    commitDrop(refresh);
  };
  container.addEventListener('pointerup', finish);
  container.addEventListener('pointercancel', () => {
    if (session) endSession({ cancelled: true });
  });

  // Native HTML5 drag (text/image drag) would fire dragstart and cancel the
  // pointer stream mid-gesture. Suppress it for the whole list while a
  // session exists; the handle is also marked draggable="false".
  container.addEventListener('dragstart', (e) => {
    if (session) e.preventDefault();
  });

  // Escape aborts an in-flight drag. Document-level: stored in handlerRefs
  // and replaced on re-entry so a page re-mount cannot stack handlers.
  if (handlerRefs.dragEscape) document.removeEventListener('keydown', handlerRefs.dragEscape);
  handlerRefs.dragEscape = (e) => {
    if (e.key === 'Escape' && session) endSession({ cancelled: true });
  };
  document.addEventListener('keydown', handlerRefs.dragEscape);

  // Swallow the click synthesized right after a drop.
  container.addEventListener('click', (e) => {
    if (container.dataset.dragJustEnded === '1') {
      e.stopPropagation();
      e.preventDefault();
      delete container.dataset.dragJustEnded;
    }
  }, true);
}
