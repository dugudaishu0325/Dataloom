// js/components/conflictDialog.js - Conflict resolution dialog
//
// Shown when batch-moving/copying conversations to a folder where some
// selected items already belong to a different folder. The user picks,
// per item, whether to Move (out of old folder), Copy (duplicate), or
// Skip (no change). There's also a "Apply for all" footer shortcut.

import { escapeHtml } from './layout.js';

function closeExisting() {
  const existing = document.getElementById('conflict-dialog-overlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
}

/**
 * @param {object} opts
 * @param {Array<{id:number,title:string,currentFolderName:string,currentFolderId:number|null}>} opts.items
 * @param {string} opts.targetFolderName
 * @returns {Promise<{decisions: Map<number,'move'|'copy'|'skip'>, allAction: string|null} | null>}
 *          Resolves with a per-id decision map, or null if cancelled.
 */
export function openConflictDialog({ items, targetFolderName }) {
  return new Promise((resolve) => {
    closeExisting();
    const decisions = new Map();
    items.forEach((it) => decisions.set(it.id, 'skip'));

    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'conflict-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-conflict" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h3 class="dialog-title" id="dialog-title">Some items already have a folder</h3>
        <p class="dialog-message">
          You're moving/copying ${items.length} item${items.length === 1 ? '' : 's'} into
          <strong>${escapeHtml(targetFolderName || 'Uncategorized')}</strong>. Pick what to do
          for each item that's already in another folder.
        </p>
        <div class="conflict-list">
          ${items.map((it) => `
            <div class="conflict-row" data-id="${it.id}">
              <div class="conflict-row-title">${escapeHtml(it.title || '(untitled)')}</div>
              <div class="conflict-row-current">currently in <strong>${escapeHtml(it.currentFolderName || 'Uncategorized')}</strong></div>
              <div class="conflict-row-actions">
                <button type="button" class="btn btn-small" data-action="move" data-id="${it.id}">Move</button>
                <button type="button" class="btn btn-small btn-secondary" data-action="copy" data-id="${it.id}">Copy</button>
                <button type="button" class="btn btn-small btn-ghost" data-action="skip" data-id="${it.id}">Skip</button>
              </div>
            </div>
          `).join('')}
        </div>
        <div class="dialog-actions conflict-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
          <div class="conflict-apply-all">
            <span class="conflict-apply-all-label">Apply for all:</span>
            <button type="button" class="btn btn-small" data-action="apply-all" data-all="move">Move</button>
            <button type="button" class="btn btn-small btn-secondary" data-action="apply-all" data-all="copy">Copy</button>
            <button type="button" class="btn btn-small btn-ghost" data-action="apply-all" data-all="skip">Skip</button>
            <button type="button" class="btn btn-primary" data-action="confirm">Apply</button>
          </div>
        </div>
      </div>
    `;

    function updateRowVisual(id) {
      const row = overlay.querySelector(`.conflict-row[data-id="${id}"]`);
      if (!row) return;
      const dec = decisions.get(Number(id));
      row.querySelectorAll('[data-action="move"], [data-action="copy"], [data-action="skip"]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.action === dec);
      });
      row.dataset.decision = dec;
    }

    overlay.addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]');
      if (!action) {
        if (e.target === overlay) {
          closeExisting();
          resolve(null);
        }
        return;
      }
      const a = action.dataset.action;
      if (a === 'cancel') {
        closeExisting();
        resolve(null);
        return;
      }
      if (a === 'confirm') {
        closeExisting();
        resolve({ decisions, allAction: null });
        return;
      }
      if (a === 'move' || a === 'copy' || a === 'skip') {
        const id = Number(action.dataset.id);
        decisions.set(id, a);
        updateRowVisual(id);
        return;
      }
      if (a === 'apply-all') {
        const all = action.dataset.all;
        decisions.forEach((_, id) => {
          decisions.set(id, all);
          updateRowVisual(id);
        });
        return;
      }
    });

    // Initial render: skip is default, so no row is highlighted yet. Apply 'skip' visual.
    items.forEach((it) => updateRowVisual(it.id));

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeExisting();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    setTimeout(() => {
      const btn = overlay.querySelector('[data-action="confirm"]');
      if (btn) btn.focus();
    }, 0);
  });
}
