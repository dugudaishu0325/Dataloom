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
import { renderTurnCard } from '../../../components/turnCard.js';
import { mountFolderSelector } from '../../../components/folderSelector.js';
import { importState } from './state.js';

/** How many characters of the body to show in the list summary. */
const SUMMARY_LENGTH = 30;

/** Records above this count get a heads-up about the import taking a while. */
export const LARGE_BATCH_WARNING = 200;

/**
 * The mounted folder selector for the current preview step. Kept at
 * module scope so the page shell can destroy it before a re-render.
 */
let folderController = null;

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
          <label class="import-label" for="import-folder-name">Folder</label>
          <div class="import-folder-row">
            <input type="text" class="import-input" id="import-folder-name"
                   placeholder="Folder name"
                   value="${escapeHtml(importState.folderName)}" />
            <div class="folder-selector" id="import-folder-selector"></div>
          </div>
          <p class="import-hint">A folder with this name is reused if it already exists; otherwise a new one is created.</p>
        </div>

        <div class="import-field">
          <label class="import-label" for="import-tags">Shared tags</label>
          <input type="text" class="import-input" id="import-tags"
                 placeholder="e.g. imported, batch-a"
                 value="${escapeHtml(importState.tagText)}" />
          <p class="import-hint">Added to every record. Records keep their own tags too.</p>
        </div>

        <div class="import-field">
          <label class="import-label" for="import-system-prompt">Shared system prompt</label>
          <textarea class="import-textarea" id="import-system-prompt" rows="3"
                    placeholder="Applied to every record that does not define its own.">${escapeHtml(importState.systemPrompt)}</textarea>
        </div>
      </div>

      ${records.length > LARGE_BATCH_WARNING
        ? `<p class="import-warning">Importing ${records.length} records may take a few seconds.</p>`
        : ''}

      <div class="import-preview-body">
        <div class="import-record-list" id="import-record-list">
          ${records.map((record, i) => renderRecordRow(record, i, i === importState.selectedIndex)).join('')}
        </div>
        <div class="import-record-detail" id="import-record-detail">
          ${selected ? renderRecordDetail(selected) : '<p class="import-detail-empty">Nothing selected.</p>'}
        </div>
      </div>

      <div class="import-preview-actions">
        <button type="button" class="btn btn-ghost" id="import-back-btn">Back to editing</button>
        <button type="button" class="btn btn-primary" id="import-confirm-btn">
          Import ${records.length} record${records.length === 1 ? '' : 's'}
        </button>
      </div>
    </div>
  `;
}

/**
 * Render one row of the record list.
 *
 * @param {object} record
 * @param {number} index
 * @param {boolean} isSelected
 * @returns {string} HTML
 */
function renderRecordRow(record, index, isSelected) {
  const isJson = record.kind === 'json';
  const summary = recordSummary(record);
  const badge = isJson
    ? '<span class="import-badge import-badge-json">&#10003; json</span>'
    : '<span class="import-badge import-badge-text">&#9675; text</span>';
  const tags = record.tags && record.tags.length > 0
    ? `<span class="import-record-tags">Recognized tags: ${escapeHtml(record.tags.join(', '))}</span>`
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
 * @param {object} record
 * @returns {string}
 */
export function recordSummary(record) {
  if (!record) return '';
  if (record.title) return record.title;
  const body = recordBody(record);
  if (!body) return '(empty)';
  const firstLine = body.split('\n').find((line) => line.trim()) || '';
  const flat = firstLine.trim();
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
 * @param {object} record
 * @returns {string} HTML
 */
export function renderRecordDetail(record) {
  if (!record) return '<p class="import-detail-empty">Nothing selected.</p>';

  const turns = record.turns || [];
  let body;
  if (turns.length > 0) {
    body = `<div class="import-detail-turns">${turns
      .map((turn, i) => renderTurnCard(turn, i, turns.length, { editable: false, readonly: true }))
      .join('')}</div>`;
  } else {
    body = `<pre class="import-detail-raw">${escapeHtml(recordBody(record))}</pre>`;
  }

  const meta = [];
  if (record.title) meta.push(`<span class="import-detail-meta-item">Title: ${escapeHtml(record.title)}</span>`);
  if (record.systemPrompt) meta.push('<span class="import-detail-meta-item">Own system prompt: yes</span>');
  if (record.tags && record.tags.length > 0) {
    meta.push(`<span class="import-detail-meta-item">Tags: ${escapeHtml(record.tags.join(', '))}</span>`);
  }
  if (record.error) {
    meta.push(`<span class="import-detail-meta-item import-detail-meta-error">${escapeHtml(record.error)}</span>`);
  }

  return `
    <div class="import-detail-head">
      <span class="import-detail-label">Record ${record.index + 1}</span>
      ${meta.length > 0 ? `<div class="import-detail-meta">${meta.join('')}</div>` : ''}
    </div>
    ${body}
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

  // --- Record list: click a row to swap the detail pane ---
  if (listEl) {
    listEl.addEventListener('click', (e) => {
      const row = e.target.closest('[data-record-index]');
      if (!row) return;
      const index = Number(row.dataset.recordIndex);
      if (!Number.isInteger(index) || index < 0 || index >= (importState.records || []).length) return;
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
      if (typeof hooks.onBack === 'function') hooks.onBack();
    });
  }
  if (confirmBtn) {
    confirmBtn.addEventListener('click', () => {
      if (typeof hooks.onConfirm === 'function') hooks.onConfirm();
    });
  }
}

/** Destroy the preview step's folder selector (called before re-rendering). */
export function destroyImportPreview() {
  if (folderController && typeof folderController.destroy === 'function') {
    try { folderController.destroy(); } catch (_) { /* ignore */ }
  }
  folderController = null;
}
