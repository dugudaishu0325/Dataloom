import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const sw = fs.readFileSync('sw.js', 'utf8');
const list = [...sw.matchAll(/^\s*'\.\/([^']+)',$/gm)].map((m) => m[1]);

const walk = (dir) =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d) => {
    const rel = `${dir}/${d.name}`;
    if (d.isDirectory()) return walk(rel);
    return d.isFile() ? [rel] : [];
  });

const real = [...walk('css'), ...walk('js')].filter((f) => !f.endsWith('.map'));
const missingInSw = real.filter((f) => !list.includes(f));
const missingOnDisk = list.filter((f) => !fs.existsSync(path.join(root, f)));

console.log(`sw entries: ${list.length}; real css/js files: ${real.length}`);
if (missingInSw.length) console.log('MISSING FROM sw.js:\n  ' + missingInSw.join('\n  '));
if (missingOnDisk.length) console.log('IN sw.js BUT NOT ON DISK:\n  ' + missingOnDisk.join('\n  '));
if (!missingInSw.length && !missingOnDisk.length) console.log('CACHE_FILES in sync');
process.exitCode = missingInSw.length || missingOnDisk.length ? 1 : 0;
