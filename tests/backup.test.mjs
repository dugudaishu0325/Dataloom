// tests/backup.test.mjs
// Tests for the pure helpers in js/services/backup.js (backup file format,
// merge planning and context-limit merging). The IndexedDB restore paths
// are exercised in the browser.
// Run with: node tests/backup.test.mjs

import {
  backupFilename,
  validateBackup,
  buildMergePlan,
  mergeContextLimits,
  serializeBackup,
  BACKUP_FORMAT,
  BACKUP_VERSION,
} from '../js/services/backup.js';

let passed = 0;
let failed = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL ${name}\n       expected: ${JSON.stringify(expected)}\n       actual:   ${JSON.stringify(actual)}`);
  }
}

function checkTrue(name, cond) {
  check(name, !!cond, true);
}

/* ---------------- backupFilename ---------------- */

console.log('\nbackupFilename');
check('pads every component',
  backupFilename(new Date(2026, 0, 5, 7, 8, 9)),
  'DataLoom_Backup_20260105_070809.dataloom');
check('uses local components',
  backupFilename(new Date(2026, 11, 12, 23, 59, 1)),
  'DataLoom_Backup_20261212_235901.dataloom');

/* ---------------- validateBackup ---------------- */

console.log('\nvalidateBackup');

const goodPayload = {
  format: BACKUP_FORMAT,
  version: BACKUP_VERSION,
  appVersion: 'v1.4.3',
  exportedAt: '2026-12-12T03:31:00.000Z',
  data: {
    folders: [{ id: 1, name: 'A', parentId: null }],
    conversations: [{ id: 1, title: 'x', tags: [1], folderId: 1 }],
    tags: [{ id: 1, name: 't', color: '#fff' }],
    apis: [],
    appSettings: { primaryApiId: null, secondaryApiId: null, contextLimits: null },
  },
};

const good = validateBackup(goodPayload);
checkTrue('accepts a valid payload', good.ok);
check('meta counts', good.meta && {
  folderCount: good.meta.folderCount,
  dataCount: good.meta.dataCount,
  tagCount: good.meta.tagCount,
  apiCount: good.meta.apiCount,
}, { folderCount: 1, dataCount: 1, tagCount: 1, apiCount: 0 });

checkTrue('accepts a JSON string', validateBackup(serializeBackup(goodPayload)).ok);
checkTrue('rejects corrupt JSON', !validateBackup('{ not json').ok);
checkTrue('rejects wrong format', !validateBackup({ ...goodPayload, format: 'other' }).ok);
checkTrue('rejects future version', !validateBackup({ ...goodPayload, version: BACKUP_VERSION + 1 }).ok);
checkTrue('rejects bad version', !validateBackup({ ...goodPayload, version: 0 }).ok);
checkTrue('rejects missing data', !validateBackup({ ...goodPayload, data: null }).ok);
checkTrue('rejects missing conversations array',
  !validateBackup({ ...goodPayload, data: { ...goodPayload.data, conversations: undefined } }).ok);
checkTrue('rejects arrays at the root', !validateBackup([1, 2]).ok);

/* ---------------- buildMergePlan ---------------- */

console.log('\nbuildMergePlan');

const existing = {
  folders: [
    { id: 10, name: 'Project A', parentId: null },
    { id: 11, name: 'Project A (2)', parentId: null },
  ],
  conversations: [
    { id: 100, title: 'Notes', folderId: 10 },
  ],
  tags: [{ id: 5, name: 'Roleplay' }],
};

const mergePayload = {
  format: BACKUP_FORMAT,
  version: 1,
  data: {
    folders: [
      { id: 1, name: 'Project A', parentId: null },
      { id: 2, name: 'Project A', parentId: null },
      { id: 3, name: 'Sub', parentId: 1 },
    ],
    conversations: [
      { id: 50, title: 'Notes', folderId: 1 },   // folder renamed -> no collision with local Project A / Notes
      { id: 51, title: 'Fresh', folderId: 1 },
      { id: 53, title: 'Fresh', folderId: 1 },   // duplicate inside the import -> renamed
      { id: 52, title: 'Notes', folderId: 2 },   // different folder -> no collision
    ],
    tags: [
      { id: 7, name: 'roleplay' },               // case-insensitive reuse of id 5
      { id: 8, name: 'New Tag' },
    ],
  },
};

const plan = buildMergePlan(mergePayload, existing);
check('first Project A becomes (3)', plan.folders.get(1).name, 'Project A (3)');
check('second Project A becomes (4)', plan.folders.get(2).name, 'Project A (4)');
check('subfolder keeps its name', plan.folders.get(3).name, 'Sub');
check('subfolder parent points at backup folder 1', plan.folders.get(3).parentId, 1);
check('tag reused case-insensitively', plan.tags.get(7), 5);
check('new tag creates', plan.tags.get(8), null);
check('data in renamed folder keeps title', plan.conversations.get(50).title, 'Notes');
check('non-conflicting data untouched', plan.conversations.get(51).title, 'Fresh');
check('duplicate title inside the import renamed', plan.conversations.get(53).title, 'Fresh (2)');
check('same title in another folder untouched', plan.conversations.get(52).title, 'Notes');
check('counts', plan.counts, {
  folders: 3, renamedFolders: 2, data: 4, renamedData: 1, newTags: 1, reusedTags: 1,
});

// Unfiled data: no folder involved, so a same-title conflict renames.
const collidePlan = buildMergePlan(
  { data: {
    folders: [],
    conversations: [{ id: 50, title: 'Notes', folderId: null }],
    tags: [],
  } },
  {
    folders: [],
    conversations: [{ id: 100, title: 'Notes', folderId: null }],
    tags: [],
  },
);
check('same folder (unfiled) + same title renamed', collidePlan.conversations.get(50).title, 'Notes (2)');

const emptyPlan = buildMergePlan(mergePayload, { folders: [], conversations: [], tags: [] });
check('empty library keeps first names', emptyPlan.folders.get(1).name, 'Project A');
check('empty library only duplicate folder renamed', emptyPlan.counts.renamedFolders, 1);
check('empty library renames duplicate titles within the import', emptyPlan.counts.renamedData, 1);

/* ---------------- mergeContextLimits ---------------- */

console.log('\nmergeContextLimits');
const merged = mergeContextLimits(
  [{ id: 'g1', limit: 100000, note: '', models: ['a'] }],
  [
    { id: 'b1', limit: 100000, note: 'x', models: ['b', 'a'] },
    { id: 'b2', limit: 200000, note: 'y', models: ['c'] },
  ],
);
check('same limit groups combined', merged.find((g) => g.limit === 100000).models, ['a', 'b']);
checkTrue('new limit group added', merged.some((g) => g.limit === 200000 && g.models.includes('c')));
check('bad backup groups ignored',
  mergeContextLimits([{ id: 'g1', limit: 1000, models: [] }], [{ limit: -5, models: ['x'] }]).length, 1);

/* ---------------- summary ---------------- */

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
