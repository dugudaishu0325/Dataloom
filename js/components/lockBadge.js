// js/components/lockBadge.js - Lock state indicators + toggle buttons.
//
// Two SVG paths are shared across every surface (data-list card, header
// toggle, multi-select button group) so the visual language stays
// consistent. Both are tiny line-art glyphs in the same Morandi palette
// as the rest of the app — open padlock means "not locked" and closed
// padlock means "locked". A subtle stroke-only difference is enough to
// read at 11px without screaming for attention.
//
// renderLockBadge() — inline indicator placed inside cards (top-right
//   corner of data + folder cards). It's not interactive on its own;
//   the surrounding card handles the click via data-action hooks.
// renderLockToggleButton() — full button used in page headers and the
//   data-list card's corner. Carries aria-pressed and a tooltip so it
//   reads correctly to assistive tech.
//
// Each surface chooses its own click semantics; this module does not
// wire any listeners — it only produces markup. The pages decide whether
// a click should toggle immediately, prompt for unlock confirmation, or
// trigger an entirely different action.

import { t } from '../i18n.js';

const LOCK_OPEN_SVG = `
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none"
       stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="4" y="11" width="16" height="10" rx="2"/>
    <path d="M8 11V7a4 4 0 0 1 7.5-2"/>
  </svg>
`;

const LOCK_CLOSED_SVG = `
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none"
       stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="4" y="11" width="16" height="10" rx="2"/>
    <path d="M8 11V7a4 4 0 0 1 8 0v4"/>
  </svg>
`;

/**
 * Render a small lock indicator meant to sit inside a card. Non-
 * interactive (no click handler, no role) so the surrounding card
 * retains its own click semantics.
 *
 * @param {object} opts
 * @param {boolean} opts.locked       whether the indicator should be on
 * @param {string}  [opts.className]  additional CSS classes
 * @param {string}  [opts.label]      aria-label override
 * @returns {string} HTML
 */
export function renderLockBadge({ locked, className = '', label } = {}) {
  const safeLocked = !!locked;
  const svg = safeLocked ? LOCK_CLOSED_SVG : LOCK_OPEN_SVG;
  const stateClass = safeLocked ? 'lock-badge--closed' : 'lock-badge--open';
  const ariaLabel = label || (safeLocked ? t('lockBadge.locked') : t('lockBadge.unlocked'));
  return `
    <span class="lock-badge ${stateClass} ${className}"
          role="img"
          aria-label="${ariaLabel}">${svg}</span>
  `;
}

/**
 * Render an interactive toggle button. Used in the page header on the
 * data-detail / data-create pages so the lock state is one click away
 * from the title bar.
 *
 * The caller passes an id so a delegated click handler on the page can
 * route the toggle without binding multiple handlers per page render.
 *
 * @param {object} opts
 * @param {boolean} opts.locked         current lock state
 * @param {string}  [opts.id]           DOM id (used by data-action hooks)
 * @param {string}  [opts.dataAction]   data-action attribute (defaults to "toggle-lock")
 * @param {string}  [opts.dataId]       data-id attribute when toggling a specific record
 * @param {string}  [opts.kind]         "conversation" | "folder" (used by the click handler)
 * @param {string}  [opts.ariaLabel]    override for aria-label
 * @returns {string} HTML
 */
export function renderLockToggleButton({
  locked,
  id = 'lock-toggle',
  dataAction = 'toggle-lock',
  dataId,
  kind = 'conversation',
  ariaLabel,
} = {}) {
  const safeLocked = !!locked;
  const svg = safeLocked ? LOCK_CLOSED_SVG : LOCK_OPEN_SVG;
  const stateClass = safeLocked ? 'lock-toggle--locked' : 'lock-toggle--unlocked';
  const labelText = safeLocked ? t('lockBadge.lockedClickToUnlock') : t('lockBadge.unlockedClickToLock');
  const label = ariaLabel || labelText;
  const dataIdAttr = dataId != null ? ` data-id="${dataId}"` : '';
  return `
    <button type="button"
            id="${id}"
            class="lock-toggle ${stateClass}"
            data-action="${dataAction}"
            data-kind="${kind}"${dataIdAttr}
            aria-pressed="${safeLocked ? 'true' : 'false'}"
            aria-label="${label}"
            title="${label}">
      ${svg}
    </button>
  `;
}

/**
 * Render a more compact badge variant suitable for the data-list card
 * corner. Carries a data-action hook so the card can route the click to
 * the lock toggle without re-binding a new listener on every card.
 *
 * @param {object} opts
 * @param {boolean} opts.locked         current lock state (false means "unlocked" badge)
 * @param {number}  opts.id             the underlying record's id
 * @param {string}  opts.kind           'folder' | 'conversation'
 * @returns {string} HTML
 */
export function renderLockCornerBadge({ locked, id, kind = 'folder' } = {}) {
  // For folders we expose BOTH states as a click target (so the user
  // can lock/unlock directly from the card corner without opening the
  // folder first). For conversations we only render the badge when
  // locked — there's no card-corner toggle for individual data, the
  // lock control lives on the detail page header.
  if (kind === 'conversation') {
    if (!locked) return '';
    return renderLockBadge({ locked: true, className: 'lock-badge--corner' });
  }
  const safeLocked = !!locked;
  const svg = safeLocked ? LOCK_CLOSED_SVG : LOCK_OPEN_SVG;
  const stateClass = safeLocked ? 'lock-badge--closed' : 'lock-badge--open';
  const ariaLabel = safeLocked ? t('lockBadge.lockedClickToUnlock') : t('lockBadge.unlockedClickToLock');
  return `
    <button type="button"
            class="lock-badge lock-badge--clickable ${stateClass} lock-badge--corner"
            data-action="toggle-folder-lock"
            data-id="${id}"
            aria-pressed="${safeLocked ? 'true' : 'false'}"
            aria-label="${ariaLabel}"
            title="${ariaLabel}">
      ${svg}
    </button>
  `;
}

export { LOCK_OPEN_SVG, LOCK_CLOSED_SVG };