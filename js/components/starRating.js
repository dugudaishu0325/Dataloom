// js/components/starRating.js - Star rating component (read-only and interactive)

/**
 * Render a star rating (read-only display).
 * @param {number} value - rating 0..5
 * @param {object} [opts]
 * @param {string} [opts.size] - 'sm' | 'md' | 'lg'
 * @param {boolean}[opts.showZero] - render empty stars when value is 0
 */
export function renderStarRating(value = 0, opts = {}) {
  const v = Math.max(0, Math.min(5, Math.round(value)));
  const size = opts.size || 'sm';
  const showZero = !!opts.showZero;
  if (v === 0 && !showZero) {
    return `<span class="star-rating star-size-${size} star-empty" aria-label="Unrated">\u2606\u2606\u2606\u2606\u2606</span>`;
  }
  const stars = [];
  for (let i = 1; i <= 5; i++) {
    stars.push(i <= v ? '\u2605' : '\u2606');
  }
  return `<span class="star-rating star-size-${size}" aria-label="${v} of 5">${stars.join('')}</span>`;
}

/**
 * Render an interactive star rating (used in editor / filter).
 * The returned element has data-action="set-rating" and data-value="N" on each star button.
 *
 * @param {number} value - current rating 0..5
 * @param {object} [opts]
 * @param {string} [opts.name] - form field name (optional)
 * @param {string} [opts.size] - size class
 */
export function renderInteractiveStars(value = 0, opts = {}) {
  const v = Math.max(0, Math.min(5, Math.round(value)));
  const size = opts.size || 'md';
  const buttons = [];
  for (let i = 1; i <= 5; i++) {
    const filled = i <= v ? 'is-filled' : '';
    buttons.push(
      `<button type="button" class="star-btn ${filled}" data-action="set-rating" data-value="${i}" aria-label="${i} stars">${'\u2605'}</button>`
    );
  }
  buttons.push(`<button type="button" class="star-btn star-clear ${v === 0 ? 'is-filled' : ''}" data-action="set-rating" data-value="0" aria-label="Clear rating">\u2606</button>`);

  return `
    <div class="star-rating-interactive star-size-${size}" role="radiogroup" aria-label="Star rating">
      ${buttons.join('')}
    </div>
  `;
}

/**
 * Bind star rating click handler to a container element.
 * @param {HTMLElement} container
 * @param {(rating: number) => void} onChange
 */
export function bindInteractiveStars(container, onChange) {
  if (!container) return;
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="set-rating"]');
    if (!btn) return;
    const val = parseInt(btn.dataset.value, 10);
    if (Number.isNaN(val)) return;
    // Update visual state
    container.querySelectorAll('.star-btn').forEach((el) => {
      const v = parseInt(el.dataset.value, 10);
      if (v === 0) {
        // The "clear" button is filled when no rating is selected
        el.classList.toggle('is-filled', val === 0 && v === 0);
      } else {
        el.classList.toggle('is-filled', v <= val);
      }
    });
    onChange(val);
  });
}
