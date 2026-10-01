// js/pages/dataCreate.js - New conversation page
//
// Two modes:
//   1) Manual:    a stack of editable turns (role toggle + content + optional thinking),
//                 plus shared metadata (title, tags, star rating, trained).
//   2) Paste bulk: a textarea where the user drops pre-formatted text and we parse it
//                  into turns.

import {
  addConversation,
  getAllTags,
  getAllFolders,
  getFolderTree,
} from '../services/db.js';
import { escapeHtml } from '../components/layout.js';
import { renderInteractiveStars, bindInteractiveStars } from '../components/starRating.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import { mountTagSelector } from '../components/tagSelector.js';
import { mountExpandButton } from '../components/expandEditor.js';
import { mountFolderSelector } from '../components/folderSelector.js';

const state = {
  mode: 'manual',          // 'manual' | 'paste'
  turns: [
    { role: 'user', content: '', thinking: '' },
    { role: 'assistant', content: '', thinking: '' },
  ],
  title: '',
  systemPrompt: '',
  tags: [],
  starRating: 0,
  trained: false,
  folderId: null,          // current folder destination; pre-filled by caller
  availableTags: [],
  availableFolders: [],
  saving: false,
};

/* ============================================================
   Render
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

      <!-- Footer -->
      <div class="detail-footer">
        <button type="button" class="btn btn-ghost" id="create-cancel-btn" data-action="create-cancel">Cancel</button>
        <div class="detail-footer-right">
          <button type="button" class="btn btn-primary" id="create-save-btn" data-action="create-save">${state.saving ? 'Saving...' : 'Save'}</button>
        </div>
      </div>
    </section>
  `;
}

function renderManualMode() {
  return `
    <!-- Metadata card -->
    <div class="card detail-meta-card">
      <div class="detail-field">
        <label class="detail-label">Title</label>
        <input type="text" class="detail-title-input" id="create-title"
               placeholder="Untitled..."
               value="${escapeHtml(state.title)}" />
      </div>

      <div class="detail-field">
        <label class="detail-label">Main system prompt</label>
        <textarea class="detail-textarea detail-system-prompt-area" id="create-system-prompt"
                  rows="3"
                  placeholder="e.g. You are a thoughtful story narrator. Stay in character and describe scenes vividly...">${escapeHtml(state.systemPrompt)}</textarea>
      </div>

      <div class="detail-grid">
        <div class="detail-field">
          <label class="detail-label">Star rating</label>
          <div id="create-stars">${renderInteractiveStars(state.starRating, { size: 'md' })}</div>
        </div>
      </div>

      <div class="detail-field">
        <label class="detail-label">Tags</label>
        <div class="tag-selector" id="create-tag-selector"></div>
      </div>

      <div class="detail-field">
        <label class="detail-label">Folder</label>
        <div class="folder-selector" id="create-folder-selector"></div>
      </div>

      <div class="detail-field detail-trained-row">
        <label class="detail-checkbox-label">
          <input type="checkbox" id="create-trained" ${state.trained ? 'checked' : ''} />
          <span>Mark as trained</span>
        </label>
      </div>
    </div>

    <!-- Turn editors -->
    <div class="detail-turns" id="create-turns">
      ${state.turns.map((turn, idx) => renderTurnCard(turn, idx)).join('')}
    </div>

    <div class="detail-turns-actions">
      <button type="button" class="btn btn-secondary" id="create-add-turn-btn">+ Add turn</button>
      <button type="button" class="btn btn-ghost btn-small" id="create-clear-turns-btn" style="margin-left: 12px;">Clear all turns</button>
    </div>
  `;
}

function renderPasteMode() {
  return `
    <div class="card create-paste-card">
      <p style="color: var(--color-text-secondary); font-size: var(--text-sm); line-height: var(--leading-relaxed); margin-bottom: var(--space-md);">
        Drop a role-play transcript below. Each line that starts with a role prefix will start a new turn; lines
        without a prefix continue the current turn. Tags can be set after parsing.
      </p>
      <textarea id="create-paste-input" class="create-paste-input"
                placeholder="Paste transcript here..."
                rows="14"></textarea>
      <div style="display: flex; gap: var(--space-sm); margin-top: var(--space-md); flex-wrap: wrap;">
        <button type="button" class="btn btn-secondary" id="create-parse-btn">Parse \u2192 preview</button>
        <button type="button" class="btn btn-ghost btn-small" id="create-clear-paste-btn">Clear input</button>
      </div>

      <div id="create-paste-preview" class="create-paste-preview"></div>
    </div>
  `;
}

function renderTurnCard(turn, idx) {
  const role = turn.role || 'user';
  return `
    <div class="turn-card" data-turn-idx="${idx}" data-role="${escapeHtml(role)}">
      <div class="turn-card-header">
        <div class="turn-role-toggle" role="tablist" aria-label="Turn role">
          <button type="button" class="turn-role-btn ${role === 'user' ? 'is-active' : ''}" data-action="set-role" data-role="user">User</button>
          <button type="button" class="turn-role-btn ${role === 'assistant' ? 'is-active' : ''}" data-action="set-role" data-role="assistant">Assistant</button>
          <button type="button" class="turn-role-btn ${role === 'system' ? 'is-active' : ''}" data-action="set-role" data-role="system">System</button>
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

function parseBulkText(raw) {
  const turns = [];
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');

  // Patterns we accept as role prefixes
  const userPatterns      = /^(?:user|u|user::|User|USER|\u7528\u6237|\uFF0Auser|\[user\]|\u3010user\u3010)\s*[:\uff1a]\s*/i;
  const assistantPatterns = /^(?:assistant|a|ai|Assistant|ASSISTANT|\u52a9\u624b|\uFF0Aassistant|\[assistant\]|\u3010assistant\u3010)\s*[:\uff1a]\s*/i;
  const systemPatterns    = /^(?:system|s|sys|system::|System|SYSTEM|\u7cfb\u7edf|\uFF0Asystem|\[system\]|\u3010system\u3010)\s*[:\uff1a]\s*/i;
  const thinkPatterns     = /^(?:thinking|think|t|ooc|\u601d\u7ef4\u94fe|\u3010think\u3010|\[think\]|cot)\s*[:\uff1a]\s*/i;

  let current = null;
  function flush() {
    if (current) {
      current.content = current.content.trim();
      current.thinking = current.thinking.trim();
      if (current.content || current.thinking) turns.push(current);
    }
  }
  function newTurn(role) {
    flush();
    current = { role, content: '', thinking: '' };
  }

  for (const line of lines) {
    if (line.trim() === '' && current && current.content === '') {
      // Skip leading blank lines (do not start a new turn)
      continue;
    }
    if (userPatterns.test(line)) {
      const content = line.replace(userPatterns, '');
      newTurn('user');
      if (current.content) current.content += '\n';
      current.content += content;
    } else if (assistantPatterns.test(line)) {
      const content = line.replace(assistantPatterns, '');
      newTurn('assistant');
      if (current.content) current.content += '\n';
      current.content += content;
    } else if (systemPatterns.test(line)) {
      const content = line.replace(systemPatterns, '');
      newTurn('system');
      if (current.content) current.content += '\n';
      current.content += content;
    } else if (thinkPatterns.test(line)) {
      const content = line.replace(thinkPatterns, '');
      if (!current) {
        current = { role: 'assistant', content: '', thinking: '' };
      }
      if (current.thinking) current.thinking += '\n';
      current.thinking += content;
    } else {
      if (!current) current = { role: 'user', content: '', thinking: '' };
      if (current.content) current.content += '\n';
      current.content += line;
    }
  }
  flush();

  // Drop empty turns
  return turns.filter((t) => t.content || t.thinking);
}

function renderPastePreview(turns) {
  const container = document.getElementById('create-paste-preview');
  if (!container) return;
  if (!turns || turns.length === 0) {
    container.innerHTML = `<p style="color: var(--color-text-tertiary); font-style: italic; margin-top: var(--space-md);">No turns detected. Add some lines prefixed with <code>user:</code> or <code>assistant:</code>.</p>`;
    container.dataset.turns = '[]';
    return;
  }

  container.innerHTML = `
    <div class="create-paste-preview-header">
      <strong>Preview</strong> &middot; ${turns.length} ${turns.length === 1 ? 'turn' : 'turns'} detected
      <button type="button" class="btn btn-secondary btn-small" id="create-paste-apply" style="margin-left: var(--space-md);">Use these turns</button>
    </div>
    <div class="create-paste-preview-list">
      ${turns.map((t, i) => `
        <div class="create-paste-preview-item">
          <span class="create-paste-preview-role" data-role="${escapeHtml(t.role)}">${escapeHtml(t.role)}</span>
          <div class="create-paste-preview-text">
            ${t.thinking ? `<div class="create-paste-preview-thinking">${escapeHtml(t.thinking)}</div>` : ''}
            <div>${escapeHtml(t.content)}</div>
          </div>
        </div>
      `).join('')}
    </div>
  `;
  container.dataset.turns = JSON.stringify(turns);
}

/* ============================================================
   Event bindings
   ============================================================ */
// Module-scoped handler references so we can re-attach the root delegated
// click listener on every bindEvents() call without stacking duplicates.
// Root delegated handlers survive #page-container innerHTML replacement
// (only the children change, not the root element), so they must be bound
// exactly once per page lifetime.
let _rootClickHandler = null;

async function onCreateCancel(root) {
  const hasContent = state.title || state.tags.length > 0 ||
    state.turns.some((t) => t.content || t.thinking) ||
    (state.mode === 'paste' && root.querySelector('#create-paste-input')?.value.trim());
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
  const saveBtn = root.querySelector('#create-save-btn');
  let turnsToSave = [];
  let titleToSave = state.title;
  if (state.mode === 'manual') {
    turnsToSave = state.turns.filter((t) => t.content && t.content.trim());
  } else {
    const dataset = document.getElementById('create-paste-preview');
    const json = dataset && dataset.dataset && dataset.dataset.turns;
    turnsToSave = json ? JSON.parse(json) : [];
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
  try {
    await addConversation({
      title: titleToSave.trim(),
      systemPrompt: state.systemPrompt || '',
      conversations: turnsToSave.map((t) => ({
        role: t.role,
        content: t.content || '',
        thinking: t.thinking || '',
      })),
      tags: state.tags,
      starRating: state.starRating || 0,
      trained: !!state.trained,
      folderId: state.folderId == null ? null : state.folderId,
    });

    const listMod = window.__dataListModule;
    if (listMod && typeof listMod.refresh === 'function') {
      await listMod.refresh();
    }
    if (saveBtn) saveBtn.textContent = 'Saved \u2713';
    setTimeout(() => {
      window.DataLoom.navigateTo('dataList', { replace: true });
    }, 350);
  } catch (err) {
    console.error('[create] save failed:', err);
    state.saving = false;
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
    await alertDialog('Failed to save. Please try again.', { title: 'Error' });
  }
}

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
      // Mode tab switch (manual / paste)
      const tab = e.target.closest('[data-action="set-mode"]');
      if (tab) {
        const newMode = tab.dataset.mode;
        if (newMode === state.mode) return;
        if (newMode === 'manual' && state.mode === 'paste') {
          // leave it; just swap view
        }
        state.mode = newMode;
        rerender();
        bindEvents();
        return;
      }

      // Footer buttons (work across re-renders thanks to delegation)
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
    };
    root.addEventListener('click', _rootClickHandler);
  }

  // Mode-specific bindings (always re-bind; children are recreated on rerender)
  if (state.mode === 'manual') {
    bindManualEvents(root);
  } else {
    bindPasteEvents(root);
  }
}

function bindManualEvents(root) {
  // Title
  const titleInput = root.querySelector('#create-title');
  titleInput.addEventListener('input', () => {
    state.title = titleInput.value;
  });

  // Main system prompt
  const systemPromptInput = root.querySelector('#create-system-prompt');
  if (systemPromptInput) {
    systemPromptInput.addEventListener('input', () => {
      state.systemPrompt = systemPromptInput.value;
    });
  }

  // Trained
  const trainedCheckbox = root.querySelector('#create-trained');
  trainedCheckbox.addEventListener('change', () => {
    state.trained = trainedCheckbox.checked;
  });

  // Stars
  const starsContainer = root.querySelector('#create-stars');
  bindInteractiveStars(starsContainer, (val) => {
    state.starRating = val;
  });

  // (Tag toggle + Add tag button have been replaced by mountTagSelector in mount().)

  // Turn-level events
  const turnsRoot = root.querySelector('#create-turns');
  turnsRoot.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-action="remove-turn"]');
    if (removeBtn) {
      const card = removeBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      state.turns.splice(idx, 1);
      rerenderTurns();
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
      state.turns[idx].role = role;
      card.querySelectorAll('.turn-role-btn').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.role === role);
      });
      card.dataset.role = role;
      return;
    }
  });

  turnsRoot.addEventListener('input', (e) => {
    if (e.target.matches('textarea[data-field]')) {
      const card = e.target.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const field = e.target.dataset.field;
      state.turns[idx][field] = e.target.value;
    }
  });

  // Add turn
  const addTurnBtn = root.querySelector('#create-add-turn-btn');
  if (addTurnBtn) {
    addTurnBtn.addEventListener('click', () => {
      const lastTurn = state.turns[state.turns.length - 1];
      const newRole = lastTurn && lastTurn.role === 'user' ? 'assistant' : 'user';
      state.turns.push({ role: newRole, content: '', thinking: '' });
      rerenderTurns();
    });
  }

  // Clear all turns
  const clearBtn = root.querySelector('#create-clear-turns-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      const ok = await confirmDialog('Clear all current turns?', {
        title: 'Clear turns?',
        confirmText: 'Clear',
        confirmVariant: 'danger',
      });
      if (!ok) return;
      state.turns = [{ role: 'user', content: '', thinking: '' }];
      rerenderTurns();
    });
  }

  // Mount tag chip selector (popover-driven add/remove).
  const tagSelectorEl = root.querySelector('#create-tag-selector');
  if (tagSelectorEl) {
    mountTagSelector({
      container: tagSelectorEl,
      allTags: state.availableTags || [],
      selectedIds: state.tags || [],
      onChange: (ids) => {
        state.tags = ids;
      },
      onTagCreated: (tag) => {
        if (!state.availableTags.some((t) => t.id === tag.id)) state.availableTags.push(tag);
        window.__dataLoomTagsDirty = true;
      },
    });
  }

  // Mount folder selector
  const folderSelectorEl = root.querySelector('#create-folder-selector');
  if (folderSelectorEl) {
    mountFolderSelector({
      container: folderSelectorEl,
      allFolders: state.availableFolders || [],
      selectedId: state.folderId,
      onChange: (id) => {
        state.folderId = id == null ? null : id;
      },
      onFolderCreated: (folder) => {
        if (!state.availableFolders.some((f) => f.id === folder.id)) state.availableFolders.push(folder);
        window.__dataLoomFoldersDirty = true;
      },
    });
  }

  // 全屏编辑按钮
  const systemPromptTa = root.querySelector('#create-system-prompt');
  if (systemPromptTa) mountExpandButton(systemPromptTa, { label: 'Main system prompt' });

  root.querySelectorAll('#create-turns textarea[data-field]').forEach((ta) => {
    const field = ta.dataset.field;
    const label = field === 'thinking' ? 'Thinking' : 'Content';
    mountExpandButton(ta, { label });
  });
}

function bindPasteEvents(root) {
  const parseBtn = root.querySelector('#create-parse-btn');
  const input = root.querySelector('#create-paste-input');
  const clearBtn = root.querySelector('#create-clear-paste-btn');

  parseBtn.addEventListener('click', () => {
    const turns = parseBulkText(input.value);
    renderPastePreview(turns);

    // Re-bind apply button after re-rendering preview
    const applyBtn = document.getElementById('create-paste-apply');
    if (applyBtn) {
      applyBtn.addEventListener('click', () => {
        const dataset = document.getElementById('create-paste-preview');
        const json = dataset && dataset.dataset && dataset.dataset.turns;
        const parsed = json ? JSON.parse(json) : [];
        if (parsed.length === 0) {
          alertDialog('Nothing parsed yet.', { title: 'Hint' });
          return;
        }
        state.turns = parsed;
        state.mode = 'manual';
        rerender();
        bindEvents();
      });
    }
  });

    if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      input.value = '';
      const preview = document.getElementById('create-paste-preview');
      if (preview) {
        preview.innerHTML = '';
        delete preview.dataset.turns;
      }
      input.focus();
    });
  }

  // 全屏编辑按钮
  const pasteTa = root.querySelector('#create-paste-input');
  if (pasteTa) mountExpandButton(pasteTa, { label: 'Paste bulk' });
}

function rerender() {
  const container = document.getElementById('page-container');
  if (!container) return;
  container.innerHTML = render();
}

function rerenderTurns() {
  const wrap = document.getElementById('create-turns');
  if (!wrap) return;
  wrap.innerHTML = state.turns.map((turn, idx) => renderTurnCard(turn, idx)).join('');
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  title: 'New Data',
  header: { title: 'New Data', showBack: true, backRoute: 'dataList' },

  async render(params = {}) {
    // Reset state when entering
    state.mode = 'manual';
    state.turns = [
      { role: 'user', content: '', thinking: '' },
      { role: 'assistant', content: '', thinking: '' },
    ];
    state.title = '';
    state.tags = [];
    state.starRating = 0;
    state.trained = false;
    state.saving = false;
    // Folder pre-fill: caller passes folderId in params (used by dataList
    // when "+ New data" is tapped inside a folder view). Falls back to
    // null when there's no context.
    state.folderId = params && params.folderId != null ? Number(params.folderId) : null;

    try {
      const [tags, folders] = await Promise.all([
        getAllTags(),
        getAllFolders(),
      ]);
      state.availableTags = tags;
      state.availableFolders = folders;
    } catch (err) {
      console.warn('[create] failed to load tags/folders:', err);
      state.availableTags = [];
      state.availableFolders = [];
    }

    return render();
  },

  async mount() {
    bindEvents();
  },
};
