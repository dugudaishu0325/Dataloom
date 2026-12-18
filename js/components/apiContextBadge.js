// js/components/apiContextBadge.js - "context limit" pill for API rows.
//
// A single renderer shared by every place an API is shown as a row, so
// the Primary / Secondary slot buttons and the API selector dialog list
// always present the number identically.
//
// Two surfaces need it:
//   - settings.js  → the collapsed slot row (`.api-slot-*`)
//   - apiSelector.js → the picker list rows (`.api-selector-item-*`)
//
// Both pass the same object in; only the wrapper class differs, so the
// text, the "estimated" caveat, and the tooltip wording can never drift
// apart between the two views.
//
// The number comes from `resolveApiContextLimit()`, which prefers the
// value stored on the API record and falls back to a fuzzy match against
// the user's editable catalogue. When neither yields anything we return
// an empty string — the caller drops it straight into its template, so
// the row simply keeps its previous two-line layout.

import { formatTokens, formatTokensLong, resolveApiContextLimit } from '../services/contextLimits.js';
import { escapeHtml } from './layout.js';
import { t } from '../i18n.js';

/**
 * Render the context-limit pill for one API.
 *
 * @param {object|null} api   The API record to describe.
 * @param {Array} [groups]    Context-limit catalogue (see services/contextLimits.js).
 * @param {object} [opts]
 * @param {string} [opts.className]  Extra class for the pill, e.g. 'api-slot-ctx'.
 * @returns {string} HTML — empty string when there is nothing to show.
 */
export function renderApiContextBadge(api, groups, opts = {}) {
  const resolved = resolveApiContextLimit(api, groups);
  if (!resolved) return '';

  const { limit, source } = resolved;
  const compact = formatTokens(limit);
  const long = formatTokensLong(limit);

  // Where the number came from, said plainly. A value typed by the user
  // in the API dialog is stated as-is; anything pulled from the shared
  // catalogue is an estimate, because provider limits move.
  const isEstimate = source === 'catalogue';
  const suffix = isEstimate ? t('apiContextBadge.estimatedSuffix') : '';
  const label = `${long}${suffix}`;
  const title = isEstimate
    ? t('apiContextBadge.estimatedTitle', { limit: long })
    : t('apiContextBadge.title', { limit: long });

  const cls = ['api-ctx-badge', opts.className].filter(Boolean).join(' ');

  return `
    <span class="${escapeHtml(cls)}${isEstimate ? ' is-estimate' : ''}"
          title="${escapeHtml(title)}"
          aria-label="${escapeHtml(title)}">${escapeHtml(compact)}${escapeHtml(suffix)}</span>
  `;
}