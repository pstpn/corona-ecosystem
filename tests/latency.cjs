// Exercise a local server with two independent sessions and a persistent update stream.
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { Readable } = require('node:stream');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-latency-'));
const server = spawn(
  path.resolve(process.env.CORONA_BINARY || './corona'),
  ['-listen', '127.0.0.1:0', '-data', data],
  { stdio: ['ignore', 'pipe', 'inherit'] }
);
async function benchmark() {
  const [first] = await once(server.stdout, 'data');
  const host = first.toString().match(/http:\/\/[^\s]+/)[0];
  function headers(token) {
    return {
      'Content-Type': 'application/json',
      'X-Corona-Client': 'native',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    };
  }
  async function api(endpoint, token, body) {
    const res = await fetch(host + '/api/v1' + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: headers(token),
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(6000),
    });
    assert.equal(res.status, 200, endpoint);
    return res.json();
  }
  const signup = (name, invite) =>
    api('/register', null, {
      name,
      handle: name,
      password: 'temporary test passphrase',
      space: 'Small group',
      invite,
    });
  const a = await signup('sender');
  const inv = await api('/spaces/1/invites', a.token, {});
  const b = await signup('reader', inv.invite);
  const controller = new AbortController();
  const res = await fetch(host + '/api/v1/watch', { headers: headers(b.token), signal: controller.signal });
  const reader = createInterface({ input: Readable.fromWeb(res.body) })[Symbol.asyncIterator]();
  async function event() {
    for (;;) {
      const { value, done } = await reader.next();
      if (done) throw Error('Stream closed');
      if (value.startsWith('data: ')) return JSON.parse(value.slice(6));
    }
  }
  assert.equal((await event()).kind, 'ready');
  const chat = '/spaces/1/rooms/1/messages';
  const timings = [];
  let last = 0;
  const rounds = Number(process.env.ROUNDS || 200);
  const abort = setTimeout(() => controller.abort(), 90000);
  try {
    for (let i = 0; i < rounds + 10; i++) {
      const text = 'An example post ' + i;
      const start = performance.now();
      const sent = api(chat, a.token, { text });
      const notice = await event();
      const page = await api(chat + '?after=' + last, b.token);
      const elapsed = performance.now() - start;
      const message = await sent;
      assert.equal(notice.id, message.id);
      assert.equal(page.messages[0].text, text);
      last = message.id;
      if (i >= 10) timings.push(elapsed);
    }
    timings.sort((a, b) => a - b);
    const p = (q) => Number(timings[Math.ceil(q * timings.length) - 1].toFixed(2));
    console.log(
      JSON.stringify({
        os: os.platform(),
        arch: os.arch(),
        rounds,
        p50_ms: p(0.5),
        p95_ms: p(0.95),
        p99_ms: p(0.99),
        max_ms: p(1),
      })
    );
  } finally {
    clearTimeout(abort);
    controller.abort();
  }
}
(async () => {
  try {
    await benchmark();
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (server.exitCode === null) {
      server.kill('SIGINT');
      await once(server, 'exit');
    }
    fs.rmSync(data, { recursive: true, force: true });
  }
})();
