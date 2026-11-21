// js/pages/dataCreate/manualMode.js - Manual mode: metadata + turn editors
//
// Owns the manual-mode half of the New Data page: the metadata card
// (title / system prompt / stars / tags / folder / trained), the turn
// editor stack, and every listener they need. Also owns the tag / folder
// chip selector mounting, since both AI fill and re-render need it.
//
// New Data is always editing: every field is enabled on open and the
// floating Save pill is always visible (no read-only mode, no toggle).

import { addTag } from '../../services/db.js';
import { escapeHtml } from '../../components/layout.js';
import { renderInteractiveStars, bindInteractiveStars } from '../../components/starRating.js';
import { confirmDialog } from '../../components/dialog.js';
import { moveTurn } from '../../components/turnUtils.js';
import { renderTurnCard as renderSharedTurnCard } from '../../components/turnCard.js';
import { mountTagSelector } from '../../components/tagSelector.js';
import { mountExpandButton } from '../../components/expandEditor.js';
import { mountFolderSelector } from '../../components/folderSelector.js';
import { state } from './state.js';
import { renderAiAssistCard, renderPendingTags, bindAiAssistEvents } from './aiAssist.js';

/**
 * Shared turn renderer. New Data is always editing, so reorder/delete
 * controls always render and fields are never disabled.
 */
export function renderTurnCard(turn, idx, totalCount) {
  return renderSharedTurnCard(turn, idx, totalCount, {
    editable: true,
    readonly: false,
  });
}

/* ============================================================
   Markup
   ============================================================ */

export function renderManualMode() {
  return `
    <!-- AI assist: small standalone card that fills the form below (overwrite) -->
    ${renderAiAssistCard()}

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
        ${renderPendingTags()}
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

    <!-- Turn editors (always editable on this page) -->
    <div class="detail-turns" id="create-turns">
      <div class="turns-list" id="create-turns-list">
        ${state.turns.map((turn, idx) => renderTurnCard(turn, idx, state.turns.length)).join('')}
      </div>
    </div>

    <div class="detail-turns-actions">
      <button type="button" class="btn btn-secondary" id="create-add-turn-btn">+ Add turn</button>
      <button type="button" class="btn btn-ghost btn-small" id="create-clear-turns-btn">Clear all turns</button>
    </div>
  `;
}

/* ============================================================
   Scoped DOM updates
   ============================================================ */

/** Re-render the turn stack and re-mount each textarea's fullscreen button. */
export function renderTurns() {
  const wrap = document.getElementById('create-turns-list');
  if (!wrap) return;
  wrap.innerHTML = state.turns.map((turn, idx) => renderTurnCard(turn, idx, state.turns.length)).join('');
  refreshTurnExpandButtons();
}

/** Re-mount the fullscreen buttons on all turn textareas (DOM was rebuilt). */
export function refreshTurnExpandButtons() {
  const root = document.getElementById('page-container');
  if (!root) return;
  root.querySelectorAll('#create-turns textarea[data-field]').forEach((ta) => {
    const field = ta.dataset.field;
    mountExpandButton(ta, { label: field === 'thinking' ? 'Thinking' : 'Content' });
  });
}

/** Destroy any existing tag selector and mount a fresh one on `container`. */
export function mountTagSelectorInto(container) {
  if (state.tagController && typeof state.tagController.destroy === 'function') {
    try { state.tagController.destroy(); } catch (_) { /* ignore */ }
  }
  state.tagController = mountTagSelector({
    container,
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
  return state.tagController;
}

function mountFolderSelectorInto(container) {
  if (state.folderController && typeof state.folderController.destroy === 'function') {
    try { state.folderController.destroy(); } catch (_) { /* ignore */ }
  }
  state.folderController = mountFolderSelector({
    container,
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

/**
 * Persist any pending AI-suggested new tags as real tags and merge them
 * with the selected tag ids. A pending chip removed before save is never
 * created — discarding the suggestion leaves no orphan tags.
 *
 * Mutates state.ai.pendingNewTags (clears it) and returns the final id
 * list for addConversation.
 */
export async function collectSavedTagIds() {
  let tagIdsToSave = Array.isArray(state.tags) ? state.tags.slice() : [];
  if (state.mode !== 'manual') return tagIdsToSave;
  const created = new Map();
  for (const name of state.ai.pendingNewTags || []) {
    const trimmed = String(name == null ? '' : name).trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (created.has(key)) {
      if (!tagIdsToSave.includes(created.get(key))) tagIdsToSave.push(created.get(key));
      continue;
    }
    const existing = (state.availableTags || []).find(
      (t) => String(t.name || '').trim().toLowerCase() === key
    );
    if (existing) {
      created.set(key, existing.id);
      if (!tagIdsToSave.includes(existing.id)) tagIdsToSave.push(existing.id);
      continue;
    }
    try {
      const tag = await addTag(trimmed);
      state.availableTags.push(tag);
      window.__dataLoomTagsDirty = true;
      created.set(key, tag.id);
      tagIdsToSave.push(tag.id);
    } catch (err) {
      // Race / duplicate-name fallback: on DUPLICATE_TAG fall back to matching existing
      if (err && err.code === 'DUPLICATE_TAG') {
        const dupe = (state.availableTags || []).find(
          (t) => String(t.name || '').trim().toLowerCase() === key
        );
        if (dupe && !tagIdsToSave.includes(dupe.id)) tagIdsToSave.push(dupe.id);
      } else {
        throw err;
      }
    }
  }
  state.ai.pendingNewTags = [];
  return tagIdsToSave;
}

/* ============================================================
   Event wiring
   ============================================================ */

export function bindManualEvents(root) {
  const aiHooks = {
    renderTurns,
    refreshExpandButtons: refreshTurnExpandButtons,
    mountTagSelector: mountTagSelectorInto,
  };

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

  // Stars: always interactive on this page.
  const starsContainer = root.querySelector('#create-stars');
  starsContainer.innerHTML = renderInteractiveStars(state.starRating, { size: 'md' });
  starsContainer.dataset.ratingValue = String(state.starRating || 0);
  bindInteractiveStars(starsContainer, (val) => {
    state.starRating = val;
  });

  // Turn-level events. All controls always render (see renderTurnCard),
  // so no edit-mode guard is needed.
  const turnsRoot = root.querySelector('#create-turns');
  turnsRoot.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-action="remove-turn"]');
    if (removeBtn) {
      const card = removeBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      state.turns.splice(idx, 1);
      renderTurns();
      return;
    }
    const toggleBtn = e.target.closest('[data-action="toggle-thinking"]');
    if (toggleBtn) {
      const card = toggleBtn.closest('.turn-card');
      const area = card.querySelector('.turn-thinking-area');
      if (!area) return;
      // Pure view toggle: fold/unfold without touching data.
      const isHidden = area.classList.toggle('hidden');
      const chevron = toggleBtn.querySelector('.turn-thinking-chevron');
      if (chevron) chevron.textContent = isHidden ? '\u25B8' : '\u25BE';
      toggleBtn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
      return;
    }
    const roleBtn = e.target.closest('[data-action="set-role"]');
    if (roleBtn) {
      const card = roleBtn.closest('.turn-card');
      const idx = Number(card.dataset.turnIdx);
      const role = roleBtn.dataset.role;
      state.turns[idx].role = role;
      // Rerender the whole turns list so the thinking field appears or
      // disappears based on the new role (only assistant renders it).
      // The thinking string is intentionally NOT cleared here so a user
      // who writes thinking while in assistant, then accidentally flips
      // to user, doesn't lose the text - flipping back restores it.
      renderTurns();
      return;
    }

    // Reorder: move the current turn up (delta = -1) or down (delta = +1)
    // by swapping with its neighbour in state.turns. Boundary buttons
    // carry aria-disabled="true" so we can no-op without a separate
    // "is this the first / last card" check. After the swap we
    // rerender the whole list so the per-card "Turn N" label, the new
    // aria-disabled state, and the .turn-reorder-btn data-turn-idx
    // attributes all line up again. Unlike dataDetail.js we do NOT
    // call markDirty() here because the New Data page has no dirty
    // concept — the form is always "the in-progress record" until the
    // user presses Save.
    const moveUp = e.target.closest('[data-action="move-turn-up"]');
    const moveDown = e.target.closest('[data-action="move-turn-down"]');
    if (moveUp || moveDown) {
      e.preventDefault();
      const btn = moveUp || moveDown;
      if (btn.getAttribute('aria-disabled') === 'true') return;
      const idx = Number(btn.dataset.turnIdx);
      const delta = moveUp ? -1 : 1;
      if (moveTurn(state.turns, idx, delta)) {
        renderTurns();
      }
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
      renderTurns();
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
      renderTurns();
    });
  }

  // Mount tag chip selector (popover-driven add/remove).
  const tagSelectorEl = root.querySelector('#create-tag-selector');
  if (tagSelectorEl) mountTagSelectorInto(tagSelectorEl);

  // Mount folder selector
  const folderSelectorEl = root.querySelector('#create-folder-selector');
  if (folderSelectorEl) mountFolderSelectorInto(folderSelectorEl);

  // Fullscreen edit buttons
  const systemPromptTa = root.querySelector('#create-system-prompt');
  if (systemPromptTa) mountExpandButton(systemPromptTa, { label: 'Main system prompt' });
  refreshTurnExpandButtons();

  bindAiAssistEvents(root, aiHooks);
}
