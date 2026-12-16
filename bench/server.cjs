// Local wall-clock timings, including request encoding, HTTP and response parsing.
const { execFileSync, spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const binary = path.resolve(process.env.CORONA_BINARY || 'build/corona');
const sample = {};
function stats(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const q = (n) => Number(sorted[Math.ceil(sorted.length * n) - 1].toFixed(3));
  return { n: times.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
}
async function server(data, run) {
  const start = performance.now();
  const child = spawn(binary, ['-listen', '127.0.0.1:0', '-data', data], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const [line] = await once(child.stdout, 'data');
    const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const response = await fetch(url + '/readyz', { signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    return await run(url, performance.now() - start);
  } finally {
    if (child.exitCode === null) {
      const done = once(child, 'exit');
      child.kill('SIGINT');
      await done;
    }
  }
}
async function transactions(url) {
  const group = '/spaces/1',
    suffix = '/files';
  const req = async (route, token, body, readFile = false) => {
    const upload = Buffer.isBuffer(body);
    const res = await fetch(url + '/api/v1' + route, {
      method: body ? 'POST' : 'GET',
      headers: {
        'X-Corona-Client': 'native',
        'Content-Type': upload ? 'application/octet-stream' : 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: upload ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(res.status, 200, route);
    return readFile ? Buffer.from(await res.arrayBuffer()) : res.json();
  };
  const signUp = async (handle, invite) =>
    (
      await req('/register', null, {
        name: handle,
        handle,
        space: 'Group',
        password: randomBytes(18).toString('hex'),
        invite,
      })
    ).token;
  const first = await signUp('sender');
  const second = await signUp('reader', (await req(group + '/invites', first, {})).invite);
  const file = Buffer.alloc(1 << 20, 39),
    start = Date.now() + 7200000;
  const send = [],
    download = [],
    rsvp = [],
    read = [];
  for (let i = 0; i < 34; i++) {
    file.writeUInt32LE(i, 0);
    const t0 = performance.now();
    const id = (await req(group + suffix + '?room=1&name=sample-' + i + '.bin', first, file)).id;
    const t1 = performance.now();
    const contents = await req(group + suffix + '/' + id, second, undefined, true);
    const t2 = performance.now();
    assert.deepEqual(contents, file);
    const event = await req(group + '/events', first, {
      room: 1,
      title: 'Walk ' + i,
      start,
      end: start + 3600000,
    });
    const t3 = performance.now();
    await req(group + '/events/' + event.id + '/rsvp', second, { status: 'going' });
    const t4 = performance.now();
    const update = await req(group, first);
    const t5 = performance.now();
    assert(update.events.some((entry) => entry.id === event.id));
    assert(update.responses.some((entry) => entry.event === event.id && entry.status === 'going'));
    if (i > 3) {
      send.push(t1 - t0);
      download.push(t2 - t1);
      rsvp.push(t4 - t3);
      read.push(t5 - t4);
    }
  }
  Object.assign(sample, {
    upload: stats(send),
    download: stats(download),
    rsvp: stats(rsvp),
    readSpace: stats(read),
  });
}
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-server-measure-'));
  try {
    await server(path.join(tmp, 'warm'), () => {});
    const cold = [],
      restart = [];
    for (let i = 0; i < 20; i++) {
      const data = path.join(tmp, 'trial' + i);
      await server(data, (_, ms) => cold.push(ms));
      await server(data, (_, ms) => restart.push(ms));
    }
    await server(path.join(tmp, 'transfer'), transactions);
    const messages = JSON.parse(
      execFileSync(process.execPath, [path.join(__dirname, '../tests/latency.cjs')], {
        env: { ...process.env, CORONA_BINARY: binary, ROUNDS: '1000' },
        encoding: 'utf8',
      })
    );
    console.log(
      JSON.stringify(
        {
          version: process.version,
          platform: os.platform(),
          cpu: os.cpus()[0].model,
          units: 'ms',
          newDirectory: stats(cold),
          restart: stats(restart),
          messages,
          ...sample,
        },
        null,
        2
      )
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
