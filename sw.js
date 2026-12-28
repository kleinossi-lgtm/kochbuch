// Kochbuch-Verzeichnis v1.3 – Offline-Betrieb
const APP = 'kochbuch-app-v1.3', VENDOR = 'kochbuch-vendor-tess7', COVERS = 'kochbuch-covers';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'lib.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'vendor/tesseract.min.js', 'vendor/worker.min.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(APP).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k.startsWith('kochbuch-app-') && k !== APP).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const own = url.origin === location.origin;
  const cover = url.hostname === 'covers.openlibrary.org' || url.hostname.endsWith('archive.org');
  if (e.request.method !== 'GET' || (!own && !cover)) return;
  const put = (name, r) => { if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(name).then(c => c.put(e.request, copy)); } return r; };
  if (cover || url.pathname.includes('/vendor/')) {
    // Große bzw. unveränderliche Dateien: zuerst aus dem Speicher
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => put(cover ? COVERS : VENDOR, r))));
  } else {
    // App-Dateien: zuerst aus dem Netz, damit Updates ankommen
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => put(APP, r)).catch(() => caches.match(e.request, { ignoreSearch: true })));
  }
});
