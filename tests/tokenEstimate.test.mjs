// tests/tokenEstimate.test.mjs
// Tests for js/services/tokenEstimate.js — pure functions, no DOM needed.
// Run with: node tests/tokenEstimate.test.mjs

import {
  estimateTokens,
  estimateTokensAll,
  formatEstimate,
  formatTokensFull,
  countChars,
  formatChars,
} from '../js/services/tokenEstimate.js';

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n       expected: ${expected}\n       actual:   ${actual}`);
  }
}

function checkClose(name, actual, expected, tolerance) {
  const ok = Math.abs(actual - expected) <= tolerance;
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n       expected: ~${expected} (+/- ${tolerance})\n       actual:   ${actual}`);
  }
}

console.log('\ntokenEstimate');

// --- Empty / null handling ---
check('empty string is 0', estimateTokens(''), 0);
check('null is 0', estimateTokens(null), 0);
check('undefined is 0', estimateTokens(undefined), 0);
check('empty array is 0', estimateTokensAll([]), 0);
check('null array is 0', estimateTokensAll(null), 0);

// --- Pure CJK ---
// 10 Chinese characters at 1.75 tokens each = 17.5 -> 18
checkClose('10 CJK chars', estimateTokens('中文测试字符内容示例'), 18, 1);

// --- Pure latin words ---
// 10 words at 1.25 tokens each = 12.5 -> 13
checkClose('10 latin words', estimateTokens('one two three four five six seven eight nine ten'), 13, 1);

// --- Mixed text ---
// 5 CJK (8.75) + 5 words (6.25) = 15
checkClose('5 CJK + 5 words', estimateTokens('你好世界 hello world this is fine'), 15, 2);

// --- Punctuation is cheap ---
check('punctuation only is small', estimateTokens('!!! ... ???') < 10, true);
check('whitespace only is 0', estimateTokens('   \n\t  '), 0);

// --- Longer text scales roughly linearly ---
const short = estimateTokens('hello world');
const long = estimateTokens('hello world '.repeat(10));
check('longer text costs more', long > short * 8, true);

// --- estimateTokensAll sums ---
check(
  'estimateTokensAll sums',
  estimateTokensAll(['hello', 'world']),
  estimateTokens('hello') + estimateTokens('world')
);

// --- formatEstimate ---
check('format 0', formatEstimate(0), '≈0');
check('format negative', formatEstimate(-5), '≈0');
check('format NaN', formatEstimate(NaN), '≈0');
check('format 950', formatEstimate(950), '≈950');
check('format 1000', formatEstimate(1000), '≈1K');
check('format 1200', formatEstimate(1200), '≈1.2K');
check('format 25000', formatEstimate(25000), '≈25K');
check('format 1250000', formatEstimate(1250000), '≈1.25M');
check('format 1000000', formatEstimate(1000000), '≈1M');

// --- formatTokensFull ---
check('formatTokensFull 0', formatTokensFull(0), '0');
check('formatTokensFull 950', formatTokensFull(950), '950');
check('formatTokensFull 1234567', formatTokensFull(1234567), '1,234,567');

// --- countChars / formatChars ---
check('countChars empty', countChars(''), 0);
check('countChars null', countChars(null), 0);
check('countChars 5', countChars('abcde'), 5);
check('formatChars 1234', formatChars(1234), '1,234');
check('formatChars 0', formatChars(0), '0');

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
