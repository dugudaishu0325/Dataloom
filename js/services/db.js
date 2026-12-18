// js/services/db.js - IndexedDB service layer for DataLoom
// Provides CRUD operations for conversations and tags.

import {
  cloneDefaults,
  normalizeContextGroups,
  sortContextGroups,
  resolveApiContextLimit,
} from './contextLimits.js';
import { DEFAULT_COLOR, SEED_TAG_COLORS } from './palette.js';
import { t } from '../i18n.js';

const DB_NAME = 'dataloom_db';

// SCHEDULE — bump this by exactly 1 for every schema change, and NEVER
// lower it. IndexedDB rejects an open() whose version is below the version
// already on disk ("VersionError: The requested version (N) is less than the
// existing version (M)"), and because initDB() caches a single rejected
// promise, every downstream read/write fails for the rest of the session.
//
//   v1 → v5  core stores (conversations, tags, folders)
//   v5 → v6  `locked` flag on conversations + folders
//   v6 → v7  `pinned` flag on conversations + folders
//   v7 → v8  `apis` + `app_settings` stores
//   v8 → v9  `model_contexts` store
//   v9 → v10 `manualOrder` field on conversations (manual drag sort)
//
// NOTE: v9 was introduced in v1.3.9. This branch (v1.4.1) does not read
// that store — it replaced the feature with the group-based catalogue in
// services/contextLimits.js — but we keep the version at 9 and keep the
// store so a database written by either branch stays readable by both.
const DB_VERSION = 10;

// Object store names
export const STORE_CONVERSATIONS = 'conversations';
export const STORE_TAGS = 'tags';
export const STORE_FOLDERS = 'folders';
export const STORE_APIS = 'apis';
export const STORE_APP_SETTINGS = 'app_settings';
export const STORE_MODEL_CONTEXTS = 'model_contexts';

let _dbPromise = null;

/**
 * Initialize (and cache) the IndexedDB connection.
 * Creates all object stores with the proper indexes on first run.
 */
export function initDB() {
  if (_dbPromise) return _dbPromise;

  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;

      // --- Conversations ---
      if (!db.objectStoreNames.contains(STORE_CONVERSATIONS)) {
        const store = db.createObjectStore(STORE_CONVERSATIONS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('createdAt', 'createdAt', { unique: false });
        store.createIndex('trained', 'trained', { unique: false });
        store.createIndex('starRating', 'starRating', { unique: false });
        store.createIndex('folderId', 'folderId', { unique: false });
        store.createIndex('manualOrder', 'manualOrder', { unique: false });
      }
      // Migration: add deletedAt / deleteBatchId fields to existing conversations
      if (event.oldVersion < 5) {
        const tx = event.target.transaction;
        const convStore = tx.objectStore(STORE_CONVERSATIONS);
        if (!convStore.indexNames.contains('folderId')) {
          convStore.createIndex('folderId', 'folderId', { unique: false });
        }
        // Back-fill the two new soft-delete fields for all pre-v5 records.
        // We open a cursor on the existing store (which already has the new
        // field definitions on disk even if the objects in memory don't yet).
        const migrateReq = convStore.openCursor();
        migrateReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            // Only patch records that don't already have the fields.
            if (!('deletedAt' in cursor.value)) cursor.value.deletedAt = null;
            if (!('deleteBatchId' in cursor.value)) cursor.value.deleteBatchId = null;
            cursor.update(cursor.value);
            cursor.continue();
          }
        };
      }
      // Migration: add `locked` field to existing conversations (v5 → v6)
      if (event.oldVersion < 6) {
        const tx = event.target.transaction;
        const convStore = tx.objectStore(STORE_CONVERSATIONS);
        const lockMigrateReq = convStore.openCursor();
        lockMigrateReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            if (!('locked' in cursor.value)) cursor.value.locked = false;
            cursor.update(cursor.value);
            cursor.continue();
          }
        };
      }
      // Migration: add `pinned` field to existing conversations (v6 → v7)
      if (event.oldVersion < 7) {
        const tx = event.target.transaction;
        const convStore = tx.objectStore(STORE_CONVERSATIONS);
        const pinMigrateReq = convStore.openCursor();
        pinMigrateReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            if (!('pinned' in cursor.value)) cursor.value.pinned = false;
            cursor.update(cursor.value);
            cursor.continue();
          }
        };
      }
      // Migration: add `manualOrder` to existing conversations (v9 → v10).
      // Seeded from the creation time, inverted so the initial manual order
      // matches the historical newest-first list. Later drags renumber the
      // sibling scope to 0..n-1, so the seed value only matters until the
      // user first reorders.
      if (event.oldVersion < 10) {
        const tx = event.target.transaction;
        const convStore = tx.objectStore(STORE_CONVERSATIONS);
        // Index kept for future scoped queries; the list page itself sorts
        // in memory after loading the whole table.
        if (!convStore.indexNames.contains('manualOrder')) {
          convStore.createIndex('manualOrder', 'manualOrder', { unique: false });
        }
        const orderMigrateReq = convStore.openCursor();
        orderMigrateReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            if (typeof cursor.value.manualOrder !== 'number') {
              const created = new Date(cursor.value.createdAt || 0).getTime();
              cursor.value.manualOrder = -created;
            }
            cursor.update(cursor.value);
            cursor.continue();
          }
        };
      }

      // --- Tags ---
      if (!db.objectStoreNames.contains(STORE_TAGS)) {
        const store = db.createObjectStore(STORE_TAGS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('name', 'name', { unique: true });
      }

      // --- Folders (v4 → v5) ---
      if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
        const store = db.createObjectStore(STORE_FOLDERS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('parentId', 'parentId', { unique: false });
        store.createIndex('name', 'name', { unique: false });
        store.createIndex('order', 'order', { unique: false });
      }
      // Migration: add deletedAt / deleteBatchId to existing folders
      if (event.oldVersion < 5) {
        const tx = event.target.transaction;
        const folderStore = tx.objectStore(STORE_FOLDERS);
        const migrateReq = folderStore.openCursor();
        migrateReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            if (!('deletedAt' in cursor.value)) cursor.value.deletedAt = null;
            if (!('deleteBatchId' in cursor.value)) cursor.value.deleteBatchId = null;
            cursor.update(cursor.value);
            cursor.continue();
          }
        };
      }
      // Migration: add `locked` field to existing folders (v5 → v6)
      if (event.oldVersion < 6) {
        const tx = event.target.transaction;
        const folderStore = tx.objectStore(STORE_FOLDERS);
        const lockMigrateReq = folderStore.openCursor();
        lockMigrateReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            if (!('locked' in cursor.value)) cursor.value.locked = false;
            cursor.update(cursor.value);
            cursor.continue();
          }
        };
      }
      // Migration: add `pinned` field to existing folders (v6 → v7)
      if (event.oldVersion < 7) {
        const tx = event.target.transaction;
        const folderStore = tx.objectStore(STORE_FOLDERS);
        const pinMigrateReq = folderStore.openCursor();
        pinMigrateReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            if (!('pinned' in cursor.value)) cursor.value.pinned = false;
            cursor.update(cursor.value);
            cursor.continue();
          }
        };
      }

      // --- APIs (v7 → v8) ---
      // User-configured API endpoints. One row per API definition.
      // Schema:
      //   id, name, color, icon, protocol, baseUrl, apiKey,
      //   temperature, stream, thinking, model, contextLimit,
      //   contextLimitSource, createdAt.
      if (!db.objectStoreNames.contains(STORE_APIS)) {
        const store = db.createObjectStore(STORE_APIS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }

      // --- App settings (v7 → v8) ---
      // Single-record store (key "app") holding global app preferences that
      // are not tied to conversations / tags / folders. Currently used to
      // remember the user's choice of primary/secondary API ids.
      if (!db.objectStoreNames.contains(STORE_APP_SETTINGS)) {
        db.createObjectStore(STORE_APP_SETTINGS, { keyPath: 'key' });
      }

      // --- Model context limits (v8 → v9) ---
      // Written by v1.3.9. This branch no longer reads it (the feature moved
      // to the group-based catalogue in services/contextLimits.js), but the
      // store is still created so a fresh v9 database has the exact same
      // shape as an upgraded one — a DB at version 9 can never be repaired by
      // an open() that does NOT bump the version, so any divergence between
      // the two creation paths would be permanent for v1.3.9.
      if (!db.objectStoreNames.contains(STORE_MODEL_CONTEXTS)) {
        const store = db.createObjectStore(STORE_MODEL_CONTEXTS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('provider', 'provider', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  return _dbPromise;
}

/* ============================================================
   Internal helpers
   ============================================================ */

function tx(db, storeName, mode = 'readonly') {
  return db.transaction(storeName, mode).objectStore(storeName);
}

function promisifyRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function promisifyCursor(req, mapper) {
  return new Promise((resolve, reject) => {
    const results = [];
    req.onsuccess = (event) => {
      const cursor = event.target.result;
      if (cursor) {
        results.push(mapper ? mapper(cursor.value) : cursor.value);
        cursor.continue();
      } else {
        resolve(results);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

/* ============================================================
   Word count helper
   ============================================================ */

export function calcWordCount(conversations) {
  if (!Array.isArray(conversations)) return 0;
  let total = 0;
  for (const turn of conversations) {
    if (typeof turn.content === 'string') {
      total += turn.content.length;
    }
    if (typeof turn.thinking === 'string') {
      total += turn.thinking.length;
    }
  }
  return total;
}

/* ============================================================
   Conversations CRUD
   ============================================================ */

/**
 * Add a new conversation record.
 * Returns the saved record (with generated id).
 */
export async function addConversation(data) {
  const db = await initDB();
  const record = normalizeConversation(data);
  const id = await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').add(record));
  return { ...record, id };
}

/**
 * Add several conversations in ONE readwrite transaction.
 *
 * All-or-nothing: if any `add` fails, the whole transaction aborts and
 * nothing from this batch is persisted. Used by the bulk importer as the
 * fast path for a chunk of records; on failure the caller falls back to
 * per-record `addConversation` to isolate the bad record.
 *
 * @param {object[]} dataList  Conversation payloads (see addConversation).
 * @returns {Promise<object[]>} saved records, in input order, ids included
 */
export async function addConversationsBatch(dataList) {
  const list = Array.isArray(dataList) ? dataList : [];
  if (list.length === 0) return [];
  const db = await initDB();
  const transaction = db.transaction(STORE_CONVERSATIONS, 'readwrite');
  const store = transaction.objectStore(STORE_CONVERSATIONS);
  const records = list.map((data) => normalizeConversation(data));
  const ids = await Promise.all(records.map((record) => promisifyRequest(store.add(record))));
  // Wait for the transaction itself to commit before resolving: a late
  // abort (quota, etc.) must reject instead of reporting false success.
  await new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Batch transaction aborted'));
  });
  return records.map((record, i) => ({ ...record, id: ids[i] }));
}

export async function updateConversation(id, data) {
  const db = await initDB();
  const existing = await getConversation(id);
  if (!existing) throw new Error(`Conversation ${id} not found`);
  const merged = normalizeConversation({ ...existing, ...data, id });
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(merged));
  return merged;
}

/**
 * Persist a whole sibling scope's manual order in ONE transaction.
 *
 * The data list's drag sort works on the visible sibling scope only:
 * conversations sharing a `folderId` (null = root), or folders sharing a
 * `parentId`. `orderedIds` is the scope in its final display order; every
 * record is renumbered 0..n-1 so orders never drift or collide.
 *
 * Conversations store the position in `manualOrder`; folders reuse their
 * existing `order` field (already used by the folder tree). All reads are
 * issued synchronously up-front and all writes are dispatched in the same
 * task as their results, so IndexedDB's auto-commit never sees an idle
 * transaction (same discipline as restoreBatch / addConversationsBatch).
 *
 * @param {{kind: 'data'|'folder', parentId: number|null, orderedIds: number[]}} scope
 * @returns {Promise<number>} number of records written
 */
export async function reorderSiblings({ kind, parentId, orderedIds }) {
  const ids = Array.isArray(orderedIds) ? orderedIds.map(Number) : [];
  if (ids.length === 0) return 0;
  const scopeParent = parentId == null ? null : Number(parentId);
  const db = await initDB();
  const isFolder = kind === 'folder';
  const transaction = db.transaction(isFolder ? STORE_FOLDERS : STORE_CONVERSATIONS, 'readwrite');
  const store = transaction.objectStore(isFolder ? STORE_FOLDERS : STORE_CONVERSATIONS);

  // Synchronous dispatch of every read keeps the transaction alive while
  // the results resolve.
  const records = await Promise.all(ids.map((id) => promisifyRequest(store.get(id))));
  const invalid = records.findIndex((rec, i) => {
    if (!rec) return true;
    const recParent = isFolder
      ? (rec.parentId == null ? null : rec.parentId)
      : (rec.folderId == null ? null : rec.folderId);
    return recParent !== scopeParent;
  });
  if (invalid !== -1) {
    // Abort before writing anything: a partial renumber would corrupt the
    // scope's order.
    try { transaction.abort(); } catch (_) { /* already finished */ }
    throw new Error(records[invalid]
      ? `Record ${ids[invalid]} is not in the reordered scope`
      : `Record ${ids[invalid]} not found`);
  }
  records.forEach((rec, i) => {
    if (isFolder) rec.order = i;
    else rec.manualOrder = i;
    store.put(rec);
  });
  await new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Reorder transaction aborted'));
  });
  return records.length;
}

/**
 * Deep copy an existing conversation into a brand-new record.
 * The new record gets a fresh id, current timestamp, and a copy suffix
 * (localized) on the title.
 *
 * @param {number} id - source conversation id
 * @returns {Promise<object>} the newly created record
 */
export async function copyConversation(id) {
  const original = await getConversation(id);
  if (!original) throw new Error(`Conversation ${id} not found`);

  // Deep-clone turns so the copy is fully independent of the source.
  const clonedTurns = (original.conversations || []).map((t) => ({
    role: t.role || 'user',
    content: t.content || '',
    thinking: t.thinking || '',
  }));
  const clonedTags = Array.isArray(original.tags) ? original.tags.slice() : [];

  // Build payload without id (autoIncrement generates a new one) and with a new createdAt.
  const payload = {
    title: (original.title || t('common.untitled')) + ' ' + t('common.copySuffix'),
    systemPrompt: original.systemPrompt || '',
    conversations: clonedTurns,
    tags: clonedTags,
    starRating: typeof original.starRating === 'number' ? original.starRating : 0,
    trained: !!original.trained,
    createdAt: new Date().toISOString(),
    // Preserve the original folder so the copy lands in the same location.
    folderId: (original.folderId === undefined || original.folderId === null) ? null : original.folderId,
    // Keep the source's manual position so the copy sits right next to it
    // instead of jumping to the top of the sibling scope.
    manualOrder: original.manualOrder,
  };

  return addConversation(payload);
}

export async function getConversation(id) {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
}

export async function getAllConversations({ includeDeleted = false } = {}) {
  const db = await initDB();
  const all = await promisifyRequest(tx(db, STORE_CONVERSATIONS).getAll());
  if (!includeDeleted) return all.filter((c) => c.deletedAt == null);
  return all;
}

/**
 * Filter conversations by an optional criteria object.
 * filter = {
 *   search?: string,         // matches title or content
 *   tagIds?: number[],       // ANY of these tag ids
 *   starRating?: number,     // exact match (0 = unrated)
 *   trained?: 'all' | 'trained' | 'untrained',
 *   dateFrom?: Date,
 *   dateTo?: Date,
 *   folderIds?: number[] | 'all',  // ANY of these folder ids; null entries
 *                                  // match unfiled items. Used by the global
 *                                  // mode "by folder" filter dimension.
 * }
 */
export async function getConversationsByFilter(filter = {}) {
  const all = await getAllConversations({ includeDeleted: !!filter.includeDeleted });
  const matched = all.filter((item) => matchesFilter(item, filter));
  // Newest first so duplicates / newly created entries appear at the top.
  return matched.sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    return tb - ta;
  });
}

function matchesFilter(item, f) {
  // Exclude soft-deleted items by default; callers must pass includeDeleted:true to see them.
  if (!f.includeDeleted && item.deletedAt != null) return false;

  // text search
  if (f.search && f.search.trim()) {
    const q = f.search.trim().toLowerCase();
    const inTitle = (item.title || '').toLowerCase().includes(q);
    const inContent = (item.conversations || []).some((t) =>
      (t.content || '').toLowerCase().includes(q)
    );
    if (!inTitle && !inContent) return false;
  }

  // tags - multi-select OR.
  //   'all' (or null/undefined)   => no restriction
  //   []                         => user deselected everything => match nothing
  //   [tagId, ...]               => item must have at least one of these tags
  if (Array.isArray(f.tags)) {
    if (f.tags.length === 0) return false;
    const itemTags = Array.isArray(item.tags) ? item.tags : [];
    if (!f.tags.some((id) => itemTags.includes(id))) return false;
  }

  // star ratings - multi-select OR over the rated values, plus a separate
  // `includeUnrated` flag for items with starRating === 0 / null / undefined.
  //   starRatings === 'all' AND includeUnrated !== false => no restriction
  //   starRatings === []  AND includeUnrated === false => match nothing
  //   otherwise the item must either have a rating in starRatings OR be
  //     unrated with includeUnrated === true
  {
    const ratedSelected = Array.isArray(f.starRatings) ? f.starRatings : null;
    const includeUnrated = f.includeUnrated !== false;
    const hasAnyRestriction = ratedSelected !== null || includeUnrated === false;
    if (hasAnyRestriction) {
      const r = (typeof item.starRating === 'number') ? item.starRating : 0;
      const isUnrated = r === 0;
      if (isUnrated) {
        if (!includeUnrated) return false;
      } else {
        // Rated item - either 'all' (means every rating allowed) or must be
        // present in the selected array.
        if (ratedSelected === null) {
          // 'all' for rated but unrated excluded -> rated items still pass.
        } else if (!ratedSelected.includes(r)) {
          return false;
        }
      }
    }
  }

  // trained status - multi-select over { 'trained', 'untrained' }.
  if (Array.isArray(f.trained)) {
    if (f.trained.length === 0) return false;
    const isTrained = !!item.trained;
    if (isTrained && !f.trained.includes('trained')) return false;
    if (!isTrained && !f.trained.includes('untrained')) return false;
  }

  // date range
  if (f.dateFrom) {
    const t = new Date(f.dateFrom).getTime();
    if (new Date(item.createdAt).getTime() < t) return false;
  }
  if (f.dateTo) {
    const t = new Date(f.dateTo).getTime();
    if (new Date(item.createdAt).getTime() > t) return false;
  }

  // folder scope - used by the global-mode "by folder" filter dimension.
  //   'all' (or null/undefined)   => no restriction
  //   []                         => user deselected everything => match nothing
  //   [folderId, ...]            => item.folderId must be in the array.
  //   '__null__' in the array    => matches unfiled items (filter UI encodes
  //                                 "unfiled" as the literal string to avoid
  //                                 a sparse-array collision with id 0).
  if (Array.isArray(f.folderIds)) {
    if (f.folderIds.length === 0) return false;
    const fid = item.folderId || null;
    const ok = f.folderIds.some((id) => {
      if (id === '__null__') return fid === null;
      return fid === id;
    });
    if (!ok) return false;
  }

  return true;
}

export async function batchUpdateTrained(ids, trained) {
  const db = await initDB();
  const store = tx(db, STORE_CONVERSATIONS, 'readwrite');
  await Promise.all(ids.map((id) => promisifyRequest(store.get(id)).then((rec) => {
    if (!rec) return null;
    rec.trained = !!trained;
    return promisifyRequest(store.put(rec));
  })));
  return ids.length;
}

function normalizeConversation(data) {
  const conversations = Array.isArray(data.conversations) ? data.conversations : [];
  const record = {
    title: (data.title || '').toString(),
    systemPrompt: (data.systemPrompt || '').toString(),
    conversations: conversations.map((turn) => ({
      role: turn.role || 'user',
      content: turn.content || '',
      thinking: turn.thinking || '',
    })),
    tags: Array.isArray(data.tags) ? data.tags.slice() : [],
    starRating: typeof data.starRating === 'number' ? data.starRating : 0,
    createdAt: data.createdAt || new Date().toISOString(),
    trained: !!data.trained,
    wordCount: data.wordCount || calcWordCount(conversations),
    // Folder membership: null = unfiled (root unclassified zone). Indexed in
    // DB so getConversationsByFilter can scope by folder cheaply.
    folderId: (data.folderId === undefined || data.folderId === null) ? null : data.folderId,
    // Soft-delete state. New records default to "active" (null).
    deletedAt: data.deletedAt == null ? null : data.deletedAt,
    deleteBatchId: data.deleteBatchId == null ? null : data.deleteBatchId,
    // Lock state: when true, the entry cannot be edited, moved, or deleted
    // until unlocked. Inherited from any locked ancestor folder; the page
    // computes the effective state by walking the folder tree.
    locked: !!data.locked,
    // Pin state: when true, the entry floats to the top of its scope.
    // Folders and data each pin independently; rendering order keeps
    // folders ahead of data, so a pinned data entry sits after the
    // (possibly pinned) folder block but before non-pinned data.
    pinned: !!data.pinned,
    // Manual drag-sort position inside the record's sibling scope
    // (same folderId, or root when null). Ascending; the list page
    // renumbers the whole scope to 0..n-1 after every drop. New records
    // default to "newest first", mirroring the historical list order
    // until the user reorders the scope for the first time.
    manualOrder: typeof data.manualOrder === 'number'
      ? data.manualOrder
      : -new Date(data.createdAt || Date.now()).getTime(),
  };
  // Only include `id` when the caller actually provided one.
  // For `add` against an autoIncrement store, the keyPath property must be
  // absent (or a valid key) — `undefined` is rejected by IndexedDB.
  if (data.id !== undefined && data.id !== null) {
    record.id = data.id;
  }
  return record;
}

/* ============================================================
   Tags CRUD
   ============================================================ */

export async function addTag(name, color = DEFAULT_COLOR) {
  const db = await initDB();
  const trimmed = String(name || '').trim();
  if (!trimmed) throw new Error('Tag name is required');

  // 前置校验：避免走到 IndexedDB 再抛 ConstraintError
  const existing = await getAllTags();
  const dupe = existing.find(
    (t) => String(t.name || '').trim().toLowerCase() === trimmed.toLowerCase()
  );
  if (dupe) {
    const err = new Error(`Tag "${trimmed}" already exists`);
    err.code = 'DUPLICATE_TAG';
    throw err;
  }

  const record = { name: trimmed, color };
  try {
    const id = await promisifyRequest(tx(db, STORE_TAGS, 'readwrite').add(record));
    return { ...record, id };
  } catch (err) {
    // 并发场景兜底：仍然可能撞到唯一索引
    if (err && err.name === 'ConstraintError') {
      const e = new Error(`Tag "${trimmed}" already exists`);
      e.code = 'DUPLICATE_TAG';
      throw e;
    }
    throw err;
  }
}

export async function getAllTags() {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_TAGS).getAll());
}

export async function updateTag(id, data) {
  const db = await initDB();
  const existing = await promisifyRequest(tx(db, STORE_TAGS).get(id));
  if (!existing) throw new Error(`Tag ${id} not found`);
  const merged = {
    ...existing,
    name: (data.name != null ? String(data.name).trim() : existing.name),
    color: data.color || existing.color,
  };
  await promisifyRequest(tx(db, STORE_TAGS, 'readwrite').put({ ...merged, id }));
  return { ...merged, id };
}

export async function deleteTag(id) {
  const db = await initDB();
  await promisifyRequest(tx(db, STORE_TAGS, 'readwrite').delete(id));

  // Also strip the tag from any conversation that references it
  const all = await getAllConversations();
  for (const c of all) {
    if (Array.isArray(c.tags) && c.tags.includes(id)) {
      c.tags = c.tags.filter((t) => t !== id);
      await updateConversation(c.id, c);
    }
  }
  return id;
}

/**
 * Count conversations that include this tag id.
 */
export async function getTagUsageCount(tagId) {
  const all = await getAllConversations();
  return all.filter((c) => Array.isArray(c.tags) && c.tags.includes(tagId)).length;
}

export async function getTagsWithUsage() {
  const tags = await getAllTags();
  const all = await getAllConversations();
  return tags.map((tag) => {
    const count = all.filter((c) => Array.isArray(c.tags) && c.tags.includes(tag.id)).length;
    return { ...tag, count };
  });
}

/* ============================================================
   Bulk import (used by seed data and JSON import)
   ============================================================ */

export async function bulkAddConversations(list) {
  const db = await initDB();
  const store = tx(db, STORE_CONVERSATIONS, 'readwrite');
  const ids = [];
  for (const item of list) {
    const rec = normalizeConversation(item);
    const id = await promisifyRequest(store.add(rec));
    ids.push(id);
  }
  return ids;
}

/* ============================================================
   Seed sample data (for development & demos)
   ============================================================ */

export async function seedSampleData({ force = false } = {}) {
  const existing = await getAllConversations();
  if (existing.length > 0 && !force) return false;

  // Make sure we have at least some tags
  let tags = await getAllTags();
  if (tags.length === 0) {
    tags = await Promise.all([
      addTag('Roleplay',   SEED_TAG_COLORS.Roleplay),
      addTag('Tutorial',   SEED_TAG_COLORS.Tutorial),
      addTag('Daily',      SEED_TAG_COLORS.Daily),
      addTag('Fantasy',    SEED_TAG_COLORS.Fantasy),
      addTag('Sci-Fi',     SEED_TAG_COLORS['Sci-Fi']),
      addTag('Romance',    SEED_TAG_COLORS.Romance),
      addTag('Mystery',    SEED_TAG_COLORS.Mystery),
    ]);
  }

  const sample = [
    {
      title: 'The Lost Sword - Chapter 1',
      systemPrompt: 'You are a fantasy story narrator. Write vivid, atmospheric descriptions with a literary tone. Use the thinking field to note pacing choices and dramatic reveals.',
      conversations: [
        { role: 'user', content: 'The morning mist clung to the village as Lyra tightened the strap on her worn leather satchel.', thinking: '' },
        { role: 'assistant', content: 'You should have stayed at the inn. The road north is no place for a child.', thinking: 'The blacksmith looks concerned. I should express that without being too dramatic.' },
        { role: 'user', content: 'I am not a child. My mother gave me this before she died.' },
        { role: 'assistant', content: 'A small silver locket, tarnished with age. He recognized the crest immediately, and his expression softened.', thinking: 'Reveal plot gradually.' },
      ],
      tags: [tags[0].id, tags[3].id],
      starRating: 5,
      trained: true,
      createdAt: '2026-08-21T09:12:00.000Z',
    },
    {
      title: 'Coffee Shop Encounter',
      systemPrompt: 'You are writing a gentle, slow-burn romance scene. Keep dialogue natural and understated. Avoid melodrama; let small moments carry emotional weight.',
      conversations: [
        { role: 'user', content: 'The barista smiled as she handed me my latte, our fingers brushing for a moment longer than necessary.', thinking: '' },
        { role: 'assistant', content: 'You came here every day at the same time, she noticed. Always ordered the same thing.', thinking: '' },
        { role: 'user', content: 'I am sensitive to caffeine. One shot is enough.' },
        { role: 'assistant', content: 'Then why come to a coffee shop at all?', thinking: 'A gentle tease. Build rapport.' },
      ],
      tags: [tags[5].id],
      starRating: 4,
      trained: false,
      createdAt: '2026-08-25T14:30:00.000Z',
    },
    {
      title: 'Starship Console Log #42',
      systemPrompt: 'You are a sci-fi crew member communicating via console logs. Keep communication concise and professional. Think field notes mission context and caution levels.',
      conversations: [
        { role: 'user', content: 'Captain, we are picking up an unknown signal from Sector 7.', thinking: '' },
        { role: 'assistant', content: 'Source?', thinking: '' },
        { role: 'user', content: 'Unknown. The frequency matches no known species in the database.' },
        { role: 'assistant', content: 'Hold position. Power down non-essential systems. I do not want them to know we are here.', thinking: 'Caution. This first contact could go either way.' },
      ],
      tags: [tags[0].id, tags[4].id],
      starRating: 3,
      trained: false,
      createdAt: '2026-08-28T20:05:00.000Z',
    },
    {
      title: 'Baking Bread on a Rainy Sunday',
      systemPrompt: 'You are a warm, reflective narrator for a slice-of-life scene. Keep responses brief and poetic. Match the quiet, contemplative mood of a rainy Sunday.',
      conversations: [
        { role: 'user', content: 'There is something about the sound of rain against the kitchen window that makes everything slow down.', thinking: '' },
        { role: 'assistant', content: 'And the smell of yeast, warm and patient, rising under a cloth.', thinking: '' },
        { role: 'user', content: 'Yes. Exactly that. My grandmother used to wake me up just to smell it.' },
        { role: 'assistant', content: 'A small ritual. A tiny inheritance.', thinking: 'Stay gentle. Avoid sentimentality.' },
      ],
      tags: [tags[2].id],
      starRating: 0,
      trained: false,
      createdAt: '2026-08-30T08:15:00.000Z',
    },
    {
      title: 'The Detective\'s First Clue',
      systemPrompt: 'You are a classic detective in a mystery story. Speak in an educated, measured tone. Plant clues naturally. Use the thinking field to note deduction steps.',
      conversations: [
        { role: 'user', content: 'Inspector Hale lit his pipe and stared at the letter on the desk. The paper was expensive, the handwriting older.', thinking: '' },
        { role: 'assistant', content: 'No one had entered through the front door. The window was latched from the inside.', thinking: 'Establish impossibility early.' },
        { role: 'user', content: 'Then how?', thinking: '' },
        { role: 'assistant', content: 'That, my dear Watson, is precisely the question we must answer.', thinking: '' },
      ],
      tags: [tags[0].id, tags[6].id],
      starRating: 4,
      trained: true,
      createdAt: '2026-09-01T11:45:00.000Z',
    },
    {
      title: 'Quick Git Tutorial',
      systemPrompt: 'You are a helpful programming assistant. Give concise, practical answers with code examples. Keep explanations clear for beginners.',
      conversations: [
        { role: 'user', content: 'How do I undo my last commit but keep the changes?', thinking: '' },
        { role: 'assistant', content: 'Use `git reset --soft HEAD~1`. This moves HEAD back one commit but leaves your changes staged.', thinking: '' },
        { role: 'user', content: 'And if I want to discard the changes too?', thinking: '' },
        { role: 'assistant', content: '`git reset --hard HEAD~1`. Be careful - this cannot be undone.', thinking: 'Warn without lecturing.' },
      ],
      tags: [tags[1].id],
      starRating: 5,
      trained: false,
      createdAt: '2026-09-03T16:20:00.000Z',
    },
    {
      title: 'Letter from the Old Lighthouse',
      systemPrompt: 'You are a poetic narrator for a mystery/romance vignette. Keep responses brief and evocative. Let mystery and longing linger without resolution.',
      conversations: [
        { role: 'user', content: 'I found a bottle on the shore. Inside was a letter dated 1952.', thinking: '' },
        { role: 'assistant', content: 'What did it say?', thinking: '' },
        { role: 'user', content: '"If you are reading this, I never made it back. Please tell her I waited."', thinking: '' },
        { role: 'assistant', content: 'Some stories are not meant to be sent. They are meant to be found.', thinking: 'Poetic, restrained.' },
      ],
      tags: [tags[0].id, tags[5].id],
      starRating: 0,
      trained: false,
      createdAt: '2026-09-05T19:00:00.000Z',
    },
    {
      title: 'On Quiet Mornings',
      systemPrompt: 'You are a thoughtful, introspective companion. Keep responses short and mirror the user\'s brevity. Resist over-explaining. Match the pace and quiet mood.',
      conversations: [
        { role: 'user', content: 'I cannot explain why the morning feels different here.', thinking: '' },
        { role: 'assistant', content: 'Perhaps it is the light. Or perhaps it is the absence of urgency.', thinking: '' },
        { role: 'user', content: 'Both, maybe.', thinking: '' },
        { role: 'assistant', content: 'Both.', thinking: 'Mirror the brevity. Do not over-explain.' },
      ],
      tags: [tags[2].id, tags[5].id],
      starRating: 2,
      trained: false,
      createdAt: '2026-09-07T07:30:00.000Z',
    },
  ];

  await bulkAddConversations(sample);
  return true;
}

/* ============================================================
   Folders CRUD
   ============================================================ */

/**
 * Folders are organised as a forest rooted at parentId === null. Each folder
 * has an `order` field for sibling ordering; ties are broken by `id`. The
 * recursive folder tree used by the list page is built from a flat list, not
 * stored in the DB, so the schema stays simple.
 *
 * Folder names are NOT unique globally. Two folders with the same name may
 * coexist as long as they live under different parents - this matches the
 * way users actually think about filing ("Inbox / Drafts" vs "Archive /
 * Drafts"). We only enforce uniqueness if you want strict semantics - and
 * we don't, because it adds friction without much benefit.
 */

export async function addFolder(data) {
  const db = await initDB();
  const name = (data && data.name ? String(data.name) : '').trim();
  if (!name) throw new Error('Folder name is required');

  // Compute next order among siblings so the new folder lands at the end.
  const siblings = await getFoldersByParent(data.parentId || null);
  const maxOrder = siblings.reduce((m, f) => (typeof f.order === 'number' && f.order > m ? f.order : m), -1);
  const record = {
    name,
    parentId: data.parentId || null,
    color: data.color || DEFAULT_COLOR,
    order: maxOrder + 1,
    createdAt: new Date().toISOString(),
    // Soft-delete state. New folders default to active (null).
    deletedAt: null,
    deleteBatchId: null,
    // Lock state. New folders default to unlocked; the user can flip this
    // from the data-list card corner or the batch action bar.
    locked: !!data.locked,
    // Pin state. New folders default to unpinned; the user can flip this
    // from the multi-select batch action bar (Pin to top / Unpin).
    pinned: !!data.pinned,
  };
  const id = await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').add(record));
  return { ...record, id };
}

export async function updateFolder(id, data) {
  const db = await initDB();
  const existing = await getFolder(id);
  if (!existing) throw new Error(`Folder ${id} not found`);
  const merged = {
    ...existing,
    name: (data.name != null ? String(data.name).trim() : existing.name),
    color: data.color || existing.color,
    order: typeof data.order === 'number' ? data.order : existing.order,
    parentId: data.parentId !== undefined ? data.parentId : existing.parentId,
    // Only override `locked` when the caller explicitly passes it. This
    // matches the pattern used for `parentId` and keeps unrelated updates
    // (rename, recolor) from accidentally clearing the lock flag.
    locked: data.locked !== undefined ? !!data.locked : (existing.locked || false),
    // Same opt-in semantics as `locked`: ignore the field when the
    // caller didn't pass it so unrelated updates don't toggle pin state.
    pinned: data.pinned !== undefined ? !!data.pinned : (existing.pinned || false),
  };
  await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').put({ ...merged, id }));
  return { ...merged, id };
}

export async function getFolder(id) {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_FOLDERS).get(id));
}

/* ============================================================
   Lock (v6) — explicit per-record protection
   ============================================================ */

/**
 * Set the `locked` flag on a single conversation. No-op (and a no-throw
 * noop) when the record is missing, so callers can fire-and-forget during
 * batch updates without a guard.
 *
 * @param {number} id
 * @param {boolean} locked
 * @returns {Promise<boolean>} true when the record was updated
 */
export async function setConversationLocked(id, locked) {
  const db = await initDB();
  const existing = await promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
  if (!existing) return false;
  if (!!existing.locked === !!locked) return true; // already in target state
  const merged = { ...existing, locked: !!locked };
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(merged));
  return true;
}

/**
 * Set the `locked` flag on a single folder. Same no-op contract as
 * setConversationLocked. Toggling the lock does NOT cascade — descendants
 * remain individually editable until they're also locked (or the user
 * explicitly walks the tree), but the page-level effective-locked check
 * (`getEffectiveLockedState`) handles the cascade at read time.
 */
export async function setFolderLocked(id, locked) {
  const db = await initDB();
  const existing = await getFolder(id);
  if (!existing) return false;
  if (!!existing.locked === !!locked) return true;
  const merged = { ...existing, locked: !!locked };
  await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').put({ ...merged, id }));
  return true;
}

/**
 * Set the `pinned` flag on a single conversation. Same no-op contract as
 * setConversationLocked so the multi-select flow can fire-and-forget
 * without a guard.
 */
export async function setConversationPinned(id, pinned) {
  const db = await initDB();
  const existing = await promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
  if (!existing) return false;
  if (!!existing.pinned === !!pinned) return true;
  const merged = { ...existing, pinned: !!pinned };
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(merged));
  return true;
}

/**
 * Set the `pinned` flag on a single folder.
 */
export async function setFolderPinned(id, pinned) {
  const db = await initDB();
  const existing = await getFolder(id);
  if (!existing) return false;
  if (!!existing.pinned === !!pinned) return true;
  const merged = { ...existing, pinned: !!pinned };
  await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').put({ ...merged, id }));
  return true;
}

/**
 * Batch update the `pinned` flag across an arbitrary mix of conversation
 * ids and folder ids. This is the workhorse for the multi-select dropdown
 * actions "Pin to top" and "Unpin". Per-record errors are caught and
 * logged so a single bad id doesn't take down the whole batch.
 *
 * @param {Array<number>} convIds
 * @param {Array<number>} folderIds
 * @param {boolean} pinned
 * @returns {Promise<{convCount: number, folderCount: number}>}
 */
export async function batchUpdatePinned(convIds, folderIds, pinned) {
  const tasks = [];
  for (const id of convIds) {
    tasks.push(setConversationPinned(Number(id), pinned).catch((err) => {
      console.error('[db] setConversationPinned failed for', id, err);
    }));
  }
  for (const id of folderIds) {
    tasks.push(setFolderPinned(Number(id), pinned).catch((err) => {
      console.error('[db] setFolderPinned failed for', id, err);
    }));
  }
  await Promise.all(tasks);
  return {
    convCount: convIds.length,
    folderCount: folderIds.length,
  };
}

/**
 * Pure helper: walk the ancestor chain of `folderId` and return the first
 * folder (including the folder itself) that has `locked === true`, or null
 * if no ancestor is locked. The caller can then surface the folder name in
 * a "this is locked because X is locked" hint.
 *
 * @param {object} folderTree  from getFolderTree()
 * @param {number|null} folderId
 * @returns {object|null}  the locked folder record, or null
 */
export function findLockedAncestor(folderTree, folderId) {
  if (folderId == null) return null;
  let cur = folderTree.byId.get(Number(folderId));
  while (cur) {
    if (cur.locked) return cur;
    cur = cur.parentId ? folderTree.byId.get(Number(cur.parentId)) : null;
  }
  return null;
}

/**
 * Pure helper: build a Set<number> of every conversation and folder id
 * that is "effectively locked" because either:
 *   - the item itself is locked, OR
 *   - any ancestor folder is locked
 *
 * Inputs are the flat lists already loaded by the page; this stays pure
 * (no DB reads) so it can be called from any re-render path.
 *
 * @param {Array<object>} conversations   flat list from getAllConversations
 * @param {Array<object>} folders         flat list from getAllFolders
 * @returns {{lockedConvIds:Set<number>, lockedFolderIds:Set<number>}}
 */
export function buildLockedAncestorSet(conversations, folders) {
  const lockedFolderIds = new Set();
  for (const f of folders) {
    if (f && f.locked) lockedFolderIds.add(Number(f.id));
  }
  // Build parent map once so the walk is O(depth) per conversation.
  const parentOf = new Map();
  for (const f of folders) {
    if (f && f.id != null) parentOf.set(Number(f.id), f.parentId == null ? null : Number(f.parentId));
  }
  function isFolderChainLocked(folderId) {
    let cur = folderId == null ? null : Number(folderId);
    const seen = new Set();
    while (cur != null && !seen.has(cur)) {
      if (lockedFolderIds.has(cur)) return true;
      seen.add(cur);
      cur = parentOf.has(cur) ? parentOf.get(cur) : null;
    }
    return false;
  }
  const lockedConvIds = new Set();
  for (const c of conversations) {
    if (!c) continue;
    const selfLocked = !!c.locked;
    const ancestorLocked = isFolderChainLocked(c.folderId);
    if (selfLocked || ancestorLocked) lockedConvIds.add(Number(c.id));
  }
  // Also include folders whose own flag is set OR whose parent is in a
  // locked ancestor chain. A locked folder whose parent is also locked
  // remains "effective locked" so the UI can mark it as such.
  for (const f of folders) {
    if (!f) continue;
    if (lockedFolderIds.has(Number(f.id))) continue; // already in
    if (isFolderChainLocked(f.parentId)) lockedFolderIds.add(Number(f.id));
  }
  return { lockedConvIds, lockedFolderIds };
}

export async function getAllFolders({ includeDeleted = false } = {}) {
  const db = await initDB();
  const all = await promisifyRequest(tx(db, STORE_FOLDERS).getAll());
  if (!includeDeleted) return all.filter((f) => f.deletedAt == null);
  return all;
}

/**
 * Check whether a folder exists AND is not soft-deleted. Used exclusively by
 * restore logic to determine if a parent folder is still in the active tree.
 * NOTE: this function must NOT be used for any other purpose. Restore logic
 * checks only this flag; it must NOT read formerFolderId or any other field
 * to determine "parent is gone".
 */
export async function isFolderActive(folderId) {
  if (folderId == null) return true; // root / unfiled is always "active"
  const db = await initDB();
  const f = await promisifyRequest(tx(db, STORE_FOLDERS).get(folderId));
  return f != null && f.deletedAt == null;
}

/**
 * Number of days a soft-deleted item stays in the trash before it is
 * considered "expired". This value is purely informational; the trash UI
 * uses it to label items that have been sitting in trash for over this
 * many days. No automatic purge happens based on this value — the user
 * must press "Empty trash" or restore the items manually.
 */
export const TRASH_EXPIRY_DAYS_VALUE = 30;

/**
 * Pure helper: returns true if `deletedAt` is at least `days` days in the
 * past relative to `now` (default: Date.now()). Returns false for null /
 * invalid dates so non-trashed records never trigger the pill.
 */
export function isTrashExpired(deletedAt, now = Date.now(), days = TRASH_EXPIRY_DAYS_VALUE) {
  if (deletedAt == null) return false;
  const t = new Date(deletedAt).getTime();
  if (Number.isNaN(t)) return false;
  return now - t >= days * 24 * 60 * 60 * 1000;
}

/* ============================================================
   Trash / Soft-delete (Phase 1)
   ============================================================ */

/**
 * Return all soft-deleted conversations and folders, sorted newest first.
 * These are the items that live in the trash. Only used by the trash UI
 * (Phase 2) and by restore logic.
 */
export async function getTrashItems() {
  const [convs, folders] = await Promise.all([
    getAllConversations({ includeDeleted: true }),
    getAllFolders({ includeDeleted: true }),
  ]);
  const trashConvs = convs
    .filter((c) => c.deletedAt != null)
    .sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt));
  const trashFolders = folders
    .filter((f) => f.deletedAt != null)
    .sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt));
  return { conversations: trashConvs, folders: trashFolders };
}

/**
 * Return every item that shares the same deleteBatchId.
 * The `rootId` parameter is the id of the folder that was originally deleted —
 * conversations and sub-folders in the trash that belong to this batch are
 * collected recursively.
 */
export async function getTrashBatch(rootId, batchId) {
  const { conversations: allConvs, folders: allFolders } = await getTrashItems();
  // Find the root folder entry (its own id == batchId is not literally true;
  // we look it up by batchId + id so the caller passes rootId for clarity).
  const rootFolder = allFolders.find((f) => f.id === rootId && f.deleteBatchId === batchId);
  if (!rootFolder) return { conversations: [], folders: [] };

  // Collect all sub-folders in this batch recursively.
  const batchFolderIds = new Set([rootFolder.id]);
  function collectSubFolders(parentId) {
    for (const f of allFolders) {
      if (f.parentId === parentId && f.deleteBatchId === batchId && !batchFolderIds.has(f.id)) {
        batchFolderIds.add(f.id);
        collectSubFolders(f.id);
      }
    }
  }
  collectSubFolders(rootFolder.id);

  const batchFolders = allFolders.filter((f) => batchFolderIds.has(f.id));
  const batchConvIds = new Set(batchFolders.map((f) => f.id));
  const batchConvs = allConvs.filter(
    (c) => c.deleteBatchId === batchId || (c.folderId != null && batchConvIds.has(c.folderId))
  );
  return { conversations: batchConvs, folders: batchFolders };
}

/* ============================================================
   Soft-delete
   ============================================================ */

/**
 * Mint a new deleteBatchId. All items that share the same deleteBatchId
 * were dropped in the same user-initiated deletion event, so they appear
 * together in one recycle-bin card.
 *
 * A single insertion point keeps the format consistent across every soft-
 * delete code path (single conv, folder cascade, multi-select) and makes
 * the format trivial to evolve later (e.g. add a `kind` prefix).
 */
function mintBatchId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/**
 * Soft-delete a single conversation. Marks it with deletedAt and a
 * batchId so it can be individually restored. The original folderId is
 * preserved unchanged — it records where the item came from.
 *
 * @param {number} id
 * @param {{ batchId?: string }} [opts]
 *   `batchId` lets the caller group multiple soft-deletes into a single
 *   recycle-bin card (e.g. dataList multi-select reuses one batchId for
 *   every selected conversation + folder so the whole selection lands in
 *   one card). When omitted, a fresh batchId is minted — single-item
 *   delete paths (dataDetail, etc.) keep their "one card per delete"
 *   behaviour.
 */
export async function softDeleteConversation(id, { batchId } = {}) {
  const db = await initDB();
  const rec = await promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
  if (!rec) throw new Error(`Conversation ${id} not found`);
  if (rec.deletedAt != null) return rec; // already soft-deleted, no-op
  rec.deletedAt = new Date().toISOString();
  rec.deleteBatchId = batchId ?? mintBatchId();
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(rec));
  return rec;
}

/**
 * Soft-delete a folder and everything inside it (sub-folders + conversations).
 * All items in the cascade receive the SAME batchId so they can be restored
 * as a unit. Items already soft-deleted are skipped — they belong to a
 * different batch and will not be re-tagged.
 *
 * @param {number} id
 * @param {{ batchId?: string }} [opts]
 *   `batchId` lets the caller group this folder cascade into a larger
 *   deletion event (e.g. dataList multi-select reuses one batchId for
 *   every selected conversation + folder). When omitted, a fresh batchId
 *   is minted — single-folder delete paths (folderDialog, etc.) keep
 *   their "one card per delete" behaviour.
 *
 * @returns {string|undefined} The batchId used. The caller can rely on
 *   this to chain additional soft-deletes into the same card.
 */
export async function softDeleteFolder(id, { batchId } = {}) {
  const db = await initDB();
  const folder = await promisifyRequest(tx(db, STORE_FOLDERS).get(id));
  if (!folder) throw new Error(`Folder ${id} not found`);
  if (folder.deletedAt != null) return folder.deleteBatchId; // already soft-deleted, no-op

  const finalBatchId = batchId ?? mintBatchId();
  const now = new Date().toISOString();

  // Collect the active subtree (excludes already-soft-deleted items).
  const folderTree = await getFolderTree();
  const folderIds = collectDescendantIds(folderTree, id);
  const folderIdSet = new Set(folderIds);

  // Mark every active sub-folder with deletedAt + batchId.
  const storeFolders = tx(db, STORE_FOLDERS, 'readwrite');
  for (const fid of folderIds) {
    const f = await promisifyRequest(storeFolders.get(fid));
    if (f && f.deletedAt == null) {
      f.deletedAt = now;
      f.deleteBatchId = finalBatchId;
      await promisifyRequest(storeFolders.put(f));
    }
  }

  // Mark every active conversation inside the subtree.
  const allConvs = await getAllConversations(); // uses default: includeDeleted=false
  const storeConvs = tx(db, STORE_CONVERSATIONS, 'readwrite');
  for (const c of allConvs) {
    if (c.deletedAt == null && c.folderId != null && folderIdSet.has(c.folderId)) {
      c.deletedAt = now;
      c.deleteBatchId = finalBatchId;
      await promisifyRequest(storeConvs.put(c));
    }
  }

  return finalBatchId;
}

/* ============================================================
   Restore
   ============================================================ */

/**
 * Restore a single soft-deleted conversation.
 * After clearing deletedAt / deleteBatchId, checks whether the original
 * parent folder is still active; if not, moves the item to unfiled (null).
 */
export async function restoreConversation(id) {
  const db = await initDB();
  const rec = await promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
  if (!rec) throw new Error(`Conversation ${id} not found`);
  if (rec.deletedAt == null) return rec; // not deleted, no-op

  const parentActive = await isFolderActive(rec.folderId);
  if (!parentActive) {
    rec.folderId = null; // parent gone → move to unfiled
  }
  rec.deletedAt = null;
  rec.deleteBatchId = null;
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(rec));
  return rec;
}

/**
 * Restore a single soft-deleted folder.
 * After clearing deletedAt / deleteBatchId, checks whether the original
 * parent folder is still active; if not, moves the folder to root level.
 */
export async function restoreFolder(id) {
  const db = await initDB();
  const folder = await promisifyRequest(tx(db, STORE_FOLDERS).get(id));
  if (!folder) throw new Error(`Folder ${id} not found`);
  if (folder.deletedAt == null) return; // not deleted, no-op

  const parentActive = await isFolderActive(folder.parentId);
  if (!parentActive) {
    folder.parentId = null; // parent gone → move to root
  }
  folder.deletedAt = null;
  folder.deleteBatchId = null;
  await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').put(folder));
}

/**
 * Restore all items sharing the same batchId. Operates in two steps:
 *   Step 1 – clear deletedAt / deleteBatchId for every item in the batch.
 *   Step 2 – walk the restored items; move any whose parent is not active
 *             to root / unfiled.
 * This two-step approach ensures no item is incorrectly placed in unfiled
 * simply because its parent was restored in step 1 but not yet committed.
 */
export async function restoreBatch(batchId) {
  const db = await initDB();

  // Step 1: clear deletion markers for all batch members.
  // IndexedDB transactions auto-commit on the next microtask after the
  // last synchronous request. Awaiting each put in turn would let the
  // browser commit and close the transaction before the next loop
  // iteration, throwing TransactionInactiveError. So we open one
  // readwrite transaction, dispatch every put synchronously, then wait
  // for the single oncomplete event before resolving.
  const [convs, folders] = await Promise.all([
    getAllConversations({ includeDeleted: true }),
    getAllFolders({ includeDeleted: true }),
  ]);
  const batchConvs = convs.filter((c) => c.deleteBatchId === batchId);
  const batchFolders = folders.filter((f) => f.deleteBatchId === batchId);

  await new Promise((resolve, reject) => {
    if (batchConvs.length === 0 && batchFolders.length === 0) {
      resolve();
      return;
    }
    const stores = [];
    if (batchConvs.length > 0) stores.push(STORE_CONVERSATIONS);
    if (batchFolders.length > 0) stores.push(STORE_FOLDERS);
    const transaction = db.transaction(stores, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('restoreBatch transaction aborted'));
    if (batchConvs.length > 0) {
      const storeConvs = transaction.objectStore(STORE_CONVERSATIONS);
      for (const c of batchConvs) {
        c.deletedAt = null;
        c.deleteBatchId = null;
        storeConvs.put(c);
      }
    }
    if (batchFolders.length > 0) {
      const storeFolders = transaction.objectStore(STORE_FOLDERS);
      for (const f of batchFolders) {
        f.deletedAt = null;
        f.deleteBatchId = null;
        storeFolders.put(f);
      }
    }
  });

  // Step 2: check each restored item's parent is still active; fix if not.
  // Each await can invalidate a transaction, so we re-open one per item.
  for (const c of batchConvs) {
    const active = await isFolderActive(c.folderId);
    if (!active) {
      // Re-open a fresh transaction after the await boundary.
      const latest = await promisifyRequest(tx(db, STORE_CONVERSATIONS).get(c.id));
      latest.folderId = null;
      await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(latest));
    }
  }
  for (const f of batchFolders) {
    const active = await isFolderActive(f.parentId);
    if (!active) {
      // Re-open a fresh transaction after the await boundary.
      const latest = await promisifyRequest(tx(db, STORE_FOLDERS).get(f.id));
      latest.parentId = null;
      await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').put(latest));
    }
  }
}

/* ============================================================
   Auto-purge (30-day item expiry)
   ============================================================ */

/**
 * Permanently delete every record whose `deletedAt` is older than
 * TRASH_EXPIRY_DAYS_VALUE days. Items are evaluated independently; there
 * is no longer an "atomic batch" requirement.
 *
 * The previous implementation purged whole batches when (and only when)
 * every member had expired, which meant a single restored item could
 * keep an entire batch alive forever. Within a single card the records
 * share a batchId, so in practice they expire together; the change here
 * just removes the "all or nothing" coupling so unrelated deletion
 * events that happen to land in the same batch never block each other.
 *
 * Called automatically on app startup; never auto-runs while the user is
 * looking at the trash UI (the caller can gate on settings.busy).
 */
export async function purgeExpiredTrashBatches(now = Date.now()) {
  const { conversations, folders } = await getTrashItems();

  // Item-level expiry: each record independently checks its own deletedAt.
  const expiredConvs = conversations.filter((c) => isTrashExpired(c.deletedAt, now));
  const expiredFolders = folders.filter((f) => isTrashExpired(f.deletedAt, now));

  // hardDeleteFolderDeep already deletes every conversation inside the
  // expired folder's subtree, so we only need to hard-delete conversations
  // that live OUTSIDE any expired folder. Conversations inside an expired
  // folder go away with the folder cascade.
  const expiredFolderIds = new Set(expiredFolders.map((f) => f.id));
  const expiredConvsOutsideFolders = expiredConvs.filter(
    (c) => c.folderId == null || !expiredFolderIds.has(Number(c.folderId))
  );

  if (expiredConvsOutsideFolders.length > 0) {
    await hardDeleteConversations(expiredConvsOutsideFolders.map((c) => c.id));
  }
  for (const folder of expiredFolders) {
    await hardDeleteFolderDeep(folder.id);
  }

  // `purgedBatchIds` reports the distinct deleteBatchIds that contained
  // at least one expired record — useful for the auto-purge banner so
  // the user can see roughly how many deletion events were cleaned up.
  const purgedBatchIds = Array.from(new Set([
    ...expiredFolders.map((f) => f.deleteBatchId).filter((x) => x != null),
    ...expiredConvs.map((c) => c.deleteBatchId).filter((x) => x != null),
  ]));

  return {
    purgedBatchIds,
    purgedConversations: expiredConvs.length,
    purgedFolders: expiredFolders.length,
  };
}

/* ============================================================
   Hard-delete (permanent removal — only called by trash UI)
   ============================================================ */

/**
 * Permanently delete a single conversation. Only used by the trash UI
 * (Empty trash / Delete permanently actions).
 */
export async function hardDeleteConversation(id) {
  const db = await initDB();
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').delete(id));
  return id;
}

/**
 * Permanently delete a single folder (non-recursive). Used only by the trash
 * UI. For recursive hard-delete of an entire subtree, use hardDeleteFolderDeep.
 */
export async function hardDeleteFolder(id) {
  const db = await initDB();
  await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').delete(id));
  return id;
}

/**
 * Permanently delete a folder subtree AND every conversation inside it.
 * Used only by the trash UI. Order matters: conversations first, then
 * folders (deepest first), so we never leave orphan references.
 */
export async function hardDeleteFolderDeep(folderId) {
  const folderTree = await getFolderTree();
  const folderIds = collectDescendantIds(folderTree, folderId);
  const folderIdSet = new Set(folderIds);
  const allConvs = await getAllConversations({ includeDeleted: true });
  const conversationIds = allConvs
    .filter((c) => c.folderId != null && folderIdSet.has(c.folderId))
    .map((c) => c.id);

  const db = await initDB();
  if (conversationIds.length > 0) {
    const store = tx(db, STORE_CONVERSATIONS, 'readwrite');
    for (const id of conversationIds) {
      await promisifyRequest(store.delete(id));
    }
  }
  const depthOf = (id) => {
    let d = 0;
    let cur = folderTree.byId.get(id);
    while (cur && cur.parentId) {
      d += 1;
      cur = folderTree.byId.get(cur.parentId);
    }
    return d;
  };
  const sortedFolders = folderIds.slice().sort((a, b) => depthOf(b) - depthOf(a));
  const store = tx(db, STORE_FOLDERS, 'readwrite');
  for (const fid of sortedFolders) {
    await promisifyRequest(store.delete(fid));
  }
  return { deletedFolders: sortedFolders.length, deletedConversations: conversationIds.length };
}

/**
 * Permanently delete multiple conversations.
 */
export async function hardDeleteConversations(ids) {
  const db = await initDB();
  const store = tx(db, STORE_CONVERSATIONS, 'readwrite');
  for (const id of ids) {
    await promisifyRequest(store.delete(id));
  }
  return ids.length;
}

/**
 * Get every folder whose parentId matches the given value. Used by addFolder()
 * to compute sibling ordering.
 */
async function getFoldersByParent(parentId) {
  const all = await getAllFolders();
  return all
    .filter((f) => (f.parentId || null) === (parentId || null))
    .sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
}

/**
 * Count conversations inside a folder (NOT recursive). Used by settings to
 * render usage info on each folder row.
 */
export async function getFolderUsageCount(folderId) {
  const all = await getAllConversations();
  return all.filter((c) => (c.folderId || null) === (folderId || null)).length;
}

/**
 * Return a Map of folderId -> conversation count for ALL conversations in the
 * database (unfiltered by scope). This is the correct source for rendering
 * folder card item counts in the data list, because those counts must not
 * be influenced by the current scope filter (which only shows a subset of
 * conversations).
 *
 * Keys are numbers (folder id) or the sentinel '__unfiled__' for unfiled items.
 * Callers should ignore the '__unfiled__' entry when rendering folder cards,
 * since folder cards represent folders, not the unfiled zone.
 */
export async function getConversationFolderCounts() {
  const all = await getAllConversations();
  const counts = new Map();
  for (const c of all) {
    const fid = c.folderId == null ? '__unfiled__' : c.folderId;
    counts.set(fid, (counts.get(fid) || 0) + 1);
  }
  return counts;
}

/**
 * Return every folder augmented with two counts:
 *   - `itemCount`: conversations filed DIRECTLY under this folder
 *                  (does not recurse into subfolders; matches what the
 *                   user sees when they click into the folder).
 *   - `subfolderCount`: number of DIRECT child folders.
 *
 * Sorted by (parentId, order, id) so callers can rebuild the tree in the
 * same order it was created.
 */
export async function getFoldersWithUsage({ includeDeleted = false } = {}) {
  const [folders, convs] = await Promise.all([
    getAllFolders({ includeDeleted }),
    getAllConversations({ includeDeleted }),
  ]);

  // Direct conversation count per folder id.
  const directItemCount = new Map();
  for (const c of convs) {
    if (c.folderId == null) continue;
    directItemCount.set(c.folderId, (directItemCount.get(c.folderId) || 0) + 1);
  }

  // Direct child folder count per parent id.
  const directChildCount = new Map();
  for (const f of folders) {
    if (f.parentId == null) continue;
    directChildCount.set(f.parentId, (directChildCount.get(f.parentId) || 0) + 1);
  }

  return folders
    .slice()
    .sort((a, b) => {
      const ap = a.parentId || 0;
      const bp = b.parentId || 0;
      if (ap !== bp) return ap - bp;
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    })
    .map((f) => ({
      ...f,
      itemCount: directItemCount.get(f.id) || 0,
      subfolderCount: directChildCount.get(f.id) || 0,
    }));
}

/**
 * Flatten a hierarchical folder list into a pre-order list of
 * `{ folder, depth }` entries. Siblings are sorted by `order` then `id`
 * for stability across calls.
 *
 * Used by multiple UI surfaces (settings tree, batch move picker, folder
 * selector) so keeping it in one place keeps all of them in sync.
 *
 * @param {Array<object>} folders  flat list from getAllFolders/getFoldersWithUsage
 * @param {object} [opts]
 * @param {number|null} [opts.rootId=null]  start from this parent; null = roots
 * @returns {Array<{folder: object, depth: number}>}
 */
export function flattenFolderTree(folders, { rootId = null } = {}) {
  const out = [];
  const byParent = new Map();
  for (const f of folders) {
    const pid = f.parentId || null;
    if (!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(f);
  }
  // Sort siblings once (reused across recursion).
  for (const [, kids] of byParent) {
    kids.sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
  }
  function walk(parentId, depth) {
    const kids = byParent.get(parentId) || [];
    for (const k of kids) {
      out.push({ folder: k, depth });
      walk(k.id, depth + 1);
    }
  }
  walk(rootId, 0);
  return out;
}

/**
 * Check whether `candidateId` lives in the subtree rooted at `rootId`
 * (inclusive). Reuses isFolderDescendantOf but doesn't require a pre-built
 * tree; useful when only a flat folder list is available.
 */
export function collectDescendantIdsFromList(folders, rootId) {
  const byParent = new Map();
  for (const f of folders) {
    const pid = f.parentId || null;
    if (!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(f.id);
  }
  const out = [rootId];
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift();
    const kids = byParent.get(cur) || [];
    for (const k of kids) {
      out.push(k);
      queue.push(k);
    }
  }
  return out;
}

/**
 * Move a folder under a new parent. `newParentId === null` moves it to the
 * root. The new parent's sibling ordering is recomputed so the moved folder
 * lands at the end (consistent with how addFolder behaves).
 *
 * Refuses to move a folder into itself or any of its own descendants -
 * the caller can rely on this throwing for invalid moves.
 */
export async function moveFolder(folderId, newParentId) {
  if (newParentId === folderId) {
    throw new Error('A folder cannot be its own parent.');
  }
  if (newParentId != null) {
    const folders = await getAllFolders();
    const subtree = new Set(collectDescendantIdsFromList(folders, folderId));
    if (subtree.has(newParentId)) {
      throw new Error('Cannot move a folder into its own subtree.');
    }
  }
  const allFolders = await getAllFolders();
  const siblings = allFolders.filter((f) => (f.parentId || null) === (newParentId || null) && f.id !== folderId);
  const maxOrder = siblings.reduce((m, f) => (typeof f.order === 'number' && f.order > m ? f.order : m), -1);
  return updateFolder(folderId, { parentId: newParentId == null ? null : newParentId, order: maxOrder + 1 });
}

/**
 * Batch move folders under a new parent. Reuses moveFolder() so the
 * self-cycle / descendant-subtree rules stay in one place. Each id is
 * validated individually:
 *   - If moving folderId X into folderId Y would create a cycle (because
 *     Y is X itself or lives under X's subtree), X is recorded under
 *     `conflicting` with the validator's error message and SKIPPED.
 *   - Other ids in the same call are still attempted.
 *
 * Why per-id rather than all-or-nothing: callers may still move the
 * non-conflicting siblings so the user's intent is honored, while
 * surfacing the conflicting ids for a follow-up prompt.
 *
 * Writes are serial so the caller can surface a precise failures list if
 * IndexedDB rejects any record.
 *
 * @param {number[]} folderIds
 * @param {number|null} newParentId
 * @returns {Promise<{moved:number, failures:Array<{id:number,error:Error}>, conflicting:Array<{id:number,error:Error}>}>}
 */
export async function moveFoldersToFolder(folderIds, newParentId) {
  const moved = [];
  const failures = [];
  const conflicting = [];
  for (const id of folderIds) {
    try {
      await moveFolder(id, newParentId == null ? null : Number(newParentId));
      moved.push(id);
    } catch (err) {
      // moveFolder() throws on cycle / descendant-subtree. We treat those
      // as "conflicting" (the user can choose to skip them) and any other
      // error as a hard failure.
      const msg = (err && err.message) || '';
      if (msg.includes('own subtree') || msg.includes('own parent')) {
        conflicting.push({ id, error: err });
      } else {
        failures.push({ id, error: err });
      }
    }
  }
  return { moved: moved.length, failures, conflicting };
}

/**
 * Build a folder id -> folder map and an id -> [child folder ids] tree from
 * the flat list. Used by the list page to render breadcrumbs and children.
 */
export async function getFolderTree() {
  const folders = await getAllFolders();
  const byId = new Map();
  const childrenOf = new Map();
  for (const f of folders) {
    byId.set(f.id, { ...f });
    const pid = f.parentId || null;
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(f.id);
  }
  return { byId, childrenOf };
}

/**
 * Collect every folder id in the subtree rooted at `rootId` (inclusive). Used
 * by the list page to scope "current folder + descendants" searches.
 */
export function collectDescendantIds(folderTree, rootId) {
  const out = [rootId];
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift();
    const kids = folderTree.childrenOf.get(current) || [];
    for (const k of kids) {
      out.push(k);
      queue.push(k);
    }
  }
  return out;
}

/**
 * Build the breadcrumb chain (root -> ... -> current) for a given folder id.
 * Returns an empty array for root (parentId === null).
 */
export function buildBreadcrumb(folderTree, folderId) {
  if (!folderId) return [];
  const chain = [];
  let cur = folderTree.byId.get(folderId);
  while (cur) {
    chain.unshift({ id: cur.id, name: cur.name, color: cur.color });
    cur = cur.parentId ? folderTree.byId.get(cur.parentId) : null;
  }
  return chain;
}

/**
 * Return true if `candidateId` is `targetId` itself or a descendant of it.
 * Used by the folder picker to prevent moving a folder into its own subtree.
 */
export function isFolderDescendantOf(folderTree, candidateId, targetId) {
  if (candidateId === targetId) return true;
  const queue = [targetId];
  while (queue.length > 0) {
    const cur = queue.shift();
    const kids = folderTree.childrenOf.get(cur) || [];
    for (const k of kids) {
      if (k === candidateId) return true;
      queue.push(k);
    }
  }
  return false;
}

/**
 * Compute the set of conversation ids / sub-folder ids that will be affected
 * if we cascade from `folderId`. Active-only by default — already-soft-deleted
 * items are not included (they belong to a different batch and should not be
 * re-tagged when their parent folder is soft-deleted).
 *
 * Walks the folder subtree and gathers every active conversation whose
 * folderId matches any folder in the subtree. The caller is expected to
 *   1) show a confirm dialog with these counts;
 *   2) on confirm, soft-delete the conversations and the folders.
 */
export async function cascadeCollect(folderId) {
  const folderTree = await getFolderTree();
  const folderIds = collectDescendantIds(folderTree, folderId);
  const folderIdSet = new Set(folderIds);
  // getAllConversations() uses default (includeDeleted: false) → already
  // excludes soft-deleted items, exactly what we want for the cascade.
  const allConvs = await getAllConversations();
  const conversationIds = allConvs
    .filter((c) => c.folderId != null && folderIdSet.has(c.folderId))
    .map((c) => c.id);
  return { folderIds, conversationIds };
}

/**
 * Deep-copy a folder subtree. Each data record inside becomes a brand-new
 * conversation (fresh id, fresh createdAt, localized copy suffix). Each folder
 * becomes a brand-new folder sharing the same parent as the source.
 * Returns the id of the new root folder so callers can navigate there.
 */
export async function copyFolderDeep(folderId) {
  const folderTree = await getFolderTree();
  const original = folderTree.byId.get(folderId);
  if (!original) throw new Error(`Folder ${folderId} not found`);

  // Build id map (old -> new) by walking in BFS order, creating parent
  // folders before children.
  const idMap = new Map();
  const queue = [{ oldId: folderId, parentId: original.parentId || null }];
  while (queue.length > 0) {
    const { oldId, parentId } = queue.shift();
    if (idMap.has(oldId)) continue;
    const src = folderTree.byId.get(oldId);
    if (!src) continue;
    const newFolder = await addFolder({
      name: src.name + ' ' + t('common.copySuffix'),
      parentId,
      color: src.color,
    });
    idMap.set(oldId, newFolder.id);
    const childIds = folderTree.childrenOf.get(oldId) || [];
    for (const cid of childIds) {
      queue.push({ oldId: cid, parentId: newFolder.id });
    }
  }

  // Now copy conversations: every data whose folderId is in idMap.keys()
  // becomes a new record under the corresponding new folder.
  // Only process conversations that belong to folders in the subtree being copied;
  // skip unfiled items (folderId === null) and items in unrelated folders.
  const allConvs = await getAllConversations();
  const oldIdSet = new Set(idMap.keys());
  for (const conv of allConvs) {
    if (conv.folderId == null || !oldIdSet.has(conv.folderId)) continue;
    const clonedTurns = (conv.conversations || []).map((t) => ({
      role: t.role || 'user',
      content: t.content || '',
      thinking: t.thinking || '',
    }));
    const clonedTags = Array.isArray(conv.tags) ? conv.tags.slice() : [];
    await addConversation({
      title: (conv.title || t('common.untitled')) + ' ' + t('common.copySuffix'),
      systemPrompt: conv.systemPrompt || '',
      conversations: clonedTurns,
      tags: clonedTags,
      starRating: typeof conv.starRating === 'number' ? conv.starRating : 0,
      trained: !!conv.trained,
      folderId: idMap.get(conv.folderId),
      createdAt: new Date().toISOString(),
    });
  }
  return idMap.get(folderId);
}

/**
 * Move a set of conversations to a folder. folderId === null moves them out
 * to "unfiled". This is the bulk-move primitive used by the multi-select
 * "Move to folder" action; the caller can pass either existing ids or
 * freshly-copied ids.
 *
 * Writes are done serially (one put per id) so the caller gets a precise
 * `failures` list when the underlying IDB store rejects some records.
 * Returns the same shape callers used to get (a count) for backwards
 * compatibility, plus an explicit `failures` array.
 */
export async function moveConversationsToFolder(ids, folderId) {
  const db = await initDB();
  // Append moved items at the end of the destination scope's manual order
  // so a drag sort inside the target folder shows them last, not interleaved
  // at stale positions carried over from the source folder. Read first, then
  // open the write transaction: awaiting between writes would let the
  // readwrite transaction auto-commit.
  const destFolder = (folderId === undefined || folderId === null) ? null : folderId;
  const all = await promisifyRequest(tx(db, STORE_CONVERSATIONS).getAll());
  let nextOrder = all
    .filter((c) => c.deletedAt == null && (c.folderId == null ? null : c.folderId) === destFolder)
    .reduce((max, c) => (typeof c.manualOrder === 'number' && c.manualOrder > max ? c.manualOrder : max), -1) + 1;
  const store = tx(db, STORE_CONVERSATIONS, 'readwrite');
  const failures = [];
  let moved = 0;
  for (const id of ids) {
    const rec = await promisifyRequest(store.get(id));
    if (!rec) {
      failures.push({ id, error: new Error(`Conversation ${id} not found`) });
      continue;
    }
    rec.folderId = destFolder;
    rec.manualOrder = nextOrder;
    nextOrder += 1;
    try {
      await promisifyRequest(store.put(rec));
      moved += 1;
    } catch (err) {
      failures.push({ id, error: err });
    }
  }
  if (failures.length > 0) {
    const err = new Error(
      `Failed to move ${failures.length} of ${ids.length} conversation${ids.length === 1 ? '' : 's'}.`
    );
    err.failures = failures;
    err.moved = moved;
    throw err;
  }
  return moved;
}

/**
 * Set a single conversation's folderId. Used by dataDetail.js save handler.
 */
export async function setConversationFolder(id, folderId) {
  const db = await initDB();
  const rec = await promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
  if (!rec) throw new Error(`Conversation ${id} not found`);
  const destFolder = (folderId === undefined || folderId === null) ? null : folderId;
  if ((rec.folderId == null ? null : rec.folderId) !== destFolder) {
    // Landing in a new scope: append after its current last manual position.
    const all = await promisifyRequest(tx(db, STORE_CONVERSATIONS).getAll());
    const maxOrder = all
      .filter((c) => c.id !== id && c.deletedAt == null
        && (c.folderId == null ? null : c.folderId) === destFolder)
      .reduce((max, c) => (typeof c.manualOrder === 'number' && c.manualOrder > max ? c.manualOrder : max), -1);
    rec.manualOrder = maxOrder + 1;
  }
  rec.folderId = destFolder;
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(rec));
  return rec;
}

/* ============================================================
   APIs CRUD (v8+)
   ============================================================ */

// Allowed values for `protocol`. Anything else in a stored record is
// treated as unknown and surfaces in the UI as "other".
export const API_PROTOCOLS = ['openai', 'anthropic', 'gemini'];

// Allowed values for `icon`. Stored as short ASCII tags (letters + digits)
// so we don't depend on emoji availability across browsers / OSes. The
// UI renders a glyph swatch from a fixed lookup table.
export const API_ICON_TAGS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

// Allowed range for `temperature`. Most providers clamp to 0–2; some allow
// higher. We pick 0–2 as the universal default; users on providers that
// accept more can still type a value outside that range in the future
// once we expose that, but the slider itself stops at 2.
const API_TEMPERATURE_MIN = 0;
const API_TEMPERATURE_MAX = 2;

function normalizeApi(data) {
  const protocol = API_PROTOCOLS.includes(data.protocol) ? data.protocol : 'openai';
  const temperatureNum = Number(data.temperature);
  const temperature = Number.isFinite(temperatureNum)
    ? Math.min(API_TEMPERATURE_MAX, Math.max(API_TEMPERATURE_MIN, temperatureNum))
    : 1.0;
  // Context limit is optional. `contextLimitSource` records whether the
  // number was auto-suggested from the model list ('auto') or typed by
  // the user ('manual'), so a manual value is never silently overwritten
  // by a later suggestion.
  const limitNum = Number(data.contextLimit);
  const contextLimit = Number.isFinite(limitNum) && limitNum > 0
    ? Math.round(limitNum)
    : null;
  const contextLimitSource = data.contextLimitSource === 'manual' ? 'manual' : 'auto';
  return {
    name: (data.name || '').toString().trim() || 'Untitled API',
    color: (data.color || DEFAULT_COLOR).toString(),
    icon: API_ICON_TAGS.includes(data.icon) ? data.icon : 'A',
    protocol,
    baseUrl: (data.baseUrl || '').toString(),
    apiKey: (data.apiKey || '').toString(),
    temperature,
    stream: !!data.stream,
    thinking: !!data.thinking,
    model: (data.model || '').toString(),
    contextLimit,
    contextLimitSource,
    createdAt: data.createdAt || new Date().toISOString(),
  };
}

export async function addAPI(data) {
  const db = await initDB();
  const record = normalizeApi(data);
  const id = await promisifyRequest(tx(db, STORE_APIS, 'readwrite').add(record));
  return { ...record, id };
}

export async function getAllAPIs() {
  const db = await initDB();
  const all = await promisifyRequest(tx(db, STORE_APIS).getAll());
  return all.slice().sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    if (ta !== tb) return ta - tb;
    return (a.id || 0) - (b.id || 0);
  });
}

export async function getAPI(id) {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_APIS).get(Number(id)));
}

export async function updateAPI(id, data) {
  const db = await initDB();
  const existing = await getAPI(id);
  if (!existing) throw new Error(`API ${id} not found`);
  const merged = normalizeApi({ ...existing, ...data });
  await promisifyRequest(tx(db, STORE_APIS, 'readwrite').put({ ...merged, id }));
  return { ...merged, id };
}

export async function deleteAPI(id) {
  const db = await initDB();
  await promisifyRequest(tx(db, STORE_APIS, 'readwrite').delete(Number(id)));
  // If this id was the primary or secondary slot, clear it so the UI
  // shows "Not configured" again. We don't cascade-delete conversation
  // data — past exports stay intact.
  const settings = await getAppSettings();
  const patch = {};
  if (settings.primaryApiId === Number(id)) patch.primaryApiId = null;
  if (settings.secondaryApiId === Number(id)) patch.secondaryApiId = null;
  if (Object.keys(patch).length > 0) {
    await updateAppSettings(patch);
  }
  return Number(id);
}

/* ============================================================
   App settings (v8+) — single-record store for global prefs
   ============================================================ */

/**
 * Single record key for the app_settings store. We use a string key instead
 * of just leaning on the store's keyPath="key" to make future per-domain
 * settings easy to add (e.g. "ui", "export", ...) without a schema break.
 */
const APP_SETTINGS_KEY = 'app';

const DEFAULT_APP_SETTINGS = {
  primaryApiId: null,
  secondaryApiId: null,
  // Interface language ('en' | 'zh-CN' | 'zh-TW'). `null` means the user
  // never picked one, so the browser language is used at startup.
  language: null,
  // User-editable model context-window catalogue. `null` means "not
  // customized yet" — the seed defaults are used instead.
  contextLimits: null,
};

export async function getAppSettings() {
  const db = await initDB();
  const rec = await promisifyRequest(tx(db, STORE_APP_SETTINGS).get(APP_SETTINGS_KEY));
  if (!rec) return { ...DEFAULT_APP_SETTINGS };
  // Defensive: tolerate missing fields when bumping the schema later.
  return {
    ...DEFAULT_APP_SETTINGS,
    ...rec,
  };
}

/**
 * Patch the app settings record with a partial update. Merged onto the
 * existing record so passing just `{ primaryApiId: 3 }` won't accidentally
 * wipe `secondaryApiId`. Missing fields fall back to defaults.
 */
export async function updateAppSettings(patch) {
  const db = await initDB();
  const existing = await getAppSettings();
  const merged = {
    ...existing,
    ...patch,
    key: APP_SETTINGS_KEY,
    updatedAt: new Date().toISOString(),
  };
  await promisifyRequest(tx(db, STORE_APP_SETTINGS, 'readwrite').put(merged));
  // Strip the `key` field from the response so callers don't see the
  // internal storage detail.
  const { key, updatedAt, ...rest } = merged;
  void key;
  void updatedAt;
  return rest;
}

/* ============================================================
   Model context limits
   ============================================================
   A user-editable reference catalogue of model context windows,
   stored inside the app_settings record under `contextLimits`.
   When the user has never customized it, the seeded defaults are
   returned instead (and are not written to storage until an edit
   happens).
*/

/**
 * Get the model context-limit groups, sorted largest-first.
 * `null` in storage means "never customized" — the seed defaults are
 * returned in that case. An empty array means the user deliberately
 * removed every group, and is honoured as such.
 * @returns {Promise<Array<{id:string,limit:number,note:string,models:string[]}>>}
 */
export async function getContextLimits() {
  const settings = await getAppSettings();
  const stored = settings.contextLimits;
  if (stored === null || stored === undefined || !Array.isArray(stored)) {
    return sortContextGroups(cloneDefaults());
  }
  return sortContextGroups(normalizeContextGroups(stored));
}

/**
 * Persist the model context-limit groups. Normalizes the input (positive
 * integer limits, trimmed + de-duplicated model names) and stores it in
 * the app_settings record.
 */
export async function saveContextLimits(groups) {
  const normalized = sortContextGroups(normalizeContextGroups(groups));
  await updateAppSettings({ contextLimits: normalized });
  return normalized;
}

/**
 * Resolve the effective context ceiling for one API record.
 * Prefers the value stored on the record, falls back to a fuzzy catalogue
 * match (see services/contextLimits.js resolveApiContextLimit). Used by
 * dataCreate's AI assist over-budget guard.
 *
 * @param {object|null} api
 * @returns {Promise<{limit:number, source:string}|null>}
 */
export async function resolveEffectiveContextLimit(api) {
  if (!api) return null;
  let groups = [];
  try {
    groups = await getContextLimits();
  } catch (err) {
    console.warn('[db] resolveEffectiveContextLimit catalogue load failed:', err);
    groups = [];
  }
  return resolveApiContextLimit(api, groups);
}

/* ============================================================
   Backup / restore primitives
   ============================================================ */

/**
 * Snapshot every user-data store verbatim (including soft-deleted items
 * and the raw app_settings record). Used as the rollback point for a
 * Replace All restore: if the import fails halfway, the snapshot is fed
 * back through replaceAllData() to return to the exact pre-import state.
 */
export async function snapshotAllData() {
  const db = await initDB();
  const [conversations, folders, tags, apis] = await Promise.all([
    promisifyRequest(tx(db, STORE_CONVERSATIONS).getAll()),
    promisifyRequest(tx(db, STORE_FOLDERS).getAll()),
    promisifyRequest(tx(db, STORE_TAGS).getAll()),
    promisifyRequest(tx(db, STORE_APIS).getAll()),
  ]);
  const appSettings = await promisifyRequest(tx(db, STORE_APP_SETTINGS).get(APP_SETTINGS_KEY));
  return { conversations, folders, tags, apis, appSettings };
}

/**
 * Atomically replace every user-data store with the given records.
 * All stores are cleared and re-filled inside ONE readwrite transaction,
 * so IndexedDB guarantees all-or-nothing: if any put fails (quota,
 * constraint), the whole transaction aborts and nothing changes.
 *
 * Records keep their explicit ids, which keeps cross-references
 * (folderId, tag ids, API slot ids) valid within the payload.
 *
 * @param {{conversations?:object[], folders?:object[], tags?:object[],
 *          apis?:object[], appSettings?:object|null}} records
 */
export async function replaceAllData(records) {
  const db = await initDB();
  const stores = [
    STORE_CONVERSATIONS,
    STORE_FOLDERS,
    STORE_TAGS,
    STORE_APIS,
    STORE_APP_SETTINGS,
  ];
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('replaceAllData transaction aborted'));

    const replaceStore = (name, list) => {
      const store = transaction.objectStore(name);
      store.clear();
      for (const rec of list || []) store.put(rec);
    };
    replaceStore(STORE_CONVERSATIONS, records.conversations);
    replaceStore(STORE_FOLDERS, records.folders);
    replaceStore(STORE_TAGS, records.tags);
    replaceStore(STORE_APIS, records.apis);
    const settingsStore = transaction.objectStore(STORE_APP_SETTINGS);
    settingsStore.clear();
    if (records.appSettings) settingsStore.put(records.appSettings);
  });
}

/** Remove every user-data record in one transaction. */
export async function wipeAllData() {
  await replaceAllData({ conversations: [], folders: [], tags: [], apis: [], appSettings: null });
}
