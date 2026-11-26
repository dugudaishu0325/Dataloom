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

const files = [
  'css/variables.css', 'css/base.css', 'css/components.css',
  'css/pages/dataList.css', 'css/pages/detail.css', 'css/pages/create.css', 'css/pages/settings.css',
  'css/features/filter.css', 'css/features/export-dialog.css',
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
process.exitCode = bad ? 1 : 0;
