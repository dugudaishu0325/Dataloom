// js/pages/settings.js - Settings page (route shell)
//
// Route shell + card composition. The cards own their markup and events:
//
//   data.js   Data card — stats, training export, backup / restore, wipe
//   apis.js   API card — slot bindings, selector / detail dialogs
//   tags.js   Tags card — tag manager + tag dialog
//   trash.js  Recycle Bin card — batch tree, restore / hard-delete
//
// This file owns the page layout, the context-limit and About cards, and the
// shared card toggle wiring. Cross-card effects are passed to the card
// modules as hooks (onStatsChanged / onTrashEmptied / onRestored) so the
// cards never import the shell back — avoids an import cycle.

import {
  loadContextLimits,
  onContextLimitsChanged,
  renderContextLimitsCard,
  bindContextLimitsEvents,
} from '../components/contextLimitsCard.js';
import { loadDataStats, refreshStatsTiles, renderDataSection, bindDataEvents } from './settings/data.js';
import { loadApis, renderApiSection, renderApisIntoDom, bindApiEvents } from './settings/apis.js';
import { loadTags, renderTagSection, bindTagEvents } from './settings/tags.js';
import { loadTrash, renderTrashSection, renderTrashIntoDom, bindTrashEvents } from './settings/trash.js';

// Cross-page callers import these from the page entry, not the submodule,
// so the page keeps a single public surface even if the implementation
// moves between cards.
export { openNewTagDialog, openEditTagDialog } from './settings/tags.js';

/* ============================================================
   Page markup
   ============================================================ */

function render() {
  return `
    <section class="settings-page">
      <!-- Data section (stats, export, restore, danger zone) -->
      ${renderDataSection()}

      <!-- API section (settings/keys live here) -->
      ${renderApiSection()}

      <!-- Model context limits (user-editable reference catalogue) -->
      ${renderContextLimitsCard()}

      <!-- Tags section (collapsible, default collapsed) -->
      ${renderTagSection()}

      <!-- Recycle Bin section (default collapsed) -->
      ${renderTrashSection()}

      <!-- About (last) -->
      <div class="card settings-card">
        <h3 class="settings-card-title">About</h3>
        <p class="settings-about-text">
          <strong>DataLoom</strong> is a small workshop for fine-tuning data. Everything is stored locally in your
          browser (IndexedDB); nothing leaves this device until you export it.
        </p>
        <p class="settings-about-version">v1.0 &middot; Morandi palette</p>
      </div>
    </section>
  `;
}

/* ============================================================
   Cross-card hooks
   ============================================================ */

async function onTrashEmptied() {
  await Promise.all([loadDataStats(), loadTags()]);
  rerender();
}

/** Refresh every card that a restore, wipe or reseed can change. */
async function onBackupRestored() {
  await Promise.all([loadDataStats(), loadTags(), loadApis()]);
  refreshStatsTiles();
  rerender();
  // A Replace All restore also wipes the trash (backups exclude trashed
  // items), so the Recycle Bin card must re-read from the database; the
  // rerender above only re-emits stale state until this runs.
  await loadTrash();
  renderTrashIntoDom();
  const listMod = window.__dataListModule;
  if (listMod && typeof listMod.refresh === 'function') {
    try { await listMod.refresh(); } catch (_) {}
  }
}

function rerender() {
  const container = document.getElementById('page-container');
  if (!container) return;
  container.innerHTML = render();
  bindCardToggles();
  bindDataEvents({ onRestored: onBackupRestored });
  bindApiEvents();
  bindTagEvents(refreshStatsTiles);
  bindTrashEvents(onTrashEmptied);
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * The three collapsible cards share one toggle pattern: flip
 * is-collapsed / is-expanded, keep aria-expanded in sync, and treat
 * Enter / Space on the header as a click. Only cards present in the DOM
 * are wired, so this is safe to call after any rerender.
 */
function bindCardToggles() {
  const root = document.getElementById('page-container');
  if (!root) return;
  const toggle = (card, header) => {
    const collapse = () => {
      const isCollapsed = card.classList.contains('is-collapsed');
      card.classList.toggle('is-collapsed', !isCollapsed);
      card.classList.toggle('is-expanded', isCollapsed);
      header.setAttribute('aria-expanded', String(isCollapsed));
    };
    header.addEventListener('click', collapse);
    header.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        collapse();
      }
    });
  };
  const cards = [
    ['#api-card', '#api-card-header'],
    ['#tags-card', '#tags-card-header'],
    ['#trash-card', '#trash-card-header'],
  ];
  for (const [cardSel, headerSel] of cards) {
    const card = root.querySelector(cardSel);
    const header = root.querySelector(headerSel);
    if (card && header) toggle(card, header);
  }
}

/* ============================================================
   Page export
   ============================================================ */
export default {
  title: 'Settings',
  header: { title: 'Settings', showBack: true, backRoute: 'dataList' },

  async render() {
    // Load APIs before render() so the slot rows show the right bindings
    // on the first paint; other cards are also read in parallel.
    await Promise.all([loadDataStats(), loadTags(), loadApis(), loadContextLimits()]);
    return render();
  },

  async mount() {
    bindCardToggles();
    bindDataEvents({ onRestored: onBackupRestored });
    bindApiEvents();
    bindTagEvents(refreshStatsTiles);
    bindTrashEvents(onTrashEmptied);
    bindContextLimitsEvents();
    // Editing the catalogue changes the estimated context limits shown on
    // the API slot rows, so re-patch them in place. Guarded by a dataset
    // flag because the router keeps the same #page-container element
    // across navigations (it only swaps its innerHTML), so without this
    // every visit to Settings would stack another listener.
    const container = document.getElementById('page-container');
    if (container && container.dataset.ctxLimitSyncBound !== '1') {
      container.dataset.ctxLimitSyncBound = '1';
      onContextLimitsChanged(() => renderApisIntoDom());
    }
    // Initial async load of trash (after the card exists in the DOM).
    await loadTrash();
    renderTrashIntoDom();
    // Render API slots with the data we loaded in render(). bindApiEvents()
    // already wired the click handlers.
    renderApisIntoDom();
  },
};
