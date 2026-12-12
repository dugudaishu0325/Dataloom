// js/pages/dataDetail/mergeSplitUtils.js - Pure helpers for Merge / Split
//
// Deliberately free of DOM and DB access: the merge dialog, the split
// dialog and the detail page all share these rules, and
// tests/mergeSplit.test.mjs exercises them in plain Node.

/**
 * Normalize one turn into the shape the rest of the app expects.
 * Keeps `thinking` as-is (the save path drops it for non-assistant
 * turns, so nothing is lost here before the user reviews the result).
 */
export function cloneTurn(turn) {
  const t = turn || {};
  return {
    role: t.role || 'user',
    content: t.content || '',
    thinking: t.thinking || '',
  };
}

/**
 * Concatenate the primary entry's turns with each source's turns, in
 * the given order. Every turn is cloned so the result never shares
 * objects with the records it was built from.
 *
 * @param {Array} primaryTurns
 * @param {Array<Array>} sourceTurnLists  one turn list per merged entry, in order
 * @returns {Array}
 */
export function mergeTurnLists(primaryTurns, sourceTurnLists) {
  const out = (Array.isArray(primaryTurns) ? primaryTurns : []).map(cloneTurn);
  for (const list of (Array.isArray(sourceTurnLists) ? sourceTurnLists : [])) {
    for (const turn of (Array.isArray(list) ? list : [])) out.push(cloneTurn(turn));
  }
  return out;
}

/**
 * Union of tag ids across records, in first-seen order (the current
 * entry's tags first, then each merged entry's).
 *
 * @param {Array<{tags?: number[]}>} records
 * @returns {number[]}
 */
export function collectTagIds(records) {
  const seen = new Set();
  const out = [];
  for (const record of records || []) {
    for (const id of ((record && record.tags) || [])) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Split a turn list at `idx`: head = turns before idx, tail = idx onward.
 * Returns null when the cut would leave either side empty or the index
 * is not an integer.
 *
 * @param {Array} turns
 * @param {number} idx
 * @returns {{head: Array, tail: Array}|null}
 */
export function splitAt(turns, idx) {
  const list = Array.isArray(turns) ? turns : [];
  if (!Number.isInteger(idx)) return null;
  if (idx <= 0 || idx >= list.length) return null;
  return { head: list.slice(0, idx), tail: list.slice(idx) };
}

/**
 * Default title for the new entry produced by a split.
 */
export function defaultSplitTitle(title) {
  const base = String(title == null ? '' : title).trim() || 'Untitled';
  return `${base} (Part 2)`;
}
