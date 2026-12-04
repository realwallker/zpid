// Service worker mínimo: cachea el "cascarón" de la app; la API y el mapa siempre van a la red.
const CACHE = 'zpid-v1';
const SHELL = ['/', '/app', '/conductor', '/css/styles.css', '/js/api.js', '/js/ui.js', '/js/map.js', '/js/auth-view.js',
  '/js/rider.js', '/js/driver.js', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/img/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api') || url.pathname.startsWith('/socket.io')) return;
  // Red primero; si no hay conexión, caché.
  e.respondWith(fetch(e.request).then(res => {
    const copy = res.clone();
    if (res.ok) caches.open(CACHE).then(c => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request)));
});
