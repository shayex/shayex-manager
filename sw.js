/* Shayex Manager · service worker.
   - Notifications envoyées par le serveur (idée 143).
   - Mode hors ligne (idée 165) : l'app et ses bibliothèques sont gardées en cache
     pour s'ouvrir sans réseau. Les données ne passent jamais par ce cache :
     les requêtes vers Supabase et les autres sites ne sont pas touchées. */
const CACHE = 'shayex-app-v16';
const SHELL = ['./', 'index.html', 'icon-192.png'];
const CDN = ['cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('shayex-app-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Page : le réseau d'abord (pour avoir la dernière version), le cache si pas de réseau
async function v16Page(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put('index.html', res.clone()).catch(() => {});
    return res;
  } catch (err) {
    return (await cache.match(req, { ignoreSearch: true })) || (await cache.match('index.html')) || (await cache.match('./')) || Response.error();
  }
}
// Bibliothèques, polices, icône : le cache d'abord, mis à jour en arrière-plan
async function v16Asset(req, e) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  const net = fetch(req).then((res) => {
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => {});
    return res;
  }).catch(() => null);
  if (hit) { e.waitUntil(net); return hit; }
  return (await net) || Response.error();
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    const root = new URL('./', self.registration.scope).pathname;
    if (url.pathname === root || url.pathname === root + 'index.html') { e.respondWith(v16Page(req)); return; }
    if (/\.(png|svg|ico|webmanifest)$/.test(url.pathname)) { e.respondWith(v16Asset(req, e)); return; }
    return;
  }
  if (CDN.includes(url.hostname)) e.respondWith(v16Asset(req, e));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'Shayex';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    tag: d.tag || undefined,
    icon: d.icon || 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: d.url || './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope)) {
        c.postMessage({ v14open: url });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
