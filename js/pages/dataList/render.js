// js/pages/dataList/render.js - Markup for the list page
//
// Pure-ish rendering: reads page state and returns HTML strings. The only
// side effects are the corner-badge renderers, which return markup too.

import {
  buildBreadcrumb,
  findLockedAncestor,
} from '../../services/db.js';
import { renderTagBadges } from '../../components/tagBadge.js';
import { softColorFor, contrastTextFor } from '../../services/palette.js';
import { renderStarRating } from '../../components/starRating.js';
import { escapeHtml } from '../../components/layout.js';
import { renderLockCornerBadge } from '../../components/lockBadge.js';
import { renderPinCornerBadge } from '../../components/pinBadge.js';
import { renderCornerBadges } from '../../components/cornerBadges.js';
import { isFilterEmpty, activeFilterCount } from '../../components/filter.js';
import { state, VIEW_MODES, GRID_ICON_SVG, LIST_ICON_SVG, isShowingSource } from './state.js';

/* ============================================================
   Render
   ============================================================ */
export function renderListArea() {
  const filterActive = !isFilterEmpty(state.filter);
  const activeCount = activeFilterCount(state.filter);
  // Whether the page is "in" a folder for ambient-color purposes.
  // Search keeps the cream surface because search is global.
  const searching = !!state.search && state.search.trim() !== '';
  const inFolder = state.currentFolderId != null && !searching;
  const currentFolder = inFolder ? state.folderTree.byId.get(state.currentFolderId) : null;
  const ambientColorAttr = inFolder && currentFolder ? (currentFolder.color || '') : '';

  return `
    <section class="data-list-page" data-current-folder-color="${escapeHtml(ambientColorAttr)}">
      <!-- Toolbar -->
      <div class="data-toolbar">
        <div class="search-wrap">
          <span class="search-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.4" fill="none"/>
              <line x1="10.4" y1="10.4" x2="13.5" y2="13.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            </svg>
          </span>
          <input type="search"
                 class="search-input"
                 id="data-search-input"
                 placeholder="Search all data..."
                 value="${escapeHtml(state.search)}"
                 autocomplete="off" />
          ${state.search ? '<button class="search-clear" type="button" id="search-clear" aria-label="Clear search">&times;</button>' : ''}
        </div>
        <button class="btn btn-secondary filter-toggle-btn filter-toggle-btn--icon-only" id="filter-toggle-btn" type="button" aria-expanded="${filterActive ? 'true' : 'false'}" aria-label="Filters">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M2 3h12M4 7h8M6 11h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          ${activeCount > 0 ? `<span class="filter-badge">${activeCount}</span>` : ''}
        </button>

        <!-- View mode toggle: List <-> Grid -->
        <button class="btn btn-secondary filter-toggle-btn filter-toggle-btn--icon-only view-toggle-btn"
                id="view-toggle-btn" type="button"
                aria-label="${state.viewMode === VIEW_MODES.LIST ? 'Switch to grid view' : 'Switch to list view'}"
                title="${state.viewMode === VIEW_MODES.LIST ? 'Switch to grid view' : 'Switch to list view'}">
          ${state.viewMode === VIEW_MODES.LIST ? GRID_ICON_SVG : LIST_ICON_SVG}
        </button>

        <!-- Filter panel popover: anchored under the filter button via absolute positioning. -->
        <div id="filter-panel-mount" class="${filterActive ? '' : 'hidden'}"></div>
      </div>

      <!-- Breadcrumb: always shown. The folder view is the only view. -->
      ${renderBreadcrumb()}

      <!-- Action bar (visible when items selected) -->
      <div class="batch-action-bar ${state.selectedIds.size > 0 || state.selectedFolderIds.size > 0 ? 'is-visible' : ''}" id="batch-action-bar">
        <div class="batch-action-bar-right">
          <span class="batch-action-count">
            <strong id="batch-count">${state.selectedIds.size + state.selectedFolderIds.size}</strong> selected
          </span>

          <div class="batch-action-buttons">
            <button class="btn btn-small btn-ghost" type="button" id="select-all-btn">Select all</button>

            <!-- Export group: Move / Rename / Export / Copy / Mark trained / Mark untrained -->
            <div class="batch-export-group" id="batch-export-group">
              <button class="btn btn-small btn-primary batch-export-main" type="button" id="export-selected-btn">
                Export selected
              </button>
              <button class="btn btn-small btn-primary batch-export-arrow-btn" type="button" id="export-selected-toggle"
                      aria-haspopup="true" aria-expanded="false" aria-label="More export options">
                <span class="batch-export-arrow" aria-hidden="true">\u25BC</span>
              </button>
              <div class="batch-export-dropdown hidden" role="menu">
                <button class="batch-dropdown-item" type="button" data-batch-action="move" role="menuitem">Move to folder</button>
                <button class="batch-dropdown-item hidden" type="button" data-batch-action="edit-folder" id="edit-folder-btn" role="menuitem">Edit folder</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="export-selected" role="menuitem">Export selected</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="copy" role="menuitem">Copy</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="lock-selected" role="menuitem">Lock selected</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="unlock-selected" role="menuitem">Unlock selected</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="mark-trained" role="menuitem">Mark trained</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="mark-untrained" role="menuitem">Mark untrained</button>
                <hr class="batch-dropdown-divider" />
                <button class="batch-dropdown-item" type="button" data-batch-action="pin-selected" role="menuitem">Pin to top</button>
                <button class="batch-dropdown-item" type="button" data-batch-action="unpin-selected" role="menuitem">Unpin</button>
              </div>
            </div>

            <button class="btn btn-small btn-ghost btn-danger-text" type="button" data-batch-action="delete">Delete</button>
          </div>

          <button class="batch-exit-btn" type="button" id="exit-select-mode-batch" aria-label="Exit selection">
            <span aria-hidden="true">\u00D7</span>
          </button>
        </div>
      </div>

      <!-- List -->
      <div class="data-list ${state.viewMode === VIEW_MODES.GRID ? 'data-list--grid' : ''}" id="data-list">
        ${renderListItems()}
      </div>
    </section>
  `;
}

export function renderBreadcrumb() {
  const items = buildBreadcrumb(state.folderTree, state.currentFolderId);
  // Root: just a "Home" link to remind users where they are.
  const homeChip = `
    <button type="button" class="data-breadcrumb-item data-breadcrumb-home" data-action="goto-root" aria-label="Go to root">
      <span class="data-breadcrumb-home-icon" aria-hidden="true">\u2302</span>
      <span>Home</span>
    </button>
  `;
  if (items.length === 0) {
    return `<nav class="data-breadcrumb" aria-label="Breadcrumb">${homeChip}</nav>`;
  }
  const crumbs = items.map((it, idx) => {
    const isLast = idx === items.length - 1;
    const sep = isLast ? '' : '<span class="data-breadcrumb-sep" aria-hidden="true">\u203A</span>';
    if (isLast) {
      const bg = softColorFor(it.color);
      const fg = contrastTextFor(it.color);
      return `
        <span class="data-breadcrumb-item data-breadcrumb-current" style="--chip-bg:${bg};--chip-text:${fg};">
          <span class="data-breadcrumb-dot" style="--dot-color:${it.color};" aria-hidden="true"></span>
          <span>${escapeHtml(it.name)}</span>
        </span>${sep}
      `;
    }
    return `
      <button type="button" class="data-breadcrumb-item" data-action="goto-folder" data-folder-id="${it.id}">
        <span class="data-breadcrumb-dot" style="--dot-color:${it.color};" aria-hidden="true"></span>
        <span>${escapeHtml(it.name)}</span>
      </button>${sep}
    `;
  }).join('');
  return `<nav class="data-breadcrumb" aria-label="Breadcrumb">${homeChip}<span class="data-breadcrumb-sep" aria-hidden="true">\u203A</span>${crumbs}</nav>`;
}

export function renderListItems() {
  if (state.loading) {
    return `<div class="empty-state">Loading...</div>`;
  }
  return renderFolderViewItems();
}

function renderFolderViewItems() {
  const tagMap = new Map(state.tags.map((t) => [t.id, t]));
  // Search is a flat lookup mode: results are matched conversations only,
  // drawn from anywhere in the tree. Folder cards would muddy the result set
  // because they're driven by currentFolderId, not the search query, so we
  // hide them while searching. When the query is empty, browse mode is in
  // charge and folder cards reappear as usual.
  const searching = !!(state.search && state.search.trim());
  const foldersHere = searching ? [] : currentLevelFolders();
  const conversationsHere = state.conversations;
  const isRoot = state.currentFolderId == null;
  // Empty state: only meaningful in browse mode. While searching, "no
  // matches" gets its own render below; we don't want the "this folder is
  // empty" copy to flash up just because the user typed something the
  // current folder doesn't contain.
  const empty = !searching && foldersHere.length === 0 && conversationsHere.length === 0 && !isRoot;
  if (empty) {
    return `
      <div class="empty-state">
        <p class="empty-state-title">This folder is empty</p>
        <p class="empty-state-sub">
          Tap the + button to add data or a sub-folder.
        </p>
      </div>
    `;
  }
  if (searching && conversationsHere.length === 0) {
    return `
      <div class="empty-state">
        <p class="empty-state-title">No matches</p>
        <p class="empty-state-sub">
          Nothing matches "${escapeHtml(state.search)}". Try a different keyword or clear the search.
        </p>
      </div>
    `;
  }
  if (state.viewMode === VIEW_MODES.GRID) {
    return renderMasonryGridFolder(foldersHere, conversationsHere, tagMap, isRoot);
  }
  const folderHtml = foldersHere.map((f) => renderFolderCard(f, tagMap)).join('');
  const convHtml = conversationsHere.map((item) => renderListItem(item, tagMap)).join('');
  return folderHtml + convHtml;
}

export function currentLevelFolders() {
  const pid = state.currentFolderId;
  const ids = state.folderTree.childrenOf.get(pid == null ? null : pid) || [];
  return ids
    .map((id) => state.folderTree.byId.get(id))
    .filter(Boolean)
    .sort((a, b) => {
      // 1) Pinned folders float to the top of the current level. Folders
      //    and data items are rendered in separate passes (folderHtml
      //    first, convHtml second), so this comparator only needs to
      //    order folders relative to other folders.
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      // 2) Fall back to the existing sibling order, then id for stability.
      const ao = typeof a.order === 'number' ? a.order : 0;
      const bo = typeof b.order === 'number' ? b.order : 0;
      if (ao !== bo) return ao - bo;
      return (a.id || 0) - (b.id || 0);
    });
}

export function renderFolderCard(folder, tagMap) {
  const selected = state.selectedFolderIds.has(folder.id);
  const childCount = (state.folderTree.childrenOf.get(folder.id) || []).length;
  // Use the full-table counts so the item count is correct even when the
  // current scope filter has hidden most conversations (e.g. root view).
  const directCount = state.folderItemCounts.get(folder.id) || 0;
  // Visual redesign: instead of a colored stripe + a square swatch
  // background behind the icon (which felt dated), we now tint the
  // entire card with the folder's Morandi soft color and let a small
  // folder SVG carry the "this is a folder" affordance. CSS reads
  // these as custom properties so we can layer a colored selection
  // ring on top without losing the per-folder identity.
  const cardBg = softColorFor(folder.color);
  // Use the folder's raw color for the icon so it reads as the "true"
  // color of the folder against the softened background.
  const iconColor = folder.color || 'var(--color-accent-deep)';
  // Inline style scopes the per-folder colors to this single card only;
  // it doesn't leak because each card gets its own article element.
  const cardVars = `--folder-card-bg:${cardBg};--folder-card-icon-color:${iconColor};`;
  // Locked-by-ancestor: a parent folder up the tree is locked, so this
  // card is effectively read-only even if the user hasn't locked it
  // directly. We don't show the clickable corner toggle in that case
  // because unlocking the parent is the only way out.
  const isLockedByAncestor = state.lockedFolderIds.has(folder.id) && !folder.locked;
  const lockBadge = renderLockCornerBadge({ locked: !!folder.locked, id: folder.id, kind: 'folder' });
  return `
    <article class="data-list-folder-card ${selected ? 'is-selected' : ''} ${folder.locked ? 'is-locked-ancestor' : ''} ${isLockedByAncestor ? 'is-locked-by-ancestor' : ''}"
             data-id="${folder.id}" data-kind="folder"
             style="${cardVars}"
             tabindex="0">
      <label class="data-card-check ${state.selectMode ? 'is-visible' : ''}">
        <div class="data-card-checkbox">
          <svg class="data-card-check-icon" viewBox="0 0 12 12" aria-hidden="true">
            <polyline points="2,6 5,9 10,3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <input type="checkbox"
               class="data-card-checkbox-input"
               data-action="select-folder"
               data-id="${folder.id}"
               ${selected ? 'checked' : ''} />
      </label>

      <div class="data-list-folder-card-body" data-action="open-folder" data-id="${folder.id}">
        <div class="data-list-folder-card-text">
          <h3 class="data-list-folder-card-title">${escapeHtml(folder.name)}</h3>
          <div class="data-list-folder-card-meta">
            <span>${childCount} ${childCount === 1 ? 'folder' : 'folders'}</span>
            <span class="data-list-folder-card-meta-dot" aria-hidden="true">\u00B7</span>
            <span>${directCount} ${directCount === 1 ? 'item' : 'items'}</span>
          </div>
        </div>
        <div class="data-list-folder-card-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
          </svg>
        </div>
        <div class="data-list-folder-card-chevron" aria-hidden="true">\u203A</div>
      </div>
      ${renderCornerBadges({ lock: lockBadge, pin: renderPinCornerBadge({ pinned: !!folder.pinned }) })}
    </article>
  `;
}

/* ============================================================
   Masonry (row-first waterfall) layout
   ============================================================ */
const MASONRY_BREAKPOINTS = [
  { minWidth: 1024, columns: 4 },
  { minWidth: 640, columns: 3 },
  { minWidth: 0, columns: 2 },
];

export function getColumnCount() {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const match = MASONRY_BREAKPOINTS.find((bp) => width >= bp.minWidth);
  return match ? match.columns : 2;
}

function estimateCardHeight(item) {
  const title = (item.title || '').length;
  const firstTurn = (item.conversations || [])[0];
  const preview = (firstTurn ? firstTurn.content || '' : '').length;
  const tags = (item.tags || []).length;
  const turns = (item.conversations || []).length;

  let height = 88;
  height += Math.ceil(title / 18) * 16;
  const previewLineChars = 32;
  const previewLines = Math.min(2, Math.ceil(preview / previewLineChars));
  height += previewLines * 16;
  if (tags > 0) height += Math.ceil(tags / 6) * 22 + 4;
  if (turns > 1) height += Math.min(20, Math.log2(turns) * 6);
  height += 8;
  return height;
}

function distributeToColumns(items, columnCount) {
  const columns = Array.from({ length: columnCount }, () => ({ height: 0, items: [] }));
  for (const item of items) {
    let targetIdx = 0;
    for (let i = 1; i < columns.length; i++) {
      if (columns[i].height < columns[targetIdx].height) targetIdx = i;
    }
    columns[targetIdx].items.push(item);
    columns[targetIdx].height += estimateCardHeight(item);
  }
  return columns;
}

function renderMasonryGridFolder(folders, items, tagMap, _isRoot) {
  // The caller decides whether to pass folders or an empty list (search
  // mode). This guard keeps the function safe to call on its own and makes
  // the contract obvious: when searching, only data items go into the grid.
  const searching = !!(state.search && state.search.trim());
  const foldersToShow = searching ? [] : (folders || []);
  const itemsToShow = searching ? (items || []) : (items || []).filter((it) => it);
  const columnCount = getColumnCount();
  const columns = distributeToColumns(foldersToShow.concat(itemsToShow), columnCount);
  return columns.map((col) => `
    <div class="masonry-column">
      ${col.items.map((it) => {
        if (it && it.parentId !== undefined) return renderFolderCard(it, tagMap);
        return renderListItem(it, tagMap);
      }).join('')}
    </div>
  `).join('');
}

export function renderListItem(item, tagMap) {
  const trained = !!item.trained;
  const selected = state.selectedIds.has(item.id);
  const tagsHtml = renderTagBadges(item.tags || [], tagMap);

  const firstTurn = (item.conversations || [])[0];
  const preview = firstTurn ? truncate(firstTurn.content || '', 90) : '(empty)';

  // Lock state for the corner badge. We surface the closed badge in two
  // cases: the record is directly locked, or a parent folder up the
  // chain is locked (effective-locked via buildLockedAncestorSet).
  // Distinguishing them via the title attribute lets the user see
  // exactly why the badge is showing without having to dig further.
  const isSelfLocked = !!item.locked;
  const isLockedByAncestor = state.lockedConvIds.has(item.id) && !isSelfLocked;
  // When the lock is inherited from a folder, name that folder in the
  // badge title so the user knows where the protection actually lives.
  const lockedAncestor = isLockedByAncestor
    ? findLockedAncestor(state.folderTree, item.folderId)
    : null;
  const lockBadgeTitle = isSelfLocked
    ? 'Locked. Unlock from the detail page.'
    : (lockedAncestor
        ? `Protected by parent folder "${lockedAncestor.name}".`
        : 'Protected by a parent folder.');
  const lockBadgeHtml = (isSelfLocked || isLockedByAncestor)
    ? `<span class="lock-badge lock-badge--closed lock-badge--corner" role="img" aria-label="${escapeHtml(lockBadgeTitle)}" title="${escapeHtml(lockBadgeTitle)}">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="4" y="11" width="16" height="10" rx="2"/>
          <path d="M8 11V7a4 4 0 0 1 8 0v4"/>
        </svg>
      </span>`
    : '';

  // When the user is searching or filtering (so results may come from
  // outside the current folder), each card shows the folder it lives in
  // so users can tell where a result came from. Without a search/filter
  // the list is always just the current folder, so the badge would only
  // be noise. A small folder SVG icon (instead of the colour dot used
  // for tags) helps distinguish folder badges from tag badges at a glance.
  const showFolderBadge = isShowingSource();
  let folderBadgeHtml = '';
  if (showFolderBadge && item.folderId != null) {
    const folder = state.folderTree.byId.get(item.folderId);
    if (folder) {
      const bg = softColorFor(folder.color);
      const fg = contrastTextFor(folder.color);
      folderBadgeHtml = `
        <span class="data-card-folder-badge" style="--chip-bg:${bg};--chip-text:${fg};" title="${escapeHtml(folder.name)}">
          <span class="data-card-folder-badge-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
            </svg>
          </span>
          <span>${escapeHtml(folder.name)}</span>
        </span>
      `;
    }
  }

  return `
    <article class="data-card ${trained ? 'is-trained' : ''} ${selected ? 'is-selected' : ''} ${isLockedByAncestor ? 'is-locked-by-ancestor' : ''}"
             data-id="${item.id}" data-kind="data"
             tabindex="0">
      <label class="data-card-check ${state.selectMode ? 'is-visible' : ''}">
        <div class="data-card-checkbox">
          <svg class="data-card-check-icon" viewBox="0 0 12 12" aria-hidden="true">
            <polyline points="2,6 5,9 10,3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <input type="checkbox"
               class="data-card-checkbox-input"
               data-action="select"
               data-id="${item.id}"
               ${selected ? 'checked' : ''} />
      </label>

      <div class="data-card-body" data-action="open" data-id="${item.id}">
        <div class="data-card-header">
          <h3 class="data-card-title">${escapeHtml(item.title || '(untitled)')}</h3>
        </div>

        <p class="data-card-preview">${escapeHtml(preview)}</p>

        <div class="data-card-meta">
          <span class="data-card-rating">${renderStarRating(item.starRating || 0)}</span>
          <span class="data-card-meta-dot" aria-hidden="true">\u00B7</span>
          <span class="data-card-date">${formatDate(item.createdAt)}</span>
          <span class="data-card-meta-dot" aria-hidden="true">\u00B7</span>
          <span class="data-card-count">${(item.conversations || []).length} turns</span>
          ${folderBadgeHtml}
        </div>

        ${tagsHtml ? `<div class="data-card-tags">${tagsHtml}</div>` : ''}
      </div>
      ${renderCornerBadges({ lock: lockBadgeHtml, pin: renderPinCornerBadge({ pinned: !!item.pinned }) })}
    </article>
  `;
}

function truncate(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '\u2026' : s;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}