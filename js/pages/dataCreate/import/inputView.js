// js/pages/dataCreate/import/inputView.js - Bulk import: input step
//
// The first step of the import flow. The user drops a transcript (or
// uploads a .txt / .json file) into a big textarea and separates records
// with blank lines. A live counter tells them how many records the text
// currently yields.
//
// This module owns the input step's markup and its event wiring. It does
// NOT decide what happens on "预览" — that is the page shell's job, which
// passes it in as a callback.

import { escapeHtml } from '../../../components/layout.js';
import { alertDialog } from '../../../components/dialog.js';
import { mountExpandButton } from '../../../components/expandEditor.js';
import { splitJsonFile } from '../../../components/segmentEditor.js';
import { parseBulkText } from './parse.js';
import { importState } from './state.js';

/* ============================================================
   Markup
   ============================================================ */

/**
 * Render the input step.
 *
 * @param {{ count: number }} opts
 * @returns {string} HTML
 */
export function renderImportInput(opts = {}) {
  const count = Number(opts.count) || 0;
  return `
    <div class="card import-card">
      <p class="import-intro">
        粘贴大段文本或上传文件，一条记录之间用空行分隔（含全角空格的空行也算）。
        空行只在顶层切分：JSON 对象内部的空行不会拆散记录，大段导出原样粘贴即可。每条可以是 JSON 对象
        （或 JSON 数组 / JSONL）、角色前缀文本。
        一组内全是消息对象（{role, content}）会合并成一条对话；对话里的 system 是回合，
        不会自动填进 Main system prompt（仅记录自带的 systemPrompt 字段才填）。
        （<code>user:</code> / <code>assistant:</code> / <code>system:</code> / <code>thinking:</code>）、
        或纯文本。
      </p>
      <textarea id="import-text" class="import-text"
                placeholder="Paste here...&#10;&#10;user: Hello&#10;assistant: Hi there&#10;&#10;{&quot;title&quot;:&quot;Second record&quot;,&quot;turns&quot;:[{&quot;role&quot;:&quot;user&quot;,&quot;content&quot;:&quot;Hi&quot;}]}"
                spellcheck="false"
                rows="16">${escapeHtml(importState.rawText)}</textarea>
      <div class="import-actions">
        <label class="btn btn-secondary btn-small import-file-btn">
          Upload .txt / .json
          <input type="file" id="import-file" accept=".txt,.json,text/plain,application/json" hidden />
        </label>
        <button type="button" class="btn btn-primary" id="import-preview-btn"${count > 0 ? '' : ' disabled'}>Preview</button>
        <button type="button" class="btn btn-ghost btn-small" id="import-clear-btn">Clear</button>
      </div>
      <div class="import-count" id="import-count">${countLabel(count)}</div>
    </div>
  `;
}

/** The live counter text. */
export function countLabel(count) {
  const n = Number(count) || 0;
  if (n === 0) return 'Nothing to import yet.';
  return `Will import ${n} record${n === 1 ? '' : 's'}.`;
}

/* ============================================================
   File reading
   ============================================================ */

/**
 * Read an uploaded file into plain text.
 *
 * A .json file is split into one chunk per record and the chunks are
 * joined with a blank line, so a JSON array file lands in the textarea
 * already separated into importable blocks.
 *
 * @param {File} file
 * @returns {Promise<string>}
 */
export async function readImportFile(file) {
  const raw = await file.text();
  if (!/\.json$/i.test(file.name || '')) return raw;
  const parts = splitJsonFile(raw)
    .map((part) => String(part == null ? '' : part).trim())
    .filter(Boolean);
  return parts.join('\n\n');
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * Bind the input step's controls.
 *
 * @param {HTMLElement} root  #page-container
 * @param {object} hooks
 * @param {() => void} hooks.onPreview        User pressed "预览" — the
 *   shell parses the text and switches to the preview step.
 * @param {() => void} hooks.onRerender       The shell must redraw the
 *   page (used when the record count changes so the button's disabled
 *   state stays in sync).
 */
export function bindImportInput(root, hooks = {}) {
  const textarea = root.querySelector('#import-text');
  const countEl = root.querySelector('#import-count');
  const previewBtn = root.querySelector('#import-preview-btn');
  const clearBtn = root.querySelector('#import-clear-btn');
  const fileInput = root.querySelector('#import-file');

  /**
   * Refresh the counter + button state.
   *
   * The count comes from the same parseBulkText pipeline the preview uses
   * (silent, so typing broken JSON does not spam the console), so the
   * number here always matches what will be imported. Debounced because
   * counting is a full parse of the (possibly huge) textarea.
   */
  let countTimer = null;
  function refreshCountNow() {
    if (!textarea) return 0;
    const count = parseBulkText(textarea.value, { silent: true }).length;
    if (countEl) countEl.textContent = countLabel(count);
    if (previewBtn) previewBtn.disabled = count === 0;
    return count;
  }
  function refreshCount() {
    if (countTimer) clearTimeout(countTimer);
    countTimer = setTimeout(refreshCountNow, 200);
    return 0;
  }

  if (textarea) {
    textarea.addEventListener('input', () => {
      importState.rawText = textarea.value;
      refreshCount();
    });
    // The count is derived from the text, so recompute it on mount too
    // (the textarea may have been restored from state).
    refreshCountNow();
    mountExpandButton(textarea, { label: 'Bulk import' });
  }

  if (previewBtn) {
    previewBtn.addEventListener('click', () => {
      if (typeof hooks.onPreview === 'function') hooks.onPreview();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      importState.rawText = '';
      if (textarea) textarea.value = '';
      refreshCountNow();
      if (textarea) textarea.focus();
    });
  }

  if (fileInput) {
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const text = await readImportFile(file);
        if (!String(text || '').trim()) {
          await alertDialog('This file is empty — nothing to import.', { title: 'Empty file' });
          return;
        }
        importState.rawText = text;
        if (textarea) textarea.value = text;
        refreshCountNow();
      } catch (err) {
        console.error('[import] file read failed:', err);
        await alertDialog('Failed to read the file. Please try again.', { title: 'Read failed' });
      }
      fileInput.value = '';
    });
  }
}
