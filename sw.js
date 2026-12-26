/* Out of Time Cinema service worker.
 *
 * A deploy has to land on the next open. Every navigation is network-first, and
 * the shell is fetched with a cache-busting parameter so a CDN copy of the
 * previous build cannot answer with the old bundle names. The shell is only
 * handed to the page once the code it names is actually there: a shell whose
 * bundle is missing is never served, because that page can only sit on the boot
 * loader forever.
 *
 * Hashed /assets/* files are immutable (see _headers), so they are cache-first,
 * which is safe because a new deploy names them differently.
 *
 * A new worker takes over immediately (skipWaiting + clients.claim) and tells the
 * open pages, which show a small update prompt or reload once.
 */
// Replaced at build time by scripts/sw-version.mjs with a hash of the built
// shell. It used to be hand-set, and it was forgotten from cat18 to cat23: the
// worker never changed, so a returning client never rotated its cache and kept
// serving the old pages. A content-derived name cannot be forgotten.
const VERSION = 'notes-c0113ffe2d';
const SHELL = '/notes-shell-' + VERSION;
/* The shell cache is keyed by the build it belongs to, not by the worker's
 * version: a shell from one build could otherwise be served to a page that then
 * ran an older bundle, which is how a returning visitor got an empty home page
 * with no request for the catalogue at all. A new build gets a new cache, and the
 * old one is deleted the moment the new one is stored. */
const PAGES_PREFIX = '/notes-pages-' + VERSION;
const BUILD_META = '__build';
let PAGES = PAGES_PREFIX + ':boot';
const SHELL_FILES = ['/', '/manifest.webmanifest', '/favicon-16.png?v=8', '/favicon-32.png?v=8', '/favicon-64.png?v=8', '/apple-touch-icon.png?v=8', '/official-avatar.png', '/official-cover.png', '/pwa-192.png?v=8', '/pwa-512.png?v=8', '/pwa-maskable-192.png?v=8', '/pwa-maskable-512.png?v=8'];

/** The code and styles the page needs to boot, as named by the HTML itself. */
const assetRefs = (html) => [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];

/**
 * Which of these files cannot run the page: neither cached nor on the server.
 * With fetchMissing, the server is asked whether it has the file with a HEAD
 * request, not a GET: the answer only has to say the file exists, and the page
 * downloads it itself a moment later. Downloading it here would hold the HTML
 * response back behind the whole bundle on the first load after a deploy.
 */
async function unavailable(refs, { fetchMissing = true } = {}) {
  const bad = [];
  await Promise.all(refs.map(async (url) => {
    if (await caches.match(url, { ignoreVary: true })) return;
    if (!fetchMissing) { bad.push(url); return; }
    try {
      const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (res && res.ok) return;
    } catch { /* offline or blocked: treat it as missing */ }
    bad.push(url);
  }));
  return bad;
}

/** The newest cached shell that can actually run, or null. */
function buildRef(html) {
  const refs = assetRefs(html);
  const js = refs.find((u) => /\/index-[^/]+\.js$/.test(u));
  return js ? js.split('/').pop() : '';
}

/** Point the shell cache at the build this HTML belongs to. */
async function rememberBuild(html) {
  const ref = buildRef(html);
  if (!ref) return;
  const name = PAGES_PREFIX + ':' + ref;
  if (name === PAGES) return;
  PAGES = name;
  try {
    const shell = await caches.open(SHELL);
    await shell.put(BUILD_META, new Response(ref));
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(PAGES_PREFIX) && n !== PAGES).map((n) => caches.delete(n)));
  } catch { /* a cache we cannot tidy is not fatal */ }
}

/** After a worker restart, carry on with the build we last saw. */
async function restoreBuild() {
  try {
    const shell = await caches.open(SHELL);
    const hit = await shell.match(BUILD_META);
    if (hit) PAGES = PAGES_PREFIX + ':' + (await hit.text());
  } catch { /* stay on the boot cache */ }
}

async function cachedShell() {
  for (const name of [PAGES, SHELL]) {
    try {
      const cache = await caches.open(name);
      const hit = await cache.match('/');
      if (!hit) continue;
      const html = await hit.clone().text();
      if (!(await unavailable(assetRefs(html), { fetchMissing: false })).length) return hit;
    } catch { /* try the next cache */ }
  }
  return null;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(SHELL_FILES.map(async (url) => {
      try { const res = await fetch(url, { cache: 'reload' }); if (res && res.ok) await cache.put(url, res); } catch {}
    }));
    // The first visit is not controlled by this worker, so its script and
    // stylesheet never pass through the fetch handler and were never cached.
    // Offline then served the cached page with no code to run it: the boot
    // placeholder sat there forever. Read the page we just cached, take the
    // build's own asset URLs out of it and cache those too.
    try {
      const page = await cache.match('/');
      const html = page ? await page.text() : '';
      const found = assetRefs(html);
      const save = async (url) => {
        try {
          if (await cache.match(url)) return;
          const res = await fetch(url, { cache: 'reload' });
          if (res && res.ok) await cache.put(url, res);
        } catch { /* one missing asset must not fail the install */ }
      };
      await Promise.all(found.map(save));
      // Fonts live inside the stylesheet, not the HTML, and an offline page with
      // no font still draws: they are cheap to keep and stop the console noise.
      const fonts = [];
      for (const url of found.filter((u) => u.endsWith('.css'))) {
        try {
          const res = await cache.match(url);
          const text = res ? await res.clone().text() : '';
          fonts.push(...[...text.matchAll(/(\/assets\/[^"')\s]+\.(?:woff2?|ttf|otf|png|svg))/g)].map((m) => m[1]));
        } catch { /* a stylesheet we cannot read is not fatal */ }
      }
      await Promise.all([...new Set(fonts)].map(save));
      // The header logo and the wordmark are PNGs the bundle names, not the page,
      // so the first offline visit drew them as broken images. Keep every brand
      // image the code can draw: PNG, SVG and ICO from the bundle. Posters are
      // .jpg and stay on the runtime path, so this does not pull the catalogue.
      const marks = [];
      for (const url of found.filter((u) => u.endsWith('.js'))) {
        try {
          const res = await cache.match(url);
          const text = res ? await res.clone().text() : '';
          marks.push(...[...text.matchAll(/(\/assets\/[A-Za-z0-9_.-]+\.(?:png|svg|ico))/g)].map((m) => m[1]));
        } catch { /* a bundle we cannot read is not fatal */ }
      }
      await Promise.all([...new Set(marks)].map(save));
      // The catalogue is the one file the home page cannot open without, and it
      // is named inside the bundle rather than in the HTML, so it never passed
      // through this worker on the visit that installed it. That made the next
      // navigation the first one to download it (22 MB raw, about 8 MB gzipped),
      // with the page showing an empty catalogue until it landed.
      //
      // It is copied here from the browser's own cache and never re-fetched: on
      // the visit that installs this worker the page is downloading the same
      // file at the same moment, and asking for it again here would make a
      // first-time visitor pull the whole catalogue twice. only-if-cached
      // answers from what is already there or not at all, so this either copies
      // the copy the page just fetched or leaves it to the runtime path.
      const cats = [];
      for (const url of found.filter((u) => u.endsWith('.js'))) {
        try {
          const res = await cache.match(url);
          const text = res ? await res.clone().text() : '';
          cats.push(...[...text.matchAll(/(\/assets\/films[.A-Za-z0-9_-]+\.json)/g)].map((m) => m[1]));
        } catch { /* a bundle we cannot read is not fatal */ }
      }
      await Promise.all([...new Set(cats)].map(async (url) => {
        // The page is fetching this file at the same moment, so the copy is
        // taken from the browser's cache a few times rather than once: on the
        // first attempt it is usually still in flight. Never a network fetch -
        // that is what would make a first visit download the catalogue twice.
        for (let attempt = 0; attempt < 6; attempt += 1) {
          try {
            if (await cache.match(url)) return;
            const res = await fetch(url, { cache: 'only-if-cached', mode: 'same-origin' });
            if (res && res.ok) { await cache.put(url, res); return; }
          } catch { /* not there yet */ }
          await new Promise((r) => setTimeout(r, 900));
        }
      }));
    } catch { /* the shell is still cached; runtime caching fills in the rest */ }
    // Take over now. The waiting model was chosen to avoid replacing the worker
    // under an open page, and the price turned out to be the one the owner
    // reported: an installed app on his phone kept serving the build it already
    // had, because a waiting worker never claims the open page, so the app's
    // controllerchange never fired and nothing ever offered the new build. The
    // page is reloaded once, by the app, at a moment that does not throw away
    // typing (see src/lib/sw-update.ts); the worker just stops waiting.
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await restoreBuild();
    // Keep the shell cache and every build's pages cache. Dropping the older
    // build's pages on activation left a returning visitor with nothing to fall
    // back on while the new build's shell was still being written; the build
    // caches are small (one HTML each) and rememberBuild prunes the ones that
    // are not the current build.
    // Everything that does not belong to this version goes: an old shell must not
    // survive an update, which is exactly what pinned the old site in a returning
    // browser while the version string stayed the same.
    const keep = new Set([SHELL]);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => !keep.has(n) && !n.startsWith(PAGES_PREFIX)).map((n) => caches.delete(n)));
    // Claim the pages that are already open: this is what makes an installed app
    // pick up a deploy without being closed. The app decides when to reload.
    await self.clients.claim();
    const windows = await self.clients.matchAll({ type: 'window' });
    windows.forEach((client) => client.postMessage({ type: 'notes:activated', version: VERSION }));
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'notes:skip-waiting') self.skipWaiting();
});

// The one page this worker draws itself. It is the site's only English screen
// that is not React, so it says the same thing in the site's own words and
// offers the one action that helps.
const offlinePage = () => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>Out of Time Cinema</title><body style="margin:0;background:#070707;color:#f2f4f6;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif">` +
  `<main style="max-width:420px;margin:0 auto;padding:48px 22px">` +
  `<h1 style="font-size:1.4rem;margin:0 0 10px">You're offline</h1>` +
  `<p style="color:#9fb0c0;margin:0 0 18px">Out of Time Cinema needs the network for this page. Your diary and lists are safe; they open again as soon as you're back.</p>` +
  `<button onclick="location.reload()" style="min-height:46px;padding:0 18px;border-radius:10px;border:1px solid #33414f;background:#1b2530;color:#f2f4f6;font:inherit">Try again</button>` +
  `</main></body>`,
  { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 200 },
);

/**
 * A page navigation. Network first, with the URL cache-busted so a stale CDN or
 * proxy copy cannot answer; the reply is used only if the build it names can
 * actually run. When the network is gone, the newest cached shell that can run
 * is the fallback, and the offline page is the last resort: never a shell whose
 * bundle is missing, which would leave the app on its boot loader.
 */
/**
 * The host answers a directory URL without its trailing slash with a 301 to the
 * slashed form. A response fetched through that redirect carries `redirected`,
 * and a service worker may not answer a navigation with a redirected response:
 * Chrome refuses it and the visitor gets "This site can't be reached", which is
 * what every shared /film/…, /director/…, /person/…, /u/… and /messages link did
 * for a returning visitor. Everything below is rebuilt as a plain response, so
 * the body the host sent arrives without the flag.
 */
function plain(html, status = 200) {
  return new Response(html, {
    status,
    statusText: 'OK',
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

async function navigation(req) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let fresh;
    try {
      const url = new URL(req.url);
      url.searchParams.set('_sw', `${Date.now()}${attempt ? '-r' : ''}`);
      fresh = await fetch(url.toString(), { cache: 'no-store', credentials: 'same-origin' });
    } catch { break; }
    if (!fresh) break;
    const html = await fresh.clone().text();
    const refs = assetRefs(html);
    // A deep link is answered with the host's 404 page, which is this same shell,
    // so the status is not the test: whether the build it names can run is.
    if (!refs.length) return plain(html, fresh.status);
    const bad = await unavailable(refs);
    if (!bad.length) {
      // rememberBuild first: it points the cache name at this build and deletes
      // the other build caches. Opening the cache before that call meant the
      // copy was written into a cache that was then deleted in the same step, so
      // the build's pages cache was always empty and every navigation fell back
      // to the shell cache. The plain copy is what gets stored, so a cached
      // shell can never carry the redirected flag into a later navigation either.
      await rememberBuild(html);
      const cache = await caches.open(PAGES);
      cache.put('/', plain(html)).catch(() => {});
      return plain(html);
    }
    // The shell named code the server does not have: a stale copy came back.
    // Ask once more with a different cache-buster before settling for the cache.
  }
  return (await cachedShell()) || offlinePage();
}

// Hashed assets never change under the same URL, so the cache can answer first.
async function cacheFirst(req) {
  // Read only inside THIS build's cache. Matching across every cache could answer
  // with an older build's copy of the same asset name, and an entry running a chunk
  // from a different build is what broke the search page on the live site: the chunk
  // asked the entry for a module export the entry no longer had, and the page died
  // with a TypeError before it drew anything. A new worker now only ever serves
  // files it fetched itself.
  const cache = await caches.open(SHELL);
  const cached = await cache.match(req, { ignoreVary: true });
  if (cached) {
    // A cache entry with nothing in it is not a copy of the file. A stored empty
    // body was what a returning visitor's log showed: every request answered from
    // the cache, 0 bytes transferred, and the module the document asked for never
    // arrived - so the page sat on its loader with no error anywhere. An empty
    // entry is dropped here and asked for again over the network.
    const len = cached.headers.get('content-length');
    const empty = (len !== null && Number(len) === 0) || cached.status === 0;
    if (!empty) return cached;
    await cache.delete(req, { ignoreVary: true }).catch(() => {});
  }
  // Stable asset names mean the URL is the same across builds, so the browser's
  // HTTP cache can hand back the previous build's file. It did: a cat50 worker
  // stored cat49's chunk-FilmPage.js into its own shell. Revalidate every time;
  // a 304 costs one round trip and the shell is what keeps the next load fast.
  const fresh = await fetch(req, { cache: 'no-cache' });
  if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => {});
  return fresh;
}

/**
 * A browse or facet file: answer from the cache at once, refresh in the
 * background.
 *
 * These are the small files the catalogue is browsed through - the facet lists
 * the search screen draws (ten kilobytes), the title and poster shards, the
 * search index. They change only when the catalogue does, and they were on the
 * network-first rule, so a returning visitor paid a full round trip for the
 * facet file on every visit: on a phone that was five seconds of a list that
 * looked empty. Now the cached copy answers the tap immediately and the refresh
 * happens behind it, so a deploy's change lands on the next visit rather than
 * on this one.
 *
 * Only /browse/ is treated this way. Everything else keeps its own rule: the
 * icons, the manifest and the stylesheet still ship with the next load.
 */
async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req, { ignoreVary: true });
  const refresh = fetch(req, { cache: 'no-store' })
    .then((res) => {
      if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    })
    .catch(() => null);
  if (cached) {
    // Nothing waits on the refresh; a failed one leaves the cached copy in place.
    refresh.catch(() => {});
    return cached;
  }
  const fresh = await refresh;
  return fresh || Response.error();
}

// A non-hashed file (manifest, icons, poster data, stylesheet): network first,
// cache as fallback, so a data or icon change ships with the next load.
async function networkFirst(req, cacheName) {
  try {
    const fresh = await fetch(req, { cache: 'no-store' });
    if (fresh && fresh.ok) {
      const cache = await caches.open(cacheName);
      cache.put(req, fresh.clone()).catch(() => {});
    }
    return fresh;
  } catch {
    return (await caches.match(req.url, { ignoreVary: true })) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  if (req.mode === 'navigate') {
    event.respondWith(navigation(req));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    // A hashed file can come from the cache for good: its name changes when its
    // bytes do. A stable name cannot. app.js keeps its address across builds, so
    // a cached copy pairs the previous bundle with the new index.html and the
    // page asks for chunks the release has deleted - which is exactly "This page
    // broke" after cat139, with a Reload button that could not clear it because
    // the same worker answered again. Only hashed names skip the network.
    const hashed = /-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(url.pathname);
    event.respondWith(hashed ? cacheFirst(req) : networkFirst(req, SHELL));
    return;
  }

  if (url.pathname.startsWith('/browse/') && url.pathname.endsWith('.json')) {
    event.respondWith(staleWhileRevalidate(req, SHELL));
    return;
  }

  if (/\.(json|webmanifest|png|jpg|jpeg|webp|svg|ico|woff2?|css)$/i.test(url.pathname)) {
    event.respondWith(networkFirst(req, SHELL));
  }
});
