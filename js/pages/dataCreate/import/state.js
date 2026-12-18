// js/pages/dataCreate/import/state.js - Bulk import flow state
//
// One mutable object describing the whole import flow:
//
//   phase       'input' | 'preview' | 'importing'
//   rawText     the textarea contents (kept here so switching phases and
//               going back to editing never loses the user's text)
//   records     the parsed records (see parse.js for the record shape)
//   folderName  the target folder name typed by the user
//   folderId    set when the user picked an existing folder; null means
//               "create or reuse a folder named folderName"
//   tagText     the shared tags field (space / comma separated names)
//   systemPrompt the shared system prompt applied to every record
//   selectedIndex  which record the preview detail pane is showing
//   progress    done / total counts while importing
//
// This state is deliberately separate from the manual-mode state in
// ../state.js: that one describes a SINGLE conversation being edited,
// this one describes a BATCH of records moving through a pipeline.

import { t } from '../../../i18n.js';

/** Default folder name: "Import YYYY-MM-DD HH:mm" in local time. */
export function defaultFolderName(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return t('importInput.defaultFolderName', { stamp: `${y}-${m}-${d} ${hh}:${mm}` });
}

/** A fresh import state for every page enter. */
export function initialImportState() {
  return {
    phase: 'input',
    rawText: '',
    records: [],
    folderName: defaultFolderName(),
    folderId: null,
    tagText: '',
    systemPrompt: '',
    selectedIndex: 0,
    progress: { done: 0, total: 0 },
    failures: [],
  };
}

/**
 * The single shared import state object. Kept as ONE mutable object for
 * the life of the module (like ../state.js) so importers can hold a
 * reference to it without worrying about a stale copy.
 */
export const importState = initialImportState();

/** Reset every field to the page-enter snapshot, in place. */
export function resetImportState() {
  const fresh = initialImportState();
  for (const key of Object.keys(fresh)) importState[key] = fresh[key];
}

/**
 * Split the shared tag field into individual tag names.
 *
 * Accepts spaces, ASCII commas, full-width commas and the Chinese
 * enumeration comma as separators, so "a, b、c" and "a b c" are the same
 * input.
 *
 * @param {string} text
 * @returns {string[]} trimmed, de-duplicated names (case preserved)
 */
export function parseTagNames(text) {
  const raw = String(text == null ? '' : text);
  return raw
    .split(/[\s,，、]+/)
    .map((name) => name.trim())
    .filter(Boolean)
    .filter((name, i, all) => all.findIndex((n) => n.toLowerCase() === name.toLowerCase()) === i);
}
