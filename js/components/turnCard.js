// js/components/turnCard.js - Shared turn-card renderer
//
// Detail and New Data used to each carry their own copy of this markup
// (renderTurnEditor / renderTurnCard). They have converged to the same
// structure, so it lives here now: role toggle, optional thinking block
// (assistant only), reorder group, remove button, content textarea.
//
// Visibility of the reorder / remove affordances is driven by `editable`
// — the pages render them only while their floating Edit button is
// expanded (open = editing). Non-editing mode renders a clean read-only
// card with a static "Turn N" label and no order or delete controls.
// Editing mode shows only the ↑ / ↓ reorder buttons and the × remove
// button — no index label — so the header has room to breathe.

import { escapeHtml } from './layout.js';

/**
 * @param {object} turn          { role, content, thinking }
 * @param {number} idx           index of this turn
 * @param {number} totalCount    total turns (for boundary states)
 * @param {object} [opts]
 * @param {boolean} [opts.editable=false]  show reorder + remove controls
 * @param {boolean} [opts.readonly=false]  disable role buttons + textareas
 * @returns {string} HTML for one `.turn-card`
 */
export function renderTurnCard(turn, idx, totalCount, opts = {}) {
  const editable = !!opts.editable;
  const readonly = !!opts.readonly;
  const role = turn.role || 'user';
  const safeTotal = Number.isFinite(totalCount) ? totalCount : 0;
  const isFirst = idx === 0;
  const isLast = idx === safeTotal - 1;
  // Bubble side: system + assistant point left, user points right. The
  // class drives the ::before/::after tail in CSS; watching and editing
  // share it so the tail never jumps when Edit expands.
  const sideClass = role === 'user' ? 'turn-card--right' : 'turn-card--left';
  // Stripe side mirrors the tail: system/assistant stripe on the left,
  // user stripe on the right. Kept as an explicit class (rather than
  // deriving from data-role in CSS alone) so the role→side mapping lives
  // in one place next to the tail mapping above.
  const stripeClass = role === 'user' ? 'turn-card--stripe-right' : 'turn-card--stripe-left';
  // Only assistant turns get a thinking field. user / system turns do not
  // render it at all - not hidden, just absent from the DOM - so the
  // toggle-thinking button can't sneak it back in by accident.
  // The whole label head (text + chevron) is one button so the hit area
  // is generous; the chevron hugs the word instead of floating at the
  // far right. Glyph reflects content state: ▾ = expanded (has
  // thinking), ▸ = collapsed (empty). The button is never disabled —
  // collapsing is a pure view toggle that works in read-only too.
  const thinkingBlock = role === 'assistant' ? `
      <div class="turn-field">
        <button type="button" class="turn-thinking-head" data-action="toggle-thinking"
                aria-expanded="${turn.thinking ? 'true' : 'false'}"><span class="turn-thinking-title">Thinking</span><span class="turn-thinking-chevron" aria-hidden="true">${turn.thinking ? '\u25BE' : '\u25B8'}</span></button>
        <textarea class="turn-textarea turn-thinking-area ${turn.thinking ? '' : 'hidden'}" data-field="thinking" rows="3"
                  placeholder="Optional internal reasoning that precedes the content..."${readonly ? ' disabled' : ''}>${escapeHtml(turn.thinking || '')}</textarea>
      </div>
  ` : '';
  const cardClass = `turn-card ${sideClass} ${stripeClass}${editable ? ' turn-card--editable' : ''}${readonly ? ' turn-card--readonly' : ''}`;
  // Reorder + remove controls exist only in editing mode (expanded FAB).
  // They are absent from the DOM otherwise (not CSS-hidden) so read-only
  // mode has no focusable / clickable leftovers. Editing mode shows just
  // the arrow buttons + remove — the "Turn N" label only appears in
  // read-only mode, keeping the edit header compact.
  const controls = editable ? `
        <div class="turn-reorder-group" aria-label="Reorder turn">
          <button type="button" class="turn-reorder-btn"
                  data-action="move-turn-up" data-turn-idx="${idx}"
                  aria-label="Move turn up" title="Move turn up"
                  ${isFirst ? 'aria-disabled="true"' : ''}>\u2191</button>
          <button type="button" class="turn-reorder-btn"
                  data-action="move-turn-down" data-turn-idx="${idx}"
                  aria-label="Move turn down" title="Move turn down"
                  ${isLast ? 'aria-disabled="true"' : ''}>\u2193</button>
        </div>
        <button type="button" class="turn-remove-btn" data-action="remove-turn" aria-label="Remove turn">&times;</button>
  ` : `<span class="turn-index turn-index--static">Turn ${idx + 1}</span>`;
  return `
    <div class="${cardClass}" data-turn-idx="${idx}" data-role="${escapeHtml(role)}">
      <div class="turn-card-header">
        <div class="turn-role-toggle" role="tablist" aria-label="Turn role">
          <button type="button" class="turn-role-btn ${role === 'system' ? 'is-active' : ''}" data-role="system" data-action="set-role"${readonly ? ' disabled' : ''}>System</button>
          <button type="button" class="turn-role-btn ${role === 'user' ? 'is-active' : ''}" data-role="user" data-action="set-role"${readonly ? ' disabled' : ''}>User</button>
          <button type="button" class="turn-role-btn ${role === 'assistant' ? 'is-active' : ''}" data-role="assistant" data-action="set-role"${readonly ? ' disabled' : ''}>Assistant</button>
        </div>
        ${controls}
      </div>

      ${thinkingBlock}

      <div class="turn-field">
        <label class="turn-field-label">Content</label>
        <textarea class="turn-textarea" data-field="content" rows="4"
                  placeholder="The text of this turn..."${readonly ? ' disabled' : ''}>${escapeHtml(turn.content || '')}</textarea>
      </div>
    </div>
  `;
}
