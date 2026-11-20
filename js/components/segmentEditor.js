// js/components/segmentEditor.js - Pure text-splitting helpers
//
// Pure functions only: no DOM, no rendering. They take raw text (or the
// contents of an uploaded .json file) and return arrays of strings.
//
// Currently consumed by:
//   - js/pages/dataCreate.js  → splitJsonFile() for .json upload parsing
//   - tests/segmentSplit.test.mjs
//
// Any UI on top of these helpers belongs to the caller.

/**
 * Split a text into its lines.
 * @param {string} text
 * @returns {string[]}
 */
export function splitLines(text) {
  return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
}

/**
 * Split `text` at a given 0-based line index.
 *
 * The line at `lineIndex` becomes the FIRST line of the second half.
 * Returns null when the index is out of range (i.e. nothing to split).
 *
 * @param {string} text
 * @param {number} lineIndex
 * @returns {{head:string, tail:string}|null}
 */
export function splitTextAtLine(text, lineIndex) {
  const lines = splitLines(text);
  if (!Number.isInteger(lineIndex)) return null;
  if (lineIndex <= 0 || lineIndex >= lines.length) return null;
  return {
    head: lines.slice(0, lineIndex).join('\n'),
    tail: lines.slice(lineIndex).join('\n'),
  };
}

/**
 * Merge two adjacent segments' texts.
 * @param {string} a
 * @param {string} b
 * @returns {string}
 */
export function mergeTexts(a, b) {
  const left = String(a == null ? '' : a);
  const right = String(b == null ? '' : b);
  if (!left) return right;
  if (!right) return left;
  return `${left}\n${right}`;
}

/**
 * Turn the contents of an uploaded `.json` file into a list of
 * pre-segment texts.
 *
 * The shape of the file decides the result:
 *   - an array            -> one pre-segment per element
 *   - an object with a    -> one pre-segment holding the whole object
 *     `conversations`       (a single ready-made conversation)
 *   - anything else       -> the object serialised back to plain text
 *
 * @param {string} raw  The file contents.
 * @returns {string[]} One text per pre-segment.
 */
export function splitJsonFile(raw) {
  const text = String(raw == null ? '' : raw);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    // Not valid JSON after all — treat it as plain text.
    return text.trim() ? [text] : [];
  }

  if (Array.isArray(parsed)) {
    const out = [];
    for (const item of parsed) {
      if (item == null) continue;
      const piece =
        typeof item === 'string' ? item : JSON.stringify(item, null, 2);
      if (piece && piece.trim()) out.push(piece);
    }
    return out;
  }

  if (parsed && typeof parsed === 'object') {
    // A ready-made conversation record is imported as one segment.
    if (Array.isArray(parsed.conversations)) {
      return [JSON.stringify(parsed, null, 2)];
    }
    // An object whose values are themselves conversation-shaped arrays
    // (e.g. { "chat1": [ ... ], "chat2": [ ... ] }) becomes one segment
    // per key.
    const keys = Object.keys(parsed);
    if (keys.length > 1 && keys.every((k) => Array.isArray(parsed[k]))) {
      return keys.map((k) => JSON.stringify(parsed[k], null, 2));
    }
    return [JSON.stringify(parsed, null, 2)];
  }

  return text.trim() ? [text] : [];
}

/**
 * Split a text into chunks on blank lines. Used by the "split on blank
 * lines" convenience button.
 * @param {string} text
 * @returns {string[]}
 */
export function splitOnBlankLines(text) {
  const lines = splitLines(text);
  const out = [];
  let current = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (current.length > 0) {
        out.push(current.join('\n'));
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) out.push(current.join('\n'));
  return out;
}

