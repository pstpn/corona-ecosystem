const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const script = new vm.Script(fs.readFileSync('web/src/watch-media.js', 'utf8'), {
  filename: 'watch-media.js',
});
function load(overrides = {}) {
  const api = vm.createContext({ URL, Blob, atob, DOMException, tr: (text) => text, ...overrides });
  script.runInContext(api);
  return api;
}

const api = load();
const origin = 'https://room.example.test';
const yt = 'AbC_5-e890Z';
test('local movie correction is symmetric, settles at normal speed and avoids repeated seeks', () => {
  const correct = (delta, rate = 1, allow = true) => ({ ...api.movieCorrection(delta, rate, allow) });
  assert.deepEqual(correct(0.12), { seek: false, rate: 1 });
  assert.deepEqual(correct(0.4), { seek: false, rate: 1.06 });
  assert.deepEqual(correct(-0.4), { seek: false, rate: 0.94 });
  assert.equal(correct(0.12, 1.06).rate, 1.06);
  assert.equal(correct(-0.03, 0.94).rate, 1);
  assert.deepEqual(correct(2), { seek: true, rate: 1 });
  assert.equal(correct(-3, 1, false).seek, false);
});
const ru = '0123456789abcdef'.repeat(2);

test('public video links keep only the service, ID and bounded start time', () => {
  for (const [url, kind, source, position] of [
    ['https://www.youtube.com/watch?v=' + yt + '&t=1h02m03s&list=ignore', 'youtube', yt, 3723],
    ['m.youtube.com/shorts/' + yt + '?start=71', 'youtube', yt, 71],
    ['https://youtu.be/' + yt + '#t=1m43s', 'youtube', yt, 103],
    ['youtube-nocookie.com/embed/' + yt + '?start=604800', 'youtube', yt, 604800],
    ['youtube.com/live/' + yt + '?t=604801', 'youtube', yt, 0],
    ['https://vimeo.com/345/', 'vimeo', '345', 0],
    ['player.vimeo.com/video/123#t=22s', 'vimeo', '123', 22],
    ['https://rutube.ru/video/' + ru.toUpperCase() + '/', 'rutube', ru, 0],
    ['rutube.ru/play/embed/' + ru + '?t=10', 'rutube', ru, 10],
    ['vk.com/video-12_34', 'vk', '-12_34', 0],
    ['https://vkvideo.ru/video_ext.php?id=34&oid=12&autoplay=1', 'vk', '12_34', 0],
  ])
    assert.deepEqual({ ...api.watchSource(url) }, { kind, source, position }, url);
});

test('reject lookalikes, credentials, malformed IDs and private links', () => {
  for (const url of [
    '',
    null,
    '//youtu.be/' + yt,
    'https:////youtube.com/watch?v=' + yt,
    'https://[::',
    'https://example.test/',
    'http://youtu.be/' + yt,
    'youtube.com.example.test/watch?v=' + yt,
    'https://youtube.com@evil.test/watch?v=' + yt,
    'https://user:pass@youtu.be/' + yt,
    'https://youtu.be:8443/' + yt,
    'youtu.be\\' + yt,
    'youtu.be/' + yt + '/extra',
    'youtube.com/watch?v=short',
    'youtu.be/' + yt + '?q=' + 'x'.repeat(2048),
    'vimeo.com/123/hidden',
    'player.vimeo.com/video/123?h=private',
    'vimeo.com/001',
    'rutube.ru/video/private/' + ru + '/?p=hidden',
    'rutube.ru/video/' + ru.slice(1),
    'vk.ru/video-1_0',
    'vk.com/video_ext.php?oid=3',
  ])
    assert.equal(api.watchSource(url), null, url);
});

test('the receiver builds fresh player URLs and rechecks every ID', () => {
  for (const [kind, source, address] of [
    [
      'youtube',
      yt,
      'https://www.youtube-nocookie.com/embed/' +
        yt +
        '?enablejsapi=1&playsinline=1&origin=' +
        encodeURIComponent(origin),
    ],
    ['vimeo', '123', 'https://player.vimeo.com/video/123?dnt=1&playsinline=1'],
    ['rutube', ru, 'https://rutube.ru/play/embed/' + ru],
    ['vk', '-3_4', 'https://vkvideo.ru/video_ext.php?oid=-3&id=4&js_api=1'],
  ]) {
    assert.equal(api.playerAddress({ kind, source }, origin).href, address);
    for (const bad of ['', source + '?redirect=1', '../' + source, [source], null])
      assert.equal(api.playerAddress({ kind, source: bad }, origin), null, kind);
  }
  assert.equal(api.playerAddress({ kind: 'vimeo', source: 123 }, origin), null);
  for (const kind of ['local', 'drive', 'other'])
    assert.equal(api.playerAddress({ kind, source: '123' }, origin), null);
});

test('playback time advances only while playing and stops at the available duration', () => {
  for (const [seconds, label] of [
    [-1, '00:00'],
    [Infinity, '00:00'],
    [NaN, '00:00'],
    [65.9, '01:05'],
    [3661, '1:01:01'],
  ])
    assert.equal(api.watchTime(seconds), label);
  const state = { playing: true, position: 7.25, duration: 12 };
  assert.equal(api.watchPosition(state, 1500), 8.75);
  assert.equal(api.watchPosition(state, -500), 7.25);
  assert.equal(api.watchPosition({ ...state, playing: false }, 10000), 7.25);
  assert.equal(api.watchPosition(state, 10000), 12);
  assert.equal(api.watchPosition({ ...state, duration: 0 }, 1e9), 604800);
});

test('only the current frame at the expected origin controls playback, and teardown stops callbacks', () => {
  const timers = new Set(),
    listeners = new Map(),
    sent = [],
    changes = [];
  const start = (fn) => {
    timers.add(fn);
    return fn;
  };
  const stop = (fn) => timers.delete(fn);
  const frame = {
    contentWindow: { postMessage: (data, target) => sent.push({ data: JSON.parse(data), target }) },
    setAttribute() {},
    remove() {
      this.removed = true;
    },
  };
  const host = { replaceChildren: (child) => assert.equal(child, frame) };
  const media = load({
    location: { origin },
    document: {
      createElement: (tag) => {
        assert.equal(tag, 'iframe');
        return frame;
      },
    },
    window: {
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type, fn) => {
        assert.equal(listeners.get(type), fn);
        listeners.delete(type);
      },
    },
    setTimeout: start,
    clearTimeout: stop,
    setInterval: start,
    clearInterval: stop,
  });
  const open = () =>
    media.embeddedMovie(host, { kind: 'youtube', source: yt }, (state) => changes.push(state));
  const player = open();
  frame.onload();
  assert.equal(timers.size, 2);
  const receive = listeners.get('message');
  const message = {
    source: frame.contentWindow,
    origin: 'https://www.youtube-nocookie.com',
    data: JSON.stringify({ event: 'infoDelivery', info: { playerState: 1, currentTime: 12 } }),
  };
  receive({ ...message, origin: message.origin + '.example.test' });
  receive({ ...message, source: {} });
  receive({ ...message, data: '{' });
  receive({ ...message, data: ' '.repeat(131072) + message.data });
  assert.equal(changes.length, 0);
  receive(message);
  assert(changes[0].ready && changes.at(-1).playing);
  assert.equal(changes.at(-1).time, 12);
  assert.equal(timers.size, 0);
  player.seek(15);
  assert.equal(sent.at(-1).data.func, 'seekTo');
  assert(sent.every(({ target }) => target === message.origin));
  const count = changes.length;
  player.destroy();
  receive(message);
  assert.equal(changes.length, count);
  assert(frame.removed);
  assert.equal(frame.onload, null);
  assert.equal(listeners.size, 0);
  // Closing a player before its handshake completes must also stop both timers.
  open().destroy();
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0);
});
