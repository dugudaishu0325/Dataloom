// Tests for js/services/aiReviser.js — pure functions, no DOM/network.
// Run with: node tests/aiReviser.test.mjs

import {
  DEFAULT_CHECKS,
  normalizeChecks,
  serializeRecord,
  buildRevisePrompt,
  buildCheckPrompt,
  normalizeRevision,
  normalizeIssues,
  buildRevisionPreview,
  mergeRevision,
} from '../js/services/aiReviser.js';

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) { passed += 1; console.log(`  ok   ${name}`); }
  else { failed += 1; console.error(`  FAIL ${name}\n       expected: ${expected}\n       actual:   ${actual}`); }
}
function checkTruthy(name, actual) {
  const ok = !!actual;
  if (ok) { passed += 1; console.log(`  ok   ${name}`); }
  else { failed += 1; console.error(`  FAIL ${name} (expected truthy, got ${actual})`); }
}

const original = {
  title: '',
  systemPrompt: '',
  tags: [1],
  conversations: [
    { role: 'user', content: 'Hi there', thinking: 'stale' },
    { role: 'assistant', content: 'Hello', thinking: 'be warm' },
    { role: 'user', content: 'Old tail', thinking: '' },
  ],
};

console.log('\nserializeRecord');
const ser = serializeRecord(original);
check('title empty kept', ser.title, '');
check('stale user thinking cleared', ser.conversations[0].thinking, '');
check('assistant thinking kept', ser.conversations[1].thinking, 'be warm');
check('tags excluded', 'tags' in ser, false);
check('null record safe', serializeRecord(null).conversations.length, 0);

console.log('\nbuildRevisePrompt');
const rp = buildRevisePrompt({ record: original, instruction: 'Add a title' });
checkTruthy('revise system mentions JSON', rp.system.includes('JSON'));
checkTruthy('revise user includes instruction', rp.user.includes('Add a title'));
checkTruthy('revise user includes record', rp.user.includes('Hi there'));

console.log('\nbuildCheckPrompt');
const cp = buildCheckPrompt({ record: original, checks: DEFAULT_CHECKS });
checkTruthy('check includes enabled structure', cp.user.includes('Structure'));
checkTruthy('check includes punctuation', cp.user.includes('Punctuation'));
const noneEnabled = buildCheckPrompt({ record: original, checks: DEFAULT_CHECKS.map(c => ({ ...c, enabled: false })) });
checkTruthy('no enabled note', noneEnabled.user.includes('no categories enabled'));
check('disabled category prompt absent', noneEnabled.user.includes('missing or empty title'), false);

console.log('\nnormalizeChecks');
check('non-array falls back', normalizeChecks(null).length, DEFAULT_CHECKS.length);
const nc = normalizeChecks([
  { label: ' A ', prompt: ' do a ', enabled: false },
  { label: '', prompt: 'x' },
  { id: 'a', label: 'B', prompt: 'b' },
  { id: 'a', label: 'B2', prompt: 'b2' },
  'junk',
]);
check('bad entries dropped', nc.length, 3);
check('enabled false preserved', nc[0].enabled, false);
check('label trimmed', nc[0].label, 'A');
checkTruthy('duplicate id regenerated', nc[2].id !== 'a');

console.log('\nnormalizeIssues');
const issues = normalizeIssues([
  { category: 'Structure', location: 'turn:1', message: 'Missing title', suggestion: 'Add one' },
  { category: 'Structure', location: 'turn:1', message: 'Missing title', suggestion: 'Add one' },
  { category: 'X', location: 'nowhere', message: 'msg', suggestion: '' },
  { category: '', location: 'title', message: '', suggestion: 'sug' },
  { message: '', suggestion: '' },
  null,
]);
check('dedupe + drop empty', issues.length, 3);
check('bad location coerced', issues[1].location, '');
check('empty category defaults', issues[2].category, 'General');
check('non-array safe', normalizeIssues('x').length, 0);

console.log('\nnormalizeRevision');
const rev = normalizeRevision({
  title: '  New  ', systemPrompt: ' You are… ',
  conversations: [
    { role: 'user', content: 'Hi there', thinking: 'x' },
    { role: 'assistant', content: 'Hello!', thinking: 'warm' },
    { role: 'bogus', content: 'tail' },
    { role: 'user', content: 'extra new turn' },
  ],
  issues: [{ category: 'Structure', location: 'title', message: 'missing', suggestion: 'added' }],
});
check('title trimmed', rev.title, 'New');
check('systemPrompt trimmed', rev.systemPrompt, 'You are…');
check('turns normalized', rev.conversations.length, 4);
check('invalid role falls back', rev.conversations[2].role, 'user');
check('user thinking dropped', rev.conversations[0].thinking, '');
check('issues kept', rev.issues.length, 1);

console.log('\nbuildRevisionPreview');
const entries = buildRevisionPreview(original, rev);
const keys = entries.map(e => e.key);
checkTruthy('title entry', keys.includes('title'));
checkTruthy('systemPrompt entry', keys.includes('systemPrompt'));
checkTruthy('changed turn 1', entries.find(e => e.key === 'turn:1')?.status === 'changed');
checkTruthy('new turn 3', entries.find(e => e.key === 'turn:3')?.status === 'new');
check('unchanged turn 0 absent', keys.includes('turn:0'), false);
const removedEntries = buildRevisionPreview(original, { title: '', systemPrompt: '', conversations: original.conversations.slice(0, 2) });
checkTruthy('removed tail detected', removedEntries.some(e => e.key === 'turn:2' && e.status === 'removed'));

console.log('\nmergeRevision');
const all = mergeRevision(original, rev, new Set(keys));
check('apply all title', all.title, 'New');
check('apply all turns length', all.conversations.length, 4);
check('apply all assistant content', all.conversations[1].content, 'Hello!');

const none = mergeRevision(original, rev, new Set());
check('apply none title kept', none.title, '');
check('apply none keeps original length', none.conversations.length, 3);
check('apply none assistant kept', none.conversations[1].content, 'Hello');

const onlyTitle = mergeRevision(original, rev, ['title']);
check('array selection title', onlyTitle.title, 'New');
check('array selection keeps prompt', onlyTitle.systemPrompt, '');

const onlyNewTurn = mergeRevision(original, rev, { 'turn:3': true });
check('object selection adds new turn', onlyNewTurn.conversations.length, 4);
check('object selection keeps changed-turn original', onlyNewTurn.conversations[1].content, 'Hello');

const shortProposal = { title: '', systemPrompt: '', conversations: ser.conversations.slice(0, 2) };
const keepTail = mergeRevision(original, shortProposal, new Set());
check('unselected removal keeps tail', keepTail.conversations.length, 3);
const dropTail = mergeRevision(original, shortProposal, new Set(['turn:2']));
check('selected removal drops tail', dropTail.conversations.length, 2);
check('merge does not mutate original', original.conversations[1].content, 'Hello');
check('merge does not mutate proposal', rev.conversations[1].content, 'Hello!');

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
