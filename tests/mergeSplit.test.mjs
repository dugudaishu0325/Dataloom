// tests/mergeSplit.test.mjs
// Tests for the pure Merge / Split helpers in
// js/pages/dataDetail/mergeSplitUtils.js. The dialogs and the detail page
// wiring are exercised in the browser; these cover the data rules.
// Run with: node tests/mergeSplit.test.mjs

import {
  cloneTurn,
  mergeTurnLists,
  collectTagIds,
  splitAt,
  defaultSplitTitle,
} from '../js/pages/dataDetail/mergeSplitUtils.js';

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n       expected: ${JSON.stringify(expected)}\n       actual:   ${JSON.stringify(actual)}`);
  }
}

console.log('\ncloneTurn');

check('normalizes missing fields', cloneTurn({}), { role: 'user', content: '', thinking: '' });
check('keeps values', cloneTurn({ role: 'assistant', content: 'hi', thinking: 'why' }),
  { role: 'assistant', content: 'hi', thinking: 'why' });
check('null turn', cloneTurn(null), { role: 'user', content: '', thinking: '' });

const original = { role: 'user', content: 'a', thinking: '' };
const cloned = cloneTurn(original);
cloned.content = 'changed';
check('clone is independent', original.content, 'a');

console.log('\nmergeTurnLists');

const primary = [{ role: 'user', content: 'p1' }, { role: 'assistant', content: 'p2' }];
const srcA = [{ role: 'user', content: 'a1' }];
const srcB = [{ role: 'assistant', content: 'b1' }, { role: 'user', content: 'b2' }];

const merged = mergeTurnLists(primary, [srcA, srcB]);
check('appends in order', merged.map((t) => t.content), ['p1', 'p2', 'a1', 'b1', 'b2']);
check('no sources = primary only', mergeTurnLists(primary, []).length, 2);
check('empty primary', mergeTurnLists([], [srcA]).map((t) => t.content), ['a1']);
check('null-safe', mergeTurnLists(null, null), []);

merged[2].content = 'mutated';
check('result does not share turn objects', srcA[0].content, 'a1');

console.log('\ncollectTagIds');

check('union in first-seen order',
  collectTagIds([{ tags: [1, 2] }, { tags: [2, 3] }, { tags: [4, 1] }]),
  [1, 2, 3, 4]);
check('dedupes', collectTagIds([{ tags: [5, 5] }, { tags: [5] }]), [5]);
check('handles missing tags', collectTagIds([{}, { tags: [2] }, null]), [2]);
check('empty input', collectTagIds([]), []);

console.log('\nsplitAt');

const turns = ['t0', 't1', 't2', 't3'];

const mid = splitAt(turns, 2);
check('head', mid.head, ['t0', 't1']);
check('tail', mid.tail, ['t2', 't3']);
check('lossless', mid.head.concat(mid.tail), turns);

check('index 0 rejected (empty head)', splitAt(turns, 0), null);
check('index length rejected (empty tail)', splitAt(turns, 4), null);
check('out of range rejected', splitAt(turns, 9), null);
check('negative rejected', splitAt(turns, -1), null);
check('non-integer rejected', splitAt(turns, 1.5), null);
check('empty list rejected', splitAt([], 1), null);
check('single turn cannot split', splitAt(['only'], 1), null);

console.log('\ndefaultSplitTitle');

check('appends part suffix', defaultSplitTitle('Chapter 1'), 'Chapter 1 (Part 2)');
check('empty title falls back', defaultSplitTitle(''), 'Untitled (Part 2)');
check('null title falls back', defaultSplitTitle(null), 'Untitled (Part 2)');
check('trims', defaultSplitTitle('  X  '), 'X (Part 2)');

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
