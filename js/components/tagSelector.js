// js/components/tagSelector.js - Tag chip selector with popover
//
// Renders a row of selected tags as removable chips + a "+ Add tag" trigger.
// Clicking the trigger opens a popover anchored to it, containing:
//   - a search input that filters the tag list in real time
//   - a checklist of every available tag (current selection pre-checked)
//   - a "Create new tag" footer action that reuses settings.openNewTagDialog
//
// Only the current data's tag membership is mutated here; the tag records
// themselves live in the DB and are owned by Settings.

import { contrastTextFor } from '../services/palette.js';
import { openNewTagDialog } from '../pages/settings.js';
import { addTag } from '../services/db.js';
import { alertDialog } from './dialog.js';
import { t } from '../i18n.js';

const INSTANCES = new WeakMap();
const POPOVER_CONTAINER_ID = 'tag-selector-popover-root';

function escapeHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function ensurePopoverRoot() {
  let root = document.getElementById(POPOVER_CONTAINER_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = POPOVER_CONTAINER_ID;
    root.className = 'tag-selector-popover-root';
    document.body.appendChild(root);
  }
  return root;
}

function positionPopover(popover, anchor) {
  const rect = anchor.getBoundingClientRect();
  const popHeight = popover.offsetHeight || 240;
  const popWidth = popover.offsetWidth || 220;
  const margin = 6;

  let top = rect.bottom + window.scrollY + margin;
  let left = rect.left + window.scrollX;

  // Flip up if it would overflow the viewport bottom.
  const viewportBottom = window.scrollY + window.innerHeight;
  if (top + popHeight > viewportBottom - 8) {
    top = rect.top + window.scrollY - popHeight - margin;
    if (top < window.scrollY + 8) top = window.scrollY + 8;
  }

  // Clamp horizontally.
  const maxLeft = window.scrollX + window.innerWidth - popWidth - 8;
  if (left > maxLeft) left = maxLeft;
  if (left < window.scrollX + 8) left = window.scrollX + 8;

  popover.style.top = `${top}px`;
  popover.style.left = `${left}px`;
}

function renderChip(tag) {
  const fg = contrastTextFor(tag.color);
  return `
    <span class="tag-selector-chip tag-badge tag-size-sm"
          data-action="remove-chip"
          data-tag-id="${tag.id}"
          style="--chip-color:${tag.color};--chip-text:${fg};">
      <span>${escapeHtml(tag.name)}</span>
      <button type="button" class="tag-badge-remove" aria-label="${t('tagSelector.removeTag', { name: escapeHtml(tag.name) })}">&times;</button>
    </span>
  `;
}

function renderChipsRow(selectedIds, tagMap) {
  const chips = selectedIds
    .map((id) => tagMap.get(id))
    .filter(Boolean)
    .map(renderChip)
    .join('');
  return `
    <div class="tag-selector-chips">${chips}</div>
    <button type="button" class="tag-selector-add" data-action="open-popover" type="button">
      <span aria-hidden="true">+</span>
      <span>${t('tagSelector.addTag')}</span>
    </button>
  `;
}

function renderPopover(allTags, selectedIds, filterText) {
  const lower = (filterText || '').trim().toLowerCase();
  const filtered = lower
    ? allTags.filter((t) => (t.name || '').toLowerCase().includes(lower))
    : allTags;
  const itemsHtml = filtered.length === 0
    ? `<div class="tag-selector-popover-empty">${t('tagSelector.noTags')}</div>`
    : renderPopoverListItems(filtered, selectedIds);

  return `
    <div class="tag-selector-popover" role="dialog" aria-label="${t('tagSelector.addTags')}">
      <input type="text"
             class="tag-selector-popover-search"
             placeholder="${t('tagSelector.searchTags')}"
             data-role="popover-search" />
      <div class="tag-selector-popover-list" data-role="popover-list">
        ${itemsHtml}
      </div>
      <div class="tag-selector-popover-create">
        <button type="button" class="btn btn-ghost btn-small" data-action="create-new-tag">${t('tagSelector.createNewTag')}</button>
      </div>
    </div>
  `;
}

function renderPopoverListItems(tags, selectedIds) {
  return tags.map((tag) => {
    const checked = selectedIds.includes(tag.id);
    const fg = contrastTextFor(tag.color);
    return `
      <button type="button"
              class="tag-selector-popover-item ${checked ? 'is-checked' : ''}"
              data-action="toggle-popover-item"
              data-tag-id="${tag.id}">
        <span class="tag-selector-popover-checkbox" aria-hidden="true">${checked ? '\u2713' : ''}</span>
        <span class="tag-selector-popover-swatch" style="--chip-color:${tag.color};--chip-text:${fg};">${escapeHtml(tag.name)}</span>
      </button>
    `;
  }).join('');
}

/**
 * Mount a tag selector into the given container.
 *
 * @param {object} opts
 * @param {HTMLElement} opts.container       Wrapper element (must already be in the DOM).
 * @param {Array<{id:number,name:string,color:string}>} opts.allTags
 * @param {number[]} opts.selectedIds
 * @param {(ids:number[]) => void} opts.onChange
 * @param {(tag:{id:number,name:string,color:string}) => void} [opts.onTagCreated]
 * @returns {object} controller with destroy() and refresh() methods
 */
export function mountTagSelector(opts) {
  const {
    container,
    allTags,
    selectedIds,
    onChange,
    onTagCreated,
  } = opts;

  // Take a local mutable copy so we don't mutate the caller's array.
  let workingAllTags = Array.isArray(allTags) ? allTags.slice() : [];
  let workingSelected = Array.isArray(selectedIds) ? selectedIds.slice() : [];
  let popoverEl = null;
  let searchInput = null;
  let currentAnchor = null;

  function notifyChange() {
    if (typeof onChange === 'function') {
      onChange(workingSelected.slice());
    }
  }

  function notifyTagCreated(tag) {
    if (!workingAllTags.some((t) => t.id === tag.id)) {
      workingAllTags.push(tag);
    }
    // Note: we deliberately do NOT add the new tag to workingSelected and
    // do NOT call notifyChange(). The popover caller (detail / new-data
    // page) wants the user to explicitly check the freshly-created tag in
    // the popover before it is added to the record. Adding it here would
    // also cause the popover to render the new tag as pre-checked.
    if (typeof onTagCreated === 'function') {
      onTagCreated(tag);
    }
  }

  function tagMap() {
    return new Map(workingAllTags.map((t) => [t.id, t]));
  }

  function rerenderRow() {
    if (!container) return;
    container.innerHTML = renderChipsRow(workingSelected, tagMap());
  }

  // Update only the affected chip node in-place; if it doesn't exist, fall back
  // to a full rerender. Avoids rebuilding the + Add tag button (which would
  // change currentAnchor and disrupt an open popover).
  function syncChipInRow(tagId) {
    if (!container) return false;
    const existing = container.querySelector(`[data-action="remove-chip"][data-tag-id="${tagId}"]`);
    if (workingSelected.includes(tagId)) {
      if (existing) return true;
      // Newly selected: append the new chip into the chips wrapper. Because
      // .tag-selector-chips uses display:contents, the chip still flows in the
      // container's flex row alongside the + Add tag button.
      const tag = workingAllTags.find((t) => t.id === tagId);
      if (!tag) return false;
      const chipsWrap = container.querySelector('.tag-selector-chips');
      if (!chipsWrap) return false;
      const temp = document.createElement('div');
      temp.innerHTML = renderChip(tag).trim();
      const chipNode = temp.firstElementChild;
      if (chipNode) chipsWrap.appendChild(chipNode);
      return true;
    }
    if (existing) {
      existing.remove();
      return true;
    }
    return false;
  }

  // Toggle the visual state of a single popover list item in-place.
  function syncPopoverItemCheck(tagId) {
    if (!popoverEl) return;
    const item = popoverEl.querySelector(`[data-action="toggle-popover-item"][data-tag-id="${tagId}"]`);
    if (!item) return;
    const checked = workingSelected.includes(tagId);
    item.classList.toggle('is-checked', checked);
    const cb = item.querySelector('.tag-selector-popover-checkbox');
    if (cb) cb.textContent = checked ? '\u2713' : '';
  }

  function closePopover() {
    if (popoverEl) {
      popoverEl.removeEventListener('click', onPopoverClick);
    }
    const root = document.getElementById(POPOVER_CONTAINER_ID);
    if (root) root.innerHTML = '';
    popoverEl = null;
    searchInput = null;
    currentAnchor = null;
  }

  function openPopover(anchor) {
    closePopover();
    const root = ensurePopoverRoot();
    root.innerHTML = renderPopover(workingAllTags, workingSelected, '');
    // Popover stays inside the root container so closePopover() can clear it
    // by emptying root.innerHTML — previously it was detached into <body>,
    // which is why clicks failed to dismiss it.
    popoverEl = root.firstElementChild;
    positionPopover(popoverEl, anchor);
    currentAnchor = anchor;

    // Attach popover-internal handlers directly on the popover element.
    popoverEl.addEventListener('click', onPopoverClick);

    searchInput = popoverEl.querySelector('[data-role="popover-search"]');
    if (searchInput) {
      searchInput.focus();
      searchInput.addEventListener('input', () => {
        const value = searchInput.value;
        const list = popoverEl.querySelector('[data-role="popover-list"]');
        if (list) list.innerHTML = renderPopoverList(workingAllTags, workingSelected, value);
      });
    }
  }

  function renderPopoverList(all, selected, filterText) {
    const lower = (filterText || '').trim().toLowerCase();
    const filtered = lower
      ? all.filter((t) => (t.name || '').toLowerCase().includes(lower))
      : all;
    if (filtered.length === 0) {
      return `<div class="tag-selector-popover-empty">${t('tagSelector.noTags')}</div>`;
    }
    return renderPopoverListItems(filtered, selected);
  }

  function onContainerClick(e) {
    const removeChip = e.target.closest('[data-action="remove-chip"]');
    if (removeChip) {
      const tagId = Number(removeChip.dataset.tagId);
      workingSelected = workingSelected.filter((id) => id !== tagId);
      // In-place chip removal keeps any open popover stable.
      syncChipInRow(tagId);
      if (popoverEl) syncPopoverItemCheck(tagId);
      notifyChange();
      return;
    }
    const opener = e.target.closest('[data-action="open-popover"]');
    if (opener) {
      if (popoverEl) {
        closePopover();
      } else {
        openPopover(opener);
      }
      return;
    }
  }

  async function onPopoverClick(e) {
    if (!popoverEl) return;
    const item = e.target.closest('[data-action="toggle-popover-item"]');
    if (item) {
      const tagId = Number(item.dataset.tagId);
      if (workingSelected.includes(tagId)) {
        workingSelected = workingSelected.filter((id) => id !== tagId);
      } else {
        workingSelected.push(tagId);
      }
      // Keep the popover open and update DOM in-place — do NOT rebuild the
      // container or the popover list (which would visually feel like the
      // popover disappeared and could disrupt click handling).
      syncPopoverItemCheck(tagId);
      syncChipInRow(tagId);
      notifyChange();
      return;
    }
    const createBtn = e.target.closest('[data-action="create-new-tag"]');
    if (createBtn) {
      const result = await openNewTagDialog();
      if (!result || !result.name || !result.name.trim()) return;

      // 前置校验：本地 workingAllTags 已经包含同名 tag 就直接提示
      const newName = result.name.trim();
      const existsLocally = workingAllTags.some(
        (t) => String(t.name || '').trim().toLowerCase() === newName.toLowerCase()
      );
      if (existsLocally) {
        await alertDialog(t('tagSelector.duplicateMessage', { name: newName }), {
          title: t('tagSelector.duplicateTitle'),
        });
        return;
      }

      try {
        const tag = await addTag(newName, result.color);
        notifyTagCreated(tag);
        if (popoverEl) {
          // Append a fresh list item for the new tag rather than rebuilding
          // the entire list, so the popover stays open and stable.
          const list = popoverEl.querySelector('[data-role="popover-list"]');
          if (list) {
            const temp = document.createElement('div');
            temp.innerHTML = renderPopoverListItems([tag], workingSelected).trim();
            const newNode = temp.firstElementChild;
            if (newNode) list.appendChild(newNode);
          }
          syncChipInRow(tag.id);
          positionPopover(popoverEl, currentAnchor || createBtn);
        }
      } catch (err) {
        console.error('[tagSelector] failed to create tag:', err);
        const message = err && err.code === 'DUPLICATE_TAG'
          ? err.message
          : t('tagSelector.createFailedMessage');
        await alertDialog(message, { title: t('tagSelector.createFailedTitle') });
      }
    }
  }

  function clickPathContainsModal(e) {
    // composedPath() returns every element the event traverses, in order.
    // Critically, it still includes ancestors that have already been
    // removed from the DOM in this same synchronous click handler — e.g.
    // #tag-dialog-overlay is removed by closeExistingTagDialog() *before*
    // the click bubbles up to this document listener. A DOM query at this
    // point would not find it, but the path still does, so we can tell
    // the click originated inside the modal regardless of timing.
    const path = (typeof e.composedPath === 'function') ? e.composedPath() : [];
    for (const node of path) {
      if (!(node instanceof Element)) continue;
      if (node.id === 'tag-dialog-overlay') return true;
      if (node.classList && node.classList.contains('dialog-overlay')) return true;
      if (node.getAttribute && node.getAttribute('role') === 'dialog'
          && node.getAttribute('aria-modal') === 'true') return true;
    }
    return false;
  }

  function onDocClick(e) {
    if (!popoverEl) return;
    if (popoverEl.contains(e.target)) return;
    if (container && container.contains(e.target)) return;
    if (clickPathContainsModal(e)) return;
    closePopover();
  }

  function onDocKey(e) {
    if (!popoverEl) return;
    if (e.key === 'Escape') {
      closePopover();
    }
  }

  const instanceId = `ts-${Math.random().toString(36).slice(2, 9)}`;
  container.dataset.tagSelectorId = instanceId;
  container.addEventListener('click', onContainerClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKey);

  rerenderRow();

  const instance = {
    refresh(nextAllTags, nextSelectedIds) {
      if (Array.isArray(nextAllTags)) workingAllTags = nextAllTags.slice();
      if (Array.isArray(nextSelectedIds)) workingSelected = nextSelectedIds.slice();
      rerenderRow();
      if (popoverEl) {
        const list = popoverEl.querySelector('[data-role="popover-list"]');
        if (list) list.innerHTML = renderPopoverList(workingAllTags, workingSelected, searchInput ? searchInput.value : '');
      }
    },
    getSelectedIds() {
      return workingSelected.slice();
    },
    destroy() {
      container.removeEventListener('click', onContainerClick);
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKey);
      closePopover();
      INSTANCES.delete(container);
    },
  };

  INSTANCES.set(container, instance);
  return instance;
}

export function getSelectedIds(container) {
  const inst = INSTANCES.get(container);
  return inst ? inst.getSelectedIds() : [];
}
