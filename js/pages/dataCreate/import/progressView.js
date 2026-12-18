// js/pages/dataCreate/import/progressView.js - Bulk import: progress step
//
// The third step of the import flow: a read-only panel that shows how
// many records have been written so far. The page shell owns the import
// run itself (see importer.js); this module only renders the counter.

import { importState } from './state.js';
import { t } from '../../../i18n.js';

/**
 * Render the progress panel.
 *
 * @returns {string} HTML
 */
export function renderImportProgress() {
  const { done, total } = importState.progress || { done: 0, total: 0 };
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return `
    <div class="card import-progress-card">
      <p class="import-progress-text" id="import-progress-text" role="status">
        ${t('importProgress.importing', { done, total })}
      </p>
      <div class="import-progress-bar" role="progressbar"
           aria-valuenow="${done}" aria-valuemin="0" aria-valuemax="${total}">
        <div class="import-progress-fill" style="width: ${percent}%"></div>
      </div>
      <p class="import-hint">${t('importProgress.keepOpen')}</p>
    </div>
  `;
}

/**
 * Update the progress panel in place (no full re-render, so the bar
 * animates smoothly).
 *
 * @param {number} done
 * @param {number} total
 */
export function updateImportProgress(done, total) {
  const text = document.getElementById('import-progress-text');
  if (text) text.textContent = t('importProgress.importing', { done, total });
  const bar = document.querySelector('.import-progress-bar');
  if (bar) {
    bar.setAttribute('aria-valuenow', String(done));
    bar.setAttribute('aria-valuemax', String(total));
  }
  const fill = document.querySelector('.import-progress-fill');
  if (fill) {
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;
    fill.style.width = `${percent}%`;
  }
}
