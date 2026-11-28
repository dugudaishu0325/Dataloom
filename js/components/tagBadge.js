// js/components/tagBadge.js - Tag badge / chip component

import { softColorFor, contrastTextFor } from '../services/palette.js';

/**
 * Render a single tag badge.
 * @param {object} tag  - { id, name, color }
 * @param {object} [opts]
 * @param {boolean}[opts.removable]  show an X button to remove
 * @param {boolean}[opts.active]     highlight as selected/active
 * @param {string}  [opts.size]       'sm' | 'md' (default md)
    10| */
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

function escapeHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
