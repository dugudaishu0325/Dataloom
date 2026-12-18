// DataLoom Service Worker
//
// CACHE_VERSION is bumped whenever the cached file set changes (or just on
// every release). Bumping it triggers install -> activate which purges the
// old cache name from the user's browser automatically, so they always get
// the freshest source files without having to clear site data by hand.
//
// Bump this whenever you change CACHE_FILES, or whenever you've made source
// changes you want to push out to existing users immediately.
const CACHE_VERSION = '2026-12-18-1';
const CACHE_NAME = `dataloom-cache-${CACHE_VERSION}`;
const CACHE_FILES = [
  './',
  './index.html',
  './manifest.json',
  './css/variables.css',
  './css/base.css',
  './css/components.css',
  './css/pages/dataList.css',
  './css/pages/detail.css',
  './css/pages/create.css',
  './css/pages/settings.css',
  './css/features/filter.css',
  './css/features/export-dialog.css',
  './css/features/api-selector.css',
  './css/features/api-detail-dialog.css',
  './css/features/ai-assist.css',
  './css/features/ai-chat-panel.css',
  './css/features/detail-ai-assistant.css',
  './css/features/detail-merge-split.css',
  './css/features/folder-card.css',
  './css/features/folder-selector.css',
  './css/features/folder-picker.css',
  './css/features/folder-tree.css',
  './css/features/fab.css',
  './css/lock.css',
  './css/pin.css',
  './css/features/card-corner.css',
  './css/edit-fab.css',
  './js/app.js',
  './js/i18n.js',
  './js/locales/en.js',
  './js/locales/zh-CN.js',
  './js/locales/zh-TW.js',
  './js/services/db.js',
  './js/services/settings.js',
  './js/services/api.js',
  './js/services/export.js',
  './js/services/backup.js',
  './js/services/contextLimits.js',
  './js/services/palette.js',
  './js/services/tokenEstimate.js',
  './js/services/aiStructurer.js',
  './js/services/aiReviser.js',
  './js/services/aiChat.js',
  './js/pages/dataList.js',
  './js/pages/dataList/state.js',
  './js/pages/dataList/loaders.js',
  './js/pages/dataList/render.js',
  './js/pages/dataList/selection.js',
  './js/pages/dataList/batchActions.js',
  './js/pages/dataList/events.js',
  './js/pages/dataList/dragSort.js',
  './js/pages/dataList/dragSortMath.js',
  './js/pages/dataDetail.js',
  './js/pages/dataDetail/aiAssistant.js',
  './js/pages/dataDetail/mergeDialog.js',
  './js/pages/dataDetail/splitDialog.js',
  './js/pages/dataDetail/mergeSplitUtils.js',
  './js/pages/dataCreate.js',
  './js/pages/dataCreate/state.js',
  './js/pages/dataCreate/aiAssist.js',
  './js/pages/dataCreate/manualMode.js',
  './js/pages/dataCreate/import/state.js',
  './js/pages/dataCreate/import/parse.js',
  './js/pages/dataCreate/import/inputView.js',
  './js/pages/dataCreate/import/previewView.js',
  './js/pages/dataCreate/import/progressView.js',
  './js/pages/dataCreate/import/importer.js',
  './js/pages/settings.js',
  './js/pages/settings/state.js',
  './js/pages/settings/apis.js',
  './js/pages/settings/tags.js',
  './js/pages/settings/trash.js',
  './js/pages/settings/data.js',
  './js/components/layout.js',
  './js/components/filter.js',
  './js/components/dialog.js',
  './js/components/tagBadge.js',
  './js/components/tagSelector.js',
  './js/components/starRating.js',
  './js/components/turnCard.js',
  './js/components/turnUtils.js',
  './js/components/expandEditor.js',
  './js/components/aiChatPanel.js',
  './js/components/aiIcon.js',
  './js/components/segmentEditor.js',
  './js/components/exportDialog.js',
  './js/components/overflowMenu.js',
  './js/components/editFab.js',
  './js/components/lockBadge.js',
  './js/components/pinBadge.js',
  './js/components/cornerBadges.js',
  './js/components/folderSelector.js',
  './js/components/folderDialog.js',
  './js/components/apiSelector.js',
  './js/components/apiDetailDialog.js',
  './js/components/apiContextBadge.js',
  './js/components/contextLimitsCard.js',
  './assets/icons/icon-192.svg',
  './assets/icons/icon-512.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png'
];

// Install: cache all shell files
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(CACHE_FILES).catch((err) => {
        console.warn('[SW] Some files failed to cache:', err);
      });
    })
  );
  self.skipWaiting();
});

// Activate: clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      );
    })
  );
  self.clients.claim();
});

// Fetch: cache-first strategy
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        // Cache new resources on the fly
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, clone);
          });
        }
        return response;
      }).catch(() => {
        // Offline fallback
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
      });
    })
  );
});
