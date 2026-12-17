// Service worker: app shell from a versioned cache, day files (d/<slug>/...) from the day caches filled by the
// "download this day" button, days.json network-first. A new version waits until the page asks (button "Aktualizuj"):
// no automatic skipWaiting, so the app never swaps under someone in the middle of a temple.
const VERSION = 'd64dc3bef9';
const SHELL = 'shell-' + VERSION;
const FILES = ['./', 'index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skip') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const rel = url.pathname.slice(new URL(self.registration.scope).pathname.length);
  if (rel === 'days.json') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req, { cache: 'no-store' });
        if (res.ok) (await caches.open('meta')).put('days.json', res.clone());
        return res;
      } catch (err) {
        return (await caches.match('days.json', { cacheName: 'meta' })) || Response.error();
      }
    })());
    return;
  }
  if (rel.startsWith('d/')) {
    // "?net" = the downloader asks for the network copy (a new day.json, a retry of a broken file).
    if (url.searchParams.has('net')) return;
    // Immutable day files: any cache that has it (the day's own cache), else the network, uncached.
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
    return;
  }
  if (req.mode === 'navigate') {
    e.respondWith(caches.match('index.html', { cacheName: SHELL }).then((hit) => hit || fetch(req)));
    return;
  }
  e.respondWith(caches.match(req, { cacheName: SHELL, ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
