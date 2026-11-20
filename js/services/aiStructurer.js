// js/services/aiStructurer.js - Prompt construction + response mapping
//
// Turns a raw chunk of text into a DataLoom-shaped record using an AI
// model. The output shape mirrors exactly what `normalizeConversation()`
// in services/db.js expects, so the result can be written straight to the
// DB with no further massaging:
//
//   {
//     title: string,
//     tags: string[],                 // tag NAMES (not ids)
//     systemPrompt: string,
//     conversations: [ { role, content, thinking } ]
//   }
//
// Everything here is pure: prompt building in, response parsing out.
// The actual network call lives in services/api.js.

import { callApiForJson } from './api.js';

/* ============================================================
   Prompts
   ============================================================ */

// Rough overhead of the system prompt + wrapper text, in tokens. Used
// for the context-window guard so the estimate reflects what we will
// actually send, not just the user's text.
export const PROMPT_OVERHEAD_TOKENS = 600;

const SINGLE_SYSTEM_PROMPT = `You are a data structuring assistant for a fine-tuning dataset called DataLoom.

Your job: read ONE raw text chunk and convert it into a structured training record.

Return ONLY a JSON object, no prose, no markdown fences, matching exactly this shape:

{
  "title": "short descriptive title, max 60 chars",
  "tags": ["tag name 1", "tag name 2"],
  "systemPrompt": "the system prompt / persona / instruction that governs this exchange, or empty string",
  "conversations": [
    { "role": "user | assistant | system", "content": "the message text", "thinking": "" }
  ]
}

Rules:
- "conversations" preserves the order of the dialogue. Split it into turns at each speaker change.
- "role" is one of "user", "assistant", "system".
- "thinking" holds the assistant's internal reasoning / monologue if the source contains one. Use "" when there is none. Only assistant turns may have thinking.
- "systemPrompt" holds a governing instruction or persona. If the source has none, use "". You may ALSO include a "system" turn in "conversations" if the source states a system instruction mid-stream.
- "tags" are 1-4 short topical labels. Use the tag names that best describe the content. Use simple lowercase or Capitalized single words / short phrases.
- Never invent content that is not in the source. Keep the original wording of the messages as literally as possible.
- Output raw JSON only.`;

/**
 * Build the prompt for structuring a single chunk.
 *
 * @param {string} text  The raw chunk.
 * @param {string[]} [existingTags]  Tag names already in the user's library.
 *   Sent as a reuse-first allow-list so the model prefers existing names
 *   over inventing new ones. Matching back to tag ids stays client-side
 *   (case-insensitive) in the caller — the model only returns names.
 * @returns {{system: string, user: string}}
 */
export function buildSinglePrompt(text, existingTags = []) {
  const names = Array.isArray(existingTags)
    ? existingTags
        .map((n) => String(n == null ? '' : n).trim())
        .filter(Boolean)
        .slice(0, 50)
    : [];
  const tagSection = names.length > 0
    ? '\n\nExisting tags in the user\'s library:\n' +
      names.map((n) => `- ${n}`).join('\n') +
      '\nReuse an existing tag name exactly (case-insensitive match counts as reuse) whenever one fits the content. Only invent a new tag when none of the existing tags fit. Still return 1-4 tags total.'
    : '';
  return {
    system: SINGLE_SYSTEM_PROMPT + tagSection,
    user:
      'Convert the following text chunk into one structured training record.\n\n' +
      '--- BEGIN CHUNK ---\n' +
      String(text || '') +
      '\n--- END CHUNK ---',
  };
}

/* ============================================================
   Response mapping
   ============================================================ */

const VALID_ROLES = new Set(['system', 'user', 'assistant']);

/**
 * Normalize one AI-returned record into the exact shape DataLoom stores.
 * Tolerant by design: a missing field becomes an empty value rather
 * than throwing, so a slightly-off model response still produces a
 * usable (if imperfect) card the user can fix by hand.
 *
 * @param {*} raw
 * @returns {{title:string, tags:string[], systemPrompt:string, conversations:Array}}
 */
export function normalizeStructuredRecord(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};

  const title = String(obj.title == null ? '' : obj.title).trim();
  const systemPrompt = String(obj.systemPrompt == null ? '' : obj.systemPrompt).trim();

  const tags = [];
  const rawTags = Array.isArray(obj.tags) ? obj.tags : [];
  for (const t of rawTags) {
    const name = String(t == null ? '' : t).trim();
    if (!name) continue;
    if (tags.some((x) => x.toLowerCase() === name.toLowerCase())) continue;
    tags.push(name);
  }

  const conversations = [];
  const rawTurns = Array.isArray(obj.conversations) ? obj.conversations : [];
  for (const turn of rawTurns) {
    if (!turn || typeof turn !== 'object') continue;
    const role = VALID_ROLES.has(turn.role) ? turn.role : 'user';
    const content = String(turn.content == null ? '' : turn.content);
    let thinking = role === 'assistant' ? String(turn.thinking == null ? '' : turn.thinking) : '';
    // Drop completely empty turns — they carry no information and would
    // show up as blank rows in the review card.
    if (!content.trim() && !thinking.trim()) continue;
    conversations.push({ role, content, thinking });
  }

  return { title, tags, systemPrompt, conversations };
}

/**
 * Normalize a single-record API response.
 *
 * @param {*} raw
 * @returns {object}
 */
export function normalizeSingleResult(raw) {
  return normalizeStructuredRecord(raw);
}

/* ============================================================
   High-level orchestration
   ============================================================ */

/**
 * Structure a single chunk of text.
 *
 * @param {object} api     API record.
 * @param {string} text
 * @param {object} [opts]  { signal, existingTags?: string[] }.
 *   existingTags is a reuse-first allow-list forwarded to the prompt;
 *   matching back to tag ids stays with the caller. Structured calls
 *   always force a non-streaming request regardless of api.stream.
 * @returns {Promise<object>} normalized record
 */
export async function structureSingle(api, text, opts = {}) {
  const existingTags = Array.isArray(opts.existingTags) ? opts.existingTags : [];
  const { existingTags: _dropped, ...callOpts } = opts || {};
  const raw = await callApiForJson(api, buildSinglePrompt(text, existingTags), { ...callOpts, stream: false });
  return normalizeSingleResult(raw);
}
