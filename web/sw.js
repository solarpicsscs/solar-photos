/* Lets the cleaner app open without internet. Network first (always newest version when online),
   falls back to the saved copy after 4 s or when offline. Only same-site GET files – never the Google API. */
const CACHE = 'sc-shell-v1';
const FILES = ['cleaner.html', 'common.js', 'config.js', 'cleaner.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f => c.add(f).catch(() => {})))));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const net = await Promise.race([fetch(r), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))]);
      if (net && net.ok) cache.put(r, net.clone()).catch(() => {});
      return net;
    } catch (err) {
      const hit = await cache.match(r, { ignoreSearch: true });
      if (hit) return hit;
      return fetch(r);
    }
  })());
});
