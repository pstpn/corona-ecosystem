// Exercise the actual file producer with deterministic demand and no network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const { setImmediate: settle } = require('node:timers/promises');

const source = new vm.Script(fs.readFileSync('web/src/watch-stream.js', 'utf8'), {
  filename: 'watch-stream.js',
});
const part = 524288;
const id = 'view_for_a_movie';
const session = { id, own: true, kind: 'stream', size: part + 7, mime: 'video/mp4' };
const local = 'https://org.pstpn.corona/__movie/' + 'a'.repeat(48);
const remote = 'https://org.pstpn.corona/__watch/' + 'b'.repeat(48);

function harness() {
  const timers = new Map();
  const api = vm.createContext({
    Blob,
    URL,
    AbortController,
    location: new URL(local),
    tr: (key) => key,
    setTimeout: (fn, delay) => timers.set(fn, delay) && fn,
    clearTimeout: (fn) => timers.delete(fn),
  });
  source.runInContext(api);
  return {
    api,
    timers,
    async step() {
      await settle();
      assert.equal(timers.size, 1);
      const [[task, delay]] = timers;
      timers.delete(task);
      task();
      await settle();
      return delay;
    },
  };
}

test('a stream accepts only positive sizes and known video formats', () => {
  const { api } = harness();
  for (const [name, type, mime] of [
    ['a.mov', 'video/quicktime', 'video/quicktime'],
    ['a.MP4', '', 'video/mp4'],
    ['a.webm', 'application/octet-stream', 'video/webm'],
    ['a.m4v', 'video/x-m4v', 'video/mp4'],
  ])
    assert.deepEqual(
      { ...api.filmSource({ name, type, size: 9 }) },
      { kind: 'stream', source: '', size: 9, mime }
    );
  for (const f of [
    { size: 3, type: 'text/html', name: 'test.mp4' },
    { size: -1 },
    { size: 0, type: 'video/mp4' },
    { size: 4.5, mime: 'video/webm' },
    { size: 2 ** 53, mime: 'video/webm' },
    { size: 1, type: 'video/ogg' },
  ])
    assert.equal(api.filmSource(f), null);
});

test('native addresses are scoped to a player on this device', () => {
  const { api } = harness();
  assert.equal(api.nativeMovieURL(local, false), local);
  assert.equal(api.nativeMovieURL(remote, true), remote);
  const apple = 'corona-movie://room/' + 'a'.repeat(32);
  assert.equal(api.nativeMovieURL(apple, true), apple);
  for (const bad of [
    local,
    remote + '?x',
    remote + '#id',
    remote + '/',
    remote.replace('org.pstpn', 'elsewhere'),
    remote.replace('https', 'http'),
    apple.replace('room', 'app'),
    'file:///movie.mov',
    'content://album/movie',
    null,
  ])
    assert.throws(() => api.nativeMovieURL(bad, true));
  assert.throws(() => api.nativeMovieURL(remote, false));
});

test('members cannot publish local copies or substitute another file', () => {
  const { api } = harness();
  const file = new Blob([new Uint8Array(session.size)], { type: session.mime });
  for (const extra of [
    { kind: 'local' },
    { own: false },
    { id: '../wrong' },
    { size: session.size - 1 },
    { mime: 'video/webm' },
  ])
    assert.throws(() => api.serveMovie({ session: { ...session, ...extra }, file }));
  assert.throws(() => api.serveMovie({ session, file: remote, bridge: () => {} }));
});

test('reads only exact requested ranges, including the final part and large offsets', () => {
  const { api } = harness();
  const from = 5 * 1024 ** 3;
  assert.deepEqual(
    { ...api.movieRange({ offset: from, limit: 13 }, from + 13) },
    { offset: from, limit: 13 }
  );
  for (const [offset, limit] of [
    [-part, part],
    [0, 0],
    [0, '8'],
    [0, part + 1],
    [1, part],
    [part, 6],
    [part, 8],
    [2 * part, 1],
    [0.2, part],
  ])
    assert.throws(() => api.movieRange({ offset, limit }, session.size));
});

test('no read before demand, no overlapping upload and no bytes after close', async () => {
  const { api, timers, step } = harness();
  const calls = [],
    uploads = [];
  const data = Uint8Array.from([1, 2, 3, 4, 5, 6, 7]);
  const file = new Blob([new Uint8Array(part), data], { type: session.mime });
  let release;
  const stop = api.serveMovie({
    session,
    file,
    next: (key, signal) => new Promise((resolve) => calls.push({ key, signal, resolve })),
    upload: (...args) =>
      new Promise((resolve) => {
        uploads.push(args);
        release = resolve;
      }),
  });
  assert.equal(calls[0].key, id);
  assert.equal(uploads.length, 0);
  calls[0].resolve({ idle: true });
  await step();
  assert.equal(uploads.length, 0);
  calls[1].resolve({ offset: part, limit: data.length });
  await settle();
  assert.equal(calls.length, 3, 'overlap the next request with the current upload');
  assert.equal(uploads.length, 1);
  const [key, start, body] = uploads[0];
  assert.equal(key, id);
  assert.equal(start, part);
  assert.deepEqual(new Uint8Array(await body.arrayBuffer()), data);
  release();
  await step();
  stop();
  assert(calls[2].signal.aborted);
  calls[2].resolve({ offset: 0, limit: part });
  await settle();
  assert.equal(uploads.length, 1);
  assert.equal(timers.size, 0);
});

test('seek cancellation is recoverable, session loss ends the native producer', async () => {
  const { api, timers, step } = harness();
  const sent = [];
  let attempts = 0,
    ended = 0;
  const stop = api.serveMovie({
    session,
    file: local,
    next: async () => {
      if (attempts++) throw Object.assign(Error('Closed'), { code: 410 });
      return { offset: part, limit: 7 };
    },
    bridge: async (body) => {
      sent.push({ ...body });
      throw Object.assign(Error('Seek'), { code: 409 });
    },
    interrupted: () => ended++,
  });
  await step();
  assert.deepEqual(sent, [{ action: 'watchFeed', id, offset: part, limit: 7 }]);
  assert.equal(ended, 1);
  assert.equal(timers.size, 0);
  stop();
});

test('repeated invalid demands stop with a bounded delay, without ever reading', async () => {
  const { api, timers, step } = harness();
  let reads = 0,
    ended = 0;
  const stop = api.serveMovie({
    session,
    file: local,
    next: async () => ({ offset: 3, limit: 99 }),
    bridge: () => reads++,
    interrupted: () => ended++,
  });
  for (const delay of [300, 600, 1200]) assert.equal(await step(), delay);
  assert.equal(ended, 1);
  assert.equal(reads, 0);
  assert.equal(timers.size, 0);
  stop();
});
