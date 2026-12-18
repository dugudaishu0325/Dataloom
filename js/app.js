// js/app.js - Main application: router, bootstrap, page registration

import {
  mountHeader,
  updateHeader,
} from './components/layout.js';

import { initDB, seedSampleData, purgeExpiredTrashBatches } from './services/db.js';
import { initLanguage } from './services/settings.js';
import { t } from './i18n.js';

/* ============================================================
   Page Registry
   ============================================================
   Each page module is dynamically imported on demand.
   Each module should default-export an object:
     {
       render(ctx) -> string | Promise<string>   // returns HTML
       mount(ctx)                             // optional, called after render
       title -> string                         // optional, document title
       header -> { ... }                       // optional, header opts
     }
   Or it can default-export a function that returns that object.
*/

const routeRegistry = new Map();

/**
 * Register a route.
 */
export function registerRoute(path, loader) {
  routeRegistry.set(path, loader);
}

/**
 * Look up the page module loader for a path.
 */
function getRouteLoader(path) {
  return routeRegistry.get(path) || routeRegistry.get('notFound');
}

/* ============================================================
   Router state
   ============================================================ */

const router = {
  current: 'dataList',
  previous: null,
  params: {},
  // History stack of route keys (for back-button support).
  history: ['dataList'],
};

function pushHistory(path) {
  router.history.push(path);
}

function popHistory() {
  if (router.history.length > 1) {
    router.history.pop();
  }
  return router.history[router.history.length - 1];
}

/* ============================================================
   Navigation
   ============================================================ */

/**
 * Navigate to a route. Supports params via the second argument.
 *
 * @param {string} path
 * @param {object} [opts]
 * @param {object} [opts.params]   route params (e.g. { id })
 * @param {boolean}[opts.replace]  replace current history entry instead of push
 * @param {(ctx:{path:string,params:object,pageModule:object}) => void|Promise<void>} [opts.afterMount]
 *        Hook invoked after the destination page has finished rendering
 *        AND its mount() has run. Lets callers deliver extra setup
 *        (e.g. a target folder id) once the destination is fully built.
 */
export async function navigateTo(path, opts = {}) {
  const loader = getRouteLoader(path);
  if (!loader) {
    console.warn(`[router] no route registered for "${path}"`);
    return;
  }

  router.previous = router.current;
  router.current = path;
  router.params = opts.params || {};

  // Update browser history without page reload (best-effort).
  try {
    if (opts.replace) {
      history.replaceState({ path, params: router.params }, '', `#${path}`);
    } else {
      history.pushState({ path, params: router.params }, '', `#${path}`);
    }
  } catch (_) {
    /* file:// can throw on history APIs; safe to ignore */
  }

  // We need to know if the page provides header config; load it first.
  let pageModule;
  try {
    pageModule = await loader();
  } catch (err) {
    console.error(`[router] failed to load module for "${path}":`, err);
    pageModule = renderErrorModule(path, err);
  }

  // Render header
  const headerOpts = resolveHeader(pageModule, router.params);
  updateHeader({
    title: headerOpts.title || t('app.brand'),
    showBack: !!headerOpts.showBack,
    backRoute: headerOpts.backRoute || 'dataList',
    onBack: () => goBack(),
    rightHtml: headerOpts.rightHtml || '',
    // Only show the settings gear on the data list (the entry point to Settings).
    showSettings: path === 'dataList',
  });

  // Clear the folder ambient tint whenever we leave the data list. The
  // data-list page re-applies its own tint in mount()/refreshListInPlace,
  // so this only kicks in when navigating to any other page (detail,
  // settings, create). Without this the body variable would leak into
  // pages that have no folder context, tinting their backgrounds.
  if (path !== 'dataList') {
    if (document.body) document.body.style.removeProperty('--app-ambient');
  }

  // Render main page content
  const container = document.getElementById('page-container');
  if (container) {
    try {
      const html = await pageModule.render(router.params);
      container.innerHTML = html;
    } catch (err) {
      console.error(`[router] render() failed for "${path}":`, err);
      container.innerHTML = `<section class="card"><p class="page-error-text">${escapeText(t('app.failedToRender'))}</p></section>`;
    }

    // Run optional mount() to attach event listeners, etc.
    if (typeof pageModule.mount === 'function') {
      try {
        await pageModule.mount(router.params);
      } catch (err) {
        console.error(`[router] mount() failed for "${path}":`, err);
      }
    }
  }

  // Document title
  const pageTitle = resolveTitle(pageModule);
  document.title = pageTitle ? t('app.pageTitle', { title: pageTitle }) : t('app.brand');

  // Track history for in-app back button
  if (!opts.replace && router.history[router.history.length - 1] !== path) {
    pushHistory(path);
  }

  // Post-mount hook. Lets callers deliver extra state (e.g. a folder id)
  // AFTER the destination page has rebuilt itself — avoids polluting the
  // router.params schema or inventing transient globals.
  if (typeof opts.afterMount === 'function') {
    try {
      await opts.afterMount({ path, params: router.params, pageModule });
    } catch (err) {
      console.error('[router] afterMount hook failed:', err);
    }
  }
}

/* ============================================================
   Localized page metadata
   ============================================================
   Page modules export language-neutral descriptors instead of finished
   English strings, so a language switch re-renders correctly:
     titleKey / headerKey : semantic i18n keys (preferred)
     title / header       : legacy literal or function (still supported)
*/

function resolveTitle(pageModule) {
  if (pageModule.titleKey) return t(pageModule.titleKey);
  return typeof pageModule.title === 'function' ? pageModule.title() : (pageModule.title || '');
}

function resolveHeader(pageModule, params) {
  const raw = typeof pageModule.header === 'function'
    ? pageModule.header(params)
    : (pageModule.header || {});
  // headerKey is resolved on every navigation, so the title follows the
  // active language even though the module itself was imported once.
  let header = pageModule.headerKey
    ? { ...raw, title: t(pageModule.headerKey) }
    : { ...raw };
  if (pageModule.headerExtra) header = { ...header, ...pageModule.headerExtra };
  return header;
}

/**
 * Re-render the header and document title for the current route in the
 * active language. Called by the language switch without touching page state.
 */
export async function refreshChrome() {
  const loader = getRouteLoader(router.current);
  if (!loader) return;
  const pageModule = await loader();
  const headerOpts = resolveHeader(pageModule, router.params);
  updateHeader({
    title: headerOpts.title || t('app.brand'),
    showBack: !!headerOpts.showBack,
    backRoute: headerOpts.backRoute || 'dataList',
    onBack: () => goBack(),
    rightHtml: headerOpts.rightHtml || '',
    showSettings: router.current === 'dataList',
  });
  const pageTitle = resolveTitle(pageModule);
  document.title = pageTitle ? t('app.pageTitle', { title: pageTitle }) : t('app.brand');
}

/**
 * Re-render the current route in place after a language change. `opts.replace`
 * keeps the history entry unchanged; `opts.preserveScroll` restores the window
 * scroll offset afterwards. Callers that own page state (e.g. the data list's
 * search/filter) snapshot it themselves before calling.
 */
export async function rerenderCurrent(opts = {}) {
  const scrollY = opts.preserveScroll ? window.scrollY : 0;
  await navigateTo(router.current, { replace: true, params: router.params });
  if (opts.preserveScroll) {
    try { window.scrollTo(0, scrollY); } catch (_) { /* no-op */ }
  }
}

function goBack() {
  popHistory();
  const prev = router.history[router.history.length - 1];
  navigateTo(prev, { replace: true });
}

/* ============================================================
   Default fallback module (used when a route fails to load)
   ============================================================ */
function renderErrorModule(path, err) {
  return {
    titleKey: 'app.routeErrorTitle',
    headerKey: 'app.routeErrorTitle',
    header: { showBack: true },
    render() {
      return `
        <section class="card page-error">
          <h2 class="page-error-title">${escapeText(t('app.somethingWentWrong'))}</h2>
          <p class="page-error-message">${escapeText(t('app.couldNotLoadPage', { path }))}</p>
          <pre class="page-error-detail">${escapeText((err && err.message) || err)}</pre>
        </section>
      `;
    },
  };
}

/** Minimal HTML escape for router-level fallback markup. */
function escapeText(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ============================================================
   Route registration
   ============================================================ */

// Placeholder pages — these will be replaced as later steps complete.
registerRoute('dataList', async () => (await import('./pages/dataList.js')).default);
registerRoute('settings', async () => (await import('./pages/settings.js')).default);

// Sub-pages (used by dataList / dataDetail etc. as we build them out)
registerRoute('dataDetail', async () => (await import('./pages/dataDetail.js')).default);
registerRoute('dataCreate', async () => (await import('./pages/dataCreate.js')).default);

/* ============================================================
   Bootstrap
   ============================================================ */

async function bootstrap() {
  // 0. Resolve the interface language before anything renders. Saved
  // preference wins; first run follows the browser language.
  try {
    await initLanguage();
  } catch (err) {
    console.warn('[bootstrap] language init failed:', err);
  }

  // 1. Initialize database and seed sample data on first run.
  try {
    await initDB();
    await seedSampleData(); // no-op if data already exists
  } catch (err) {
    console.warn('[bootstrap] DB init/seed failed:', err);
  }

  // 1b. Auto-purge batches that have been in the trash longer than
  // TRASH_EXPIRY_DAYS_VALUE. Failures here must not block app boot;
  // the banner in Settings → Recycle Bin is purely informational.
  try {
    const summary = await purgeExpiredTrashBatches();
    if (summary.purgedBatchIds.length > 0) {
      window.__trashPurgeNotice = {
        when: Date.now(),
        batches: summary.purgedBatchIds.length,
        conversations: summary.purgedConversations,
        folders: summary.purgedFolders,
      };
    }
  } catch (err) {
    console.warn('[bootstrap] trash auto-purge failed:', err);
  }

  // 2. Mount static layout
  mountHeader({ title: t('app.brand'), showBack: false });

  // 3. Handle browser back/forward
  window.addEventListener('popstate', (e) => {
    const target = e.state && e.state.path ? e.state.path : 'dataList';
    navigateTo(target, { replace: true });
  });

  // 4. Initial route
  const initialPath = (location.hash || '').replace(/^#/, '') || 'dataList';
  await navigateTo(initialPath);

  // 5. Register Service Worker
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    // bootstrap() is async, so by the time we get here the window `load`
    // event may already have fired — in that case a `load` listener would
    // never run and the SW would silently never register. Register now if
    // the document is already complete, otherwise wait for `load`.
    const registerSW = () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        /* ignore; PWA features are optional in dev */
      });
    };
    if (document.readyState === 'complete') {
      registerSW();
    } else {
      window.addEventListener('load', registerSW, { once: true });
    }
  }
}

// Expose a tiny global so other modules (e.g. inline event handlers in Step 4+)
// can call `navigateTo('dataDetail', { params: { id } })` without imports.
window.DataLoom = {
  navigateTo,
  registerRoute,
  getCurrentRoute: () => router.current,
  getCurrentParams: () => router.params,
  refreshChrome,
  rerenderCurrent,
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
