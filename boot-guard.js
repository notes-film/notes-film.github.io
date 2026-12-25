/* The last line of defence, and it has to be a file rather than an inline script:
 * the prerendered pages strip inline scripts, so an inline guard would be missing
 * on exactly the pages that got stuck.
 *
 * If the app has not booted a few seconds after the page arrived, say so and give
 * one button that actually fixes the common cause. The common cause is a service
 * worker holding one build's shell and another build's chunks: the document names
 * modules this release no longer has, nothing throws where anyone can see it, and
 * the page sits on its loader forever. The button drops every cache, unregisters
 * the worker, and reloads onto the host's build.
 */
(function () {
  var WAIT = 6000;
  var done = false;
  function fail() {
    if (done || window.__cbBooted) return;
    done = true;
    var root = document.getElementById('root');
    if (!root) return;
    var ar = document.documentElement.lang === 'ar';
    root.innerHTML =
      '<div style="min-height:100vh;display:grid;place-items:center;padding:24px;background:#0d0d0f;color:#f2f2f3;font-family:system-ui,sans-serif;text-align:center">' +
      '<div style="max-width:340px">' +
      '<div style="font-size:15px;font-weight:700;margin-bottom:8px">' + (ar ? 'الصفحة ما اتحمّلتش' : 'This page did not load') + '</div>' +
      '<div style="font-size:13px;color:#a9a9a9;line-height:1.5;margin-bottom:16px">' + (ar ? 'في جزء من الموقع ما وصلش. اضغط تحميل تاني وهنجيب أحدث نسخة.' : 'Part of the site did not arrive. Press Reload and it will fetch the newest version.') + '</div>' +
      '<button id="cb-boot-retry" type="button" style="border:0;border-radius:999px;padding:11px 22px;font:inherit;font-weight:700;background:#f2f2f3;color:#0b0b0c">' + (ar ? 'حمّل تاني' : 'Reload') + '</button>' +
      '</div></div>';
    var b = document.getElementById('cb-boot-retry');
    if (b) b.onclick = function () { window.__cbHardReload(true); };
    try { console.error('boot-guard: the app did not boot in ' + WAIT + 'ms'); } catch (e) {}
  }
  // One automatic attempt per tab. A chunk that is genuinely gone would otherwise
  // reload, fail, reload - a loop on the front door is worse than the card.
  var TRIED = 'notes.bootrecover';
  function alreadyTried() {
    try { return sessionStorage.getItem(TRIED) === '1'; } catch (e) { return false; }
  }
  function markTried() { try { sessionStorage.setItem(TRIED, '1'); } catch (e) {} }
  window.__cbHardReload = function (force) {
    if (!force && alreadyTried()) { fail(); return; }
    if (!force) markTried();
    var go = function () {
      var u = new URL(location.href);
      u.searchParams.set('_r', String(Date.now()));
      location.replace(u.toString());
    };
    var jobs = [];
    try {
      if (window.caches && caches.keys) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); }));
    } catch (e) {}
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); }));
      }
    } catch (e) {}
    var t = setTimeout(go, 1200);
    Promise.all(jobs).then(function () { clearTimeout(t); go(); }, function () { clearTimeout(t); go(); });
  };
  // A module that did not arrive is the same failure one step later: the app runs
  // but a route's chunk is gone. Vite fires this event for exactly that case.
  window.addEventListener('vite:preloadError', function (e) {
    try { e.preventDefault(); } catch (err) {}
    try { console.error('boot-guard: a page chunk did not load', e && e.payload); } catch (err) {}
    window.__cbHardReload(false);
  });
  setTimeout(fail, WAIT);
})();
