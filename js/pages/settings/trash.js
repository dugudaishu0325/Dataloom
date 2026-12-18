// js/pages/settings/trash.js - Recycle Bin card
//
// Owns the soft-delete Recycle Bin: grouping by deleteBatchId (display
// only), the batch tree with expand/collapse, per-item and per-batch ⋯
// menus, restore / permanent delete / empty-trash flows.
//
// Operations always act on ONE record or ONE batchId — the grouping is a
// view and never enters the logic path.

import {
  getTrashItems, restoreConversation, restoreFolder, restoreBatch,
  hardDeleteConversations, hardDeleteFolderDeep,
  isTrashExpired, TRASH_EXPIRY_DAYS_VALUE,
} from '../../services/db.js';
import { escapeHtml } from '../../components/layout.js';
import { confirmDialog, alertDialog } from '../../components/dialog.js';
import { mountOverflowTrigger } from '../../components/overflowMenu.js';
import { state } from './state.js';
import { t, localeCode } from '../../i18n.js';

/* Shared by the Recycle Bin tree: visual cap on indent depth + per-level
 * indent step. Kept as constants because the Recycle Bin still emits
 * nested rows that need both for layout. */
const FOLDER_TREE_MAX_DEPTH = 6;
const FOLDER_TREE_INDENT_STEP = 18;

/* ============================================================
   Loading
   ============================================================ */

export async function loadTrash() {
  state.trash.loading = true;
  try {
    const { conversations, folders } = await getTrashItems();
    state.trash.conversations = conversations;
    state.trash.folders = folders;
    state.trashEmptyDisabled = (conversations.length + folders.length) === 0;
    // Initialize the trash expand-state Set on first load (subsequent
    // loads keep whatever the user already chose). Empty by default so
    // every folder starts collapsed, matching the "open only what you
    // need" affordance of the chevron in each row.
    if (state.expandedTrashFolderIds == null) {
      state.expandedTrashFolderIds = new Set();
    }
  } catch (err) {
    console.error('[settings] load trash failed:', err);
    state.trash.conversations = [];
    state.trash.folders = [];
    state.trashEmptyDisabled = true;
  } finally {
    state.trash.loading = false;
  }
}

/* ============================================================
   Markup
   ============================================================ */

/**
 * Batches are a display grouping only; operations always act on either a
 * single item or a single deleteBatchId. Nothing here silently collapses
 * across batches.
 */
export function renderTrashSection() {
  return `
    <div class="card settings-card is-collapsed" id="trash-card">
      <div class="settings-card-header" id="trash-card-header" role="button" aria-expanded="false" tabindex="0">
        <h3 class="settings-card-title">${t('settingsTrash.cardTitle')}</h3>
        <button type="button" class="settings-card-toggle" aria-label="${t('settingsTrash.toggleSection')}" tabindex="-1">
          <span class="settings-card-chevron" aria-hidden="true">&#8250;</span>
        </button>
      </div>

      <div class="settings-card-collapsible">
        <p class="settings-card-desc">
          ${t('settingsTrash.description')}
        </p>

        <div class="tag-manager-toolbar tag-manager-toolbar-embedded">
          <div class="tag-manager-summary" id="trash-summary">
            ${renderTrashSummary()}
          </div>
          <button type="button" class="btn btn-danger btn-extra-small" id="trash-empty-btn" ${state.trashEmptyDisabled ? 'disabled' : ''}>
            ${t('settingsTrash.emptyNow')}
          </button>
        </div>

        <div class="trash-list" id="trash-list">
          ${renderTrashList()}
        </div>
      </div>
    </div>
  `;
}

function renderTrashSummary() {
  const { conversations, folders } = state.trash;
  const total = conversations.length + folders.length;
  if (total === 0) return t('settingsTrash.summaryEmpty');
  return t('settingsTrash.summary', { count: total });
}

/**
 * Group current trash records by deleteBatchId for display only.
 *
 * deleteBatchId is minted at the deletion site (dataList multi-select,
 * dataDetail single delete, folderDialog single delete, softDeleteFolder
 * cascade). All items that share the same deleteBatchId were dropped in
 * the SAME user-initiated deletion event, so they appear together in one
 * recycle-bin card. Items soft-deleted independently (e.g. multi-select
 * of N conversations) intentionally share the batchId to land in one card.
 *
 * IMPORTANT: the returned groups are a view. Every operation below acts on
 * either a single item id or a single batchId — never on a "cross-batch
 * aggregate". The grouping never enters the logic path.
 */
function groupTrashByBatch() {
  const { conversations, folders } = state.trash;
  const byBatch = new Map();
  for (const f of folders) {
    if (f.deleteBatchId == null) continue;
    if (!byBatch.has(f.deleteBatchId)) byBatch.set(f.deleteBatchId, { folders: [], conversations: [] });
    byBatch.get(f.deleteBatchId).folders.push(f);
  }
  for (const c of conversations) {
    if (c.deleteBatchId == null) continue;
    if (!byBatch.has(c.deleteBatchId)) byBatch.set(c.deleteBatchId, { folders: [], conversations: [] });
    byBatch.get(c.deleteBatchId).conversations.push(c);
  }
  return Array.from(byBatch.entries())
    .map(([batchId, items]) => {
      const all = [...items.folders, ...items.conversations];
      const minDeletedAt = all
        .map((x) => new Date(x.deletedAt).getTime())
        .reduce((a, b) => Math.min(a, b), Date.now());
      // Folder sub-tree within the batch — root first, then children sorted
      // by parent order so the UI displays a familiar tree.
      const sortedFolders = items.folders.slice().sort((a, b) => {
        const pa = a.parentId == null ? -1 : a.parentId;
        const pb = b.parentId == null ? -1 : b.parentId;
        if (pa !== pb) return pa - pb;
        const oa = typeof a.order === 'number' ? a.order : 0;
        const ob = typeof b.order === 'number' ? b.order : 0;
        if (oa !== ob) return oa - ob;
        return (a.id || 0) - (b.id || 0);
      });
      return {
        batchId,
        folders: sortedFolders,
        conversations: items.conversations,
        sortKey: minDeletedAt,
      };
    })
    .sort((a, b) => b.sortKey - a.sortKey);
}

function formatRelativeTime(deletedAt) {
  if (!deletedAt) return '';
  const time = new Date(deletedAt).getTime();
  if (Number.isNaN(time)) return '';
  const diffMs = Date.now() - time;
  if (diffMs < 60_000) return t('settingsTrash.justNow');
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return t('settingsTrash.minutesAgo', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('settingsTrash.hoursAgo', { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t('settingsTrash.daysAgo', { n: days });
  const months = Math.floor(days / 30);
  return t('settingsTrash.monthsAgo', { n: months });
}

function renderTrashItemRow({ kind, item }) {
  const title = kind === 'folder' ? item.name : (item.title || t('common.untitled'));
  const meta = kind === 'folder'
    ? t('settingsTrash.kindFolder')
    : t('dataList.turnCount', { count: Array.isArray(item.conversations) ? item.conversations.length : 0 });
  const expired = isTrashExpired(item.deletedAt);
  return `
    <div class="trash-item" data-trash-item-kind="${kind}" data-trash-item-id="${item.id}" data-trash-batch-id="${escapeHtml(item.deleteBatchId || '')}">
      <span class="trash-item-icon" aria-hidden="true">${kind === 'folder' ? '\u{1F4C1}' : '\u{1F4AC}'}</span>
      <span class="trash-item-title">${escapeHtml(title)}</span>
      <span class="trash-item-meta">${escapeHtml(meta)}</span>
      ${expired ? `<span class="trash-expired-pill" title="${t('settingsTrash.olderThanDays', { days: TRASH_EXPIRY_DAYS_VALUE })}">${t('settingsTrash.overDays', { days: TRASH_EXPIRY_DAYS_VALUE })}</span>` : ''}
      <button type="button" class="btn btn-ghost btn-extra-small trash-item-overflow-btn"
              data-action="open-trash-item-menu" data-id="${item.id}" data-kind="${kind}"
              aria-label="${t('settingsTrash.moreActions', { title: escapeHtml(title) })}"
              aria-expanded="false">&ctdot;</button>
    </div>
  `;
}

/**
 * Render a folder row within the trash batch tree as a flat list.
 *
 * Reuses renderTrashItemRow for the folder itself (kept as a single shared
 * renderer for both folder and conversation rows), but wraps it in a
 * .trash-folder-tree-row container with a chevron toggle. Mirrors the
 * pattern used by the main folders tree so the two trees feel like
 * one primitive.
 *
 * Each folder starts COLLAPSED: the user opens only what they need by
 * tapping the chevron. When collapsed, child rows and the folder's own
 * conversations are NOT emitted; tapping the chevron toggles the folder
 * id in state.expandedTrashFolderIds and the next render emits the
 * children inline below the parent row.
 *
 * Returns an array of HTML strings (one per row) so the caller can flatten
 * them under .trash-batch-tree. Recurses with depth+1.
 */
function renderTrashFolderTreeRow(folder, depth, folders, conversations) {
  const folderId = Number(folder.id);
  const isExpanded = state.expandedTrashFolderIds instanceof Set && state.expandedTrashFolderIds.has(folderId);
  const childFolders = folders.filter((f) => Number(f.parentId) === folderId);
  const folderConvs = conversations.filter((c) => Number(c.folderId) === folderId);
  // "Has children" = sub-folders OR conversations directly inside it.
  // Either one justifies a chevron so the user can drill into the folder.
  const hasChildren = childFolders.length > 0 || folderConvs.length > 0;
  const depthClamped = Math.min(depth, FOLDER_TREE_MAX_DEPTH);
  const indentPx = depthClamped * FOLDER_TREE_INDENT_STEP;
  const chevron = hasChildren
    ? `<button type="button" class="folder-tree-row-chevron ${isExpanded ? 'is-expanded' : ''}"
                data-action="toggle-trash-folder-expand"
                data-id="${folderId}"
                aria-label="${isExpanded ? t('settingsTrash.collapseFolder') : t('settingsTrash.expandFolder')}"
                aria-expanded="${String(isExpanded)}">\u203A</button>`
    : `<span class="folder-tree-row-chevron folder-tree-row-chevron--none" aria-hidden="true"></span>`;
  const folderRowHtml = renderTrashItemRow({ kind: 'folder', item: folder });
  const rows = [`
    <div class="trash-folder-tree-row ${isExpanded ? 'is-expanded' : ''}"
         data-folder-id="${folderId}" data-depth="${depthClamped}"
         style="--tree-indent:${indentPx}px;">
      ${chevron}
      <div class="trash-folder-tree-row-inner">${folderRowHtml}</div>
    </div>
  `];
  if (isExpanded) {
    // Conversations belonging to this folder (by folderId match).
    for (const c of folderConvs) {
      rows.push(`
        <div class="trash-folder-conversation-row" style="--tree-indent:${indentPx + FOLDER_TREE_INDENT_STEP}px;">
          ${renderTrashItemRow({ kind: 'conversation', item: c })}
        </div>
      `);
    }
    // Recurse for child folders — same flat-list pattern, indented one
    // step further so the tree reads top-to-bottom regardless of depth.
    for (const child of childFolders) {
      const childRows = renderTrashFolderTreeRow(child, depth + 1, folders, conversations);
      for (const cr of childRows) rows.push(cr);
    }
  }
  return rows;
}

/**
 * Render conversations that don't belong to any folder in this batch
 * (unfiled items: folderId is null or the referenced folder is not in this batch).
 */
function renderTrashOrphanConversations(conversations, folders) {
  const folderIds = new Set(folders.map((f) => f.id));
  const orphans = conversations.filter(
    (c) => c.folderId == null || !folderIds.has(Number(c.folderId))
  );
  if (orphans.length === 0) return '';
  return orphans.map((c) => renderTrashItemRow({ kind: 'conversation', item: c })).join('');
}

function renderTrashBatch(batch) {
  const fCount = batch.folders.length;
  const cCount = batch.conversations.length;
  const counts = [];
  if (fCount > 0) counts.push(t('settingsTrash.batchFolders', { count: fCount }));
  if (cCount > 0) counts.push(t('settingsTrash.batchConversations', { count: cCount }));
  const countsLabel = counts.length > 0 ? counts.join(' \u00b7 ') : t('settingsTrash.emptyBatch');
  // Expiry is evaluated per item (see purgeExpiredTrashBatches) so a card
  // can contain a mix of expired and non-expired items. The per-row pill
  // in renderTrashItemRow is the single source of truth; the header used
  // to surface a "Over N days" pill when ANY item was expired, which
  // became misleading under the new semantics and is intentionally omitted.
  // Root folders: those with parentId null or whose parent is not in this batch
  const folderIds = new Set(batch.folders.map((f) => f.id));
  const rootFolders = batch.folders.filter(
    (f) => f.parentId == null || !folderIds.has(Number(f.parentId))
  );
  // Sort root folders: parent first, then by order/id
  const sortedRootFolders = rootFolders.slice().sort((a, b) => {
    const oa = typeof a.order === 'number' ? a.order : 0;
    const ob = typeof b.order === 'number' ? b.order : 0;
    if (oa !== ob) return oa - ob;
    return (a.id || 0) - (b.id || 0);
  });
  // Flatten the per-folder row arrays into a single string under the batch.
  // Each folder starts collapsed (state.expandedTrashFolderIds starts empty)
  // so on first open each row stands alone — children only show after the
  // user taps the chevron. This keeps a long batch from sprawling open
  // immediately and matches the "open only what you need" pattern used by
  // the main folders tree.
  const treeRowsHtml = sortedRootFolders
    .flatMap((f) => renderTrashFolderTreeRow(f, 0, batch.folders, batch.conversations))
    .join('');
  const orphanRowsHtml = renderTrashOrphanConversations(batch.conversations, batch.folders);
  return `
    <article class="trash-batch" data-batch-id="${escapeHtml(batch.batchId)}">
      <header class="trash-batch-header">
        <span class="trash-batch-counts">${escapeHtml(countsLabel)}</span>
        <span class="trash-batch-time">${escapeHtml(formatRelativeTime(new Date(batch.sortKey).toISOString()))}</span>
        <button type="button" class="btn btn-primary btn-extra-small"
                data-trash-restore-batch="${escapeHtml(batch.batchId)}"
                aria-label="${t('settingsTrash.restoreBatchAria')}">${t('settingsTrash.restore')}</button>
        <button type="button" class="btn btn-ghost btn-extra-small trash-batch-overflow-btn"
                data-action="open-batch-menu" data-batch-id="${escapeHtml(batch.batchId)}"
                aria-label="${t('settingsTrash.batchMenuAria')}"
                aria-expanded="false">&ctdot;</button>
      </header>
      <div class="trash-batch-tree">
        ${treeRowsHtml}
        ${orphanRowsHtml ? `<div class="trash-orphan-conversations">${orphanRowsHtml}</div>` : ''}
      </div>
    </article>
  `;
}

function renderTrashList() {
  const groups = groupTrashByBatch();
  if (groups.length === 0) {
    return `<div class="trash-empty">${t('settingsTrash.listEmpty')}</div>`;
  }
  return groups.map(renderTrashBatch).join('');
}

/* ============================================================
   Scoped DOM updates
   ============================================================ */

/**
 * In-place refresh of the trash list region. Reads state.trash and writes
 * into #trash-list and #trash-summary (if present).
 */
export function renderTrashIntoDom() {
  const list = document.getElementById('trash-list');
  if (list) list.innerHTML = renderTrashList();
  const summary = document.getElementById('trash-summary');
  if (summary) summary.innerHTML = renderTrashSummary();
  const emptyBtn = document.getElementById('trash-empty-btn');
  if (emptyBtn) {
    if (state.trashEmptyDisabled) emptyBtn.setAttribute('disabled', 'disabled');
    else emptyBtn.removeAttribute('disabled');
  }
}

/**
 * Run an async mutation, then refresh ONLY the trash list region in-place.
 * Unlike applyTagChange we never call rerender() here — the user is
 * typically browsing this very card and we don't want to lose scroll
 * position.
 */
async function applyTrashChange(fn) {
  try {
    state.busy = true;
    await fn();
  } catch (err) {
    console.error('[settings] trash operation failed:', err);
    await alertDialog(t('settingsTrash.operationFailed'), { title: t('common.error') });
  } finally {
    state.busy = false;
    await loadTrash();
    renderTrashIntoDom();
  }
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * @param {() => Promise<void>} onTrashEmptied  Shell hook run after Empty
 *   trash completes: the whole library changed, so the shell reloads stats
 *   and tags and rerenders the page.
 */
export function bindTrashEvents(onTrashEmptied) {
  const root = document.getElementById('page-container');
  if (!root) return;

  // One-time banner shown when app startup auto-purged some batches. The
  // notice is cleared so a later Settings visit in the same session does
  // not re-show it; the dataset flag additionally prevents the banner from
  // re-rendering on every re-bind of events after a trash mutation.
  const notice = window.__trashPurgeNotice;
  if (notice && !root.dataset.trashPurgeBannerShown) {
    root.dataset.trashPurgeBannerShown = '1';
    window.__trashPurgeNotice = null;
    const card = root.querySelector('#trash-card .settings-card-collapsible');
    if (card) {
      const banner = document.createElement('div');
      banner.className = 'trash-purge-banner';
      const parts = [];
      if (notice.batches) parts.push(t('settingsTrash.purgeBatches', { count: notice.batches }));
      if (notice.conversations) parts.push(t('settingsTrash.purgeConversations', { count: notice.conversations }));
      if (notice.folders) parts.push(t('settingsTrash.purgeFolders', { count: notice.folders }));
      banner.textContent = t('settingsTrash.purgeBanner', { parts: parts.join(', '), days: TRASH_EXPIRY_DAYS_VALUE });
      card.prepend(banner);
    }
  }

  // Recycle Bin tree expand/collapse toggle for individual folder rows.
  // Mirrors the main folder-tree chevron pattern (data-action="toggle-folder-expand"):
  // only mutates state.expandedTrashFolderIds and re-renders the trash list
  // region in place. Bound once via a dataset flag so it survives the
  // multiple bindEvents() calls that happen after a trash mutation
  // (applyTrashChange → renderTrashIntoDom does not rebind events itself,
  // but a full rerender does call bindTrashEvents again).
  if (root.dataset.trashFolderExpandBound !== '1') {
    root.dataset.trashFolderExpandBound = '1';
    root.addEventListener('click', (e) => {
      const expandBtn = e.target.closest('[data-action="toggle-trash-folder-expand"]');
      if (!expandBtn) return;
      e.stopPropagation();
      const id = Number(expandBtn.dataset.id);
      if (!Number.isFinite(id)) return;
      if (!(state.expandedTrashFolderIds instanceof Set)) {
        state.expandedTrashFolderIds = new Set();
      }
      if (state.expandedTrashFolderIds.has(id)) {
        state.expandedTrashFolderIds.delete(id);
      } else {
        state.expandedTrashFolderIds.add(id);
      }
      renderTrashIntoDom();
    });
  }

  // Restore entire batch button (header). Bound once; rows are re-rendered.
  if (root.dataset.trashRestoreBatchBound !== '1') {
    root.dataset.trashRestoreBatchBound = '1';
    root.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-trash-restore-batch]');
      if (!btn) return;
      const batchId = btn.dataset.trashRestoreBatch;
      if (!batchId) return;
      if (state.busy) return;
      await handleRestoreBatch(batchId);
    });
  }

  // Empty trash now button
  const emptyBtn = root.querySelector('#trash-empty-btn');
  if (emptyBtn) {
    emptyBtn.addEventListener('click', async () => {
      if (state.busy) return;
      await handleEmptyTrash(onTrashEmptied);
    });
  }

  // Per-batch ⋯ overflow menu (Restore batch / Delete batch permanently)
  if (root.dataset.trashBatchOverflowBound !== '1') {
    root.dataset.trashBatchOverflowBound = '1';
    mountOverflowTrigger({
      rootEl: root,
      container: root,
      triggerSelector: '[data-action="open-batch-menu"]',
      items: [
        { id: 'restore-batch', label: t('settingsTrash.restoreBatch') },
        { id: 'delete-batch',  label: t('settingsTrash.deletePermanently'), danger: true },
      ],
      onAction: async (actionId, trigger) => {
        if (state.busy) return;
        const batchId = trigger.dataset.batchId;
        if (!batchId) return;
        if (actionId === 'restore-batch') return handleRestoreBatch(batchId);
        if (actionId === 'delete-batch')  return handleDeleteBatchPermanently(batchId);
      },
    });
  }

  // Per-item ⋯ overflow menu (Restore this item)
  if (root.dataset.trashItemOverflowBound !== '1') {
    root.dataset.trashItemOverflowBound = '1';
    mountOverflowTrigger({
      rootEl: root,
      container: root,
      triggerSelector: '[data-action="open-trash-item-menu"]',
      items: [
        { id: 'restore-item', label: t('settingsTrash.restore') },
      ],
      onAction: async (actionId, trigger) => {
        if (state.busy) return;
        const id = Number(trigger.dataset.id);
        const kind = trigger.dataset.kind;
        if (actionId === 'restore-item') return handleRestoreItem(kind, id);
      },
    });
  }
}

/* ============================================================
   Trash actions
   ============================================================ */

async function handleRestoreBatch(batchId) {
  await applyTrashChange(async () => {
    await restoreBatch(batchId);
  });
}

async function handleRestoreItem(kind, id) {
  await applyTrashChange(async () => {
    if (kind === 'folder') await restoreFolder(id);
    else await restoreConversation(id);
  });
}

async function handleDeleteBatchPermanently(batchId) {
  // Locate the batch root (a folder with this batchId, or the first folder in the batch).
  const folderInBatch = state.trash.folders.find((f) => f.deleteBatchId === batchId);
  const convsInBatch = state.trash.conversations.filter((c) => c.deleteBatchId === batchId);
  const fCount = state.trash.folders.filter((f) => f.deleteBatchId === batchId).length;
  const cCount = convsInBatch.length;
  const msgParts = [];
  if (fCount > 0) msgParts.push(t('settingsTrash.deleteBatchFoldersPart', { count: fCount }));
  if (cCount > 0) msgParts.push(t('settingsTrash.deleteBatchConvsPart', { count: cCount }));
  const ok = await confirmDialog(
    t('settingsTrash.deleteBatchMessage', { items: msgParts.join(t('settingsData.and')) }),
    { title: t('settingsTrash.deleteBatchTitle'), confirmText: t('settingsTrash.deleteForever'), confirmVariant: 'danger' }
  );
  if (!ok) return;
  await applyTrashChange(async () => {
    // Hard-delete conversations first (order matches cascadeDeleteFolder).
    if (cCount > 0) {
      await hardDeleteConversations(convsInBatch.map((c) => c.id));
    }
    // Hard-delete the folder subtree starting at the root.
    if (folderInBatch) {
      await hardDeleteFolderDeep(folderInBatch.id);
    }
  });
}

async function handleEmptyTrash(onTrashEmptied) {
  const { conversations, folders } = state.trash;
  const cCount = conversations.length;
  const fCount = folders.length;
  if (cCount === 0 && fCount === 0) return;
  const msgParts = [];
  if (cCount > 0) msgParts.push(t('settingsTrash.emptyTrashConvsPart', { count: cCount }));
  if (fCount > 0) msgParts.push(t('settingsTrash.emptyTrashFoldersPart', { count: fCount }));
  const ok = await confirmDialog(
    t('settingsTrash.emptyTrashMessage', { items: msgParts.join(t('settingsData.and')) }),
    { title: t('settingsTrash.emptyTrashTitle'), confirmText: t('settingsTrash.emptyTrashConfirm'), confirmVariant: 'danger' }
  );
  if (!ok) return;
  await applyTrashChange(async () => {
    // Group by batch to drive hardDeleteFolderDeep per batch root.
    const groups = groupTrashByBatch();
    for (const g of groups) {
      if (g.conversations.length > 0) {
        await hardDeleteConversations(g.conversations.map((c) => c.id));
      }
      const rootFolder = g.folders.find((f) => f.parentId == null) || g.folders[0];
      if (rootFolder) {
        await hardDeleteFolderDeep(rootFolder.id);
      }
    }
  });
  // Empty trash frees items globally: stats + tag list are stale, so the
  // shell reloads them and rerenders the page.
  await onTrashEmptied();
}
