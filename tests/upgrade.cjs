// Start disposable, consecutive releases on one fixture. Never use an existing data folder.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const previous = process.env.PREVIOUS_CORONA_BINARY;
const current = process.env.CORONA_BINARY;
assert(previous && current, 'Set PREVIOUS_CORONA_BINARY and CORONA_BINARY to the two executables');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-update-'));
const live = path.join(root, 'server');
const backup = path.join(root, 'copy');
let proc, origin;
async function start(binary, folder) {
  proc = spawn(path.resolve(binary), ['-data', folder, '-listen', '127.0.0.1:0', '-nearby', '127.0.0.1:0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Timed out waiting for server')), 15000);
    proc.once('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    proc.once('exit', () => {
      clearTimeout(timeout);
      reject(Error('Server stopped before startup'));
    });
    proc.stdout.on('data', (chunk) => {
      const match = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[0] + '/api/v1');
      }
    });
  });
  return (await api('/status')).version;
}
async function stop() {
  if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
    const ended = once(proc, 'exit');
    proc.kill('SIGINT');
    await ended;
  }
}
async function api(route, key, body, expected = 200, headers = {}) {
  const blob = Buffer.isBuffer(body);
  const response = await fetch(origin + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'X-Corona-Client': 'native',
      'Content-Type': blob ? 'application/octet-stream' : 'application/json',
      ...(key ? { Authorization: 'Bearer ' + key } : {}),
      ...headers,
    },
    body: blob ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, expected, route);
  if (response.headers.get('content-type').includes('application/json')) return response.json();
  return Buffer.from(await response.arrayBuffer());
}
const signup = (handle, invite) =>
  api('/register', '', {
    handle,
    name: handle,
    space: 'Mountain club',
    invite,
    password: 'expendable fixture phrase',
  });
const channel = '/spaces/1/rooms/1';
const file = Buffer.from('Original packing list. Bring a lantern.\n');
async function inspect(owner, member) {
  const space = await api('/spaces/1', member);
  assert.equal(space.responses.length, 2);
  assert.equal(space.events[0].title, 'Dawn walk');
  assert.equal((await api('/me', owner)).user.handle, 'river');
  assert.deepEqual(await api('/spaces/1/files/1', owner), file);
  const history = await api(channel + '/messages', member);
  assert.equal(history.messages[0].text, 'Meet at the bridge');
}
(async () => {
  try {
    const from = await start(previous, live);
    const owner = (await signup('river', '')).token;
    const invite = async () => (await api('/spaces/1/invites', owner, {})).invite;
    const member = (await signup('ridge', await invite())).token;
    const ticket = await invite();
    await api(channel + '/messages', owner, { text: 'Meet at the bridge' });
    await api('/spaces/1/files?name=plan.txt', member, file);
    const audio = Buffer.from('RIFF....WAVEfmt ');
    const upload = '/spaces/1/files?room=1&name=voice.wav';
    await api(upload, member, audio);
    await api(upload + '&voice=1', member, audio);
    const original = (await api('/spaces/1', owner)).files;
    assert.equal(original[1].voice, undefined);
    const startTime = Date.now() + 60000;
    await api('/spaces/1/events', owner, { title: 'Dawn walk', start: startTime, end: startTime + 3600000 });
    await api('/spaces/1/events/1/rsvp', member, { status: 'going' });
    const ca = (await api('/me', owner)).nearby.split('/').at(-1);
    assert(ca.length > 80);
    await stop();
    fs.cpSync(live, backup, { recursive: true });
    const to = await start(current, live);
    await inspect(owner, member);
    assert.deepEqual((await api('/spaces/1', member)).files, original);
    assert.deepEqual(await api('/spaces/1/files/2', owner), audio);
    assert.deepEqual(await api('/spaces/1/files/3', owner), audio);
    const wave = Buffer.alloc(64, 255).toString('base64');
    await api(upload + '&voice=1', member, audio, 200, {
      'X-Corona-Audio-Duration-Ms': '2450',
      'X-Corona-Audio-Waveform': wave,
    });
    assert.equal((await api('/me', owner)).nearby.split('/').at(-1), ca);
    const newMember = (await signup('sun', ticket)).token;
    await api('/preview', '', { invite: ticket }, 404);
    for (const [query, kind] of [
      ['bridge', 'message'],
      ['lantern', 'file'],
      ['Dawn', 'event'],
    ]) {
      const search = await api('/spaces/1/search', newMember, { query, kind });
      assert.equal(search.results[0].kind, kind);
    }
    await api(channel + '/call', owner, { action: 'join', device: 'one' });
    const joined = await api(channel + '/call', newMember, { action: 'join', device: 'two' });
    assert.equal(joined.peers.length, 2);
    await stop();
    await start(current, live);
    assert.deepEqual((await api('/calls', member)).calls, []);
    await inspect(owner, newMember);
    const { files } = await api('/spaces/1', newMember);
    assert.equal(files.length, 4);
    assert.equal(files[0].voice, true);
    assert.equal(files[0].durationMs, 2450);
    assert.equal(files[0].waveform, wave);
    assert.deepEqual(files.slice(1), original);
    await stop();
    await start(previous, backup);
    await inspect(owner, member);
    await signup('sun', ticket);
    console.log(
      from,
      'to',
      to,
      'passed. Original sessions, messages, files, RSVP, CA, one-use invitation, audio metadata, search, calls, restart and original backup checked.'
    );
  } finally {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
