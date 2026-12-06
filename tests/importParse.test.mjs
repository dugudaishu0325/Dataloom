// tests/importParse.test.mjs
// Tests for the pure parsing helpers in js/pages/dataCreate/import/parse.js.
// Run with: node tests/importParse.test.mjs

import {
  splitIntoBlocks,
  tryParseJson,
  parseTurnsByPrefix,
  parseBlock,
  parseBulkText,
} from '../js/pages/dataCreate/import/parse.js';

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

function checkTrue(name, actual) {
  check(name, !!actual, true);
}

console.log('\nsplitIntoBlocks');

check('empty string', splitIntoBlocks(''), []);
check('single block', splitIntoBlocks('hello'), ['hello']);
check('one blank line splits', splitIntoBlocks('a\n\nb'), ['a', 'b']);
check('two blank lines split', splitIntoBlocks('a\n\n\nb'), ['a', 'b']);
check('many blank lines split', splitIntoBlocks('a\n\n\n\n\nb'), ['a', 'b']);
check('blank line with spaces splits', splitIntoBlocks('a\n   \nb'), ['a', 'b']);
check('windows newlines split', splitIntoBlocks('a\r\n\r\nb'), ['a', 'b']);
check('leading blank lines ignored', splitIntoBlocks('\n\n\na'), ['a']);
check('trailing blank lines ignored', splitIntoBlocks('a\n\n\n'), ['a']);
check('surrounding whitespace trimmed', splitIntoBlocks('  a  \n\n  b  '), ['a', 'b']);
check('three blocks', splitIntoBlocks('a\n\nb\n\nc'), ['a', 'b', 'c']);
check('internal single newline kept', splitIntoBlocks('a\nb'), ['a\nb']);
check('null input', splitIntoBlocks(null), []);

console.log('\ntryParseJson — valid');

check(
  'object with turns',
  tryParseJson('{"title":"T","turns":[{"role":"user","content":"hi"}]}'),
  {
    ok: true,
    record: {
      kind: 'json',
      title: 'T',
      content: '',
      turns: [{ role: 'user', content: 'hi', thinking: '' }],
      systemPrompt: '',
      tags: [],
      error: null,
    },
  }
);

check(
  'content without turns becomes one user turn',
  tryParseJson('{"content":"body"}').record.turns,
  [{ role: 'user', content: 'body', thinking: '' }]
);

check(
  'assistant thinking is kept',
  tryParseJson('{"turns":[{"role":"assistant","content":"a","thinking":"why"}]}').record.turns,
  [{ role: 'assistant', content: 'a', thinking: 'why' }]
);

check(
  'tags are trimmed and empties dropped',
  tryParseJson('{"tags":[" a ","","b"]}').record.tags,
  ['a', 'b']
);

check(
  'top-level array yields several records',
  tryParseJson('[{"title":"A"},{"title":"B"}]').record.map((r) => r.title),
  ['A', 'B']
);

console.log('\ntryParseJson — invalid');

check('plain text is not json', tryParseJson('hello').notJson, true);
check('plain text has no reason', tryParseJson('hello').reason, undefined);
checkTrue('broken json reports a reason', tryParseJson('{"title":}').reason);
checkTrue('turns must be an array', tryParseJson('{"turns":{}}').reason);
checkTrue('turn needs a role', tryParseJson('{"turns":[{"content":"x"}]}').reason);
checkTrue(
  'role must be one of user/assistant/system',
  tryParseJson('{"turns":[{"role":"AI","content":"x"}]}').reason
);
checkTrue('turn needs content', tryParseJson('{"turns":[{"role":"user"}]}').reason);
checkTrue(
  'thinking only allowed on assistant',
  tryParseJson('{"turns":[{"role":"user","content":"x","thinking":"t"}]}').reason
);
checkTrue('title must be a string', tryParseJson('{"title":5}').reason);
checkTrue('content must be a string', tryParseJson('{"content":5}').reason);
checkTrue('systemPrompt must be a string', tryParseJson('{"systemPrompt":5}').reason);
checkTrue('tags must be a string array', tryParseJson('{"tags":[1,2]}').reason);
checkTrue(
  'array item problems are located',
  tryParseJson('[{"title":"A"},{"title":5}]').reason.includes('第 2 项')
);

console.log('\nparseTurnsByPrefix');

check(
  'user and assistant lines split turns',
  parseTurnsByPrefix('user: hi\nassistant: yo').turns,
  [
    { role: 'user', content: 'hi', thinking: '' },
    { role: 'assistant', content: 'yo', thinking: '' },
  ]
);

check(
  'unprefixed lines continue the current turn',
  parseTurnsByPrefix('user: line one\nline two').turns,
  [{ role: 'user', content: 'line one\nline two', thinking: '' }]
);

check(
  'system prefix is recognised',
  parseTurnsByPrefix('system: be nice').turns,
  [{ role: 'system', content: 'be nice', thinking: '' }]
);

check(
  'thinking lands on the following assistant turn',
  parseTurnsByPrefix('thinking: hmm\nassistant: yo').turns,
  [
    { role: 'assistant', content: 'yo', thinking: 'hmm' },
  ]
);

check(
  'thinking with no following assistant stays on its own turn',
  parseTurnsByPrefix('user: hi\nthinking: hmm').turns,
  [
    { role: 'user', content: 'hi', thinking: '' },
    { role: 'assistant', content: '', thinking: 'hmm' },
  ]
);

check(
  'thinking before an assistant turn in a full transcript',
  parseTurnsByPrefix('user: hi\nthinking: hmm\nassistant: yo').turns,
  [
    { role: 'user', content: 'hi', thinking: '' },
    { role: 'assistant', content: 'yo', thinking: 'hmm' },
  ]
);

check(
  'full-width separator is accepted',
  parseTurnsByPrefix('user：你好').turns,
  [{ role: 'user', content: '你好', thinking: '' }]
);

check(
  'chinese role aliases are accepted',
  parseTurnsByPrefix('用户: 你好\n助手: 再见').turns,
  [
    { role: 'user', content: '你好', thinking: '' },
    { role: 'assistant', content: '再见', thinking: '' },
  ]
);

check(
  'double colon is consumed entirely (no stray colon left)',
  parseTurnsByPrefix('user:: hi').turns,
  [{ role: 'user', content: 'hi', thinking: '' }]
);

check(
  'full-width at sign prefix is accepted',
  parseTurnsByPrefix('＠user: hi').turns,
  [{ role: 'user', content: 'hi', thinking: '' }]
);

check(
  'bracketed prefix is accepted',
  parseTurnsByPrefix('[user]: hi').turns,
  [{ role: 'user', content: 'hi', thinking: '' }]
);

check('no prefix means no prefix', parseTurnsByPrefix('plain body').hasPrefix, false);
check('has prefix is reported', parseTurnsByPrefix('user: hi').hasPrefix, true);
check('plain text yields one user turn', parseTurnsByPrefix('plain body').turns, [
  { role: 'user', content: 'plain body', thinking: '' },
]);

console.log('\nparseBlock');

check(
  'json block becomes a json record',
  parseBlock('{"title":"T","turns":[{"role":"user","content":"hi"}]}', 0),
  [{
    index: 0,
    kind: 'json',
    title: 'T',
    content: '',
    turns: [{ role: 'user', content: 'hi', thinking: '' }],
    systemPrompt: '',
    tags: [],
    raw: '{"title":"T","turns":[{"role":"user","content":"hi"}]}',
    error: null,
  }]
);

check(
  'plain block becomes a text record with the whole body as content',
  parseBlock('just some text', 3),
  [{
    index: 3,
    kind: 'text',
    title: '',
    content: 'just some text',
    turns: [],
    systemPrompt: '',
    tags: [],
    raw: 'just some text',
    error: null,
  }]
);

check(
  'prefix block becomes a text record with parsed turns',
  parseBlock('user: hi\nassistant: yo', 1)[0].turns,
  [
    { role: 'user', content: 'hi', thinking: '' },
    { role: 'assistant', content: 'yo', thinking: '' },
  ]
);

check(
  'invalid json degrades to text and keeps the reason',
  parseBlock('{"turns":[{"role":"AI","content":"x"}]}', 0)[0].error !== null,
  true
);

check(
  'invalid json keeps the raw body as content',
  parseBlock('{"turns":[{"role":"AI","content":"x"}]}', 0)[0].content,
  '{"turns":[{"role":"AI","content":"x"}]}'
);

console.log('\nparseBulkText');

check('empty text yields no records', parseBulkText(''), []);
check(
  'two blocks yield two records',
  parseBulkText('first\n\nsecond').map((r) => r.content),
  ['first', 'second']
);

check(
  'record indexes are sequential',
  parseBulkText('a\n\nb\n\nc').map((r) => r.index),
  [0, 1, 2]
);

check(
  'a json array block yields one record per element',
  parseBulkText('[{"title":"A"},{"title":"B"}]').map((r) => r.title),
  ['A', 'B']
);

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
