// js/components/filter.js - Filter panel component
//
// Compact icon-toolbar UI: a row of 4 stroke icons (Tags / Star / Trained /
// Date) anchored under the filter button. Tapping an icon expands
// a single section panel below the toolbar; only one section is open at a
// time. Each section renders its options as a row of toggleable chips.
//
// Selection model (multi-select with "all" default):
//   - Each dimension is either the literal string 'all' (default = no
//     filtering on that dimension) or an Array of selected values.
//   - 'all' is equivalent to "every option in the universe is selected"
//     and matches every data item on that dimension.
//   - An empty Array means the user has deselected every option, which
//     matches NOTHING (so the data list becomes empty on that dimension).
//   - A non-empty Array matches items where the dimension matches ANY of
//     the values (OR-within-dimension).
//
// Multiple dimensions combine with AND (tags OR star OR trained OR date).

import { escapeHtml } from './layout.js';

/* ============================================================
   Constants
   ============================================================ */

// Sentinels / virtual values used to round-trip data that doesn't have a
// natural string id.
export const UNTRAINED = 'untrained';
export const TRAINED = 'trained';

// Possible star ratings we render. 0 means "unrated" (we don't render it as a
// star; the user can include/exclude unrated items via the separate toggle).
export const STAR_VALUES = [1, 2, 3, 4, 5];

/* ============================================================
   Default filter state
   ============================================================ */

export const FILTER_PRESET = {
  tags: 'all',         // 'all' | tagId[]
  folders: 'all',      // 'all' | folderId[]   (null entries match unfiled)
  starRatings: 'all',  // 'all' | number[] (1-5) ; 0 (unrated) is handled separately
  includeUnrated: true,// include items with starRating === 0
  trained: 'all',      // 'all' | ('trained'|'untrained')[]
  dateFrom: null,      // 'YYYY-MM-DD' | null
  dateTo: null,
};

/* ============================================================
   Pure helpers
   ============================================================ */

export function clonePreset() {
  return {
    tags: 'all',
    folders: 'all',
    starRatings: 'all',
    includeUnrated: true,
    trained: 'all',
    dateFrom: null,
    dateTo: null,
  };
}

function isAll(v) { return v === 'all' || v == null; }

export function isFilterEmpty(f) {
  if (!f) return true;
  return (
    isAll(f.tags) &&
    isAll(f.folders) &&
    isAll(f.starRatings) &&
    f.includeUnrated !== false &&
    isAll(f.trained) &&
    !f.dateFrom &&
    !f.dateTo
  );
}

// Count of "active restrictions" - used for the dot indicator on the icon.
// We say a dimension is "actively restricting" when it isn't 'all' (so even an
// empty array counts as a restriction: the user has deselected everything).
export function activeFilterCount(f) {
  if (!f) return 0;
  let n = 0;
  if (!isAll(f.tags)) n++;
  if (!isAll(f.folders)) n++;
  if (!isAll(f.starRatings)) n++;
  if (f.includeUnrated === false) n++;
  if (!isAll(f.trained)) n++;
  if (f.dateFrom || f.dateTo) n++;
  return n;
}

// Per-dimension "is this dimension actively restricting?"
function activeSections(filter) {
  return {
    tags:       !isAll(filter.tags),
    folders:    !isAll(filter.folders),
    star:       !isAll(filter.starRatings) || filter.includeUnrated === false,
    trained:    !isAll(filter.trained),
    date:       !!filter.dateFrom || !!filter.dateTo,
  };
}

function formatYMD(d) {
  if (!d) return '';
  if (typeof d === 'string') return d;
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/* ============================================================
   Inline SVG icons
   ============================================================ */
const ICONS = {
  tag: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
  folder: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  star: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="8 12 11 15 16 9"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
  checkMini: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  xMini: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
};

/* ============================================================
   Section state helpers
   ============================================================ */

// Returns the active "universe" for a given dimension - i.e. the set of
// possible values the user could choose from.
function universe(section, opts) {
  switch (section) {
    case 'tags':
      return (opts.tags || []).map((t) => t.id);
    case 'folders': {
      // Folders: real folder ids PLUS a virtual `null` entry that represents
      // unfiled items. We encode null as the literal string '__null__' in
      // the universe so DOM keys stay strings.
      const ids = (opts.folders || []).map((f) => f.id);
      // Always include the unfiled option - users may want to filter to
      // just the unfiled bucket.
      ids.push('__null__');
      return ids;
    }
    case 'star':
      // 1..5 are always available; unrated is a separate toggle
      return STAR_VALUES;
    case 'trained':
      return [TRAINED, UNTRAINED];
    default:
      return [];
  }
}

// Is every option in `universe` currently selected?
function isAllSelected(filter, section, opts) {
  const u = universe(section, opts);
  if (u.length === 0) return true;
  const selected = currentSelected(filter, section, opts);
  return u.every((v) => selected.includes(v));
}

// Is nothing currently selected?
function isNoneSelected(filter, section) {
  const selected = currentSelected(filter, section, null);
  return Array.isArray(selected) && selected.length === 0;
}

// Returns the array of currently selected values for a dimension (never 'all').
function currentSelected(filter, section, _opts) {
  switch (section) {
    case 'tags':       return isAll(filter.tags)       ? [] : (filter.tags || []);
    case 'folders':    return isAll(filter.folders)    ? [] : (filter.folders || []);
    case 'star':       return isAll(filter.starRatings) ? [] : (filter.starRatings || []);
    case 'trained':    return isAll(filter.trained)    ? [] : (filter.trained || []);
    default: return [];
  }
}

// In-place array helper that toggles a value.
function toggleInArray(arr, val) {
  const idx = arr.indexOf(val);
  if (idx >= 0) arr.splice(idx, 1);
  else arr.push(val);
  return arr;
}

/* ============================================================
   Render
   ============================================================ */

export function renderFilterPanel(filter, opts) {
  opts = opts || {};
  const tags = opts.tags || [];
  const folders = opts.folders || [];
  // `showFolders` controls whether the folder dimension is rendered. When
  // false (folder mode default), the universe doesn't leak the location
  // context. Caller decides based on `mode`.
  const showFolders = opts.showFolders !== false;
  const openSection = opts.openSection || '';
  const sections = activeSections(filter);
  if (!showFolders) sections.folders = false;

  return `
    <div class="filter-panel" role="region" aria-label="Filter conversations">
      ${renderIconRow(filter, sections, openSection, { showFolders })}
      <div class="filter-section-stack">
        ${openSection === 'tags'    ? renderTagsSection(filter, { tags }) : ''}
        ${openSection === 'folders' ? renderFoldersSection(filter, { folders }) : ''}
        ${openSection === 'star'    ? renderStarSection(filter, { tags }) : ''}
        ${openSection === 'trained' ? renderTrainedSection(filter, { tags }) : ''}
        ${openSection === 'date'    ? renderDateSection(filter, { tags }) : ''}
      </div>
    </div>
  `;
}

function renderIconRow(filter, sections, openSection, opts = {}) {
  const showFolders = opts.showFolders !== false;
  const isActive = !isFilterEmpty(filter);
  const count = activeFilterCount(filter);

  const resetBtn = `
    <button type="button"
            class="filter-icon-btn filter-icon-btn-reset"
            data-action="reset-filters"
            aria-label="Reset all filters"
            title="Reset all">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="1 4 1 10 7 10"/>
        <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>
      </svg>
    </button>
  `;

  const tail = isActive
    ? resetBtn
    : `<span class="filter-panel-count" aria-live="polite">No filters</span>`;

  const hint = count > 0 ? `<span class="filter-panel-count">${count} active</span>` : '';

  return `
    <div class="filter-icon-row" role="toolbar" aria-label="Filter dimensions">
      ${iconButton('tags',    ICONS.tag,      sections.tags,    openSection === 'tags')}
      ${showFolders ? iconButton('folders', ICONS.folder,    sections.folders, openSection === 'folders') : ''}
      ${iconButton('star',    ICONS.star,     sections.star,    openSection === 'star')}
      ${iconButton('trained', ICONS.check,    sections.trained, openSection === 'trained')}
      ${iconButton('date',    ICONS.calendar, sections.date,    openSection === 'date')}
      <span class="filter-icon-spacer" aria-hidden="true"></span>
      ${hint}
      ${tail}
    </div>
  `;
}

function iconButton(section, svg, isActive, isOpen) {
  const cls = ['filter-icon-btn'];
  if (isOpen) cls.push('is-open');
  if (isActive) cls.push('is-active');
  const dot = isActive ? '<span class="filter-icon-dot" aria-hidden="true"></span>' : '';
  const labelMap = {
    tags: 'Tags',
    folders: 'Folder',
    star: 'Star rating',
    trained: 'Training status',
    date: 'Date range',
  };
  return `
    <button type="button"
            class="${cls.join(' ')}"
            data-action="open-section"
            data-section="${section}"
            aria-label="${labelMap[section]}${isActive ? ' (active)' : ''}"
            aria-expanded="${isOpen ? 'true' : 'false'}">
      ${svg}${dot}
    </button>
  `;
}

function renderMiniToolbar(section, filter, opts) {
  const u = universe(section, opts);
  // No toolbar for the date section - it has its own clear button.
  if (section === 'date') return '';
  if (u.length === 0) return '';

  const allOn = isAllSelected(filter, section, opts);
  const noneOn = isNoneSelected(filter, section);

  // Show "All" when not everything is selected; show "Clear" when at least one
  // thing is selected. Hide both when everything is already selected AND the
  // dimension is in its default 'all' state (no point re-clicking "All").
  const showAll   = !allOn;
  const showClear = !noneOn;

  if (!showAll && !showClear) return '';

  return `
    <div class="filter-mini-toolbar">
      ${showAll ? `
        <button type="button" class="filter-mini-btn"
                data-action="select-all-section" data-section="${section}"
                aria-label="Select all ${section} options">
          ${ICONS.checkMini}<span>All</span>
        </button>
      ` : ''}
      ${showClear ? `
        <button type="button" class="filter-mini-btn filter-mini-btn-clear"
                data-action="clear-section" data-section="${section}"
                aria-label="Clear ${section} selection">
          ${ICONS.xMini}<span>Clear</span>
        </button>
      ` : ''}
    </div>
  `;
}

function renderTagsSection(filter, opts) {
  const tags = opts.tags || [];
  if (tags.length === 0) {
    return `<div class="filter-section-panel">
      <div class="filter-empty">No tags yet. Create some in the Tags page.</div>
    </div>`;
  }
  const chips = tags.map((tag) => {
    const selected = Array.isArray(filter.tags) && filter.tags.includes(tag.id);
    return `
      <button type="button"
              class="filter-tag-chip ${selected ? 'is-active' : ''}"
              data-action="toggle-tag" data-val="${tag.id}"
              style="--chip-bg:${selected ? tag.color : 'transparent'};
                     --chip-border:${tag.color};
                     --chip-text:${selected ? '#FFFFFF' : tag.color};">
        <span>${escapeHtml(tag.name)}</span>
      </button>
    `;
  }).join('');
  return `
    <div class="filter-section-panel">
      ${renderMiniToolbar('tags', filter, opts)}
      <div class="filter-chip-row">${chips}</div>
    </div>
  `;
}

function renderFoldersSection(filter, opts) {
  const folders = opts.folders || [];
  // The "Unfiled" pseudo-option is always available as a chip in addition
  // to the real folders.
  const unfiledSelected = Array.isArray(filter.folders) && filter.folders.includes('__null__');
  const unfiledChip = `
    <button type="button"
            class="filter-folder-chip ${unfiledSelected ? 'is-active' : ''}"
            data-action="toggle-folder" data-val="__null__"
            aria-pressed="${unfiledSelected ? 'true' : 'false'}">
      <span class="filter-folder-chip-swatch filter-folder-chip-swatch-none" aria-hidden="true"></span>
      <span>Unfiled</span>
    </button>
  `;
  if (folders.length === 0) {
    return `
      <div class="filter-section-panel">
        ${renderMiniToolbar('folders', filter, { folders: [] })}
        <div class="filter-chip-row">${unfiledChip}
          <span class="filter-folder-empty-hint">No folders yet. Create some in the Folders page.</span>
        </div>
      </div>
    `;
  }
  const chips = folders.map((folder) => {
    const selected = Array.isArray(filter.folders) && filter.folders.includes(folder.id);
    return `
      <button type="button"
              class="filter-folder-chip ${selected ? 'is-active' : ''}"
              data-action="toggle-folder" data-val="${folder.id}"
              aria-pressed="${selected ? 'true' : 'false'}"
              style="--chip-bg:${selected ? folder.color : 'transparent'};
                     --chip-border:${folder.color};
                     --chip-text:${selected ? '#FFFFFF' : folder.color};">
        <span class="filter-folder-chip-swatch" style="background:${folder.color};" aria-hidden="true"></span>
        <span>${escapeHtml(folder.name)}</span>
      </button>
    `;
  }).join('');
  return `
    <div class="filter-section-panel">
      ${renderMiniToolbar('folders', filter, opts)}
      <div class="filter-chip-row">${unfiledChip}${chips}</div>
    </div>
  `;
}

function renderStarSection(filter, opts) {
  const chips = STAR_VALUES.map((v) => {
    const selected = Array.isArray(filter.starRatings) && filter.starRatings.includes(v);
    return `
      <button type="button"
              class="filter-star-chip ${selected ? 'is-active' : ''}"
              data-action="toggle-star" data-val="${v}"
              aria-pressed="${selected ? 'true' : 'false'}"
              aria-label="${v} star${v > 1 ? 's' : ''}">
        <span class="filter-star-icon" aria-hidden="true">${ICONS.star}</span>
        <span>${v}</span>
      </button>
    `;
  }).join('');

  const includeUnrated = filter.includeUnrated !== false;
  const unratedChip = `
    <button type="button"
            class="filter-star-chip ${includeUnrated ? 'is-active' : ''}"
            data-action="toggle-unrated"
            aria-pressed="${includeUnrated ? 'true' : 'false'}"
            title="Items without a star rating">
      <span>Unrated</span>
    </button>
  `;

  return `
    <div class="filter-section-panel">
      ${renderMiniToolbar('star', filter, opts)}
      <div class="filter-chip-row">${chips}${unratedChip}</div>
    </div>
  `;
}

function renderTrainedSection(filter, opts) {
  const selected = Array.isArray(filter.trained) ? filter.trained : [];
  const makeChip = (val, label) => {
    const isOn = selected.includes(val);
    return `
      <button type="button"
              class="filter-radio-chip ${isOn ? 'is-active' : ''}"
              data-action="toggle-trained" data-val="${val}"
              aria-pressed="${isOn ? 'true' : 'false'}">
        ${label}
      </button>
    `;
  };
  return `
    <div class="filter-section-panel">
      ${renderMiniToolbar('trained', filter, opts)}
      <div class="filter-chip-row">
        ${makeChip(TRAINED, 'Trained')}
        ${makeChip(UNTRAINED, 'Untrained')}
      </div>
    </div>
  `;
}

function renderDateSection(filter, opts) {
  const hasAny = filter.dateFrom || filter.dateTo;
  const clearBtn = hasAny
    ? `<button type="button" class="filter-link-btn" data-action="clear-dates">Clear dates</button>` : '';
  return `
    <div class="filter-section-panel">
      <div class="filter-date-row">
        <input type="date" class="filter-date-input"
               value="${formatYMD(filter.dateFrom)}"
               data-action="set-date-from"
               aria-label="From date" />
        <span class="filter-date-sep" aria-hidden="true">&rarr;</span>
        <input type="date" class="filter-date-input"
               value="${formatYMD(filter.dateTo)}"
               data-action="set-date-to"
               aria-label="To date" />
      </div>
      ${clearBtn ? `<div class="filter-date-actions">${clearBtn}</div>` : ''}
    </div>
  `;
}

/* ============================================================
   Bindings
   ============================================================ */

export function bindFilterPanel(root, filter, callbacks) {
  if (!root) return;
  const onChange = (callbacks && callbacks.onChange) || function () {};
  let _openSection = (callbacks && callbacks.openSection) || '';
  let _opts = (callbacks && callbacks.opts) || null;

  // Click delegation
  root.addEventListener('click', (e) => {
    // Icon toggle: open / close the corresponding section.
    const openBtn = e.target.closest('[data-action="open-section"]');
    if (openBtn) {
      e.stopPropagation();
      const section = openBtn.dataset.section;
      _openSection = (_openSection === section) ? '' : section;
      rerender();
      onChange(filter, _openSection || 'open');
      return;
    }

    // Per-chip toggle handlers.
    const tag = e.target.closest('[data-action="toggle-tag"]');
    if (tag) {
      const id = Number(tag.dataset.val);
      if (isAll(filter.tags)) filter.tags = [];
      toggleInArray(filter.tags, id);
      rerender();
      onChange(filter, 'tags');
      return;
    }

    const folderChip = e.target.closest('[data-action="toggle-folder"]');
    if (folderChip) {
      // The chip stores either a numeric id or the '__null__' sentinel for
      // unfiled. We store both forms verbatim so db.matchesFilter can map
      // '__null__' to conversations whose folderId is null.
      const raw = folderChip.dataset.val;
      const id = raw === '__null__' ? '__null__' : Number(raw);
      if (isAll(filter.folders)) filter.folders = [];
      toggleInArray(filter.folders, id);
      rerender();
      onChange(filter, 'folders');
      return;
    }

    const star = e.target.closest('[data-action="toggle-star"]');
    if (star) {
      const v = Number(star.dataset.val);
      if (isAll(filter.starRatings)) filter.starRatings = [];
      toggleInArray(filter.starRatings, v);
      rerender();
      onChange(filter, 'star');
      return;
    }

    const unrated = e.target.closest('[data-action="toggle-unrated"]');
    if (unrated) {
      filter.includeUnrated = !filter.includeUnrated;
      rerender();
      onChange(filter, 'star');
      return;
    }

    const trained = e.target.closest('[data-action="toggle-trained"]');
    if (trained) {
      const val = trained.dataset.val;
      if (isAll(filter.trained)) filter.trained = [];
      toggleInArray(filter.trained, val);
      rerender();
      onChange(filter, 'trained');
      return;
    }

    const allSection = e.target.closest('[data-action="select-all-section"]');
    if (allSection) {
      const section = allSection.dataset.section;
      selectAllSection(filter, section, _opts);
      rerender();
      onChange(filter, section);
      return;
    }

    const clearSection = e.target.closest('[data-action="clear-section"]');
    if (clearSection) {
      const section = clearSection.dataset.section;
      clearSectionFn(filter, section);
      rerender();
      onChange(filter, section);
      return;
    }

    const reset = e.target.closest('[data-action="reset-filters"]');
    if (reset) {
      Object.assign(filter, clonePreset());
      _openSection = '';
      rerender();
      onChange(filter, null);
      return;
    }

    const clearDates = e.target.closest('[data-action="clear-dates"]');
    if (clearDates) {
      filter.dateFrom = null;
      filter.dateTo = null;
      rerender();
      onChange(filter, 'date');
      return;
    }
  });

  // Input/select delegation
  root.addEventListener('change', (e) => {
    const from = e.target.closest('[data-action="set-date-from"]');
    if (from) {
      filter.dateFrom = from.value || null;
      onChange(filter, 'date');
      return;
    }
    const to = e.target.closest('[data-action="set-date-to"]');
    if (to) {
      filter.dateTo = to.value || null;
      onChange(filter, 'date');
      return;
    }
  });

  // Date inputs fire `input` events continuously while picking a day in some
  // browsers; we only need `change` (which fires on commit). No extra wiring.
  // But we DO need a click delegation guard so clicks inside the panel
  // don't bubble to document and trigger outside-click close.

  function rerender() {
    root.innerHTML = renderFilterPanel(filter, Object.assign({}, _opts || {}, { openSection: _openSection }));
  }

  // Expose a refresh helper so callers can swap options (e.g. after tags
  // are loaded from IndexedDB).
  root.__filterPanel = {
    setOptions(opts) {
      _opts = opts || {};
      // If the open section no longer exists in the new options universe,
      // close it. Otherwise keep it open so the user doesn't lose context.
      rerender();
    },
    openSection(s) { _openSection = s || ''; rerender(); },
    getOpenSection() { return _openSection; },
    close() { _openSection = ''; rerender(); },
    refresh() { rerender(); },
  };
}

function selectAllSection(filter, section, opts) {
  const u = universe(section, opts);
  switch (section) {
    case 'tags':    filter.tags = u.slice(); break;
    case 'folders': filter.folders = u.slice(); break;
    case 'star':    filter.starRatings = u.slice(); filter.includeUnrated = true; break;
    case 'trained': filter.trained = u.slice(); break;
    default: break;
  }
}

function clearSectionFn(filter, section) {
  switch (section) {
    case 'tags':    filter.tags = []; break;
    case 'folders': filter.folders = []; break;
    case 'star':    filter.starRatings = []; filter.includeUnrated = false; break;
    case 'trained': filter.trained = []; break;
    default: break;
  }
}

/* ============================================================
   Top-level mount helper
   ============================================================ */

/**
 * Mount the filter panel into `mountEl`. Returns a handle with helpers
 * for refreshing the option source and showing/hiding the panel.
 *
 * @param {HTMLElement} mountEl
 * @param {object} filter
 * @param {object} opts
 * @param {Array}  opts.tags
 * @param {Function} onChange
 */
export function mountFilterPanel(mountEl, filter, opts, onChange) {
  if (!mountEl) return emptyHandle();
  const safeOpts = Object.assign({ tags: [], folders: [], showFolders: true }, opts || {});
  mountEl.innerHTML = renderFilterPanel(filter, Object.assign({}, safeOpts, { openSection: '' }));
  bindFilterPanel(mountEl, filter, {
    onChange,
    opts: safeOpts,
    openSection: '',
  });
  return {
    show() { mountEl.classList.remove('hidden'); },
    hide() {
      mountEl.classList.add('hidden');
      if (mountEl.__filterPanel) mountEl.__filterPanel.close();
    },
    toggle() {
      if (mountEl.classList.contains('hidden')) {
        mountEl.classList.remove('hidden');
      } else {
        if (mountEl.__filterPanel) mountEl.__filterPanel.close();
        mountEl.classList.add('hidden');
      }
    },
    isVisible() { return !mountEl.classList.contains('hidden'); },
    update(newOpts) {
      const next = Object.assign({ tags: [], folders: [], showFolders: true }, newOpts || {});
      if (mountEl.__filterPanel) mountEl.__filterPanel.setOptions(next);
      else mountEl.innerHTML = renderFilterPanel(filter, Object.assign({}, next, { openSection: '' }));
    },
  };
}

function emptyHandle() {
  return {
    show() {}, hide() {}, toggle() {}, isVisible() { return false; }, update() {},
  };
}
