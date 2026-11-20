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
//     row (Delete? / Cancel / Save) appears to its left; the page is in
//     editing mode (fields editable, turns show reorder/delete).
// Collapsing (× → ✎) always exits editing mode as well — there is no
// "collapsed but still editing" state. Callers keep isEditing in sync
// with isOpen (both true or both false); isEditing is still accepted
// for back-compat but no longer drives anything on its own.
//
// Single-action mode (toggle:false): renders only the action pills
// (e.g. just Save), always visible, no main button. Callers pass
// includeCancel:false to drop the Cancel pill.
//
// The module is render-on-state-change: callers re-invoke mountEditFab
// whenever isEditing / isOpen / canSave / saving change. Clicks are
// delegated through `callbacks` so pages keep their own save/cancel/
// delete logic.

export const EDIT_FAB_ACTIONS = ['delete', 'cancel', 'save'];

/**
 * @param {object} opts
 * @param {HTMLElement} opts.host        container to render into
 * @param {boolean} [opts.isEditing]     page is in edit mode
 * @param {boolean} [opts.isOpen]        action row is expanded
 * @param {boolean} [opts.toggle=true]   show the circular toggle button;
 *                                       false = actions always visible, no toggle
 * @param {boolean} [opts.includeDelete] show a Delete action (detail only)
 * @param {boolean} [opts.includeCancel=true] show a Cancel action
 * @param {boolean} [opts.canSave]       enable the Save button (detail dirty)
 * @param {boolean} [opts.saving]        save in flight → Save shows "Saving…"
 * @param {boolean} [opts.disabled]      locked record → whole FAB inert
 * @param {object} [opts.callbacks]
 * @param {() => void} [opts.callbacks.onToggle]  main button clicked
 * @param {(action:string) => void} [opts.callbacks.onAction]  delete/cancel/save
 */
export function mountEditFab(opts = {}) {
  const {
    host,
    isEditing = false,
    isOpen = false,
    toggle = true,
    includeDelete = false,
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
  if (includeCancel) actions.push('cancel');
  actions.push('save');

  const actionBtns = actions.map((action) => {
    const label = action === 'delete' ? 'Delete' : action === 'cancel' ? 'Cancel' : (saving ? 'Saving…' : 'Save');
    const cls = action === 'delete'
      ? 'edit-fab-action edit-fab-action--danger'
      : action === 'save'
        ? 'edit-fab-action edit-fab-action--primary'
        : 'edit-fab-action';
    const extra = action === 'save' && (!canSave || saving || disabled) ? ' disabled' : '';
    const dangerAttr = action === 'delete' && disabled ? ' disabled' : '';
    return `<button type="button" class="${cls}" data-edit-fab-action="${action}"${extra}${dangerAttr}>${label}</button>`;
  }).join('');

  // Main button: pencil when collapsed, × when expanded. Omitted
  // entirely in single-action mode (toggle:false).
  // aria-expanded mirrors the action row so assistive tech announces it.
  const mainLabel = expanded ? '×' : '✎';
  const mainAria = expanded ? 'Collapse edit actions' : 'Edit';
  host.innerHTML = `
    <div class="edit-fab-host${expanded ? ' is-open' : ''}${isEditing ? ' is-editing' : ''}">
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
