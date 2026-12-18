// js/services/aiReviser.js - Prompt construction + revision merging
//
// Turns the CURRENT DataLoom record (title / systemPrompt / turns) into an
// AI-revised draft plus an optional issues list, for the Detail page AI
// assistant. The output shape of the record part mirrors exactly what
// normalizeStructuredRecord() in aiStructurer.js produces, so a proposal
// merges back into state.record with no further massaging:
//
//   {
//     title, systemPrompt, conversations: [{ role, content, thinking }],
//     issues: [{ category, location, message, suggestion }]
//   }
//
// Everything here is pure: prompt building, response normalization and
// selective merging in, no DOM. The network call lives in services/api.js
// (callApiForJson), reached through reviseRecord() / checkRecord() below —
// same layering as aiStructurer.js's structureSingle().

import { normalizeStructuredRecord } from './aiStructurer.js';
import { callApiForJson } from './api.js';
import { t } from '../i18n.js';

/* ============================================================
   Check catalogue
   ============================================================ */

/**
 * Built-in preliminary-check items. `prompt` is the review instruction fed
 * to the model for that category; users can edit, enable/disable, add and
 * remove items in the Checks settings dialog (persisted in localStorage).
 */
export const DEFAULT_CHECKS = [
  {
    id: 'structure',
    label: 'Structure',
    enabled: true,
    prompt: 'Check the structure: a missing or empty title, a missing system prompt, turns crammed together that should be split at speaker changes, content placed in the wrong role or field, and thinking attached to non-assistant turns.',
  },
  {
    id: 'punctuation',
    label: 'Punctuation & formatting',
    enabled: true,
    prompt: 'Check punctuation and formatting: missing or doubled punctuation, inconsistent spacing around Chinese/English text, stray markup or JSON fragments left inside the prose, and uneven paragraph breaks.',
  },
  {
    id: 'wording',
    label: 'Wording & style',
    enabled: true,
    prompt: 'Check wording and style: awkward or unnatural phrasing, inconsistent tone or terms for the same thing, overly repetitive expressions, and words that do not match the established voice.',
  },
  {
    id: 'logic',
    label: 'Logic & coherence',
    enabled: true,
    prompt: 'Check logic and coherence: contradictions, broken cause-and-effect, references to things never introduced, abrupt topic jumps, and replies that do not answer the preceding turn.',
  },
  {
    id: 'completeness',
    label: 'Completeness',
    enabled: true,
    prompt: 'Check completeness: unfinished sentences or thoughts, missing context needed to understand a turn, and empty or placeholder turns that carry no information.',
  },
];

/**
 * Validate a stored/edited check list. Bad entries are dropped rather than
 * rendered as broken rows; ids are regenerated when missing/duplicated so
 * every row has a stable identifier. `enabled` defaults to true unless the
 * stored value is explicitly false.
 *
 * @param {*} raw
 * @returns {Array<{id:string,label:string,enabled:boolean,prompt:string}>}
 */
export function normalizeChecks(raw) {
  if (!Array.isArray(raw)) return DEFAULT_CHECKS.map((c) => ({ ...c }));
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label == null ? '' : item.label).trim();
    const prompt = String(item.prompt == null ? '' : item.prompt).trim();
    if (!label || !prompt) continue;
    let id = String(item.id == null ? '' : item.id).trim();
    if (!id || seen.has(id)) {
      let n = out.length + 1;
      while (seen.has(`custom-${n}`)) n += 1;
      id = `custom-${n}`;
    }
    seen.add(id);
    out.push({ id, label, enabled: item.enabled !== false, prompt });
  }
  return out;
}

/* ============================================================
   Prompts
   ============================================================ */

const OUTPUT_SHAPE = `Return ONLY a JSON object, no prose, no markdown fences, matching exactly this shape:

{
  "title": "the full revised title",
  "systemPrompt": "the full revised system prompt",
  "conversations": [
    { "role": "user | assistant | system", "content": "the message text", "thinking": "" }
  ],
  "issues": [
    { "category": "check category label", "location": "title | systemPrompt | turn:<index>", "message": "what is wrong", "suggestion": "how to fix it" }
  ]
}`;

const REVISE_RULES = `Rules:
- Return the COMPLETE revised record, not a diff: every field and every turn, with your changes applied. Parts the user did not ask to change must come back word-for-word unchanged.
- Only fill in a missing title or system prompt when the content clearly implies one; never invent facts, names or backstory that are not in the record.
- If turns are crammed together or content sits in the wrong turn/role, split or move it to where it belongs, preserving the original wording as literally as possible.
- "thinking" holds the assistant's internal reasoning if any; use "" when there is none. Only assistant turns may have thinking.
- Preserve the original language of each part unless the user explicitly asks to change it.
- "issues" lists only the notable problems you actually fixed (empty array when nothing was notably wrong).`;

const REVISE_SYSTEM_PROMPT = `You are a revision assistant for a fine-tuning dataset called DataLoom.
You receive one existing record and the user's instruction for fixing it: completing missing parts, repairing structure, or polishing wording and style.

${OUTPUT_SHAPE}

${REVISE_RULES}`;

const CHECK_SYSTEM_PROMPT = `You are a pre-flight checker for a fine-tuning dataset called DataLoom.
You receive one existing record and a set of check categories. Review the record against every enabled category, then produce a complete revised draft with the problems fixed.

${OUTPUT_SHAPE}

${REVISE_RULES}
- In "issues", report every real problem you found: one entry per problem, "category" set to the check category it belongs to, "location" set to "title", "systemPrompt", or "turn:<index>" (zero-based) pointing at the offending part, "message" describing the problem, and "suggestion" describing the fix you applied in the draft.
- Do not invent problems to fill the list; an empty "issues" array is correct for a clean record.`;

/**
 * Serialize the editable slice of a record for the prompt. Tags, folder,
 * star rating and trained status are deliberately excluded: the assistant
 * never touches manual metadata.
 *
 * @param {object} record
 * @returns {{title:string, systemPrompt:string, conversations:Array}}
 */
export function serializeRecord(record) {
  const normalized = normalizeStructuredRecord(record || {});
  return {
    title: normalized.title,
    systemPrompt: normalized.systemPrompt,
    conversations: normalized.conversations,
  };
}

function recordBlock(record) {
  return (
    '--- CURRENT RECORD ---\n' +
    JSON.stringify(serializeRecord(record), null, 2) +
    '\n--- END CURRENT RECORD ---'
  );
}

/**
 * Build the free-form revision prompt (user types what they want fixed).
 *
 * @param {object} opts
 * @param {object} opts.record       Current record.
 * @param {string} opts.instruction  What the user wants changed.
 * @returns {{system:string, user:string}}
 */
export function buildRevisePrompt({ record, instruction } = {}) {
  const request = String(instruction == null ? '' : instruction).trim();
  return {
    system: REVISE_SYSTEM_PROMPT,
    user:
      (request ? `User request: ${request}\n\n` : '') +
      'Revise the following record as requested and return the complete revised record as JSON.\n\n' +
      recordBlock(record),
  };
}

/**
 * Build the preliminary-check prompt. Only enabled checks with a prompt are
 * included; with none enabled the model still returns a clean draft.
 *
 * @param {object} opts
 * @param {object} opts.record  Current record.
 * @param {Array}  opts.checks  Normalized check catalogue.
 * @returns {{system:string, user:string}}
 */
export function buildCheckPrompt({ record, checks } = {}) {
  const enabled = normalizeChecks(checks).filter((c) => c.enabled);
  const criteria = enabled.length > 0
    ? enabled.map((c) => `- [${c.label}] ${c.prompt}`).join('\n')
    : '- (no categories enabled — still return the record unchanged with an empty issues list)';
  return {
    system: CHECK_SYSTEM_PROMPT,
    user:
      'Check the following record against these categories:\n' +
      criteria +
      '\n\nReport the problems you find in "issues" and fix them in the returned draft.\n\n' +
      recordBlock(record),
  };
}

/* ============================================================
   Response normalization
   ============================================================ */

const VALID_ROLES = new Set(['system', 'user', 'assistant']);

function cloneTurn(turn) {
  const role = turn && VALID_ROLES.has(turn.role) ? turn.role : 'user';
  return {
    role,
    content: String(turn && turn.content != null ? turn.content : ''),
    thinking: role === 'assistant' ? String(turn && turn.thinking != null ? turn.thinking : '') : '',
  };
}

/**
 * Normalize one AI reply into a proposal: the record slice already cleaned
 * by normalizeStructuredRecord(), plus the raw issues array passed through
 * normalizeIssues().
 *
 * @param {*} raw
 * @returns {{title:string, systemPrompt:string, conversations:Array, issues:Array}}
 */
export function normalizeRevision(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rec = normalizeStructuredRecord(obj);
  return {
    title: rec.title,
    systemPrompt: rec.systemPrompt,
    conversations: rec.conversations,
    issues: normalizeIssues(obj.issues),
  };
}

/**
 * Normalize a model-reported issues list. Entries without either a message
 * or a suggestion are dropped; location is coerced to "title" /
 * "systemPrompt" / "turn:<n>" (anything else becomes ""); duplicates by
 * category+location+message+suggestion are removed.
 *
 * @param {*} raw  Array of issue-ish objects (or anything else).
 * @returns {Array<{category:string, location:string, message:string, suggestion:string}>}
 */
export function normalizeIssues(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const category = String(item.category == null ? '' : item.category).trim() || 'General';
    const message = String(item.message == null ? '' : item.message).trim();
    const suggestion = String(item.suggestion == null ? '' : item.suggestion).trim();
    if (!message && !suggestion) continue;
    let location = String(item.location == null ? '' : item.location).trim();
    if (location !== 'title' && location !== 'systemPrompt') {
      const match = location.match(/^turn:(\d+)$/);
      location = match ? `turn:${Number(match[1])}` : '';
    }
    const key = `${category}\n${location}\n${message}\n${suggestion}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ category, location, message, suggestion });
  }
  return out;
}

/* ============================================================
   Preview + selective merge
   ============================================================ */

function turnsEqual(a, b) {
  return a.role === b.role && a.content === b.content && a.thinking === b.thinking;
}

/**
 * Diff a proposal against the original into checkbox-ready entries.
 * Only changes produce entries: title/systemPrompt when their text differs,
 * a turn when it changed, is new (beyond the original length) or removed
 * (beyond the proposal length).
 *
 * @param {object} original  Current record slice.
 * @param {object} proposal  Normalized revision.
 * @returns {Array<{key:string, kind:string, index:number, status:string, label:string, before:object|null, after:object|null}>}
 */
export function buildRevisionPreview(original, proposal) {
  const orig = serializeRecord(original);
  const prop = serializeRecord(proposal);
  const entries = [];

  if (prop.title !== orig.title) {
    entries.push({
      key: 'title', kind: 'field', index: -1, status: 'changed', label: t('common.title'),
      before: { text: orig.title }, after: { text: prop.title },
    });
  }
  if (prop.systemPrompt !== orig.systemPrompt) {
    entries.push({
      key: 'systemPrompt', kind: 'field', index: -1, status: 'changed', label: t('detailPage.systemPromptLabel'),
      before: { text: orig.systemPrompt }, after: { text: prop.systemPrompt },
    });
  }

  const max = Math.max(orig.conversations.length, prop.conversations.length);
  for (let i = 0; i < max; i += 1) {
    const before = orig.conversations[i] || null;
    const after = prop.conversations[i] || null;
    if (before && after) {
      if (!turnsEqual(before, after)) {
        entries.push({
          key: `turn:${i}`, kind: 'turn', index: i, status: 'changed',
          label: t('aiAssistant.turnLabel', { n: i + 1 }), before, after,
        });
      }
    } else if (after) {
      entries.push({
        key: `turn:${i}`, kind: 'turn', index: i, status: 'new',
        label: t('aiAssistant.turnLabel', { n: i + 1 }), before: null, after,
      });
    } else if (before) {
      entries.push({
        key: `turn:${i}`, kind: 'removed', index: i, status: 'removed',
        label: t('aiAssistant.turnLabel', { n: i + 1 }), before, after: null,
      });
    }
  }
  return entries;
}

function selectionAllows(selection, key) {
  if (!selection || typeof selection !== 'object') return false;
  if (Array.isArray(selection)) return selection.includes(key);
  if (selection instanceof Set) return selection.has(key);
  return selection[key] === true;
}

/**
 * Merge a proposal back into the original, honoring per-item selection.
 * Title/systemPrompt swap only when selected; a selected proposed turn
 * replaces the same-index original turn, an unselected one keeps the
 * original (new turns beyond the original length only appear when
 * selected); original turns beyond the proposal length are dropped only
 * when their removal is selected. Unselected/missing keys keep the
 * original, so a partial selection is always safe.
 *
 * @param {object} original   Current record slice.
 * @param {object} proposal   Normalized revision.
 * @param {object|Array|Set} [selection]  Selected preview keys ("title",
 *   "systemPrompt", "turn:<index>").
 * @returns {{title:string, systemPrompt:string, conversations:Array}}
 */
export function mergeRevision(original, proposal, selection) {
  const orig = serializeRecord(original);
  const prop = serializeRecord(proposal);

  const conversations = [];
  for (let i = 0; i < prop.conversations.length; i += 1) {
    if (selectionAllows(selection, `turn:${i}`)) {
      conversations.push(cloneTurn(prop.conversations[i]));
    } else if (orig.conversations[i]) {
      conversations.push(cloneTurn(orig.conversations[i]));
    }
    // Unselected new turn (no original at this index): dropped.
  }
  for (let i = prop.conversations.length; i < orig.conversations.length; i += 1) {
    if (!selectionAllows(selection, `turn:${i}`)) {
      conversations.push(cloneTurn(orig.conversations[i]));
    }
    // Selected removal: dropped.
  }

  return {
    title: selectionAllows(selection, 'title') ? prop.title : orig.title,
    systemPrompt: selectionAllows(selection, 'systemPrompt') ? prop.systemPrompt : orig.systemPrompt,
    conversations,
  };
}

/* ============================================================
   High-level orchestration
   ============================================================ */

/**
 * Revise a record from the user's free-form instruction.
 *
 * @param {object} api     API record.
 * @param {object} record  Current record.
 * @param {string} instruction
 * @param {object} [opts]  { signal }
 * @returns {Promise<object>} normalized proposal (with issues)
 */
export async function reviseRecord(api, record, instruction, opts = {}) {
  const raw = await callApiForJson(api, buildRevisePrompt({ record, instruction }), { ...opts, stream: false });
  return normalizeRevision(raw);
}

/**
 * Preliminary-check a record against the enabled check catalogue.
 *
 * @param {object} api     API record.
 * @param {object} record  Current record.
 * @param {Array}  checks  Normalized check catalogue.
 * @param {object} [opts]  { signal }
 * @returns {Promise<object>} normalized proposal (with issues)
 */
export async function checkRecord(api, record, checks, opts = {}) {
  const raw = await callApiForJson(api, buildCheckPrompt({ record, checks }), { ...opts, stream: false });
  return normalizeRevision(raw);
}
