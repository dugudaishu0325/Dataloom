// tests/importPayload.test.mjs
// Tests for the pure payload helpers in js/pages/dataCreate/import/importer.js.
//
// The database-touching parts (folder/tag resolution, the batch loop) are
// exercised in the browser; these tests cover the shaping rules that
// decide what actually gets written.
//
// Run with: node tests/importPayload.test.mjs

import {
  deriveTitle,
  buildConversationPayload,
  normalizeTagKey,
  collectTagNames,
  tagIdsForNames,
} from '../js/pages/dataCreate/import/importer.js';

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

console.log('\nderiveTitle');

check(
  'uses the body',
  deriveTitle({ content: 'body' }),
  'body'
);
check(
  'falls back to the first non-empty line',
  deriveTitle({ content: 'first line\nsecond line' }),
  'first line'
);
check(
  'falls back to the first turn',
  deriveTitle({ turns: [{ role: 'user', content: 'from turn' }] }),
  'from turn'
);
check('empty record yields an empty title', deriveTitle({}), '');
check(
  'long body is cut to 50 characters',
  deriveTitle({ content: 'x'.repeat(120) }).length,
  50
);

console.log('\nbuildConversationPayload — title and prompt');

check(
  'record title is used',
  buildConversationPayload({ title: 'My title', content: 'x' }, {}).title,
  'My title'
);

check(
  'missing title falls back to the body',
  buildConversationPayload({ content: 'body text' }, {}).title,
  'body text'
);

check(
  'record system prompt wins over the shared one',
  buildConversationPayload({ systemPrompt: 'own', content: 'x' }, { sharedSystemPrompt: 'shared' }).systemPrompt,
  'own'
);

check(
  'shared system prompt is used when the record has none',
  buildConversationPayload({ content: 'x' }, { sharedSystemPrompt: 'shared' }).systemPrompt,
  'shared'
);

console.log('\nbuildConversationPayload — turns');

check(
  'turns are mapped to the stored shape',
  buildConversationPayload({ turns: [{ role: 'user', content: 'hi' }] }, {}).conversations,
  [{ role: 'user', content: 'hi', thinking: '' }]
);

check(
  'thinking is kept on assistant turns',
  buildConversationPayload({ turns: [{ role: 'assistant', content: 'a', thinking: 'why' }] }, {}).conversations,
  [{ role: 'assistant', content: 'a', thinking: 'why' }]
);

check(
  'thinking is dropped from user turns',
  buildConversationPayload({ turns: [{ role: 'user', content: 'a', thinking: 'why' }] }, {}).conversations,
  [{ role: 'user', content: 'a', thinking: '' }]
);

check(
  'thinking is dropped from system turns',
  buildConversationPayload({ turns: [{ role: 'system', content: 'a', thinking: 'why' }] }, {}).conversations,
  [{ role: 'system', content: 'a', thinking: '' }]
);

console.log('\nbuildConversationPayload — tags');

check(
  'own tags and shared tags are merged, own first',
  buildConversationPayload({ content: 'x' }, { ownTagIds: [7], sharedTagIds: [3] }).tags,
  [7, 3]
);

check(
  'a tag present in both lists appears once',
  buildConversationPayload({ content: 'x' }, { ownTagIds: [7, 3], sharedTagIds: [3, 9] }).tags,
  [7, 3, 9]
);

check(
  'shared tags alone are applied',
  buildConversationPayload({ content: 'x' }, { sharedTagIds: [3] }).tags,
  [3]
);

check(
  'no tags at all yields an empty list',
  buildConversationPayload({ content: 'x' }, {}).tags,
  []
);

console.log('\nbuildConversationPayload — body normalization');

check(
  'content without turns becomes one user conversation turn',
  buildConversationPayload({ content: 'only body' }, {}).conversations,
  [{ role: 'user', content: 'only body', thinking: '' }]
);
check(
  'explicit turns win over content',
  buildConversationPayload({ content: 'body', turns: [{ role: 'assistant', content: 'reply' }] }, {}).conversations,
  [{ role: 'assistant', content: 'reply', thinking: '' }]
);
check(
  'whitespace-only content yields no turns',
  buildConversationPayload({ content: '   ' }, {}).conversations,
  []
);

console.log('\ntag keys');

check('normalizeTagKey trims and lowercases', normalizeTagKey('  Tag '), 'tag');
check('normalizeTagKey of empty is empty', normalizeTagKey('  '), '');
check('normalizeTagKey of null is empty', normalizeTagKey(null), '');
check(
  'collectTagNames dedupes by key keeping first casing',
  collectTagNames([{ tags: ['Tag', 'sports'] }, { tags: ['tag', ' TAG ', 'Art'] }]),
  ['Tag', 'sports', 'Art']
);
check(
  'tagIdsForNames resolves every spelling to the same id',
  tagIdsForNames(['Tag', 'tag', 'other'], new Map([['tag', 5], ['other', 9]])),
  [5, 9]
);
check(
  'tagIdsForNames skips unknown names',
  tagIdsForNames(['missing'], new Map()),
  []
);


console.log('\nbuildConversationPayload — record numeric tagIds');

check(
  'record tagIds merge between own-name ids and shared ids',
  buildConversationPayload({ content: 'x', tagIds: [8] }, { ownTagIds: [7], sharedTagIds: [3] }).tags,
  [7, 8, 3]
);
check(
  'duplicate record tagIds appear once',
  buildConversationPayload({ content: 'x', tagIds: [7, 7] }, { ownTagIds: [7] }).tags,
  [7]
);

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
