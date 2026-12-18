// tests/dragSort.test.mjs
// Tests for the pure layout helpers in js/pages/dataList/dragSortMath.js.
// Run with: node tests/dragSort.test.mjs

import {
  computeShiftOffsets,
  computeSlotLayout,
  computeInsertIndex,
  computeLineY,
  buildReorderedIds,
} from '../js/pages/dataList/dragSortMath.js';

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}

/* ---------------- computeShiftOffsets ---------------- */
// Source at original index 1, so 3 remaining cards; extent = height + gap.
console.log('\ncomputeShiftOffsets');
check('drop after itself keeps zero shift',
  computeShiftOffsets({ count: 3, sourceIndex: 1, insertIndex: 1, extent: 108 }),
  [0, 0, 0]);
check('drop at top pushes everyone below down',
  computeShiftOffsets({ count: 3, sourceIndex: 1, insertIndex: 0, extent: 108 }),
  [108, 0, 0]);
check('drop at bottom pulls everyone above up',
  computeShiftOffsets({ count: 3, sourceIndex: 1, insertIndex: 3, extent: 108 }),
  [0, -108, -108]);
check('drop mid moves the next card up',
  computeShiftOffsets({ count: 3, sourceIndex: 1, insertIndex: 2, extent: 108 }),
  [0, -108, 0]);

/* ---------------- computeSlotLayout ---------------- */
// Remaining cards (the source is already excluded): tops 0, 216, 324.
console.log('\ncomputeSlotLayout');
const tops = [0, 216, 324];
const heights = [100, 100, 100];
const layout = computeSlotLayout({ tops, heights, sourceIndex: 1, insertIndex: 2, extent: 108 });
check('keeps one entry per remaining card', layout.length, 3);
check('card above the source untouched', layout[0], { top: 0, height: 100 });
check('card after the source collapses up', layout[1], { top: 108, height: 100 });
check('slot after a card leaves it in place', layout[2], { top: 324, height: 100 });

/* ---------------- computeInsertIndex ---------------- */
console.log('\ncomputeInsertIndex');
check('above first midpoint -> 0', computeInsertIndex(10, layout), 0);
check('below first midpoint -> 1', computeInsertIndex(60, layout), 1);
check('over the middle of a big card still resolves to a slot',
  computeInsertIndex(260, layout), 2);
check('past the last card -> end', computeInsertIndex(9999, layout), 3);
check('empty layout -> 0', computeInsertIndex(50, []), 0);

/* ---------------- computeLineY ---------------- */
console.log('\ncomputeLineY');
check('top slot above first card', computeLineY(layout, 0, 8), 0);
check('between cards sits in the gap', computeLineY(layout, 1, 8), 104);
check('end slot after last card', computeLineY(layout, 3, 8), 428);
check('empty layout is zero', computeLineY([], 0, 8), 0);

/* ---------------- buildReorderedIds ---------------- */
console.log('\nbuildReorderedIds');
const ids = [5, 9, 2, 7];
check('move first to last', buildReorderedIds(ids, 0, 3), [9, 2, 7, 5]);
check('move last to first', buildReorderedIds(ids, 3, 0), [7, 5, 9, 2]);
check('no-op keeps order', buildReorderedIds(ids, 2, 2), [5, 9, 2, 7]);
check('clamps out-of-range slot', buildReorderedIds(ids, 1, 99), [5, 2, 7, 9]);
check('input not mutated', ids, [5, 9, 2, 7]);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
