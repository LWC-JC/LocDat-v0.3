// ===== LocDat service worker =====
// v0.5.6: added screens4.js, backup.js, logo.png and the app icons to the precache.
// screens4.js contains screenProjectHub — the main navigation hub — so its absence
// from the precache meant an interrupted first load could leave the app unusable offline.
const CACHE_VERSION = 'locdat-v066';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './config.js',
  './app.js',
  './screens.js',
  './screens2.js',
  './screens3.js',
  './screens4.js',
  './backup.js',
  './borelog.js',
  './coc.js',
  './purge.js',
  './records.js',
  './jspdf.umd.min.js',
  './manifest.json',
  './logo.png',
  './icon-192.png',
  './icon-512.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
  'https://cdnjs.cloudflare.com/ajax/libs/proj4js/2.11.0/proj4.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'
];

self.addEventListener('install', (event) => {
  // All or nothing. If any file fails to download the install fails, the previous
  // version keeps working offline, and the browser retries on the next visit.
  // cache:'reload' avoids picking up stale copies from the browser's HTTP cache.
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(CORE_ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Don't cache map tiles — they're not in core assets and require network anyway
  if (url.hostname.includes('arcgisonline.com')) return;
  // The password file must always come from the network. Caching it kept a copy of the
  // password on the device and meant a changed password was never picked up.
  if (url.hostname === 'gist.githubusercontent.com') return;
  // Never intercept authentication endpoints. Required before moving behind
  // Entra ID / Cloudflare Access, otherwise a login page can be cached in place
  // of the app and no reload will fix it.
  if (url.pathname.startsWith('/.auth/')) return;

  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request).then((resp) => {
      const cacheable =
        event.request.method === 'GET' &&
        resp.status === 200 &&
        !resp.redirected &&                        // not an auth bounce
        (resp.type === 'basic' || resp.type === 'cors') &&
        event.request.url.startsWith('http');
      if (cacheable) {
        const clone = resp.clone();
        caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, clone)).catch(() => {});
      }
      return resp;
    }).catch((err) => {
      if (event.request.mode === 'navigate') return caches.match('./index.html');
      throw err;
    }))
  );
});
