// Exercise a worker with no browser subscription or external traffic.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');

function worker(windows = []) {
  const handlers = {},
    notifications = [],
    opened = [];
  const self = {
    addEventListener(type, cb) {
      handlers[type] = cb;
    },
    clients: { matchAll: async () => windows, openWindow: (path) => opened.push(path) },
    registration: {
      getNotifications: async ({ tag }) =>
        notifications
          .filter((n) => n.options.tag === tag)
          .map((n) => ({ close: () => notifications.splice(notifications.indexOf(n), 1) })),
      showNotification: async (title, options) => notifications.push({ title, options }),
    },
  };
  vm.runInNewContext(fs.readFileSync('web/sw.js', 'utf8'), { self, URL });
  const send = async (type, options) => {
    let pending;
    handlers[type]({ ...options, waitUntil: (promise) => (pending = promise) });
    await pending;
  };
  return {
    notifications,
    opened,
    push: (data) => send('push', { data: { json: () => data } }),
    click: (data) => send('notificationclick', { notification: { close() {}, data } }),
  };
}

const invite = {
  kind: 'ring',
  id: randomUUID(),
  space: '3',
  room: '9',
  expires: String(Date.now() + 35000),
  body: 'Incoming call',
};

test('hangup clears only the notification for that incoming invitation', async () => {
  const w = worker();
  const next = { ...invite, id: randomUUID() };
  await w.push(invite);
  await w.push(next);
  await w.push({ ...invite, kind: 'end' });
  assert.equal(w.notifications.length, 1);
  assert.equal(w.notifications[0].options.tag, 'corona-ring-' + next.id);
  await w.push({ ...invite, kind: 'end' });
  assert.equal(w.notifications.length, 1);
});
test('only fresh call offers with valid destinations appear', async () => {
  const w = worker();
  for (const item of [
    null,
    {},
    { ...invite, expires: 'invalid' },
    { ...invite, expires: '0' },
    { ...invite, kind: 'call' },
    { ...invite, room: '-3' },
    { ...invite, id: '' },
    { ...invite, space: '../' },
  ]) {
    await w.push(item);
  }
  assert.equal(w.notifications.length, 0);
  await w.push(invite);
  const { options } = w.notifications[0];
  assert.equal(options.tag, 'corona-ring-' + invite.id);
  assert.deepEqual(Object.keys(options.data).sort(), ['kind', 'room', 'space']);
  await w.click(options.data);
  assert.deepEqual(w.opened, ['/calls?space=3&room=9']);
  await w.click({ ...options.data, kind: 'other' });
  assert.equal(w.opened.length, 1);
});

test('a focused workspace suppresses duplicate activity and opens notices without enabling media', async () => {
  const messages = [];
  let focused = false;
  const w = worker([
    {
      url: 'https://chat.example.org/chat',
      focused: true,
      postMessage: (m) => messages.push(m),
      focus: () => (focused = true),
    },
  ]);
  await w.push({ ...invite, kind: 'message' });
  assert.equal(w.notifications.length, 0);
  await w.push(invite);
  await w.click(w.notifications[0].options.data);
  assert.equal(focused, true);
  assert.equal(messages[0].type, 'open-alert');
  assert.equal(messages[0].kind, 'ring');
  assert.equal(w.opened.length, 0);
});

test('a help window cannot hide a background workspace notification', async () => {
  const w = worker([{ url: 'https://chat.example.org/docs', focused: true }]);
  for (const [kind, target] of [
    ['files', 'drive'],
    ['message', 'chat'],
    ['events', 'events'],
  ]) {
    await w.push({ ...invite, kind });
    await w.click(w.notifications.at(-1).options.data);
    assert.equal(w.opened.at(-1), '/' + target + '?space=3&room=9');
  }
});

function client() {
  const stored = new Map([['alerts:2', 'on']]);
  const sent = [];
  const context = vm.createContext({
    S: { user: { id: 2 }, info: {} },
    window: { isSecureContext: true, Notification: {}, addEventListener() {} },
    navigator: { serviceWorker: { addEventListener() {} } },
    Notification: { permission: 'granted' },
    saved: stored,
    crypto: { randomUUID },
    lang: 'en',
    tr: (key) => key,
    atob,
    post: async (path, body) => sent.push({ path, body }),
  });
  vm.runInContext(fs.readFileSync('web/src/alerts.js', 'utf8'), context);
  return { context, sent, stored };
}

test('notification settings describe what happens when the user leaves the app', () => {
  const { context, stored } = client();
  assert.match(context.alertDelivery(), /no Web Push support/);
  context.window.PushManager = {};
  assert.match(context.alertDelivery(), /server/);
  context.window.coronaDesktop = {};
  assert.match(context.alertDelivery(), /hidden window/);
  stored.delete('alerts:2');
  assert.equal(context.alertDelivery(), '');
});

test('one continuous in-app ringtone stops on answer, including a late download', async () => {
  const { context } = client();
  let started = 0,
    closed = 0,
    signal;
  const wav = fs.readFileSync('web/assets/tones/dialogue.wav');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(40) / wav.readUInt32LE(28), 8.4);
  // Both channels must wrap without a click or an abrupt loudness step.
  assert.equal(wav.readUInt32LE(24), 48000);
  let peak = 0;
  for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  assert(peak < 8192 && peak > 4000, 'ringtone has headroom on small speakers');
  const stride = wav.readUInt16LE(32);
  assert.equal(stride, 4);
  for (const start of [44, 46]) {
    const last = wav.length - stride + start - 44;
    assert(Math.abs(wav.readInt16LE(last) - wav.readInt16LE(start)) < 100);
    // The quiet release is followed by a fresh attack. Both must reach
    // digital silence at the boundary, with no abrupt leading edge.
    assert.equal(wav.readInt16LE(start), 0);
    assert.equal(wav.readInt16LE(last), 0);
    for (let i = 0; i < 48; i++) assert(Math.abs(wav.readInt16LE(start + i * stride)) < 220);
  }
  context.AudioContext = context.window.AudioContext = class {
    resume() {
      return Promise.resolve();
    }
    close() {
      closed++;
      return Promise.resolve();
    }
    async decodeAudioData(bytes) {
      assert.equal(bytes, wav);
      return {};
    }
    currentTime = 0;
    createGain() {
      return {
        connect() {},
        gain: {
          setValueAtTime(start) {
            assert.equal(start, 0);
          },
          linearRampToValueAtTime(end, at) {
            assert.equal(end, 1);
            assert(at > 0 && at < 0.2);
          },
        },
      };
    }
    createBufferSource() {
      return {
        connect() {},
        start() {
          assert(this.loop);
          started++;
        },
      };
    }
  };
  context.AbortController = AbortController;
  const response = { ok: true, arrayBuffer: async () => wav };
  context.fetch = async (url, options) => {
    assert.equal(url, '/assets/tones/dialogue.wav');
    signal = options.signal;
    return response;
  };
  await context.playChime();
  await context.playChime();
  assert.equal(started, 1);
  context.silenceChime();
  assert.equal(closed, 1);
  assert(signal.aborted);
  let finish;
  context.fetch = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const late = context.playChime();
  context.silenceChime();
  finish(response);
  await late;
  assert.equal(started, 1);
  assert.equal(closed, 2);
});

test('rotated Web Push keys replace only the local subscription and keep call opt-out', async () => {
  const { context, sent, stored } = client();
  let revoked = false;
  stored.set('ring:2', 'off');
  context.api = async () => ({ web: Buffer.from([4, 248, 255]).toString('base64url') });
  const pushManager = {
    getSubscription: async () => ({
      options: { applicationServerKey: new Uint8Array([0]).buffer },
      unsubscribe: async () => {
        revoked = true;
      },
    }),
    subscribe: async (options) => {
      assert(revoked);
      assert.deepEqual([...options.applicationServerKey], [4, 248, 255]);
      assert(options.userVisibleOnly);
      return { toJSON: () => ({ endpoint: 'https://web.push.apple.com/sample' }) };
    },
  };
  await context.syncPush({ pushManager });
  assert.equal(context.alertDelivery(), 'Push notifications enabled');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, '/notifications');
  assert.equal(sent[0].body.platform, 'web');
  assert.equal(sent[0].body.calls, false);
  assert.equal(sent[0].body.messages, true);
  assert.equal(sent[0].body.device, stored.get('notification-device'));
});

test('a late registration cannot attach to another account or start without server keys', async () => {
  const { context, sent } = client();
  let requested = false;
  const pushManager = {
    getSubscription: async () => null,
    subscribe: async () => {
      requested = true;
      context.S.user = { id: 3 };
      return { toJSON: () => ({}) };
    },
  };
  context.api = async () => ({ web: '' });
  await context.syncPush({ pushManager });
  assert.equal(requested, false);
  context.api = async () => ({ web: 'BA' });
  await context.syncPush({ pushManager });
  assert(requested);
  assert.equal(sent.length, 0);
});
