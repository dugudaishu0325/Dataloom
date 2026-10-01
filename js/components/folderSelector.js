// js/components/folderSelector.js - Folder selector with popover
//
// A single-select counterpart to tagSelector. Renders a "current folder"
// pill + a "Change folder" trigger. Clicking the trigger opens a popover
// anchored to it that contains:
//   - a tree of all folders (with "Unfiled" as the root-level none-option)
//   - a search input that filters the tree in real time
//   - a "Create new folder" footer action that opens an inline dialog
//
// Unlike tagSelector this is RADIO behaviour: exactly one folder (or none).
// That matches the data model where each conversation belongs to at most
// one folder.

import { softColorFor, contrastTextFor } from './tagBadge.js';
import { confirmDialog, alertDialog } from './dialog.js';
import { flattenFolderTree, collectDescendantIds } from '../services/db.js';
import { openNewFolderDialog } from './folderDialog.js';

// Reused for inline "Create folder" mini-dialog.
const PRESET_COLORS = [
  '#E8C5C5', '#BFD0DD', '#BFD4C5', '#CFC0D8', '#B8C5D6', '#E8C9B5',
  '#E5DAB8', '#CFC8C0', '#D6C0B8', '#B8D0CC', '#D4BEC5', '#C2D4B8',
];

const INSTANCES = new WeakMap();
const POPOVER_CONTAINER_ID = 'folder-selector-popover-root';

function escapeHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function rgbToHex(value) {
  if (!value) return PRESET_COLORS[0];
  const v = String(value).trim();
  if (v.startsWith('#')) {
    if (v.length === 4) {
      return ('#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]).toUpperCase();
    }
    return v.toUpperCase();
  }
  const m = v.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return PRESET_COLORS[0];
  return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function ensurePopoverRoot() {
  let root = document.getElementById(POPOVER_CONTAINER_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = POPOVER_CONTAINER_ID;
    root.className = 'folder-selector-popover-root';
    document.body.appendChild(root);
  }
  return root;
}

function positionPopover(popover, anchor) {
  const rect = anchor.getBoundingClientRect();
  const popHeight = popover.offsetHeight || 240;
  const popWidth = popover.offsetWidth || 240;
  const margin = 6;

  let top = rect.bottom + window.scrollY + margin;
  let left = rect.left + window.scrollX;

  const viewportBottom = window.scrollY + window.innerHeight;
  if (top + popHeight > viewportBottom - 8) {
    top = rect.top + window.scrollY - popHeight - margin;
    if (top < window.scrollY + 8) top = window.scrollY + 8;
  }
  const maxLeft = window.scrollX + window.innerWidth - popWidth - 8;
  if (left > maxLeft) left = maxLeft;
  if (left < window.scrollX + 8) left = window.scrollX + 8;

  popover.style.top = `${top}px`;
  popover.style.left = `${left}px`;
}

/**
 * Build a flat list of (folder, depth) tuples representing the tree, in
 * pre-order (parent before children). `parentId` is null at the root.
 */
function flattenTree(folders, parentId = null, depth = 0, out = []) {
  // Sort siblings by order then id to match settings display order.
  const siblings = folders
    .filter((f) => (f.parentId || null) === (parentId || null))
    .sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
  for (const f of siblings) {
    out.push({ folder: f, depth });
    flattenTree(folders, f.id, depth + 1, out);
  }
  return out;
}

function renderRow({ folder, depth, selectedId, isExcluded }) {
  const isSelected = !isExcluded && selectedId === folder.id;
  const bg = softColorFor(folder.color);
  const fg = contrastTextFor(folder.color);
  // Cap indentation at 4 levels of nesting to avoid runaway widths on deep
  // trees; the breadcrumb still resolves to the full path so this is purely
  // a visual cap.
  const indent = Math.min(depth, 4) * 14;
  const excludedCls = isExcluded ? ' is-excluded' : '';
  const excludedAttr = isExcluded ? ' aria-disabled="true"' : '';
  return `
    <button type="button"
            class="folder-selector-popover-item${isSelected ? ' is-selected' : ''}${excludedCls}"
            data-action="pick-folder"
            data-folder-id="${folder.id}"
            ${excludedAttr}>
      <span class="folder-selector-popover-indent" style="width:${indent}px;" aria-hidden="true"></span>
      <span class="folder-selector-popover-radio" aria-hidden="true"></span>
      <span class="folder-selector-popover-swatch" style="background:${bg};color:${fg};"></span>
      <span class="folder-selector-popover-name">${escapeHtml(folder.name)}</span>
    </button>
  `;
}

function renderRows(filtered, selectedId, excludeFolderId) {
  const items = [
    // The "Unfiled" pseudo-option at the very top, treated as depth 0.
    `<button type="button"
            class="folder-selector-popover-item ${selectedId == null ? 'is-selected' : ''}"
            data-action="pick-folder" data-folder-id="">
      <span class="folder-selector-popover-indent" style="width:0;" aria-hidden="true"></span>
      <span class="folder-selector-popover-radio" aria-hidden="true"></span>
      <span class="folder-selector-popover-swatch folder-selector-popover-swatch-none" aria-hidden="true"></span>
      <span class="folder-selector-popover-name">Unfiled</span>
    </button>`,
  ];
  for (const row of filtered) {
    items.push(renderRow({
      folder: row.folder,
      depth: row.depth,
      selectedId,
      isExcluded: excludeFolderId != null && row.folder.id === excludeFolderId,
    }));
  }
  return items.join('');
}

function renderPopover(folders, selectedId, filterText, excludeFolderId) {
  const lower = (filterText || '').trim().toLowerCase();
  const visible = lower
    ? folders.filter((f) => (f.name || '').toLowerCase().includes(lower))
    : folders;
  const flat = flattenTree(visible);
  const itemsHtml = flat.length === 0
    ? `<div class="folder-selector-popover-empty">No folders match.</div>`
    : renderRows(flat, selectedId, excludeFolderId);

  return `
    <div class="folder-selector-popover" role="dialog" aria-label="Choose folder">
      <input type="text"
             class="folder-selector-popover-search"
             placeholder="Search folders..."
             data-role="popover-search" />
      <div class="folder-selector-popover-list" data-role="popover-list">
        ${itemsHtml}
      </div>
      <div class="folder-selector-popover-create">
        <button type="button" class="btn btn-ghost btn-small" data-action="create-new-folder">+ Create new folder</button>
      </div>
    </div>
  `;
}

/**
 * Render the "current selection" pill that lives in the page. Shows either
 * the folder color + name, or an "Unfiled" placeholder. The pill itself is
 * a button that opens the folder picker popover — no separate "Change"
 * trigger is needed.
 */
function renderSelectedRow(folder, onClear) {
  const folderIcon = `
    <span class="folder-selector-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
      </svg>
    </span>
  `;
  const chevron = `<span class="folder-selector-pill-chevron" aria-hidden="true">\u203A</span>`;
  if (!folder) {
    return `
      <div class="folder-selector-row">
        <button type="button" class="folder-selector-pill folder-selector-pill-empty folder-selector-pill-clickable" data-action="open-popover">
          ${folderIcon}
          <span class="folder-selector-pill-name">Unfiled</span>
          ${chevron}
        </button>
      </div>
    `;
  }
  const bg = softColorFor(folder.color);
  const fg = contrastTextFor(folder.color);
  return `
    <div class="folder-selector-row">
      <button type="button" class="folder-selector-pill folder-selector-pill-clickable" style="background:${bg};color:${fg};" data-action="open-popover">
        ${folderIcon}
        <span class="folder-selector-pill-name">${escapeHtml(folder.name)}</span>
        ${chevron}
      </button>
    </div>
  `;
}

/**
 * Mount a folder selector into the given container.
 *
 * @param {object} opts
 * @param {HTMLElement} opts.container  Wrapper element (must already be in the DOM).
 * @param {Array<{id:number,name:string,color:string,parentId:number|null}>} opts.allFolders
 * @param {number|null} opts.selectedId  Currently selected folder id, or null for "Unfiled".
 * @param {number|null} [opts.excludeFolderId]  Folder id to grey out (e.g. when editing
 *        a folder and we don't want to allow self-parenting).
 * @param {number|null} [opts.defaultParentId]  Where a freshly-created folder should live.
 * @param {(id:number|null) => void} opts.onChange
 * @param {(folder:object) => void} [opts.onFolderCreated]
 * @returns {object} controller with destroy() / refresh() / setSelected() methods
 */
export function mountFolderSelector(opts) {
  const {
    container,
    allFolders,
    selectedId,
    excludeFolderId = null,
    defaultParentId = null,
    onChange,
    onFolderCreated,
  } = opts;

  let workingAllFolders = Array.isArray(allFolders) ? allFolders.slice() : [];
  let workingSelected = selectedId === undefined ? null : selectedId;
  let popoverEl = null;
  let searchInput = null;
  let currentAnchor = null;

  function notifyChange() {
    if (typeof onChange === 'function') {
      onChange(workingSelected == null ? null : workingSelected);
    }
  }

  function notifyFolderCreated(folder) {
    if (!workingAllFolders.some((f) => f.id === folder.id)) {
      workingAllFolders.push(folder);
    }
    if (typeof onFolderCreated === 'function') {
      onFolderCreated(folder);
    }
  }

  function folderById(id) {
    return workingAllFolders.find((f) => f.id === id) || null;
  }

  function rerenderRow() {
    if (!container) return;
    const folder = workingSelected == null ? null : folderById(workingSelected);
    container.innerHTML = renderSelectedRow(folder);
  }

  function syncPopoverRadio(folderId) {
    if (!popoverEl) return;
    popoverEl.querySelectorAll('[data-action="pick-folder"]').forEach((btn) => {
      const id = btn.dataset.folderId === '' ? null : Number(btn.dataset.folderId);
      btn.classList.toggle('is-selected', id === workingSelected);
    });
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
    root.innerHTML = renderPopover(workingAllFolders, workingSelected, '', excludeFolderId);
    popoverEl = root.firstElementChild;
    positionPopover(popoverEl, anchor);
    currentAnchor = anchor;

    popoverEl.addEventListener('click', onPopoverClick);
    searchInput = popoverEl.querySelector('[data-role="popover-search"]');
    if (searchInput) {
      searchInput.focus();
      searchInput.addEventListener('input', () => {
        const list = popoverEl.querySelector('[data-role="popover-list"]');
        if (list) list.innerHTML = renderPopoverList(workingAllFolders, workingSelected, searchInput.value, excludeFolderId);
      });
    }
  }

  function renderPopoverList(folders, selected, filterText, excl) {
    const lower = (filterText || '').trim().toLowerCase();
    const visible = lower
      ? folders.filter((f) => (f.name || '').toLowerCase().includes(lower))
      : folders;
    const flat = flattenTree(visible);
    if (flat.length === 0) {
      return `<div class="folder-selector-popover-empty">No folders match.</div>`;
    }
    return renderRows(flat, selected, excl);
  }

  function onContainerClick(e) {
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
    const item = e.target.closest('[data-action="pick-folder"]');
    if (item) {
      if (item.getAttribute('aria-disabled') === 'true') return;
      const raw = item.dataset.folderId;
      const newId = raw === '' ? null : Number(raw);
      workingSelected = newId;
      syncPopoverRadio(newId);
      rerenderRow();
      notifyChange();
      closePopover();
      return;
    }
    const createBtn = e.target.closest('[data-action="create-new-folder"]');
    if (createBtn) {
      // Use the shared New-folder dialog so this matches settings / main FAB:
      // same form (Name + Parent + Color), same colors, same error handling.
      // openNewFolderDialog returns the saved folder (or null on cancel).
      const folder = await openNewFolderDialog({
        parentId: workingSelected == null ? null : Number(workingSelected),
      });
      if (!folder) return;
      notifyFolderCreated(folder);
      // Auto-pick the new folder so the user doesn't need a second click.
      workingSelected = folder.id;
      rerenderRow();
      // Rebuild the popover list with the new folder visible.
      // Guard: popoverEl may be null if the popover was closed during the
      // async dialog (e.g. user pressed Escape in the dialog).
      if (popoverEl) {
        const list = popoverEl.querySelector('[data-role="popover-list"]');
        if (list) list.innerHTML = renderPopoverList(workingAllFolders, workingSelected, searchInput ? searchInput.value : '', excludeFolderId);
      }
      syncPopoverRadio(folder.id);
      notifyChange();
    }
  }

  function onDocClick(e) {
    if (!popoverEl) return;
    if (popoverEl.contains(e.target)) return;
    if (container && container.contains(e.target)) return;
    closePopover();
  }

  function onDocKey(e) {
    if (!popoverEl) return;
    if (e.key === 'Escape') closePopover();
  }

  const instanceId = `fs-${Math.random().toString(36).slice(2, 9)}`;
  container.dataset.folderSelectorId = instanceId;
  container.addEventListener('click', onContainerClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKey);

  rerenderRow();

  const instance = {
    refresh(nextAllFolders, nextSelectedId) {
      if (Array.isArray(nextAllFolders)) workingAllFolders = nextAllFolders.slice();
      if (nextSelectedId !== undefined) workingSelected = nextSelectedId;
      rerenderRow();
      if (popoverEl) {
        const list = popoverEl.querySelector('[data-role="popover-list"]');
        if (list) list.innerHTML = renderPopoverList(workingAllFolders, workingSelected, searchInput ? searchInput.value : '', excludeFolderId);
      }
    },
    setSelected(id) {
      workingSelected = id == null ? null : id;
      rerenderRow();
      notifyChange();
    },
    getSelectedId() {
      return workingSelected == null ? null : workingSelected;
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

export function getSelectedFolderId(container) {
  const inst = INSTANCES.get(container);
  return inst ? inst.getSelectedId() : null;
}

/* ============================================================
   Shared helper for folder move / re-parent pickers
   ============================================================ */

/**
 * Build the flat list of folders that drives every "pick a destination"
 * picker (single-folder move, multi-folder move, and the Edit-folder
 * dialog's parent field). Each row carries an `isExcluded` flag that the
 * renderer turns into a disabled, visually-obvious off-limits row.
 *
 * Excluded rows are: every folder in `excludeIds` AND every descendant of
 * those folders. Moving a folder into itself (or into one of its own
 * descendants) would create a cycle, so we block the entire subtree the
 * user is moving.
 *
 * Because dataList scopes the multi-select to the current folder level
 * (see dataList.js clearSelectionAcrossNavigation), the excluded set is
 * always a set of siblings plus their subtrees - never siblings of a
 * moved folder's ancestor. That's why the picker can stay simple here
 * and doesn't need to reason about "is the destination inside the source
 * subtree" beyond the trivial descendant walk.
 *
 * @param {Array<object>} folders     flat list from getAllFolders()
 * @param {object} tree               folder tree from getFolderTree()
 * @param {number[]|number|null} excludeIds  folder id (or ids) to exclude
 *        along with everything under them. null/undefined = nothing excluded.
 * @returns {Array<{folder:object, depth:number, isExcluded:boolean}>}
 */
export function buildExcludedPickerRows(folders, tree, excludeIds) {
  const ids = Array.isArray(excludeIds)
    ? excludeIds
    : (excludeIds == null ? [] : [excludeIds]);
  const excluded = new Set();
  for (const id of ids) {
    if (id == null) continue;
    // collectDescendantIds is inclusive of the root, so this single call
    // also marks the moved folder itself as excluded.
    for (const did of collectDescendantIds(tree, Number(id))) {
      excluded.add(did);
    }
  }
  return flattenFolderTree(folders).map(({ folder, depth }) => ({
    folder,
    depth,
    isExcluded: excluded.has(folder.id),
  }));
}

/**
 * Standard markup for a single picker row, shared by every destination
 * picker so the "disabled / excluded" visual stays consistent across the
 * app. Pass `isExcluded=true` for any row the user shouldn't be able to
 * pick; the caller is expected to also short-circuit clicks on disabled
 * rows (see the click handlers in openFolderPickerForMove and friends).
 */
export function renderFolderPickerRow({ folder, depth, isExcluded }) {
  const indent = Math.min(depth, 4) * 14;
  const excludedCls = isExcluded ? ' is-excluded' : '';
  const excludedAttr = isExcluded ? ' aria-disabled="true"' : '';
  return `
    <button type="button"
            class="folder-picker-row${excludedCls}"
            data-pick-folder="${folder.id}"
            style="padding-left:${indent + 12}px;"
            ${excludedAttr}>
      <span class="folder-picker-dot" style="background:${escapeHtml(folder.color)};" aria-hidden="true"></span>
      <span>${escapeHtml(folder.name)}</span>
    </button>
  `;
}

/* ============================================================
   Standalone folder-move picker modal (used by settings & dataList)
   ============================================================ */

/**
 * Lightweight modal for picking the new parent of a folder. Disallows
 * selecting `excludeFolderId` itself or any of its descendants (which would
 * create a cycle).
 *
 * @param {object[]} folders  flat list from getAllFolders()
 * @param {object} tree       folder tree from getFolderTree()
 * @param {number} excludeFolderId  folder being moved (excluded from picker)
 *
 * Returns:
 *   - number  on confirm (target folder id)
 *   - null    on "Root" choice (move out of any parent)
 *   - undefined on cancel/close
 */
export function openFolderPickerForMove(folders, tree, excludeFolderId) {
  return new Promise((resolve) => {
    const existing = document.getElementById('folder-move-overlay');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'folder-move-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-folder-picker" role="dialog" aria-modal="true" aria-labelledby="folder-move-title">
        <h3 class="dialog-title" id="folder-move-title">Move folder to&hellip;</h3>
        <p class="dialog-message">Pick a destination. Choose <strong>Root</strong> to move it to the top level. The current folder and everything inside it are disabled.</p>
        <div class="folder-picker-tree" id="folder-move-tree"></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || e.target.closest('[data-action="cancel"]')) {
        cleanup();
        resolve(undefined);
        return;
      }
      const row = e.target.closest('[data-pick-folder]');
      if (!row) return;
      if (row.getAttribute('aria-disabled') === 'true') return;
      const raw = row.dataset.pickFolder;
      const id = raw === '' ? null : Number(raw);
      cleanup();
      resolve(id);
    });

    function cleanup() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    const treeEl = overlay.querySelector('#folder-move-tree');
    const rows = [];
    rows.push(`
      <button type="button" class="folder-picker-row folder-picker-row-root" data-pick-folder="">
        <span class="folder-picker-dot folder-picker-dot-none" aria-hidden="true"></span>
        <span>Root (top level)</span>
      </button>
    `);
    for (const row of buildExcludedPickerRows(folders, tree, excludeFolderId)) {
      rows.push(renderFolderPickerRow(row));
    }
    treeEl.innerHTML = rows.join('');
    document.body.appendChild(overlay);
  });
}

/**
 * Lightweight modal for picking the new parent when moving multiple folders.
 * Excludes all folders being moved and their descendants (which would create cycles).
 *
 * @param {object[]} folders  flat list from getAllFolders()
 * @param {object} tree       folder tree from getFolderTree()
 * @param {number[]} excludeFolderIds  folders being moved (excluded from picker)
 *
 * Returns:
 *   - number  on confirm (target folder id)
 *   - null    on "Root" choice (move out of any parent)
 *   - undefined on cancel/close
 */
export function openFolderPickerForMultiMove(folders, tree, excludeFolderIds) {
  return new Promise((resolve) => {
    const existing = document.getElementById('folder-move-overlay');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'folder-move-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-folder-picker" role="dialog" aria-modal="true" aria-labelledby="folder-move-title">
        <h3 class="dialog-title" id="folder-move-title">Move ${excludeFolderIds.length} folder${excludeFolderIds.length > 1 ? 's' : ''} to&hellip;</h3>
        <p class="dialog-message">Pick a destination. Choose <strong>Root</strong> to move them to the top level. Selected folders and their contents are disabled.</p>
        <div class="folder-picker-tree" id="folder-move-tree"></div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || e.target.closest('[data-action="cancel"]')) {
        cleanup();
        resolve(undefined);
        return;
      }
      const row = e.target.closest('[data-pick-folder]');
      if (!row) return;
      if (row.getAttribute('aria-disabled') === 'true') return;
      const raw = row.dataset.pickFolder;
      const id = raw === '' ? null : Number(raw);
      cleanup();
      resolve(id);
    });

    function cleanup() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    const treeEl = overlay.querySelector('#folder-move-tree');
    const rows = [];
    rows.push(`
      <button type="button" class="folder-picker-row folder-picker-row-root" data-pick-folder="">
        <span class="folder-picker-dot folder-picker-dot-none" aria-hidden="true"></span>
        <span>Root (top level)</span>
      </button>
    `);
    for (const row of buildExcludedPickerRows(folders, tree, excludeFolderIds)) {
      rows.push(renderFolderPickerRow(row));
    }
    treeEl.innerHTML = rows.join('');
    document.body.appendChild(overlay);
  });
}
