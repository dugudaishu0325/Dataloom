// js/services/backup.js - Full-database backup / restore (.dataloom files)
//
// A `.dataloom` file is plain, uncompressed JSON (easy for users to inspect
// or repair by hand). Shape:
//
//   {
//     "format": "dataloom-backup",
//     "version": 1,
//     "appVersion": "v1.4.3",
//     "exportedAt": "<ISO>",
//     "data": {
//       "folders": [...], "conversations": [...], "tags": [...],
//       "apis": [...], "appSettings": { primaryApiId, secondaryApiId, contextLimits }
//     }
//   }
//
// Exported data excludes trashed (soft-deleted) items and strips API keys.
// Restore has two modes:
//   - 'replace': wipe everything and restore the backup exactly. Implemented
//     as ONE IndexedDB transaction (db.replaceAllData), so a mid-import
//     failure aborts atomically and leaves the existing data untouched.
//   - 'merge':   keep existing data; rename folder / data conflicts with a
//     " (2)", " (3)", ... suffix and reuse tags by name.
//
// The pure helpers (validateBackup, backupFilename, buildMergePlan,
// mergeContextLimits) are covered by tests/backup.test.mjs.

import {
  getAllFolders,
  getAllConversations,
  getAllTags,
  getAllAPIs,
  getAppSettings,
  addTag,
  addFolder,
  addAPI,
  addConversationsBatch,
  updateAppSettings,
  getContextLimits,
  snapshotAllData,
  replaceAllData,
} from './db.js';
import { DEFAULT_CONTEXT_LIMITS } from './contextLimits.js';
import { t } from '../i18n.js';

export const BACKUP_FORMAT = 'dataloom-backup';
export const BACKUP_VERSION = 1;
export const BACKUP_EXTENSION = '.dataloom';
export const BACKUP_APP_VERSION = 'v1.4.3';

// Conversations are written in chunks so large backups don't block the
// UI thread for one long transaction and can report progress.
const RESTORE_CHUNK_SIZE = 50;

/* ============================================================
   Filename
   ============================================================ */

/**
 * Build the default backup filename from a local-time Date:
 *   DataLoom_Backup_YYYYMMDD_HHMMSS.dataloom
 */
export function backupFilename(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`
    + `_${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  return `DataLoom_Backup_${stamp}${BACKUP_EXTENSION}`;
}

/* ============================================================
   Export
   ============================================================ */

/** Keep only the fields a restore needs (drop deletedAt/deleteBatchId). */
function cleanFolder(f) {
  return {
    id: f.id,
    name: f.name || '',
    parentId: f.parentId == null ? null : f.parentId,
    order: typeof f.order === 'number' ? f.order : 0,
    color: f.color || '',
    createdAt: f.createdAt || null,
    locked: !!f.locked,
    pinned: !!f.pinned,
  };
}

function cleanConversation(c) {
  return {
    id: c.id,
    title: c.title || '',
    systemPrompt: c.systemPrompt || '',
    conversations: (c.conversations || []).map((t) => ({
      role: t.role || 'user',
      content: t.content || '',
      thinking: t.thinking || '',
    })),
    tags: Array.isArray(c.tags) ? c.tags.slice() : [],
    starRating: typeof c.starRating === 'number' ? c.starRating : 0,
    trained: !!c.trained,
    wordCount: c.wordCount || 0,
    folderId: c.folderId == null ? null : c.folderId,
    createdAt: c.createdAt || null,
    locked: !!c.locked,
    pinned: !!c.pinned,
    // Manual drag-sort position. Kept in backups so a restore preserves the
    // user's curated order instead of re-deriving it from createdAt.
    manualOrder: typeof c.manualOrder === 'number' ? c.manualOrder : null,
  };
}

function cleanTag(t) {
  return { id: t.id, name: t.name || '', color: t.color || '' };
}

/** API records are backed up WITHOUT their apiKey. */
function cleanApi(a) {
  const { apiKey, ...rest } = a || {};
  void apiKey;
  return { ...rest, apiKey: '' };
}

/**
 * Read every user-data store and build the backup payload object.
 * Trashed items are excluded; API keys are stripped.
 */
export async function buildBackupPayload({ now = new Date() } = {}) {
  const [folders, conversations, tags, apis, appSettings] = await Promise.all([
    getAllFolders(),               // active only by default
    getAllConversations(),          // active only by default
    getAllTags(),
    getAllAPIs(),
    getAppSettings(),
  ]);

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: BACKUP_APP_VERSION,
    exportedAt: now.toISOString(),
    data: {
      folders: folders.map(cleanFolder),
      conversations: conversations.map(cleanConversation),
      tags: tags.map(cleanTag),
      apis: apis.map(cleanApi),
      appSettings: {
        primaryApiId: appSettings.primaryApiId ?? null,
        secondaryApiId: appSettings.secondaryApiId ?? null,
        contextLimits: appSettings.contextLimits ?? null,
      },
    },
  };
}

/** Serialize the payload for download (pretty-printed so it stays readable). */
export function serializeBackup(payload) {
  return JSON.stringify(payload, null, 2);
}

/** Trigger a browser download of the payload as `<filename>`. */
export function downloadBackup(filename, payload) {
  const text = typeof payload === 'string' ? payload : serializeBackup(payload);
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 0);
  return blob.size;
}

/* ============================================================
   Validation
   ============================================================ */

/**
 * Validate a parsed backup object (or raw JSON text).
 *
 * @param {string|object} raw
 * @returns {{ok:true, payload:object, meta:object} | {ok:false, error:string}}
 */
export function validateBackup(raw) {
  let payload = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: t('backupService.invalidJson') };
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: t('backupService.notBackupObject') };
  }
  if (payload.format !== BACKUP_FORMAT) {
    return { ok: false, error: t('backupService.notDataLoom') };
  }
  const version = Number(payload.version);
  if (!Number.isInteger(version) || version < 1) {
    return { ok: false, error: t('backupService.invalidVersion') };
  }
  if (version > BACKUP_VERSION) {
    return { ok: false, error: t('backupService.newerVersion', { version }) };
  }
  const data = payload.data;
  if (!data || typeof data !== 'object') {
    return { ok: false, error: t('backupService.missingData') };
  }
  for (const key of ['folders', 'conversations', 'tags']) {
    if (!Array.isArray(data[key])) {
      return { ok: false, error: t('backupService.missingKey', { key }) };
    }
  }
  if (data.apis != null && !Array.isArray(data.apis)) {
    return { ok: false, error: t('backupService.invalidApiList') };
  }

  return {
    ok: true,
    payload,
    meta: {
      exportedAt: payload.exportedAt || null,
      appVersion: payload.appVersion || null,
      version,
      folderCount: data.folders.length,
      dataCount: data.conversations.length,
      tagCount: data.tags.length,
      apiCount: Array.isArray(data.apis) ? data.apis.length : 0,
    },
  };
}

/* ============================================================
   Merge planning (pure)
   ============================================================ */

function normName(name) {
  return String(name || '').trim().toLowerCase();
}

/**
 * Return the first free name in `taken`, appending " (2)", " (3)", ...
 * `taken` holds normalized names; the chosen name is added to it.
 */
function uniqueName(baseName, taken) {
  const base = String(baseName || '').trim() || 'Untitled';
  if (!taken.has(normName(base))) {
    taken.add(normName(base));
    return { name: base, renamed: false };
  }
  let n = 2;
  // Guard against pathological loops; (9999) is far beyond any real library.
  while (n < 10000) {
    const candidate = `${base} (${n})`;
    if (!taken.has(normName(candidate))) {
      taken.add(normName(candidate));
      return { name: candidate, renamed: true };
    }
    n += 1;
  }
  return { name: `${base} (${Date.now()})`, renamed: true };
}

/**
 * Compute how a merge import will land, without touching the database.
 *
 * Folder conflicts are scoped to the target parent ("Project A" under root
 * vs "Project A" under Archive may coexist). Data conflicts are scoped to
 * the target folder + title. Tags match case-insensitively by name.
 *
 * @param {object} payload  validated backup payload
 * @param {{folders:object[], conversations:object[], tags:object[]}} existing
 * @returns {{
 *   folders: Map<number, {name:string, renamed:boolean, parentId:number|null}>,
 *   conversations: Map<number, {title:string, renamed:boolean}>,
 *   tags: Map<number, number|null>,
 *   counts: {folders:number, renamedFolders:number, data:number, renamedData:number, newTags:number, reusedTags:number}
 * }}
 */
export function buildMergePlan(payload, existing) {
  const data = payload.data;
  const existingFolders = existing.folders || [];
  const existingConvs = existing.conversations || [];
  const existingTags = existing.tags || [];

  // ---- Tags: match by case-insensitive name; null = create on import.
  const tagByName = new Map();
  for (const t of existingTags) tagByName.set(normName(t.name), t.id);
  const tagPlan = new Map();
  const plannedTagNames = new Set();
  let newTags = 0;
  let reusedTags = 0;
  for (const t of data.tags) {
    const key = normName(t.name);
    const match = tagByName.get(key);
    if (match != null) {
      tagPlan.set(t.id, match);
      reusedTags += 1;
    } else if (!plannedTagNames.has(key)) {
      // Several backup tags may share a name; all map to the same new tag.
      plannedTagNames.add(key);
      tagPlan.set(t.id, null);
      newTags += 1;
    } else {
      tagPlan.set(t.id, null);
    }
  }

  // ---- Folders: BFS over the backup tree so parents are planned first.
  // `takenByParent` holds normalized names already used under each target
  // parent. Existing folders seed it; imported folders add to it.
  const takenByParent = new Map();
  const seed = (parentKey, name) => {
    if (!takenByParent.has(parentKey)) takenByParent.set(parentKey, new Set());
    takenByParent.get(parentKey).add(normName(name));
  };
  for (const f of existingFolders) seed(f.parentId == null ? 'root' : Number(f.parentId), f.name);

  const backupFolders = data.folders || [];
  const childrenOf = new Map();
  for (const f of backupFolders) {
    const pid = f.parentId == null ? null : f.parentId;
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(f);
  }

  const folderPlan = new Map(); // backup folder id -> { name, renamed, parentId }
  const targetParentOf = new Map(); // backup folder id -> backup parent id (or null)
  const queue = [...(childrenOf.get(null) || [])];
  for (const f of queue) targetParentOf.set(f.id, null);
  while (queue.length > 0) {
    const f = queue.shift();
    const targetParent = targetParentOf.get(f.id) ?? null;
    const parentKey = targetParent == null ? 'root' : targetParent;
    if (!takenByParent.has(parentKey)) takenByParent.set(parentKey, new Set());
    const { name, renamed } = uniqueName(f.name, takenByParent.get(parentKey));
    folderPlan.set(f.id, { name, renamed, parentId: targetParent });
    for (const child of childrenOf.get(f.id) || []) {
      if (folderPlan.has(child.id) || targetParentOf.has(child.id)) continue;
      targetParentOf.set(child.id, f.id);
      queue.push(child);
    }
  }
  // Folders whose parent is missing from the backup are treated as roots
  // (or orphans of an already-planned folder).
  for (const f of backupFolders) {
    if (folderPlan.has(f.id)) continue;
    const orphanParent = f.parentId != null && folderPlan.has(f.parentId) ? f.parentId : null;
    targetParentOf.set(f.id, orphanParent);
    queue.push(f);
    while (queue.length > 0) {
      const c = queue.shift();
      if (folderPlan.has(c.id)) continue;
      const tp = targetParentOf.get(c.id) ?? null;
      const pk = tp == null ? 'root' : tp;
      if (!takenByParent.has(pk)) takenByParent.set(pk, new Set());
      const r = uniqueName(c.name, takenByParent.get(pk));
      folderPlan.set(c.id, { name: r.name, renamed: r.renamed, parentId: tp });
      for (const child of childrenOf.get(c.id) || []) {
        if (folderPlan.has(child.id) || targetParentOf.has(child.id)) continue;
        targetParentOf.set(child.id, c.id);
        queue.push(child);
      }
    }
  }

  // ---- Conversations: conflict = same folder (matched by final name +
  // parent) + same title. Seeding existing folders by their own name means
  // an imported "Project A / Notes" collides with a local "Project A / Notes"
  // even though the imported folder itself gets renamed to "Project A (2)".
  const takenTitles = new Map(); // folder key -> Set(normalized titles)
  const seedTitle = (key, title) => {
    if (!takenTitles.has(key)) takenTitles.set(key, new Set());
    takenTitles.get(key).add(normName(title));
  };
  const folderKey = (name, parentId) => `${normName(name)}@${parentId == null ? 'root' : parentId}`;
  // Existing folders seed their keys so two local folders with the same name
  // under the same parent never share a title namespace.
  for (const f of existingFolders) seedTitle(folderKey(f.name, f.parentId), '');
  for (const c of existingConvs) {
    const folder = c.folderId == null ? null : existingFolders.find((f) => f.id === Number(c.folderId));
    seedTitle(folder ? folderKey(folder.name, folder.parentId) : folderKey('', null), c.title);
  }

  const convPlan = new Map();
  let renamedData = 0;
  for (const c of data.conversations || []) {
    const plannedFolder = c.folderId == null ? null : folderPlan.get(c.folderId);
    const key = plannedFolder
      ? folderKey(plannedFolder.name, plannedFolder.parentId)
      : folderKey('', null);
    if (!takenTitles.has(key)) takenTitles.set(key, new Set());
    const { name, renamed } = uniqueName(c.title || 'Untitled', takenTitles.get(key));
    if (renamed) renamedData += 1;
    convPlan.set(c.id, { title: name, renamed });
  }

  return {
    folders: folderPlan,
    conversations: convPlan,
    tags: tagPlan,
    counts: {
      folders: (data.folders || []).length,
      renamedFolders: [...folderPlan.values()].filter((f) => f.renamed).length,
      data: (data.conversations || []).length,
      renamedData,
      newTags,
      reusedTags,
    },
  };
}

/* ============================================================
   Context-limit catalogue merge (pure)
   ============================================================ */

/**
 * Merge a backup's context-limit groups into the current catalogue:
 * groups with the same limit are combined, their model lists unioned.
 * Returns a new array; inputs are never mutated.
 */
export function mergeContextLimits(existingGroups, backupGroups) {
  const base = Array.isArray(existingGroups) ? existingGroups : DEFAULT_CONTEXT_LIMITS;
  const out = base.map((g) => ({ ...g, models: Array.isArray(g.models) ? g.models.slice() : [] }));
  if (!Array.isArray(backupGroups)) return out;
  for (const bg of backupGroups) {
    if (!bg || !Array.isArray(bg.models) || !(Number(bg.limit) > 0)) continue;
    let target = out.find((g) => Number(g.limit) === Number(bg.limit));
    if (!target) {
      target = { id: bg.id || `g${out.length + 1}`, limit: Number(bg.limit), note: bg.note || '', models: [] };
      out.push(target);
    }
    for (const m of bg.models) {
      const model = String(m || '').trim();
      if (model && !target.models.includes(model)) target.models.push(model);
    }
  }
  return out;
}

/* ============================================================
   Restore
   ============================================================ */

function conversationPayload(c, folderId, tagIds) {
  return {
    title: c.title || '',
    systemPrompt: c.systemPrompt || '',
    conversations: (c.conversations || []).map((t) => ({
      role: t.role || 'user',
      content: t.content || '',
      thinking: t.thinking || '',
    })),
    tags: tagIds,
    starRating: typeof c.starRating === 'number' ? c.starRating : 0,
    trained: !!c.trained,
    wordCount: c.wordCount || 0,
    createdAt: c.createdAt || new Date().toISOString(),
    folderId: folderId == null ? null : folderId,
    locked: !!c.locked,
    pinned: !!c.pinned,
    manualOrder: typeof c.manualOrder === 'number' ? c.manualOrder : undefined,
    deletedAt: null,
    deleteBatchId: null,
  };
}

/**
 * Import a validated backup.
 *
 * @param {object} payload  from validateBackup().payload
 * @param {object} opts
 * @param {'merge'|'replace'} opts.mode
 * @param {(progress:{done:number,total:number,phase:string}) => void} [opts.onProgress]
 * @returns {Promise<{mode:string, folders:number, data:number, renamedFolders:number, renamedData:number, newTags:number}>}
 */
export async function restoreBackup(payload, { mode = 'merge', onProgress } = {}) {
  if (mode === 'replace') return restoreReplace(payload, onProgress);
  return restoreMerge(payload, onProgress);
}

/* ----- Merge ----- */

async function restoreMerge(payload, onProgress) {
  const data = payload.data;
  const [existingFolders, existingConvs, existingTags] = await Promise.all([
    getAllFolders(),
    getAllConversations(),
    getAllTags(),
  ]);
  const plan = buildMergePlan(payload, {
    folders: existingFolders,
    conversations: existingConvs,
    tags: existingTags,
  });

  // 1) Tags: reuse matching names, create the rest. Map backup id -> new id.
  const tagIdMap = new Map();
  const createdTagByName = new Map();
  for (const t of data.tags) {
    const key = normName(t.name);
    const existingId = plan.tags.get(t.id);
    if (existingId != null) {
      tagIdMap.set(t.id, existingId);
    } else if (createdTagByName.has(key)) {
      tagIdMap.set(t.id, createdTagByName.get(key));
    } else {
      const created = await addTag(t.name, t.color);
      createdTagByName.set(key, created.id);
      tagIdMap.set(t.id, created.id);
    }
  }

  // 2) Folders: the plan is already in parent-before-child order.
  const folderIdMap = new Map();
  const folderSourceById = new Map(data.folders.map((f) => [f.id, f]));
  for (const [oldId, planned] of plan.folders) {
    const parentId = planned.parentId == null ? null : folderIdMap.get(planned.parentId) ?? null;
    const source = folderSourceById.get(oldId) || {};
    const created = await addFolder({
      name: planned.name,
      parentId,
      color: source.color,
      locked: !!source.locked,
      pinned: !!source.pinned,
    });
    folderIdMap.set(oldId, created.id);
  }

  // 3) Conversations in chunks (so progress can be reported).
  const convs = data.conversations || [];
  for (let i = 0; i < convs.length; i += RESTORE_CHUNK_SIZE) {
    const chunk = convs.slice(i, i + RESTORE_CHUNK_SIZE);
    const records = chunk.map((c) => {
      const planned = plan.conversations.get(c.id) || { title: c.title };
      const folderId = c.folderId == null ? null : folderIdMap.get(c.folderId) ?? null;
      const tagIds = (c.tags || []).map((id) => tagIdMap.get(id)).filter((id) => id != null);
      return conversationPayload({ ...c, title: planned.title }, folderId, tagIds);
    });
    await addConversationsBatch(records);
    if (onProgress) {
      onProgress({ done: Math.min(i + chunk.length, convs.length), total: convs.length, phase: 'data' });
    }
  }

  // 4) API configurations (keys were stripped at export, so they re-enter empty).
  const apiIdMap = new Map();
  for (const a of data.apis || []) {
    const created = await addAPI({ ...a, apiKey: '' });
    apiIdMap.set(a.id, created.id);
  }

  // 5) Settings: remap slot ids when the referenced API came from the backup;
  //    merge the context-limit catalogue instead of overwriting it.
  const patch = {};
  const backupSettings = data.appSettings || {};
  if (backupSettings.primaryApiId != null && apiIdMap.has(backupSettings.primaryApiId)) {
    patch.primaryApiId = apiIdMap.get(backupSettings.primaryApiId);
  }
  if (backupSettings.secondaryApiId != null && apiIdMap.has(backupSettings.secondaryApiId)) {
    patch.secondaryApiId = apiIdMap.get(backupSettings.secondaryApiId);
  }
  if (Array.isArray(backupSettings.contextLimits) || backupSettings.contextLimits === null) {
    const current = await getContextLimits();
    patch.contextLimits = mergeContextLimits(current, backupSettings.contextLimits);
  }
  if (Object.keys(patch).length > 0) await updateAppSettings(patch);

  return {
    mode: 'merge',
    folders: plan.counts.folders,
    data: plan.counts.data,
    renamedFolders: plan.counts.renamedFolders,
    renamedData: plan.counts.renamedData,
    newTags: plan.counts.newTags,
  };
}

/* ----- Replace ----- */

/**
 * Convert a backup payload into raw store records that keep the backup's
 * own ids, so internal references (folderId, tags, API slots) stay valid.
 * API keys are always blank because the backup never contains them.
 */
function buildReplaceRecords(payload) {
  const data = payload.data;
  const folders = (data.folders || []).map((f) => ({
    id: f.id,
    name: f.name || '',
    parentId: f.parentId == null ? null : f.parentId,
    order: typeof f.order === 'number' ? f.order : 0,
    color: f.color || '',
    createdAt: f.createdAt || new Date().toISOString(),
    deletedAt: null,
    deleteBatchId: null,
    locked: !!f.locked,
    pinned: !!f.pinned,
  }));
  const folderIds = new Set(folders.map((f) => f.id));

  const conversations = (data.conversations || []).map((c) => {
    const turns = (c.conversations || []).map((t) => ({
      role: t.role || 'user',
      content: t.content || '',
      thinking: t.thinking || '',
    }));
    return {
      id: c.id,
      title: c.title || '',
      systemPrompt: c.systemPrompt || '',
      conversations: turns,
      tags: Array.isArray(c.tags) ? c.tags.slice() : [],
      starRating: typeof c.starRating === 'number' ? c.starRating : 0,
      trained: !!c.trained,
      wordCount: c.wordCount || 0,
      folderId: c.folderId != null && folderIds.has(c.folderId) ? c.folderId : null,
      createdAt: c.createdAt || new Date().toISOString(),
      deletedAt: null,
      deleteBatchId: null,
      locked: !!c.locked,
      pinned: !!c.pinned,
      // Preserve the curated manual order across a replace-restore; older
      // backups without the field fall back to the newest-first seed.
      manualOrder: typeof c.manualOrder === 'number' ? c.manualOrder : -new Date(c.createdAt || 0).getTime(),
    };
  });

  const tags = (data.tags || []).map((t) => ({ id: t.id, name: t.name || '', color: t.color || '' }));
  const apis = (data.apis || []).map((a) => ({ ...a, apiKey: '' }));
  const apiIds = new Set(apis.map((a) => a.id));

  const src = data.appSettings || {};
  const appSettings = {
    key: 'app',
    primaryApiId: apiIds.has(src.primaryApiId) ? src.primaryApiId : null,
    secondaryApiId: apiIds.has(src.secondaryApiId) ? src.secondaryApiId : null,
    contextLimits: Array.isArray(src.contextLimits) ? src.contextLimits : null,
  };

  return { folders, conversations, tags, apis, appSettings };
}

async function restoreReplace(payload, onProgress) {
  const snapshot = await snapshotAllData(); // rollback point
  const records = buildReplaceRecords(payload);
  try {
    // Single transaction: all-or-nothing by IndexedDB semantics.
    await replaceAllData(records);
  } catch (err) {
    // The transaction aborted, so the DB should be untouched; re-applying
    // the snapshot is belt-and-braces for environments that partially commit.
    try {
      await replaceAllData(snapshot);
    } catch (rollbackErr) {
      console.error('[backup] rollback after failed restore also failed:', rollbackErr);
    }
    throw err;
  }
  if (onProgress) {
    onProgress({ done: records.conversations.length, total: records.conversations.length, phase: 'data' });
  }
  return {
    mode: 'replace',
    folders: records.folders.length,
    data: records.conversations.length,
    renamedFolders: 0,
    renamedData: 0,
    newTags: records.tags.length,
  };
}
