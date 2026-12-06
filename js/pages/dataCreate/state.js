// js/pages/dataCreate/state.js - Shared state for the New Data page
//
// One object, two owners:
//
//   manualMode.js -> mode='manual' fields (turns, title, systemPrompt, tags,
//                   starRating, trained, folderId, locked) + selector handles
//   aiAssist.js   -> state.ai (text, limit, apiId, apis, busy, status, pendingNewTags)
//
// The bulk-import flow keeps its own state in import/state.js — it
// describes a BATCH of records, not a single conversation.
//
// The page shell (dataCreate.js) owns: mode switch, saving flag, and the
// initial reset on page enter.

const AI_LIMIT_STORAGE_KEY = 'dloom_ai_limit';
export const AI_DEFAULT_LIMIT = 2000;

export function loadAiLimit() {
  try {
    const raw = window.localStorage
      ? window.localStorage.getItem(AI_LIMIT_STORAGE_KEY)
      : null;
    const n = Math.round(Number(raw));
    if (Number.isFinite(n) && n > 0) return n;
  } catch (_) {
    /* storage unavailable — use default */
  }
  return AI_DEFAULT_LIMIT;
}

export function saveAiLimit(limit) {
  try {
    if (window.localStorage) {
      window.localStorage.setItem(AI_LIMIT_STORAGE_KEY, String(limit));
    }
  } catch (_) {
    /* storage unavailable — ignore */
  }
}

/** Fresh state for every page enter. */
export function initialSnapshot(params = {}) {
  return {
    mode: 'manual',          // 'manual' | 'import'
    turns: [
      { role: 'user', content: '', thinking: '' },
      { role: 'assistant', content: '', thinking: '' },
    ],
    title: '',
    systemPrompt: '',
    tags: [],
    starRating: 0,
    trained: false,
    // Folder pre-fill: caller passes folderId in params (used by dataList
    // when "+ New data" is tapped inside a folder view). Falls back to
    // null when there's no context.
    folderId: params && params.folderId != null ? Number(params.folderId) : null,
    locked: false,           // passed through to addConversation on save
    availableTags: [],
    availableFolders: [],
    saving: false,
    // Tag / folder chip selector controller handles (destroyed on rerender).
    tagController: null,
    folderController: null,
    // AI assist card (Manual mode only; reset on page enter)
    ai: {
      text: '',
      limit: loadAiLimit(),
      apiId: null,           // API used for this assist run (default Secondary → Primary)
      apis: [],
      busy: false,
      error: null,
      notice: null,
      pendingNewTags: [],    // AI-suggested new tag names, not yet saved (pending review)
    },
  };
}

/**
 * The single shared state object. Kept as ONE mutable object for the life
 * of the module: submodules import it once, and `resetState()` mutates it
 * in place instead of replacing it (replacing would leave every importer
 * pointing at a stale object).
 */
export const state = initialSnapshot();

/** Reset every field to the page-enter snapshot, in place. */
export function resetState(params = {}) {
  const fresh = initialSnapshot(params);
  for (const key of Object.keys(fresh)) state[key] = fresh[key];
}
