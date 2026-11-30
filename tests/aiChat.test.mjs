// tests/aiChat.test.mjs
// Tests for js/services/aiChat.js — pure prompt / normalization helpers.
// Run with: node tests/aiChat.test.mjs

import {
  CHAT_SYSTEM_PROMPT,
  DEFAULT_QUICK_ACTIONS,
  normalizeQuickActions,
  buildRewritePrompt,
  normalizeRewriteText,
} from '../js/services/aiChat.js';

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  if (actual === expected) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n       expected: ${expected}\n       actual:   ${actual}`);
  }
}

console.log('\ndefault quick actions');
check('four built-ins', DEFAULT_QUICK_ACTIONS.length, 4);
check('concise label', DEFAULT_QUICK_ACTIONS[0].label, 'More concise');
check('instructions are non-empty', DEFAULT_QUICK_ACTIONS.every((a) => !!a.instruction), true);
check('labels are ASCII', DEFAULT_QUICK_ACTIONS.every((a) => /^[\x20-\x7e]+$/.test(a.label)), true);

console.log('\nnormalizeQuickActions');
check('non-array falls back to a fresh copy of defaults', normalizeQuickActions(null).length, DEFAULT_QUICK_ACTIONS.length);
check('fallback is not the same array object', normalizeQuickActions(null) === DEFAULT_QUICK_ACTIONS, false);
check('drops label-less entries', normalizeQuickActions([{ label: '', instruction: 'x' }]).length, 0);
check('drops instruction-less entries', normalizeQuickActions([{ label: 'x', instruction: '' }]).length, 0);
check('keeps valid entry', normalizeQuickActions([{ id: 'a', label: '短一点', instruction: 'Trim it' }])[0].label, '短一点');
check('missing id is regenerated', normalizeQuickActions([{ label: 'x', instruction: 'y' }])[0].id, 'custom-1');
check('duplicate ids are regenerated', normalizeQuickActions([
  { id: 'a', label: 'x', instruction: 'y' },
  { id: 'a', label: 'z', instruction: 'w' },
])[1].id, 'custom-2');

console.log('\nbuildRewritePrompt');
const simple = buildRewritePrompt({ instruction: '更短', body: '原文内容', history: [] });
check('system prompt is shared', simple.system, CHAT_SYSTEM_PROMPT);
check('user includes instruction', simple.user.includes('更短'), true);
check('user includes body', simple.user.includes('原文内容'), true);
check('one user message', simple.messages.length, 1);
check('last message is user', simple.messages[0].role, 'user');

const emptyBody = buildRewritePrompt({ instruction: '更短', body: '   ', history: [] });
check('empty body adds no document block', emptyBody.user.includes('--- CURRENT TEXT ---'), false);
check('empty body still sends instruction', emptyBody.user, '更短');

const multi = buildRewritePrompt({
  instruction: '再短一点',
  body: '当前正文',
  history: [
    { role: 'user', text: '润色一下' },
    { role: 'assistant', text: '润色后的正文' },
  ],
});
check('history + current turn count', multi.messages.length, 3);
check('history roles preserved', multi.messages.map((m) => m.role).join(','), 'user,assistant,user');
check('history text preserved', multi.messages[0].content, '润色一下');
check('blank history entries dropped', buildRewritePrompt({
  instruction: 'x',
  history: [{ role: 'user', text: '' }, null, { role: 'bad', text: 'ignored' }],
}).messages.length, 1);

console.log('\nnormalizeRewriteText');
check('null becomes empty string', normalizeRewriteText(null), '');
check('plain text unchanged', normalizeRewriteText('  hello  '), 'hello');
check('fenced text unwrapped', normalizeRewriteText('```\nhello\n```'), 'hello');
check('language-tagged fence unwrapped', normalizeRewriteText('```markdown\nhello\n```'), 'hello');
check('inner fences preserved', normalizeRewriteText('a\n```\nb\n```'), 'a\n```\nb\n```');

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
