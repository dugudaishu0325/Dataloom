// js/pages/settings/tags.js - Embedded tag manager (was tagManager.js)
//
// Owns the Tags card end-to-end: the markup inside it, the tag dialog, the
// ⋯ overflow menu, and every CRUD flow.
//
// CONTRACT: no tag operation calls rerender(). The surrounding `.app-main`
// is `overflow-y: auto`; rebuilding `#page-container` would reset scrollTop
// to 0 and jump the user to the top of Settings on every tag change.
// Instead tag operations update only #tag-list, the stats tiles, and the
// tags summary — see applyTagChange() and updateTagSummary().
//
// openNewTagDialog / openEditTagDialog are exported from js/pages/settings.js
// for cross-page callers (tagSelector.js imports the former).

import { getTagsWithUsage, addTag, updateTag, deleteTag } from '../../services/db.js';
import { escapeHtml } from '../../components/layout.js';
import { confirmDialog, alertDialog } from '../../components/dialog.js';
import { mountOverflowTrigger } from '../../components/overflowMenu.js';
import { state } from './state.js';
import { PRESET_COLORS, rgbToHex, DEFAULT_COLOR } from '../../services/palette.js';
import { t } from '../../i18n.js';

/* ============================================================
   Loading
   ============================================================ */

export async function loadTags() {
  state.tagLoading = true;
  renderTagList();
  try {
    state.tags = await getTagsWithUsage();
  } catch (err) {
    console.error('[settings] tag load failed:', err);
    state.tags = [];
  } finally {
    state.tagLoading = false;
  }
}

/* ============================================================
   Markup
   ============================================================ */

export function renderTagSection() {
  return `
    <div class="card settings-card is-collapsed" id="tags-card">
      <div class="settings-card-header" id="tags-card-header" role="button" aria-expanded="false" tabindex="0">
        <h3 class="settings-card-title">${t('settingsTags.cardTitle')}</h3>
        <button type="button" class="settings-card-toggle" aria-label="${t('settingsTags.toggleSection')}" tabindex="-1">
          <span class="settings-card-chevron" aria-hidden="true">\u203A</span>
        </button>
      </div>

      <div class="settings-card-collapsible">
        <p class="settings-card-desc">${t('settingsTags.description')}</p>

        <div class="tag-manager-toolbar tag-manager-toolbar-embedded">
          <div class="tag-manager-summary" id="tag-manager-summary">
            ${t('settingsTags.summary', { count: state.tags.length })}
          </div>
          <button type="button" class="btn btn-primary btn-extra-small" id="tag-new-btn">${t('settingsTags.newTag')}</button>
        </div>

        <div class="tag-manager-list" id="tag-list">
          ${renderTagItems()}
        </div>
      </div>
    </div>
  `;
}

function renderTagItems() {
  if (state.tagLoading) {
    return `<div class="empty-state">${t('settingsTags.loading')}</div>`;
  }
  if (state.tags.length === 0) {
    return `
      <div class="empty-state">
        <p class="empty-state-title">${t('settingsTags.emptyTitle')}</p>
        <p class="empty-state-sub">
          ${t('settingsTags.emptySub')}
        </p>
      </div>
    `;
  }
  return state.tags.map((tag) => renderTagItem(tag)).join('');
}

function renderTagItem(tag) {
  return `
    <article class="tag-row" data-id="${tag.id}">
      <span class="tag-row-swatch" style="--swatch-color:${escapeHtml(tag.color)};" aria-hidden="true"></span>
      <div class="tag-row-body">
        <div class="tag-row-name">${escapeHtml(tag.name)}</div>
        <div class="tag-row-meta">${t('settingsTags.useCount', { count: tag.count })}</div>
      </div>
      <button type="button" class="tag-row-overflow-btn"
              data-action="open-tag-menu"
              data-id="${tag.id}"
              aria-haspopup="true" aria-expanded="false"
              aria-label="${t('settingsTags.moreActions', { name: escapeHtml(tag.name) })}">&#8943;</button>
    </article>
  `;
}

/* ============================================================
   Scoped DOM updates
   ============================================================ */

/**
 * Re-render ONLY the tag list region (#tag-list) inside the tags card.
 * Scoped by contract — never touches #page-container (see file header).
 * Row handlers are delegated on #page-container (bindTagEvents), so
 * replacing #tag-list's innerHTML loses no click handlers.
 */
function renderTagList() {
  const list = document.getElementById('tag-list');
  if (list) list.innerHTML = renderTagItems();
}

function updateTagSummary() {
  const el = document.getElementById('tag-manager-summary');
  if (!el) return;
  const n = state.tags.length;
  el.textContent = t('settingsTags.summary', { count: n });
}

/**
 * Run a tag-mutating DB operation and apply every DOM update that should
 * follow. The single place that decides what a tag change touches — and
 * the single place that promises never to call rerender().
 *
 * @param {() => Promise<void>} fn  The DB write (may throw on duplicate /
 *   validation errors; callers own the error message).
 * @param {() => void} onStatsChanged  Shell hook that refreshes the stats
 *   tiles after the write.
 */
export async function applyTagChange(fn, onStatsChanged) {
  await fn();
  await loadTags();
  renderTagList();
  updateTagSummary();
  onStatsChanged();
  notifyTagChange();
}

function notifyTagChange() {
  window.__dataLoomTagsDirty = true;
  const listMod = window.__dataListModule;
  if (listMod && typeof listMod.refresh === 'function') {
    listMod.refresh().catch(() => {});
  }
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * @param {() => void} onStatsChanged  Shell hook, see applyTagChange.
 */
export function bindTagEvents(onStatsChanged) {
  const root = document.getElementById('page-container');
  if (!root) return;

  // The ⋯ primitive owns click-on-trigger / outside-click / Escape / aria.
  // It routes each menu item's click back via onAction(actionId, trigger).
  // Bound once per page mount — the delegated listener is idempotent across
  // re-renders, so no flag is needed here.
  if (root.dataset.tagOverflowBound !== '1') {
    root.dataset.tagOverflowBound = '1';
    mountOverflowTrigger({
      rootEl: root,
      container: root,
      triggerSelector: '[data-action="open-tag-menu"]',
      items: [
        { id: 'edit-tag',   label: t('settingsTags.menuEdit') },
        { id: 'delete-tag', label: t('settingsTags.menuDelete'), danger: true },
      ],
      onAction: async (actionId, trigger) => {
        const id = Number(trigger.dataset.id);
        if (actionId === 'edit-tag') {
          await handleEditTag(id, onStatsChanged);
        } else if (actionId === 'delete-tag') {
          await handleDeleteTag(id, onStatsChanged);
        }
      },
    });
  }

  const newBtn = root.querySelector('#tag-new-btn');
  if (newBtn) {
    newBtn.addEventListener('click', async () => {
      const result = await openNewTagDialog();
      if (!result) return;
      try {
        await applyTagChange(() => addTag(result.name, result.color), onStatsChanged);
      } catch (err) {
        console.error('[settings] tag add failed:', err);
        const message = err && err.code === 'DUPLICATE_TAG'
          ? err.message
          : t('settingsTags.createError');
        await alertDialog(message, { title: t('common.error') });
      }
    });
  }
}

async function handleEditTag(id, onStatsChanged) {
  const tag = state.tags.find((t) => t.id === id);
  if (!tag) return;
  const result = await openEditTagDialog(tag);
  if (!result) return;
  try {
    await applyTagChange(() => updateTag(id, { name: result.name, color: result.color }), onStatsChanged);
  } catch (err) {
    console.error('[settings] tag edit failed:', err);
    const message = err && err.code === 'DUPLICATE_TAG'
      ? t('settingsTags.duplicateName', { name: result.name })
      : t('settingsTags.saveError');
    await alertDialog(message, { title: t('common.error') });
  }
}

async function handleDeleteTag(id, onStatsChanged) {
  const tag = state.tags.find((t) => t.id === id);
  if (!tag) return;
  const ok = await confirmDialog(
    tag.count > 0
      ? t('settingsTags.deleteUsed', { count: tag.count })
      : t('settingsTags.deleteUnused'),
    { title: t('settingsTags.deleteTitle', { name: tag.name }), confirmText: t('common.delete'), confirmVariant: 'danger' }
  );
  if (!ok) return;
  try {
    await applyTagChange(() => deleteTag(id), onStatsChanged);
  } catch (err) {
    console.error('[settings] tag delete failed:', err);
    await alertDialog(t('settingsTags.deleteFailed'), { title: t('common.error') });
  }
}

/* ============================================================
   Tag dialog (shared by create and edit flows)
   ============================================================ */

/**
 * The same dialog body, color picker, and keyboard/click handling is
 * shared between the create-new-tag and edit-tag flows. The two thin
 * wrappers below only choose the title / confirm label / initial values —
 * there is no behaviour branching inside the body itself, so changes to
 * the layout or the picker cannot accidentally diverge between the flows.
 */
function openTagDialog({ title, confirmText, initial }) {
  return new Promise((resolve) => {
    closeExistingTagDialog();

    const seedColor = (initial && initial.color) || PRESET_COLORS[0];
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'tag-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-tag-create" role="dialog" aria-modal="true">
        <h3 class="dialog-title">${escapeHtml(title)}</h3>
        <div class="tag-dialog-field">
          <label class="dialog-label">${t('settingsTags.dialogName')}</label>
          <input type="text" class="dialog-input" id="tag-dialog-name"
                 placeholder="${t('settingsTags.dialogNamePlaceholder')}" maxlength="40"
                 value="${escapeHtml((initial && initial.name) || '')}" />
        </div>
        <div class="tag-dialog-field">
          <label class="dialog-label">${t('settingsTags.dialogColor')}</label>
          <div class="color-picker" id="tag-dialog-colors">
            ${renderColorPicker(seedColor)}
          </div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">${t('common.cancel')}</button>
          <button type="button" class="btn btn-primary" data-action="confirm" id="tag-dialog-confirm">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    let chosenColor = rgbToHex(seedColor);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { closeExistingTagDialog(); resolve(null); return; }
      const pick = e.target.closest('[data-action="pick-color"]');
      if (pick) {
        chosenColor = pick.dataset.color;
        overlay.querySelectorAll('[data-action="pick-color"]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.color && b.dataset.color.toLowerCase() === chosenColor.toLowerCase());
        });
        const customInput = overlay.querySelector('[data-action="pick-custom-color"]');
        if (customInput) customInput.value = chosenColor;
        return;
      }
      if (e.target.closest('[data-action="cancel"]')) { closeExistingTagDialog(); resolve(null); return; }
      if (e.target.closest('[data-action="confirm"]')) {
        const nameInput = overlay.querySelector('#tag-dialog-name');
        const name = (nameInput.value || '').trim();
        if (!name) {
          nameInput.focus();
          nameInput.classList.add('input-error');
          setTimeout(() => nameInput.classList.remove('input-error'), 900);
          return;
        }
        closeExistingTagDialog();
        resolve({ name, color: chosenColor });
      }
    });

    overlay.addEventListener('change', (e) => {
      if (e.target.matches('[data-action="pick-custom-color"]')) {
        chosenColor = e.target.value;
        overlay.querySelectorAll('[data-action="pick-color"]').forEach((b) => b.classList.remove('is-active'));
      }
    });

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeExistingTagDialog();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      } else if (ev.key === 'Enter' && !ev.shiftKey) {
        if (ev.target && ev.target.id === 'tag-dialog-name') {
          ev.preventDefault();
          const confirmBtn = overlay.querySelector('[data-action="confirm"]');
          if (confirmBtn) confirmBtn.click();
        }
      }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    setTimeout(() => {
      const nameInput = overlay.querySelector('#tag-dialog-name');
      if (nameInput) {
        nameInput.focus();
        if (initial && initial.name) nameInput.select();
      }
    }, 0);
  });
}

export function openNewTagDialog() {
  return openTagDialog({
    title: t('settingsTags.newTagTitle'),
    confirmText: t('settingsTags.create'),
  });
}

export function openEditTagDialog(tag) {
  return openTagDialog({
    title: t('settingsTags.editTagTitle'),
    confirmText: t('common.save'),
    // tag.color may be stored as rgb(...) in the DB, but <input type="color">
    // only accepts #rrggbb. Normalise here so the picker never receives an
    // invalid CSS colour (which would log "does not conform to the required
    // format").
    initial: { name: tag.name, color: rgbToHex(tag.color) },
  });
}

function closeExistingTagDialog() {
  const existing = document.getElementById('tag-dialog-overlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
}

function renderColorPicker(current) {
  return PRESET_COLORS.map((c) => `
    <button type="button"
            class="color-swatch ${c.toLowerCase() === (current || '').toLowerCase() ? 'is-active' : ''}"
            style="--color-swatch-bg:${c};"
            data-action="pick-color"
            data-color="${c}"
            aria-label="${t('settingsTags.pickColor', { color: c })}"></button>
  `).join('') + `
    <label class="color-swatch color-swatch-custom" title="${t('settingsTags.customColor')}">
      <input type="color" class="color-swatch-input"
             value="${escapeHtml(current || DEFAULT_COLOR)}"
             data-action="pick-custom-color" />
      <span aria-hidden="true">+</span>
    </label>
  `;
}
