// js/pages/dataDetail/splitDialog.js - Split form
//
// Opened from the "Split here" divider between two turns on the Detail
// page. Asks for the new entry's title, system prompt and tags (all
// pre-filled from the original), then resolves with the collected values.
// The actual DB writes stay in dataDetail.js.

import { escapeHtml } from '../../components/layout.js';
import { mountTagSelector } from '../../components/tagSelector.js';
import { defaultSplitTitle } from './mergeSplitUtils.js';
import { t } from '../../i18n.js';

/**
 * Open the split dialog.
 *
 * @param {object} opts
 * @param {object} opts.record    the entry being split
 * @param {number} opts.splitIdx  index of the first turn that moves to the new entry
 * @param {Array}  opts.tags      all tag records (id, name, color)
 * @returns {Promise<{title: string, systemPrompt: string, tags: number[]} | null>}
 */
export function openSplitDialog({ record, splitIdx, tags = [] } = {}) {
  return new Promise((resolve) => {
    if (!record) { resolve(null); return; }
    const existing = document.getElementById('split-dialog-overlay');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    const turns = record.conversations || [];
    const movingCount = Math.max(0, turns.length - splitIdx);

    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'split-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-split" role="dialog" aria-modal="true" aria-labelledby="split-dialog-title">
        <h3 class="dialog-title" id="split-dialog-title">${t('splitDialog.title')}</h3>
        <p class="dialog-message">
          ${t('splitDialog.message', { from: splitIdx + 1, to: turns.length, count: movingCount, keep: splitIdx })}
        </p>
        <label class="dialog-label split-field">
          <span>${t('common.title')}</span>
          <input type="text" class="dialog-input" data-role="split-title"
                 value="${escapeHtml(defaultSplitTitle(record.title))}" />
        </label>
        <label class="dialog-label split-field">
          <span>${t('detailPage.systemPromptLabel')}</span>
          <textarea class="dialog-input split-system-input" data-role="split-prompt"
                    rows="3">${escapeHtml(record.systemPrompt || '')}</textarea>
        </label>
        <div class="split-field">
          <span class="dialog-label">${t('common.tags')}</span>
          <div class="tag-selector" data-role="split-tags"></div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">${t('common.cancel')}</button>
          <button type="button" class="btn btn-primary" data-action="confirm">${t('splitDialog.split')}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const titleInput = overlay.querySelector('[data-role="split-title"]');
    const promptInput = overlay.querySelector('[data-role="split-prompt"]');
    const tagsHost = overlay.querySelector('[data-role="split-tags"]');
    let selectedTags = Array.isArray(record.tags) ? record.tags.slice() : [];
    const tagController = tagsHost
      ? mountTagSelector({
        container: tagsHost,
        allTags: tags || [],
        selectedIds: selectedTags,
        onChange: (ids) => { selectedTags = ids.slice(); },
      })
      : null;

    function close(result) {
      document.removeEventListener('keydown', onKey);
      if (tagController) tagController.destroy();
      overlay.remove();
      resolve(result);
    }

    const onKey = (ev) => {
      if (ev.key === 'Escape') close(null);
    };
    document.addEventListener('keydown', onKey);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { close(null); return; }
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'cancel') { close(null); return; }
      if (btn.dataset.action === 'confirm') {
        const title = (titleInput.value || '').trim();
        if (!title) {
          titleInput.classList.add('input-error');
          titleInput.focus();
          return;
        }
        close({
          title,
          systemPrompt: promptInput.value || '',
          tags: selectedTags.slice(),
        });
      }
    });

    setTimeout(() => {
      if (titleInput) { titleInput.focus(); titleInput.select(); }
    }, 0);
  });
}
