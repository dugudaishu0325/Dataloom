// js/components/moveConfirmDialog.js - "Skip conflicting or cancel" prompt
//
// Shown immediately before a multi-drag commit when one or more selected
// folder ids cannot be moved into the chosen destination (e.g. moving a
// folder into its own descendant). The dialog lists every conflicting
// folder by name and offers:
//
//   - "Move the rest" — drop the conflicting folders, move the rest
//   - "Cancel"        — abort the entire move
//
// The drag session owns the resolve() call; this module only builds the
// modal and wires the buttons.

import { escapeHtml } from './layout.js';

function closeOverlay(overlay) {
  if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
}

function buildOverlay({ folderNames, dataCount }) {
  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay move-confirm-overlay';
  const list = folderNames.length
    ? `<ul class="move-confirm-list">
        ${folderNames.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}
       </ul>`
    : '';
  const summary = folderNames.length
    ? `${folderNames.length} folder${folderNames.length === 1 ? '' : 's'} cannot be moved into the destination (would create a cycle or land inside its own subtree).`
    : 'Some items cannot be moved into the destination.';
  const dataLine = dataCount > 0
    ? `<p class="move-confirm-dataline">${dataCount} data item${dataCount === 1 ? '' : 's'} will still be moved.</p>`
    : '';
  overlay.innerHTML = `
    <div class="dialog dialog-move-confirm" role="dialog" aria-modal="true" aria-labelledby="move-confirm-title">
      <h3 class="dialog-title" id="move-confirm-title">Some folders cannot be moved</h3>
      <p class="dialog-message move-confirm-summary">${escapeHtml(summary)}</p>
      ${list}
      ${dataLine}
      <div class="dialog-actions">
        <button type="button" class="btn btn-ghost" data-move-confirm="cancel">Cancel</button>
        <button type="button" class="btn btn-primary" data-move-confirm="skip">Move the rest</button>
      </div>
    </div>
  `;
  return overlay;
}

/**
 * @param {object} opts
 * @param {string[]} opts.folderNames  human-readable names of the conflicting folders
 * @param {number}  [opts.dataCount]   data items that will still be moved
 * @returns {Promise<'skip'|'cancel'>}
 */
export function openMoveConfirmDialog({ folderNames, dataCount = 0 }) {
  return new Promise((resolve) => {
    const overlay = buildOverlay({ folderNames, dataCount });
    function cleanup() {
      closeOverlay(overlay);
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        cleanup();
        resolve('cancel');
      }
    }
    overlay.addEventListener('click', (e) => {
      const action = e.target.closest('[data-move-confirm]');
      if (!action) return;
      const v = action.dataset.moveConfirm === 'skip' ? 'skip' : 'cancel';
      cleanup();
      resolve(v);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    // Focus the safe default — Cancel — so Enter doesn't accidentally
    // commit a partial move.
    setTimeout(() => {
      const btn = overlay.querySelector('[data-move-confirm="cancel"]');
      if (btn) btn.focus();
    }, 0);
  });
}
