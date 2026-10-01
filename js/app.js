// js/app.js - Main application: router, bootstrap, page registration

import {
  mountBottomNav,
  setActiveTab,
  bindNavigation,
  mountHeader,
  updateHeader,
  setBottomNavVisible,
  isRootRoute,
  NAV_TABS,
} from './components/layout.js';

import { initDB, seedSampleData, purgeExpiredTrashBatches } from './services/db.js';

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
 *        AND its mount() has run. Used by dragSession to push a folder id
 *        onto dataList without going through the normal route-change
 *        click pipeline.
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

  // Header
  const isRoot = isRootRoute(path);
  const navTabKey = isRoot ? path : (router.previous && isRootRoute(router.previous) ? router.previous : 'dataList');

  // We need to know if the page provides header config; load it first.
  let pageModule;
  try {
    pageModule = await loader();
  } catch (err) {
    console.error(`[router] failed to load module for "${path}":`, err);
    pageModule = renderErrorModule(path, err);
  }

  // Render header
  const headerOpts = typeof pageModule.header === 'function'
    ? pageModule.header(router.params)
    : (pageModule.header || {});
  updateHeader({
    title: headerOpts.title || 'DataLoom',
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

  // Bottom nav visibility
  if (isRoot) {
    setBottomNavVisible(true);
    setActiveTab(navTabKey);
  } else {
    setBottomNavVisible(false);
  }

  // Render main page content
  const container = document.getElementById('page-container');
  if (container) {
    try {
      const html = await pageModule.render(router.params);
      container.innerHTML = html;
    } catch (err) {
      console.error(`[router] render() failed for "${path}":`, err);
      container.innerHTML = `<section class="card"><p style="color:var(--color-danger);">Failed to render this page.</p></section>`;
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
  if (pageModule.title) {
    document.title = `${pageModule.title} - DataLoom`;
  } else {
    document.title = 'DataLoom';
  }

  // Track history for in-app back button
  if (!opts.replace && router.history[router.history.length - 1] !== path) {
    pushHistory(path);
  }

  // Post-mount hook. dragSession uses this to deliver a drill-target
  // folder id AFTER dataList has rebuilt itself — avoids polluting the
  // router.params schema or inventing transient globals.
  if (typeof opts.afterMount === 'function') {
    try {
      await opts.afterMount({ path, params: router.params, pageModule });
    } catch (err) {
      console.error('[router] afterMount hook failed:', err);
    }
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
    title: 'Error',
    header: { title: 'Error', showBack: true },
    render() {
      return `
        <section class="card">
          <h2 style="margin-bottom: 12px;">Something went wrong</h2>
          <p style="color: var(--color-text-secondary);">Could not load page "${path}".</p>
          <pre style="margin-top: 12px; font-size: 12px; color: var(--color-text-tertiary); white-space: pre-wrap;">${(err && err.message) || err}</pre>
        </section>
      `;
    },
  };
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
  mountHeader({ title: 'DataLoom', showBack: false });
  mountBottomNav('dataList');
  bindNavigation((tabKey) => {
    navigateTo(tabKey);
  });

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
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        /* ignore; PWA features are optional in dev */
      });
    });
  }
}

// Expose a tiny global so other modules (e.g. inline event handlers in Step 4+)
// can call `navigateTo('dataDetail', { params: { id } })` without imports.
window.DataLoom = {
  navigateTo,
  registerRoute,
  getCurrentRoute: () => router.current,
  getCurrentParams: () => router.params,
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
