// js/components/starRating.js - Star rating component (read-only and interactive)
//
// Read-only and editing share the same glyphs, sizes and spacing — the
// only difference is whether the stars are buttons (editing) or a plain
// span (read-only). Both always render exactly 5 glyphs so toggling Edit
// never shifts layout. Clearing is done by clicking the currently
// selected star again (no separate ☆ clear button).

import { t } from '../i18n.js';

function clampRating(value) {
  return Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
}

function sizeClass(opts = {}, fallback = 'md') {
  return `star-size-${opts.size || fallback}`;
}

function starGlyphs(value) {
  const v = clampRating(value);
  const glyphs = [];
  for (let i = 1; i <= 5; i++) {
    glyphs.push(i <= v ? '★' : '☆');
  }
  return glyphs;
}

/**
 * Render a star rating (read-only display).
 * @param {number} value - rating 0..5
 * @param {object} [opts]
 * @param {string} [opts.size] - 'sm' | 'md' | 'lg'
 * @param {boolean}[opts.showZero] - render empty stars when value is 0
 */
export function renderStarRating(value = 0, opts = {}) {
  const v = clampRating(value);
  const size = sizeClass(opts, 'sm');
  const showZero = !!opts.showZero;
  if (v === 0 && !showZero) {
    return `<span class="star-rating ${size} star-empty" aria-label="${t('starRating.unrated')}">☆☆☆☆☆</span>`;
  }
  return `<span class="star-rating ${size}${v === 0 ? ' star-empty' : ''}" aria-label="${v === 0 ? t('starRating.unrated') : t('starRating.outOfFive', { value: v })}">${starGlyphs(v).join('')}</span>`;
}

/**
 * Render an interactive star rating (used in editor / filter).
 * Same 5 glyphs as the read-only version; clicking the selected star
 * again clears back to 0. Pass `disabled=true` for a read-only-looking
 * but layout-identical placeholder.
 *
 * @param {number} value - current rating 0..5
 * @param {object} [opts]
 * @param {string} [opts.size] - size class
 * @param {boolean} [opts.disabled] - render inert buttons (read-only mirror)
 */
export function renderInteractiveStars(value = 0, opts = {}) {
  const v = clampRating(value);
  const size = sizeClass(opts);
  const disabled = !!opts.disabled;
  const buttons = [];
  for (let i = 1; i <= 5; i++) {
    const filled = i <= v ? 'is-filled' : '';
    buttons.push(
      `<button type="button" class="star-btn ${filled}" data-action="set-rating" data-value="${i}" aria-label="${v === i ? t('starRating.clearCurrently', { count: i }) : t('starRating.nStars', { count: i })}"${disabled ? ' disabled aria-disabled="true"' : ''}>${i <= v ? '★' : '☆'}</button>`
    );
  }

  return `
    <div class="star-rating-interactive ${size}" role="radiogroup" aria-label="${t('starRating.starRating')}"${disabled ? ' aria-disabled="true"' : ''}>
      ${buttons.join('')}
    </div>
  `;
}

/**
 * Re-sync an already-mounted interactive widget after an external state
 * change (AI fill, dirty-reset, page re-render that reused the node).
 * Keeps the single bindInteractiveStars listener intact — only glyphs,
 * filled flags, aria-labels and the cached value move.
 */
export function syncInteractiveStars(container, value) {
  if (!container) return;
  const next = clampRating(value);
  container.dataset.ratingValue = String(next);
  container.querySelectorAll('.star-btn').forEach((el) => {
    const v = parseInt(el.dataset.value, 10);
    if (Number.isNaN(v)) return;
    const filled = v <= next;
    el.classList.toggle('is-filled', filled);
    el.textContent = filled ? '★' : '☆';
    el.setAttribute('aria-label', next === v ? t('starRating.clearCurrently', { count: v }) : t('starRating.nStars', { count: v }));
  });
}
/**
 * Bind star rating click handler to a container element. Clicking the
 * currently-selected star toggles it back to 0 (replaces the old ☆
 * clear button). Disabled buttons are ignored. Safe to call once per
 * node — re-binding replaces nothing, so pages must guard duplicates.
 * @param {HTMLElement} container
 * @param {(rating: number) => void} onChange
 */
export function bindInteractiveStars(container, onChange) {
  if (!container) return;
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="set-rating"]');
    if (!btn || btn.disabled) return;
    const val = parseInt(btn.dataset.value, 10);
    if (Number.isNaN(val)) return;
    const next = val === clampRating(container.dataset.ratingValue) ? 0 : val;
    container.dataset.ratingValue = String(next);
    // Update visual state
    container.querySelectorAll('.star-btn').forEach((el) => {
      const v = parseInt(el.dataset.value, 10);
      const filled = v <= next;
      el.classList.toggle('is-filled', filled);
      el.textContent = filled ? '★' : '☆';
      el.setAttribute('aria-label', next === v ? t('starRating.clearCurrently', { count: v }) : t('starRating.nStars', { count: v }));
    });
    onChange(next);
  });
}
