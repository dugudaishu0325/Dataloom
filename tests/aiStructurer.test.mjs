// tests/aiStructurer.test.mjs
// Tests for js/services/aiStructurer.js and the JSON extraction in
// js/services/api.js — pure functions, no DOM or network needed.
// Run with: node tests/aiStructurer.test.mjs

import {
  extractJson,
  sliceJson,
  repairTrailingCommas,
  buildChatRequest,
  buildEndpoint,
  extractResponseText,
  classifyNetworkError,
  networkErrorMessage,
} from '../js/services/api.js';
import {
  buildSinglePrompt,
  normalizeStructuredRecord,
  normalizeSingleResult,
  PROMPT_OVERHEAD_TOKENS,
} from '../js/services/aiStructurer.js';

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

function checkTruthy(name, actual) {
  const ok = !!actual;
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name} (expected truthy, got ${actual})`);
  }
}

console.log('\nextractJson');

// --- Bare JSON ---
check('bare object', extractJson('{"a":1}').a, 1);
check('bare array', extractJson('[1,2,3]')[2], 3);

// --- Fenced JSON ---
check(
  'json fence',
  extractJson('```json\n{"a":1}\n```').a,
  1
);
check(
  'plain fence',
  extractJson('```\n{"a":2}\n```').a,
  2
);

// --- Prose around JSON ---
check(
  'prose before and after',
  extractJson('Here is the result:\n{"a":3}\nHope that helps!').a,
  3
);

// --- Trailing comma repair ---
check(
  'trailing comma in object',
  extractJson('{"a":4,"b":5,}').b,
  5
);
check(
  'trailing comma in array',
  extractJson('[1,2,3,]')[2],
  3
);

// --- Invalid JSON ---
check('garbage returns undefined', extractJson('not json at all'), undefined);
check('empty returns undefined', extractJson(''), undefined);
check('null returns undefined', extractJson(null), undefined);

// --- Nested structures survive the slice ---
const nested = { a: { b: { c: [1, 2, 3] } }, d: 'x' };
check('nested object', extractJson(`noise ${JSON.stringify(nested)} noise`).d, 'x');
check('nested array', extractJson(`noise ${JSON.stringify(nested)} noise`).a.b.c[2], 3);

// --- sliceJson ---
check('sliceJson object', sliceJson('pre {"a":1} post'), '{"a":1}');
check('sliceJson array', sliceJson('pre [1,2] post'), '[1,2]');
check('sliceJson none', sliceJson('no json here'), null);
check('sliceJson empty', sliceJson(''), null);

// --- repairTrailingCommas ---
check('repair trailing comma', repairTrailingCommas('{"a":1,}'), '{"a":1}');
check('repair nested', repairTrailingCommas('{"a":[1,2,],}'), '{"a":[1,2]}');

console.log('\nbuildChatRequest / buildEndpoint');

const openaiApi = {
  protocol: 'openai',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
  temperature: 0.3,
};
const anthropicApi = {
  protocol: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  apiKey: 'sk-ant-test',
  model: 'claude-sonnet-4',
};
const geminiApi = {
  protocol: 'gemini',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  apiKey: 'gemini-test',
  model: 'gemini-2.0-flash',
};

// --- URLs ---
check('openai endpoint', buildEndpoint(openaiApi), 'https://api.example.com/v1/chat/completions');
check('anthropic endpoint', buildEndpoint(anthropicApi), 'https://api.anthropic.com/v1/messages');
check(
  'gemini endpoint',
  buildEndpoint(geminiApi),
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=gemini-test'
);

// --- OpenAI request shape ---
const oaReq = buildChatRequest(openaiApi, { system: 'sys', user: 'usr' });
check('openai method', oaReq.method, 'POST');
check('openai auth header', oaReq.headers.Authorization, 'Bearer sk-test');
check('openai body model', oaReq.body.model, 'gpt-4o-mini');
check('openai stream false', oaReq.body.stream, false);
check('openai temperature', oaReq.body.temperature, 0.3);
check('openai message count', oaReq.body.messages.length, 2);
check('openai system role', oaReq.body.messages[0].role, 'system');
check('openai user role', oaReq.body.messages[1].role, 'user');
check('openai user content', oaReq.body.messages[1].content, 'usr');

// --- Default temperature is 0.2 ---
const oaNoTemp = buildChatRequest({ ...openaiApi, temperature: undefined }, { user: 'x' });
check('openai default temperature', oaNoTemp.body.temperature, 0.2);

// --- Anthropic request shape ---
const anReq = buildChatRequest(anthropicApi, { system: 'sys', user: 'usr' });
check('anthropic api key header', anReq.headers['x-api-key'], 'sk-ant-test');
check('anthropic version header', anReq.headers['anthropic-version'], '2023-06-01');
check('anthropic system', anReq.body.system, 'sys');
check('anthropic messages length', anReq.body.messages.length, 1);
check('anthropic messages role', anReq.body.messages[0].role, 'user');
check('anthropic has max_tokens', typeof anReq.body.max_tokens, 'number');
check('anthropic no auth header', anReq.headers.Authorization, undefined);

// --- Gemini request shape ---
const gmReq = buildChatRequest(geminiApi, { system: 'sys', user: 'usr' });
check('gemini contents length', gmReq.body.contents.length, 1);
check('gemini parts length', gmReq.body.contents[0].parts.length, 1);
check('gemini user text', gmReq.body.contents[0].parts[0].text, 'usr');
check('gemini system instruction', gmReq.body.systemInstruction.parts[0].text, 'sys');

// --- Missing config throws ---
let threw = false;
try {
  buildChatRequest({ protocol: 'openai', baseUrl: '', apiKey: 'x', model: 'y' }, {});
} catch (e) {
  threw = e.kind === 'config';
}
check('missing baseUrl throws config error', threw, true);

threw = false;
try {
  buildChatRequest({ protocol: 'openai', baseUrl: 'https://x/v1', apiKey: '', model: 'y' }, {});
} catch (e) {
  threw = e.kind === 'config';
}
check('missing apiKey throws config error', threw, true);

console.log('\nextractResponseText');

check(
  'openai text',
  extractResponseText(openaiApi, { choices: [{ message: { content: 'hello' } }] }),
  'hello'
);
check(
  'anthropic text',
  extractResponseText(anthropicApi, { content: [{ type: 'text', text: 'hello' }] }),
  'hello'
);
check(
  'gemini text',
  extractResponseText(geminiApi, { candidates: [{ content: { parts: [{ text: 'hello' }] } }] }),
  'hello'
);
check('openai empty choices', extractResponseText(openaiApi, { choices: [] }), '');

console.log('\nnormalizeStructuredRecord');

const rec = normalizeStructuredRecord({
  title: '  My title  ',
  tags: ['Alpha', 'alpha', 'Beta', '', null],
  systemPrompt: '  be nice  ',
  conversations: [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello', thinking: 'hmm' },
    { role: 'user', content: '   ' },
    { role: 'bogus', content: 'fallback' },
    'not an object',
  ],
});
check('title trimmed', rec.title, 'My title');
check('tags deduped and trimmed', JSON.stringify(rec.tags), JSON.stringify(['Alpha', 'Beta']));
check('systemPrompt trimmed', rec.systemPrompt, 'be nice');
check('empty turns dropped', rec.conversations.length, 3);
check('first turn role', rec.conversations[0].role, 'user');
check('assistant thinking kept', rec.conversations[1].thinking, 'hmm');
check('invalid role falls back to user', rec.conversations[2].role, 'user');

check('null record is safe', normalizeStructuredRecord(null).title, '');
check('undefined record is safe', normalizeStructuredRecord(undefined).tags.length, 0);
check('normalizeSingleResult works', normalizeSingleResult({ title: 'x' }).title, 'x');

// --- Thinking only kept on assistant turns ---
const thinkRec = normalizeStructuredRecord({
  conversations: [{ role: 'user', content: 'hi', thinking: 'should vanish' }],
});
check('thinking dropped for user turn', thinkRec.conversations[0].thinking, '');

console.log('\nbuildSinglePrompt');

const single = buildSinglePrompt('some raw text');
checkTruthy('single prompt has system', single.system);
checkTruthy('single prompt mentions JSON', single.system.includes('JSON'));
checkTruthy('single prompt includes the text', single.user.includes('some raw text'));
check('prompt overhead is a positive number', PROMPT_OVERHEAD_TOKENS > 0, true);

console.log('\nclassifyNetworkError / networkErrorMessage');

check(
  'http2 detected from message',
  classifyNetworkError({ message: 'net::ERR_HTTP2_PROTOCOL_ERROR' }).reason,
  'http2'
);
check(
  'http2 detected from cause',
  classifyNetworkError({ message: 'Failed to fetch', cause: { message: 'net::ERR_HTTP2_PROTOCOL_ERROR' } }).reason,
  'http2'
);
check(
  'connection reset detected',
  classifyNetworkError({ message: 'net::ERR_CONNECTION_RESET' }).reason,
  'reset'
);
check(
  'dns failure detected',
  classifyNetworkError({ message: 'net::ERR_NAME_NOT_RESOLVED' }).reason,
  'dns'
);
check(
  'tls failure detected',
  classifyNetworkError({ message: 'net::ERR_CERT_AUTHORITY_INVALID' }).reason,
  'tls'
);
check(
  'timeout detected',
  classifyNetworkError({ message: 'net::ERR_TIMED_OUT' }).reason,
  'timeout'
);
check(
  'bare fetch failure is treated as cors',
  classifyNetworkError(new TypeError('Failed to fetch')).reason,
  'cors'
);
check(
  'unknown error',
  classifyNetworkError(new Error('boom')).reason,
  'unknown'
);
check(
  'null error is safe',
  classifyNetworkError(null).reason,
  'unknown'
);

// The message must name the actual cause, not blame CORS for everything.
checkTruthy(
  'http2 message mentions HTTP/2',
  networkErrorMessage({ reason: 'http2', label: '' }).includes('HTTP/2')
);
check(
  'http2 message does not blame CORS',
  networkErrorMessage({ reason: 'http2', label: '' }).includes('CORS'),
  false
);
checkTruthy(
  'cors message mentions CORS',
  networkErrorMessage({ reason: 'cors', label: '' }).includes('CORS')
);
checkTruthy(
  'dns message mentions base URL',
  networkErrorMessage({ reason: 'dns', label: '' }).includes('base URL')
);
checkTruthy(
  'auth-ish http message mentions status',
  networkErrorMessage({ reason: 'unknown', label: '' }).length > 10
);

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
