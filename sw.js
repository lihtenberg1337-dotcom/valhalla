/* ============================================================
   Valhalla — service worker
   Минимальный SW: сеть в приоритете, кэш только как запасной
   вариант офлайн. Никакого агрессивного кэширования — портал
   сам чистит кэши при смене APP_VERSION.
   ============================================================ */

const CACHE = 'valhalla-static-v16';
const CORE = ['./', './index.html', './style.css', './config.js', './app.js', './icon.svg', './manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(CORE))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }
  // Supabase, CDN и шрифты — мимо SW.
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches
            .open(CACHE)
            .then((cache) => cache.put(req, copy))
            .catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((hit) => {
          if (hit) return hit;
          if (req.mode === 'navigate') return caches.match('./index.html');
          return Response.error();
        })
      )
  );
});

/* Клик по уведомлению: фокус на приложение и нужная вкладка. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const tab = data.tab === 'home' ? 'home' : 'chat';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) {
          try {
            client.postMessage({ type: 'open-tab', tab });
          } catch (e) {
            /* ignore */
          }
          return client.focus();
        }
      }
      const target = new URL('./', self.registration.scope);
      if (tab === 'chat') target.hash = 'chat';
      return self.clients.openWindow(target.href);
    })
  );
});
