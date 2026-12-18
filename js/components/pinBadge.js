// js/components/pinBadge.js - Pin-to-top visual indicator.
//
// Small, non-interactive pin glyph rendered in the corner of a card. Like
// the lock badge module this file only produces markup — the surrounding
// card handles click semantics, and the multi-select dropdown in the
// action bar is the single source of truth for toggling `pinned` state.
//
// We keep the visual treatment distinct from the lock badge so the two
// affordances never get confused: pin = soft lavender accent (matching
// the app's Morandi lavender palette), lock = muted red wash. The pin
// sits to the LEFT of the lock badge at the top-right of the card so
// the two form a single badge cluster when both are present.

import { t } from '../i18n.js';

const PIN_SVG = `
  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
    <path d="M12 2l2.4 7.4H22l-6 4.6 2.3 7L12 16.4 5.7 21l2.3-7-6-4.6h7.6z"/>
  </svg>
`;

/**
 * Render a small pin indicator for the corner of a data or folder card.
 * Returns an empty string when not pinned, so callers can drop the
 * result directly into the template without a guard.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.pinned]  whether the indicator should render
 * @returns {string} HTML
 */
export function renderPinCornerBadge({ pinned = false } = {}) {
  if (!pinned) return '';
  return `
    <span class="pin-badge pin-badge--corner"
          role="img"
          aria-label="${t('pinBadge.pinnedToTop')}"
          title="${t('pinBadge.pinnedToTop')}">${PIN_SVG}</span>
  `;
}
