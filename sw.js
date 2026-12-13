/* Notes service worker.
 *
 * The shell and pages are network-first: a deploy is picked up on the next load,
 * and the cache is only an offline fallback. Hashed /assets/* files are
 * immutable (see _headers) so they are cache-first, which is safe because a new
 * deploy names them differently.
 *
 * A new worker takes over immediately (skipWaiting + clients.claim) and tells the
 * open pages, which show a small update prompt or reload once.
 */
const VERSION = 'notes-v3';
const SHELL = '/notes-shell-' + VERSION;
const PAGES = '/notes-pages-' + VERSION;
const SHELL_FILES = ['/', '/manifest.webmanifest', '/pwa-192.png', '/pwa-512.png', '/pwa-maskable-192.png', '/pwa-maskable-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(SHELL_FILES.map(async (url) => {
      try { const res = await fetch(url, { cache: 'reload' }); if (res && res.ok) await cache.put(url, res); } catch {}
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, PAGES]);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
    const windows = await self.clients.matchAll({ type: 'window' });
    windows.forEach((client) => client.postMessage({ type: 'notes:activated', version: VERSION }));
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'notes:skip-waiting') self.skipWaiting();
});

const offlinePage = () => new Response(
  '<!doctype html><meta charset="utf-8"><title>Notes</title><body style="background:#070707;color:#fff;font-family:system-ui;padding:24px">مفيش اتصال بالإنترنت.</body>',
  { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 200 },
);

// A page navigation and every non-hashed file: network first, cache as fallback.
async function networkFirst(req, cacheName) {
  try {
    const fresh = await fetch(req, { cache: 'no-store' });
    if (fresh && fresh.ok) {
      const cache = await caches.open(cacheName);
      cache.put(req, fresh.clone()).catch(() => {});
    }
    return fresh;
  } catch {
    const cached = (await caches.match(req)) || (await caches.match('/'));
    return cached || offlinePage();
  }
}

// Hashed assets never change under the same URL, so the cache can answer first.
async function cacheFirst(req) {
  const cached = await caches.match(req);
  if (cached) return cached;
  const fresh = await fetch(req);
  if (fresh && fresh.ok) {
    const cache = await caches.open(SHELL);
    cache.put(req, fresh.clone()).catch(() => {});
  }
  return fresh;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req, PAGES));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(req));
    return;
  }

  // Everything else we serve (manifest, icons, poster data) is network-first too,
  // so an icon or data change ships with the next load.
  if (/\.(json|webmanifest|png|jpg|jpeg|webp|svg|ico|woff2?|css)$/i.test(url.pathname)) {
    event.respondWith(networkFirst(req, SHELL));
  }
});
