// js/pages/settings/state.js - Shared mutable state for the settings page
//
// One object, three owners (apis.js / tags.js / trash.js) plus the page
// shell. Fields are grouped by owner so it is obvious which module is
// allowed to write them:
//
//   apis.js  -> apis, appSettings, apiLoading
//   tags.js  -> tags, tagLoading
//   trash.js -> trash, trashEmptyDisabled, expandedTrashFolderIds
//   shell    -> busy (shared guard: at most one destructive op at a time)
//
// Nothing else should mutate a field it does not own; if a flow needs to,
// route it through the owner's exported function instead.

export const state = {
  // Summary stats shown in the Data card. Written by loadStats() in the
  // page shell (both tags.js and trash.js trigger a reload after they
  // change the underlying data).
  stats: { total: 0, trained: 0, untrained: 0, tags: 0, folders: 0 },

  // Shared guard used by every destructive operation on the page (seed,
  // clear, restore, empty-trash, batch delete). Prevents double-submit
  // across cards, e.g. Empty trash while a restore is still running.
  busy: false,

  // Tag manager state (was in tagManager.js, now embedded).
  tags: [],
  tagLoading: false,

  // API settings state. `apis` is the full list of saved APIs, `appSettings`
  // holds the per-slot bindings (primary / secondary). Loaded once per page
  // mount and refreshed after each API mutation.
  apis: [],
  appSettings: { primaryApiId: null, secondaryApiId: null },
  apiLoading: false,

  // Trash (soft-deleted conversations + folders), grouped by deleteBatchId
  // for display only. Operations always act on individual records (single
  // restore / hard-delete) or on a single batchId; the grouping never
  // bleeds into logic.
  trash: {
    conversations: [],
    folders: [],
    loading: false,
  },

  // Derived: true when there are no trash items, used to disable the
  // "Empty trash now" button without re-computing in the render path.
  trashEmptyDisabled: true,

  // Set of folder ids whose sub-tree is currently expanded inside the
  // Recycle Bin batch tree. Initialized to an empty Set so every folder
  // starts collapsed — the user opens only what they need by tapping the
  // chevron.
  expandedTrashFolderIds: null,
};
