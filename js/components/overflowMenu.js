// js/components/overflowMenu.js - Generic ⋯ overflow-menu primitive
//
// Encapsulates the "one ⋯ trigger button + one floating menu" pattern that
// used to be hand-rolled separately for every consumer (folder rows, tag
// rows, etc). The primitive owns render / positioning / close-on-outside /
// Escape / aria-expanded sync; consumers only declare:
//
//     mountOverflowTrigger({
//       triggerSelector: '[data-action="open-my-menu"]',
//       container: document.getElementById('page-container'),
//       items: [
//         { id: 'edit',   label: 'Edit'   },
//       ],
//       onAction(actionId, triggerEl) { ... },   // optional, per-action handler
//     });
//
// IMPORTANT: the floating menu is appended INSIDE `container` (typically
// #page-container). It is NOT placed on document.body. The settings page
// uses event delegation on #page-container to route menu-item clicks, so
// items appended elsewhere would never bubble to the handler. This was
// exactly the bug we hit when the folder menu lived on body ("Copy
// silently did nothing"). Keeping the menu inside the container is part
// of the contract.

// Selectors are exported so consumers can also call `closeOverflowMenu()`
// after navigating away or re-rendering the DOM.
export const MENU_CLASS = 'overflow-menu';
export const MENU_ITEM_CLASS = 'overflow-menu-item';
export const TRIGGER_ATTR = 'data-overflow-trigger';
export const ACTIVE_TRIGGER_ATTR = 'data-overflow-active';

let activeMenu = null;
let activeTrigger = null;
let onDocMousedown = null;
let onDocKeydown = null;
let onWindowResize = null;
let onWindowScroll = null;

function isOpen() {
  return activeMenu != null && activeMenu.isConnected;
}

function teardownListeners() {
  if (onDocMousedown) {
    document.removeEventListener('mousedown', onDocMousedown, true);
    onDocMousedown = null;
  }
  if (onDocKeydown) {
    document.removeEventListener('keydown', onDocKeydown);
    onDocKeydown = null;
  }
  if (onWindowResize) {
    window.removeEventListener('resize', onWindowResize);
    onWindowResize = null;
  }
  if (onWindowScroll) {
    window.removeEventListener('scroll', onWindowScroll, true);
    onWindowScroll = null;
  }
}

/**
 * Close any open overflow menu and reset its trigger's aria-expanded.
 * Safe to call when nothing is open.
 */
export function closeOverflowMenu() {
  if (activeTrigger) {
    activeTrigger.setAttribute('aria-expanded', 'false');
    activeTrigger.removeAttribute(ACTIVE_TRIGGER_ATTR);
  }
  if (activeMenu && activeMenu.parentNode) {
    activeMenu.parentNode.removeChild(activeMenu);
  }
  activeMenu = null;
  activeTrigger = null;
  teardownListeners();
}

/**
 * Position `menu` relative to `trigger` using fixed coordinates so the
 * menu floats above the page unaffected by ancestor transforms. The menu
 * prefers to open below the trigger; if it would overflow the viewport
 * bottom, it flips upward. Horizontal placement clamps to the viewport.
 */
function positionMenu(menu, trigger) {
  const rect = trigger.getBoundingClientRect();
  // Force layout so offsetWidth/Height are up to date.
  void menu.offsetWidth;
  const menuHeight = menu.offsetHeight || 160;
  const menuWidth = menu.offsetWidth || 160;
  const margin = 4;

  // Vertical: prefer below, flip above if it would overflow.
  let openAbove = false;
  let top = rect.bottom + margin;
  const viewportBottom = window.innerHeight;
  if (top + menuHeight > viewportBottom - 8) {
    top = rect.top - menuHeight - margin;
    openAbove = true;
  }
  if (top < 8) top = 8;

  // Horizontal: anchor so menu's right edge sits under trigger's right
  // edge by default (typical overflow pattern), then clamp to viewport.
  let left = rect.right - menuWidth;
  if (left < 8) left = 8;
  const maxLeft = window.innerWidth - menuWidth - 8;
  if (left > maxLeft) left = maxLeft;

  menu.style.position = 'fixed';
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
  menu.dataset.placement = openAbove ? 'above' : 'below';
}

/**
 * Re-position the active menu. Called after layout-affecting events
 * (resize / scroll) so the menu stays anchored to its trigger.
 */
function repositionActive() {
  if (activeMenu && activeTrigger) {
    positionMenu(activeMenu, activeTrigger);
  } else {
    closeOverflowMenu();
  }
}

function openMenuFor(trigger, container, items, onAction) {
  const menuId = `overflow-menu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const menu = document.createElement('div');
  menu.className = MENU_CLASS;
  menu.id = menuId;
  menu.setAttribute('role', 'menu');
  menu.innerHTML = items.map((it) => `
    <button type="button"
            class="${MENU_ITEM_CLASS}${it.danger ? ' overflow-menu-item-danger' : ''}"
            data-overflow-action="${escapeAttr(String(it.id))}"
            role="menuitem">${escapeText(it.label)}</button>
  `).join('');

  // Mount INSIDE the consumer's container (NOT document.body) so delegated
  // click handlers on that container still receive menu-item clicks.
  if (container) {
    container.appendChild(menu);
  } else {
    document.body.appendChild(menu);
  }

  activeMenu = menu;
  activeTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute(ACTIVE_TRIGGER_ATTR, '1');

  positionMenu(menu, trigger);

  // Outside-click handler is capture-phase so it fires before any inner
  // delegated handler. We exclude the trigger itself so clicking the same
  // ⋯ a second time toggles the menu shut (handled at the trigger
  // binding site, not here).
  onDocMousedown = (ev) => {
    if (!activeMenu) return;
    if (activeMenu.contains(ev.target)) return;
    closeOverflowMenu();
  };
  document.addEventListener('mousedown', onDocMousedown, true);

  onDocKeydown = (ev) => {
    if (!activeMenu) return;
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      closeOverflowMenu();
    }
  };
  document.addEventListener('keydown', onDocKeydown);

  onWindowResize = () => closeOverflowMenu();
  window.addEventListener('resize', onWindowResize);
  onWindowScroll = () => repositionActive();
  window.addEventListener('scroll', onWindowScroll, true);

  // Click on a menu item: close, then hand back to consumer.
  menu.addEventListener('click', (ev) => {
    const item = ev.target.closest('[data-overflow-action]');
    if (!item) return;
    ev.stopPropagation();
    const actionId = item.dataset.overflowAction;
    closeOverflowMenu();
    if (typeof onAction === 'function') {
      try {
        onAction(actionId, trigger);
      } catch (err) {
        console.error('[overflowMenu] onAction threw:', err);
      }
    }
  });
}

/**
 * Wire up all triggers matching `triggerSelector` inside `rootEl` to
 * open an overflow menu when clicked. Call this once per page mount;
 * the page should set a flag (rootEl.dataset.<name>OverflowBound = '1')
 * to avoid double-binding on subsequent navigations.
 *
 * @param {object} opts
 * @param {HTMLElement} opts.rootEl  The element containing triggers
 *   (typically #page-container). Triggers are found via event delegation
 *   so dynamically-rendered rows automatically work after re-renders.
 * @param {string} opts.triggerSelector  CSS selector matching trigger
 *   buttons. Each click resolves the *closest* match, so different rows
 *   can each carry a trigger with the same selector.
 * @param {HTMLElement} opts.container  Where the floating menu is mounted;
 *   MUST be the same element that owns the delegated action handler
 *   (usually the same as rootEl). Required.
 * @param {Array<{id:string,label:string,danger?:boolean}>} opts.items
 * @param {(actionId:string, triggerEl:HTMLElement) => void} [opts.onAction]
 *   Invoked after the menu closes. May be async; thrown errors are logged.
 */
export function mountOverflowTrigger(opts) {
  const {
    rootEl,
    triggerSelector,
    container,
    items,
    onAction,
  } = opts || {};

  if (!rootEl) return;
  if (!container) {
    console.warn('[overflowMenu] mountOverflowTrigger called without container; using document.body. Clicks will NOT bubble to delegated handlers.');
  }
  if (!triggerSelector) {
    console.warn('[overflowMenu] mountOverflowTrigger called without triggerSelector.');
    return;
  }
  if (!Array.isArray(items) || items.length === 0) return;

  rootEl.addEventListener('click', (e) => {
    const trigger = e.target.closest(triggerSelector);
    if (!trigger || !rootEl.contains(trigger)) return;
    e.stopPropagation();
    e.preventDefault();
    // Toggle: clicking the same trigger that owns the currently-open menu
    // closes it without opening again.
    if (activeMenu && activeTrigger === trigger) {
      closeOverflowMenu();
      return;
    }
    // Different trigger (or none active): close any stale menu first, then
    // open under the new trigger.
    if (activeMenu) closeOverflowMenu();
    openMenuFor(trigger, container || document.body, items, onAction);
  });
}

function escapeText(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(s) {
  return escapeText(s).replace(/"/g, '&quot;');
}
