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
  softDeleteConversation,
  calcWordCount,
  copyConversation,
} from '../services/db.js';
import { renderTagBadge } from '../components/tagBadge.js';
import { renderInteractiveStars, bindInteractiveStars } from '../components/starRating.js';
import { escapeHtml } from '../components/layout.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import { mountTagSelector } from '../components/tagSelector.js';
import { mountExpandButton } from '../components/expandEditor.js';
import { mountFolderSelector } from '../components/folderSelector.js';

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
};

/* ============================================================
   Render
   ============================================================ */
function render(record) {
  state.record = record;
  const html = `
    <section class="detail-page">
      <!-- Metadata card -->
      <div class="card detail-meta-card">
        <div class="detail-field">
          <label class="detail-label">Title</label>
          <input type="text" class="detail-title-input" id="detail-title"
                 placeholder="Untitled..."
                 value="${escapeHtml(record.title || '')}" />
        </div>

        <div class="detail-field">
          <label class="detail-label">Main system prompt</label>
          <textarea class="detail-textarea detail-system-prompt-area" id="detail-system-prompt"
                    rows="3"
                    placeholder="e.g. You are a thoughtful story narrator. Stay in character and describe scenes vividly...">${escapeHtml(record.systemPrompt || '')}</textarea>
        </div>

        <div class="detail-grid">
          <div class="detail-field">
            <label class="detail-label">Star rating</label>
            <div id="detail-stars">${renderInteractiveStars(record.starRating || 0, { size: 'md' })}</div>
          </div>
        </div>

        <div class="detail-field">
          <label class="detail-label">Tags</label>
          <div class="tag-selector" id="detail-tag-selector"></div>
        </div>

        <div class="detail-field">
          <label class="detail-label">Folder</label>
          <div class="folder-selector" id="detail-folder-selector"></div>
        </div>

        <div class="detail-field detail-trained-row">
          <label class="detail-checkbox-label">
            <input type="checkbox" id="detail-trained" ${record.trained ? 'checked' : ''} />
            <span>Mark as trained</span>
          </label>
        </div>

        <div class="detail-meta-footer">
          <span class="detail-meta-text">Created ${formatDate(record.createdAt)} &middot; ${(record.conversations || []).length} turns &middot; ${(record.wordCount || 0)} chars</span>
        </div>
      </div>

      <!-- Conversation turns -->
      <div class="detail-turns" id="detail-turns">
        ${(record.conversations || []).map((turn, idx) => renderTurnEditor(turn, idx)).join('')}
      </div>

      <div class="detail-turns-actions">
        <button type="button" class="btn btn-secondary" id="detail-add-turn-btn">+ Add turn</button>
      </div>

      <!-- Bottom action bar -->
      <div class="detail-footer">
        <button type="button" class="btn btn-ghost btn-danger-text" id="detail-delete-btn">Delete</button>
        <div class="detail-footer-right">
          <button type="button" class="btn btn-ghost" id="detail-copy-btn">Copy</button>
          <button type="button" class="btn btn-secondary" id="detail-cancel-btn">Cancel</button>
          <button type="button" class="btn btn-primary" id="detail-save-btn" disabled>${state.saving ? 'Saving...' : 'Save'}</button>
        </div>
      </div>
    </section>
  `;
  return html;
}

function renderTurnEditor(turn, idx) {
  const role = turn.role || 'user';
  return `
    <div class="turn-card" data-turn-idx="${idx}" data-role="${escapeHtml(role)}">
      <div class="turn-card-header">
        <div class="turn-role-toggle" role="tablist" aria-label="Turn role">
          <button type="button" class="turn-role-btn ${role === 'user' ? 'is-active' : ''}" data-role="user" data-action="set-role">User</button>
          <button type="button" class="turn-role-btn ${role === 'assistant' ? 'is-active' : ''}" data-role="assistant" data-action="set-role">Assistant</button>
          <button type="button" class="turn-role-btn ${role === 'system' ? 'is-active' : ''}" data-role="system" data-action="set-role">System</button>
        </div>
        <span class="turn-index">Turn ${idx + 1}</span>
        <button type="button" class="turn-remove-btn" data-action="remove-turn" aria-label="Remove turn">&times;</button>
      </div>

      <div class="turn-field">
        <label class="turn-field-label">
          <span>Thinking</span>
          <button type="button" class="turn-thinking-toggle" data-action="toggle-thinking">${turn.thinking ? '\u25BE' : '\u25B8'}</button>
        </label>
        <textarea class="turn-textarea turn-thinking-area ${turn.thinking ? '' : 'hidden'}" data-field="thinking" rows="3"
                  placeholder="Optional internal reasoning that precedes the content...">${escapeHtml(turn.thinking || '')}</textarea>
      </div>

      <div class="turn-field">
        <label class="turn-field-label">Content</label>
        <textarea class="turn-textarea" data-field="content" rows="4"
                  placeholder="The text of this turn...">${escapeHtml(turn.content || '')}</textarea>
      </div>
    </div>
  `;
}

function formatDate(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '\u2014';
  return d.toLocaleString();
}

/* ============================================================
   Event bindings
   ============================================================ */
function bindEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;
  const titleInput = root.querySelector('#detail-title');
  const trainedCheckbox = root.querySelector('#detail-trained');
  const starsContainer = root.querySelector('#detail-stars');
  const turnsRoot = root.querySelector('#detail-turns');
  const saveBtn = root.querySelector('#detail-save-btn');
  const deleteBtn = root.querySelector('#detail-delete-btn');
  const cancelBtn = root.querySelector('#detail-cancel-btn');
  const addTurnBtn = root.querySelector('#detail-add-turn-btn');
  const copyBtn = root.querySelector('#detail-copy-btn');
  // Header lives outside of `#page-container`, so look it up directly via #header-slot.
  const exportBtn = document.querySelector('#header-slot #detail-export-btn');
  if (!titleInput || !trainedCheckbox || !starsContainer || !turnsRoot || !saveBtn || !deleteBtn || !cancelBtn || !addTurnBtn) {
    return;
  }

  // --- Live updates to state ---
  titleInput.addEventListener('input', () => {
    state.record.title = titleInput.value;
    markDirty();
  });

  const systemPromptInput = root.querySelector('#detail-system-prompt');
  if (systemPromptInput) {
    systemPromptInput.addEventListener('input', () => {
      state.record.systemPrompt = systemPromptInput.value;
      markDirty();
    });
  }

  trainedCheckbox.addEventListener('change', () => {
    state.record.trained = trainedCheckbox.checked;
    markDirty();
  });

  // Stars
  bindInteractiveStars(starsContainer, (val) => {
    state.record.starRating = val;
    markDirty();
  });

  // (Tag toggle + Add tag button have been replaced by mountTagSelector in mount().)

  // --- Turn-level interactions ---
  turnsRoot.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-action="remove-turn"]');
    if (removeBtn) {
      const card = removeBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const ok = confirmDialog('Remove this turn? Unsaved changes are still kept in memory until you save or cancel.', {
        title: 'Remove turn',
        confirmText: 'Remove',
        confirmVariant: 'danger',
      });
      ok.then((confirmed) => {
        if (!confirmed) return;
        state.record.conversations.splice(idx, 1);
        rerenderTurns();
        markDirty();
      });
      return;
    }

    const toggleBtn = e.target.closest('[data-action="toggle-thinking"]');
    if (toggleBtn) {
      const card = toggleBtn.closest('.turn-card');
      const area = card.querySelector('.turn-thinking-area');
      if (!area) return;
      const isHidden = area.classList.toggle('hidden');
      toggleBtn.textContent = isHidden ? 'Show' : 'Hide';
      return;
    }

    const roleBtn = e.target.closest('[data-action="set-role"]');
    if (roleBtn) {
      const card = roleBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const role = roleBtn.dataset.role;
      state.record.conversations[idx].role = role;
      // Update active button visually
      card.querySelectorAll('.turn-role-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.role === role);
      });
      card.dataset.role = role;
      markDirty();
    }
  });

  // Textarea inputs (delegated)
  turnsRoot.addEventListener('input', (e) => {
    if (e.target.matches('textarea[data-field]')) {
      const card = e.target.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const field = e.target.dataset.field;
      state.record.conversations[idx][field] = e.target.value;
      markDirty();
    }
  });

  // Add turn
  if (addTurnBtn) {
    addTurnBtn.addEventListener('click', () => {
      const lastTurn = state.record.conversations[state.record.conversations.length - 1];
      const newRole = lastTurn && lastTurn.role === 'user' ? 'assistant' : 'user';
      state.record.conversations.push({ role: newRole, content: '', thinking: '' });
      rerenderTurns();
      markDirty();
    });
  }

  // Copy
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      try {
        // If there are unsaved changes, ask the user first to avoid copying stale data.
        if (state.dirty) {
          const proceed = await confirmDialog('You have unsaved changes. Copy the saved version anyway?', {
            title: 'Copy with unsaved changes?',
            confirmText: 'Copy',
            confirmVariant: 'primary',
          });
          if (!proceed) return;
        }
        await copyConversation(state.id);
        const listMod = window.__dataListModule;
        if (listMod && typeof listMod.refresh === 'function') {
          await listMod.refresh();
        }
        window.DataLoom.navigateTo('dataList', { replace: true });
      } catch (err) {
        console.error('[detail] copy failed:', err);
        await alertDialog('Could not copy the conversation.', { title: 'Error' });
      }
    });
  }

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
        await alertDialog('Could not export this conversation.', { title: 'Error' });
      }
    });
  }

  // Delete (moved to trash; use Trash → Delete permanently to erase)
  deleteBtn.addEventListener('click', async () => {
    const ok = await confirmDialog('This conversation will be moved to the trash. You can restore it from Settings → Trash.', {
      title: 'Delete conversation?',
      confirmText: 'Move to trash',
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
      await alertDialog('Could not delete the conversation.', { title: 'Error' });
    }
  });

  // Cancel
  cancelBtn.addEventListener('click', async () => {
    if (state.dirty) {
      const ok = await confirmDialog('Discard unsaved changes?', {
        title: 'Discard changes?',
        confirmText: 'Discard',
        confirmVariant: 'danger',
      });
      if (!ok) return;
    }
    window.DataLoom.navigateTo('dataList', { replace: true });
  });

  // Save
  saveBtn.addEventListener('click', async () => {
    if (state.saving) return;
    saveBtn.disabled = true;
    state.saving = true;
    saveBtn.textContent = 'Saving...';
    try {
      // Strip undefined / id (let DB keep id); normalize turns.
      const payload = {
        title: state.record.title || '',
        systemPrompt: state.record.systemPrompt || '',
        conversations: state.record.conversations.map((t) => ({
          role: t.role || 'user',
          content: t.content || '',
          thinking: t.thinking || '',
        })),
        tags: state.record.tags || [],
        starRating: state.record.starRating || 0,
        trained: !!state.record.trained,
        folderId: state.record.folderId == null ? null : state.record.folderId,
      };
      await updateConversation(state.id, payload);
      // Refresh list page state
      const listMod = window.__dataListModule;
      if (listMod && typeof listMod.refresh === 'function') {
        await listMod.refresh();
      }
      state.dirty = false;
      state.saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Saved \u2713';
      setTimeout(() => {
        window.DataLoom.navigateTo('dataList', { replace: true });
      }, 350);
    } catch (err) {
      console.error('[detail] save failed:', err);
      state.saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
      await alertDialog('Could not save changes.', { title: 'Error' });
    }
  });

  // 全屏编辑按钮
  const systemPromptTa = root.querySelector('#detail-system-prompt');
  if (systemPromptTa) mountExpandButton(systemPromptTa, { label: 'Main system prompt' });

  root.querySelectorAll('#detail-turns textarea[data-field]').forEach((ta) => {
    const field = ta.dataset.field;
    const label = field === 'thinking' ? 'Thinking' : 'Content';
    mountExpandButton(ta, { label });
  });
}

function rerenderTurns() {
  const wrap = document.getElementById('detail-turns');
  if (!wrap) return;
  wrap.innerHTML = (state.record.conversations || [])
    .map((turn, idx) => renderTurnEditor(turn, idx))
    .join('');
  // Also update footer meta count
  const meta = document.querySelector('.detail-meta-text');
  if (meta && state.record) {
    const wc = calcWordCount(state.record.conversations);
    meta.textContent = `Created ${formatDate(state.record.createdAt)} · ${state.record.conversations.length} turns · ${wc} chars`;
  }
  // Re-mount the 全屏编辑按钮 on every newly rendered turn's textarea.
  // The wrap.innerHTML replacement above discarded the previous buttons
  // along with their textareas, so without this loop the new turn cards
  // would have no expand button.
  wrap.querySelectorAll('textarea[data-field]').forEach((ta) => {
    const field = ta.dataset.field;
    const label = field === 'thinking' ? 'Thinking' : 'Content';
    mountExpandButton(ta, { label });
  });
}

function markDirty() {
  if (!state.dirty) {
    state.dirty = true;
    const saveBtn = document.getElementById('detail-save-btn');
    if (saveBtn) saveBtn.disabled = false;
  }
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  title: 'Detail',
  header: {
    title: 'Detail',
    showBack: true,
    backRoute: 'dataList',
    rightHtml: `<button class="btn btn-ghost btn-icon" id="detail-export-btn" type="button" aria-label="Export this entry" title="Export this entry">
      <span aria-hidden="true">⬇</span>
    </button>`,
  },

  async render(params = {}) {
    state.id = params.id;
    if (!state.id) {
      return `<section class="card"><p>Missing conversation id.</p></section>`;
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
        return `<section class="card"><p>Conversation not found.</p></section>`;
      }
      // Default folderId to null for legacy records that predate the field.
      if (record.folderId === undefined) record.folderId = null;
      state.dirty = false;
      return render(record);
    } catch (err) {
      console.error('[detail] load failed:', err);
      return `<section class="card"><p>Failed to load conversation.</p></section>`;
    }
  },

  async mount() {
    bindEvents();
    // Mount tag chip selector (popover-driven add/remove).
    const tagSelectorEl = document.getElementById('detail-tag-selector');
    if (tagSelectorEl && state.record) {
      mountTagSelector({
        container: tagSelectorEl,
        allTags: state.tags || [],
        selectedIds: state.record.tags || [],
        onChange: (ids) => {
          state.record.tags = ids;
          markDirty();
        },
        onTagCreated: (tag) => {
          if (!state.tags.some((t) => t.id === tag.id)) state.tags.push(tag);
          window.__dataLoomTagsDirty = true;
        },
      });
    }

    // Mount folder selector (radio).
    const folderSelectorEl = document.getElementById('detail-folder-selector');
    if (folderSelectorEl && state.record) {
      mountFolderSelector({
        container: folderSelectorEl,
        allFolders: state.folders || [],
        selectedId: state.record.folderId == null ? null : state.record.folderId,
        onChange: (id) => {
          state.record.folderId = id == null ? null : id;
          markDirty();
        },
        onFolderCreated: (folder) => {
          if (!state.folders.some((f) => f.id === folder.id)) state.folders.push(folder);
          window.__dataLoomFoldersDirty = true;
        },
      });
    }
  },
};
