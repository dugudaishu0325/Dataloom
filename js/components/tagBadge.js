// js/components/tagBadge.js - Tag badge / chip component

/**
 * Render a single tag badge.
 * @param {object} tag  - { id, name, color }
 * @param {object} [opts]
 * @param {boolean}[opts.removable]  show an X button to remove
 * @param {boolean}[opts.active]     highlight as selected/active
 * @param {string} [opts.size]       'sm' | 'md' (default md)
 */
export function renderTagBadge(tag, opts = {}) {
  if (!tag) return '';
  const bg = softColorFor(tag.color);
  const textColor = contrastTextFor(tag.color);
  const cls = [
    'tag-badge',
    `tag-size-${opts.size || 'md'}`,
    opts.active ? 'is-active' : '',
    opts.removable ? 'is-removable' : '',
  ].filter(Boolean).join(' ');
  return `
    <span class="${cls}" style="--chip-bg:${bg};--chip-text:${textColor};" data-tag-id="${tag.id}">
      <span class="tag-badge-name">${escapeHtml(tag.name)}</span>
      ${opts.removable ? '<button class="tag-badge-remove" type="button" aria-label="Remove">&times;</button>' : ''}
    </span>
  `;
}

/**
 * Render a list of tags.
 * @param {Tag[]} tags
 * @param {Map<number,Tag>} tagMap - map of id -> tag for lookup
 */
export function renderTagBadges(tagIds, tagMap) {
  if (!tagIds || tagIds.length === 0) return '';
  return tagIds
    .map((id) => tagMap.get(id))
    .filter(Boolean)
    .map((t) => renderTagBadge(t, { size: 'sm' }))
    .join('');
}

/* ============================================================
   Color helpers
   ============================================================ */

/**
 * Given a base color (#rrggbb), return a softened (Morandi) background.
 * Falls back gracefully if the input is invalid.
 */
export function softColorFor(color) {
  const rgb = parseColor(color);
  if (!rgb) return '#F5EFE6';
  // Mix 40% of the raw color with 60% of the warm cream base (#FDF8F0)
  // for a balanced Morandi tint — more saturated than the card's 35% mix,
  // but not overpowering, so the page background reads as softly colored.
  const r = Math.round(rgb.r * 0.40 + 253 * 0.60);
  const g = Math.round(rgb.g * 0.40 + 248 * 0.60);
  const b = Math.round(rgb.b * 0.40 + 240 * 0.60);
  return `rgb(${r}, ${g}, ${b})`;
}

export function contrastTextFor(color) {
  const rgb = parseColor(color);
  if (!rgb) return '#4A4039';
  // YIQ luminance
  const yiq = (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000;
  return yiq >= 160 ? '#4A4039' : '#FFFFFF';
}

export function parseColor(input) {
  if (!input) return null;
  const s = String(input).trim();

  // #rgb / #rrggbb
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    if (hex.length !== 6) return null;
    if (!/^[0-9a-f]{6}$/i.test(hex)) return null;
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }

  // rgb(r, g, b)
  const m = s.match(/rgba?\(([^)]+)\)/i);
  if (m) {
    const parts = m[1].split(',').map((p) => parseInt(p.trim(), 10));
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => !Number.isNaN(n))) {
      return { r: parts[0], g: parts[1], b: parts[2] };
    }
  }

  return null;
}

function escapeHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
