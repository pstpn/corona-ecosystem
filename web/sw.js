// Cache static UI only. Account data, conversations, invitations and uploads never enter this cache.
const cacheName = 'corona-ui-v17';
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { space, room } = event.notification.data || {};
  if (!Number.isSafeInteger(space) || !Number.isSafeInteger(room)) return;
  const path = '/chat?space=' + space + '&room=' + room;
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((list) => {
      const target = list.find(
        (w) => new URL(w.url).pathname === '/chat' && new URL(w.url).search === path.slice(5)
      );
      return target ? target.focus() : self.clients.openWindow(path);
    })
  );
});
const shell = [
  '/',
  '/base.css',
  '/entry.css',
  '/workspace.css',
  '/src/connect.js',
  '/src/locale.js',
  '/src/invite.js',
  '/search.css',
  '/src/search.js',
  '/apps.css',
  '/rtc.css',
  '/spectrum.css',
  '/src/rtc.js',
  '/src/calls.js',
  '/assets/manrope.woff2',
  '/assets/cyrillic.woff2',
  '/assets/mark.svg',
  '/src/light.js',
  '/src/motion.js',
  '/src/sound.js',
  '/sound.css',
  '/src/ui.js',
  '/src/home.js',
  '/src/usage.js',
  '/src/chat.js',
  '/src/library.js',
  '/src/app.js',
];
self.addEventListener('install', (event) =>
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(shell))
      .then(() => self.skipWaiting())
  )
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('corona-ui-') && k !== cacheName).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  )
);
self.addEventListener('fetch', (event) => {
  const req = event.request,
    u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  // Save only the two public documents returned by this host. A reverse proxy's
  // sign-in page must never displace the cached guide during an outage.
  const guide = u.pathname === '/docs' || u.pathname === '/docs/';
  if (guide || u.pathname === '/openapi.json') {
    if (u.search) return;
    const key = guide ? '/docs' : '/openapi.json';
    const network = fetch(req);
    event.waitUntil(
      network
        .then(async (response) => {
          if (
            !response.ok ||
            response.redirected ||
            response.status !== 200 ||
            response.headers.get('X-Corona-Document') !== (guide ? 'guide' : 'openapi') ||
            /private|no-store/i.test(response.headers.get('Cache-Control') || '')
          )
            return;
          const snapshot = response.clone();
          const cache = await caches.open(cacheName);
          await cache.put(key, snapshot);
        })
        .catch(() => {})
    );
    event.respondWith(network.catch(async () => (await caches.match(key)) || Response.error()));
    return;
  }
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match('/')));
    return;
  }
  if (!u.search && shell.includes(u.pathname))
    event.respondWith(
      fetch(req)
        .then((response) => {
          if (
            response.ok &&
            !response.redirected &&
            !/private|no-store/i.test(response.headers.get('Cache-Control') || '')
          ) {
            const clone = response.clone();
            caches.open(cacheName).then((c) => c.put(req, clone));
          }
          return response;
        })
        .catch(() => caches.match(req))
    );
});
