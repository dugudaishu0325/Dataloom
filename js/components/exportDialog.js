// js/components/exportDialog.js - Export dialog
//
// Modal that lets the user pick a scope (untrained / trained / all), whether
// to apply the current filter, whether to include meta fields, then triggers
// the download via services/export.js.

import {
  applyScopeFilter,
  buildJsonl,
  buildFilename,
  downloadJsonl,
} from '../services/export.js';
import { getConversationsByFilter } from '../services/db.js';
import { escapeHtml } from './layout.js';

const SCOPES = [
  { id: 'untrained', label: 'Untrained only', description: 'Only items not yet used in training (recommended).' },
  { id: 'trained',   label: 'Trained only',   description: 'Only items already marked as trained.' },
  { id: 'all',       label: 'All items',      description: 'Export everything that matches the filter, regardless of status.' },
];

let _dialogCounter = 0;

/**
 * Open the export dialog.
 *
 * @param {object} options
 * @param {object} [options.currentFilter]   - filter object currently applied to the list page (so we can preview counts)
 * @param {Array}  [options.currentConversations] - list page result, optional - if omitted we will re-query
 * @param {boolean}[options.applyFilterDefault] - default value for "apply current filter" checkbox
 * @param {Set|Array} [options.selectedIds] - if provided, only export items with these IDs (no filter scope needed)
 * @returns {Promise<{ok: boolean, scope: string, includeMeta: boolean, count: number, filename: string} | null>}
 *          Resolves with null when the user cancels.
 */
export function openExportDialog(options) {
  return new Promise((resolve) => {
    options = options || {};
    const initialScope = options.scope || 'untrained';
    const applyFilter = options.applyFilterDefault !== false; // default true
    const includeMeta = !!options.includeMetaDefault;
    const selectedIds = options.selectedIds ? new Set(options.selectedIds) : null;

    // When exporting specific IDs, skip the scope selection UI
    const isSpecificExport = !!selectedIds;

    closeExistingDialog();
    const id = `export-dialog-${++_dialogCounter}`;
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = id;
    overlay.innerHTML = `
      <div class="dialog dialog-export" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
        <h3 class="dialog-title" id="${id}-title">${isSpecificExport ? 'Export Selected' : 'Export to JSONL'}</h3>

        ${isSpecificExport
          ? `<p style="color: var(--color-text-secondary); font-size: var(--text-sm); line-height: var(--leading-relaxed); margin-bottom: var(--space-md);">
               Exporting <strong>${selectedIds.size}</strong> selected ${selectedIds.size === 1 ? 'entry' : 'entries'} to JSONL.
             </p>`
          : `<p style="color: var(--color-text-secondary); font-size: var(--text-sm); line-height: var(--leading-relaxed); margin-bottom: var(--space-md);">
               Choose which entries to include. The export produces a <code>.jsonl</code> file (one JSON record per line)
               suitable for fine-tuning.
             </p>

             <div class="export-scope-list">
               ${SCOPES.map((s) => `
                 <label class="export-scope-option">
                   <input type="radio" name="export-scope" value="${s.id}"
                          ${initialScope === s.id ? 'checked' : ''} />
                   <div class="export-scope-body">
                     <div class="export-scope-label">${escapeHtml(s.label)}</div>
                     <div class="export-scope-desc">${escapeHtml(s.description)}</div>
                   </div>
                 </label>
               `).join('')}
             </div>

             <div class="export-checkbox-row">
               <label class="detail-checkbox-label">
                 <input type="checkbox" id="${id}-apply-filter" ${applyFilter ? 'checked' : ''} />
                 <span>Apply current list filters</span>
               </label>
               <label class="detail-checkbox-label">
                 <input type="checkbox" id="${id}-include-meta" ${includeMeta ? 'checked' : ''} />
                 <span>Include metadata (title, tags, stars)</span>
               </label>
             </div>`
        }

        <div class="export-preview" id="${id}-preview">
          <span class="export-preview-spinner"></span>
          Calculating...
        </div>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">Cancel</button>
          <button type="button" class="btn btn-primary" data-action="confirm" id="${id}-confirm">
            Export
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    // ----- Count preview -----
    const previewEl = overlay.querySelector(`#${id}-preview`);
    function refreshPreview() {
      // If exporting specific IDs, just show the count directly
      if (isSpecificExport) {
        const count = selectedIds.size;
        if (count === 0) {
          previewEl.innerHTML = `<strong style="color:var(--color-text-tertiary);">No items selected</strong>`;
        } else {
          previewEl.innerHTML = `<strong>${count}</strong> ${count === 1 ? 'entry' : 'entries'} will be exported.`;
        }
        previewEl.dataset.count = String(count);
        return;
      }

      const scope = currentScope();
      const useFilter = !!overlay.querySelector(`#${id}-apply-filter`).checked;
      const filter = useFilter && options.currentFilter ? options.currentFilter : {};
      previewEl.innerHTML = `<span class="export-preview-spinner"></span>Calculating...`;

      getConversationsByFilter(filter).then((items) => {
        const scoped = applyScopeFilter(items, scope);
        if (scoped.length === 0) {
          previewEl.innerHTML = `<strong style="color:var(--color-text-tertiary);">0 entries</strong> match this selection.`;
        } else {
          previewEl.innerHTML = `<strong>${scoped.length}</strong> ${scoped.length === 1 ? 'entry' : 'entries'} will be exported.`;
        }
        // Stash on the dialog so the confirm handler can read it.
        previewEl.dataset.count = String(scoped.length);
      }).catch((err) => {
        console.error('[exportDialog] preview failed:', err);
        previewEl.innerHTML = `<span style="color:var(--color-danger);">Failed to compute preview.</span>`;
        previewEl.dataset.count = '0';
      });
    }

    function currentScope() {
      const el = overlay.querySelector('input[name="export-scope"]:checked');
      return el ? el.value : 'untrained';
    }

    overlay.addEventListener('change', (e) => {
      // For specific ID export, only listen to include-meta changes
      if (isSpecificExport) {
        if (e.target.id === `${id}-include-meta`) {
          refreshPreview();
        }
        return;
      }
      if (
        e.target.matches('input[name="export-scope"]') ||
        e.target.id === `${id}-apply-filter` ||
        e.target.id === `${id}-include-meta`
      ) {
        refreshPreview();
      }
    });

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        closeExistingDialog();
        resolve(null);
        return;
      }
      const cancel = e.target.closest('[data-action="cancel"]');
      if (cancel) {
        closeExistingDialog();
        resolve(null);
        return;
      }
      const confirm = e.target.closest('[data-action="confirm"]');
      if (confirm) {
        // For specific ID export, skip scope/filter UI
        if (isSpecificExport) {
          confirm.disabled = true;
          confirm.textContent = 'Working...';

          Promise.resolve()
            .then(() => getConversationsByFilter({}))
            .then((items) => {
              const filtered = items.filter((item) => selectedIds.has(item.id));
              if (filtered.length === 0) {
                confirm.disabled = false;
                confirm.textContent = 'Export';
                previewEl.innerHTML = `<strong style="color:var(--color-text-tertiary);">Nothing to export.</strong>`;
                return null;
              }
              const jsonl = buildJsonl(filtered, { includeMeta: true });
              const filename = buildFilename('selected');
              downloadJsonl(filename, jsonl);
              return { scope: 'selected', includeMeta: true, count: filtered.length, filename };
            })
            .then((result) => {
              closeExistingDialog();
              resolve(result);
            })
            .catch((err) => {
              console.error('[exportDialog] export failed:', err);
              confirm.disabled = false;
              confirm.textContent = 'Export';
              previewEl.innerHTML = `<span style="color:var(--color-danger);">Export failed: ${escapeHtml(err && err.message || 'unknown error')}</span>`;
            });
          return;
        }

        const scope = currentScope();
        const useFilter = !!overlay.querySelector(`#${id}-apply-filter`).checked;
        const includeMeta = !!overlay.querySelector(`#${id}-include-meta`).checked;
        const filter = useFilter && options.currentFilter ? options.currentFilter : {};

        confirm.disabled = true;
        confirm.textContent = 'Working...';

        Promise.resolve()
          .then(() => getConversationsByFilter(filter))
          .then((items) => {
            const scoped = applyScopeFilter(items, scope);
            if (scoped.length === 0) {
              confirm.disabled = false;
              confirm.textContent = 'Export';
              // Surface an inline hint instead of producing an empty file
              previewEl.innerHTML = `<strong style="color:var(--color-text-tertiary);">Nothing to export.</strong>`;
              return null;
            }
            const jsonl = buildJsonl(scoped, { includeMeta });
            const filename = buildFilename(scope);
            downloadJsonl(filename, jsonl);
            return { scope, includeMeta, count: scoped.length, filename };
          })
          .then((result) => {
            closeExistingDialog();
            resolve(result);
          })
          .catch((err) => {
            console.error('[exportDialog] export failed:', err);
            confirm.disabled = false;
            confirm.textContent = 'Export';
            previewEl.innerHTML = `<span style="color:var(--color-danger);">Export failed: ${escapeHtml(err && err.message || 'unknown error')}</span>`;
          });
        return;
      }
    });

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeExistingDialog();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);

    refreshPreview();
  });
}

function closeExistingDialog() {
  const existing = document.getElementById(`export-dialog-${_dialogCounter}`);
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
}
