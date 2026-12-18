// js/pages/dataCreate.js - New conversation page (route shell)
//
// The page has two modes; each lives in its own module under
// js/pages/dataCreate/ (all sharing state.js):
//
//   manualMode.js  metadata card + turn editor stack + tag/folder selectors
//   aiAssist.js    AI Assist card (Manual mode only), fills the form
//   import/        bulk import: input step, preview step, batch writer
//
// This file owns what is shared: mode tabs, the Cancel flow (FAB in
// manual mode, footer in import mode), the root delegated click handler,
// and the page lifecycle (reset on enter, mount).

import { addConversation, getAllTags, getAllFolders, getAllAPIs } from '../services/db.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import { mountEditFab } from '../components/editFab.js';
import { renderLockToggleButton } from '../components/lockBadge.js';
import { state, resetState } from './dataCreate/state.js';
import {
  renderManualMode,
  bindManualEvents,
  refreshTurnExpandButtons,
  collectSavedTagIds,
} from './dataCreate/manualMode.js';
import { removePendingTag, refreshPendingTags, resolveDefaultAiApiId } from './dataCreate/aiAssist.js';
import { parseBulkText } from './dataCreate/import/parse.js';
import { importState, resetImportState } from './dataCreate/import/state.js';
import { renderImportInput, bindImportInput } from './dataCreate/import/inputView.js';
import { renderImportPreview, bindImportPreview, destroyImportPreview, syncRecordsToRawText } from './dataCreate/import/previewView.js';
import { renderImportProgress, updateImportProgress } from './dataCreate/import/progressView.js';
import { importBatch } from './dataCreate/import/importer.js';
import { parseTagNames } from './dataCreate/import/state.js';
import { saveCurrentFolderId } from './dataList/state.js';
import { t } from '../i18n.js';

/* ============================================================
   Page markup
   ============================================================ */

/**
 * Render the body of the current mode.
 *
 * Manual mode owns its own Save pill (see mountFab), so it renders no
 * footer. Import mode renders its own step-specific actions, plus a
 * Cancel button that is always available.
 */
function renderModeBody() {
  if (state.mode === 'manual') return renderManualMode();

  if (importState.phase === 'preview') return renderImportPreview();
  if (importState.phase === 'importing') return renderImportProgress();

  return renderImportInput({ count: parseBulkText(importState.rawText, { silent: true }).length });
}

function render() {
  return `
    <section class="create-page">
      <!-- Mode tabs -->
      <div class="create-tabs" role="tablist">
        <button type="button" class="create-tab ${state.mode === 'manual' ? 'is-active' : ''}"
                data-action="set-mode" data-mode="manual" role="tab"
                aria-selected="${state.mode === 'manual'}">${t('createPage.manualTab')}</button>
        <button type="button" class="create-tab ${state.mode === 'import' ? 'is-active' : ''}"
                data-action="set-mode" data-mode="import" role="tab"
                aria-selected="${state.mode === 'import'}">${t('createPage.importTab')}</button>
      </div>

      ${renderModeBody()}

      ${state.mode === 'manual'
        ? '<div id="create-edit-fab-host"></div>'
        : `<!-- Footer (import mode keeps the plain Cancel row) -->
      <div class="detail-footer">
        <button type="button" class="btn btn-ghost" id="create-cancel-btn" data-action="create-cancel">${t('common.cancel')}</button>
      </div>`}
    </section>
  `;
}

/* ============================================================
   Rerender
   ============================================================ */

function rerender() {
  const container = document.getElementById('page-container');
  if (!container) return;
  // Tear down tag / folder selector controllers before swapping innerHTML
  // (they hold document-level listeners + popover roots).
  if (state.tagController && typeof state.tagController.destroy === 'function') {
    try { state.tagController.destroy(); } catch (_) { /* ignore */ }
    state.tagController = null;
  }
  if (state.folderController && typeof state.folderController.destroy === 'function') {
    try { state.folderController.destroy(); } catch (_) { /* ignore */ }
    state.folderController = null;
  }
  // The import preview mounts its own folder selector; it holds a
  // document-level listener and a popover root, so it must be torn down
  // before the DOM it lives in is swapped out.
  destroyImportPreview();
  const tagHost = container.querySelector('#create-tag-selector');
  if (tagHost && tagHost.dataset.tagSelectorId) delete tagHost.dataset.tagSelectorId;
  const folderHost = container.querySelector('#create-folder-selector');
  if (folderHost && folderHost.dataset.folderSelectorId) delete folderHost.dataset.folderSelectorId;
  container.innerHTML = render();
  // Mode tabs live inside the replaced HTML; bind first so the
  // delegated root handler exists before mountFab/sync touch the DOM.
  // (bindEvents guards the root listener against duplicates.)
  bindEvents();
  mountFab();
}

/* ============================================================
   Floating Save pill
   ============================================================ */

// Manual mode only: New Data is always editing, so there is no toggle
// button and no Cancel — just a persistent Save. Paste mode keeps its own
// footer row.
function mountFab() {
  const host = document.getElementById('create-edit-fab-host');
  if (!host) return;
  if (state.mode !== 'manual') {
    host.innerHTML = '';
    return;
  }
  mountEditFab({
    host,
    isEditing: true,
    toggle: false,
    includeDelete: false,
    includeCancel: false,
    canSave: !state.saving,
    saving: state.saving,
    disabled: false,
    callbacks: {
      onAction: (action) => {
        if (action !== 'save') return;
        const root = document.getElementById('page-container');
        onCreateSave(root);
      },
    },
  });
}

/* ============================================================
   Cancel / Save
   ============================================================ */

async function onCreateCancel(root) {
  const hasContent = state.title || state.tags.length > 0 ||
    state.turns.some((t) => t.content || t.thinking) ||
    (state.mode === 'import' && (importState.rawText.trim() !== '' || importState.records.length > 0));
  if (hasContent) {
    const ok = await confirmDialog(t('createPage.discardMessage'), {
      title: t('createPage.discardTitle'),
      confirmText: t('createPage.discard'),
      confirmVariant: 'danger',
    });
    if (!ok) return;
  }
  window.DataLoom.navigateTo('dataList', { replace: true });
}

async function onCreateSave(root) {
  if (state.saving) return;
  const saveBtn = root ? root.querySelector('#create-save-btn') : null;
  const titleToSave = state.title;
  const turnsToSave = state.turns.filter((t) => t.content && t.content.trim());

  if (!titleToSave || !titleToSave.trim()) {
    await alertDialog(t('createPage.titleRequiredMessage'), { title: t('createPage.titleRequired') });
    return;
  }
  if (turnsToSave.length === 0) {
    await alertDialog(t('createPage.noTurnsMessage'), { title: t('createPage.noTurns') });
    return;
  }

  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = t('createPage.saving');
  }
  state.saving = true;
  mountFab();
  try {
    // Manual + AI assist: persist the kept pending new tags, then merge
    // with the selected tag ids (collectSavedTagIds clears the pending list
    // and returns the final id list).
    const tagIdsToSave = await collectSavedTagIds();
    refreshPendingTags();
    await addConversation({
      title: titleToSave.trim(),
      systemPrompt: state.systemPrompt || '',
      conversations: turnsToSave.map((t) => ({
        role: t.role,
        content: t.content || '',
        // thinking only persists for assistant turns; force-empty for
        // user / system so the DB doesn't keep stale values from before
        // this rule existed.
        thinking: t.role === 'assistant' ? (t.thinking || '') : '',
      })),
      tags: tagIdsToSave,
      starRating: state.starRating || 0,
      trained: !!state.trained,
      folderId: state.folderId == null ? null : state.folderId,
      // pass the user-set lock flag through to the new record. The user
      // can always toggle it from the detail page after save.
      locked: !!state.locked,
    });

    const listMod = window.__dataListModule;
    if (listMod && typeof listMod.refresh === 'function') {
      await listMod.refresh();
    }
    if (saveBtn) saveBtn.textContent = t('createPage.saved');
    state.saving = false;
    mountFab();
    setTimeout(() => {
      window.DataLoom.navigateTo('dataList', { replace: true });
    }, 350);
  } catch (err) {
    console.error('[create] save failed:', err);
    state.saving = false;
    mountFab();
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = t('common.save');
    }
    await alertDialog(t('createPage.saveFailed'), { title: t('common.error') });
  }
}

/* ============================================================
   Event wiring
   ============================================================ */

// Module-scoped handler reference so we can re-attach the root delegated
// click listener on every bindEvents() call without stacking duplicates.
// Root delegated handlers survive #page-container innerHTML replacement
// (only the children change, not the root element), so they must be bound
// exactly once per page lifetime.
let _rootClickHandler = null;

function bindEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // --- Root delegated handlers: bind once per page lifetime. ---
  // The root element (#page-container) itself is preserved across re-renders
  // (mode toggle, import step change), so re-binding would fire handlers
  // multiple times. Only the inner HTML is replaced, so we use a single
  // delegated click handler that dispatches by [data-action].
  if (!_rootClickHandler) {
    _rootClickHandler = (e) => {
      // Mode tab switch (manual / import). rerender() rebinds
      // mode-specific listeners itself, so no extra bindEvents() here.
      const tab = e.target.closest('[data-action="set-mode"]');
      if (tab) {
        const newMode = tab.dataset.mode;
        if (newMode === state.mode) return;
        state.mode = newMode;
        rerender();
        return;
      }

      // Footer buttons (import mode only — manual mode uses the FAB)
      const cancelBtn = e.target.closest('[data-action="create-cancel"]');
      if (cancelBtn) {
        e.preventDefault();
        onCreateCancel(root);
        return;
      }

      // Removing a pending AI new-tag chip (delegated on root, survives card re-render)
      const aiRemove = e.target.closest('[data-action="ai-remove-new-tag"]');
      if (aiRemove) {
        e.preventDefault();
        removePendingTag(aiRemove.dataset.tagName);
        return;
      }
    };
    root.addEventListener('click', _rootClickHandler);
  }

  // Mode-specific bindings (always re-bind; children are recreated on rerender)
  if (state.mode === 'manual') {
    bindManualEvents(root);
  } else {
    bindImportStep(root);
  }
}

/* ============================================================
   Bulk import flow
   ============================================================ */

/**
 * Wire the controls of the current import step.
 *
 * The three steps (input / preview / importing) have their own modules;
 * this dispatches to the right one.
 *
 * @param {HTMLElement} root  #page-container
 */
async function bindImportStep(root) {
  if (importState.phase === 'importing') return; // progress view is read-only

  if (importState.phase === 'preview') {
    bindImportPreview(root, {
      folders: state.availableFolders || [],
      onBack: () => {
        syncRecordsToRawText();
        importState.phase = 'input';
        importState.selectedIndex = 0;
        rerender();
      },
      onConfirm: () => startBulkImport(root),
    });
    return;
  }

  bindImportInput(root, {
    onPreview: async () => {
      const records = parseBulkText(importState.rawText);
      if (records.length === 0) {
        await alertDialog(t('createPage.nothingToImportMessage'), { title: t('createPage.nothingToImport') });
        return;
      }
      // Refresh the folder list so the picker shows folders created since
      // the page was opened.
      try {
        state.availableFolders = await getAllFolders();
      } catch (err) {
        console.warn('[import] could not refresh folders:', err);
      }
      importState.records = records;
      importState.selectedIndex = 0;
      importState.phase = 'preview';
      rerender();
    },
  });
}

/**
 * Run the batch import.
 *
 * Switches the page to the progress step, writes every record, then
 * reports the result. A partial failure (some records failed) keeps the
 * user on the preview step so they can see what went wrong and retry;
 * a clean run jumps to the target folder's list.
 *
 * @param {HTMLElement} root  #page-container
 */
async function startBulkImport(root) {
  const records = importState.records || [];
  if (records.length === 0) {
    await alertDialog(t('createPage.noRecordsMessage'), { title: t('createPage.noRecords') });
    return;
  }
  if (!importState.folderId && !String(importState.folderName || '').trim()) {
    await alertDialog(t('createPage.folderRequiredMessage'), { title: t('createPage.folderRequired') });
    return;
  }

  importState.phase = 'importing';
  importState.progress = { done: 0, total: records.length };
  importState.failures = [];
  rerender();

  let result = null;
  try {
    result = await importBatch(records, {
      folderId: importState.folderId,
      folderName: importState.folderName,
      tagNames: parseTagNames(importState.tagText),
      systemPrompt: importState.systemPrompt,
      onProgress: (done, total) => {
        importState.progress = { done, total };
        updateImportProgress(done, total);
      },
    });
  } catch (err) {
    console.error('[import] batch failed:', err);
    importState.phase = 'preview';
    await alertDialog(
      err && err.message ? err.message : t('createPage.importFailedMessage'),
      { title: t('createPage.importFailed') }
    );
    return;
  }

  importState.failures = result.failures || [];

  if (importState.failures.length > 0) {
    // Partial failure: stay on the preview step and spell out what
    // failed, so nothing is silently lost.
    importState.phase = 'preview';
    rerender();
    const lines = importState.failures
      .map((f) => t('createPage.recordFailure', { index: f.index + 1, reason: f.reason }))
      .join('\n');
    await alertDialog(
      t('createPage.importPartialMessage', { success: result.success, total: records.length, failed: importState.failures.length, lines }),
      { title: t('createPage.importPartialTitle') }
    );
    return;
  }

  await alertDialog(t('createPage.importDoneMessage', { count: result.success }), { title: t('createPage.importDoneTitle') });

  // Land the user in the folder the records went into. The data list
  // restores its current folder from localStorage on render, so the id
  // is written there before navigating.
  try {
    saveCurrentFolderId(result.folderId);
  } catch (err) {
    console.warn('[import] could not remember the target folder:', err);
  }
  try {
    const listMod = window.__dataListModule;
    if (listMod && typeof listMod.refresh === 'function') {
      await listMod.refresh();
    }
  } catch (err) {
    console.warn('[import] list refresh failed:', err);
  }
  window.DataLoom.navigateTo('dataList', { replace: true });
}

/* ============================================================
   Header lock toggle
   ============================================================ */

/**
 * Mount (or re-mount) the lock toggle button in the New Data header.
 * Bound separately so the click handler can re-call itself after each
 * toggle without depending on arguments.callee (which is disallowed in
 * strict mode under modules).
 */
function mountCreateLockToggle() {
  const slot = document.getElementById('create-lock-toggle-slot');
  if (!slot) return;
  slot.innerHTML = renderLockToggleButton({
    locked: !!state.locked,
    id: 'create-lock-toggle',
    kind: 'conversation',
  });
  const btn = document.getElementById('create-lock-toggle');
  if (!btn) return;
  btn.addEventListener('click', () => {
    state.locked = !state.locked;
    mountCreateLockToggle();
  });
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  titleKey: 'createPage.title',
  headerKey: 'createPage.headerTitle',
  header: {
    showBack: true,
    backRoute: 'dataList',
    rightHtml: '<span id="create-lock-toggle-slot"></span>',
  },

  async render(params = {}) {
    // Reset state when entering: always editing, no read-only mode.
    // resetState mutates the shared object in place (submodules hold a
    // reference to it), so never replace `state` itself.
    resetState(params);
    resetImportState();

    try {
      const [tags, folders, apis] = await Promise.all([
        getAllTags(),
        getAllFolders(),
        getAllAPIs().catch(() => []),
      ]);
      state.availableTags = tags;
      state.availableFolders = folders;
      state.ai.apis = Array.isArray(apis) ? apis : [];
    } catch (err) {
      console.warn('[create] failed to load tags/folders:', err);
      state.availableTags = [];
      state.availableFolders = [];
      state.ai.apis = [];
    }
    state.ai.apiId = await resolveDefaultAiApiId();

    return render();
  },

  async mount() {
    bindEvents();
    mountFab();
    // Render the lock toggle into the header slot. The toggle is purely
    // client-side here (no DB id yet) — the click handler flips
    // state.locked and re-renders the button so the SVG/aria-pressed
    // match the new state. The actual persistence happens in save() via
    // the `locked` field passed to addConversation.
    mountCreateLockToggle();
  },
};
