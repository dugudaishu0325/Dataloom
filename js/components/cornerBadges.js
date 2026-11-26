// js/components/cornerBadges.js - Cluster the corner badges into one container.
//
// A data / folder card can show a lock badge and a pin badge at the same
// time. Rather than positioning each one with its own right-offset (which
// couples the pin's position to the lock's width across files), both are
// wrapped in a single flex container pinned to the card's top-right corner.
// The pin sits to the LEFT of the lock (see .card-corner-badges in
// css/features/card-corner.css), matching the historical layout.

/**
 * Wrap the corner badges in a shared flex container.
 *
 * @param {object} opts
 * @param {string} [opts.lock]  lock badge markup (empty when none)
 * @param {string} [opts.pin]   pin badge markup (empty when none)
 * @returns {string} HTML — empty string when neither badge is present
 */
export function renderCornerBadges({ lock = '', pin = '' } = {}) {
  if (!lock && !pin) return '';
  return `<div class="card-corner-badges">${lock}${pin}</div>`;
}
