// js/components/dragGhost.js - Floating "fingertip aggregate" ghost layer
//
// Renders a single card-shaped ghost that follows the pointer while the
// user is dragging a multi-select payload. The ghost is purely cosmetic
// (pointer-events: none) and lives outside the page container so the
// route's normal DOM updates don't disturb it.
//
// Visual model: a soft shadow disc + a single sample card on top
// (the first selected item, either a folder card or a data card) + a
// `+N` corner badge for the remaining selected items. The sample card
// reuses the per-folder Morandi palette via CSS custom properties so
// ghosts feel native to the app, not generic drag affordances.

const FOLDER_SVG = `
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
  </svg>
`;

function escapeHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/&#39;/g, "'")
    .replace(/'/g, '&#39;');
}

function buildSampleCard({ sampleKind, sampleFolder, sampleData }) {
  if (sampleKind === 'folder' && sampleFolder) {
    return `
      <div class="drag-ghost-card drag-ghost-card-folder"
           style="--folder-card-bg:${escapeHtml(sampleFolder.cardBg)};
                  --folder-card-icon-color:${escapeHtml(sampleFolder.iconColor)};">
        <span class="drag-ghost-card-icon" aria-hidden="true">${FOLDER_SVG}</span>
        <span class="drag-ghost-card-name">${escapeHtml(sampleFolder.name)}</span>
      </div>
    `;
  }
  // Default: data card
  const title = (sampleData && sampleData.title) || 'Untitled';
  return `
    <div class="drag-ghost-card drag-ghost-card-data">
      <span class="drag-ghost-card-title">${escapeHtml(title)}</span>
      ${sampleData && sampleData.preview ? `<span class="drag-ghost-card-preview">${escapeHtml(sampleData.preview)}</span>` : ''}
    </div>
  `;
}

/**
 * Create a drag ghost.
 *
 * @param {object} opts
 * @param {'folder'|'data'} opts.sampleKind   kind of the first selected item
 * @param {object} [opts.sampleFolder]        { name, color } when sampleKind==='folder'
 * @param {object} [opts.sampleData]          { title, preview } when sampleKind==='data'
 * @param {number} opts.totalCount            total selected items (for the +N badge)
 * @returns {{ mount(x:number,y:number): void, update(x:number,y:number): void, setBlocked(boolean): void, destroy(): void }}
 */
export function createDragGhost({ sampleKind, sampleFolder, sampleData, totalCount }) {
  const root = document.createElement('div');
  root.className = 'drag-ghost';
  root.style.position = 'fixed';
  root.style.top = '0';
  root.style.left = '0';
  root.style.pointerEvents = 'none';
  root.style.zIndex = '1100';
  // Touch / mouse offset so the ghost sits under the fingertip, not over it.
  const OFFSET_X = -12;
  const OFFSET_Y = -22;

  const inner = document.createElement('div');
  inner.className = 'drag-ghost-inner';
  inner.innerHTML = `
    <div class="drag-ghost-stack">
      <div class="drag-ghost-stack-card" aria-hidden="true"></div>
      <div class="drag-ghost-stack-card" aria-hidden="true"></div>
    </div>
    ${buildSampleCard({ sampleKind, sampleFolder, sampleData })}
    ${totalCount > 1 ? `<span class="drag-ghost-count">+${totalCount - 1}</span>` : ''}
  `;
  root.appendChild(inner);
  // State cached so setBlocked doesn't have to re-create DOM.
  let blocked = false;

  function applyTransform(x, y) {
    inner.style.transform = `translate3d(${(x + OFFSET_X).toFixed(1)}px, ${(y + OFFSET_Y).toFixed(1)}px, 0)`;
  }

  return {
    mount(x, y) {
      document.body.appendChild(root);
      applyTransform(x, y);
    },
    update(x, y) {
      applyTransform(x, y);
    },
    setBlocked(next) {
      if (next === blocked) return;
      blocked = !!next;
      root.classList.toggle('is-blocked', blocked);
    },
    destroy() {
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
