// js/components/layout.js - Layout, header, and bottom navigation

import { t } from '../i18n.js';

// Labels are semantic i18n keys resolved at render time, so a language
// switch re-renders the navigation correctly.
export const NAV_TABS = [
  { key: 'dataList', path: 'dataList', labelKey: 'nav.data',     icon: '\u{1F4DA}' }, // books
  { key: 'settings', path: 'settings', labelKey: 'nav.settings', icon: '\u{2699}'  }, // gear
];

/**
 * Inline SVG gear icon used for the header settings button. A stroked
 * line-art style instead of the heavier emoji gear so it blends with the
 * Morandi palette.
 */
export const SETTINGS_GEAR_SVG = `
  <svg class="header-gear-icon" viewBox="0 0 24 24" width="20" height="20" fill="none"
       stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3.2"></circle>
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1A2 2 0 1 1 4.3 17l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1A2 2 0 1 1 7 4.3l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1A2 2 0 1 1 19.7 7l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"></path>
  </svg>
`;

/**
 * Render the gear button that opens the Settings page.
 */
export function renderSettingsButton() {
  return `
    <button class="header-gear-btn" data-action="open-settings" type="button" aria-label="${t('nav.openSettings')}">
      ${SETTINGS_GEAR_SVG}
    </button>
  `;
}

/**
 * Determine if a given route is a "root" tab (i.e. the bottom nav should be visible).
 */
export function isRootRoute(route) {
  return NAV_TABS.some((t) => t.path === route);
}

/**
 * Render the page header. Sub-pages (like detail / create) can call this with
 * custom title + back handler.
 *
 * @param {object}  opts
 * @param {string}  [opts.title]       header title text (defaults to "DataLoom")
 * @param {boolean} [opts.showBack]    whether to render a back button
 * @param {string}  [opts.backRoute]   route to navigate to when back is clicked
 * @param {function}[opts.onBack]      optional override for back click handler
 * @param {string}  [opts.rightHtml]   arbitrary HTML for the right side
 */
export function renderHeader({ title = 'DataLoom', showBack = false, backRoute = 'dataList', onBack = null, rightHtml = '', showSettings = false } = {}) {
  // Build the right side: explicit HTML wins, otherwise render the gear button
  // (if requested) or a spacer that keeps the title centered.
  let rightSide;
  if (rightHtml) {
    rightSide = rightHtml;
  } else if (showSettings) {
    rightSide = renderSettingsButton();
  } else {
    rightSide = '<span class="header-spacer"></span>';
  }

  return `
    <header class="app-header">
      <div class="app-header-inner">
        ${showBack
          ? `<button class="header-back-btn" data-action="back" data-route="${backRoute}" aria-label="${t('nav.back')}">
               <span class="header-back-icon" aria-hidden="true">&#8592;</span>
             </button>`
          : `<span class="header-spacer"></span>`
        }
        <h1 class="app-title">${escapeHtml(title)}</h1>
        ${rightSide}
      </div>
    </header>
  `;
}

/**
 * Mount the static header. Returns a reference to the header element so callers
 * can later swap its content (for sub-pages).
 */
export function mountHeader(opts = {}) {
  // Header is rendered server-style; for now we replace the static header in index.html.
  const headerSlot = document.getElementById('header-slot');
  if (!headerSlot) return null;
  headerSlot.innerHTML = renderHeader(opts);
  bindHeaderEvents(headerSlot, opts);
  return headerSlot;
}

/**
 * Re-render the header in place (used when navigating between pages).
 */
export function updateHeader(opts = {}) {
  const headerSlot = document.getElementById('header-slot');
  if (!headerSlot) return;
  headerSlot.innerHTML = renderHeader(opts);
  bindHeaderEvents(headerSlot, opts);
}

function bindHeaderEvents(headerSlot, opts) {
  const backBtn = headerSlot.querySelector('[data-action="back"]');
  if (backBtn && opts.onBack) {
    backBtn.addEventListener('click', (e) => {
      e.preventDefault();
      opts.onBack(backBtn.dataset.route);
    });
  }

  const settingsBtn = headerSlot.querySelector('[data-action="open-settings"]');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      if (window.DataLoom && typeof window.DataLoom.navigateTo === 'function') {
        window.DataLoom.navigateTo('settings');
      }
    });
  }
}

/**
 * HTML escape helper.
 */
export function escapeHtml(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
