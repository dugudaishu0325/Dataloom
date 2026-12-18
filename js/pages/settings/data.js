// js/pages/settings/data.js - Data card
//
// One card, four vertical sub-sections:
//   stats        -> conversation counts (total / trained / untrained)
//   export       -> training data (.jsonl, scope picker) + full backup (.dataloom)
//   restore      -> .dataloom import with Merge / Replace All
//   danger zone  -> reseed sample data + wipe everything (typed DELETE gate)
//
// CONTRACT (same as tags.js / trash.js): mutations never call the page
// rerender(). After a restore, wipe or reseed we call the shell hook
// `onRestored`, which refreshes stats / tags / APIs / trash without resetting
// the scroll position.

import { escapeHtml } from '../../components/layout.js';
import { confirmDialog, alertDialog, typeToConfirmDialog } from '../../components/dialog.js';
import { openExportDialog } from '../../components/exportDialog.js';
import {
  getAllConversations,
  getAllTags,
  getAllFolders,
  seedSampleData,
  wipeAllData,
} from '../../services/db.js';
import {
  buildBackupPayload,
  backupFilename,
  downloadBackup,
  validateBackup,
  buildMergePlan,
  restoreBackup,
} from '../../services/backup.js';
import { state } from './state.js';
import { t, localeCode } from '../../i18n.js';

/* ============================================================
   Toast (lightweight, auto-dismiss)
   ============================================================ */

let _toastTimer = null;

/**
 * Show a transient toast at the bottom of the viewport.
 * Multi-line messages are split on '\n' into detail lines.
 */
function showToast(message, { duration = 3600, variant = 'success' } = {}) {
  let el = document.getElementById('app-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'app-toast';
    document.body.appendChild(el);
  }
  const [title, ...details] = String(message).split('\n');
  el.className = `app-toast app-toast-${variant} is-visible`;
  el.innerHTML = `
    <div class="app-toast-title">${escapeHtml(title)}</div>
    ${details.map((d) => `<div class="app-toast-detail">${escapeHtml(d)}</div>`).join('')}
  `;
  if (_toastTimer) clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => {
    el.classList.remove('is-visible');
  }, duration);
}

/* ============================================================
   Stats
   ============================================================ */

export async function loadDataStats() {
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
 * Update only the stats numbers instead of rebuilding the whole page.
 * Used as the tags card's onStatsChanged hook.
 */
export async function refreshStatsTiles() {
  await loadDataStats();
  const s = state.stats;
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  set('stats-total', s.total);
  set('stats-trained', s.trained);
  set('stats-untrained', s.untrained);
}

/* ============================================================
   Markup
   ============================================================ */

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso) {
  if (!iso) return t('common.unknown');
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(localeCode());
}

export function renderDataSection() {
  const s = state.stats;
  return `
    <div class="card settings-card" id="data-card">
      <h3 class="settings-card-title">${t('settingsData.cardTitle')}</h3>
      <p class="settings-card-desc">
        ${t('settingsData.description')}
      </p>

      <div class="stats-grid">
        <div class="stats-tile">
          <div class="stats-value" id="stats-total">${s.total}</div>
          <div class="stats-label">${t('settingsData.totalEntries')}</div>
        </div>
        <div class="stats-tile stats-tile-trained">
          <div class="stats-value" id="stats-trained">${s.trained}</div>
          <div class="stats-label">${t('settingsData.trained')}</div>
        </div>
        <div class="stats-tile stats-tile-untrained">
          <div class="stats-value" id="stats-untrained">${s.untrained}</div>
          <div class="stats-label">${t('settingsData.untrained')}</div>
        </div>
      </div>

      <div class="settings-subsection">
        <h4 class="settings-subsection-title">${t('settingsData.export')}</h4>
        <div class="settings-actions-row">
          <button type="button" class="btn btn-primary btn-extra-small" id="export-training-btn">
            <span aria-hidden="true">\u2B07</span> ${t('settingsData.exportTraining')}
          </button>
        </div>
        <div class="settings-actions-row">
          <button type="button" class="btn btn-ghost btn-extra-small" id="export-backup-btn">
            <span aria-hidden="true">\u2B07</span> ${t('settingsData.exportBackup')}
          </button>
        </div>
      </div>

      <div class="settings-subsection">
        <h4 class="settings-subsection-title">${t('settingsData.restore')}</h4>
        <div class="settings-actions-row">
          <button type="button" class="btn btn-ghost btn-extra-small" id="import-backup-btn">
            <span aria-hidden="true">\u2B06</span> ${t('settingsData.importBackup')}
          </button>
          <input type="file" id="backup-file-input" accept=".dataloom,application/json"
                 style="display:none" />
        </div>
      </div>

      <div class="settings-subsection settings-subsection-danger">
        <h4 class="settings-subsection-title">${t('settingsData.dangerZone')}</h4>
        <div class="settings-actions-row">
          <button type="button" class="btn btn-morandi-blue btn-extra-small" id="seed-sample-btn">${t('settingsData.reseedSample')}</button>
        </div>
        <div class="settings-actions-row">
          <button type="button" class="btn btn-danger btn-extra-small" id="clear-data-btn">${t('settingsData.clearAll')}</button>
        </div>
      </div>
    </div>
  `;
}

/* ============================================================
   Training export / backup export
   ============================================================ */

async function handleTrainingExport() {
  if (state.busy) return;
  await openExportDialog({
    currentFilter: {},
    applyFilterDefault: false,
    scope: 'untrained',
  });
}

async function handleBackupExport(btn) {
  btn.disabled = true;
  const original = btn.innerHTML;
  btn.textContent = t('settingsData.creatingBackup');
  try {
    const payload = await buildBackupPayload();
    const filename = backupFilename();
    const size = downloadBackup(filename, payload);
    const folderCount = payload.data.folders.length;
    const dataCount = payload.data.conversations.length;
    showToast(
      t('settingsData.backupCreated')
      + '\n'
      + t('settingsData.backupSummary', { folders: folderCount, data: dataCount, size: formatBytes(size) }),
    );
  } catch (err) {
    console.error('[settings] backup export failed:', err);
    await alertDialog(t('settingsData.backupFailed'), { title: t('settingsData.exportFailedTitle') });
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

/* ============================================================
   Import flow
   ============================================================ */

async function handleImportFile(file, onRestored) {
  if (!file) return;
  let raw = '';
  try {
    raw = await file.text();
  } catch (err) {
    console.error('[settings] backup file read failed:', err);
    await alertDialog(t('settingsData.readFailed'), { title: t('settingsData.importFailedTitle') });
    return;
  }
  const result = validateBackup(raw);
  if (!result.ok) {
    await alertDialog(t('settingsData.invalidBackupMessage', { error: result.error }), {
      title: t('settingsData.invalidBackupTitle'),
    });
    return;
  }
  await openRestoreDialog(result.payload, result.meta, { fileSize: file.size, onRestored });
}

/**
 * Restore dialog: preview, Merge / Replace All choice, and execution.
 * Replace All requires typing DELETE before the confirm button unlocks.
 */
function openRestoreDialog(payload, meta, { fileSize = 0, onRestored } = {}) {
  return new Promise((resolve) => {
    closeExistingRestoreDialog();

    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'restore-dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog dialog-restore" role="dialog" aria-modal="true" aria-labelledby="restore-dialog-title">
        <h3 class="dialog-title" id="restore-dialog-title">${t('settingsData.restoreBackupTitle')}</h3>

        <div class="restore-preview">
          <div class="restore-preview-row"><span>${t('settingsData.backupCreatedAt')}</span><strong>${escapeHtml(formatDate(meta.exportedAt))}</strong></div>
          <div class="restore-preview-row"><span>${t('settingsData.fileSize')}</span><strong>${escapeHtml(formatBytes(fileSize))}</strong></div>
          <div class="restore-preview-row"><span>${t('settingsData.contents')}</span><strong>${t('settingsData.contentsSummary', { folders: meta.folderCount, data: meta.dataCount, tags: meta.tagCount, apis: meta.apiCount })}</strong></div>
        </div>

        <div class="restore-mode-list">
          <label class="restore-mode-option is-selected" data-mode-option="merge">
            <input type="radio" name="restore-mode" value="merge" checked />
            <div class="restore-mode-body">
              <div class="restore-mode-label">${t('settingsData.mergeLabel')} <span class="restore-mode-badge">${t('settingsData.recommended')}</span></div>
              <div class="restore-mode-desc">${t('settingsData.mergeDesc')}</div>
              <div class="restore-merge-preview" id="restore-merge-preview">${t('settingsData.mergePreview', { folders: meta.folderCount, data: meta.dataCount })}</div>
            </div>
          </label>

          <label class="restore-mode-option" data-mode-option="replace">
            <input type="radio" name="restore-mode" value="replace" />
            <div class="restore-mode-body">
              <div class="restore-mode-label">${t('settingsData.replaceAllLabel')}</div>
              <div class="restore-mode-desc">${t('settingsData.replaceAllDesc')}</div>
            </div>
          </label>
        </div>

        <div class="restore-replace-warning" id="restore-replace-warning" hidden>
          <p class="restore-replace-warning-text">
            ${t('settingsData.replaceWarning')}
          </p>
          <input type="text" class="dialog-input" id="restore-delete-input" placeholder="${t('common.deleteKeyword')}"
                 autocomplete="off" spellcheck="false" />
        </div>

        <div class="restore-progress" id="restore-progress" hidden></div>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">${t('common.cancel')}</button>
          <button type="button" class="btn btn-primary" data-action="confirm" id="restore-confirm-btn">${t('settingsData.restoreBtn')}</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const confirmBtn = overlay.querySelector('#restore-confirm-btn');
    const replaceWarning = overlay.querySelector('#restore-replace-warning');
    const deleteInput = overlay.querySelector('#restore-delete-input');
    const mergePreview = overlay.querySelector('#restore-merge-preview');
    const progressEl = overlay.querySelector('#restore-progress');

    // One close path for every exit (cancel / overlay / Escape / success) so
    // the keydown listener never leaks across opens.
    const finish = (value) => {
      document.removeEventListener('keydown', onKey);
      closeExistingRestoreDialog();
      resolve(value);
    };

    const currentMode = () => {
      const el = overlay.querySelector('input[name="restore-mode"]:checked');
      return el ? el.value : 'merge';
    };

    const syncConfirmState = () => {
      if (currentMode() === 'replace') {
        confirmBtn.disabled = (deleteInput.value || '').trim() !== t('common.deleteKeyword');
      } else {
        confirmBtn.disabled = false;
      }
    };

    const syncMode = () => {
      const mode = currentMode();
      overlay.querySelectorAll('[data-mode-option]').forEach((opt) => {
        opt.classList.toggle('is-selected', opt.dataset.modeOption === mode);
      });
      replaceWarning.hidden = mode !== 'replace';
      confirmBtn.classList.toggle('btn-primary', mode !== 'replace');
      confirmBtn.classList.toggle('btn-danger', mode === 'replace');
      confirmBtn.textContent = mode === 'replace' ? t('settingsData.replaceAllData') : t('settingsData.restoreBtn');
      syncConfirmState();
    };

    // Live merge preview: count renames against the current library.
    (async () => {
      try {
        const [folders, conversations, tags] = await Promise.all([
          getAllFolders(), getAllConversations(), getAllTags(),
        ]);
        const plan = buildMergePlan(payload, { folders, conversations, tags });
        const c = plan.counts;
        const bits = [t('settingsData.mergePlanMain', { data: c.data, folders: c.folders })];
        const renames = [];
        if (c.renamedFolders > 0) renames.push(t('settingsData.renamedFolders', { count: c.renamedFolders }));
        if (c.renamedData > 0) renames.push(t('settingsData.renamedData', { count: c.renamedData }));
        if (renames.length > 0) bits.push(t('settingsData.renamedDueToConflict', { items: renames.join(t('settingsData.and')) }));
        if (c.newTags > 0) bits.push(t('settingsData.newTagsCreated', { count: c.newTags }));
        if (mergePreview) mergePreview.textContent = bits.join(' ');
      } catch (err) {
        console.warn('[settings] merge preview failed:', err);
      }
    })();

    overlay.addEventListener('change', (e) => {
      if (e.target.matches('input[name="restore-mode"]')) syncMode();
    });
    deleteInput.addEventListener('input', syncConfirmState);

    overlay.addEventListener('click', async (e) => {
      if (e.target === overlay) {
        finish(false);
        return;
      }
      if (e.target.closest('[data-action="cancel"]')) {
        finish(false);
        return;
      }
      const confirm = e.target.closest('[data-action="confirm"]');
      if (!confirm || confirm.disabled) return;

      const mode = currentMode();
      confirm.disabled = true;
      deleteInput.disabled = true;
      overlay.querySelectorAll('input[name="restore-mode"]').forEach((r) => { r.disabled = true; });
      confirm.textContent = t('settingsData.restoring');
      progressEl.hidden = false;
      progressEl.textContent = t('settingsData.importing');

      try {
        const result = await restoreBackup(payload, {
          mode,
          onProgress: ({ done, total }) => {
            progressEl.textContent = total > 0
              ? t('settingsData.importingProgress', { done, total })
              : t('settingsData.importing');
          },
        });
        showToast(
          t('settingsData.restoredSummary', { folders: result.folders, data: result.data })
          + '\n'
          + [
            result.renamedFolders > 0 ? t('settingsData.renamedFoldersDone', { count: result.renamedFolders }) : '',
            result.renamedData > 0 ? t('settingsData.renamedDataDone', { count: result.renamedData }) : '',
            mode === 'replace' ? t('settingsData.replacedAllDone') : '',
          ].filter(Boolean).join(' \u00B7 '),
        );
        finish(true);
        if (onRestored) await onRestored();
      } catch (err) {
        console.error('[settings] restore failed:', err);
        finish(false);
        await alertDialog(
          t('settingsData.restoreFailedMessage'),
          { title: t('settingsData.restoreFailedTitle') },
        );
      }
    });

    const onKey = (ev) => {
      if (ev.key === 'Escape') finish(false);
    };
    document.addEventListener('keydown', onKey);

    syncMode();
  });
}

function closeExistingRestoreDialog() {
  const existing = document.getElementById('restore-dialog-overlay');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
}

/* ============================================================
   Danger zone flows
   ============================================================ */

async function handleSeed(btn, onRestored) {
  const ok = await confirmDialog(
    t('settingsData.seedMessage'),
    { title: t('settingsData.seedTitle'), confirmText: t('settingsData.reseed'), confirmVariant: 'primary' },
  );
  if (!ok) return;
  try {
    state.busy = true;
    btn.disabled = true;
    btn.textContent = t('common.working');
    await seedSampleData({ force: false });
    if (onRestored) await onRestored();
  } catch (err) {
    console.error('[settings] seed failed:', err);
    await alertDialog(t('settingsData.seedFailed'), { title: t('common.error') });
  } finally {
    state.busy = false;
  }
}

async function handleWipe(btn, onRestored) {
  const ok = await typeToConfirmDialog(
    t('settingsData.wipeMessage'),
    { title: t('settingsData.wipeTitle'), confirmText: t('settingsData.clearEverything') },
  );
  if (!ok) return;
  try {
    state.busy = true;
    btn.disabled = true;
    await wipeAllData();
    if (onRestored) await onRestored();
  } catch (err) {
    console.error('[settings] clear failed:', err);
    await alertDialog(t('settingsData.clearFailed'), { title: t('common.error') });
  } finally {
    state.busy = false;
    btn.disabled = false;
  }
}

/* ============================================================
   Event wiring
   ============================================================ */

/**
 * @param {{onRestored?: () => Promise<void>|void}} hooks
 */
export function bindDataEvents(hooks = {}) {
  const root = document.getElementById('page-container');
  if (!root) return;

  const trainingBtn = root.querySelector('#export-training-btn');
  if (trainingBtn && trainingBtn.dataset.bound !== '1') {
    trainingBtn.dataset.bound = '1';
    trainingBtn.addEventListener('click', () => handleTrainingExport());
  }

  const backupBtn = root.querySelector('#export-backup-btn');
  if (backupBtn && backupBtn.dataset.bound !== '1') {
    backupBtn.dataset.bound = '1';
    backupBtn.addEventListener('click', () => handleBackupExport(backupBtn));
  }

  const importBtn = root.querySelector('#import-backup-btn');
  const fileInput = root.querySelector('#backup-file-input');
  if (importBtn && fileInput && importBtn.dataset.bound !== '1') {
    importBtn.dataset.bound = '1';
    importBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      await handleImportFile(file, hooks.onRestored);
    });
  }

  const seedBtn = root.querySelector('#seed-sample-btn');
  if (seedBtn && seedBtn.dataset.bound !== '1') {
    seedBtn.dataset.bound = '1';
    seedBtn.addEventListener('click', () => handleSeed(seedBtn, hooks.onRestored));
  }

  const clearBtn = root.querySelector('#clear-data-btn');
  if (clearBtn && clearBtn.dataset.bound !== '1') {
    clearBtn.dataset.bound = '1';
    clearBtn.addEventListener('click', () => handleWipe(clearBtn, hooks.onRestored));
  }
}
