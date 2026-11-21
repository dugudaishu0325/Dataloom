// Static import-graph checker for the vanilla ES-module app.
// Verifies every relative import resolves to a file and every named
// import is actually exported. Parses only top-level `export` forms,
// which is all this codebase uses.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const problems = [];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const files = [...walk(path.join(root, 'js')), path.join(root, 'sw.js')].filter(fs.existsSync);

// Collect exports per file.
const exportCache = new Map();
function exportsOf(file) {
  if (exportCache.has(file)) return exportCache.get(file);
  const src = fs.readFileSync(file, 'utf8');
  const names = new Set();
  if (/\bexport\s+default\b/.test(src)) names.add('default');
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+\*?\s*([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const t = part.trim();
      if (!t) continue;
      const as = t.split(/\s+as\s+/);
      names.add((as[1] || as[0]).trim());
    }
  }
  exportCache.set(file, names);
  return names;
}

for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  // import ... from '...'  (also multi-line)
  const re = /import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  for (const m of src.matchAll(re)) {
    const clause = m[1].trim();
    const spec = m[2];
    if (!spec.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), spec);
    if (!fs.existsSync(target)) {
      problems.push(`${path.relative(root, file)}: cannot resolve '${spec}'`);
      continue;
    }
    const exported = exportsOf(target);
    // default import
    const defMatch = clause.match(/^([A-Za-z_$][\w$]*)\s*(,|$)/);
    if (defMatch && !defMatch[1].startsWith('{') && !defMatch[1].startsWith('*')) {
      if (!exported.has('default')) problems.push(`${path.relative(root, file)}: '${defMatch[1]}' default import but ${spec} has no default export`);
    }
    const brace = clause.match(/\{([\s\S]*?)\}/);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const t = part.trim();
        if (!t) continue;
        const name = t.split(/\s+as\s+/)[0].trim();
        if (!exported.has(name)) {
          problems.push(`${path.relative(root, file)}: imports '${name}' from '${spec}' which does not export it`);
        }
      }
    }
    const star = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (star) { /* namespace: fine */ }
  }
}

if (problems.length) {
  console.log('IMPORT PROBLEMS:');
  for (const p of problems) console.log(' -', p);
  process.exitCode = 1;
} else {
  console.log(`import graph OK (${files.length} files)`);
}
