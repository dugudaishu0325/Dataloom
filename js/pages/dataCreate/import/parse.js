// js/pages/dataCreate/import/parse.js - Bulk import parsing layer
//
// Pure functions only: no DOM, no storage, no rendering. The bulk-import
// flow is a three-stage pipeline:
//
//   splitIntoBlocks(raw)      1. cut the raw text on blank lines
//     └─> parseBlock(block)   2. classify each block
//            ├─ tryParseJson(block)       2a. JSON.parse + strict validation
//            └─ parseTurnsByPrefix(block) 2b. role-prefix scan
//
// A block that looks like JSON but fails validation degrades to plain text
// (kind: 'text') and carries the reason in `error` so the preview can tell
// the user what went wrong without aborting the whole batch.
//
// Consumed by:
//   - js/pages/dataCreate/import/inputView.js   (block count for the live counter)
//   - js/pages/dataCreate/import/previewView.js (record list + detail)
//   - tests/importParse.test.mjs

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

/* ============================================================
   Stage 1 — split into blocks
   ============================================================ */

/**
 * Cut raw text into blocks separated by one or more blank lines.
 *
 * Blank lines may contain whitespace only. The number of blank lines
 * between two blocks does not matter, and leading / trailing blank lines
 * are ignored.
 *
 * @param {string} raw
 * @returns {string[]}
 */
export function splitIntoBlocks(raw) {
  const text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
  return text
    .split(/\n[ \t]*\n+/)
    .map((block) => block.replace(/^[ \t]+|[ \t]+$/g, ''))
    .filter((block) => block.trim() !== '');
}

/* ============================================================
   Stage 2a — JSON blocks
   ============================================================ */

/**
 * Try to read a block as a JSON record.
 *
 * Validation is strict on purpose: a block that is shaped like JSON but
 * does not satisfy the schema is reported as invalid so the caller can
 * degrade it to plain text with a visible reason.
 *
 * @param {string} block
 * @returns {{ok: true, record: object} | {ok: false, notJson?: boolean, reason?: string}}
 */
export function tryParseJson(block) {
  const text = String(block == null ? '' : block).trim();
  // Cheap pre-check: only '{' or '[' can start a JSON record. Anything
  // else is plain text without paying for a JSON.parse attempt.
  if (!text.startsWith('{') && !text.startsWith('[')) {
    return { ok: false, notJson: true };
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { ok: false, reason: 'JSON 语法错误' };
  }

  // A top-level array means several records in one block.
  const items = Array.isArray(data) ? data : [data];
  if (items.length === 0) {
    return { ok: false, reason: 'JSON 数组为空' };
  }

  const records = [];
  for (let i = 0; i < items.length; i += 1) {
    const parsed = validateJsonRecord(items[i]);
    if (!parsed.ok) {
      const label = Array.isArray(data) ? `第 ${i + 1} 项` : '';
      return { ok: false, reason: label ? `${label}：${parsed.reason}` : parsed.reason };
    }
    records.push(parsed.record);
  }

  return { ok: true, record: Array.isArray(data) ? records : records[0] };
}

/**
 * Validate one JSON record against the import schema.
 *
 * @param {unknown} data
 * @returns {{ok: true, record: object} | {ok: false, reason: string}}
 */
function validateJsonRecord(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, reason: '顶层必须是 JSON 对象' };
  }

  const title = data.title == null ? '' : data.title;
  if (typeof title !== 'string') {
    return { ok: false, reason: 'title 必须是字符串' };
  }

  const content = data.content == null ? '' : data.content;
  if (typeof content !== 'string') {
    return { ok: false, reason: 'content 必须是字符串' };
  }

  const systemPrompt = data.systemPrompt == null ? '' : data.systemPrompt;
  if (typeof systemPrompt !== 'string') {
    return { ok: false, reason: 'systemPrompt 必须是字符串' };
  }

  const tags = data.tags == null ? [] : data.tags;
  if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string')) {
    return { ok: false, reason: 'tags 必须是字符串数组' };
  }

  const turns = [];
  if (data.turns != null) {
    if (!Array.isArray(data.turns)) {
      return { ok: false, reason: 'turns 必须是数组' };
    }
    for (let i = 0; i < data.turns.length; i += 1) {
      const turn = validateJsonTurn(data.turns[i], i);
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
      tags: tags.map((t) => t.trim()).filter(Boolean),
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
  const at = `第 ${index + 1} 个回合`;
  if (!turn || typeof turn !== 'object' || Array.isArray(turn)) {
    return { ok: false, reason: `${at}必须是对象` };
  }
  if (!VALID_ROLES.includes(turn.role)) {
    return { ok: false, reason: `${at}的 role 只能是 user / assistant / system` };
  }
  if (typeof turn.content !== 'string') {
    return { ok: false, reason: `${at}缺少 content` };
  }
  if (turn.thinking != null && typeof turn.thinking !== 'string') {
    return { ok: false, reason: `${at}的 thinking 必须是字符串` };
  }
  if (turn.thinking != null && turn.role !== 'assistant') {
    return { ok: false, reason: `${at}的 thinking 只能出现在 assistant 回合` };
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
 * @returns {object} A record: { index, kind, title, content, turns,
 *                 systemPrompt, tags, raw, error }
 */
export function parseBlock(block, index = 0) {
  const raw = String(block == null ? '' : block).trim();

  const json = tryParseJson(raw);
  if (json.ok) {
    const list = Array.isArray(json.record) ? json.record : [json.record];
    return list.map((record, i) => ({
      index: index + i,
      kind: 'json',
      title: record.title,
      content: record.content,
      turns: record.turns,
      systemPrompt: record.systemPrompt,
      tags: record.tags,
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
      kind: 'text',
      title: '',
      content: '',
      turns,
      systemPrompt: '',
      tags: [],
      raw,
      error: jsonReason,
    }];
  }

  // No role prefix at all: the whole block is one body of text.
  return [{
    index,
    kind: 'text',
    title: '',
    content: raw,
    turns: [],
    systemPrompt: '',
    tags: [],
    raw,
    error: jsonReason,
  }];
}

/**
 * Parse a whole raw text into the list of records to import.
 *
 * @param {string} raw
 * @returns {object[]}
 */
export function parseBulkText(raw) {
  const blocks = splitIntoBlocks(raw);
  const records = [];
  for (let i = 0; i < blocks.length; i += 1) {
    records.push(...parseBlock(blocks[i], records.length));
  }
  return records;
}
