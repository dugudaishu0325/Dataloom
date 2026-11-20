// js/services/contextLimits.js - Model context window reference data
//
// A user-editable catalogue of model context windows, grouped by the
// context size so models that share the same limit live together.
//
// Data shape (one group):
//   { id: 'g1', limit: 1000000, note: '', models: ['claude-...', ...] }
//
// The catalogue is a *reference*, not gospel: provider limits change,
// so every surface that shows a number also shows an "estimate" hint.
//
// This module is intentionally storage-agnostic — it knows how to seed
// defaults, normalize user edits, format numbers, and fuzzy-match a
// model id against the catalogue. Persistence lives in db.js.

/**
 * Seed catalogue. One entry per distinct context size, from the user's
 * reference table:
 *   Meta     — Llama 4 Scout / flagship open source   10M
 *   Google   — Gemini Flash family                  1M ~ 2M
 *   Anthropic— Claude 5.5 / Fable / Gemini Pro /
 *              DeepSeek V4+R1 / Qwen 3 / 3.5-Plus    1M
 *   OpenAI   — GPT-5.6 (Sol / Terra) / GPT-6         200K (some 1M+)
 */
export const DEFAULT_CONTEXT_LIMITS = [
  {
    id: 'g1',
    limit: 10000000,
    note: 'Meta — flagship open source',
    models: [
      'llama-4-scout',
    ],
  },
  {
    id: 'g2',
    limit: 2000000,
    note: 'Google — Gemini Flash family',
    models: [
      'gemini-1.5-flash',
      'gemini-2.0-flash',
      'gemini-2.5-flash',
      'gemini-3-flash',
    ],
  },
  {
    id: 'g3',
    limit: 1000000,
    note: 'Anthropic / Google Pro / DeepSeek / Qwen',
    models: [
      'claude-5.5-opus',
      'claude-5.5-sonnet',
      'claude-fable-5',
      'claude-fable-5.1',
      'gemini-3.1-pro',
      'gemini-4-argon',
      'deepseek-v4-pro',
      'deepseek-v4-flash',
      'deepseek-r1',
      'qwen-3.5-plus',
      'qwen-3',
    ],
  },
  {
    id: 'g4',
    limit: 200000,
    note: 'OpenAI — some modes support 1M+',
    models: [
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-6',
    ],
  },
];

/**
 * Format a token count in a compact, human-friendly way.
 * 200000      -> "200K"
 * 1000000     -> "1M"
 * 1050000     -> "1.05M"
 * 1234567     -> "1,234,567"
 */
export function formatTokens(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '—';
  if (num >= 1000000) {
    const millions = num / 1000000;
    // Trim trailing zeros: 2.0M -> 2M
    const label = Number.isInteger(millions)
      ? String(millions)
      : millions.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return `${label}M`;
  }
  if (num >= 1000) {
    const thousands = num / 1000;
    const label = Number.isInteger(thousands)
      ? String(thousands)
      : thousands.toFixed(1).replace(/\.0$/, '');
    return `${label}K`;
  }
  return String(num);
}

/**
 * Format a token count with full separators, for places where precision
 * matters (e.g. the API dialog hint): 1000000 -> "1,000,000 tokens".
 */
export function formatTokensLong(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '—';
  return `${num.toLocaleString('en-US')} tokens`;
}

/**
 * Reduce a model id to a comparable key:
 *   - lowercase
 *   - drop a leading "models/" (Gemini) or "anthropic/" style provider path
 *   - drop trailing "-latest" / "-preview" / date stamps like "-2024-05-01"
 *   - collapse separators to single dashes
 */
export function normalizeModelKey(id) {
  let key = (id == null ? '' : String(id)).trim().toLowerCase();
  if (!key) return '';
  // Strip provider-ish path prefixes: "models/gemini-2.5-flash", "openai/gpt-4o".
  key = key.replace(/^models\//, '');
  const slash = key.lastIndexOf('/');
  if (slash !== -1) key = key.slice(slash + 1);
  // Strip date / version stamps: "gpt-4o-2024-08-06", "claude-3-5-sonnet-20241022".
  key = key.replace(/[-_]?\d{4}[-_]\d{2}[-_]\d{2}\b/g, '');
  key = key.replace(/[-_]\d{8}\b/g, '');
  // Strip common release suffixes.
  key = key.replace(/[-_]latest$/, '');
  key = key.replace(/[-_]preview$/, '');
  // Collapse separators.
  key = key.replace(/[_\s]+/g, '-');
  key = key.replace(/-+/g, '-');
  return key.replace(/^-|-$/g, '');
}

/**
 * Split a normalized key into comparable tokens.
 * "claude-5.5-opus" -> ["claude", "5.5", "opus"]
 */
function tokenize(key) {
  return key.split('-').filter(Boolean);
}

/**
 * Score how well a model id matches a catalogue entry name.
 * Returns 0 when there is no meaningful relationship.
 */
function scoreMatch(modelKey, entryName) {
  if (!modelKey || !entryName) return 0;
  const entryKey = normalizeModelKey(entryName);
  if (!entryKey) return 0;
  if (modelKey === entryKey) return 1;

  // One contains the other (e.g. "gpt-4o-mini" vs "gpt-4o").
  if (modelKey.length >= 4 && entryKey.length >= 4) {
    if (modelKey.includes(entryKey)) return 0.9;
    if (entryKey.includes(modelKey)) return 0.85;
  }

  // Token overlap: how many of the shorter key's tokens appear in the
  // longer one. Guards against short tokens matching by accident.
  const a = tokenize(modelKey);
  const b = tokenize(entryKey);
  if (a.length === 0 || b.length === 0) return 0;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const longSet = new Set(long);
  let hits = 0;
  for (const t of short) {
    if (t.length < 2) continue; // skip single chars ("3", "4")
    if (longSet.has(t)) { hits += 1; continue; }
    // Prefix-ish match: "sonnet" vs "sonnet5".
    for (const lt of long) {
      if (lt.length > t.length && lt.startsWith(t)) { hits += 1; break; }
      if (t.length > lt.length && t.startsWith(lt)) { hits += 1; break; }
    }
  }
  const ratio = hits / short.length;
  return ratio >= 0.6 ? 0.5 + ratio * 0.3 : 0;
}

/**
 * Find the best context-limit match for a model id.
 * @param {string} modelId
 * @param {Array<{id:string,limit:number,models:string[]}>} groups
 * @returns {{limit:number, matchedName:string, groupId:string, score:number}|null}
 */
export function matchContextLimit(modelId, groups) {
  if (!Array.isArray(groups) || groups.length === 0) return null;
  const modelKey = normalizeModelKey(modelId);
  if (!modelKey) return null;

  let best = null;
  for (const group of groups) {
    const limit = Number(group && group.limit);
    if (!Number.isFinite(limit) || limit <= 0) continue;
    const names = Array.isArray(group.models) ? group.models : [];
    for (const name of names) {
      const score = scoreMatch(modelKey, name);
      if (score <= 0) continue;
      if (!best || score > best.score) {
        best = {
          limit,
          matchedName: name,
          groupId: group.id,
          score,
        };
      }
    }
  }
  return best;
}

/**
 * Resolve the context window worth DISPLAYING for a saved API record.
 *
 * Preference order:
 *   1. `api.contextLimit` — the value stored on the API record itself.
 *      This wins because it is what the detail dialog showed (and
 *      possibly let the user override) at save time.
 *   2. The catalogue — fuzzy-match `api.model` against the user's group
 *      list. This is the fallback for records saved before a limit was
 *      ever recorded, and it keeps working when the user edits the
 *      catalogue afterwards.
 *
 * Returning `null` means "nothing trustworthy to show"; callers should
 * omit the badge entirely rather than render a placeholder.
 *
 * @param {object|null} api  An API record (`model`, `contextLimit`, …).
 * @param {Array<{id:string,limit:number,models:string[]}>} [groups]
 *   The catalogue. Omit to skip the fallback lookup.
 * @returns {{limit:number, source:'api'|'catalogue', matchedName?:string}|null}
 */
export function resolveApiContextLimit(api, groups) {
  if (!api) return null;
  const stored = Number(api.contextLimit);
  if (Number.isFinite(stored) && stored > 0) {
    return { limit: Math.round(stored), source: 'api' };
  }
  const match = matchContextLimit(api.model, groups);
  if (!match) return null;
  return { limit: match.limit, source: 'catalogue', matchedName: match.matchedName };
}

/**
 * Normalize a group list coming from storage or from the editor:
 *   - limit becomes a positive integer
 *   - model names are trimmed, de-duplicated (case-insensitive)
 *   - groups with an invalid limit are dropped
 *   - groups keep their ids; missing ids get a fresh one
 *
 * Groups with zero models are kept on purpose: a user may create a group
 * first and fill in its model names afterwards.
 */
export function normalizeContextGroups(groups) {
  const list = Array.isArray(groups) ? groups : [];
  const out = [];
  const seenNames = new Set();
  list.forEach((group, index) => {
    if (!group) return;
    const limit = Math.round(Number(group.limit));
    if (!Number.isFinite(limit) || limit <= 0) return;
    const models = [];
    const localSeen = new Set();
    (Array.isArray(group.models) ? group.models : []).forEach((raw) => {
      const name = (raw == null ? '' : String(raw)).trim();
      if (!name) return;
      const key = normalizeModelKey(name);
      if (!key) return;
      if (localSeen.has(key) || seenNames.has(key)) return;
      localSeen.add(key);
      seenNames.add(key);
      models.push(name);
    });
    out.push({
      id: group.id || `g${index + 1}_${limit}`,
      limit,
      note: (group.note == null ? '' : String(group.note)).trim(),
      models,
    });
  });
  return out;
}

/**
 * Sort groups by context size (largest first) — the most relevant limits
 * sit at the top of the list.
 */
export function sortContextGroups(groups) {
  return (Array.isArray(groups) ? groups.slice() : [])
    .sort((a, b) => (Number(b.limit) || 0) - (Number(a.limit) || 0));
}

/**
 * Deep clone of the seed catalogue with fresh ids, safe to mutate.
 */
export function cloneDefaults() {
  return DEFAULT_CONTEXT_LIMITS.map((g, i) => ({
    id: g.id || `g${i + 1}`,
    limit: g.limit,
    note: g.note || '',
    models: (g.models || []).slice(),
  }));
}
