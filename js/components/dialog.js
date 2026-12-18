// js/components/dialog.js - Simple modal / confirm dialog

import { t } from '../i18n.js';

let activeDialog = null;

/**
 * Show a confirm dialog with custom message.
 * @param {string} message
 * @param {object} [opts]
 * @param {string} [opts.title]
 * @param {string} [opts.confirmText='Confirm']
 * @param {string} [opts.cancelText='Cancel']
 * @param {string} [opts.confirmVariant='primary']  'primary' | 'danger'
 * @returns {Promise<boolean>}
 */
export function confirmDialog(message, opts = {}) {
  const {
    title = t('common.areYouSure'),
    confirmText = t('common.confirm'),
    cancelText = t('common.cancel'),
    confirmVariant = 'primary',
  } = opts;

  return new Promise((resolve) => {
    closeActive();
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h3 class="dialog-title" id="dialog-title">${escapeHtml(title)}</h3>
        <p class="dialog-message">${escapeHtml(message)}</p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${escapeHtml(cancelText)}</button>
          <button type="button" class="btn ${confirmVariant === 'danger' ? 'btn-danger' : 'btn-primary'}" data-dialog-action="confirm">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      const action = e.target.dataset && e.target.dataset.dialogAction;
      if (e.target === overlay || action === 'cancel') {
        closeActive();
        resolve(false);
      } else if (action === 'confirm') {
        closeActive();
        resolve(true);
      }
    });

    document.body.appendChild(overlay);
    activeDialog = overlay;

    // Escape to close
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeActive();
        resolve(false);
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);

    // Focus confirm button
    setTimeout(() => {
      const btn = overlay.querySelector('[data-dialog-action="confirm"]');
      if (btn) btn.focus();
    }, 0);
  });
}

/**
 * Show a prompt with a single text input.
 * @param {string} message
 * @param {object} [opts]
 * @param {string} [opts.title]
 * @param {string} [opts.placeholder]
 * @param {string} [opts.initialValue='']
 * @param {string} [opts.confirmText='OK']
 * @param {string} [opts.cancelText='Cancel']
 * @returns {Promise<string|null>}  string on confirm, null on cancel
 */
export function promptDialog(message, opts = {}) {
  const {
    title = t('common.input'),
    placeholder = '',
    initialValue = '',
    confirmText = t('common.ok'),
    cancelText = t('common.cancel'),
  } = opts;

  return new Promise((resolve) => {
    closeActive();
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h3 class="dialog-title" id="dialog-title">${escapeHtml(title)}</h3>
        <p class="dialog-message">${escapeHtml(message)}</p>
        <input type="text" class="dialog-input" id="dialog-input"
               placeholder="${escapeHtml(placeholder)}"
               value="${escapeHtml(initialValue)}" />
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${escapeHtml(cancelText)}</button>
          <button type="button" class="btn btn-primary" data-dialog-action="confirm">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      const action = e.target.dataset && e.target.dataset.dialogAction;
      if (e.target === overlay || action === 'cancel') {
        closeActive();
        resolve(null);
      } else if (action === 'confirm') {
        const input = overlay.querySelector('#dialog-input');
        closeActive();
        resolve(input ? input.value : '');
      }
    });

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeActive();
        resolve(null);
        document.removeEventListener('keydown', onKey);
      } else if (ev.key === 'Enter') {
        const input = overlay.querySelector('#dialog-input');
        closeActive();
        resolve(input ? input.value : '');
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    activeDialog = overlay;

    setTimeout(() => {
      const input = overlay.querySelector('#dialog-input');
      if (input) {
        input.focus();
        input.select();
      }
    }, 0);
  });
}

/**
 * Show a typed-confirmation dialog: the confirm button stays disabled until
 * the user types `keyword` exactly.
 *
 * @param {string} message
 * @param {object} [opts]
 * @param {string} [opts.title]
 * @param {string} [opts.confirmText='Delete']
 * @param {string} [opts.cancelText='Cancel']
 * @param {string} [opts.keyword='DELETE']
 * @returns {Promise<boolean>}
 */
export function typeToConfirmDialog(message, opts = {}) {
  const {
    title = t('common.areYouSure'),
    confirmText = t('common.delete'),
    cancelText = t('common.cancel'),
    keyword = t('common.deleteKeyword'),
  } = opts;

  return new Promise((resolve) => {
    closeActive();
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h3 class="dialog-title" id="dialog-title">${escapeHtml(title)}</h3>
        <p class="dialog-message">${escapeHtml(message)}</p>
        <p class="dialog-message">${escapeHtml(t('common.typeToConfirm', { keyword }))}</p>
        <input type="text" class="dialog-input" id="dialog-typed-input"
               placeholder="${escapeHtml(keyword)}" autocomplete="off" spellcheck="false" />
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-dialog-action="cancel">${escapeHtml(cancelText)}</button>
          <button type="button" class="btn btn-danger" data-dialog-action="confirm" disabled>${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    const input = overlay.querySelector('#dialog-typed-input');
    const confirmBtn = overlay.querySelector('[data-dialog-action="confirm"]');
    input.addEventListener('input', () => {
      confirmBtn.disabled = input.value.trim() !== keyword;
    });

    overlay.addEventListener('click', (e) => {
      const action = e.target.dataset && e.target.dataset.dialogAction;
      if (e.target === overlay || action === 'cancel') {
        closeActive();
        resolve(false);
      } else if (action === 'confirm' && !confirmBtn.disabled) {
        closeActive();
        resolve(true);
      }
    });

    document.body.appendChild(overlay);
    activeDialog = overlay;

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        closeActive();
        resolve(false);
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);

    setTimeout(() => input.focus(), 0);
  });
}

/**
 * Show a simple alert dialog with one button.
 */
export function alertDialog(message, opts = {}) {
  const { title = t('common.notice'), confirmText = t('common.ok') } = opts;
  return new Promise((resolve) => {
    closeActive();
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h3 class="dialog-title" id="dialog-title">${escapeHtml(title)}</h3>
        <p class="dialog-message">${escapeHtml(message)}</p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-primary" data-dialog-action="confirm">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || (e.target.dataset && e.target.dataset.dialogAction === 'confirm')) {
        closeActive();
        resolve();
      }
    });
    const onKey = (ev) => {
      if (ev.key === 'Escape' || ev.key === 'Enter') {
        closeActive();
        resolve();
        document.removeEventListener('keydown', onKey);
      }
    };
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    activeDialog = overlay;

    setTimeout(() => {
      const btn = overlay.querySelector('[data-dialog-action="confirm"]');
      if (btn) btn.focus();
    }, 0);
  });
}

function closeActive() {
  if (activeDialog && activeDialog.parentNode) {
    activeDialog.parentNode.removeChild(activeDialog);
  }
  activeDialog = null;
}

function escapeHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
