// The same writer is used by fetch and the native bridge. Use a manual
// scheduler to force late delivery, cancellation and repeated timeouts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

function fixture(version) {
  let now = 0;
  const timers = new Map(),
    reports = [],
    calls = [];
  const shell = vm.createContext({
    AbortController,
    performance: { now: () => now },
    setTimeout: (fn, delay) => {
      timers.set(fn, delay);
      return fn;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(fs.readFileSync('web/src/rtc.js', 'utf8'), shell);
  const end = new AbortController();
  const write = shell.coronaMediaWriter(
    { peer: 'test', key: 'local', mediaRevision: version },
    (body, signal) =>
      new Promise((resolve, reject) => {
        calls.push({ body, resolve, reject, signal });
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      }),
    end.signal,
    (err) => reports.push(err.message)
  );
  return {
    write,
    calls,
    reports,
    timers,
    end,
    elapse(ms) {
      now += ms;
    },
    async run(delay) {
      const cb = [...timers.keys()].find((fn) => timers.get(fn) === delay);
      assert.ok(cb, 'timer for ' + delay);
      timers.delete(cb);
      cb();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

async function exhaustRetries({ calls, run }) {
  for (const delay of [400, 800, 1600, 0]) {
    calls.at(-1).reject(new Error('Offline'));
    await new Promise((resolve) => setImmediate(resolve));
    if (delay) await run(delay);
  }
}

test('a successful poll restores the last snapshot without creating another revision', async () => {
  const room = fixture(7);
  const { write, calls, timers } = room;
  write({ screen: false, camera: true, mic: false });
  await exhaustRetries(room);
  assert.equal(calls.length, 4);
  assert.equal(timers.size, 0);
  write.recover();
  write.recover();
  assert.equal(calls.length, 5);
  assert.equal(calls[4].body.mediaRevision, 8);
  assert.deepEqual(calls[4].body, calls[0].body);
  calls[4].resolve({ ok: true });
  await new Promise((resolve) => setImmediate(resolve));
  write.recover();
  assert.equal(calls.length, 5);
  assert.equal(timers.size, 0);
});

test('new choices and hangup discard a pending recovery', async () => {
  const room = fixture(0);
  const { write, calls, end } = room;
  write({ screen: true });
  await exhaustRetries(room);
  write({ screen: false });
  write.recover();
  assert.equal(calls.length, 5);
  assert.equal(calls[4].body.mediaRevision, 2);
  assert.equal(calls[4].body.screen, false);
  await exhaustRetries(room);
  end.abort();
  write.recover();
  assert.equal(calls.length, 8);
});

test('a stop during recovery supersedes the pending start on both server versions', async () => {
  for (const version of [0, undefined]) {
    const room = fixture(version);
    const { write, calls, timers } = room;
    write({ screen: true });
    await exhaustRetries(room);
    write.recover();
    write({ screen: false });
    assert.equal(calls[4].signal.aborted, version === 0);
    if (version === undefined) assert.equal(calls.length, 5);
    calls[4].resolve({ ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 6);
    assert.equal(calls[5].body.screen, false);
    assert.equal(calls[5].body.mediaRevision, version === 0 ? 2 : undefined);
    calls[5].resolve({ ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    write.recover();
    assert.equal(calls.length, 6);
    assert.equal(timers.size, 0);
  }
});

test('stop supersedes an unacknowledged start and cancels all remaining retries on hangup', async () => {
  const { write, calls, end, timers, reports } = fixture(7);
  write({ screen: true, mic: true });
  write({ screen: false, mic: true });
  assert.equal(calls.length, 2);
  assert(calls[0].signal.aborted);
  assert.equal(calls[1].body.mediaRevision, 9);
  assert.equal(calls[1].body.screen, false);
  calls[0].resolve({});
  calls[1].reject(new Error('Offline'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...timers.values()], [400]);
  end.abort();
  write({ screen: true });
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(reports, []);
});

test('retry uses the same revision and is bounded even when every response is lost', async () => {
  const { write, calls, run, reports, timers } = fixture(0);
  write({ camera: true, mic: false });
  for (const ms of [6000, 400, 6000, 800, 6000, 1600, 6000]) await run(ms);
  assert.deepEqual(
    calls.map((x) => x.body.mediaRevision),
    [1, 1, 1, 1]
  );
  assert.equal(reports.length, 1);
  assert.equal(timers.size, 0);
  write.recover();
  await run(6000);
  write.recover();
  assert.equal(calls.length, 5);
  assert.equal(timers.size, 0);
});

test('a later choice supersedes pending backoff and permanent failures never retry', async () => {
  const { write, calls, reports, timers } = fixture(3);
  write({ screen: true });
  calls[0].reject(new Error('Offline'));
  await new Promise((resolve) => setImmediate(resolve));
  write({ screen: false });
  assert.equal(calls[1].body.mediaRevision, 5);
  assert.deepEqual([...timers.values()], [6000]);
  calls[1].reject(Object.assign(new Error('Ended'), { code: 410 }));
  await new Promise((resolve) => setImmediate(resolve));
  write.recover();
  assert.equal(calls.length, 2);
  assert.deepEqual(reports, ['Ended']);
  assert.equal(timers.size, 0);
});

test('unversioned servers only receive ordered snapshots and the latest pending choice', async () => {
  const { write, calls, end } = fixture();
  write({ screen: true, camera: false });
  write({ screen: false, camera: false });
  write({ screen: false, camera: true });
  assert.equal(calls.length, 1);
  assert(!calls[0].signal.aborted);
  calls[0].resolve({});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.camera, true);
  assert.equal(calls[1].body.screen, false);
  assert.equal(calls[1].body.mediaRevision, undefined);
  end.abort();
  assert(calls[1].signal.aborted);
});

test('a failed sender cannot block other tracks or relaunch a stopped presentation', async () => {
  const api = vm.createContext({});
  vm.runInContext(fs.readFileSync('web/src/rtc.js', 'utf8'), api);
  for (const size of [2, 5]) {
    const group = Array.from({ length: size }, (_, i) => {
      const sources = {};
      const peer = { sources, profiles: {}, pressure: {} };
      for (const kind of ['audio', 'video', 'display']) {
        peer.profiles[kind] = true;
        peer.pressure[kind] = true;
        sources[kind] = {
          track: null,
          attempts: 0,
          async replaceTrack(source) {
            this.attempts++;
            if (i === 0 && kind === 'audio' && this.attempts === 1) throw Error('device busy');
            this.track = source;
          },
        };
      }
      return peer;
    });
    const tracks = ['audio', 'video', 'display'].map((kind) => ({ kind, source: { id: kind } }));
    const applyAll = () => Promise.all(group.map((peer) => api.coronaReplaceTracks(peer, tracks)));
    const first = await applyAll();
    assert.equal(first[0], false);
    assert.ok(first.slice(1).every(Boolean));
    for (const peer of group) {
      assert.equal(peer.sources.display.track.id, 'display');
      assert.equal(peer.sources.video.track.id, 'video');
      assert.equal(peer.pressure.display, undefined);
    }
    assert.equal(group[0].profiles.audio, true);
    tracks[2].source = null;
    assert.ok((await applyAll()).every(Boolean));
    assert.equal(group[0].profiles.audio, undefined);
    for (const peer of group) {
      assert.equal(peer.sources.display.track, null);
      assert.equal(peer.sources.audio.track.id, 'audio');
      assert.equal(peer.sources.video.attempts, 1);
    }
    group[0].closed = true;
    tracks[2].source = { id: 'new' };
    await applyAll();
    assert.equal(group[0].sources.display.track, null);
  }
});

test('a lost stop and a failed recovery converge even without a new roster version', async () => {
  for (const version of [0, undefined]) {
    const room = fixture(version);
    const { write, calls, timers, reports, elapse } = room;
    const active = { camera: true, screen: true, mic: true };
    const stopped = { ...active, screen: false };
    const roster = [
      { id: 'other', ...stopped },
      { id: 'test', ...active },
    ];
    write(active);
    calls[0].resolve({});
    await new Promise((resolve) => setImmediate(resolve));
    write(stopped);
    await exhaustRetries(room);
    write.recover(roster);
    assert.equal(calls.length, 6);
    calls[5].reject(new Error('still disconnected'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reports.length, 1);
    elapse(5999);
    for (let i = 0; i < 60; i++) write.recover(roster);
    assert.equal(calls.length, 6);
    elapse(1);
    write.recover([{ id: 'other', ...active }]);
    write.recover([{ id: 'test' }]);
    write.recover([{ id: 'test', ...stopped }]);
    assert.equal(calls.length, 6, 'unrelated rows and a matching state do not trigger recovery');
    write.recover(roster);
    write.recover(roster);
    assert.equal(calls.length, 7);
    assert.deepEqual(calls[6].body, calls[1].body);
    calls[6].resolve({});
    await new Promise((resolve) => setImmediate(resolve));
    elapse(20000);
    write.recover(roster);
    assert.equal(calls.length, 7);
    assert.equal(timers.size, 0);
  }
});

test('a new camera choice or hangup cancels recovery during the quiet period', async () => {
  for (const hangup of [true, false]) {
    const room = fixture(8);
    const { write, calls, elapse, end } = room;
    write({ camera: false });
    await exhaustRetries(room);
    write.recover();
    calls.at(-1).reject(new Error('another lost response'));
    await new Promise((resolve) => setImmediate(resolve));
    if (hangup) end.abort();
    else {
      write({ camera: true });
      calls.at(-1).resolve({});
      await new Promise((resolve) => setImmediate(resolve));
    }
    elapse(9000);
    write.recover([{ id: 'test', camera: true }]);
    assert.equal(calls.length, hangup ? 5 : 6);
  }
});
