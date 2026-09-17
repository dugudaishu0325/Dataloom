// js/services/db.js - IndexedDB service layer for DataLoom
// Provides CRUD operations for conversations and tags.

const DB_NAME = 'dataloom_db';
const DB_VERSION = 4;

// Object store names
export const STORE_CONVERSATIONS = 'conversations';
export const STORE_TAGS = 'tags';
export const STORE_FOLDERS = 'folders';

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
      } else if (event.oldVersion < 4) {
        // Pre-existing conversations store from v3 - ensure folderId index exists.
        const tx = event.target.transaction;
        const convStore = tx.objectStore(STORE_CONVERSATIONS);
        if (!convStore.indexNames.contains('folderId')) {
          convStore.createIndex('folderId', 'folderId', { unique: false });
        }
      }

      // --- Tags ---
      if (!db.objectStoreNames.contains(STORE_TAGS)) {
        const store = db.createObjectStore(STORE_TAGS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('name', 'name', { unique: true });
      }

      // --- Folders (v4) ---
      if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
        const store = db.createObjectStore(STORE_FOLDERS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('parentId', 'parentId', { unique: false });
        store.createIndex('name', 'name', { unique: false });
        store.createIndex('order', 'order', { unique: false });
      }

      // Note: A prior version of this schema defined a `folders` object
      // store and a `folder` index on the conversations store. Those were
      // removed when we tore out the legacy free-text folder system. New
      // versions no longer reference them; users on the old schema simply
      // see the legacy store dropped on the next upgrade.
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

export async function updateConversation(id, data) {
  const db = await initDB();
  const existing = await getConversation(id);
  if (!existing) throw new Error(`Conversation ${id} not found`);
  const merged = normalizeConversation({ ...existing, ...data, id });
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(merged));
  return merged;
}

export async function deleteConversation(id) {
  const db = await initDB();
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').delete(id));
  return id;
}

/**
 * Deep copy an existing conversation into a brand-new record.
 * The new record gets a fresh id, current timestamp, and a '复制' suffix on the title.
 *
 * @param {number} id - source conversation id
 * @returns {Promise<object>} the newly created record
 */
export async function duplicateConversation(id) {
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
    title: (original.title || 'Untitled') + ' 复制',
    systemPrompt: original.systemPrompt || '',
    conversations: clonedTurns,
    tags: clonedTags,
    starRating: typeof original.starRating === 'number' ? original.starRating : 0,
    trained: !!original.trained,
    createdAt: new Date().toISOString(),
    // Preserve the original folder so the copy lands in the same location.
    folderId: (original.folderId === undefined || original.folderId === null) ? null : original.folderId,
  };

  return addConversation(payload);
}

export async function getConversation(id) {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
}

export async function getAllConversations() {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_CONVERSATIONS).getAll());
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
  const all = await getAllConversations();
  const matched = all.filter((item) => matchesFilter(item, filter));
  // Newest first so duplicates / newly created entries appear at the top.
  return matched.sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    return tb - ta;
  });
}

function matchesFilter(item, f) {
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

export async function batchDeleteConversations(ids) {
  const db = await initDB();
  const store = tx(db, STORE_CONVERSATIONS, 'readwrite');
  await Promise.all(ids.map((id) => promisifyRequest(store.delete(id))));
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

export async function addTag(name, color = '#E8C5C5') {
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
      addTag('Roleplay',   '#E8C5C5'),
      addTag('Tutorial',   '#BFD0DD'),
      addTag('Daily',      '#BFD4C5'),
      addTag('Fantasy',    '#CFC0D8'),
      addTag('Sci-Fi',     '#B8C5D6'),
      addTag('Romance',    '#E8C9B5'),
      addTag('Mystery',    '#E5DAB8'),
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
    color: data.color || '#E8C5C5',
    order: maxOrder + 1,
    createdAt: new Date().toISOString(),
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
  };
  await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').put({ ...merged, id }));
  return { ...merged, id };
}

export async function deleteFolder(id) {
  const db = await initDB();
  await promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').delete(id));
  return id;
}

export async function getFolder(id) {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_FOLDERS).get(id));
}

export async function getAllFolders() {
  const db = await initDB();
  return promisifyRequest(tx(db, STORE_FOLDERS).getAll());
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
export async function getFoldersWithUsage() {
  const [folders, convs] = await Promise.all([getAllFolders(), getAllConversations()]);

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
 * Compute the set of conversation ids that will be deleted if we cascade from
 * `folderId`. Walks the folder subtree and gathers every conversation whose
 * folderId matches any folder in the subtree. The caller is expected to:
 *   1) show a confirm dialog with these counts;
 *   2) on confirm, batch-delete the conversations and delete the folders.
 */
export async function cascadeCollect(folderId) {
  const folderTree = await getFolderTree();
  const folderIds = collectDescendantIds(folderTree, folderId);
  const folderIdSet = new Set(folderIds);
  const allConvs = await getAllConversations();
  const conversationIds = allConvs
    .filter((c) => c.folderId != null && folderIdSet.has(c.folderId))
    .map((c) => c.id);
  return { folderIds, conversationIds };
}

/**
 * Delete a folder subtree AND every conversation inside it. Returns counts so
 * the caller can show a toast. Order matters: conversations first, then
 * folders (children before parent), so we never leave orphan references.
 */
export async function cascadeDeleteFolder(folderId) {
  const { folderIds, conversationIds } = await cascadeCollect(folderId);
  // Delete conversations first.
  if (conversationIds.length > 0) {
    await batchDeleteConversations(conversationIds);
  }
  // Delete folders in reverse (deepest first) to avoid touching a parent
  // before its children.
  const folderTree = await getFolderTree();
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
  for (const fid of sortedFolders) {
    await deleteFolder(fid);
  }
  return { deletedFolders: sortedFolders.length, deletedConversations: conversationIds.length };
}

/**
 * Deep-copy a folder subtree. Each data record inside becomes a brand-new
 * conversation (fresh id, fresh createdAt, ' 复制' suffix). Each folder
 * becomes a brand-new folder sharing the same parent as the source.
 * Returns the id of the new root folder so callers can navigate there.
 */
export async function duplicateFolderDeep(folderId) {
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
      name: src.name + ' 复制',
      parentId,
      color: src.color,
    });
    idMap.set(oldId, newFolder.id);
    const childIds = folderTree.childrenOf.get(oldId) || [];
    for (const cid of childIds) {
      queue.push({ oldId: cid, parentId: newFolder.id });
    }
  }

  // Now duplicate conversations: every data whose folderId is in idMap.keys()
  // becomes a new record under the corresponding new folder.
  // Only process conversations that belong to folders in the subtree being duplicated;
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
      title: (conv.title || 'Untitled') + ' 复制',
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
 * freshly-duplicated ids.
 */
export async function moveConversationsToFolder(ids, folderId) {
  const db = await initDB();
  const store = tx(db, STORE_CONVERSATIONS, 'readwrite');
  await Promise.all(ids.map((id) => promisifyRequest(store.get(id)).then((rec) => {
    if (!rec) return null;
    rec.folderId = (folderId === undefined || folderId === null) ? null : folderId;
    return promisifyRequest(store.put(rec));
  })));
  return ids.length;
}

/**
 * Set a single conversation's folderId. Used by dataDetail.js save handler.
 */
export async function setConversationFolder(id, folderId) {
  const db = await initDB();
  const rec = await promisifyRequest(tx(db, STORE_CONVERSATIONS).get(id));
  if (!rec) throw new Error(`Conversation ${id} not found`);
  rec.folderId = (folderId === undefined || folderId === null) ? null : folderId;
  await promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').put(rec));
  return rec;
}

/* ============================================================
   Utility: clear all data (for development)
   ============================================================ */

export async function clearAll() {
  const db = await initDB();
  await Promise.all([
    promisifyRequest(tx(db, STORE_CONVERSATIONS, 'readwrite').clear()),
    promisifyRequest(tx(db, STORE_TAGS, 'readwrite').clear()),
    promisifyRequest(tx(db, STORE_FOLDERS, 'readwrite').clear()),
  ]);
}
