// js/pages/dataCreate/import/parse.js - Bulk import parsing layer
//
// Pure functions only: no DOM, no storage, no rendering. The bulk-import
// flow is a three-stage pipeline:
//
//   splitIntoBlocks(raw)      1. cut the raw text on blank lines (hard boundary)
//     └─> parseBlock(block)   2. classify each block
//            ├─ tryParseJson(block)             2a. extract top-level JSON values
//            │                                    in the block, classify, validate
//            └─ parseTurnsByPrefix(block)       2b. role-prefix scan
//
// A block that looks like JSON but fails validation degrades to plain text
// (kind: 'text') and carries the reason in `error` so the preview can tell
// the user what went wrong without aborting the whole batch.
//
// Consumed by:
//   - js/pages/dataCreate/import/inputView.js   (record count for the live
//     counter, via parseBulkText with opts.silent)
//   - js/pages/dataCreate/import/previewView.js (record list + detail)
//   - tests/importParse.test.mjs

import { t } from '../../../i18n.js';

/**
 * Recognised role prefixes. English + Chinese aliases.
 *
 * NOTE on two fixes vs. the old pasteBulk implementation:
 *   - The separator suffix is `[:：]+` instead of a single `[:：]`, so
 *     "user:: hi" no longer leaves a stray ": hi" behind. The old
 *     alternation listed `user` before `user::`, so the short form always
 *     won and only one colon was consumed.
 *   - The full-width "＠" (U+FF20) is used, not U+FF0A (which is the
 *     full-width asterisk "＊"). The old code listed U+FF0A, so "＠user:"
 *     was never recognised.
 */
const ROLE_PATTERNS = {
  user: /^(?:user|u|用户|＠user|\[user\]|【user】)\s*[:：]+\s*/i,
  assistant: /^(?:assistant|a|ai|助手|＠assistant|\[assistant\]|【assistant】)\s*[:：]+\s*/i,
  system: /^(?:system|s|sys|系统|＠system|\[system\]|【system】)\s*[:：]+\s*/i,
  thinking: /^(?:thinking|think|t|ooc|思维链|【think】|\[think\]|cot)\s*[:：]+\s*/i,
};

const VALID_ROLES = ['user', 'assistant', 'system'];

/** Whether trimmed input has the outer shape of a JSON value. */
export function looksLikeJson(value) {
  const text = String(value == null ? '' : value).trim();
  return text.startsWith('{') || text.startsWith('[');
}

/** Classify the format state used by preview badges. */
export function recordFormat(record) {
  if (!record) return 'text';
  if (record.kind === 'json') return 'json';
  if (record.error) return 'json-broken';
  return 'text';
}

/* ============================================================
   Stage 1 — split into blocks
   ============================================================ */

/**
 * A line counts as blank when it contains nothing but whitespace.
 *
 * The check strips every Unicode whitespace character (JS `\s` covers
 * ASCII space/tab, NBSP U+00A0, full-width space U+3000, ideographic
 * space, etc.) plus zero-width characters and the BOM. Text pasted from
 * chat tools or Chinese IMEs often has "blank" lines holding a
 * full-width space, which a `[ \t]*` test misses.
 */
function isBlankLine(line) {
  return String(line || '').replace(/[\s​-‍﻿]/g, '') === '';
}

/** Normalise raw input: drop a leading BOM, unify line endings to LF. */
function normalizeRawText(raw) {
  return String(raw == null ? '' : raw)
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n');
}

/**
 * Cut raw text into blocks separated by one or more blank lines.
 *
 * A blank line is a HARD boundary: nothing is ever glued back together
 * across one, and what a multi-record JSON value contains is whatever
 * the block-internal extraction (stage 2) finds. The number of blank
 * lines between two blocks does not matter, and leading / trailing
 * blank lines are ignored.
 *
 * Whitespace INSIDE a block is preserved: line-leading indentation and
 * trailing spaces survive, so what the user sees in the textarea is what
 * the record contains.
 *
 * Note the inherent limit of a blank-line separator: a blank line inside
 * a record body is byte-for-byte identical to a blank line between two
 * records, so it always separates them. A pretty-printed JSON object
 * with a blank line inside it is therefore cut in half and reported as
 * broken JSON — JSON records must not contain blank lines. (Escaped
 * `\n\n` inside a JSON string is fine: it is text, not a blank line.)
 *
 * @param {string} raw
 * @returns {string[]}
 */
export function splitIntoBlocks(raw) {
  const text = normalizeRawText(raw);
  const lines = text.split('\n');

  const blocks = [];
  let current = [];
  for (const line of lines) {
    if (isBlankLine(line)) {
      if (current.length > 0) {
        blocks.push(current.join('\n'));
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) blocks.push(current.join('\n'));
  return blocks;
}

/** The text of one message object, for deriving a title. */
function messageText(msg) {
  if (!msg || typeof msg !== 'object') return '';
  if (typeof msg.is_user === 'boolean') return msg.mes;
  return msg.content;
}

/** A record title from the first non-empty message, else "Untitled". */
function titleFromMessages(messages) {
  for (const msg of messages) {
    const flat = String(messageText(msg) == null ? '' : messageText(msg)).replace(/\s+/g, ' ').trim();
    if (flat) return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
  }
  return t('common.untitled');
}

/**
 * Is this parsed value a single MESSAGE object (one chat turn)?
 *
 * OpenAI-style (`role`) or SillyTavern-style (`is_user`), and NOT a
 * complete record: a record object carries title / turns / messages /
 * conversations instead. Everything else (bookkeeping like `id`,
 * `timestamp`) is ignored downstream by the whitelist conversion.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isMessageObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.title || value.turns || value.messages || value.conversations) return false;
  return typeof value.role === 'string' || typeof value.is_user === 'boolean';
}

/* ============================================================
   Stage 2a — JSON blocks
   ============================================================ */

/**
 * Convert a system-exported `messages` array into the turn shape the
 * importer understands.
 *
 * Two dialects are supported:
 *
 *   OpenAI-style        { role, content, thinking? }
 *   SillyTavern-style   { is_user, mes, extra?: { reasoning } }
 *
 * Everything else (`id`, `timestamp`, `metadata`, `chat_id`,
 * `created_at`, `name`, ...) is system bookkeeping and is ignored by
 * construction: the conversion is a WHITELIST read, so fields this
 * function has never heard of are dropped automatically.
 *
 * The result is fed to `validateJsonTurn()` unchanged, so the strict
 * role / thinking rules still apply — a `role` of "tool" or a missing
 * `content` makes the whole block invalid.
 *
 * @param {unknown[]} messages
 * @returns {object[]} raw turn objects (not yet validated)
 */
function convertMessagesToTurns(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.map((msg) => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      // Not a message object — let the turn validator report it.
      return { role: undefined, content: undefined };
    }

    // SillyTavern style: `is_user` decides the role, `mes` is the body.
    if (typeof msg.is_user === 'boolean') {
      const extra = (msg.extra && typeof msg.extra === 'object') ? msg.extra : {};
      return {
        role: msg.is_user ? 'user' : 'assistant',
        content: msg.mes,
        thinking: extra.reasoning,
      };
    }

    // OpenAI style. `reasoning_content` is the field some providers use
    // for the assistant's chain of thought.
    const thinking = msg.thinking != null ? msg.thinking : msg.reasoning_content;
    return {
      role: msg.role,
      content: msg.content,
      thinking,
    };
  });
}

/**
 * Extract the top-level JSON values (objects/arrays) inside a block.
 *
 * A block is NOT assumed to be one JSON text or one JSON per line: chat
 * exports commonly appear as a pretty-printed sequence of message
 * objects separated by commas, without an enclosing array. This scanner
 * walks the block once, tracking string/escape state and bracket depth,
 * and cuts a fragment whenever the depth returns to zero. Braces inside
 * strings ("he said } and {") and escaped quotes do not affect depth.
 * Between values, whitespace and commas are ignored.
 *
 * @param {string} text
 * @returns {{fragments: string[], error: string|null, errorIndex: number}}
 *   `fragments` are the raw value texts in order; `error` (with its
 *   0-based `errorIndex`) describes an unclosed value or unrecognised
 *   content between values.
 */
export function extractTopLevelJsonValues(text) {
  const src = String(text == null ? '' : text);
  const fragments = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (start === -1) {
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') continue;
      if (ch === '{' || ch === '[') {
        start = i;
        depth = 1;
        inString = false;
        escaped = false;
        continue;
      }
      return { fragments, error: t('importParse.unrecognizedValue', { index: fragments.length + 1 }), errorIndex: fragments.length };
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      depth += 1;
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) {
        fragments.push(src.slice(start, i + 1));
        start = -1;
      } else if (depth < 0) {
        return { fragments, error: t('importParse.unbalancedBrackets', { index: fragments.length + 1 }), errorIndex: fragments.length };
      }
    }
  }
  if (start !== -1) {
    return { fragments, error: t('importParse.unclosedObject', { index: fragments.length + 1 }), errorIndex: fragments.length };
  }
  return { fragments, error: null, errorIndex: -1 };
}

/**
 * Log a JSON failure exactly once, at the point `parseBlock` decides the
 * block really degrades to broken-JSON text. Speculative JSON attempts
 * that fall back to a successful role-prefix parse must stay silent —
 * otherwise every `[user]: ...` block (and every edit keystroke) spams
 * the console with a misleading "parse failed".
 */
function logJsonError(opts, index, reason, text) {
  if (opts && opts.silent) return;
  console.error('JSON parse failed for block:', {
    blockIndex: index,
    errorMessage: reason,
    blockPreview: text.slice(0, 200),
    fullBlock: text,
  });
}

/**
 * Parse a block's JSON values into validated records.
 *
 * Classification is per block, decided by ALL extracted values:
 *   - every value is a message object  -> ONE record, turns merged
 *     (a `role: 'system'` message stays a system TURN; it is never
 *     promoted into the record's Main systemPrompt field);
 *   - no value is a message object     -> one record per value
 *     (a top-level array value expands to one record per element);
 *   - a mixture                        -> error: the block mixes shapes
 *     and the user should regroup with blank lines.
 *
 * @param {string} text  Trimmed block text that looks like JSON.
 * @param {number} index Block position (console diagnostics only).
 * @param {{silent?: boolean}} opts
 * @returns {{ok: true, records: object[], wasArray: boolean} | {ok: false, notJson?: boolean, reason?: string}}
 */
function parseJsonBlockRecords(text, index, opts = {}) {
  if (!looksLikeJson(text)) return { ok: false, notJson: true };

  const extracted = extractTopLevelJsonValues(text);
  if (extracted.error) {
    return { ok: false, reason: t('importParse.jsonParseFailed', { error: extracted.error }) };
  }
  if (extracted.fragments.length === 0) return { ok: false, notJson: true };

  const values = [];
  for (let i = 0; i < extracted.fragments.length; i += 1) {
    try {
      values.push(JSON.parse(extracted.fragments[i]));
    } catch (err) {
      const msg = err && err.message ? String(err.message) : t('importParse.unknownError');
      const reason = t('importParse.objectParseFailed', { index: i + 1, message: msg });
      return { ok: false, reason };
    }
  }

  // A top-level array is a list of records in one value.
  const wasArray = values.length === 1 && Array.isArray(values[0]);
  const items = [];
  for (const value of values) {
    if (Array.isArray(value)) items.push(...value);
    else items.push(value);
  }
  if (items.length === 0) {
    return { ok: false, reason: t('importParse.emptyJsonArray') };
  }

  const messageFlags = items.map((item) => isMessageObject(item));
  const messageCount = messageFlags.filter(Boolean).length;

  if (messageCount > 0 && messageCount < items.length) {
    const reason = t('importParse.mixedShapes');
    return { ok: false, reason };
  }

  if (messageCount === items.length) {
    // One conversation: merge every message into turns of a single record.
    const turns = [];
    const converted = convertMessagesToTurns(items);
    for (let i = 0; i < converted.length; i += 1) {
      const turn = validateJsonTurn(converted[i], i);
      if (!turn.ok) {
        return { ok: false, reason: turn.reason };
      }
      turns.push(turn.turn);
    }
    return {
      ok: true,
      wasArray: false,
      records: [{
        kind: 'json',
        title: titleFromMessages(items),
        content: '',
        turns,
        // Main system prompt comes ONLY from an explicit field on a
        // record object. Message groups never synthesize one.
        systemPrompt: '',
        tags: [],
        tagIds: [],
        error: null,
      }],
    };
  }

  const records = [];
  for (let i = 0; i < items.length; i += 1) {
    const parsed = validateJsonRecord(items[i]);
    if (!parsed.ok) {
      const reason = (wasArray || items.length > 1)
        ? t('importParse.itemN', { index: i + 1, reason: parsed.reason })
        : parsed.reason;
      return { ok: false, reason };
    }
    records.push(parsed.record);
  }
  return { ok: true, records, wasArray };
}

/**
 * Try to read a block as JSON record(s).
 *
 * Validation is strict on purpose: a block that is shaped like JSON but
 * does not satisfy the schema is reported as invalid so the caller can
 * degrade it to plain text with a visible reason. Nothing is repaired
 * automatically — the block simply falls back to plain text.
 *
 * @param {string} block
 * @param {number} [index] Position of the block in the batch (0-based).
 *        Used only for the console log.
 * @param {{silent?: boolean}} [opts]
 * @returns {{ok: true, record: object|object[]} | {ok: false, notJson?: boolean, reason?: string}}
 *   `record` is a single object normally, or an array when the block
 *   held a top-level array or several comma-separated values.
 */
export function tryParseJson(block, index = 0, opts = {}) {
  const text = String(block == null ? '' : block).trim();
  if (!looksLikeJson(text)) return { ok: false, notJson: true };
  const parsed = parseJsonBlockRecords(text, index, opts);
  if (!parsed.ok) return parsed;
  return {
    ok: true,
    record: (parsed.wasArray || parsed.records.length !== 1)
      ? parsed.records
      : parsed.records[0],
  };
}

/**
 * Validate one JSON record against the import schema.
 *
 * Body sources, in priority order: `turns` > `conversations` (this
 * app's own export field) > `messages` (system-export dialects) >
 * `content` as a single user turn. `systemPrompt` (alias
 * `system_prompt`) is the Main system prompt; a `system` TURN inside
 * the body stays a turn and is never merged into it.
 *
 * `tags` may mix names (strings) and existing ids (numbers, as produced
 * by this app's export): names land in `tags`, ids in `tagIds`.
 *
 * @param {unknown} data
 * @returns {{ok: true, record: object} | {ok: false, reason: string}}
 */
function validateJsonRecord(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: t('importParse.topLevelMustBeObject') };
  }

  const title = data.title == null ? '' : data.title;
  if (typeof title !== 'string') {
    return { ok: false, reason: t('importParse.fieldMustBeString', { field: 'title' }) };
  }

  const content = data.content == null ? '' : data.content;
  if (typeof content !== 'string') {
    return { ok: false, reason: t('importParse.fieldMustBeString', { field: 'content' }) };
  }

  const systemPromptRaw = data.systemPrompt != null ? data.systemPrompt : data.system_prompt;
  const systemPrompt = systemPromptRaw == null ? '' : systemPromptRaw;
  if (typeof systemPrompt !== 'string') {
    return { ok: false, reason: t('importParse.fieldMustBeString', { field: 'systemPrompt' }) };
  }

  const tagsRaw = data.tags == null ? [] : data.tags;
  if (!Array.isArray(tagsRaw) || tagsRaw.some((t) => typeof t !== 'string' && typeof t !== 'number')) {
    return { ok: false, reason: t('importParse.tagsMustBeStringOrNumberArray') };
  }
  const tags = tagsRaw.filter((t) => typeof t === 'string').map((t) => t.trim()).filter(Boolean);
  const tagIds = tagsRaw.filter((t) => typeof t === 'number' && Number.isFinite(t));

  const turns = [];
  for (const field of ['turns', 'conversations']) {
    if (data[field] == null) continue;
    if (!Array.isArray(data[field])) {
      return { ok: false, reason: t('importParse.fieldMustBeArray', { field }) };
    }
    for (let i = 0; i < data[field].length; i += 1) {
      const turn = validateJsonTurn(data[field][i], i);
      if (!turn.ok) return { ok: false, reason: turn.reason };
      turns.push(turn.turn);
    }
    if (turns.length > 0) break;
  }

  // System exports use `messages` instead of `turns`. Convert them when
  // no turns were supplied; explicit turns always win so older files
  // keep working unchanged.
  if (turns.length === 0 && Array.isArray(data.messages) && data.messages.length > 0) {
    const converted = convertMessagesToTurns(data.messages);
    for (let i = 0; i < converted.length; i += 1) {
      const turn = validateJsonTurn(converted[i], i);
      if (!turn.ok) return { ok: false, reason: turn.reason };
      turns.push(turn.turn);
    }
  }

  // No turns but a body -> the body becomes a single user turn.
  if (turns.length === 0 && content.trim()) {
    turns.push({ role: 'user', content, thinking: '' });
  }

  return {
    ok: true,
    record: {
      kind: 'json',
      title: title.trim(),
      content,
      turns,
      systemPrompt,
      tags,
      tagIds,
      error: null,
    },
  };
}

/**
 * Validate one turn of a JSON record.
 *
 * @param {unknown} turn
 * @param {number} index
 * @returns {{ok: true, turn: object} | {ok: false, reason: string}}
 */
function validateJsonTurn(turn, index) {
  const at = t('importParse.turnN', { index: index + 1 });
  if (!turn || typeof turn !== 'object' || Array.isArray(turn)) {
    return { ok: false, reason: t('importParse.turnMustBeObject', { at }) };
  }
  if (!VALID_ROLES.includes(turn.role)) {
    return { ok: false, reason: t('importParse.turnRoleInvalid', { at }) };
  }
  if (typeof turn.content !== 'string') {
    return { ok: false, reason: t('importParse.turnMissingContent', { at }) };
  }
  if (turn.thinking != null && typeof turn.thinking !== 'string') {
    return { ok: false, reason: t('importParse.turnThinkingMustBeString', { at }) };
  }
  if (turn.thinking != null && turn.role !== 'assistant') {
    return { ok: false, reason: t('importParse.turnThinkingAssistantOnly', { at }) };
  }
  return {
    ok: true,
    turn: {
      role: turn.role,
      content: turn.content,
      thinking: turn.role === 'assistant' ? (turn.thinking || '') : '',
    },
  };
}

/* ============================================================
   Stage 2b — role-prefix blocks
   ============================================================ */

/**
 * Parse a block into turns by scanning for role prefixes.
 *
 * A line that starts with a role prefix opens a new turn; a line without
 * one continues the current turn.
 *
 * "thinking:" opens an assistant turn that the FOLLOWING "assistant:"
 * line fills in — that is the shape of a role-play transcript, where the
 * reasoning precedes the reply it produced:
 *
 *     user: hi
 *     thinking: they want a greeting
 *     assistant: hello
 *
 * When no "assistant:" line follows, the thinking stays on its own
 * assistant turn (so the reasoning is never lost).
 *
 * @param {string} block
 * @returns {{turns: object[], hasPrefix: boolean}}
 */
export function parseTurnsByPrefix(block) {
  const lines = String(block == null ? '' : block).replace(/\r\n?/g, '\n').split('\n');
  const turns = [];
  let current = null;
  // Set while we are inside a thinking-only assistant turn that a
  // following "assistant:" line should take over.
  let thinkingTurn = null;

  function flush() {
    if (current) {
      current.content = current.content.trim();
      current.thinking = current.thinking.trim();
      if (current.content || current.thinking) turns.push(current);
    }
    current = null;
  }

  function newTurn(role) {
    flush();
    current = { role, content: '', thinking: '' };
  }

  function appendContent(text) {
    if (current.content) current.content += '\n';
    current.content += text;
  }

  for (const line of lines) {
    const user = ROLE_PATTERNS.user.exec(line);
    const assistant = ROLE_PATTERNS.assistant.exec(line);
    const system = ROLE_PATTERNS.system.exec(line);
    const thinking = ROLE_PATTERNS.thinking.exec(line);

    if (user) {
      thinkingTurn = null;
      newTurn('user');
      appendContent(line.slice(user[0].length));
    } else if (assistant) {
      // An "assistant:" line right after a thinking-only turn continues
      // that turn instead of opening a second one.
      if (thinkingTurn && current === thinkingTurn) {
        thinkingTurn = null;
        appendContent(line.slice(assistant[0].length));
      } else {
        thinkingTurn = null;
        newTurn('assistant');
        appendContent(line.slice(assistant[0].length));
      }
    } else if (system) {
      thinkingTurn = null;
      newTurn('system');
      appendContent(line.slice(system[0].length));
    } else if (thinking) {
      // Thinking only belongs to assistant turns. If the current turn is
      // null, user or system, flush it and start a new assistant turn so
      // the think: prefix always lands on an assistant.
      if (!current || current.role !== 'assistant') newTurn('assistant');
      const text = line.slice(thinking[0].length);
      if (current.thinking) current.thinking += '\n';
      current.thinking += text;
      thinkingTurn = current;
    } else if (current) {
      appendContent(line);
    } else {
      // Text before any prefix: hold it in a user turn until a prefix
      // shows up. If no prefix ever shows, the whole block is plain text.
      current = { role: 'user', content: '', thinking: '' };
      appendContent(line);
    }
  }
  flush();

  const hasPrefix = lines.some((line) => (
    ROLE_PATTERNS.user.test(line)
    || ROLE_PATTERNS.assistant.test(line)
    || ROLE_PATTERNS.system.test(line)
    || ROLE_PATTERNS.thinking.test(line)
  ));

  return { turns, hasPrefix };
}

/* ============================================================
   Stage 2 — block classification
   ============================================================ */

/**
 * Classify one block into a record.
 *
 * @param {string} block
 * @param {number} index  Position of the block in the batch (0-based).
 * @returns {object[]} Records: { index, blockIndex, kind, title, content,
 *          turns, systemPrompt, tags, tagIds, raw, error }
 */
export function parseBlock(block, index = 0, blockIndex = index, opts = {}) {
  // Keep the block as the user typed it — the whitespace inside it is
  // part of the record. JSON detection trims internally, so the leading
  // indentation does not affect it.
  const raw = String(block == null ? '' : block);

  const json = tryParseJson(raw, index, opts);
  if (json.ok) {
    const list = Array.isArray(json.record) ? json.record : [json.record];
    return list.map((record, i) => ({
      index: index + i,
      blockIndex,
      kind: 'json',
      title: record.title,
      content: record.content,
      turns: record.turns,
      systemPrompt: record.systemPrompt,
      tags: record.tags,
      tagIds: record.tagIds || [],
      raw,
      error: null,
    }));
  }

  // A JSON-looking block that failed validation degrades to plain text,
  // but keeps the reason so the preview can explain itself.
  const jsonReason = json.notJson ? null : json.reason;

  const { turns, hasPrefix } = parseTurnsByPrefix(raw);
  if (hasPrefix && turns.length > 0) {
    return [{
      index,
      blockIndex,
      kind: 'text',
      title: '',
      content: '',
      turns,
      systemPrompt: '',
      tags: [],
      tagIds: [],
      raw,
      // A successful role-prefix parse is plain text by definition — a
      // leading '[user]' merely looks like JSON to the cheap pre-check.
      error: null,
    }];
  }

  // No role prefix at all: the whole block is one body of text. The body
  // becomes a single user turn (verbatim, whitespace included) so every
  // record carries its content in `turns`, matching the JSON branch.
  // This is the ONLY place a JSON failure is logged: the block genuinely
  // degrades to broken-JSON text here (never for plain text, role-prefix
  // successes, or successful JSON).
  if (jsonReason) logJsonError(opts, index, jsonReason, raw);
  return [{
    index,
    blockIndex,
    kind: 'text',
    title: '',
    content: raw,
    turns: raw.trim() ? [{ role: 'user', content: raw, thinking: '' }] : [],
    systemPrompt: '',
    tags: [],
    tagIds: [],
    raw,
    error: jsonReason,
  }];
}

/**
 * Reparse one preview entry without splitting it on blank lines.
 *
 * Returns an ARRAY: editing a block that holds a JSON array replaces all
 * of its records at once (editing must never silently drop siblings).
 *
 * @param {string} text
 * @param {number} [index] Position the first resulting record should take.
 * @param {number} [blockIndex] Source block the records belong to.
 * @param {{silent?: boolean}} [opts]
 * @returns {object[]}
 */
export function reparseBlock(text, index = 0, blockIndex = index, opts = {}) {
  return parseBlock(text, index, blockIndex, opts);
}

/**
 * Replace every record that came from one source block with freshly
 * reparsed records, then renumber the batch sequentially.
 *
 * The replacement records take the position of the first record of the
 * block; blockIndex values of all other records are preserved. Pure:
 * the input array and its records are not mutated.
 *
 * @param {object[]} records
 * @param {number} blockIndex
 * @param {object[]} replacement
 * @returns {object[]}
 */
export function replaceBlockRecords(records, blockIndex, replacement) {
  const list = Array.isArray(records) ? records : [];
  const fresh = (Array.isArray(replacement) ? replacement : [])
    .map((record) => ({ ...record, blockIndex }));
  const out = [];
  let inserted = false;
  for (const record of list) {
    if (record.blockIndex === blockIndex) {
      if (!inserted) {
        out.push(...fresh);
        inserted = true;
      }
    } else {
      out.push(record);
    }
  }
  if (!inserted) out.push(...fresh);
  return out.map((record, i) => ({ ...record, index: i }));
}

/**
 * Parse a whole raw text into the list of records to import.
 *
 * @param {string} raw
 * @param {{silent?: boolean}} [opts] `silent` suppresses the per-block
 *   console.error diagnostics (used by the live counter while typing).
 * @returns {object[]}
 */
export function parseBulkText(raw, opts = {}) {
  const blocks = splitIntoBlocks(raw);
  const records = [];
  for (let i = 0; i < blocks.length; i += 1) {
    records.push(...parseBlock(blocks[i], records.length, i, opts));
  }
  return records;
}
