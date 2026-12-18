// js/components/expandEditor.js - Fullscreen text editor component
//
// Provides a reusable "expand" button for long-text textareas.
// Clicking the button opens a fullscreen overlay for distraction-free editing.
// Changes are live-synced back to the original textarea — no Save button needed.

import { escapeHtml } from './layout.js';
import { mountAiChatPanel } from './aiChatPanel.js';
import { t } from '../i18n.js';

/**
 * Mount an expand button for a textarea, enabling fullscreen editing.
 * The textarea is moved into a generated `.expand-host` wrapper (a
 * positioned element in normal flow) so the absolute button anchors to
 * that wrapper without touching the caller's layout classes. Sibling
 * nodes around the textarea keep their relative order.
 *
 * @param {HTMLTextAreaElement} textareaEl - The textarea to enhance.
 * @param {{ label?: string }} [opts]
 * @param {string} [opts.label] - Optional label shown in the overlay header.
 */
export function mountExpandButton(textareaEl, opts = {}) {
  const { label = '' } = opts;
  if (!textareaEl || !(textareaEl instanceof HTMLTextAreaElement)) return;

  // Guard: only mount once per textarea
  if (textareaEl._expandMounted) return;
  textareaEl._expandMounted = true;

  // The caller's markup is often re-rendered (turns, AI assist), so the
  // button lives in a wrapper this module owns rather than being inserted
  // next to the textarea. That keeps the anchoring rules in one place
  // (the .expand-host class) instead of patching a parent's position.
  const host = document.createElement('div');
  host.className = 'expand-host';
  textareaEl.parentNode.insertBefore(host, textareaEl);
  host.appendChild(textareaEl);

  // Inject the button into the wrapper, after the textarea
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'expand-editor-btn';
  btn.setAttribute('aria-label', 'Open fullscreen editor');
  btn.setAttribute('title', 'Expand to fullscreen');
  btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true">
    <polyline points="15 3 21 3 21 9"></polyline>
    <polyline points="9 21 3 21 3 15"></polyline>
    <line x1="21" y1="3" x2="14" y2="10"></line>
    <line x1="3" y1="21" x2="10" y2="14"></line>
  </svg>`;

  // Mount inside the wrapper, right after the textarea
  host.appendChild(btn);

  btn.addEventListener('click', () => {
    openFullscreen(textareaEl, { label });
  });
}

/* ============================================================
   Fullscreen overlay logic
   ============================================================ */

let _activeOverlay = null;
let _syncInterval = null;
let _activeAiPanel = null;

function openFullscreen(textareaEl, opts = {}) {
  const { label = '' } = opts;
  const originalValue = textareaEl.value;

  // Close any existing overlay first
  closeOverlay();

  // Create overlay
  const overlay = document.createElement('div');
  overlay.className = 'expand-editor-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', label || t('expandEditor.fullscreenEditor'));

  const fieldLabel = label
    ? `<span class="expand-editor-title">${escapeHtml(label)}</span>`
    : '';

  overlay.innerHTML = `
    <div class="expand-editor-header">
      ${fieldLabel}
      <button type="button" class="expand-editor-close" aria-label="${t('expandEditor.closeFullscreen')}">&#x2715;</button>
    </div>
    <div class="expand-editor-body">
      <textarea class="expand-editor-textarea"
                spellcheck="true"
                placeholder="${escapeHtml(textareaEl.placeholder || '')}">${escapeHtml(originalValue)}</textarea>
    </div>
  `;

  const overlayTa = overlay.querySelector('.expand-editor-textarea');
  const closeBtn = overlay.querySelector('.expand-editor-close');

  // Focus the fullscreen textarea immediately
  document.body.appendChild(overlay);
  _activeOverlay = overlay;
  _activeAiPanel = mountAiChatPanel(overlay, overlayTa);
  setTimeout(() => overlayTa.focus(), 30);

  // Live sync: every 500ms, push changes back to the original textarea
  _syncInterval = setInterval(() => {
    textareaEl.value = overlayTa.value;
    // Trigger a lightweight 'input' event so listeners on the original textarea
    // (e.g. markDirty in dataDetail) pick up the change.
    textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
  }, 500);

  // Close on ✕ button
  closeBtn.addEventListener('click', () => {
    // Final sync before closing
    textareaEl.value = overlayTa.value;
    textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
    closeOverlay();
    textareaEl.focus();
  });

  // Close on Escape
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      // Final sync
      textareaEl.value = overlayTa.value;
      textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
      closeOverlay();
      textareaEl.focus();
      document.removeEventListener('keydown', onKeyDown);
    }
  };
  document.addEventListener('keydown', onKeyDown);

  // Close on backdrop click (but not on the textarea itself)
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) {
      textareaEl.value = overlayTa.value;
      textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
      closeOverlay();
      textareaEl.focus();
    }
  });
}

function closeOverlay() {
  if (_syncInterval) {
    clearInterval(_syncInterval);
    _syncInterval = null;
  }
  if (_activeAiPanel) {
    _activeAiPanel.destroy();
    _activeAiPanel = null;
  }
  if (_activeOverlay && _activeOverlay.parentNode) {
    _activeOverlay.parentNode.removeChild(_activeOverlay);
  }
  _activeOverlay = null;
}
