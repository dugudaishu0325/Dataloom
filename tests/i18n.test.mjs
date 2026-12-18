// tests/i18n.test.mjs
// Tests for js/i18n.js and the three locale dictionaries — pure functions,
// no DOM needed.
// Run with: node tests/i18n.test.mjs

import en from '../js/locales/en.js';
import zhCN from '../js/locales/zh-CN.js';
import zhTW from '../js/locales/zh-TW.js';
import {
  t,
  getLocale,
  setLocale,
  normalizeLocale,
  SUPPORTED_LOCALES,
} from '../js/i18n.js';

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

function checkTrue(name, cond) {
  check(name, !!cond, true);
}

/* ---------------- key parity ---------------- */

function flatten(dict, prefix = '', out = []) {
  for (const [key, value] of Object.entries(dict)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') flatten(value, path, out);
    else out.push(path);
  }
  return out;
}

console.log('\ndictionary key parity');
const enKeys = flatten(en).sort();
const cnKeys = flatten(zhCN).sort();
const twKeys = flatten(zhTW).sort();
check('zh-CN has exactly the English keys', JSON.stringify(cnKeys), JSON.stringify(enKeys));
check('zh-TW has exactly the English keys', JSON.stringify(twKeys), JSON.stringify(enKeys));
checkTrue('dictionary is not empty', enKeys.length > 500);

console.log('\nno empty values');
for (const [name, dict] of [['en', en], ['zh-CN', zhCN], ['zh-TW', zhTW]]) {
  const empties = flatten(dict).filter((path) => {
    const value = path.split('.').reduce((node, part) => node[part], dict);
    if (typeof value === 'function') return false;
    return typeof value !== 'string' || value.trim() === '';
  });
  check(`${name} has no empty strings`, empties.join(','), '');
}

/* ---------------- normalizeLocale ---------------- */

console.log('\nnormalizeLocale');
check('english', normalizeLocale('en-US'), 'en');
check('simplified', normalizeLocale('zh-CN'), 'zh-CN');
check('plain zh', normalizeLocale('zh'), 'zh-CN');
check('singapore simplified', normalizeLocale('zh-SG'), 'zh-CN');
check('traditional taiwan', normalizeLocale('zh-TW'), 'zh-TW');
check('hong kong', normalizeLocale('zh-HK'), 'zh-TW');
check('explicit Hant', normalizeLocale('zh-Hant'), 'zh-TW');
check('unknown falls back to English', normalizeLocale('fr-FR'), 'en');
check('empty falls back to English', normalizeLocale(''), 'en');
check('supports three locales', SUPPORTED_LOCALES.length, 3);

/* ---------------- t(): interpolation, plurals, switching ---------------- */

console.log('\nt()');
setLocale('en');
check('default locale is English', getLocale(), 'en');
check('plain string', t('common.cancel'), 'Cancel');
check('interpolation', t('common.typeToConfirm', { keyword: 'DELETE' }), 'Type DELETE to confirm.');
check('English plural (1)', t('dataList.turnCount', { count: 1 }), '1 turn');
check('English plural (2)', t('dataList.turnCount', { count: 2 }), '2 turns');

setLocale('zh-CN');
check('switches to simplified', getLocale(), 'zh-CN');
check('simplified string', t('common.cancel'), '取消');
check('simplified interpolation', t('common.typeToConfirm', { keyword: 'DELETE' }), '请输入 DELETE 以确认。');
check('Chinese plural ignores count', t('dataList.turnCount', { count: 2 }), '2 个回合');

setLocale('zh-TW');
check('switches to traditional', getLocale(), 'zh-TW');
check('traditional string', t('common.cancel'), '取消');
check('traditional differs where expected', t('common.copySuffix'), '複製');

setLocale('en');
check('copy suffix English', t('common.copySuffix'), 'Copy');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
