// js/pages/settings/apis.js - API settings card
//
// Owns the API card: the two slot rows (primary / secondary), their
// bindings, the per-slot context-limit pill, and every mutation flow
// (select / clear / new / edit through the selector + detail dialogs).
//
// Slot rows are patched in place (renderApisIntoDom) after every change
// instead of rerendering the page — same scroll-position contract as the
// tags card.

import { getAllAPIs, getAppSettings, updateAppSettings } from '../../services/db.js';
import { escapeHtml } from '../../components/layout.js';
import { getContextGroups } from '../../components/contextLimitsCard.js';
import { renderApiContextBadge } from '../../components/apiContextBadge.js';
import { openApiSelectorDialog } from '../../components/apiSelector.js';
import { openApiDetailDialog } from '../../components/apiDetailDialog.js';
import { state } from './state.js';
import { DEFAULT_COLOR } from '../../services/palette.js';

/* ============================================================
   Loading
   ============================================================ */

/**
 * Load the full API catalog plus the per-slot bindings (primary /
 * secondary). Cheap enough to run on every page mount; if it grows,
 * add a granular loader and only re-fetch what the user actually
 * touched.
 */
export async function loadApis() {
  state.apiLoading = true;
  try {
    const [apis, appSettings] = await Promise.all([
      getAllAPIs(),
      getAppSettings(),
    ]);
    state.apis = apis;
    state.appSettings = appSettings;
  } catch (err) {
    console.error('[settings] load APIs failed:', err);
    state.apis = [];
    state.appSettings = { primaryApiId: null, secondaryApiId: null };
  } finally {
    state.apiLoading = false;
  }
}

/* ============================================================
   Markup
   ============================================================ */

export function renderApiSection() {
  return `
    <div class="card settings-card is-collapsed" id="api-card">
      <div class="settings-card-header" id="api-card-header" role="button" aria-expanded="false" tabindex="0">
        <h3 class="settings-card-title">API</h3>
        <button type="button" class="settings-card-toggle" aria-label="Toggle API section" tabindex="-1">
          <span class="settings-card-chevron" aria-hidden="true">&#8250;</span>
        </button>
      </div>

      <div class="settings-card-collapsible">
        <p class="api-section-desc">
          Configure API endpoints for AI-assisted tasks in DataLoom. Your keys are stored locally on this device.
        </p>

        <div class="api-slot" data-slot="primary">
          <div class="api-slot-label">Primary API</div>
          <div class="api-slot-hint">Used for quality-sensitive work: filling in thinking, rewriting copy, generating data from prompts.</div>
          <button type="button" class="api-slot-btn" data-action="select-api" data-slot-key="primaryApiId">
            ${renderApiSlot('primary')}
          </button>
        </div>

        <div class="api-slot" data-slot="secondary">
          <div class="api-slot-label">Secondary API</div>
          <div class="api-slot-hint">Used for lightweight jobs: splitting text, adding titles, creating and assigning tags.</div>
          <button type="button" class="api-slot-btn" data-action="select-api" data-slot-key="secondaryApiId">
            ${renderApiSlot('secondary')}
          </button>
        </div>
      </div>
    </div>
  `;
}

/**
 * Render a single API slot row. Looks up the bound API id from
 * `state.appSettings`, finds its record from `state.apis`, and emits the
 * matching name + colored swatch. Falls back to a neutral placeholder
 * when the slot is empty.
 *
 * The bound API's context limit rides along as a pill next to the model
 * name, so the user can see at a glance how much room the model has —
 * without opening the API dialog. Source of truth for the number is
 * `resolveApiContextLimit()` (see components/apiContextBadge.js); when
 * it resolves nothing, the pill is omitted and the row looks as before.
 */
function renderApiSlot(kind) {
  const slotKey = kind === 'primary' ? 'primaryApiId' : 'secondaryApiId';
  const boundId = state.appSettings[slotKey];
  const api = boundId == null ? null : state.apis.find((a) => Number(a.id) === Number(boundId));
  if (!api) {
    return `
      <span class="api-slot-icon is-empty" aria-hidden="true">?</span>
      <span class="api-slot-name is-empty">Not configured</span>
      <span class="api-slot-meta">tap to set</span>
      <span class="api-slot-arrow" aria-hidden="true">&#8250;</span>
    `;
  }
  const ctxBadge = renderApiContextBadge(api, getContextGroups(), { className: 'api-slot-ctx' });
  return `
    <span class="api-slot-icon" style="--api-icon-color:${escapeHtml(api.color || DEFAULT_COLOR)};">${escapeHtml(api.icon || 'A')}</span>
    <span class="api-slot-name">${escapeHtml(api.name || 'Untitled API')}</span>
    <span class="api-slot-meta">${escapeHtml(api.model || (api.protocol || ''))}</span>
    ${ctxBadge}
    <span class="api-slot-arrow" aria-hidden="true">&#8250;</span>
  `;
}

/**
 * Scoped DOM update for the API card. Replaces the inner HTML of both
 * slot rows from `state.apis` + `state.appSettings`. No rerender() — we
 * keep the surrounding `.app-main` scroll position and avoid tearing
 * down event listeners on the rest of the page.
 *
 * Also used as the context-limits-changed listener: editing the catalogue
 * changes the estimate shown on the pill, so this is the single patch point.
 */
export function renderApisIntoDom() {
  const container = document.getElementById('page-container');
  if (!container) return;
  const primaryBtn = container.querySelector('[data-slot="primary"] .api-slot-btn');
  if (primaryBtn) primaryBtn.innerHTML = renderApiSlot('primary');
  const secondaryBtn = container.querySelector('[data-slot="secondary"] .api-slot-btn');
  if (secondaryBtn) secondaryBtn.innerHTML = renderApiSlot('secondary');
}

/**
 * Re-fetch both the full API list and the slot bindings, then patch the
 * rendered slots in place. Used after every CRUD operation that could
 * change either side of the relation.
 */
async function refreshApis() {
  await loadApis();
  renderApisIntoDom();
}

/* ============================================================
   Event wiring
   ============================================================ */

export function bindApiEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  // API slot clicks — delegated once, so we don't re-bind across rerenders.
  if (root.dataset.apiSlotBound !== '1') {
    root.dataset.apiSlotBound = '1';
    root.addEventListener('click', async (e) => {
      const slotBtn = e.target.closest('[data-action="select-api"]');
      if (!slotBtn) return;
      e.stopPropagation();
      e.preventDefault();
      const slotKey = slotBtn.dataset.slotKey; // 'primaryApiId' | 'secondaryApiId'
      if (!slotKey) return;
      await handleApiSlotClick(slotKey);
    });
  }
}

/**
 * Open the API selector dialog for the given slot, then dispatch the
 * user's choice to either the slot binding (Select / Clear) or the
 * detail dialog (New / Edit). Selecting an API both writes to
 * `state.appSettings` AND patches the DOM in place so the user sees
 * the change immediately without a full page rerender.
 */
async function handleApiSlotClick(slotKey) {
  await loadApis();
  const currentId = state.appSettings[slotKey];
  await openApiSelectorDialog({
    apis: state.apis,
    // Show each candidate's context window in the list, so the user can
    // compare models before committing the slot to one of them.
    contextGroups: getContextGroups(),
    selectedId: currentId == null ? null : Number(currentId),
    onSelect: async (api) => {
      const patch = {};
      patch[slotKey] = api == null ? null : Number(api.id);
      await updateAppSettings(patch);
      await loadApis();
      renderApisIntoDom();
    },
    onEdit: async (api) => {
      const result = await openApiDetailDialog({ api });
      // result is the saved API or null (cancel / delete).
      // Always refresh — the user may have added/deleted/edited
      // through this dialog.
      await refreshApis();
      void result;
    },
    onNew: async () => {
      await openApiDetailDialog({});
      await refreshApis();
    },
  });
}
