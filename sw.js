// ===== NEBULA SERVICE WORKER (sw.js) =====
// v8 — Same behaviour as v7 (Supabase never intercepted, ?key= untouched,
//      path-only shell cache key, offline fallback) with two speed fixes:
//
//   1. NAVIGATION (the HTML page) is now "stale-while-revalidate":
//      the cached app shell is served INSTANTLY, and a fresh copy is
//      downloaded in the background for the next launch.
//      Before: every launch waited for the network before showing anything.
//      The background fetch uses cache:'no-cache' so GitHub Pages' 10-minute
//      HTTP cache can never hand back an old index.html.
//
//   2. CDN files (Chart.js, Font Awesome, fonts, Supabase lib, confetti)
//      are now pure CACHE-FIRST. Before: every launch re-downloaded all of
//      them in the background, competing with the app for network and CPU.
//      To refresh them, bump CACHE_NAME below.
//
// HOW UPDATES REACH USERS: after you push a new index.html, the first
// launch shows the previous version while the new one downloads; the next
// launch shows the new version.

var CACHE_NAME = 'nebula-v14-cache';

// Critical shell — must succeed for SW to install (kept tiny on purpose)
var SHELL_ASSETS = [
  './',
  './index.html'
];

// CDN assets — cached lazily in the background so install is never blocked
var CDN_ASSETS = [
  'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=Tajawal:wght@400;500;700;800&family=Cairo:wght@400;500;600;700;800&display=swap',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.0/css/all.min.css',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js',
  'https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/dist/confetti.browser.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js'
];

// ── INSTALL ───────────────────────────────────────────────────────────────────
self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function (cache) {
        return cache.addAll(SHELL_ASSETS);
      })
      .then(function () {
        // Warm CDN assets in the background; individual failures are silently ignored
        caches.open(CACHE_NAME).then(function (cache) {
          CDN_ASSETS.forEach(function (url) {
            fetch(url, { mode: 'cors', credentials: 'omit' })
              .then(function (res) {
                if (res && res.ok) { cache.put(url, res); }
              })
              .catch(function () { /* non-critical */ });
          });
        });

        return self.skipWaiting();
      })
  );
});

// ── ACTIVATE ──────────────────────────────────────────────────────────────────
self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (key) { return key !== CACHE_NAME; })
            .map(function (key) { return caches.delete(key); })
        );
      })
      .then(function () {
        return self.clients.claim();
      })
  );
});

// ── HELPER: cache key for navigation (strip query string so we always
//    match the shell regardless of ?key= or ?shortcut= params) ─────────────────
// IMPORTANT: this ONLY affects the key used to read/write the cache.
// The actual network fetch always uses the original, unmodified `request`,
// so the page always sees the real ?key=... in window.location.search.
function navigationCacheKey(request) {
  try {
    var url = new URL(request.url);
    return new Request(url.origin + url.pathname);
  } catch (e) {
    return request;
  }
}

// ── FETCH ─────────────────────────────────────────────────────────────────────
self.addEventListener('fetch', function (event) {
  var request = event.request;

  // Only intercept GET — pass all other methods through unchanged
  if (request.method !== 'GET') return;

  var url = request.url;

  // ── UNCONDITIONAL BYPASS: Supabase API — NEVER intercept, cache, or delay ──
  if (url.indexOf('supabase.co') !== -1) return;

  // ── Strategy A: Navigation (HTML page loads) — Stale-While-Revalidate ────
  // • Cached shell (path-only key) is returned immediately → instant launch.
  // • A fresh copy is fetched in the background with the FULL original URL
  //   (including ?key=...) and stored for the next launch.
  // • cache:'no-cache' = always revalidate with the server (cheap 304 when
  //   unchanged), so GitHub Pages' HTTP cache can't serve a stale index.html.
  // • First ever load (nothing cached) or cache miss → network, with the
  //   cached shell as the offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match(navigationCacheKey(request)).then(function (cached) {
        var network = fetch(request, { cache: 'no-cache' })
          .then(function (res) {
            if (res && res.ok) {
              var clone = res.clone();
              caches.open(CACHE_NAME).then(function (c) {
                c.put(navigationCacheKey(request), clone);
              });
            }
            return res;
          });

        if (cached) {
          // Keep the worker alive until the background refresh finishes
          event.waitUntil(network.catch(function () { /* offline: keep cached */ }));
          return cached;
        }

        return network.catch(function () {
          return caches.match('./index.html');
        });
      })
    );
    return;
  }

  // ── Strategy B: CDN / static assets — Cache-First (no re-download) ───────
  var isCDN = (
    url.indexOf('fonts.googleapis.com') !== -1 ||
    url.indexOf('fonts.gstatic.com') !== -1 ||
    url.indexOf('cdnjs.cloudflare.com') !== -1 ||
    url.indexOf('cdn.jsdelivr.net') !== -1
  );

  if (isCDN) {
    event.respondWith(
      caches.match(request).then(function (cached) {
        if (cached) return cached;
        return fetch(request, { mode: 'cors', credentials: 'omit' })
          .then(function (res) {
            if (res && res.ok) {
              var clone = res.clone();
              caches.open(CACHE_NAME).then(function (c) { c.put(request, clone); });
            }
            return res;
          });
      })
    );
    return;
  }

  // ── Strategy C: All other requests — Network-First with cache fallback ────
  event.respondWith(
    fetch(request)
      .then(function (res) {
        if (res && res.ok) {
          var clone = res.clone();
          caches.open(CACHE_NAME).then(function (c) { c.put(request, clone); });
        }
        return res;
      })
      .catch(function () {
        return caches.match(request);
      })
  );
});
