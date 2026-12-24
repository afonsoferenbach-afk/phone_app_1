// Runs in the background in browsers that support it, on addresses with https and on this computer itself.
// It shows a helpful page when the app can't be reached, and opens the right chat from a notification.
const CACHE = 'parley-1';
const OFFLINE = ['/offline.html', '/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(OFFLINE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.mode === 'navigate' && !new URL(request.url).pathname.startsWith('/api/')) {
    event.respondWith(fetch(request).catch(() => caches.match('/offline.html')));
  } else if (request.url === `${self.location.origin}/icon-192.png`) {
    event.respondWith(fetch(request).catch(() => caches.match('/icon-192.png')));
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { chatId } = event.notification.data || {};
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((windows) => {
      const open = windows[0];
      if (!open) return self.clients.openWindow(chatId ? `/chat/${chatId}` : '/');
      open.postMessage({ chatId });
      return open.focus();
    }),
  );
});
