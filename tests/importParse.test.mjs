// tests/importParse.test.mjs
// Tests for the pure parsing helpers in js/pages/dataCreate/import/parse.js.
// Run with: node tests/importParse.test.mjs

import {
  splitIntoBlocks,
  tryParseJson,
  parseTurnsByPrefix,
  parseBlock,
  parseBulkText,
  looksLikeJson,
  recordFormat,
  reparseBlock,
  replaceBlockRecords,
  extractTopLevelJsonValues,
} from '../js/pages/dataCreate/import/parse.js';
import { t } from '../js/i18n.js';

// Error copy is localized, so assertions match the active-locale rendering
// of the semantic key instead of a hard-coded language.
function rendered(key, params = {}) {
  return t(key, params);
}
function prefixOf(template) {
  return template.split('__M__')[0];
}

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
check(
  'surrounding whitespace kept (indentation is user intent)',
  splitIntoBlocks('  a  \n\n  b  '),
  ['  a  ', '  b  ']
);
check('three blocks', splitIntoBlocks('a\n\nb\n\nc'), ['a', 'b', 'c']);
check('internal single newline kept', splitIntoBlocks('a\nb'), ['a\nb']);
check('null input', splitIntoBlocks(null), []);
check(
  'Stage 1 only splits on blank lines (JSONL lines stay one block)',
  splitIntoBlocks('{"id":"1"}\n{"id":"2"}'),
  ['{"id":"1"}\n{"id":"2"}']
);
check(
  'blank line separates a following object into its own block',
  splitIntoBlocks('{"id":"1"}\n{"id":"2"}\n\n{"title":"other"}'),
  ['{"id":"1"}\n{"id":"2"}', '{"title":"other"}']
);
check(
  'message JSONL stays one block',
  splitIntoBlocks('{"id":"1","role":"user","content":"A"}\n{"id":"2","role":"assistant","content":"B"}'),
  ['{"id":"1","role":"user","content":"A"}\n{"id":"2","role":"assistant","content":"B"}']
);
check(
  'message JSONL groups split on blank lines',
  splitIntoBlocks('{"role":"user","content":"A"}\n{"role":"assistant","content":"B"}\n\n{"role":"user","content":"C"}'),
  ['{"role":"user","content":"A"}\n{"role":"assistant","content":"B"}', '{"role":"user","content":"C"}']
);
check(
  'SillyTavern message JSONL stays one block',
  splitIntoBlocks('{"is_user":true,"mes":"A"}\n{"is_user":false,"mes":"B"}'),
  ['{"is_user":true,"mes":"A"}\n{"is_user":false,"mes":"B"}']
);
check(
  'Stage 1 never splits inside a block, even for broken JSONL',
  splitIntoBlocks('{"title": bad}\n{"title":"B"}'),
  ['{"title": bad}\n{"title":"B"}']
);
check(
  'single JSON line is not JSONL',
  splitIntoBlocks('{"a":1}'),
  ['{"a":1}']
);
check(
  'pretty-printed object is not JSONL',
  splitIntoBlocks('{\n  "a": 1\n}'),
  ['{\n  "a": 1\n}']
);
check(
  'mixed JSON and prose stays one block',
  splitIntoBlocks('{"a":1}\njust text'),
  ['{"a":1}\njust text']
);
check(
  'multi-line prose stays one block',
  splitIntoBlocks('first line\nsecond line'),
  ['first line\nsecond line']
);
{
  // Blank line is a HARD boundary: a pretty-printed JSON object with a
  // blank line inside is cut in half (reported as broken JSON upstream).
  const pretty = '{\n  "title": "T",\n  "messages": [\n    {"id": "1"},\n\n    {"id": "2"},\n\n    {"id": "3"}\n  ]\n}';
  check(
    'blank line inside a JSON object splits it (hard boundary)',
    splitIntoBlocks(pretty),
    ['{\n  "title": "T",\n  "messages": [\n    {"id": "1"},', '    {"id": "2"},', '    {"id": "3"}\n  ]\n}']
  );
  check(
    'unclosed JSON block keeps its own error',
    splitIntoBlocks('{\n  "a": 1\n\nplain text'),
    ['{\n  "a": 1', 'plain text']
  );
  check(
    'braces inside strings do not glue across a blank line',
    splitIntoBlocks('{\n  "content": "he said } and {",\n\n  "id": "1"\n}'),
    ['{\n  "content": "he said } and {",', '  "id": "1"\n}']
  );
  // Unicode blank lines (pasted from chat tools / Chinese IMEs) split too.
  check('full-width space blank line splits', splitIntoBlocks('group A\n\u3000\ngroup B'), ['group A', 'group B']);
  check('NBSP blank line splits', splitIntoBlocks('group A\n\u00A0\ngroup B'), ['group A', 'group B']);
  check('zero-width blank line splits', splitIntoBlocks('group A\n\u200B\ngroup B'), ['group A', 'group B']);
  check('mixed unicode blank lines are one boundary', splitIntoBlocks('a\n\u3000\n\u00A0\nb'), ['a', 'b']);
  check('BOM is stripped at input start', splitIntoBlocks('\uFEFFa\n\nb'), ['a', 'b']);
}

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
      tagIds: [],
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
  'numeric tags become tagIds, names stay names',
  [tryParseJson('{"tags":[3," x ",7]}').record.tags, tryParseJson('{"tags":[3," x ",7]}').record.tagIds],
  [['x'], [3, 7]]
);

check(
  'top-level array yields several records',
  tryParseJson('[{"title":"A"},{"title":"B"}]').record.map((r) => r.title),
  ['A', 'B']
);

check(
  'message JSONL merges into one record',
  tryParseJson('{"id":"1","role":"user","content":"A"}\n{"id":"2","role":"assistant","content":"B"}').record.turns,
  [{ role: 'user', content: 'A', thinking: '' }, { role: 'assistant', content: 'B', thinking: '' }]
);
check(
  'message JSONL title comes from first message',
  tryParseJson('{"role":"user","content":"Hello there"}\n{"role":"assistant","content":"Hi"}').record.title,
  'Hello there'
);
check(
  'message JSONL without text is Untitled',
  tryParseJson('{"role":"user","content":""}\n{"role":"assistant","content":""}').record.title,
  'Untitled'
);
check(
  'SillyTavern message JSONL merges',
  tryParseJson('{"is_user":true,"mes":"A"}\n{"is_user":false,"mes":"B"}').record.turns,
  [{ role: 'user', content: 'A', thinking: '' }, { role: 'assistant', content: 'B', thinking: '' }]
);
checkTrue(
  'message JSONL with a bad role is rejected',
  tryParseJson('{"role":"user","content":"A"}\n{"role":"tool","content":"B"}').reason
);
checkTrue(
  'mixed data and message JSONL is rejected',
  tryParseJson('{"role":"user","content":"A"}\n{"title":"B"}').reason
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
checkTrue('tags entries must be strings or numbers', tryParseJson('{"tags":[{}]}').reason);
checkTrue(
  'array item problems are located',
  tryParseJson('[{"title":"A"},{"title":5}]').reason.includes(
    prefixOf(rendered('importParse.itemN', { index: 2, reason: '__M__' }))
  )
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
    blockIndex: 0,
    kind: 'json',
    title: 'T',
    content: '',
    turns: [{ role: 'user', content: 'hi', thinking: '' }],
    systemPrompt: '',
    tags: [],
    tagIds: [],
    raw: '{"title":"T","turns":[{"role":"user","content":"hi"}]}',
    error: null,
  }]
);

check(
  'plain block becomes a text record with the whole body as content',
  parseBlock('just some text', 3),
  [{
    index: 3,
    blockIndex: 3,
    kind: 'text',
    title: '',
    content: 'just some text',
    turns: [{ role: 'user', content: 'just some text', thinking: '' }],
    systemPrompt: '',
    tags: [],
    tagIds: [],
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

console.log('\nparseBlock — JSON syntax errors');

// A syntax error must report the underlying reason, not a vague label.
const syntaxErr = parseBlock('{"title": "broken",}', 0)[0];
check(
  'a syntax error degrades to text',
  syntaxErr.kind,
  'text'
);
checkTrue(
  'a syntax error reports the parse failure',
  syntaxErr.error.includes(
    prefixOf(rendered('importParse.objectParseFailed', { index: 1, message: '__M__' }))
  )
);
check(
  'a syntax error keeps the raw block for reference',
  syntaxErr.raw,
  '{"title": "broken",}'
);
check(
  'a syntax error keeps the raw block as the body',
  syntaxErr.content,
  '{"title": "broken",}'
);
check(
  'a syntax error body becomes a single user turn',
  syntaxErr.turns,
  [{ role: 'user', content: '{"title": "broken",}', thinking: '' }]
);

// The console log has to name the failing block.
check(
  'a syntax error logs the block index',
  (() => {
    const original = console.error;
    const seen = [];
    console.error = (...args) => seen.push(args);
    try {
      parseBlock('{"bad": }', 4);
    } finally {
      console.error = original;
    }
    return seen.length > 0 && seen[0][1] && seen[0][1].blockIndex === 4;
  })(),
  true
);

check(
  'a syntax error logs the error message and the block text',
  (() => {
    const original = console.error;
    const seen = [];
    console.error = (...args) => seen.push(args);
    try {
      parseBlock('{"bad": }', 0);
    } finally {
      console.error = original;
    }
    const detail = seen[0] && seen[0][1];
    return !!detail
      && typeof detail.errorMessage === 'string' && detail.errorMessage.length > 0
      && detail.blockPreview === '{"bad": }'
      && detail.fullBlock === '{"bad": }';
  })(),
  true
);

// A schema problem (valid JSON, wrong shape) is reported too.
check(
  'a schema error logs to the console',
  (() => {
    const original = console.error;
    const seen = [];
    console.error = (...args) => seen.push(args);
    try {
      parseBlock('{"turns":[{"role":"AI","content":"x"}]}', 2);
    } finally {
      console.error = original;
    }
    return seen.length > 0 && seen[0][1] && seen[0][1].blockIndex === 2;
  })(),
  true
);

// A valid record must not log anything.
check(
  'a valid json record logs nothing',
  (() => {
    const original = console.error;
    const seen = [];
    console.error = (...args) => seen.push(args);
    try {
      parseBlock('{"title":"ok","turns":[{"role":"user","content":"hi"}]}', 0);
    } finally {
      console.error = original;
    }
    return seen.length;
  })(),
  0
);

// Regression: speculative JSON failures must not log either. A
// role-prefix block looks like JSON to the cheap pre-check and fails
// JSON.parse, but still parses fine as text — logging there spammed
// the console with misleading "parse failed" entries. Same for plain
// text blocks.
function countConsoleErrors(fn) {
  const original = console.error;
  const seen = [];
  console.error = (...args) => seen.push(args);
  try {
    fn();
  } finally {
    console.error = original;
  }
  return seen.length;
}
check(
  'a role-prefix block logs nothing',
  countConsoleErrors(() => parseBlock('[user]: hi', 0)),
  0
);
check(
  'a plain text block logs nothing',
  countConsoleErrors(() => parseBlock('just some prose', 0)),
  0
);
check(
  'a good message group logs nothing',
  countConsoleErrors(() => parseBulkText('{"role":"user","content":"hi"}\n{"role":"assistant","content":"yo"}')),
  0
);
check(
  'a broken json block logs exactly once',
  countConsoleErrors(() => parseBlock('{"bad": }', 0)),
  1
);

console.log('\nparseBlock — system export with `messages`');

// OpenAI-style export: role / content / thinking.
check(
  'openai style messages become turns',
  parseBlock(JSON.stringify({
    messages: [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi', thinking: 'they said hi' },
    ],
  }), 0)[0].turns,
  [
    { role: 'system', content: 'You are helpful.', thinking: '' },
    { role: 'user', content: 'Hello', thinking: '' },
    { role: 'assistant', content: 'Hi', thinking: 'they said hi' },
  ]
);

// The system bookkeeping fields must not leak into the record.
check(
  'system bookkeeping fields are ignored',
  parseBlock(JSON.stringify({
    id: 'chatcmpl-1',
    object: 'chat',
    created: 1700000000,
    created_at: '2024-01-01T00:00:00Z',
    chat_id: 'abc123',
    model: 'gpt-4',
    metadata: { source: 'export' },
    messages: [
      { id: 1, role: 'user', timestamp: '2024-01-01T00:00:01Z', content: 'Hello', metadata: { ts: 1 } },
      { id: 2, role: 'assistant', timestamp: '2024-01-01T00:00:02Z', content: 'Hi' },
    ],
  }), 0)[0].turns,
  [
    { role: 'user', content: 'Hello', thinking: '' },
    { role: 'assistant', content: 'Hi', thinking: '' },
  ]
);

// SillyTavern-style export: is_user / mes / extra.reasoning.
check(
  'sillytavern style messages become turns',
  parseBlock(JSON.stringify({
    chat_id: 'abc123',
    character_name: 'Char',
    messages: [
      { id: 1, name: 'User', is_user: true, send_date: '2024', mes: 'Hello there', extra: { x: 1 } },
      { id: 2, name: 'Char', is_user: false, send_date: '2024', mes: 'Hi!', extra: { reasoning: 'they said hi' } },
    ],
  }), 0)[0].turns,
  [
    { role: 'user', content: 'Hello there', thinking: '' },
    { role: 'assistant', content: 'Hi!', thinking: 'they said hi' },
  ]
);

check(
  'turns win over messages when both are present',
  parseBlock(JSON.stringify({
    turns: [{ role: 'user', content: 'from turns' }],
    messages: [{ role: 'assistant', content: 'from messages' }],
  }), 0)[0].turns,
  [{ role: 'user', content: 'from turns', thinking: '' }]
);

check(
  'an illegal role in messages makes the block invalid',
  parseBlock(JSON.stringify({
    messages: [{ role: 'tool', content: 'x' }],
  }), 0)[0].error !== null,
  true
);

check(
  'a non-string content in messages makes the block invalid',
  parseBlock(JSON.stringify({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
  }), 0)[0].error !== null,
  true
);

check(
  'messages that are not an array are ignored',
  parseBlock(JSON.stringify({
    content: 'plain body',
    messages: 'not an array',
  }), 0)[0].turns,
  [{ role: 'user', content: 'plain body', thinking: '' }]
);

check(
  'an empty messages array is ignored',
  parseBlock(JSON.stringify({
    content: 'plain body',
    messages: [],
  }), 0)[0].turns,
  [{ role: 'user', content: 'plain body', thinking: '' }]
);

console.log('\nparseBlock — whitespace preservation');

check(
  'line indentation is preserved',
  parseBlock('  indented start\n  indented end', 0)[0].content,
  '  indented start\n  indented end'
);

check(
  'trailing spaces are preserved',
  parseBlock('body   ', 0)[0].content,
  'body   '
);

check(
  'the record content matches the block verbatim',
  parseBlock('a\nb\nc', 0)[0].content,
  'a\nb\nc'
);

console.log('\nsplitIntoBlocks — whitespace preservation');

check(
  'indentation inside a block survives the split',
  splitIntoBlocks('  first\n  second\n\n  third'),
  ['  first\n  second', '  third']
);

check(
  'blank lines around a block are removed',
  splitIntoBlocks('\n\n  only\n\n'),
  ['  only']
);

check(
  'the number of records does not change',
  splitIntoBlocks('a\n\nb\n\nc').length,
  3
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
check(
  'JSONL yields one record per line',
  parseBulkText('{"title":"A"}\n{"title":"B"}\n\n{"title":"C"}').map((r) => r.title),
  ['A', 'B', 'C']
);
check(
  'JSONL lines in one blank-line block share the source group',
  parseBulkText('{"title":"A"}\n{"title":"B"}').map((r) => r.blockIndex),
  [0, 0]
);
check(
  'message JSONL groups yield one record each',
  parseBulkText('{"role":"user","content":"A"}\n{"role":"assistant","content":"B"}\n\n{"role":"user","content":"C"}').length,
  2
);
check(
  'message JSONL records keep their turns',
  parseBulkText('{"role":"user","content":"A"}\n{"role":"assistant","content":"B"}\n\n{"role":"user","content":"C"}').map((r) => r.turns.length),
  [2, 1]
);

console.log('\npreview parsing and format classification');
check('object looks like JSON', looksLikeJson('  {"a":1}  '), true);
check('array looks like JSON', looksLikeJson('[1,2]'), true);
check('unclosed object looks like JSON', looksLikeJson('{"a":1'), true);
check('brace prose uses loose JSON heuristic', looksLikeJson('{ prose'), true);
check('markdown is text', looksLikeJson('# Title'), false);
check('prose is text', looksLikeJson('Just prose'), false);
check('null is text', looksLikeJson(null), false);
check('JSON format', recordFormat({ kind: 'json', error: null }), 'json');
check('broken JSON format', recordFormat({ kind: 'text', error: 'bad' }), 'json-broken');
check('plain format', recordFormat({ kind: 'text', error: null }), 'text');
check('missing record format', recordFormat(null), 'text');
const editedBroken = reparseBlock('{"title":"x",}', 2)[0];
check('broken edit degrades to text', editedBroken.kind, 'text');
checkTrue('broken edit keeps reason', editedBroken.error);
const editedFixed = reparseBlock('{"title":"fixed","content":"body"}', 2)[0];
check('fixed edit restores JSON', editedFixed.kind, 'json');
check('fixed edit clears error', editedFixed.error, null);
check('fixed edit keeps index', editedFixed.index, 2);
check('fixed edit updates title', editedFixed.title, 'fixed');
check('plain edit has no error', reparseBlock('Just prose')[0].error, null);
check('editor does not split blank lines', reparseBlock('first\n\nsecond')[0].content, 'first\n\nsecond');
check('editor still recognises prefixes', reparseBlock('user: hi')[0].turns[0].role, 'user');
check('empty edit is safe', reparseBlock('')[0].content, '');
check('bracketed role prefix is not a JSON error', parseBlock('[user]: hi', 0)[0].error, null);
check('bracketed role prefix parses turns', parseBlock('[user]: hi', 0)[0].turns, [{ role: 'user', content: 'hi', thinking: '' }]);
check('array edit returns every record', reparseBlock('[{"title":"A"},{"title":"B"}]', 0).map((r) => r.title), ['A', 'B']);
check('silent parse suppresses console errors', (() => {
  const orig = console.error; const seen = [];
  console.error = (...a) => seen.push(a);
  try { parseBulkText('{"bad": }', { silent: true }); } finally { console.error = orig; }
  return seen.length;
})(), 0);
{
  const batch = parseBulkText('[{"title":"A"},{"title":"B"}]\n\nplain');
  const replaced = replaceBlockRecords(batch, 0, reparseBlock('[{"title":"A2"}]', 0, 0));
  check('block replacement keeps siblings of other blocks', replaced.map((r) => [r.title || r.content, r.index, r.blockIndex]), [['A2', 0, 0], ['plain', 1, 1]]);
  check('block replacement does not mutate the input', batch[0].title, 'A');
  const grown = replaceBlockRecords(batch, 0, reparseBlock('[{"title":"A"},{"title":"B"},{"title":"C"}]', 0, 0));
  check('block replacement can grow the batch and renumbers', grown.map((r) => [r.title, r.index]), [['A', 0], ['B', 1], ['C', 2], ['', 3]]);
}
check('markdown bulk records have no errors', parseBulkText('# Title\n\n- item').map((r) => r.error), [null, null]);
check('markdown bulk records are text', parseBulkText('# Title\n\n- item').map(recordFormat), ['text', 'text']);
check('broken bulk JSON classified', recordFormat(parseBulkText('{"a":1')[0]), 'json-broken');
check('source groups differ from record indexes', parseBulkText('[{"title":"A"},{"title":"B"}]\n\ntext').map((r) => [r.index, r.blockIndex]), [[0, 0], [1, 0], [2, 1]]);


console.log('\ngroup-internal JSON extraction (pretty message sequences)');

check(
  'extractor cuts comma-separated pretty objects',
  extractTopLevelJsonValues('{\n  "a": 1\n},\n{\n  "b": 2\n}').fragments.length,
  2
);
check(
  'extractor ignores braces and escapes inside strings',
  extractTopLevelJsonValues('{"content":"he said } and { \\"hi\\""}\n{"content":"x"}').fragments.length,
  2
);
checkTrue(
  'extractor reports an unclosed object by position',
  extractTopLevelJsonValues('{"a":1}\n{"b":').error.includes(
    rendered('importParse.unclosedObject', { index: 2 })
  )
);
checkTrue(
  'extractor rejects stray prose between values',
  extractTopLevelJsonValues('{"a":1} hello {"b":2}').error !== null
);

{
  // Regression: the reported shape — pretty-printed message objects
  // joined by commas, two groups separated by one manual blank line.
  const groupA = [
    '{',
    '  "id": "385",',
    '  "role": "user",',
    '  "content": "二人回到家后，小铃问道“阿明，你喜欢什么颜色？”",',
    '  "timestamp": "2025-04-29T02:13:17.465779"',
    '},',
    '{',
    '  "id": "386",',
    '  "role": "assistant",',
    '  "content": "“嗯？颜色吗，小铃？” 他微微偏过头。\\n\\n“如果一定要说的话，” 他沉吟片刻。",',
    '  "timestamp": "2025-04-29T02:13:17.525279"',
    '},',
    '{',
    '  "id": "389",',
    '  "role": "user",',
    '  "content": "我一直比较喜欢淡紫色。",',
    '  "timestamp": "2025-04-29T02:18:10.669694"',
    '}',
  ].join('\n');
  const groupB = [
    '{',
    '  "id": "403",',
    '  "role": "user",',
    '  "content": "阿明，你的mbti是什么？",',
    '  "timestamp": "2025-04-29T02:32:31.965362"',
    '},',
    '{',
    '  "id": "404",',
    '  "role": "assistant",',
    '  "content": "“MBTI？” 他微微偏过头。\\n\\n他停顿了一下。",',
    '  "timestamp": "2025-04-29T02:32:32.013686"',
    '}',
  ].join('\n');
  const records = parseBulkText(`${groupA}\n\n${groupB}`);
  check('two manual groups yield two records', records.length, 2);
  check('group A merges into 3 turns', records[0].turns.length, 3);
  check('group A is classified json', records[0].kind, 'json');
  check('group A roles in order', records[0].turns.map((t) => t.role), ['user', 'assistant', 'user']);
  check('group A paragraph breaks restored', records[0].turns[1].content.includes('\n\n'), true);
  check('group A leaves no JSON symbols in body', records[0].turns[0].content.includes('"role"'), false);
  check('group B merges into 2 turns', records[1].turns.length, 2);
  check('message groups have empty Main systemPrompt', records.map((r) => r.systemPrompt), ['', '']);
  check('message groups share blockIndex per group', records.map((r) => r.blockIndex), [0, 1]);
}

check(
  'system message stays a turn, not Main systemPrompt',
  (() => {
    const r = parseBulkText('{"role":"system","content":"be nice"}\n{"role":"user","content":"hi"}')[0];
    return [r.systemPrompt, r.turns.map((t) => t.role)];
  })(),
  ['', ['system', 'user']]
);
check(
  'explicit systemPrompt field fills Main',
  parseBulkText('{"systemPrompt":"main","turns":[{"role":"user","content":"hi"}]}')[0].systemPrompt,
  'main'
);
check(
  'system_prompt alias fills Main',
  parseBulkText('{"system_prompt":"main2","content":"hi"}')[0].systemPrompt,
  'main2'
);
checkTrue(
  'mixed message and record objects in one group are rejected',
  parseBlock('{"role":"user","content":"hi"}\n{"title":"T","content":"x"}', 0)[0].error !== null
);
check(
  'comma-separated record objects expand per object',
  parseBulkText('{"title":"A","content":"a"},\n{"title":"B","content":"b"}').map((r) => r.title),
  ['A', 'B']
);
check(
  'export conversations field becomes turns',
  parseBulkText('{"conversations":[{"role":"user","content":"hi"},{"role":"assistant","content":"yo"}],"systemPrompt":"sp","tags":[4]}')[0].turns.map((t) => t.role),
  ['user', 'assistant']
);
check(
  'export numeric tags ride along as tagIds on the record',
  parseBulkText('{"conversations":[{"role":"user","content":"hi"}],"tags":[4,"named"]}')[0].tagIds,
  [4]
);
checkTrue(
  'broken second object is located by position',
  parseBlock('{"role":"user","content":"ok"}\n{"role":"assistant","content":}', 0)[0].error.includes(
    prefixOf(rendered('importParse.objectParseFailed', { index: 2, message: '__M__' }))
  )
);

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exitCode = failed ? 1 : 0;
