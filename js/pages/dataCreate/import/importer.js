// js/pages/dataCreate/import/importer.js - Bulk import: batch writer
//
// Writes a batch of parsed records into the database.
//
//   1. resolve the target folder (picked folder, or create/reuse by name)
//   2. resolve the shared tag names into tag ids (creating missing ones)
//   3. create one conversation per record, reporting progress as it goes
//
// A single failing record does not abort the batch: the failure is
// collected and the run continues, so one bad record cannot cost the user
// the other 99.

import { addConversation, addConversationsBatch, addFolder, addTag, getAllFolders, getAllTags } from '../../../services/db.js';
import { t } from '../../../i18n.js';

/** Longest title we derive from a record's body. */
const TITLE_MAX_LENGTH = 50;

/**
 * Resolve the folder the records will be written into.
 *
 * When a folder was picked explicitly it wins. Otherwise the name is
 * looked up among the existing ROOT-level (non-deleted) folders — since
 * creation happens at the root, reusing a same-named folder nested
 * elsewhere would silently file the batch into the wrong subtree — and
 * created at the root level when no root match exists.
 *
 * @param {{ folderId: number|null, folderName: string }} opts
 * @returns {Promise<number>} the folder id
 */
export async function resolveTargetFolder(opts = {}) {
  const pickedId = opts.folderId;
  if (pickedId != null) return Number(pickedId);

  const name = String(opts.folderName || '').trim();
  if (!name) throw new Error(t('importInput.folderNameRequired'));

  const folders = await getAllFolders();
  const existing = folders.find((f) => (f.parentId == null) && (f.name || '').trim() === name);
  if (existing) return existing.id;

  const created = await addFolder({ name });
  return created.id;
}

/**
 * Canonical key for a tag name: trimmed, lower-cased. Tag identity is
 * case-insensitive everywhere in the app (selector, AI-assist, db layer),
 * so this single predicate defines "same tag".
 *
 * @param {unknown} name
 * @returns {string} '' for empty names
 */
export function normalizeTagKey(name) {
  return String(name == null ? '' : name).trim().toLowerCase();
}

/**
 * Collect the distinct tag names a batch carries, de-duplicated by
 * normalized key while keeping the first-seen original casing (which is
 * what gets created in the database).
 *
 * @param {object[]} records
 * @returns {string[]}
 */
export function collectTagNames(records) {
  const list = Array.isArray(records) ? records : [];
  const byKey = new Map();
  for (const record of list) {
    for (const name of (record && record.tags) || []) {
      const key = normalizeTagKey(name);
      if (key && !byKey.has(key)) byKey.set(key, String(name).trim());
    }
  }
  return [...byKey.values()];
}

/**
 * Resolve tag names into a normalized-key → id map, creating the ones
 * that do not exist.
 *
 * Returning a Map (instead of a positional array) is the contract that
 * keeps callers correct: an input like ['Tag', 'tag'] collapses to one
 * entry instead of shifting indices and silently dropping the tag for
 * records that used the second spelling.
 *
 * @param {string[]} names
 * @returns {Promise<Map<string, number>>} keyed by normalizeTagKey(name)
 */
export async function resolveTagIdsByKey(names) {
  const wanted = Array.isArray(names) ? names : [];
  const byKey = new Map();
  for (const name of wanted) {
    const key = normalizeTagKey(name);
    if (key && !byKey.has(key)) byKey.set(key, String(name).trim());
  }
  if (byKey.size === 0) return new Map();

  const all = await getAllTags();
  const existingByKey = new Map();
  for (const tag of all) {
    const key = normalizeTagKey(tag.name);
    if (key && !existingByKey.has(key)) existingByKey.set(key, tag.id);
  }

  const resolved = new Map();
  for (const [key, displayName] of byKey) {
    let id = existingByKey.get(key);
    if (id == null) {
      try {
        const tag = await addTag(displayName);
        id = tag.id;
      } catch (err) {
        // A concurrent import may have created the tag in the meantime —
        // look it up again before giving up on this one.
        if (err && err.code === 'DUPLICATE_TAG') {
          const refreshed = await getAllTags();
          const match = refreshed.find((t) => normalizeTagKey(t.name) === key);
          id = match ? match.id : null;
        } else {
          throw err;
        }
      }
      if (id != null) existingByKey.set(key, id);
    }
    if (id != null) resolved.set(key, id);
  }
  return resolved;
}

/**
 * Resolve the tag ids for one record's own tag names via the key map.
 *
 * @param {string[]} names
 * @param {Map<string, number>} idsByKey
 * @returns {number[]} de-duplicated ids, in the order the names appear
 */
export function tagIdsForNames(names, idsByKey) {
  const out = [];
  for (const name of Array.isArray(names) ? names : []) {
    const id = idsByKey ? idsByKey.get(normalizeTagKey(name)) : null;
    if (id != null && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Derive a title for a record that does not carry one.
 *
 * @param {object} record
 * @returns {string} may be empty when the record has no body at all
 */
export function deriveTitle(record) {
  const body = record.content
    || (record.turns || []).map((t) => t.content || '').find((c) => c.trim())
    || '';
  const firstLine = body.split('\n').find((line) => line.trim()) || '';
  return firstLine.trim().slice(0, TITLE_MAX_LENGTH);
}

/**
 * Build the conversation payload for one record.
 *
 * @param {object} record
 * @param {object} ctx
 * @param {number} ctx.folderId             Target folder.
 * @param {number[]} ctx.sharedTagIds       Tag ids shared by every record.
 * @param {number[]} ctx.ownTagIds          Tag ids this record brought.
 * @param {string} ctx.sharedSystemPrompt   System prompt applied when the
 *   record does not define its own.
 * @returns {{title: string, systemPrompt: string, conversations: object[], tags: number[]}}
 */
export function buildConversationPayload(record, ctx = {}) {
  // Defensive normalization: the parser already turns a bare body into a
  // user turn, but the writer must not depend on every caller doing so.
  // A record with no turns and a non-blank body keeps its body as one
  // user turn instead of being written as a title-only empty row.
  const sourceTurns = (record.turns && record.turns.length > 0)
    ? record.turns
    : (String(record.content || '').trim()
      ? [{ role: 'user', content: record.content || '', thinking: '' }]
      : []);
  const turns = sourceTurns.map((turn) => ({
    role: turn.role || 'user',
    content: turn.content || '',
    // Thinking only persists on assistant turns; force it empty elsewhere
    // so the DB never keeps a stale value.
    thinking: turn.role === 'assistant' ? (turn.thinking || '') : '',
  }));

  const title = String(record.title || '').trim() || deriveTitle(record);
  const systemPrompt = String(record.systemPrompt || '').trim()
    || String(ctx.sharedSystemPrompt || '').trim();

  // The record's own tags come first, the shared tags are appended.
  // Both are tag ids by this point — the names were resolved by the
  // caller before the records were written.
  const ownTagIds = Array.isArray(ctx.ownTagIds) ? ctx.ownTagIds : [];
  // Numeric tag ids carried on the record itself (this app's export
  // shape) are already ids — they merge in without name resolution.
  const recordTagIds = (Array.isArray(record.tagIds) ? record.tagIds : [])
    .filter((id) => typeof id === 'number' && Number.isFinite(id));
  const sharedTagIds = Array.isArray(ctx.sharedTagIds) ? ctx.sharedTagIds : [];
  const tags = [];
  for (const id of [...ownTagIds, ...recordTagIds, ...sharedTagIds]) {
    if (!tags.includes(id)) tags.push(id);
  }

  return { title, systemPrompt, conversations: turns, tags };
}

/** Records written per transaction in the fast path. */
const BATCH_CHUNK_SIZE = 50;

/**
 * Write parsed records into the database.
 *
 * Two-phase strategy per chunk of records:
 *   1. fast path — one IndexedDB transaction for the whole chunk
 *      (addConversationsBatch). The common case is this single commit.
 *   2. fallback — if the chunk transaction fails, retry record by
 *      record so the offending record is isolated into `failures`
 *      instead of costing the whole chunk.
 *
 * Empty records (no title, no turns after normalization) are reported
 * as failures without touching the database.
 *
 * @param {object[]} records  Parsed records (see parse.js).
 * @param {object} opts
 * @param {number|null} opts.folderId      Picked folder, if any.
 * @param {string} opts.folderName         Folder name for create/reuse.
 * @param {string[]} opts.tagNames         Shared tag names.
 * @param {string} opts.systemPrompt       Shared system prompt.
 * @param {(done:number, total:number) => void} [opts.onProgress]
 * @returns {Promise<{success:number, failures:{index:number, reason:string}[], folderId:number}>}
 */
export async function importBatch(records, opts = {}) {
  const list = Array.isArray(records) ? records : [];
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const total = list.length;

  const folderId = await resolveTargetFolder({
    folderId: opts.folderId,
    folderName: opts.folderName,
  });

  const sharedTagIds = tagIdsForNames(opts.tagNames, await resolveTagIdsByKey(opts.tagNames));
  const ownTagIdsByKey = await resolveTagIdsByKey(collectTagNames(list));

  // Build every payload up front. Nothing-to-store records are settled
  // here so the write loops only ever see writable payloads.
  const failures = [];
  const writable = [];
  list.forEach((record, i) => {
    const payload = buildConversationPayload(record, {
      folderId,
      sharedTagIds,
      sharedSystemPrompt: opts.systemPrompt,
      ownTagIds: tagIdsForNames(record.tags, ownTagIdsByKey),
    });
    if (!payload.title && payload.conversations.length === 0) {
      failures.push({ index: record.index, reason: t('createPage.noContent') });
      if (onProgress) onProgress(i + 1, total);
      return;
    }
    writable.push({
      index: record.index,
      position: i,
      data: {
        title: payload.title,
        systemPrompt: payload.systemPrompt,
        conversations: payload.conversations,
        tags: payload.tags,
        starRating: 0,
        trained: false,
        folderId,
        locked: false,
      },
    });
  });

  let success = 0;
  const reportProgress = (position) => {
    if (onProgress) onProgress(position + 1, total);
  };

  for (let start = 0; start < writable.length; start += BATCH_CHUNK_SIZE) {
    const chunk = writable.slice(start, start + BATCH_CHUNK_SIZE);
    try {
      await addConversationsBatch(chunk.map((item) => item.data));
      success += chunk.length;
      for (const item of chunk) reportProgress(item.position);
    } catch (chunkErr) {
      // The whole chunk rolled back — retry one by one to isolate the
      // bad record(s). Records before/after it must still land.
      console.error('[import] chunk transaction failed, retrying per record:', chunkErr);
      for (const item of chunk) {
        try {
          await addConversation(item.data);
          success += 1;
        } catch (err) {
          console.error('[import] record failed:', err);
          failures.push({
            index: item.index,
            reason: err && err.message ? err.message : t('createPage.couldNotSave'),
          });
        }
        reportProgress(item.position);
      }
    }
  }

  // Empty records were recorded in input order; write failures from later
  // chunks may be out of order. Present failures in record order.
  failures.sort((a, b) => a.index - b.index);
  return { success, failures, folderId };
}
