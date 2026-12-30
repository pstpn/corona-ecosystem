// Cache static UI only. Account data, conversations, invitations and uploads never enter this cache.
const cacheName = 'corona-ui-v33';
const destinations = new Map([
  ['message', 'chat'],
  ['events', 'events'],
  ['files', 'drive'],
  ['ring', 'calls'],
]);
function validRoute({ kind, space, room }) {
  return destinations.has(kind) && [space, room].every((id) => Number.isSafeInteger(id) && id > 0);
}
self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data;
  try {
    data = event.data.json();
  } catch {
    return;
  }
  if (!data || typeof data !== 'object') return;
  const { kind, id, body } = data,
    space = Number(data.space),
    room = Number(data.room),
    expires = Number(data.expires);
  if (kind === 'end' && typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)) {
    event.waitUntil(
      self.registration
        .getNotifications({ tag: 'corona-ring-' + id })
        .then((list) => list.forEach((item) => item.close()))
    );
    return;
  }
  if (!validRoute({ kind, space, room }) || !Number.isSafeInteger(expires) || expires <= Date.now()) return;
  if (kind === 'ring' && (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window' });
      if (
        windows.some(
          (w) => w.focused && /^\/(chat|calls|spaces|drive|events)$/.test(new URL(w.url).pathname)
        ) &&
        kind !== 'ring'
      )
        return;
      await self.registration.showNotification('Corona', {
        body: typeof body === 'string' ? body.slice(0, 120) : 'Corona',
        tag: kind === 'ring' ? 'corona-ring-' + id : 'corona-' + space + '-' + room,
        icon: '/assets/app-192.png',
        data: { space, room, kind },
      });
    })()
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { space, room, kind } = event.notification.data || {};
  if (!validRoute({ kind, space, room })) return;
  const section = destinations.get(kind);
  const path = '/' + section + '?space=' + space + '&room=' + room;
  event.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((list) => {
      const target =
        list.find((w) => new URL(w.url).pathname === '/' + section) ||
        list.find((w) => /^\/(chat|calls|spaces|drive|events)$/.test(new URL(w.url).pathname));
      if (!target) return self.clients.openWindow(path);
      target.postMessage({ type: 'open-alert', space, room, kind });
      return target.focus();
    })
  );
});
const shell = [
  '/',
  '/pearl.css',
  '/base.css',
  '/entry.css',
  '/workspace.css',
  '/sheets.css',
  '/photos.css',
  '/chat-motion.css',
  '/conversation.css',
  '/outbox.css',
  '/attachments.css',
  '/src/connect.js',
  '/src/locale.js',
  '/src/invite.js',
  '/search.css',
  '/src/search.js',
  '/apps.css',
  '/rtc.css',
  '/choice.css',
  '/src/choice.js',
  '/src/watch-media.js',
  '/src/watch-stream.js',
  '/src/watch-timer.js',
  '/src/watch.js',
  '/spectrum.css',
  '/src/call-video.js',
  '/src/rtc.js',
  '/src/call-strip.js',
  '/src/meeting.js',
  '/src/call-layout.js',
  '/src/call-motion.js',
  '/src/presentation.js',
  '/src/calls.js',
  '/src/alerts.js',
  '/assets/tones/dialogue.wav',
  '/assets/manrope.woff2',
  '/assets/cyrillic.woff2',
  '/assets/mark.svg',
  '/src/light.js',
  '/src/motion.js',
  '/src/sound.js',
  '/sound.css',
  '/src/ui.js',
  '/src/sheets.js',
  '/src/home.js',
  '/src/usage.js',
  '/src/workspace.js',
  '/src/drafts.js',
  '/src/outbox.js',
  '/src/edit-message.js',
  '/src/reply-swipe.js',
  '/src/reaction-icons.js',
  '/src/reactions.js',
  '/voice.css',
  '/video.css',
  '/speech.css',
  '/speech/client.js',
  '/src/speech-art.js',
  '/src/speech-settings.js',
  '/src/audio-player.js',
  '/src/voice.js',
  '/src/voice-recorder.js',
  '/speech/voice-pcm.js',
  '/src/video-player.js',
  '/src/chat.js',
  '/src/photos.js',
  '/src/attachments.js',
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
