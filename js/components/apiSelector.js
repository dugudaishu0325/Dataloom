// js/components/apiSelector.js - API slot picker dialog
//
// Opens when the user taps a Settings API slot (Primary / Secondary).
// Lists every saved API with a quick "edit" affordance (the ⋯ next to
// each row), lets the user select one for this slot, or jump into the
// detail dialog to create a new entry.
//
// All callbacks (onSelect / onEdit / onNew) are optional. The caller in
// settings.js wires them up: onSelect writes through to updateAppSettings,
// onEdit / onNew route into openApiDetailDialog.

import { API_PROTOCOLS, API_ICON_TAGS } from '../services/db.js';
import { renderApiContextBadge } from './apiContextBadge.js';
import { DEFAULT_COLOR } from '../services/palette.js';
import { t } from '../i18n.js';

/**
 * Open the API selector dialog.
 * @param {object} opts
 * @param {Array<object>} opts.apis          All APIs to render.
 * @param {number|null} opts.selectedId      The id currently bound to the slot.
 * @param {Array} [opts.contextGroups]       Context-limit catalogue, used to
 *   show each API's context window in its row. Omit to skip the badge.
 * @param {string} [opts.title]              Dialog title (default: "Select API").
 * @param {string} [opts.confirmText]        Save / confirm label.
 * @param {(api: object|null) => void} [opts.onSelect]   Called when the user
 *   confirms a selection. Pass null to clear the slot.
 * @param {(api: object) => void} [opts.onEdit]         Called when the user
 *   asks to edit one of the listed APIs.
 * @param {() => void} [opts.onNew]                     Called when the user
 *   asks to create a brand-new API.
 * @returns {Promise<void>}  Resolves when the dialog closes (no value).
 */
export function openApiSelectorDialog(opts) {
  const {
    apis,
    selectedId = null,
    contextGroups,
    title = t('apiSelector.selectApi'),
    confirmText = t('apiSelector.select'),
    onSelect,
    onEdit,
    onNew,
  } = opts;

  return new Promise((resolve) => {
    const overlay = createOverlay({ title, confirmText });
    const listHost = overlay.querySelector('#api-selector-list');
    const confirmBtn = overlay.querySelector('[data-action="confirm"]');
    const cancelBtn = overlay.querySelector('[data-action="cancel"]');
    const newBtn = overlay.querySelector('[data-action="new"]');

    let currentSelection = selectedId == null ? null : Number(selectedId);
    let open = true;

    function refreshList() {
      listHost.innerHTML = renderApiList(apis, currentSelection, contextGroups);
      // Disable confirm if the user already has this id selected and didn't pick a new one.
      const isSame = currentSelection === (selectedId == null ? null : Number(selectedId));
      confirmBtn.disabled = isSame && currentSelection != null;
    }

    function close(reason) {
      if (!open) return;
      open = false;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      document.removeEventListener('keydown', onKey);
      resolve(reason);
    }

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        close(null);
      }
    };
    document.addEventListener('keydown', onKey);

    overlay.addEventListener('click', (e) => {
      // Backdrop click closes without saving.
      if (e.target === overlay) { close(null); return; }

      // Cancel.
      if (e.target.closest('[data-action="cancel"]')) { close(null); return; }

      // "+ New API" — close this dialog and route to the detail dialog.
      if (e.target.closest('[data-action="new"]')) {
        close('new');
        if (typeof onNew === 'function') {
          try { onNew(); } catch (err) { console.error('[apiSelector] onNew threw:', err); }
        }
        return;
      }

      // "Clear" / unassign this slot.
      if (e.target.closest('[data-action="clear"]')) {
        currentSelection = null;
        refreshList();
        // Immediately apply "clear" without requiring confirm — matches the
        // "Not configured" affordance in the slot row.
        close(null);
        if (typeof onSelect === 'function') {
          try { onSelect(null); } catch (err) { console.error('[apiSelector] onSelect threw:', err); }
        }
        return;
      }

      // Edit ( ⋯ ) on a row: route to onEdit and close the selector.
      const editBtn = e.target.closest('[data-action="edit-api"]');
      if (editBtn) {
        const id = Number(editBtn.dataset.id);
        const api = apis.find((a) => Number(a.id) === id);
        close(null);
        if (api && typeof onEdit === 'function') {
          try { onEdit(api); } catch (err) { console.error('[apiSelector] onEdit threw:', err); }
        }
        return;
      }

      // Row click (anywhere except the ⋯): pick this API.
      const row = e.target.closest('[data-action="pick-api"]');
      if (row) {
        const id = Number(row.dataset.id);
        currentSelection = id;
        refreshList();
        return;
      }

      // Confirm selection.
      if (e.target.closest('[data-action="confirm"]')) {
        const chosen = currentSelection == null ? null : apis.find((a) => Number(a.id) === Number(currentSelection));
        close('select');
        if (typeof onSelect === 'function') {
          try { onSelect(chosen || null); } catch (err) { console.error('[apiSelector] onSelect threw:', err); }
        }
        return;
      }
    });

    refreshList();

    // Focus the cancel button so Escape is the most obvious cancel path,
    // but the row click handler is the primary action.
    document.body.appendChild(overlay);
    setTimeout(() => {
      if (cancelBtn) cancelBtn.focus();
    }, 0);
  });
}

function createOverlay({ title = t('apiSelector.selectApi'), confirmText = t('apiSelector.select') } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay';
  overlay.id = 'api-selector-overlay';
  overlay.innerHTML = `
    <div class="dialog dialog-api-selector" role="dialog" aria-modal="true" aria-labelledby="api-selector-title">
      <div class="api-selector-header">
        <h3 class="dialog-title" id="api-selector-title">${escapeText(title)}</h3>
        <div class="api-selector-footer">
          <button type="button" class="btn btn-ghost btn-extra-small" data-action="clear">${t('apiSelector.clearSlot')}</button>
          <button type="button" class="btn btn-primary btn-extra-small" data-action="new">${t('apiSelector.newApi')}</button>
        </div>
      </div>
      <div class="api-selector-list" id="api-selector-list" role="listbox" aria-label="${t('apiSelector.savedApis')}"></div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-ghost" data-action="cancel">${t('common.cancel')}</button>
        <button type="button" class="btn btn-primary" data-action="confirm" disabled>${escapeText(confirmText)}</button>
      </div>
    </div>
  `;
  return overlay;
}

function renderApiList(apis, currentSelection, contextGroups) {
  if (!Array.isArray(apis) || apis.length === 0) {
    return `
      <div class="api-selector-empty">
        ${t('apiSelector.noApis')}
      </div>
    `;
  }
  return apis.map((api) => {
    const id = Number(api.id);
    const selected = currentSelection != null && Number(currentSelection) === id;
    const providerLabel = describeProvider(api);
    const ctxBadge = renderApiContextBadge(api, contextGroups, { className: 'api-selector-item-ctx' });
    return `
      <div class="api-selector-item ${selected ? 'is-selected' : ''}"
           role="option"
           aria-selected="${selected ? 'true' : 'false'}"
           data-action="pick-api" data-id="${id}">
        <span class="api-selector-item-icon" style="--api-icon-color:${escapeAttr(api.color || DEFAULT_COLOR)};">
          ${escapeText(api.icon || 'A')}
        </span>
        <span class="api-selector-item-body">
          <span class="api-selector-item-name">${escapeText(api.name || t('settingsApis.untitledApi'))}</span>
          <span class="api-selector-item-meta-row">
            <span class="api-selector-item-meta">${escapeText(providerLabel)}</span>
            ${ctxBadge}
          </span>
        </span>
        <button type="button"
                class="api-selector-item-edit"
                data-action="edit-api"
                data-id="${id}"
                aria-label="${t('apiSelector.editApiNamed', { name: escapeAttr(api.name || 'API') })}"
                title="${t('common.edit')}">&#8943;</button>
      </div>
    `;
  }).join('');
}

function describeProvider(api) {
  const protocolMap = {
    openai: 'OpenAI Compatible',
    anthropic: 'Anthropic',
    gemini: 'Gemini',
  };
  const protocol = protocolMap[api.protocol] || (api.protocol || t('common.unknown'));
  return api.model ? `${protocol} · ${api.model}` : protocol;
}

function escapeText(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function escapeAttr(s) {
  return escapeText(s).replace(/"/g, '&quot;');
}

// Re-export the icon tag list so callers can swap into the detail dialog
// without reaching into db.js directly.
export { API_PROTOCOLS, API_ICON_TAGS };
