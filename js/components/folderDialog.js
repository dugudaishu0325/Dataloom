// js/components/folderDialog.js - Folder create / edit / delete dialogs
//
// Reuses the same Morandi color picker palette and overlay structure as
// tag dialogs. All three dialogs return Promises that resolve to either
// a result object or null (cancelled). On confirm, the caller is expected
// to apply the change via db.js (addFolder / updateFolder / deleteFolder).

import {
  addFolder,
  updateFolder,
  softDeleteFolder,
  getAllFolders,
  getAllConversations,
  getFolderTree,
  getFolderUsageCount,
} from '../services/db.js';
import { buildExcludedPickerRows } from './folderSelector.js';
import { alertDialog } from './dialog.js';
import { escapeHtml } from './layout.js';

// Same Morandi palette as the tag manager.
const PRESET_COLORS = [
  '#E8C5C5', '#BFD0DD', '#BFD4C5', '#CFC0D8', '#B8C5D6', '#E8C9B5',
  '#E5DAB8', '#CFC8C0', '#D6C0B8', '#B8D0CC', '#D4BEC5', '#C2D4B8',
];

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

function renderColorPicker(current) {
  return PRESET_COLORS.map((c) => `
    <button type="button"
            class="color-swatch ${c.toLowerCase() === (current || '').toLowerCase() ? 'is-active' : ''}"
            style="--color-swatch-bg:${c};"
            data-action="pick-color"
            data-color="${c}"
            aria-label="Pick color ${c}"></button>
  `).join('') + `
    <label class="color-swatch color-swatch-custom" title="Custom color">
      <input type="color" class="color-swatch-input"
             value="${escapeHtml(current || PRESET_COLORS[0])}"
             data-action="pick-custom-color" />
      <span aria-hidden="true">+</span>
    </label>
  `;
}

function closeExistingDialog() {
  const existing = document.getElementById('folder-dialog-overlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
}

/**
 * Build a flat, depth-tagged list of folders for the parent picker.
 *
 * Reuses the shared buildExcludedPickerRows helper from folderSelector.js
 * so the "self + all descendants" exclusion rule stays in one place across
 * every destination picker in the app (single move, multi move, edit
 * dialog parent field). The parent picker needs each folder's DIRECT
 * item count to answer "how much is parked here", and the recursive
 * "this subtree totals" already lives in settings.js's
 * `computeFolderTotals()` so we don't duplicate that work.
 *
 * When `excludeId` is set, that folder AND all of its descendants are
 * hidden so editing a folder can never select one of its own ancestors
 * (which would create a cycle).
 */
async function buildParentOptions(excludeId) {
  const [tree, all, counts] = await Promise.all([
    getFolderTree(),
    getAllFolders(),
    getFolderUsageMap(),
  ]);
  // buildExcludedPickerRows does the descendant walk for us; we only need
  // to attach the direct-item count for the "(N)" suffix on each option.
  return buildExcludedPickerRows(all, tree, excludeId).map((row) => ({
    id: row.folder.id,
    name: row.folder.name,
    color: row.folder.color,
    depth: row.depth,
    dataCount: counts.get(row.folder.id) || 0,
    isExcluded: row.isExcluded,
  }));
}

/**
 * One read pass over conversations aggregated into a Map<folderId,count>.
 * We aggregate once here instead of calling getFolderUsageCount per
 * folder so a parent picker over a deep tree still does O(1) DB reads
 * instead of O(N).
 */
async function getFolderUsageMap() {
  const allConvs = await getAllConversations();
  const m = new Map();
  for (const c of allConvs) {
    if (c.folderId == null) continue;
    const id = Number(c.folderId);
    m.set(id, (m.get(id) || 0) + 1);
  }
  return m;
}

function renderParentOptions(options, selectedId) {
  if (options.length === 0) {
    return `<option value="">(no folders yet)</option>`;
  }
  const head = `<option value="">— Root (no parent) —</option>`;
  const items = options.map((o) => {
    const indent = '\u00A0\u00A0'.repeat(o.depth);
    // Native <option disabled> gives the OS-rendered grey + not-selectable
    // affordance. The "(current)" suffix labels the reason inline so a user
    // looking at the open <select> understands WHY some entries are off-limits
    // without needing to scroll back to the dialog's hint copy.
    const label = `${indent}${o.name}${o.dataCount ? ` (${o.dataCount})` : ''}${o.isExcluded ? ' (current)' : ''}`;
    const sel = (selectedId != null && Number(o.id) === Number(selectedId)) ? 'selected' : '';
    const disabled = o.isExcluded ? 'disabled' : '';
    return `<option value="${o.id}" ${sel} ${disabled}>${escapeHtml(label)}</option>`;
  }).join('');
  return head + items;
}

/**
 * Open a "New folder" dialog.
 * @param {object} [opts]
 * @param {number|null} [opts.parentId]   Default parent for the new folder.
 * @returns {Promise<{name:string,parentId:number|null,color:string}|null>}
 */
export function openNewFolderDialog({ parentId = null } = {}) {
  return openFolderFormDialog({
    title: 'New folder',
    confirmText: 'Create',
    initial: { name: '', parentId, color: PRESET_COLORS[3] },
    includeParentPicker: false,
    submit: async (vals) => {
      return addFolder({
        name: vals.name,
        parentId: vals.parentId,
        color: vals.color,
      });
    },
  });
}

/**
 * Open an "Edit folder" dialog.
 * @param {object} folder   { id, name, color, parentId }
 */
export function openEditFolderDialog(folder) {
  return openFolderFormDialog({
    title: 'Edit folder',
    confirmText: 'Save',
    initial: {
      name: folder.name || '',
      color: rgbToHex(folder.color || PRESET_COLORS[0]),
    },
    excludeId: folder.id,
    includeParentPicker: false,
    submit: async (vals) => {
      return updateFolder(folder.id, {
        name: vals.name,
        color: vals.color,
      });
    },
  });
}

/**
 * Open a "Delete folder?" confirm dialog.
 * Computes impact (subfolders + conversations) and warns the user.
 */
export async function openDeleteFolderDialog(folder) {
  // Lock guard (v6): a directly-locked folder cannot be deleted from the
  // dialog. The user has to flip the lock on the data list page first.
  if (folder.locked) {
    await alertDialog(
      `Folder "${folder.name}" is locked. Unlock it from the data list before deleting.`,
      { title: 'Folder is locked' }
    );
    return null;
  }
  // Compute impact.
  const all = await getAllFolders();
  const descendants = new Set([Number(folder.id)]);
  let added = true;
  while (added) {
    added = false;
    for (const f of all) {
      if (f.parentId != null && descendants.has(Number(f.parentId)) && !descendants.has(f.id)) {
        descendants.add(f.id);
        added = true;
      }
    }
  }
  const subCount = descendants.size - 1;
  const convCount = await getFolderUsageCount(Number(folder.id));

  // Plus conversations under descendants.
  const allConvs = await getAllConversations();
  const totalConvAffected = allConvs.filter((c) => c.folderId != null && descendants.has(Number(c.folderId))).length;

  const lines = [];
  lines.push(`Folder "${folder.name}" will be deleted.`);
  if (subCount > 0) lines.push(`${subCount} subfolder${subCount === 1 ? '' : 's'} will also be deleted.`);
  if (totalConvAffected > 0) {
    lines.push(`${totalConvAffected} conversation${totalConvAffected === 1 ? '' : 's'} will be moved out (to Uncategorized).`);
  } else {
    lines.push('No conversations will be affected.');
  }
  lines.push('This cannot be undone.');

  return new Promise((resolve) => {
    closeExistingDialog();
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'folder-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-folder-delete" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h3 class="dialog-title" id="dialog-title">Delete folder?</h3>
        <div class="dialog-message dialog-message--left">
          ${lines.map((l) => `<p class="dialog-message-line">${escapeHtml(l)}</p>`).join('')}
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
          <button type="button" class="btn btn-danger" data-action="confirm">Delete</button>
        </div>
      </div>
    `;
    overlay.addEventListener('click', async (e) => {
      if (e.target === overlay || e.target.closest('[data-action="cancel"]')) {
        closeExistingDialog();
        resolve(null);
        return;
      }
      if (e.target.closest('[data-action="confirm"]')) {
        closeExistingDialog();
        try {
          await softDeleteFolder(folder.id);
          resolve({ deleted: true, folderId: folder.id });
        } catch (err) {
          console.error('[folderDialog] delete failed:', err);
          await alertDialog('Could not delete folder. Please try again.', { title: 'Delete failed' });
          resolve(null);
        }
      }
    });
    document.body.appendChild(overlay);
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeExistingDialog();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);
    setTimeout(() => {
      const btn = overlay.querySelector('[data-action="confirm"]');
      if (btn) btn.focus();
    }, 0);
  });
}

/* ---------- shared form dialog (used by new + edit) ---------- */

function openFolderFormDialog({ title, confirmText, initial, excludeId = null, submit, includeParentPicker = true }) {
  return new Promise((resolve) => {
    closeExistingDialog();

    const seedColor = rgbToHex(initial.color || PRESET_COLORS[0]);
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'folder-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-folder-form" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h3 class="dialog-title" id="dialog-title">${escapeHtml(title)}</h3>
        <div class="tag-dialog-field">
          <label class="dialog-label">Name</label>
          <input type="text" class="dialog-input" id="folder-dialog-name"
                 placeholder="e.g. Story A"
                 maxlength="60" />
        </div>
        ${includeParentPicker ? `
        <div class="tag-dialog-field">
          <label class="dialog-label">Parent</label>
          <select class="dialog-input" id="folder-dialog-parent" data-role="parent-picker">
            <option value="">(loading...)</option>
          </select>
        </div>` : ''}
        <div class="tag-dialog-field">
          <label class="dialog-label">Color</label>
          <div class="color-picker" id="folder-dialog-colors">
            ${renderColorPicker(seedColor)}
          </div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
          <button type="button" class="btn btn-primary" data-action="confirm">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    let chosenColor = seedColor;

    overlay.querySelector('#folder-dialog-name').value = initial.name || '';

    // Build parent picker options (skipped when the dialog doesn't show it,
    // e.g. the Edit folder flow — reparenting there is redundant with
    // changing the parent via the folder picker).
    if (includeParentPicker) {
      buildParentOptions(excludeId).then((opts) => {
        const select = overlay.querySelector('#folder-dialog-parent');
        if (!select) return;
        select.innerHTML = renderParentOptions(opts, initial.parentId);
      });
    }

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { closeExistingDialog(); resolve(null); return; }
      const pick = e.target.closest('[data-action="pick-color"]');
      if (pick) {
        chosenColor = pick.dataset.color;
        overlay.querySelectorAll('[data-action="pick-color"]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.color && b.dataset.color.toLowerCase() === chosenColor.toLowerCase());
        });
        const customInput = overlay.querySelector('[data-action="pick-custom-color"]');
        if (customInput) customInput.value = chosenColor;
        return;
      }
      if (e.target.closest('[data-action="cancel"]')) { closeExistingDialog(); resolve(null); return; }
      if (e.target.closest('[data-action="confirm"]')) {
        const nameInput = overlay.querySelector('#folder-dialog-name');
        const parentSelect = includeParentPicker
          ? overlay.querySelector('#folder-dialog-parent')
          : null;
        const name = (nameInput.value || '').trim();
        if (!name) {
          nameInput.focus();
          nameInput.classList.add('input-error');
          setTimeout(() => nameInput.classList.remove('input-error'), 900);
          return;
        }
        const parentId = parentSelect == null
          ? (initial && initial.parentId != null ? Number(initial.parentId) : undefined)
          : (parentSelect.value === '' ? null : Number(parentSelect.value));
        closeExistingDialog();
        submit({ name, parentId, color: chosenColor })
          .then((saved) => resolve(saved || null))
          .catch(async (err) => {
            console.error('[folderDialog] submit failed:', err);
            const message = err && err.code === 'DUPLICATE_FOLDER'
              ? err.message
              : 'Could not save folder. A folder with that name may already exist.';
            await alertDialog(message, { title: 'Error' });
            resolve(null);
          });
      }
    });

    overlay.addEventListener('change', (e) => {
      if (e.target.matches('[data-action="pick-custom-color"]')) {
        chosenColor = e.target.value;
        overlay.querySelectorAll('[data-action="pick-color"]').forEach((b) => b.classList.remove('is-active'));
      }
    });

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeExistingDialog();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      } else if (ev.key === 'Enter' && !ev.shiftKey) {
        const target = ev.target;
        if (target && target.id === 'folder-dialog-name') {
          ev.preventDefault();
          const confirmBtn = overlay.querySelector('[data-action="confirm"]');
          if (confirmBtn) confirmBtn.click();
        }
      }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    setTimeout(() => {
      const nameInput = overlay.querySelector('#folder-dialog-name');
      if (nameInput) {
        nameInput.focus();
        if (initial.name) nameInput.select();
      }
    }, 0);
  });
}
