// tests/segmentSplit.test.mjs
// Tests for the pure splitting helpers in js/components/segmentEditor.js.
// The component's DOM mounting is exercised in the browser; these are the
// functions the cut / merge / blank-line logic actually depends on.
// Run with: node tests/segmentSplit.test.mjs

import {
  splitLines,
  splitTextAtLine,
  mergeTexts,
  splitOnBlankLines,
  splitJsonFile,
} from '../js/components/segmentEditor.js';

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  // Deep-compare arrays / objects so the assertion reads like the
  // expectation instead of comparing by reference.
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n       expected: ${JSON.stringify(expected)}\n       actual:   ${JSON.stringify(actual)}`);
  }
}

console.log('\nsplitLines');

check('empty string', splitLines(''), ['']);
check('single line', splitLines('a'), ['a']);
check('two lines', splitLines('a\nb'), ['a', 'b']);
check('windows newlines', splitLines('a\r\nb'), ['a', 'b']);
check('old mac newlines', splitLines('a\rb'), ['a', 'b']);
check('trailing newline', splitLines('a\n'), ['a', '']);
check('blank line in the middle', splitLines('a\n\nb'), ['a', '', 'b']);

console.log('\nsplitTextAtLine');

const text = 'line0\nline1\nline2\nline3';

// --- Split at the first line: not allowed (would make an empty head) ---
check('split at line 0 returns null', splitTextAtLine(text, 0), null);

// --- Split in the middle ---
const mid = splitTextAtLine(text, 2);
check('split at line 2 head', mid.head, 'line0\nline1');
check('split at line 2 tail', mid.tail, 'line2\nline3');

// --- Split at the last line: the tail would be empty ---
check('split at last line returns null', splitTextAtLine(text, 4), null);

// --- Split just before the last line ---
const nearEnd = splitTextAtLine(text, 3);
check('split at line 3 head', nearEnd.head, 'line0\nline1\nline2');
check('split at line 3 tail', nearEnd.tail, 'line3');

// --- Out of range ---
check('negative index returns null', splitTextAtLine(text, -1), null);
check('index past end returns null', splitTextAtLine(text, 99), null);
check('non-integer index returns null', splitTextAtLine(text, 1.5), null);
check('NaN index returns null', splitTextAtLine(text, NaN), null);

// --- Single-line text can never be split ---
check('single line cannot split', splitTextAtLine('only', 1), null);

// --- Splitting preserves every character ---
const rejoined = mid.head + '\n' + mid.tail;
check('split is lossless', rejoined, text);

// --- Windows line endings are normalized on split ---
const crlf = splitTextAtLine('a\r\nb\r\nc', 1);
check('crlf head', crlf.head, 'a');
check('crlf tail', crlf.tail, 'b\nc');

console.log('\nmergeTexts');

check('merge two lines', mergeTexts('a', 'b'), 'a\nb');
check('merge with empty left', mergeTexts('', 'b'), 'b');
check('merge with empty right', mergeTexts('a', ''), 'a');
check('merge both empty', mergeTexts('', ''), '');
check('merge multi-line', mergeTexts('a\nb', 'c\nd'), 'a\nb\nc\nd');
check('merge nulls', mergeTexts(null, null), '');

// Merging then splitting restores the original.
const merged = mergeTexts(mid.head, mid.tail);
const reSplit = splitTextAtLine(merged, 2);
check('merge + split round trip', reSplit.head + '\n' + reSplit.tail, text);

console.log('\nsplitOnBlankLines');

check('empty input', splitOnBlankLines(''), []);
check('whitespace only', splitOnBlankLines('   \n  \n '), []);
check('single block', splitOnBlankLines('a\nb'), ['a\nb']);
check('two blocks', splitOnBlankLines('a\nb\n\nc\nd'), ['a\nb', 'c\nd']);
check('leading blank lines skipped', splitOnBlankLines('\n\na\nb'), ['a\nb']);
check('trailing blank lines skipped', splitOnBlankLines('a\nb\n\n\n'), ['a\nb']);
check('three blocks', splitOnBlankLines('a\n\nb\n\nc'), ['a', 'b', 'c']);
check('internal blank line kept inside a block', splitOnBlankLines('a\n\nb\nc'), ['a', 'b\nc']);
check('carriage returns handled', splitOnBlankLines('a\r\n\r\nb'), ['a', 'b']);

console.log('\nsplitJsonFile');

check('invalid json becomes plain text', splitJsonFile('not json'), ['not json']);
check('empty json string', splitJsonFile(''), []);
check('whitespace only json string', splitJsonFile('   '), []);

check(
  'array of strings -> one segment each',
  splitJsonFile('["a","b","c"]'),
  ['a', 'b', 'c']
);

const objArray = splitJsonFile('[{"t":"a"},{"t":"b"}]');
check('array of objects -> two segments', objArray.length, 2);
check('array of objects keeps content', objArray[0].includes('"t": "a"'), true);

check(
  'object with conversations -> one segment',
  splitJsonFile('{"title":"x","conversations":[{"role":"user","content":"hi"}]}').length,
  1
);

check(
  'plain object -> one segment',
  splitJsonFile('{"a":1}').length,
  1
);
check('plain object keeps content', splitJsonFile('{"a":1}')[0].includes('"a": 1'), true);

const keyed = splitJsonFile('{"chat1":[{"role":"user"}],"chat2":[{"role":"assistant"}]}');
check('object of arrays -> one segment per key', keyed.length, 2);
check('keyed segment 0', keyed[0].includes('chat1') || keyed[0].includes('role'), true);

check('empty array', splitJsonFile('[]'), []);
check('array with nulls skipped', splitJsonFile('[null,"a"]'), ['a']);

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
