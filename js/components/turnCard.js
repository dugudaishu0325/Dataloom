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
import { t } from '../i18n.js';

// The triangle is drawn as a filled SVG path that spans the whole icon box,
// so what the user sees is exactly what receives the click. A text glyph
// paints outside its own line box and left a ~3px dead band above the tip.
const THINKING_CHEVRON = `<svg viewBox="0 0 16 16" fill="currentColor" focusable="false"><path d="M2 5 L14 5 L8 13 Z"/></svg>`;
const THINKING_CHEVRON_COLLAPSED = `<svg viewBox="0 0 16 16" fill="currentColor" focusable="false"><path d="M5 2 L5 14 L13 8 Z"/></svg>`;

/**
 * Fold / unfold a card's thinking area. Pure view state: no data or dirty
 * flag is touched, so both Detail and New Data can share it in read-only
 * and editing mode alike. Callers pass the clicked toggle button.
 *
 * @param {HTMLElement} toggleBtn  the `[data-action="toggle-thinking"]` button
 */
export function toggleThinking(toggleBtn) {
  const area = toggleBtn.closest('.turn-card').querySelector('.turn-thinking-area');
  if (!area) return;
  const isHidden = area.classList.toggle('hidden');
  toggleBtn.querySelector('.turn-thinking-chevron').innerHTML = isHidden ? THINKING_CHEVRON_COLLAPSED : THINKING_CHEVRON;
  toggleBtn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
}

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
  // far right. An inline SVG triangle fills its box exactly, so the drawn
  // triangle and the clickable area cannot drift apart with font metrics.
  // Down = expanded (has thinking), right = collapsed (empty). The button
  // is never disabled — collapsing is a pure view toggle that works in
  // read-only too.
  const thinkingBlock = role === 'assistant' ? `
      <div class="turn-field">
        <button type="button" class="turn-thinking-head" data-action="toggle-thinking"
                aria-expanded="${turn.thinking ? 'true' : 'false'}"><span class="turn-thinking-title">${t('turnCard.thinking')}</span><span class="turn-thinking-chevron" aria-hidden="true">${turn.thinking ? THINKING_CHEVRON : THINKING_CHEVRON_COLLAPSED}</span></button>
        <textarea class="turn-textarea turn-thinking-area ${turn.thinking ? '' : 'hidden'}" data-field="thinking" rows="3"
                  placeholder="${t('turnCard.thinkingPlaceholder')}"${readonly ? ' disabled' : ''}>${escapeHtml(turn.thinking || '')}</textarea>
      </div>
  ` : '';
  const cardClass = `turn-card ${sideClass} ${stripeClass}${editable ? ' turn-card--editable' : ''}`;
  // Reorder + remove controls exist only in editing mode (expanded FAB).
  // They are absent from the DOM otherwise (not CSS-hidden) so read-only
  // mode has no focusable / clickable leftovers. Editing mode shows just
  // the arrow buttons + remove — the "Turn N" label only appears in
  // read-only mode, keeping the edit header compact.
  const controls = editable ? `
        <div class="turn-reorder-group" aria-label="${t('turnCard.reorderTurn')}">
          <button type="button" class="turn-reorder-btn"
                  data-action="move-turn-up" data-turn-idx="${idx}"
                  aria-label="${t('turnCard.moveUp')}" title="${t('turnCard.moveUp')}"
                  ${isFirst ? 'aria-disabled="true"' : ''}>\u2191</button>
          <button type="button" class="turn-reorder-btn"
                  data-action="move-turn-down" data-turn-idx="${idx}"
                  aria-label="${t('turnCard.moveDown')}" title="${t('turnCard.moveDown')}"
                  ${isLast ? 'aria-disabled="true"' : ''}>\u2193</button>
        </div>
        <button type="button" class="turn-remove-btn" data-action="remove-turn" aria-label="${t('turnCard.removeTurn')}">&times;</button>
  ` : `<span class="turn-index turn-index--static">${t('turnCard.turnN', { index: idx + 1 })}</span>`;
  return `
    <div class="${cardClass}" data-turn-idx="${idx}" data-role="${escapeHtml(role)}">
      <div class="turn-card-header">
        <div class="turn-role-toggle" role="tablist" aria-label="${t('turnCard.turnRole')}">
          <button type="button" class="turn-role-btn ${role === 'system' ? 'is-active' : ''}" data-role="system" data-action="set-role"${readonly ? ' disabled' : ''}>${t('turnCard.roleSystem')}</button>
          <button type="button" class="turn-role-btn ${role === 'user' ? 'is-active' : ''}" data-role="user" data-action="set-role"${readonly ? ' disabled' : ''}>${t('turnCard.roleUser')}</button>
          <button type="button" class="turn-role-btn ${role === 'assistant' ? 'is-active' : ''}" data-role="assistant" data-action="set-role"${readonly ? ' disabled' : ''}>${t('turnCard.roleAssistant')}</button>
        </div>
        ${controls}
      </div>

      ${thinkingBlock}

      <div class="turn-field">
        <label class="turn-field-label">${t('turnCard.content')}</label>
        <textarea class="turn-textarea" data-field="content" rows="4"
                  placeholder="${t('turnCard.contentPlaceholder')}"${readonly ? ' disabled' : ''}>${escapeHtml(turn.content || '')}</textarea>
      </div>
    </div>
  `;
}
