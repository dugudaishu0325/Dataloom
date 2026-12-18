// js/pages/dataDetail.js - Conversation detail page
//
// Displays a single conversation with all of its turns (role + content + thinking),
// and lets the user edit every field: title, tags, star rating, trained
// status, and the content / thinking of each turn. Also supports adding/removing
// turns and deleting the entire conversation.

import {
  getConversation,
  getAllTags,
  getAllFolders,
  updateConversation,
  addConversation,
  softDeleteConversation,
  calcWordCount,
  setConversationLocked,
} from '../services/db.js';
import { renderInteractiveStars, bindInteractiveStars } from '../components/starRating.js';
import { escapeHtml } from '../components/layout.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import { mountTagSelector } from '../components/tagSelector.js';
import { mountExpandButton } from '../components/expandEditor.js';
import { mountFolderSelector } from '../components/folderSelector.js';
import { renderLockToggleButton } from '../components/lockBadge.js';
import { moveTurn } from '../components/turnUtils.js';
import { renderTurnCard, toggleThinking } from '../components/turnCard.js';
import { mountEditFab } from '../components/editFab.js';
import { mountDetailAiAssistant } from './dataDetail/aiAssistant.js';
import { openMergeDialog } from './dataDetail/mergeDialog.js';
import { openSplitDialog } from './dataDetail/splitDialog.js';
import { splitAt } from './dataDetail/mergeSplitUtils.js';
import { t } from '../i18n.js';

/* ============================================================
   Page-local state
   ============================================================ */
const state = {
  id: null,
  record: null,      // current record from DB
  tags: [],          // list of all tags (id, name, color)
  folders: [],       // list of all folders (for the folder selector)
  dirty: false,
  saving: false,
  isEditing: false,  // floating Edit button on → fields editable, turns show reorder/delete
  fabOpen: false,    // floating Edit action row (Delete/Merge/Save) expanded
  tagController: null,
  folderController: null,
  aiAssistant: null,
  // Source ids picked in the Merge dialog. They are soft-deleted only
  // after the merged record saves successfully; discarding the edit
  // clears the list so nothing is ever lost by cancelling.
  pendingMergeSourceIds: [],
  splitting: false,
};

/* ============================================================
   Render
   ============================================================ */
function render(record) {
  state.record = record;
  const locked = !!(record && record.locked);
  const ro = (!state.isEditing || locked) ? ' disabled' : '';
  const html = `
    <section class="detail-page">
      <!-- AI assistant card (mounted after first render; visible only while editing) -->
      <div id="detail-ai-host"></div>

      <!-- Metadata card -->
      <div class="card detail-meta-card">
        <div class="detail-field">
          <label class="detail-label">${t('detailPage.titleLabel')}</label>
          <input type="text" class="detail-title-input" id="detail-title"
                 placeholder="${t('detailPage.titlePlaceholder')}"
                 value="${escapeHtml(record.title || '')}"${ro} />
        </div>

        <div class="detail-field">
          <label class="detail-label">${t('detailPage.systemPromptLabel')}</label>
          <textarea class="detail-textarea detail-system-prompt-area" id="detail-system-prompt"
                    rows="3"
                    placeholder="${t('detailPage.systemPromptPlaceholder')}"${ro}>${escapeHtml(record.systemPrompt || '')}</textarea>
        </div>

        <div class="detail-grid">
          <div class="detail-field">
            <label class="detail-label">${t('detailPage.starRating')}</label>
            <div id="detail-stars"></div>
          </div>
        </div>

        <div class="detail-field">
          <label class="detail-label">${t('detailPage.tags')}</label>
          <div class="tag-selector" id="detail-tag-selector"></div>
        </div>

        <div class="detail-field">
          <label class="detail-label">${t('detailPage.folder')}</label>
          <div class="folder-selector" id="detail-folder-selector"></div>
        </div>

        <div class="detail-field detail-trained-row">
          <label class="detail-checkbox-label">
            <input type="checkbox" id="detail-trained" ${record.trained ? 'checked' : ''}${ro} />
            <span>${t('detailPage.markAsTrained')}</span>
          </label>
        </div>

        <div class="detail-meta-footer">
          <span class="detail-meta-text">${renderMetaLine(record)}</span>
        </div>
      </div>

      <!-- Conversation turns -->
      <div class="detail-turns" id="detail-turns">
        <div class="turns-list" id="detail-turns-list">
          ${renderTurnsList(record, { editable: state.isEditing && !locked })}
        </div>
      </div>

      ${(state.isEditing && !locked) ? `
      <div class="detail-turns-actions" id="detail-turns-actions">
        <button type="button" class="btn btn-secondary" id="detail-add-turn-btn">${t('detailPage.addTurn')}</button>
      </div>
      ` : ''}

      <!-- Floating edit actions mount -->
      <div id="detail-edit-fab-host"></div>
    </section>
  `;
  return html;
}

function formatDate(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '\u2014';
  return d.toLocaleString();
}

/** Meta footer line: created date, turn count, character count. */
function renderMetaLine(record) {
  return t('detailPage.metaLine', {
    created: formatDate(record.createdAt),
    turns: (record.conversations || []).length,
    chars: record.wordCount || 0,
  });
}

/**
 * Render the turns list. In edit mode a "Split here" divider is inserted
 * between every pair of turns; it carries the index of the first turn that
 * would move to the new entry. Read-only mode renders plain cards.
 */
function renderTurnsList(record, { editable }) {
  const turns = (record && record.conversations) || [];
  const parts = [];
  turns.forEach((turn, idx) => {
    if (editable && idx > 0) {
      parts.push(`
        <div class="turn-split-zone" data-split-idx="${idx}">
          <button type="button" class="turn-split-btn" data-action="split-here" data-split-idx="${idx}">
            <span aria-hidden="true">\u2702</span> ${t('detailPage.splitHere')}
          </button>
        </div>
      `);
    }
    parts.push(renderTurnCard(turn, idx, turns.length, { editable, readonly: !editable }));
  });
  return parts.join('');
}

/* ============================================================
   Event bindings
   ============================================================ */
// Module-scoped handler references so every delegated listener is bound
// exactly once per page lifetime. The root element (#page-container) is
// preserved across re-renders, so re-binding would stack duplicates and
// fire handlers multiple times. Turn-level clicks/inputs only exist while
// isEditing, so they bind per refreshEditState() call and clean up first.
let _turnsClickHandler = null;
let _turnsInputHandler = null;
let _metaBound = false;

function unbindTurnsRoot() {
  const list = document.getElementById('detail-turns-list');
  if (!list) {
    _turnsClickHandler = null;
    _turnsInputHandler = null;
    return;
  }
  if (_turnsClickHandler) list.removeEventListener('click', _turnsClickHandler);
  if (_turnsInputHandler) list.removeEventListener('input', _turnsInputHandler);
  _turnsClickHandler = null;
  _turnsInputHandler = null;
}

function onToggleEdit() {
  if (state.record && state.record.locked) return;
  // Expand = enter editing, collapse = exit editing (with the same
  // discard-unsaved-changes confirm as Cancel). There is no
  // "collapsed but still editing" state.
  if (!state.isEditing) {
    state.isEditing = true;
    state.fabOpen = true;
    refreshEditState();
  } else {
    onCancelEdit();
  }
}

async function onFabAction(action) {
  if (action === 'delete') {
    await onDeleteRecord();
  } else if (action === 'merge') {
    await onMergeRecord();
  } else if (action === 'save') {
    await onSaveRecord();
  }
}

function mountFab() {
  const host = document.getElementById('detail-edit-fab-host');
  if (!host || !state.record) {
    if (host) host.innerHTML = '';
    return;
  }
  mountEditFab({
    host,
    isEditing: state.isEditing,
    isOpen: state.fabOpen,
    includeDelete: true,
    includeMerge: true,
    includeCancel: false,
    canSave: state.dirty,
    saving: state.saving,
    disabled: !!state.record.locked,
    callbacks: { onToggle: onToggleEdit, onAction: onFabAction },
  });
}

// Add turn button only exists while editing; bind (or rebind) on each refresh.
function bindAddTurn() {
  const addTurnBtn = document.getElementById('detail-add-turn-btn');
  if (!addTurnBtn || addTurnBtn.dataset.editBound === '1') return;
  addTurnBtn.dataset.editBound = '1';
  addTurnBtn.addEventListener('click', () => {
    const lastTurn = state.record.conversations[state.record.conversations.length - 1];
    const newRole = lastTurn && lastTurn.role === 'user' ? 'assistant' : 'user';
    state.record.conversations.push({ role: newRole, content: '', thinking: '' });
    refreshEditState();
    markDirtyRefreshFab();
  });
}

// Delete (moved to trash; use Trash → Delete permanently to erase)
async function onDeleteRecord() {
  if (state.record && state.record.locked) {
    await alertDialog(t('detailPage.lockedDelete'), { title: t('detailPage.lockedTitle') });
    return;
  }
  const ok = await confirmDialog(t('detailPage.deleteMessage'), {
    title: t('detailPage.deleteTitle'),
    confirmText: t('detailPage.moveToTrash'),
    confirmVariant: 'danger',
  });
  if (!ok) return;
  try {
    await softDeleteConversation(state.id);
    // Tell list page to refresh before returning
    const listMod = window.__dataListModule;
    if (listMod && typeof listMod.refresh === 'function') {
      await listMod.refresh();
    }
    window.DataLoom.navigateTo('dataList', { replace: true });
  } catch (err) {
    console.error('[detail] delete failed:', err);
    await alertDialog(t('detailPage.deleteFailed'), { title: t('common.error') });
  }
}

// Merge: pick other entries in the same folder, resolve conflicts in a
// preview, then fold the result into the in-memory record. Nothing is
// written until Save; the merged sources go to the trash only after a
// successful save (see onSaveRecord).
async function onMergeRecord() {
  if (!state.record || !state.isEditing || state.record.locked) return;
  const result = await openMergeDialog({ record: state.record, tags: state.tags || [] });
  if (!result || !result.mergedRecord) return;
  const patch = result.mergedRecord;
  state.record.title = patch.title;
  state.record.systemPrompt = patch.systemPrompt;
  state.record.tags = patch.tags;
  state.record.conversations = patch.conversations;
  state.pendingMergeSourceIds = Array.isArray(result.sourceIdsToTrash) ? result.sourceIdsToTrash.slice() : [];
  // The meta inputs and tag chips are mounted once, so push the merged
  // values into them directly before the shared refresh.
  const titleEl = document.getElementById('detail-title');
  if (titleEl) titleEl.value = state.record.title || '';
  const promptEl = document.getElementById('detail-system-prompt');
  if (promptEl) promptEl.value = state.record.systemPrompt || '';
  if (state.tagController) state.tagController.refresh(state.tags || [], state.record.tags || []);
  refreshEditState();
  markDirtyRefreshFab();
}

// Split: cut the turn list at a divider. Both halves are written right
// away - the original keeps the head, the new entry gets the tail - so
// there is never a half-split state in the DB.
async function onSplitHere(splitIdx) {
  if (!state.record || !state.isEditing || state.record.locked) return;
  if (state.splitting) return;
  const halves = splitAt(state.record.conversations, splitIdx);
  if (!halves) return;
  const form = await openSplitDialog({ record: state.record, splitIdx, tags: state.tags || [] });
  if (!form) return;

  state.splitting = true;
  try {
    // Persist the original with everything the user changed so far, plus
    // only the head turns.
    await updateConversation(state.id, {
      title: state.record.title || '',
      systemPrompt: state.record.systemPrompt || '',
      conversations: halves.head.map((t) => ({
        role: t.role || 'user',
        content: t.content || '',
        thinking: t.role === 'assistant' ? (t.thinking || '') : '',
      })),
      tags: state.record.tags || [],
      starRating: state.record.starRating || 0,
      trained: !!state.record.trained,
      folderId: state.record.folderId == null ? null : state.record.folderId,
    });
    // The new entry mirrors the original's folder; training flags start fresh.
    await addConversation({
      title: form.title,
      systemPrompt: form.systemPrompt,
      conversations: halves.tail.map((t) => ({
        role: t.role || 'user',
        content: t.content || '',
        thinking: t.role === 'assistant' ? (t.thinking || '') : '',
      })),
      tags: form.tags || [],
      folderId: state.record.folderId == null ? null : state.record.folderId,
      starRating: 0,
      trained: false,
    });
    const listMod = window.__dataListModule;
    if (listMod && typeof listMod.refresh === 'function') {
      await listMod.refresh();
    }
    const fresh = await getConversation(state.id);
    if (fresh) {
      if (fresh.folderId === undefined) fresh.folderId = null;
      state.record = fresh;
      // Meta widgets are mounted once; push the reloaded values in.
      const titleEl = document.getElementById('detail-title');
      if (titleEl) titleEl.value = state.record.title || '';
      const promptEl = document.getElementById('detail-system-prompt');
      if (promptEl) promptEl.value = state.record.systemPrompt || '';
      if (state.tagController) state.tagController.refresh(state.tags || [], state.record.tags || []);
      if (state.folderController) state.folderController.refresh(state.folders || [], state.record.folderId ?? null);
    }
    state.dirty = false;
    state.saving = false;
    state.isEditing = false;
    state.fabOpen = false;
    refreshEditState();
  } catch (err) {
    console.error('[detail] split failed:', err);
    await alertDialog(t('detailPage.splitFailed'), { title: t('common.error') });
  } finally {
    state.splitting = false;
  }
}

// Cancel: discard in-memory edits by reloading the saved record, stay on page.
async function onCancelEdit() {
  if (state.dirty) {
    const ok = await confirmDialog(t('detailPage.discardChangesMessage'), {
      title: t('detailPage.discardChangesTitle'),
      confirmText: t('detailPage.discard'),
      confirmVariant: 'danger',
    });
    if (!ok) return;
  }
  try {
    const fresh = await getConversation(state.id);
    if (!fresh) {
      window.DataLoom.navigateTo('dataList', { replace: true });
      return;
    }
    if (fresh.folderId === undefined) fresh.folderId = null;
    (fresh.conversations || []).forEach((t) => {
      if (t.role !== 'assistant' && t.thinking) t.thinking = '';
    });
    state.record = fresh;
    state.dirty = false;
    state.saving = false;
  } catch (err) {
    console.error('[detail] cancel reload failed:', err);
  }
  state.pendingMergeSourceIds = [];
  state.isEditing = false;
  state.fabOpen = false;
  refreshEditState();
}

// Save: same payload as before, only the trigger moved from footer to FAB.
async function onSaveRecord() {
  if (state.saving) return;
  if (state.record && state.record.locked) return;
  state.saving = true;
  mountFab();
  try {
    // Strip undefined / id (let DB keep id); normalize turns.
    const payload = {
      title: state.record.title || '',
      systemPrompt: state.record.systemPrompt || '',
      conversations: state.record.conversations.map((t) => ({
        role: t.role || 'user',
        content: t.content || '',
        // thinking only persists for assistant turns; force-empty for
        // user / system so the DB doesn't keep stale values from before
        // this rule existed.
        thinking: t.role === 'assistant' ? (t.thinking || '') : '',
      })),
      tags: state.record.tags || [],
      starRating: state.record.starRating || 0,
      trained: !!state.record.trained,
      folderId: state.record.folderId == null ? null : state.record.folderId,
    };
    await updateConversation(state.id, payload);
    // Merge cleanup: only now that the merged record is safely saved do
    // we move the sources to the trash. Locked sources are skipped -
    // deleting a locked entry is refused everywhere else too.
    if (state.pendingMergeSourceIds.length > 0) {
      for (const sourceId of state.pendingMergeSourceIds) {
        try {
          const source = await getConversation(sourceId);
          if (!source || source.locked) continue;
          await softDeleteConversation(sourceId);
        } catch (err) {
          console.warn('[detail] failed to trash merged source', sourceId, err);
        }
      }
      state.pendingMergeSourceIds = [];
    }
    // Refresh list page state
    const listMod = window.__dataListModule;
    if (listMod && typeof listMod.refresh === 'function') {
      await listMod.refresh();
    }
    state.dirty = false;
    state.saving = false;
    // Re-render turns + meta inputs so the page reflects saved state,
    // then remount the FAB with a brief "Saved ✓" affordance via title.
    state.isEditing = false;
    state.fabOpen = false;
    refreshEditState();
    // Reload the saved record so word counts / sanitization match the DB.
    try {
      const fresh = await getConversation(state.id);
      if (fresh) {
        if (fresh.folderId === undefined) fresh.folderId = null;
        state.record = fresh;
        refreshEditState();
      }
    } catch (_) { /* keep in-memory copy on reload failure */ }
    setTimeout(() => {
      window.DataLoom.navigateTo('dataList', { replace: true });
    }, 350);
  } catch (err) {
    console.error('[detail] save failed:', err);
    state.saving = false;
    mountFab();
    await alertDialog(t('detailPage.saveFailed'), { title: t('common.error') });
  }
}

function bindEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;
  const titleInput = root.querySelector('#detail-title');
  const trainedCheckbox = root.querySelector('#detail-trained');
  const starsContainer = root.querySelector('#detail-stars');
  const turnsRoot = root.querySelector('#detail-turns-list');
  // Header lives outside of `#page-container`, so look it up directly via #header-slot.
  const exportBtn = document.querySelector('#header-slot #detail-export-btn');
  if (!titleInput || !trainedCheckbox || !starsContainer || !turnsRoot) {
    return;
  }

  // --- Live updates to state (bound once; fields are disabled in read-only
  // mode so these simply don't fire until isEditing flips) ---
  if (!_metaBound) {
    _metaBound = true;
    // Title / system prompt / trained are touched by refreshEditState
    // (disabled flips), but their nodes are only recreated on full
    // page render — so delegating from the root once per page lifetime
    // is safe and avoids stacking duplicates.
    root.addEventListener('input', (e) => {
      if (!state.record || !state.isEditing || state.record.locked) return;
      if (e.target.id === 'detail-title') {
        state.record.title = e.target.value;
        markDirtyRefreshFab();
      } else if (e.target.id === 'detail-system-prompt') {
        state.record.systemPrompt = e.target.value;
        markDirtyRefreshFab();
      } else if (e.target.matches('#detail-turns-list textarea[data-field]')) {
        const card = e.target.closest('.turn-card');
        if (!card) return;
        const idx = Number(card.dataset.turnIdx);
        const field = e.target.dataset.field;
        state.record.conversations[idx][field] = e.target.value;
        markDirtyRefreshFab();
      }
    });
    root.addEventListener('change', (e) => {
      if (!state.record || !state.isEditing || state.record.locked) return;
      if (e.target.id === 'detail-trained') {
        state.record.trained = e.target.checked;
        markDirtyRefreshFab();
      }
    });
  }

  // Stars: one layout-identical widget in both modes — editing only
  // flips the buttons from disabled to clickable. Re-render from state
  // after replacing nodes, then bind once (bindInteractiveStars guards
  // disabled buttons internally).
  starsContainer.innerHTML = renderInteractiveStars(state.record ? (state.record.starRating || 0) : 0, {
    size: 'md',
    disabled: !state.isEditing || !!(state.record && state.record.locked),
  });
  starsContainer.dataset.ratingValue = String(state.record ? (state.record.starRating || 0) : 0);
  bindInteractiveStars(starsContainer, (val) => {
    if (!state.isEditing) return;
    state.record.starRating = val;
    markDirtyRefreshFab();
  });

  // Turn clicks: delegated via makeTurnsClickHandler, rebound on each
  // refreshEditState so the list nodes match. Mount Expand is wired
  // per-textarea in refreshEditState (not here) to avoid duplicates.
  unbindTurnsRoot();
  _turnsClickHandler = makeTurnsClickHandler();
  turnsRoot.addEventListener('click', _turnsClickHandler);

  bindAddTurn();

  // Delete / Cancel / Save now live on the floating Edit button
  // (onDeleteRecord / onCancelEdit / onSaveRecord). Export stays on header.
  // Export this single conversation via header icon
  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      try {
        const conv = state.record;
        if (!conv) return;
        const { buildJsonl, downloadJsonl, buildFilename } = await import('../services/export.js');
        const jsonl = buildJsonl([conv], { includeMeta: true });
        downloadJsonl(buildFilename('all', 'single'), jsonl);
      } catch (err) {
        console.error('[detail] export failed:', err);
        await alertDialog(t('detailPage.exportFailed'), { title: t('common.error') });
      }
    });
  }

  // 全屏编辑按钮（首屏挂载；后续 refreshEditState 会为新建 textarea 补挂）
  const systemPromptTa = root.querySelector('#detail-system-prompt');
  if (systemPromptTa) mountExpandButton(systemPromptTa, { label: t('detailPage.systemPromptLabel') });
}

// Back-compat alias: older callers used rerenderTurns(); all edit-state
// changes now funnel through refreshEditState().
function rerenderTurns() {
  refreshEditState();
}

// Single re-render path for every edit-state change: turns list (with or
// without reorder/remove), add-turn row, meta disabled state, stars widget
// and the FAB. Called after toggling edit mode, lock changes, cancel and
// save so the page never shows a half-updated mix.
function refreshEditState() {
  if (!state.record) return;
  const locked = !!state.record.locked;

  // 1) Turns list (reorder/remove/split only exist while editing)
  const wrap = document.getElementById('detail-turns-list');
  if (wrap) {
    const editable = state.isEditing && !locked;
    wrap.innerHTML = renderTurnsList(state.record, { editable });
    // Re-mount the 全屏编辑按钮 on every newly rendered turn's textarea.
    wrap.querySelectorAll('textarea[data-field]').forEach((ta) => {
      const field = ta.dataset.field;
      const label = field === 'thinking' ? t('detailPage.thinking') : t('detailPage.content');
      mountExpandButton(ta, { label });
    });
    // Rebind turn clicks to the fresh nodes.
    unbindTurnsRoot();
    _turnsClickHandler = makeTurnsClickHandler();
    wrap.addEventListener('click', _turnsClickHandler);
  }

  // 2) Add-turn row: editing-only
  let actionsRow = document.getElementById('detail-turns-actions');
  if (state.isEditing && !locked) {
    if (!actionsRow) {
      const turnsEl = document.getElementById('detail-turns');
      if (turnsEl) {
        actionsRow = document.createElement('div');
        actionsRow.className = 'detail-turns-actions';
        actionsRow.id = 'detail-turns-actions';
        actionsRow.innerHTML = `<button type="button" class="btn btn-secondary" id="detail-add-turn-btn">${t('detailPage.addTurn')}</button>`;
        turnsEl.after(actionsRow);
      }
    }
    bindAddTurn();
  } else if (actionsRow) {
    actionsRow.remove();
  }

  // 3) Meta inputs disabled state
  const titleInput = document.getElementById('detail-title');
  if (titleInput) titleInput.disabled = !state.isEditing || locked;
  const sysInput = document.getElementById('detail-system-prompt');
  if (sysInput) sysInput.disabled = !state.isEditing || locked;
  const trained = document.getElementById('detail-trained');
  if (trained) trained.disabled = !state.isEditing || locked;

  // 4) Stars widget: same 5 glyphs in both modes, only the buttons
  // flip between disabled (read-only) and clickable (editing).
  const starsHost = document.getElementById('detail-stars');
  if (starsHost) {
    const editable = state.isEditing && !locked;
    starsHost.innerHTML = renderInteractiveStars(state.record.starRating || 0, { size: 'md', disabled: !editable });
    starsHost.dataset.ratingValue = String(state.record.starRating || 0);
    if (editable) {
      bindInteractiveStars(starsHost, (val) => {
        state.record.starRating = val;
        markDirtyRefreshFab();
      });
    }
  }

  // 5) Meta count
  const meta = document.querySelector('.detail-meta-text');
  if (meta && state.record) {
    const wc = calcWordCount(state.record.conversations);
    meta.textContent = t('detailPage.metaLine', {
      created: formatDate(state.record.createdAt),
      turns: state.record.conversations.length,
      chars: wc,
    });
  }

  // 6) AI assistant card: visible only while editing an unlocked record.
  // The panel lives in a host outside the meta card, so refreshEditState
  // never rebuilds it — only its visibility follows the edit state.
  if (state.aiAssistant) {
    state.aiAssistant.setEditingVisible(state.isEditing && !locked);
  }

  mountFab();
  applyLockedDomState(!!state.record.locked);
}

// Shared turn-click logic, used both by the initial bindEvents and by
// refreshEditState after each re-render.
function makeTurnsClickHandler() {
  return (e) => {
    // Thinking fold is a view-only control: it is rendered in both
    // read-only and editing mode, so it is handled before the edit-mode
    // guard below. Toggling it changes no data and never marks dirty.
    const toggleBtn = e.target.closest('[data-action="toggle-thinking"]');
    if (toggleBtn) {
      toggleThinking(toggleBtn);
      return;
    }

    if (!state.isEditing || (state.record && state.record.locked)) return;
    const splitBtn = e.target.closest('[data-action="split-here"]');
    if (splitBtn) {
      onSplitHere(Number(splitBtn.dataset.splitIdx));
      return;
    }
    const removeBtn = e.target.closest('[data-action="remove-turn"]');
    if (removeBtn) {
      const card = removeBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const ok = confirmDialog(t('detailPage.removeTurnMessage'), {
        title: t('detailPage.removeTurnTitle'),
        confirmText: t('detailPage.remove'),
        confirmVariant: 'danger',
      });
      ok.then((confirmed) => {
        if (!confirmed) return;
        state.record.conversations.splice(idx, 1);
        refreshEditState();
        markDirtyRefreshFab();
      });
      return;
    }

    const roleBtn = e.target.closest('[data-action="set-role"]');
    if (roleBtn) {
      const card = roleBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const role = roleBtn.dataset.role;
      state.record.conversations[idx].role = role;
      refreshEditState();
      markDirtyRefreshFab();
      return;
    }

    const moveUp = e.target.closest('[data-action="move-turn-up"]');
    const moveDown = e.target.closest('[data-action="move-turn-down"]');
    if (moveUp || moveDown) {
      e.preventDefault();
      const btn = moveUp || moveDown;
      if (btn.getAttribute('aria-disabled') === 'true') return;
      const idx = Number(btn.dataset.turnIdx);
      const delta = moveUp ? -1 : 1;
      if (moveTurn(state.record.conversations, idx, delta)) {
        refreshEditState();
        markDirtyRefreshFab();
      }
      return;
    }
  };
}

function markDirtyRefreshFab() {
  if (!state.record || !state.isEditing || state.record.locked) return;
  state.dirty = true;
  mountFab();
}

function markDirty() {
  // Locked records are read-only. Drop any mutation signal so the Save
  // FAB action stays disabled and the user gets a clear "Unlock to edit"
  // affordance rather than a save that will silently no-op downstream.
  // Editing mode is required too: read-only mode never reports dirty.
  if (!state.record || !state.isEditing || state.record.locked) return;
  if (!state.dirty) {
    state.dirty = true;
  }
  mountFab();
}

/**
 * Apply or remove the read-only treatment to every editable field on the
 * page. Editing is gated by state.isEditing (floating Edit button), and
 * locked records force read-only regardless. We disable inputs/textareas
 * + flip a class on the section root so CSS can mute colours and add
 * `cursor: not-allowed` on the fields.
 */
function applyLockedDomState(locked) {
  const section = document.querySelector('.detail-page');
  if (section) section.classList.toggle('detail-page-locked', !!locked);
  const root = document.getElementById('page-container');
  if (!root) return;
  // Effective read-only: not editing OR locked. Title/system/trained and
  // turn fields follow it; the markDirty guard above is the source of
  // truth for the FAB Save action.
  const readOnly = !state.isEditing || !!locked;
  const fields = root.querySelectorAll(
    '.detail-title-input, .detail-textarea, #detail-trained, .turn-textarea, .turn-role-btn'
  );
  fields.forEach((el) => {
    if (el) el.disabled = !!readOnly;
  });
  mountFab();
}

/**
 * Mount (or re-mount) the lock toggle button in the page header. The
 * click handler flips the record's `locked` flag in the DB and re-renders
 * the toggle + the page body so all the read-only affordances kick in
 * on the same paint.
 */
function mountLockToggle() {
  const slot = document.getElementById('detail-lock-toggle-slot');
  if (!slot || !state.record) return;
  slot.innerHTML = renderLockToggleButton({
    locked: !!state.record.locked,
    id: 'detail-lock-toggle',
    dataId: state.id,
    kind: 'conversation',
  });
  const btn = document.getElementById('detail-lock-toggle');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (!state.record) return;
    const next = !state.record.locked;
    try {
      await setConversationLocked(state.id, next);
    } catch (err) {
      console.error('[detail] setConversationLocked failed:', err);
      await alertDialog(t('detailPage.lockFailed'), { title: t('detailPage.lockFailedTitle') });
      return;
    }
    state.record.locked = next;
    // Re-render the toggle so the SVG + aria-pressed reflect the new
    // state without depending on CSS to flip them.
    mountLockToggle();
    // Locking exits editing (fields become read-only, FAB collapses);
    // unlocking keeps the current edit state. Either way re-render so
    // turn controls, Add row and FAB match the new lock flag.
    if (next) {
      state.isEditing = false;
      state.fabOpen = false;
      state.dirty = false;
      state.saving = false;
    }
    refreshEditState();
  });
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  titleKey: 'detailPage.title',
  headerKey: 'detailPage.headerTitle',
  header: {
    showBack: true,
    backRoute: 'dataList',
    // The lock toggle is rendered into a slot on first mount so the
    // button can read the freshly-loaded record's locked flag instead
    // of a placeholder. The export button stays in the static rightHtml
    // because it never depends on record state.
    rightHtml: `
      <div>
        <span id="detail-lock-toggle-slot"></span>
        <button class="btn btn-ghost btn-icon" id="detail-export-btn" type="button" aria-label="${t('detailPage.exportEntry')}" title="${t('detailPage.exportEntry')}">
          <span aria-hidden="true">⬇</span>
        </button>
      </div>
    `,
  },

  async render(params = {}) {
    state.id = params.id;
    if (!state.id) {
      return `<section class="card"><p>${t('detailPage.missingId')}</p></section>`;
    }
    try {
      const [record, tags, folders] = await Promise.all([
        getConversation(state.id),
        getAllTags(),
        getAllFolders(),
      ]);
      state.tags = tags;
      state.folders = folders;
      if (!record) {
        return `<section class="card"><p>${t('detailPage.notFound')}</p></section>`;
      }
      if (record.folderId === undefined) record.folderId = null;
      // Sanitize legacy/dirty data: thinking only belongs to assistant turns.
      // Older entries might have thinking strings on user / system turns;
      // drop them in memory so the user sees the right UI and the next save
      // overwrites the dirty value in the DB with an empty string.
      (record.conversations || []).forEach((t) => {
        if (t.role !== 'assistant' && t.thinking) t.thinking = '';
      });
      state.dirty = false;
      state.saving = false;
      state.isEditing = false;
      state.fabOpen = false;
      state.pendingMergeSourceIds = [];
      state.splitting = false;
      state.tagController = null;
      state.folderController = null;
      state.aiAssistant = null;
      _metaBound = false;
      _turnsClickHandler = null;
      _turnsInputHandler = null;
      return render(record);
    } catch (err) {
      console.error('[detail] load failed:', err);
      return `<section class="card"><p>${t('detailPage.loadFailed')}</p></section>`;
    }
  },

  async mount() {
    bindEvents();
    // Tag / folder selectors touch state.record through onChange; guard
    // the callbacks so read-only mode never marks the record dirty.
    const readOnlyGuard = (fn) => (...args) => {
      if (!state.isEditing || (state.record && state.record.locked)) return;
      fn(...args);
    };
    // Mount tag chip selector (popover-driven add/remove).
    const tagSelectorEl = document.getElementById('detail-tag-selector');
    if (tagSelectorEl && state.record) {
      state.tagController = mountTagSelector({
        container: tagSelectorEl,
        allTags: state.tags || [],
        selectedIds: state.record.tags || [],
        onChange: readOnlyGuard((ids) => {
          state.record.tags = ids;
          markDirtyRefreshFab();
        }),
        onTagCreated: (tag) => {
          if (!state.tags.some((t) => t.id === tag.id)) state.tags.push(tag);
          window.__dataLoomTagsDirty = true;
        },
      });
    }

    // Mount folder selector (radio).
    const folderSelectorEl = document.getElementById('detail-folder-selector');
    if (folderSelectorEl && state.record) {
      state.folderController = mountFolderSelector({
        container: folderSelectorEl,
        allFolders: state.folders || [],
        selectedId: state.record.folderId == null ? null : state.record.folderId,
        onChange: readOnlyGuard((id) => {
          state.record.folderId = id == null ? null : id;
          markDirtyRefreshFab();
        }),
        onFolderCreated: (folder) => {
          if (!state.folders.some((f) => f.id === folder.id)) state.folders.push(folder);
          window.__dataLoomFoldersDirty = true;
        },
      });
    }

    // Lock toggle lives in the page header (rightHtml slot). Mount it
    // after the body so any helpers that depend on .detail-page are
    // already present in the DOM, and apply the read-only treatment if
    // the record was loaded in a locked state.
    // Skip when render() bailed out (no record / not found / load
    // failure) — state.record would be null and the helpers below
    // touch state.record.locked directly.
    if (state.record) {
      mountLockToggle();
      mountFab();
      applyLockedDomState(!!state.record.locked);
    }

    // AI assistant card: mounted once into the host above the meta card.
    // Apply writes only title/systemPrompt/conversations into the live
    // record and flows through the existing dirty + refresh path; the
    // user still persists via Save.
    const aiHost = document.getElementById('detail-ai-host');
    if (aiHost && state.record) {
      state.aiAssistant = mountDetailAiAssistant({
        host: aiHost,
        getRecord: () => state.record,
        onApplySelection: (patch) => {
          if (!state.record || !state.isEditing || state.record.locked) return;
          state.record.title = patch.title || '';
          state.record.systemPrompt = patch.systemPrompt || '';
          state.record.conversations = patch.conversations || [];
          markDirtyRefreshFab();
          refreshEditState();
        },
      });
      refreshEditState();
    }
  },
};
