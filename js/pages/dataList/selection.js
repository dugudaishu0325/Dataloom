// js/pages/dataList/selection.js - Multi-select and long-press mode
//
// Owns the "selection set is bound to the current folder level" invariant:
// the selected ids only ever refer to what is currently rendered, so any
// navigation away has to drop them (see clearSelectionAcrossNavigation in
// batchActions.js).

import { state } from './state.js';
import { renderListItems, currentLevelFolders } from './render.js';
import { updateEditFolderBtnVisibility } from './batchActions.js';
import { t } from '../../i18n.js';

function setupLongPress(element, callback, duration = 500) {
  let timer = null;

  const start = (e) => {
    // The drag handle owns its pointer gestures: a hold while dragging must
    // not enter select mode (which re-renders and would tear the drag apart).
    if (e.target.closest && e.target.closest('[data-action="drag-handle"]')) return;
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

export function setupLongPressMode() {
  document.querySelectorAll('.data-card, .data-list-folder-card').forEach((card) => {
    // Each card carries a marker once its long-press listeners are
    // attached, so refreshListInPlace / view toggle / etc. don't pile
    // up duplicate handlers on every re-render.
    if (card.dataset.longPressBound === '1') {
      return;
    }

    card.addEventListener('pointerdown', (e) => {
      // Ignore checkbox-label presses — those are explicit toggle
      // gestures and are handled by the click handler.
      if (e.target.closest('[data-action="select"], [data-action="select-folder"]')) {
        return;
      }
    });

    setupLongPress(card, () => {
      const id = Number(card.dataset.id);
      const kind = card.dataset.kind || 'data';
      if (!state.selectMode) {
        setSelectMode(true);
      }
      toggleSelect(kind, id, true);
    }, 500);
    card.dataset.longPressBound = '1';
  });
}


/* ============================================================
   Selection
   ============================================================ */
/* ============================================================
   Selection
   ============================================================ */
export function toggleSelect(kind, id, isSelected) {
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
  btn.textContent = allSelected ? t('dataList.deselectAll') : t('dataList.selectAll');
}

export function selectAll(select) {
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

export function setSelectMode(on) {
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

  const bar = document.getElementById('batch-action-bar');
  if (bar) bar.classList.remove('is-visible');
  const count = document.getElementById('batch-count');
  if (count) count.textContent = '0';
  updateEditFolderBtnVisibility();

  setupLongPressMode();
}
