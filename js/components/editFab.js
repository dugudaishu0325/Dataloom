// js/components/editFab.js - Shared floating Edit button
//
// Detail uses the full interaction: a circular Edit button pinned to the
// bottom-right (same family as the data-list `.fab`), which toggles
// editing mode and expands horizontally with the page's commit actions.
// New Data is always editing, so it mounts the single-action variant
// (toggle:false): no pencil button, the action row is always visible.
//
// States (toggle mode):
//   - read-only (isOpen=false): single ✎ button, page fields locked.
//   - expanded (isOpen=true): ✎ becomes × (collapse) and the actions
//     row (Delete? / Merge? / Cancel / Save) appears to its left; the
//     page is in editing mode (fields editable, turns show reorder/delete).
// Collapsing (× → ✎) always exits editing mode as well — there is no
// "collapsed but still editing" state. Callers keep their own isEditing
// flag in sync with isOpen, but the FAB itself renders purely from
// isOpen; extra options passed through are ignored.
//
// Single-action mode (toggle:false): renders only the action pills
// (e.g. just Save), always visible, no main button. Callers pass
// includeCancel:false to drop the Cancel pill.
//
// The module is render-on-state-change: callers re-invoke mountEditFab
// whenever isOpen / canSave / saving change. Clicks are
// delegated through `callbacks` so pages keep their own save/cancel/
// delete logic.

import { t } from '../i18n.js';

export const EDIT_FAB_ACTIONS = ['delete', 'merge', 'cancel', 'save'];

/**
 * @param {object} opts
 * @param {HTMLElement} opts.host        container to render into
 * @param {boolean} [opts.isOpen]        action row is expanded
 * @param {boolean} [opts.toggle=true]   show the circular toggle button;
 *                                       false = actions always visible, no toggle
 * @param {boolean} [opts.includeDelete] show a Delete action (detail only)
 * @param {boolean} [opts.includeMerge]  show a Merge action (detail only)
 * @param {boolean} [opts.includeCancel=true] show a Cancel action
 * @param {boolean} [opts.canSave]       enable the Save button (detail dirty)
 * @param {boolean} [opts.saving]        save in flight → Save shows "Saving…"
 * @param {boolean} [opts.disabled]      locked record → whole FAB inert
 * @param {object} [opts.callbacks]
 * @param {() => void} [opts.callbacks.onToggle]  main button clicked
 * @param {(action:string) => void} [opts.callbacks.onAction]  delete/merge/cancel/save
 */
export function mountEditFab(opts = {}) {
  const {
    host,
    isOpen = false,
    toggle = true,
    includeDelete = false,
    includeMerge = false,
    includeCancel = true,
    canSave = true,
    saving = false,
    disabled = false,
    callbacks = {},
  } = opts;
  if (!host) return;
  const expanded = toggle ? !!isOpen : true;
  const actions = [];
  if (includeDelete) actions.push('delete');
  if (includeMerge) actions.push('merge');
  if (includeCancel) actions.push('cancel');
  actions.push('save');

  const LABELS = {
    delete: t('common.delete'),
    merge: t('editFab.merge'),
    cancel: t('common.cancel'),
    save: saving ? t('editFab.saving') : t('common.save'),
  };
  const actionBtns = actions.map((action) => {
    const label = LABELS[action];
    const cls = action === 'delete'
      ? 'edit-fab-action edit-fab-action--danger'
      : action === 'save'
        ? 'edit-fab-action edit-fab-action--primary'
        : 'edit-fab-action';
    const extra = action === 'save' && (!canSave || saving || disabled) ? ' disabled' : '';
    // Delete and Merge both mutate the record set, so a locked entry
    // disables them the same way the page guards their handlers.
    const dangerAttr = (action === 'delete' || action === 'merge') && disabled ? ' disabled' : '';
    return `<button type="button" class="${cls}" data-edit-fab-action="${action}"${extra}${dangerAttr}>${label}</button>`;
  }).join('');

  // Main button: pencil when collapsed, × when expanded. Omitted
  // entirely in single-action mode (toggle:false).
  // aria-expanded mirrors the action row so assistive tech announces it.
  const mainLabel = expanded ? '×' : '✎';
  const mainAria = expanded ? t('editFab.collapseEditActions') : t('common.edit');
  host.innerHTML = `
    <div class="edit-fab-host${expanded ? ' is-open' : ''}">
      <div class="edit-fab-actions" ${expanded ? '' : 'hidden'}>
        ${actionBtns}
      </div>
      ${toggle ? `<button type="button" class="edit-fab-main" data-edit-fab-toggle
              aria-label="${mainAria}" aria-expanded="${expanded ? 'true' : 'false'}"
              title="${mainAria}"${disabled ? ' disabled' : ''}>
        <span class="edit-fab-main-icon" aria-hidden="true">${mainLabel}</span>
      </button>` : ''}
    </div>
  `;

  const toggleBtn = host.querySelector('[data-edit-fab-toggle]');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (typeof callbacks.onToggle === 'function') callbacks.onToggle();
    });
  }
  host.querySelectorAll('[data-edit-fab-action]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      const action = btn.dataset.editFabAction;
      if (typeof callbacks.onAction === 'function') callbacks.onAction(action);
    });
  });
}
