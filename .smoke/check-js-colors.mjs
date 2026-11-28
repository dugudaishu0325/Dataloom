// Bare-hex guard for the JS layer.
//
// Every user-visible colour must live in exactly one place: the CSS token
// system (css/variables.css) or the JS palette module
// (js/services/palette.js). A literal hex string baked into a component
// is a colour that escaped both systems and will not follow a theme change.
//
// js/services/palette.js is the single exempt file — it IS the palette
// source of truth.
//
// Note: HTML numeric entities such as `&#8250;` (a chevron glyph) are NOT
// colours and are ignored. Only hex literals that are plausible colours
// are reported, i.e. #RGB, #RRGGBB or #RRGGBBAA.

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
// Compare with forward slashes on every platform so the exempt list below
// stays platform-independent.
const EXEMPT = new Set(['js/services/palette.js']);

// Strip comments so hex codes mentioned in prose are not flagged.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

// Matches #RGB / #RRGGBB / #RRGGBBAA but not HTML entities (&#8250;) and
// not CSS/HTML id selectors (#fab-add).
const HEX_RE = /(^|[^\w&#])#([0-9a-fA-F]{3,8})(?![0-9a-zA-Z-])/g;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const files = walk(path.join(root, 'js')).sort();
const violations = [];

for (const file of files) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  if (EXEMPT.has(rel)) continue;
  const lines = stripComments(fs.readFileSync(file, 'utf8')).split(/\r?\n/);
  lines.forEach((line, idx) => {
    HEX_RE.lastIndex = 0;
    let m;
    while ((m = HEX_RE.exec(line)) !== null) {
      violations.push(`${rel}:${idx + 1}: bare hex color #${m[2]} -> ${line.trim()}`);
    }
  });
}

if (violations.length) {
  console.log('BARE HEX VIOLATIONS:');
  for (const v of violations) console.log(' -', v);
  console.log(`\n${violations.length} bare hex color(s) — import them from js/services/palette.js instead.`);
  process.exitCode = 1;
} else {
  console.log(`js palette guard OK (${files.length} files scanned)`);
}
