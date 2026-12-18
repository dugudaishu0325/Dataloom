// js/pages/dataCreate/import/previewView.js - Bulk import: preview step
//
// The second step of the import flow. The user reviews what was parsed
// before anything touches the database:
//
//   - the shared settings (target folder, shared tags, shared system prompt)
//   - a list of every parsed record on the left
//   - the selected record's full content on the right
//
// Clicking a record in the list swaps the detail pane without re-rendering
// the whole page, so the list does not flicker while browsing.

import { escapeHtml } from '../../../components/layout.js';
import { recordFormat, reparseBlock, replaceBlockRecords } from './parse.js';
export { recordFormat } from './parse.js';
import { mountFolderSelector } from '../../../components/folderSelector.js';
import { importState } from './state.js';
import { t } from '../../../i18n.js';

/** How many characters of the body to show in the list summary. */
const SUMMARY_LENGTH = 30;

/** Records above this count get a heads-up about the import taking a while. */
export const LARGE_BATCH_WARNING = 200;

/**
 * The mounted folder selector for the current preview step. Kept at
 * module scope so the page shell can destroy it before a re-render.
 */
let folderController = null;
let flushPendingEdit = null;

/* ============================================================
   Markup
   ============================================================ */

/**
 * Render the preview step.
 *
 * @returns {string} HTML
 */
export function renderImportPreview() {
  const records = importState.records || [];
  const selected = records[importState.selectedIndex] || null;

  return `
    <div class="card import-preview-card">
      <div class="import-preview-meta">
        <div class="import-field">
          <label class="import-label" for="import-folder-name">${t('importPreview.folder')}</label>
          <div class="import-folder-row">
            <input type="text" class="import-input" id="import-folder-name"
                   placeholder="${t('importPreview.folderNamePlaceholder')}"
                   value="${escapeHtml(importState.folderName)}" />
            <div class="folder-selector" id="import-folder-selector"></div>
          </div>
          <p class="import-hint">${t('importPreview.folderHint')}</p>
          <p class="import-hint">${t('importPreview.blockEditHint')}</p>
        </div>

        <div class="import-field">
          <label class="import-label" for="import-tags">${t('importPreview.sharedTags')}</label>
          <input type="text" class="import-input" id="import-tags"
                 placeholder="${t('importPreview.sharedTagsPlaceholder')}"
                 value="${escapeHtml(importState.tagText)}" />
          <p class="import-hint">${t('importPreview.sharedTagsHint')}</p>
        </div>

        <div class="import-field">
          <label class="import-label" for="import-system-prompt">${t('importPreview.sharedSystemPrompt')}</label>
          <textarea class="import-textarea" id="import-system-prompt" rows="3"
                    placeholder="${t('importPreview.sharedSystemPromptPlaceholder')}">${escapeHtml(importState.systemPrompt)}</textarea>
        </div>
      </div>

      ${records.length > LARGE_BATCH_WARNING
        ? `<p class="import-warning">${t('importPreview.largeBatchWarning', { count: records.length })}</p>`
        : ''}

      <div class="import-preview-body">
        <div class="import-record-list" id="import-record-list">
          ${records.map((record, i) => renderRecordRow(record, i, i === importState.selectedIndex)).join('')}
        </div>
        <div class="import-record-detail" id="import-record-detail">
          ${selected ? renderRecordDetail(selected) : `<p class="import-detail-empty">${t('importPreview.nothingSelected')}</p>`}
        </div>
      </div>

      <div class="import-preview-actions">
        <button type="button" class="btn btn-ghost" id="import-back-btn">${t('importPreview.backToEditing')}</button>
        <button type="button" class="btn btn-primary" id="import-confirm-btn">
          ${t('importPreview.importCount', { count: records.length })}
        </button>
      </div>
    </div>
  `;
}

/**
 * Render one row of the record list.
 *
 * The format badge is a compact letter (J / T) — the list is narrow, so
 * the full "✓ json" label belongs in the detail pane's corner badge.
 * The `title` attribute keeps the long form available on hover.
 *
 * @param {object} record
 * @param {number} index
 * @param {boolean} isSelected
 * @returns {string} HTML
 */
function renderRecordRow(record, index, isSelected) {
  const summary = recordSummary(record);
  const badge = renderFormatBadge(record, true);
  const tags = record.tags && record.tags.length > 0
    ? `<span class="import-record-tags">${t('importPreview.recognizedTags', { tags: escapeHtml(record.tags.join(', ')) })}</span>`
    : '';
  const problem = record.error
    ? `<span class="import-record-problem">${escapeHtml(record.error)}</span>`
    : '';
  return `
    <button type="button" class="import-record-row${isSelected ? ' is-selected' : ''}"
            data-record-index="${index}" aria-pressed="${isSelected ? 'true' : 'false'}">
      <span class="import-record-index">${index + 1}.</span>
      <span class="import-record-main">
        <span class="import-record-summary">${escapeHtml(summary)}</span>
        <span class="import-record-meta">${badge}${tags}</span>
        ${problem}
      </span>
    </button>
  `;
}

/**
 * A short one-line description of a record for the list.
 *
 * The source depends on the record's shape:
 *   - a JSON record with a title shows the title
 *   - a JSON record without one shows the start of its content
 *   - a plain-text record shows the start of its body
 *
 * @param {object} record
 * @returns {string}
 */
export function recordSummary(record) {
  if (!record) return '';
  if (record.title) return record.title;
  const body = recordBody(record);
  if (!body) return t('common.empty');
  return truncateSummary(body);
}

/**
 * Shorten a body to a single-line summary.
 *
 * Newlines collapse to spaces so a multi-line body still reads as one
 * line in the narrow list column.
 *
 * @param {string} text
 * @returns {string}
 */
function truncateSummary(text) {
  const flat = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return flat.length > SUMMARY_LENGTH ? `${flat.slice(0, SUMMARY_LENGTH)}…` : flat;
}

/**
 * The plain-text body of a record, whichever shape it has.
 *
 * @param {object} record
 * @returns {string}
 */
export function recordBody(record) {
  if (!record) return '';
  if (record.content) return record.content;
  const turns = record.turns || [];
  for (const turn of turns) {
    if (turn.content) return turn.content;
  }
  return '';
}

/* ============================================================
   Detail pane
   ============================================================ */

/**
 * Render the detail pane for one record.
 *
 * The raw source is editable for both JSON and text records. Format,
 * metadata and errors live in a separate fragment to preserve the cursor.
 *
 * @param {object} record
 * @returns {string} HTML
 */
export function renderRecordDetail(record) {
  if (!record) return `<p class="import-detail-empty">${t('importPreview.nothingSelected')}</p>`;
  return `
    <div class="import-detail-status">${renderDetailStatus(record)}</div>
    <div class="import-detail-editor">
      <label class="import-detail-editor-hint" for="import-detail-text">${t('importPreview.editorHint')}</label>
      <textarea class="import-detail-text" id="import-detail-text" rows="16"
                spellcheck="false">${escapeHtml(record.raw == null ? '' : record.raw)}</textarea>
    </div>
  `;
}

function renderFormatBadge(record, compact = false) {
  const format = recordFormat(record);
  const variant = format === 'json-broken' ? 'broken' : format;
  const label = format === 'json' ? '✓ json' : format === 'json-broken' ? t('importPreview.jsonBroken') : '○ TEXT';
  const symbol = format === 'json' ? 'J' : format === 'json-broken' ? '⚠' : 'T';
  return `<span class="import-badge import-badge-${variant}" title="${label}" aria-label="${label}">${compact ? symbol : label}</span>`;
}

/** Status is replaced independently so typing never recreates the textarea. */
function renderDetailStatus(record) {
  const meta = [];
  if (record.title) meta.push(`<span class="import-detail-meta-item">${t('importPreview.detailTitle', { title: escapeHtml(record.title) })}</span>`);
  if (record.systemPrompt) meta.push(`<span class="import-detail-meta-item">${t('importPreview.ownSystemPrompt')}</span>`);
  if (record.tags && record.tags.length > 0) {
    meta.push(`<span class="import-detail-meta-item">${t('importPreview.detailTags', { tags: escapeHtml(record.tags.join(', ')) })}</span>`);
  }
  const errorPanel = recordFormat(record) === 'json-broken'
    ? `<div class="import-detail-error">
        <div class="import-detail-error-title">${escapeHtml(record.error)}</div>
        <div class="import-detail-error-hint">${t('importPreview.errorHint')}</div>
      </div>`
    : '';

  return `
    <div class="import-detail-head">
      <span class="import-detail-label">${t('importPreview.recordN', { index: record.index + 1 })}</span>
      ${meta.length > 0 ? `<div class="import-detail-meta">${meta.join('')}</div>` : ''}
      ${renderFormatBadge(record)}
    </div>
    ${errorPanel}
  `;
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * Bind the preview step's controls.
 *
 * @param {HTMLElement} root  #page-container
 * @param {object} hooks
 * @param {() => void} hooks.onBack    User pressed "Back to editing".
 * @param {() => void} hooks.onConfirm User pressed the import button.
 * @param {object[]} [hooks.folders]   Existing folders for the picker.
 */
export function bindImportPreview(root, hooks = {}) {
  const listEl = root.querySelector('#import-record-list');
  const detailEl = root.querySelector('#import-record-detail');
  const backBtn = root.querySelector('#import-back-btn');
  const confirmBtn = root.querySelector('#import-confirm-btn');
  const folderInput = root.querySelector('#import-folder-name');
  const tagInput = root.querySelector('#import-tags');
  const promptInput = root.querySelector('#import-system-prompt');
  const folderHost = root.querySelector('#import-folder-selector');

  let editTimer = null;

  /** Re-render every row (used when an edit changes the record count). */
  function renderList() {
    if (!listEl) return;
    listEl.innerHTML = (importState.records || [])
      .map((record, i) => renderRecordRow(record, i, i === importState.selectedIndex))
      .join('');
  }

  /**
   * Apply the detail textarea to the batch at BLOCK granularity.
   *
   * The selected record's blockIndex group is reparsed as a whole and
   * spliced back via replaceBlockRecords (which renumbers). The list is
   * rebuilt because the record count may have changed; the detail
   * textarea itself is never recreated, so typing keeps the cursor.
   */
  const applyEdit = () => {
    editTimer = null;
    const textarea = detailEl && detailEl.querySelector('#import-detail-text');
    const index = importState.selectedIndex;
    const current = importState.records && importState.records[index];
    if (!textarea || !current) return;
    const fresh = reparseBlock(textarea.value, index, current.blockIndex);
    importState.records = replaceBlockRecords(importState.records, current.blockIndex, fresh);
    // Keep the selection on the first record of the edited block.
    const firstOfBlock = importState.records.findIndex((r) => r.blockIndex === current.blockIndex);
    if (firstOfBlock >= 0) importState.selectedIndex = firstOfBlock;
    const selected = importState.records[importState.selectedIndex];
    renderList();
    const status = detailEl.querySelector('.import-detail-status');
    if (status && selected) status.innerHTML = renderDetailStatus(selected);
  };
  const flushEdit = () => {
    if (editTimer) {
      clearTimeout(editTimer);
      applyEdit();
    }
  };
  flushPendingEdit = flushEdit;
  if (detailEl) {
    detailEl.addEventListener('input', (event) => {
      if (!event.target.closest('#import-detail-text')) return;
      if (editTimer) clearTimeout(editTimer);
      editTimer = setTimeout(applyEdit, 250);
    });
  }

  // --- Record list: click a row to swap the detail pane ---
  if (listEl) {
    listEl.addEventListener('click', (e) => {
      const row = e.target.closest('[data-record-index]');
      if (!row) return;
      const index = Number(row.dataset.recordIndex);
      if (!Number.isInteger(index) || index < 0 || index >= (importState.records || []).length) return;
      flushEdit();
      importState.selectedIndex = index;
      // Repaint just the list selection + the detail pane; a full rerender
      // would blow away the scroll position and make browsing feel jumpy.
      listEl.querySelectorAll('[data-record-index]').forEach((el) => {
        const isSel = Number(el.dataset.recordIndex) === index;
        el.classList.toggle('is-selected', isSel);
        el.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      });
      if (detailEl) detailEl.innerHTML = renderRecordDetail(importState.records[index]);
    });
  }

  // --- Shared settings ---
  if (folderInput) {
    folderInput.addEventListener('input', () => {
      importState.folderName = folderInput.value;
      // Typing a name means "create or reuse by name" — clear the picked id.
      if (importState.folderId != null) {
        importState.folderId = null;
        if (folderController) folderController.setSelected(null);
      }
    });
  }
  if (tagInput) {
    tagInput.addEventListener('input', () => {
      importState.tagText = tagInput.value;
    });
  }
  if (promptInput) {
    promptInput.addEventListener('input', () => {
      importState.systemPrompt = promptInput.value;
    });
  }

  // --- Existing-folder picker ---
  if (folderHost) {
    folderController = mountFolderSelector({
      container: folderHost,
      allFolders: (hooks.folders || []).slice(),
      selectedId: importState.folderId,
      onChange: (id) => {
        importState.folderId = id == null ? null : id;
        // Show the picked folder's name in the text field so the two
        // controls never disagree about where the records will land.
        const picked = (hooks.folders || []).find((f) => f.id === id);
        if (picked) {
          importState.folderName = picked.name;
          if (folderInput) folderInput.value = picked.name;
        } else if (id == null) {
          importState.folderName = '';
          if (folderInput) folderInput.value = '';
        }
      },
    });
  }

  // --- Actions ---
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      flushEdit();
      if (typeof hooks.onBack === 'function') hooks.onBack();
    });
  }
  if (confirmBtn) {
    confirmBtn.addEventListener('click', () => {
      flushEdit();
      if (typeof hooks.onConfirm === 'function') hooks.onConfirm();
    });
  }
}

/**
 * Rebuild the input text from the (possibly edited) records.
 *
 * Block granularity: each source block contributes its current raw text
 * exactly once, in block order — records expanded from a JSON array
 * block share one raw and must not be duplicated on the way back.
 */
export function syncRecordsToRawText() {
  const seen = new Set();
  importState.rawText = (importState.records || []).filter((record, index) => {
    const key = record.blockIndex == null ? `record:${index}` : record.blockIndex;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((record) => record.raw == null ? '' : record.raw).join('\n\n');
}

/** Destroy the preview step's folder selector (called before re-rendering). */
export function destroyImportPreview() {
  if (flushPendingEdit) flushPendingEdit();
  flushPendingEdit = null;
  if (folderController && typeof folderController.destroy === 'function') {
    try { folderController.destroy(); } catch (_) { /* ignore */ }
  }
  folderController = null;
}
