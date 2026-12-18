// Shared AI entry glyphs. Inline SVG with currentColor keeps every AI entry on the
// same Morandi lavender as the rest of the theme; no hardcoded colour or
// per-component artwork. The bulb uses currentColor so it reads as a quiet
// lavender glyph inside a soft tag-purple badge, never as a bright emoji.
import { escapeHtml } from './layout.js';

const AI_BULB_PATH = 'M9 18h6M10 21h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z';

export function renderAiEntryTitle(label) {
  return `
    <span class="ai-entry-title">
      <span class="ai-entry-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none"
             stroke="currentColor" stroke-width="1.6" stroke-linecap="round"
             stroke-linejoin="round"><path d="${AI_BULB_PATH}"/></svg>
      </span>
      <span class="ai-entry-label">${escapeHtml(String(label == null ? '' : label))}</span>
    </span>
  `;
}
