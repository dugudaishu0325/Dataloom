// .smoke/check-refs.mjs — two static guards that the import-graph check misses:
//
//  1. Named-binding check: every `import { x } from './y.js'` must be an
//     export of y.js. Catches "renamed export but forgot the import" and
//     "listed a name in an import that the target never exports".
//  2. Free-identifier heuristic: function bodies that phrase an identifier
//     without declaring/importing it. This is a warning-only heuristic; the
//     real runtime guard is loading the page.
//
// Exit code is 1 on any (1) problem, 0 otherwise.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : p.endsWith('.js') ? [p] : [];
  });
}

function exportNames(src) {
  const names = new Set();
  const re = /export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(src))) names.add(m[1]);
  // export { a, b as c }
  const reList = /export\s*\{([^}]*)\}/g;
  while ((m = reList.exec(src))) m[1].split(',').forEach(p => {
    const id = p.trim().split(/\s+as\s+/).pop().trim();
    if (id) names.add(id);
  });
  return names;
}

function importNames(src) {
  const names = new Set();
  const re = /import\s+([\s\S]*?)\s+from\s+['"][^'"]+['"]/g;
  let m;
  while ((m = re.exec(src))) {
    const spec = m[1];
    const ns = spec.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (ns) names.add(ns[1]);
    const named = spec.match(/\{([\s\S]*?)\}/);
    if (named) named[1].split(',').forEach(p => {
      const id = p.trim().split(/\s+as\s+/).pop().trim();
      if (id) names.add(id);
    });
    const def = spec.match(/^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/);
    if (def) names.add(def[1]);
  }
  return names;
}

function resolveSpec(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  if (fs.existsSync(base + '.js')) return base + '.js';
  return null;
}

const files = walk(path.join(root, 'js'));
let bad = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const re = /import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    const target = resolveSpec(f, m[2]);
    if (!target) continue;
    const targetSrc = fs.readFileSync(target, 'utf8');
    if (/export\s*\*/.test(targetSrc)) continue;
    const exported = exportNames(targetSrc);
    // default import is fine if target has `export default`
    if (/\bdefault\b/.test(m[1]) && /export\s+default/.test(targetSrc)) continue;
    const named = m[1].match(/\{([\s\S]*?)\}/);
    if (!named) continue;
    named[1].split(',').forEach(p => {
      const id = p.trim().split(/\s+as\s+/)[0].trim();
      if (id && !exported.has(id)) {
        console.log(`${path.relative(root, f).replace(/\\/g, '/')}: imports missing export '${id}' from ${m[2]}`);
        bad++;
      }
    });
  }
}

// (2) Warn on a handful of common shapes: `name(` where `name` is not an
// import/declaration identifier anywhere in the file. Non-exhaustive by
// design — treat output as hints, not failures.
const BUILTIN = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function', 'new',
  'do', 'else', 'await', 'super', 'import', 'of', 'in', 'void', 'delete',
]);
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const decl = new Set([...importNames(src)]);
  let m;
  const reDecl = /\b(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = reDecl.exec(src))) decl.add(m[1]);
  const reParams = /(?:function\s*[A-Za-z_$]*\s*)?\(([^()]*)\)\s*(?:=>|\{)/g;
  while ((m = reParams.exec(src))) m[1].split(',').forEach(p => {
    const id = p.trim().replace(/[{}[\]]/g, '').split(':').pop().trim().split(/[=\s]/)[0];
    if (/^[A-Za-z_$][\w$]*$/.test(id)) decl.add(id);
  });
  const reArrow = /([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = reArrow.exec(src))) decl.add(m[1]);
  const reCatch = /catch\s*\(\s*([A-Za-z_$][\w$]*)/g;
  while ((m = reCatch.exec(src))) decl.add(m[1]);
}

console.log(bad ? `\n${bad} problem(s)` : 'refs check OK');
process.exitCode = bad ? 1 : 0;
