// js/pages/dataCreate/pasteMode.js - Paste bulk mode
//
// A textarea where the user drops a pre-formatted transcript; we parse it
// into turns (role-prefixed lines start a turn, unprefixed lines continue
// the current one), show a preview, and hand the turns to the manual form
// on "Use these turns".

import { escapeHtml } from '../../components/layout.js';
import { alertDialog } from '../../components/dialog.js';
import { mountExpandButton } from '../../components/expandEditor.js';
import { state } from './state.js';

export function renderPasteMode() {
  return `
    <div class="card create-paste-card">
      <p class="create-paste-intro">
        Drop a role-play transcript below. Each line that starts with a role prefix will start a new turn; lines
        without a prefix continue the current turn. Tags can be set after parsing.
      </p>
      <textarea id="create-paste-input" class="create-paste-input"
                placeholder="Paste transcript here..."
                rows="14"></textarea>
      <div class="create-paste-actions">
        <button type="button" class="btn btn-secondary" id="create-parse-btn">Parse \u2192 preview</button>
        <button type="button" class="btn btn-ghost btn-small" id="create-clear-paste-btn">Clear input</button>
      </div>

      <div id="create-paste-preview" class="create-paste-preview"></div>
    </div>
  `;
}

/* ============================================================
   Parsing
   ============================================================ */

/**
 * Parse raw text into turns using role prefixes. Recognised prefixes
 * (English + Chinese aliases): user: / assistant: / system: / thinking:.
 */
export function parseBulkText(raw) {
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
      // Thinking only belongs to assistant turns. If the current turn is
      // null or is a user / system turn, flush it and start a new
      // assistant turn so the think: prefix always lands on an assistant.
      if (!current || current.role !== 'assistant') {
        newTurn('assistant');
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
    container.innerHTML = `<p class="create-paste-preview-empty">No turns detected. Add some lines prefixed with <code>user:</code> or <code>assistant:</code>.</p>`;
    container.dataset.turns = '[]';
    return;
  }

  container.innerHTML = `
    <div class="create-paste-preview-header">
      <strong>Preview</strong> &middot; ${turns.length} ${turns.length === 1 ? 'turn' : 'turns'} detected
      <button type="button" class="btn btn-secondary btn-small create-paste-preview-apply" id="create-paste-apply">Use these turns</button>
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

/** Turns currently shown in the preview ("Use these turns" hands them to the form). */
export function previewTurns() {
  const dataset = document.getElementById('create-paste-preview');
  const json = dataset && dataset.dataset && dataset.dataset.turns;
  return json ? JSON.parse(json) : [];
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * @param {HTMLElement} root  #page-container
 * @param {() => void} onApplyTurns  Shell hook: adopt preview turns as
 *   state.turns and switch to manual mode.
 */
export function bindPasteEvents(root, onApplyTurns) {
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
        const parsed = previewTurns();
        if (parsed.length === 0) {
          alertDialog('Nothing parsed yet.', { title: 'Hint' });
          return;
        }
        onApplyTurns(parsed);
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

  // Fullscreen edit button
  const pasteTa = root.querySelector('#create-paste-input');
  if (pasteTa) mountExpandButton(pasteTa, { label: 'Paste bulk' });
}

/** Text currently in the paste input (for the unsaved-work guard). */
export function pasteInputHasContent(root) {
  const input = root ? root.querySelector('#create-paste-input') : null;
  return !!(input && input.value.trim());
}
