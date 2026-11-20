// js/components/turnUtils.js - Shared turn-list helpers
//
// Both the Detail and New Data pages keep their turns as a plain array
// (state.record.conversations / state.turns) and reorder by swapping
// neighbours. The helper used to be copy-pasted in both pages; it lives
// here now so the two stay in sync.

/**
 * Swap the element at `idx` with its neighbour at `idx + delta`. Returns
 * true if the swap actually happened (i.e. the neighbour was in range),
 * false otherwise. Uses a plain destructure swap rather than splice so
 * the underlying array reference is preserved.
 *
 * @param {Array} arr
 * @param {number} idx
 * @param {number} delta  -1 for up, +1 for down
 * @returns {boolean}
 */
export function moveTurn(arr, idx, delta) {
  const target = idx + delta;
  if (!Array.isArray(arr)) return false;
  if (idx < 0 || idx >= arr.length) return false;
  if (target < 0 || target >= arr.length) return false;
  [arr[idx], arr[target]] = [arr[target], arr[idx]];
  return true;
}
