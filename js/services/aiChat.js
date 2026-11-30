// js/services/aiChat.js - Prompt construction for the fullscreen-editor AI chat
//
// Unlike aiStructurer.js (which asks for a strict JSON record), this module
// builds free-text rewrite requests. Everything here is pure: prompt building
// and response normalization in, no DOM or network access. The call itself
// lives in services/api.js.

/** System instruction shared by every rewrite request. */
export const CHAT_SYSTEM_PROMPT = `You are a writing assistant inside DataLoom's fullscreen text editor.
The user is editing a piece of text and gives you short rewrite requests in Chinese or English.
Apply the latest request to the current text, taking earlier turns into account when the user refers back to them.
Return ONLY the rewritten text as plain text: no explanations, no headings, no markdown fences, no surrounding quotes.
Preserve the original language unless the user explicitly asks to change it.`;

/**
 * Built-in quick actions. `instruction` is what gets placed in the composer
 * when the chip is clicked; labels stay short so the chips fit the bar.
 */
export const DEFAULT_QUICK_ACTIONS = [
  { id: 'concise', label: 'More concise', instruction: 'Rewrite the text more concisely, keeping the original meaning and the key details.' },
  { id: 'vivid', label: 'More vivid', instruction: 'Make the text more vivid by adding concrete sensory detail, without inventing key facts.' },
  { id: 'polish', label: 'Polish it', instruction: 'Polish the text so it reads more naturally, keeping the original tone and roughly the same length.' },
  { id: 'expand', label: 'Expand', instruction: 'Expand the text while preserving its meaning, adding plausible detail and transitions.' },
];

/**
 * Validate a stored/edited quick-action list. Bad entries are dropped rather
 * than rendered as empty chips; ids are regenerated when missing so every
 * chip has a stable data attribute for event delegation.
 *
 * @param {*} raw
 * @returns {Array<{id:string,label:string,instruction:string}>}
 */
export function normalizeQuickActions(raw) {
  if (!Array.isArray(raw)) return DEFAULT_QUICK_ACTIONS.map((a) => ({ ...a }));
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label == null ? '' : item.label).trim();
    const instruction = String(item.instruction == null ? '' : item.instruction).trim();
    if (!label || !instruction) continue;
    let id = String(item.id == null ? '' : item.id).trim();
    if (!id || seen.has(id)) {
      let n = out.length + 1;
      while (seen.has(`custom-${n}`)) n += 1;
      id = `custom-${n}`;
    }
    seen.add(id);
    out.push({ id, label, instruction });
  }
  return out;
}

/**
 * Build a rewrite prompt. History is returned as a role/content array so the
 * API layer can send native multi-turn messages on every provider; the last
 * user turn carries the current instruction plus the current editor body
 * (omitted entirely when the body is empty).
 *
 * @param {object} opts
 * @param {string} opts.instruction  What the user wants changed.
 * @param {string} [opts.body]      Current fullscreen-editor text.
 * @param {Array<{role:string,text:string}>} [opts.history]
 * @returns {{system:string, user:string, messages:Array<{role:string,content:string}>}}
 */
export function buildRewritePrompt({ instruction, body = '', history = [] } = {}) {
  const request = String(instruction == null ? '' : instruction).trim();
  const turns = [];
  const historyTurns = Array.isArray(history) ? history : [];
  for (const turn of historyTurns) {
    if (!turn || typeof turn !== 'object') continue;
    const role = turn.role === 'assistant' || turn.role === 'user' ? turn.role : null;
    const text = String(turn.text == null ? '' : turn.text).trim();
    if (!role || !text) continue;
    turns.push({ role, content: text });
  }

  const currentText = String(body == null ? '' : body);
  const user = request
    ? currentText.trim()
      ? `${request}\n\n--- CURRENT TEXT ---\n${currentText}\n--- END CURRENT TEXT ---`
      : request
    : 'Please rewrite the text.';

  turns.push({ role: 'user', content: user });
  return { system: CHAT_SYSTEM_PROMPT, user, messages: turns };
}

/**
 * Normalize a model reply into insertable text. A reply that is entirely
 * wrapped in a markdown fence is unwrapped (models often ignore the "no
 * fences" instruction); inner fences are left alone as literal content.
 *
 * @param {*} text
 * @returns {string}
 */
export function normalizeRewriteText(text) {
  if (text == null) return '';
  let out = String(text).trim();
  const match = out.match(/^```(?:[A-Za-z]*)\s*\n([\s\S]*?)\n```$/);
  if (match) out = match[1].trim();
  return out;
}
