// js/services/tokenEstimate.js - Rough token counting for import previews
//
// The app never sees real token counts from a provider until a request is
// actually sent, but the import flow needs an EARLY estimate so the user
// can see whether a chunk will fit in the model's context window BEFORE
// spending money on an API call.
//
// The numbers follow the common rough rules of thumb:
//   - Chinese / Japanese / Korean:  1 character ~ 1.5 - 2 tokens
//   - English / latin words:        1 word      ~ 1 - 1.5 tokens
//
// We use the midpoint of each range (1.75 and 1.25) so the estimate is
// neither optimistic nor pessimistic. Everything here is a pure function
// with no DOM or DB dependency, which makes it trivially unit-testable.

// Weight multipliers.
const CJK_PER_CHAR = 1.75;      // "1 字 ≈ 1.5-2 token" -> midpoint
const WORD_PER_TOKEN = 1.25;    // "1 词 ≈ 1-1.5 token"  -> midpoint
const PUNCT_PER_CHAR = 0.3;     // leftover latin punctuation / symbols

// Matches CJK ideographs, kana, hangul, and full-width punctuation.
// These are the characters that cost roughly one token each.
// The `g` flag matters: `String.match()` on a non-global regex returns
// only the FIRST match, which would make the character count wrong.
const CJK_RE =
  /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF\uFF00-\uFFEF]/g;

// Matches a run of latin letters / digits (a "word").
const WORD_RE = /[A-Za-z0-9]+/g;

/**
 * Estimate the token count of a string.
 *
 * @param {string} text
 * @returns {number} Estimated tokens (never negative).
 */
export function estimateTokens(text) {
  if (text == null) return 0;
  const str = String(text);
  if (str.length === 0) return 0;

  // Count CJK characters first and blank them out so the latin word
  // scanner never sees them.
  const cjkMatches = str.match(CJK_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;

  const withoutCjk = str.replace(CJK_RE, ' ');

  // Count latin words.
  const words = withoutCjk.match(WORD_RE);
  const wordCount = words ? words.length : 0;

  // Everything left that is neither whitespace nor a latin word is
  // punctuation / symbols. We subtract the characters already counted
  // as words so we don't double-count.
  const wordChars = wordCount === 0 ? 0 : withoutCjk.replace(/[^A-Za-z0-9]/g, '').length;
  const punctCount = Math.max(
    0,
    withoutCjk.replace(/\s/g, '').length - wordChars
  );

  const total =
    cjkCount * CJK_PER_CHAR +
    wordCount * WORD_PER_TOKEN +
    punctCount * PUNCT_PER_CHAR;

  return Math.round(total);
}

/**
 * Estimate the token count of several strings at once.
 * @param {string[]} texts
 * @returns {number}
 */
export function estimateTokensAll(texts) {
  if (!Array.isArray(texts)) return 0;
  let total = 0;
  for (const t of texts) total += estimateTokens(t);
  return total;
}

/**
 * Format an estimated token count for display.
 *
 *   950      -> "950"
 *   1200     -> "1.2K"
 *   25000    -> "25K"
 *   1250000  -> "1.25M"
 *
 * The returned string is prefixed with "≈" so the UI never presents an
 * estimate as an exact number.
 *
 * @param {number} n
 * @returns {string}
 */
export function formatEstimate(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '≈0';
  if (num >= 1000000) {
    const millions = num / 1000000;
    const label = Number.isInteger(millions)
      ? String(millions)
      : millions.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return `≈${label}M`;
  }
  if (num >= 1000) {
    const thousands = num / 1000;
    const label = Number.isInteger(thousands)
      ? String(thousands)
      : thousands.toFixed(1).replace(/\.0$/, '');
    return `≈${label}K`;
  }
  return `≈${Math.round(num)}`;
}

/**
 * Format a token count with full separators (for places that need the
 * exact number, e.g. an error message about exceeding the limit).
 *
 * @param {number} n
 * @returns {string}
 */
export function formatTokensFull(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '0';
  return Math.round(num).toLocaleString('en-US');
}

/**
 * Count characters (the "字数" figure shown next to the token estimate).
 * Whitespace-only content still counts its characters; empty strings are 0.
 *
 * @param {string} text
 * @returns {number}
 */
export function countChars(text) {
  if (text == null) return 0;
  return String(text).length;
}

/**
 * Format the character count with thousands separators.
 * @param {number} n
 * @returns {string}
 */
export function formatChars(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '0';
  return Math.round(num).toLocaleString('en-US');
}
