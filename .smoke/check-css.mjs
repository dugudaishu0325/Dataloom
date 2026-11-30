import fs from 'node:fs';
import path from 'node:path';

// Every CSS file must have balanced /* */ comments and {} braces outside
// comments/strings — a cheap proxy for "no rule was cut in half".
function check(file) {
  const src = fs.readFileSync(file, 'utf8');
  let i = 0, depth = 0, inComment = false, underflow = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (inComment) {
      if (c === '*' && n === '/') { inComment = false; i += 2; continue; }
      i++; continue;
    }
    if (c === '/' && n === '*') { inComment = true; i += 2; continue; }
    if (c === '"' || c === "'") {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      i++; continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth < 0) underflow++; }
    i++;
  }
  return { depth, underflow, openComments: inComment };
}

// Strip comments and url(...) so palette sweeps only see real declarations.
function stripNoise(src) {
    return src
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/url\((?:[^()"']|"[^"]*"|'[^']*')*\)/gi, ' ');
}

// Duplicate-selector guard: the same selector declared twice under the
// same conditions is a patch-style smell (the later block silently
// overrides the earlier one). Two blocks that declare *disjoint* property
// sets are not duplicates — they are a base rule plus a focused variant —
// so only overlapping declarations count as a violation.
//
// The scan is context-aware: a rule inside `@media (max-width: 480px)`
// lives in a different cascade context than the same selector at the top
// level, and keyframe steps (`from` / `to` / `0%`) are not selectors at
// all.
function duplicateSelectors(file) {
  const src = stripNoise(fs.readFileSync(file, 'utf8'));
  const rules = [];

  // Walk the source tracking the enclosing at-rule preludes.
  function scan(text, context) {
    let i = 0;
    while (i < text.length) {
      const braceAt = text.indexOf('{', i);
      if (braceAt === -1) break;
      const prelude = text.slice(i, braceAt).trim();
      // Find the matching close brace.
      let depth = 1;
      let j = braceAt + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth++;
        else if (text[j] === '}') depth--;
        j++;
      }
      const body = text.slice(braceAt + 1, j - 1);

      if (prelude.startsWith('@')) {
        // @keyframes / @media / @supports — descend, but keyframe steps
        // are not style rules.
        i = j;
        if (!/^@(media|supports|layer|container|scope)/i.test(prelude)) continue;
        scan(body, context.concat(prelude.replace(/\s+/g, ' ')));
        continue;
      } else if (prelude) {
        const props = new Set(
          body.split(';')
            .map((d) => d.split(':')[0].trim().toLowerCase())
            .filter(Boolean)
        );
        if (props.size) rules.push({ selector: prelude, props, context });
      }
      i = j;
    }
  }
  scan(src, []);

  const byKey = new Map();
  for (const r of rules) {
    const key = `${r.context.join(' >> ')}||${r.selector}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(r);
  }

  const out = [];
  for (const [, group] of byKey) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const overlap = [...group[i].props].filter((p) => group[j].props.has(p));
        if (overlap.length) {
          const where = group[i].context.length ? ` in ${group[i].context.join(' >> ')}` : '';
          out.push(`${group[i].selector}${where} -> overlapping declarations: ${overlap.join(', ')}`);
        }
      }
    }
  }
  return out;
}

// Palette guard: outside css/variables.css the only colors are var() /
// color-mix() references and keywords. Raw hex / rgb() / rgba() / hsl()
// values mean a color escaped the token system. Bare numeric z-index is
// likewise forbidden (use --z-* tokens). Everything is reported with line
// numbers so fixes stay obvious. `variables.css` is the single source of
// truth and is exempt.
function paletteViolations(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const lines = stripNoise(raw).split(/\r?\n/);
  const out = [];
  lines.forEach((line, idx) => {
    // Raw color literals.
    if (/#[0-9a-fA-F]{3,8}\b/.test(line)) out.push(`${idx + 1}: raw hex color -> ${line.trim()}`);
    if (/\b(rgba?|hsla?)\s*\(/i.test(line)) out.push(`${idx + 1}: raw rgb()/rgba()/hsl() -> ${line.trim()}`);
    // Bare numeric z-index (calc(...) / var(...) are fine).
    const m = line.match(/z-index\s*:\s*([^;]+);?/i);
    if (m && /^-?\d+$/.test(m[1].trim())) out.push(`${idx + 1}: bare z-index -> ${line.trim()}`);
  });
  return out;
}

const files = [
  'css/variables.css', 'css/base.css', 'css/components.css',
  'css/pages/dataList.css', 'css/pages/detail.css', 'css/pages/create.css', 'css/pages/settings.css',
  'css/features/filter.css', 'css/features/export-dialog.css',
  'css/features/api-selector.css', 'css/features/api-detail-dialog.css',
  'css/features/ai-assist.css',
  'css/features/ai-chat-panel.css',
  'css/features/folder-card.css', 'css/features/folder-selector.css', 'css/features/folder-picker.css',
  'css/features/folder-tree.css', 'css/features/fab.css',
  'css/lock.css', 'css/pin.css', 'css/features/card-corner.css', 'css/edit-fab.css',
];
let bad = 0;
for (const f of files) {
  const r = check(f);
  const ok = r.depth === 0 && r.underflow === 0 && !r.openComments;
  if (!ok) bad++;
  console.log(`${ok ? 'OK ' : 'BAD'} ${f}${ok ? '' : ' -> ' + JSON.stringify(r)}`);
}

// Duplicate-selector sweep: report overlapping declarations per file.
let dupBad = 0;
for (const f of files) {
  const d = duplicateSelectors(f);
  if (d.length) {
    dupBad += d.length;
    console.log(`DUP ${f}`);
    d.forEach((msg) => console.log(`  ${msg}`));
  }
}
if (dupBad) {
  console.log(`\n${dupBad} duplicate selector declaration(s) — merge them.`);
}

// css/variables.css is the palette source of truth — skip the color sweep.
let paletteBad = 0;
for (const f of files) {
  if (path.basename(f) === 'variables.css') continue;
  const v = paletteViolations(f);
  if (v.length) {
    paletteBad += v.length;
    console.log(`PALETTE ${f}`);
    v.forEach((msg) => console.log(`  ${msg}`));
  }
}
if (paletteBad) {
  console.log(`\n${paletteBad} raw color / bare z-index violation(s) — use var(--token) instead.`);
}

process.exitCode = (bad || paletteBad || dupBad) ? 1 : 0;
