// js/pages/settings.js - Settings page (route shell)
//
// Route shell + the Data card. The three data-owning cards live under
// js/pages/settings/, each with its own state contract (see state.js):
//
//   apis.js   API card — slot bindings, selector / detail dialogs
//   tags.js   Tags card — tag manager + tag dialog
//   trash.js  Recycle Bin card — batch tree, restore / hard-delete
//
// This file owns what is left: the page layout (Data + About cards), the
// summary stats, the seed / clear / export actions, and the shared card
// toggle wiring. Cross-card effects are passed to the card modules as
// hooks (onStatsChanged / onTrashEmptied) so the cards never import the
// shell back — avoids an import cycle.

import { getAllConversations, getAllTags, getAllFolders, seedSampleData, clearAll } from '../services/db.js';
import { openExportDialog } from '../components/exportDialog.js';
import { confirmDialog, alertDialog } from '../components/dialog.js';
import {
  loadContextLimits,
  onContextLimitsChanged,
  renderContextLimitsCard,
  bindContextLimitsEvents,
} from '../components/contextLimitsCard.js';
import { state } from './settings/state.js';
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
  const s = state.stats;
  return `
    <section class="settings-page">
      <!-- Data section (first) -->
      <div class="card settings-card">
        <h3 class="settings-card-title">Data</h3>
        <p class="settings-card-desc">Export your conversations as <code>.jsonl</code> for fine-tuning, or wipe local storage.</p>

        <div class="stats-grid">
          <div class="stats-tile">
            <div class="stats-value" id="stats-total">${s.total}</div>
            <div class="stats-label">Total entries</div>
          </div>
          <div class="stats-tile stats-tile-trained">
            <div class="stats-value" id="stats-trained">${s.trained}</div>
            <div class="stats-label">Trained</div>
          </div>
          <div class="stats-tile stats-tile-untrained">
            <div class="stats-value" id="stats-untrained">${s.untrained}</div>
            <div class="stats-label">Untrained</div>
          </div>
        </div>

        <div class="settings-actions">
          <div class="settings-actions-row">
            <button type="button" class="btn btn-morandi-blue btn-extra-small" id="settings-seed-btn">Reseed sample data</button>
          </div>
          <div class="settings-actions-row settings-actions-row-between">
            <button type="button" class="btn btn-danger btn-extra-small" id="settings-clear-btn">Clear all data</button>
            <button type="button" class="btn btn-primary btn-extra-small" id="settings-export-btn">
              <span aria-hidden="true">\u2B07</span> Export to JSONL
            </button>
          </div>
        </div>
      </div>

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
   Stats
   ============================================================ */

async function loadStats() {
  try {
    const [convs, tags, folders] = await Promise.all([
      getAllConversations(),
      getAllTags(),
      getAllFolders(),
    ]);
    const trained = convs.filter((c) => !!c.trained).length;
    state.stats = {
      total: convs.length,
      trained,
      untrained: convs.length - trained,
      tags: tags.length,
      folders: folders.length,
    };
  } catch (err) {
    console.error('[settings] load stats failed:', err);
    state.stats = { total: 0, trained: 0, untrained: 0, tags: 0, folders: 0 };
  }
}

/**
 * Update only the stats numbers instead of rebuilding the whole
 * page-container. Rebuilding innerHTML on `#page-container` resets the
 * scroll position of the surrounding `.app-main` (`overflow-y: auto`) to
 * 0, which made deleting a tag jump the user back to the top of Settings.
 * Used as the tags card's onStatsChanged hook.
 */
async function refreshStatsTiles() {
  await loadStats();
  const s = state.stats;
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  set('stats-total', s.total);
  set('stats-trained', s.trained);
  set('stats-untrained', s.untrained);
  set('stats-tags', s.tags);
}

async function onTrashEmptied() {
  await Promise.all([loadStats(), loadTags()]);
  rerender();
}

function rerender() {
  const container = document.getElementById('page-container');
  if (!container) return;
  container.innerHTML = render();
  bindCardToggles();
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

function bindDataEvents() {
  const root = document.getElementById('page-container');
  if (!root) return;

  const exportBtn = root.querySelector('#settings-export-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      if (state.busy) return;
      const result = await openExportDialog({
        currentFilter: {}, // settings page does not own a filter
        applyFilterDefault: false,
        scope: 'untrained',
      });
      if (result && result.count > 0) {
        // Light feedback - refresh list in case it was on screen
        const listMod = window.__dataListModule;
        if (listMod && typeof listMod.refresh === 'function') {
          try { await listMod.refresh(); } catch (_) {}
        }
      }
    });
  }

  const seedBtn = root.querySelector('#settings-seed-btn');
  if (seedBtn) {
    seedBtn.addEventListener('click', async () => {
      const ok = await confirmDialog(
        'This adds the bundled sample data to your library. Existing items will be kept.',
        { title: 'Reseed sample data?', confirmText: 'Reseed', confirmVariant: 'primary' }
      );
      if (!ok) return;
      try {
        state.busy = true;
        seedBtn.disabled = true;
        seedBtn.textContent = 'Working...';
        await seedSampleData({ force: false });
        await loadStats();
        rerender();
      } catch (err) {
        console.error('[settings] seed failed:', err);
        await alertDialog('Failed to reseed sample data.', { title: 'Error' });
      } finally {
        state.busy = false;
      }
    });
  }

  const clearBtn = root.querySelector('#settings-clear-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      const ok = await confirmDialog(
        'Delete every conversation, tag, and folder from this browser? This cannot be undone.',
        { title: 'Clear all data?', confirmText: 'Clear everything', confirmVariant: 'danger' }
      );
      if (!ok) return;
      const ok2 = await confirmDialog(
        'Really wipe everything? Consider exporting first.',
        { title: 'Are you sure?', confirmText: 'Yes, wipe', confirmVariant: 'danger' }
      );
      if (!ok2) return;
      try {
        state.busy = true;
        clearBtn.disabled = true;
        await clearAll();
        await Promise.all([loadStats(), loadTags()]);
        rerender();
        const listMod = window.__dataListModule;
        if (listMod && typeof listMod.refresh === 'function') {
          try { await listMod.refresh(); } catch (_) {}
        }
      } catch (err) {
        console.error('[settings] clear failed:', err);
        await alertDialog('Failed to clear data.', { title: 'Error' });
      } finally {
        state.busy = false;
      }
    });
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
    // on the first paint; tags/stats are also read in parallel.
    await Promise.all([loadStats(), loadTags(), loadApis(), loadContextLimits()]);
    return render();
  },

  async mount() {
    bindCardToggles();
    bindDataEvents();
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
