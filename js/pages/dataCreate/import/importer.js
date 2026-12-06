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

import { addConversation, addFolder, addTag, getAllFolders, getAllTags } from '../../../services/db.js';

/** Longest title we derive from a record's body. */
const TITLE_MAX_LENGTH = 50;

/**
 * Resolve the folder the records will be written into.
 *
 * When a folder was picked explicitly it wins. Otherwise the name is
 * looked up among the existing (non-deleted) folders and reused when a
 * match exists, or created at the root level otherwise.
 *
 * @param {{ folderId: number|null, folderName: string }} opts
 * @returns {Promise<number>} the folder id
 */
export async function resolveTargetFolder(opts = {}) {
  const pickedId = opts.folderId;
  if (pickedId != null) return Number(pickedId);

  const name = String(opts.folderName || '').trim();
  if (!name) throw new Error('A folder name is required.');

  const folders = await getAllFolders();
  const existing = folders.find((f) => (f.name || '').trim() === name);
  if (existing) return existing.id;

  const created = await addFolder({ name });
  return created.id;
}

/**
 * Resolve tag names into tag ids, creating the ones that do not exist.
 *
 * Matching is case-insensitive, matching how the tag selector and the
 * AI-assist pending-tag flow look tags up.
 *
 * @param {string[]} names
 * @returns {Promise<number[]>} tag ids, in the order the names were given
 */
export async function resolveTagIds(names) {
  const wanted = Array.isArray(names) ? names : [];
  if (wanted.length === 0) return [];

  const all = await getAllTags();
  const byName = new Map();
  for (const tag of all) {
    const key = String(tag.name || '').trim().toLowerCase();
    if (key && !byName.has(key)) byName.set(key, tag.id);
  }

  const ids = [];
  for (const name of wanted) {
    const key = String(name || '').trim().toLowerCase();
    if (!key) continue;
    let id = byName.get(key);
    if (id == null) {
      try {
        const tag = await addTag(String(name).trim());
        id = tag.id;
      } catch (err) {
        // A concurrent import may have created the tag in the meantime —
        // look it up again before giving up on this one.
        if (err && err.code === 'DUPLICATE_TAG') {
          const refreshed = await getAllTags();
          const match = refreshed.find((t) => String(t.name || '').trim().toLowerCase() === key);
          id = match ? match.id : null;
        } else {
          throw err;
        }
      }
      if (id != null) byName.set(key, id);
    }
    if (id != null && !ids.includes(id)) ids.push(id);
  }
  return ids;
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
  const turns = (record.turns || []).map((turn) => ({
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
  const sharedTagIds = Array.isArray(ctx.sharedTagIds) ? ctx.sharedTagIds : [];
  const tags = [];
  for (const id of [...ownTagIds, ...sharedTagIds]) {
    if (!tags.includes(id)) tags.push(id);
  }

  return { title, systemPrompt, conversations: turns, tags };
}

/**
 * Write a batch of records into the database.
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

  const folderId = await resolveTargetFolder({
    folderId: opts.folderId,
    folderName: opts.folderName,
  });

  const sharedTagIds = await resolveTagIds(opts.tagNames);

  // The tags a record brought with it are names, so they need the same
  // name → id resolution. Resolve them all up front, once.
  const ownTagNames = [];
  for (const record of list) {
    for (const name of record.tags || []) {
      if (!ownTagNames.includes(name)) ownTagNames.push(name);
    }
  }
  const ownTagIdsByName = new Map();
  if (ownTagNames.length > 0) {
    const ids = await resolveTagIds(ownTagNames);
    ownTagNames.forEach((name, i) => {
      if (ids[i] != null) ownTagIdsByName.set(name, ids[i]);
    });
  }

  let success = 0;
  const failures = [];
  const total = list.length;

  for (let i = 0; i < list.length; i += 1) {
    const record = list[i];
    if (onProgress) onProgress(i, total);

    const tagIds = (record.tags || [])
      .map((name) => ownTagIdsByName.get(name))
      .filter((id) => id != null);

    const payload = buildConversationPayload(record, {
      folderId,
      sharedTagIds,
      sharedSystemPrompt: opts.systemPrompt,
      ownTagIds: tagIds,
    });

    // Nothing to store: skip the record instead of writing an empty row.
    if (!payload.title && payload.conversations.length === 0) {
      failures.push({ index: record.index, reason: 'No content' });
      if (onProgress) onProgress(i + 1, total);
      continue;
    }

    try {
      await addConversation({
        title: payload.title,
        systemPrompt: payload.systemPrompt,
        conversations: payload.conversations,
        tags: payload.tags,
        starRating: 0,
        trained: false,
        folderId,
        locked: false,
      });
      success += 1;
    } catch (err) {
      console.error('[import] record failed:', err);
      failures.push({
        index: record.index,
        reason: err && err.message ? err.message : 'Could not save the record',
      });
    }
    if (onProgress) onProgress(i + 1, total);
  }

  return { success, failures, folderId };
}
