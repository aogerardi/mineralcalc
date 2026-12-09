/* MineralCalc service worker: lets the calculator and the Lease Analyzer open
   without a connection, in a courthouse or out at a location.

   Network first for everything on this site, so a visitor who is online always
   gets the newest version; the saved copy is only used when the network fails.
   (Cache-first would be faster but can keep showing an old version after an
   update.) Pages and data a visitor has opened are saved as they load; the core
   files are saved at install. Changing VERSION drops the old saved copies. */
const VERSION = 'mc-2026-12-09-2';
const CORE = ['./', 'index.html', 'css/mineralcalc.css', 'js/calc.js', 'js/wells.js', 'js/lease.js', 'js/pooling.js',
  'js/title.js', 'js/ui.js', 'data/prices.json', 'data/ok/index.json', 'vendor/pdf.min.js', 'vendor/pdf.worker.min.js',
  'mineralcalc_favicon.png', 'icon-192.png', 'manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const save = (req, res) => { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); return res; };

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    e.respondWith(fetch(req)
      .then(res => (res.ok && res.type === 'basic' ? save(req, res) : res))
      .catch(() => caches.match(req, { ignoreSearch: req.mode === 'navigate' })
        .then(hit => hit || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
    return;
  }
  // Web fonts never change at a given URL: saved copy first
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => save(req, res))));
  }
});
