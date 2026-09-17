// js/services/export.js - JSONL export service
//
// Produces a `.jsonl` blob containing one JSON record per line. Each record
// follows the spec:
//
//   {"conversations": [{"role": "user", "content": "..."}, {"role": "assistant", "content": "..."}]}
//
// Optional fields (when present on the source conversation) are preserved as
// siblings of `conversations` so a downstream trainer can use them:
//
//   {"conversations":[...], "title":"...", "tags":[1,2], "starRating":4}

// js/services/export.js
//
// Shapes:
//   conversations: Array of raw IndexedDB records ({id, title, conversations, tags, ...})
//   opts.scope:        'untrained' | 'trained' | 'all'   (default 'untrained')
//   opts.includeMeta:  boolean                           (default false)
//   opts.filter:       optional pre-filter (same shape as db.getConversationsByFilter filter)

import { getConversationsByFilter } from './db.js';

/**
 * Convert a single conversation record into a plain object suitable for JSONL.
 * The `id` is always stripped because it's an internal primary key.
 */
export function conversationToRecord(conv, opts) {
  const includeMeta = !!(opts && opts.includeMeta);
  const turns = Array.isArray(conv.conversations) ? conv.conversations : [];
  const cleanTurns = turns
    .map((t) => {
      // Output order: role, thinking, content
      const out = { role: t.role || 'user' };
      if (t.thinking && String(t.thinking).trim()) {
        out.thinking = t.thinking;
      }
      out.content = t.content || '';
      return out;
    })
    // Drop empty turns so the export doesn't carry around whitespace noise.
    .filter((t) => t.content && t.content.trim().length > 0 || (t.thinking && t.thinking.trim().length > 0));

  const record = { conversations: cleanTurns };
  // Include main system prompt if present
  if (conv.systemPrompt && String(conv.systemPrompt).trim()) {
    record.systemPrompt = conv.systemPrompt;
  }
  if (includeMeta) {
    if (conv.title)        record.title = conv.title;
    if (Array.isArray(conv.tags) && conv.tags.length > 0) record.tags = conv.tags.slice();
    if (typeof conv.starRating === 'number' && conv.starRating > 0) record.starRating = conv.starRating;
  }
  return record;
}

/**
 * Convert a list of conversation records into a JSONL-formatted string.
 */
export function buildJsonl(conversations, opts) {
  const lines = [];
  for (const conv of conversations) {
    const record = conversationToRecord(conv, opts);
    lines.push(JSON.stringify(record));
  }
  // Use \n line endings - the canonical JSONL separator.
  return lines.join('\n') + (lines.length > 0 ? '\n' : '');
}

/**
 * Filter conversations by training status.
 */
export function applyScopeFilter(conversations, scope) {
  const arr = Array.isArray(conversations) ? conversations : [];
  if (!scope || scope === 'all') return arr.slice();
  if (scope === 'trained') return arr.filter((c) => !!c.trained);
  if (scope === 'untrained') return arr.filter((c) => !c.trained);
  return arr.slice();
}

/**
 * Trigger a browser download for the given JSONL text.
 */
export function downloadJsonl(filename, content) {
  const blob = new Blob([content], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 0);
}

/**
 * Build a sensible default filename for the export, e.g.
 *   dataloom_untrained_2026-09-08.jsonl
 */
export function buildFilename(scope, suffix) {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const validScopes = ['untrained', 'trained', 'all', 'selected'];
  const safeScope = validScopes.includes(scope) ? scope : 'untrained';
  const tail = suffix && /^[a-z0-9_-]+$/i.test(suffix) ? `_${suffix}` : '';
  return `dataloom_${safeScope}${tail}_${y}-${m}-${d}.jsonl`;
}

/**
 * Convenience: collect the conversations matching a given filter and scope,
 * build the JSONL string, and trigger the download.
 *
 * @returns {Promise<{count: number, filename: string}>}
 */
export async function exportAndDownload(filter, scope, opts) {
  const includeMeta = !!(opts && opts.includeMeta);
  const suffix = opts && opts.suffix;
  const baseFilter = filter || {};
  const finalScope = scope || 'untrained';

  const all = await getConversationsByFilter(baseFilter);
  const scoped = applyScopeFilter(all, finalScope);

  const jsonl = buildJsonl(scoped, { includeMeta });
  const filename = buildFilename(finalScope, suffix);
  downloadJsonl(filename, jsonl);
  return { count: scoped.length, filename };
}
