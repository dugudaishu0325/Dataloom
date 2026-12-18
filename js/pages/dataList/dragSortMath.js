// js/pages/dataList/dragSortMath.js - Pure geometry for manual drag sort
//
// Kept separate from dragSort.js (which owns the pointer session and the
// DOM) so the index/shift math can be unit-tested in Node without a DOM.
// All values are in list-content coordinates: tops/heights come from
// offsetTop/offsetHeight, which transforms do not affect.
//
// Model: the dragged card is at `sourceIndex` in a group. While dragging,
// its space collapses (cards after it move up by `extent`) and an insertion
// slot opens at `insertIndex` among the REMAINING cards (cards at/after the
// slot move down by `extent`). A remaining card r maps back to original
// index r when r < sourceIndex, else r + 1. `insertIndex` ranges
// 0..remaining.length.

/**
 * Shift (in px) applied to each remaining card for a given insertion slot.
 * @param {{count:number, sourceIndex:number, insertIndex:number, extent:number}} args
 *   count = number of remaining cards (group size - 1)
 * @returns {number[]} shift per remaining card, in remaining order
 */
export function computeShiftOffsets({ count, sourceIndex, insertIndex, extent }) {
  const shifts = [];
  for (let r = 0; r < count; r++) {
    const collapse = r >= sourceIndex ? -extent : 0;
    const openSlot = r >= insertIndex ? extent : 0;
    shifts.push(collapse + openSlot);
  }
  return shifts;
}

/**
 * Visual metrics of the remaining cards for a candidate insertion slot:
 * collapsing the source card and opening the slot at `insertIndex`.
 * @param {{tops:number[], heights:number[], sourceIndex:number, insertIndex:number, extent:number}} args
 *   tops/heights describe the remaining cards, in remaining order
 * @returns {{top:number,height:number}[]}
 */
export function computeSlotLayout({ tops, heights, sourceIndex, insertIndex, extent }) {
  const layout = [];
  for (let r = 0; r < tops.length; r++) {
    const collapse = r >= sourceIndex ? -extent : 0;
    const openSlot = r >= insertIndex ? extent : 0;
    layout.push({ top: tops[r] + collapse + openSlot, height: heights[r] });
  }
  return layout;
}

/**
 * Nearest insertion slot (0..layout.length) for a pointer y. Cards are
 * compared by their midpoint, so even when the pointer sits over the middle
 * of one big card there is always a slot above or below it - never "nowhere".
 * @param {number} pointerY
 * @param {{top:number,height:number}[]} layout
 * @returns {number}
 */
export function computeInsertIndex(pointerY, layout) {
  for (let i = 0; i < layout.length; i++) {
    const mid = layout[i].top + layout[i].height / 2;
    if (pointerY < mid) return i;
  }
  return layout.length;
}

/**
 * Y of the insertion line for a slot, in list content coordinates.
 * @param {{top:number,height:number}[]} layout
 * @param {number} insertIndex
 * @param {number} gap  list row gap
 * @returns {number}
 */
export function computeLineY(layout, insertIndex, gap) {
  if (layout.length === 0) return 0;
  if (insertIndex <= 0) return Math.max(0, layout[0].top - gap / 2);
  const prev = layout[Math.min(insertIndex, layout.length) - 1];
  return prev.top + prev.height + gap / 2;
}

/**
 * Final id order after moving ids[sourceIndex] to slot `insertIndex`.
 * @param {number[]} ids
 * @param {number} sourceIndex
 * @param {number} insertIndex
 * @returns {number[]} new array; input is not mutated
 */
export function buildReorderedIds(ids, sourceIndex, insertIndex) {
  const rest = ids.filter((_, i) => i !== sourceIndex);
  rest.splice(Math.max(0, Math.min(insertIndex, rest.length)), 0, ids[sourceIndex]);
  return rest;
}
