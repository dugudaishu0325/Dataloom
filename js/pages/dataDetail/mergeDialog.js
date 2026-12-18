// js/pages/dataDetail/mergeDialog.js - Merge picker + conflict preview
//
// Two-step modal opened from the Detail page's floating Edit row:
//   Step 1  pick which entries to merge (same-folder only, self excluded)
//           and order them with up/down buttons.
//   Step 2  preview the result and resolve conflicts: which title, which
//           system prompt, which tags to keep, plus whether the merged
//           entries should go to the trash once the merge is saved.
//
// The dialog never writes to the DB. It resolves with the patch to apply
// to the in-memory record plus the ids to soft-delete after a successful
// save; the Detail page owns both the save and the delete.

import { getConversationsByFilter } from '../../services/db.js';
import { escapeHtml } from '../../components/layout.js';
import { collectTagIds, mergeTurnLists } from './mergeSplitUtils.js';
import { t } from '../../i18n.js';

const PREVIEW_LIMIT = 160;

function truncate(text, limit = PREVIEW_LIMIT) {
  const s = String(text == null ? '' : text);
  return s.length > limit ? `${s.slice(0, limit)}…` : s;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString();
}

function snippet(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s ? truncate(s) : t('common.empty');
}

/**
 * Open the merge dialog.
 *
 * @param {object} opts
 * @param {object} opts.record      the entry being edited
 * @param {Array}  opts.tags        all tag records (id, name, color)
 * @returns {Promise<{mergedRecord: object, sourceIdsToTrash: number[]} | null>}
 *   `mergedRecord` is a patch: { title, systemPrompt, tags, conversations }.
 *   Resolves null on cancel / close.
 */
export function openMergeDialog({ record, tags = [] } = {}) {
  return new Promise((resolve) => {
    if (!record) { resolve(null); return; }
    const existing = document.getElementById('merge-dialog-overlay');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

    const tagMap = new Map((tags || []).map((t) => [t.id, t]));

    const state = {
      step: 1,
      loading: true,
      candidates: [],   // other entries in the same folder
      order: [],        // selected ids, in merge order
      search: '',
      titleSource: 'current',   // 'current' | id
      promptSource: 'current',  // 'current' | id
      keepTags: [],     // selected tag ids in the preview
      tagsTouched: false,
      trashSources: true,
    };

    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = 'merge-dialog-overlay';
    document.body.appendChild(overlay);

    function selectedRecords() {
      return state.order
        .map((id) => state.candidates.find((c) => c.id === id))
        .filter(Boolean);
    }

    function candidatesForConflict() {
      return [record, ...selectedRecords()];
    }

    function tagUnion() {
      return collectTagIds(candidatesForConflict());
    }

    function sourceLabel(idOrCurrent) {
      if (idOrCurrent === 'current') return record.title || t('common.untitled');
      const found = state.candidates.find((c) => c.id === idOrCurrent);
      return found ? (found.title || t('common.untitled')) : t('common.untitled');
    }

    function renderStep1() {
      const lower = state.search.trim().toLowerCase();
      const visible = state.candidates.filter((c) =>
        !lower || (c.title || '').toLowerCase().includes(lower)
      );
      const rows = visible.length === 0
        ? `<div class="merge-empty">${lower ? t('mergeDialog.noMatches') : t('mergeDialog.noOtherData')}</div>`
        : visible.map((c) => {
          const checked = state.order.includes(c.id);
          const pos = state.order.indexOf(c.id);
          return `
            <button type="button" class="merge-candidate${checked ? ' is-checked' : ''}"
                    data-action="toggle-candidate" data-id="${c.id}">
              <span class="merge-candidate-check" aria-hidden="true">${checked ? '\u2713' : ''}</span>
              <span class="merge-candidate-main">
                <span class="merge-candidate-title">${escapeHtml(c.title || t('common.untitled'))}</span>
                <span class="merge-candidate-meta">${t('mergeDialog.turnsMeta', { count: (c.conversations || []).length })} · ${formatDate(c.createdAt)}</span>
              </span>
              ${checked ? `<span class="merge-candidate-order">${pos + 1}</span>` : ''}
            </button>`;
        }).join('');

      const orderRows = state.order.length === 0
        ? `<div class="merge-empty">${t('mergeDialog.nothingSelected')}</div>`
        : state.order.map((id, idx) => `
            <div class="merge-order-row">
              <span class="merge-order-index">${idx + 1}</span>
              <span class="merge-order-title">${escapeHtml(sourceLabel(id))}</span>
              <span class="merge-order-actions">
                <button type="button" class="turn-reorder-btn" data-action="order-up" data-id="${id}"
                        aria-label="${t('mergeDialog.moveUp')}" ${idx === 0 ? 'aria-disabled="true"' : ''}>\u2191</button>
                <button type="button" class="turn-reorder-btn" data-action="order-down" data-id="${id}"
                        aria-label="${t('mergeDialog.moveDown')}" ${idx === state.order.length - 1 ? 'aria-disabled="true"' : ''}>\u2193</button>
              </span>
            </div>`).join('');

      return `
        <h3 class="dialog-title" id="merge-dialog-title">${t('mergeDialog.mergeData')}</h3>
        <p class="dialog-message">
          ${t('mergeDialog.pickEntriesMessage', { title: escapeHtml(record.title || t('common.untitled')) })}
        </p>
        <input type="text" class="dialog-input" data-role="merge-search"
               placeholder="${t('mergeDialog.searchPlaceholder')}" value="${escapeHtml(state.search)}" />
        <div class="merge-columns">
          <div class="merge-column">
            <div class="merge-column-label">${t('mergeDialog.available')}</div>
            <div class="merge-candidate-list" data-role="candidate-list">
              ${state.loading ? `<div class="merge-empty">${t('common.loading')}</div>` : rows}
            </div>
          </div>
          <div class="merge-column">
            <div class="merge-column-label">${t('mergeDialog.mergeOrder')}</div>
            <div class="merge-order-list" data-role="order-list">${orderRows}</div>
          </div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="cancel">${t('common.cancel')}</button>
          <button type="button" class="btn btn-primary" data-action="next"
                  ${state.order.length === 0 ? 'disabled' : ''}>${t('mergeDialog.next')}</button>
        </div>
      `;
    }

    function radioRow(group, value, checked, label, previewHtml) {
      return `
        <label class="merge-option${checked ? ' is-checked' : ''}">
          <input type="radio" name="${group}" value="${escapeHtml(String(value))}" ${checked ? 'checked' : ''} />
          <span class="merge-option-main">
            <span class="merge-option-label">${escapeHtml(label)}</span>
            ${previewHtml ? `<span class="merge-option-preview">${previewHtml}</span>` : ''}
          </span>
        </label>`;
    }

    function renderStep2() {
      // First paint of the preview: tags default to the union.
      if (!state.tagsTouched) {
        state.keepTags = tagUnion();
        state.tagsTouched = true;
      }
      const sources = selectedRecords();

      const titleOptions = radioRow('merge-title', 'current', state.titleSource === 'current',
        t('mergeDialog.current'), escapeHtml(snippet(record.title)))
        + sources.map((s) => radioRow('merge-title', s.id, state.titleSource === s.id,
          escapeHtml(s.title || t('common.untitled')), escapeHtml(snippet(s.title)))).join('');

      const promptOptions = radioRow('merge-prompt', 'current', state.promptSource === 'current',
        t('mergeDialog.current'), escapeHtml(snippet(record.systemPrompt)))
        + sources.map((s) => radioRow('merge-prompt', s.id, state.promptSource === s.id,
          escapeHtml(s.title || t('common.untitled')), escapeHtml(snippet(s.systemPrompt)))).join('');

      const union = tagUnion();
      const tagRows = union.length === 0
        ? `<div class="merge-empty">${t('mergeDialog.noTags')}</div>`
        : union.map((id) => {
          const tag = tagMap.get(id);
          const name = tag ? tag.name : `#${id}`;
          const color = tag ? tag.color : 'transparent';
          const checked = state.keepTags.includes(id);
          return `
            <label class="merge-tag-row">
              <input type="checkbox" data-action="toggle-tag" data-id="${id}" ${checked ? 'checked' : ''} />
              <span class="tag-badge tag-size-sm" style="--chip-color:${escapeHtml(color)};">
                <span>${escapeHtml(name)}</span>
              </span>
            </label>`;
        }).join('');

      const sections = [
        { label: t('mergeDialog.current'), turns: record.conversations || [] },
        ...sources.map((s) => ({ label: s.title || t('common.untitled'), turns: s.conversations || [] })),
      ];
      let running = 0;
      const turnsSummary = sections.map((sec) => {
        const start = running;
        running += sec.turns.length;
        const items = sec.turns.map((turn, i) => `
          <div class="merge-turn-row">
            <span class="merge-turn-index">${start + i + 1}</span>
            <span class="merge-turn-role merge-turn-role--${escapeHtml(turn.role || 'user')}">${escapeHtml(turn.role || 'user')}</span>
            <span class="merge-turn-content">${escapeHtml(snippet(turn.content))}</span>
          </div>`).join('');
        return `
          <div class="merge-turn-section">
            <div class="merge-turn-section-head">
              <span>${escapeHtml(sec.label)}</span>
              <span class="merge-turn-section-count">${t('mergeDialog.turnsMeta', { count: sec.turns.length })}</span>
            </div>
            ${items || `<div class="merge-empty">${t('mergeDialog.noTurns')}</div>`}
          </div>`;
      }).join('');

      return `
        <h3 class="dialog-title" id="merge-dialog-title">${t('mergeDialog.reviewMerge')}</h3>
        <p class="dialog-message">${t('mergeDialog.entriesBecomeOne', { entries: sources.length + 1, turns: running })}</p>

        <div class="merge-preview-scroll">
          <div class="merge-section">
            <div class="merge-section-label">${t('common.title')}</div>
            ${titleOptions}
          </div>
          <div class="merge-section">
            <div class="merge-section-label">${t('detailPage.systemPromptLabel')}</div>
            ${promptOptions}
          </div>
          <div class="merge-section">
            <div class="merge-section-label">${t('common.tags')}</div>
            <div class="merge-tag-list">${tagRows}</div>
          </div>
          <div class="merge-section">
            <div class="merge-section-label">${t('mergeDialog.turnsInOrder')}</div>
            ${turnsSummary}
          </div>
        </div>

        <label class="detail-checkbox-label merge-trash-row">
          <input type="checkbox" data-action="toggle-trash" ${state.trashSources ? 'checked' : ''} />
          <span>${t('mergeDialog.moveToTrashAfterSave')}</span>
        </label>

        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" data-action="back">${t('common.back')}</button>
          <button type="button" class="btn btn-primary" data-action="confirm">${t('mergeDialog.merge')}</button>
        </div>
      `;
    }

    function render() {
      overlay.innerHTML = `
        <div class="dialog dialog-merge" role="dialog" aria-modal="true" aria-labelledby="merge-dialog-title">
          ${state.step === 1 ? renderStep1() : renderStep2()}
        </div>
      `;
      const search = overlay.querySelector('[data-role="merge-search"]');
      if (search && document.activeElement !== search && state.step === 1) search.focus();
    }

    function close(result) {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(result);
    }

    function buildResult() {
      const sources = selectedRecords();
      const titleChoice = state.titleSource === 'current'
        ? record.title
        : (sources.find((s) => s.id === state.titleSource) || {}).title;
      const promptChoice = state.promptSource === 'current'
        ? record.systemPrompt
        : (sources.find((s) => s.id === state.promptSource) || {}).systemPrompt;

      return {
        mergedRecord: {
          title: titleChoice || '',
          systemPrompt: promptChoice || '',
          tags: state.keepTags.slice(),
          conversations: mergeTurnLists(record.conversations, sources.map((s) => s.conversations)),
        },
        sourceIdsToTrash: state.trashSources ? sources.map((s) => s.id) : [],
      };
    }

    function onOverlayClick(e) {
      if (e.target === overlay) { close(null); return; }
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl || !overlay.contains(actionEl)) return;
      const action = actionEl.dataset.action;

      if (action === 'cancel') { close(null); return; }

      if (action === 'toggle-candidate') {
        const id = Number(actionEl.dataset.id);
        const at = state.order.indexOf(id);
        if (at >= 0) state.order.splice(at, 1);
        else state.order.push(id);
        render();
        return;
      }

      if (action === 'order-up' || action === 'order-down') {
        if (actionEl.getAttribute('aria-disabled') === 'true') return;
        const id = Number(actionEl.dataset.id);
        const at = state.order.indexOf(id);
        const target = at + (action === 'order-up' ? -1 : 1);
        if (at < 0 || target < 0 || target >= state.order.length) return;
        [state.order[at], state.order[target]] = [state.order[target], state.order[at]];
        render();
        return;
      }

      if (action === 'next') {
        if (state.order.length === 0) return;
        state.step = 2;
        state.tagsTouched = false;
        render();
        return;
      }

      if (action === 'back') {
        state.step = 1;
        render();
        return;
      }

      if (action === 'confirm') {
        close(buildResult());
        return;
      }
    }

    function onOverlayChange(e) {
      const el = e.target;
      if (el.name === 'merge-title') {
        state.titleSource = el.value === 'current' ? 'current' : Number(el.value);
        render();
      } else if (el.name === 'merge-prompt') {
        state.promptSource = el.value === 'current' ? 'current' : Number(el.value);
        render();
      } else if (el.matches('[data-action="toggle-tag"]')) {
        const id = Number(el.dataset.id);
        const at = state.keepTags.indexOf(id);
        if (at >= 0) state.keepTags.splice(at, 1);
        else state.keepTags.push(id);
        render();
      } else if (el.matches('[data-action="toggle-trash"]')) {
        state.trashSources = !!el.checked;
      }
    }

    function onOverlayInput(e) {
      if (e.target.matches('[data-role="merge-search"]')) {
        state.search = e.target.value;
        render();
        // render() re-creates the input; restore focus and caret so typing
        // keeps flowing into the same place.
        const nextSearch = overlay.querySelector('[data-role="merge-search"]');
        if (nextSearch) {
          nextSearch.focus();
          nextSearch.setSelectionRange(state.search.length, state.search.length);
        }
      }
    }

    function onKey(ev) {
      if (ev.key === 'Escape') close(null);
    }

    overlay.addEventListener('click', onOverlayClick);
    overlay.addEventListener('change', onOverlayChange);
    overlay.addEventListener('input', onOverlayInput);
    document.addEventListener('keydown', onKey);

    // Initial paint, then load the same-folder candidates.
    render();
    getConversationsByFilter({ folderIds: [record.folderId == null ? '__null__' : record.folderId] })
      .then((items) => {
        state.candidates = (items || []).filter((c) => c.id !== record.id && c.deletedAt == null);
      })
      .catch((err) => {
        console.error('[mergeDialog] failed to load candidates:', err);
        state.candidates = [];
      })
      .finally(() => {
        state.loading = false;
        if (overlay.parentNode) render();
      });
  });
}
