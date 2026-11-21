// js/pages/dataCreate.js - New conversation page (route shell)
//
// The page has two modes; each lives in its own module under
// js/pages/dataCreate/ (all sharing state.js):
//
//   manualMode.js  metadata card + turn editor stack + tag/folder selectors
//   aiAssist.js    AI Assist card (Manual mode only), fills the form
//   pasteMode.js   paste-bulk textarea, parser and preview
//
// This file owns what is shared: mode tabs, Cancel/Save flows (FAB in
// manual mode, footer in paste mode), the root delegated click handler,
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
import { renderPasteMode, bindPasteEvents, previewTurns, pasteInputHasContent } from './dataCreate/pasteMode.js';

/* ============================================================
   Page markup
   ============================================================ */

function render() {
  return `
    <section class="create-page">
      <!-- Mode tabs -->
      <div class="create-tabs" role="tablist">
        <button type="button" class="create-tab ${state.mode === 'manual' ? 'is-active' : ''}"
                data-action="set-mode" data-mode="manual" role="tab"
                aria-selected="${state.mode === 'manual'}">Manual</button>
        <button type="button" class="create-tab ${state.mode === 'paste' ? 'is-active' : ''}"
                data-action="set-mode" data-mode="paste" role="tab"
                aria-selected="${state.mode === 'paste'}">Paste bulk</button>
      </div>

      ${state.mode === 'manual' ? renderManualMode() : renderPasteMode()}

      ${state.mode === 'manual'
        ? '<div id="create-edit-fab-host"></div>'
        : `<!-- Footer (paste mode keeps the plain Cancel/Save row) -->
      <div class="detail-footer">
        <button type="button" class="btn btn-ghost" id="create-cancel-btn" data-action="create-cancel">Cancel</button>
        <div class="detail-footer-right">
          <button type="button" class="btn btn-primary" id="create-save-btn" data-action="create-save">${state.saving ? 'Saving...' : 'Save'}</button>
        </div>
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
    (state.mode === 'paste' && pasteInputHasContent(root));
  if (hasContent) {
    const ok = await confirmDialog('Discard this new conversation?', {
      title: 'Discard?',
      confirmText: 'Discard',
      confirmVariant: 'danger',
    });
    if (!ok) return;
  }
  window.DataLoom.navigateTo('dataList', { replace: true });
}

async function onCreateSave(root) {
  if (state.saving) return;
  // Save can come from the paste-mode footer (has data-action) or the
  // manual-mode FAB (no footer in DOM). Prefer the in-DOM button when
  // present so its label flips; otherwise just drive the FAB state.
  const saveBtn = root ? root.querySelector('#create-save-btn') : null;
  let turnsToSave = [];
  let titleToSave = state.title;
  if (state.mode === 'manual') {
    turnsToSave = state.turns.filter((t) => t.content && t.content.trim());
  } else {
    turnsToSave = previewTurns();
    if (!titleToSave && turnsToSave.length > 0) {
      const firstUser = turnsToSave.find((t) => t.role === 'user');
      titleToSave = firstUser && firstUser.content ? firstUser.content.split('\n')[0].slice(0, 50) : 'New conversation';
    }
  }

  if (!titleToSave || !titleToSave.trim()) {
    await alertDialog('Please add a title first.', { title: 'Title required' });
    return;
  }
  if (turnsToSave.length === 0) {
    await alertDialog('Add at least one turn with content first.', { title: 'No turns' });
    return;
  }

  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';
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
    if (saveBtn) saveBtn.textContent = 'Saved \u2713';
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
      saveBtn.textContent = 'Save';
    }
    await alertDialog('Failed to save. Please try again.', { title: 'Error' });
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
  // (mode toggle, parse-then-rerender), so re-binding would fire handlers
  // multiple times. Only the inner HTML is replaced, so we use a single
  // delegated click handler that dispatches by [data-action].
  if (!_rootClickHandler) {
    _rootClickHandler = (e) => {
      // Mode tab switch (manual / paste). rerender() rebinds
      // mode-specific listeners itself, so no extra bindEvents() here.
      const tab = e.target.closest('[data-action="set-mode"]');
      if (tab) {
        const newMode = tab.dataset.mode;
        if (newMode === state.mode) return;
        state.mode = newMode;
        rerender();
        return;
      }

      // Footer buttons (paste mode only — manual mode uses the FAB)
      const cancelBtn = e.target.closest('[data-action="create-cancel"]');
      if (cancelBtn) {
        e.preventDefault();
        onCreateCancel(root);
        return;
      }
      const saveBtn = e.target.closest('[data-action="create-save"]');
      if (saveBtn) {
        e.preventDefault();
        onCreateSave(root);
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
    bindPasteEvents(root, (parsed) => {
      state.turns = parsed;
      state.mode = 'manual';
      rerender();
    });
  }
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
  title: 'New Data',
  // The lock toggle is rendered into a slot on mount (see mount()) so
  // the SVG + aria-pressed reflect the current state.locked. The slot
  // is empty in the static rightHtml because we don't have a record id
  // until the user has saved.
  header: {
    title: 'New Data',
    showBack: true,
    backRoute: 'dataList',
    rightHtml: '<span id="create-lock-toggle-slot"></span>',
  },

  async render(params = {}) {
    // Reset state when entering: always editing, no read-only mode.
    // resetState mutates the shared object in place (submodules hold a
    // reference to it), so never replace `state` itself.
    resetState(params);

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
