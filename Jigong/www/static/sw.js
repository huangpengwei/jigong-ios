/* 记工 · Service Worker：缓存应用外壳，离线也能打开看本地缓存的记录 */
const CACHE = 'jigong-shell-v28';
const SHELL = ['/', '/static/style.css', '/static/app.js', '/static/qrcode.min.js',
  '/manifest.webmanifest', '/static/icons/icon-192.png', '/static/icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return; // 接口不缓存，保证数据新鲜
  e.respondWith(
    fetch(e.request).then(resp => {
      const copy = resp.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return resp;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('/')))
  );
});
