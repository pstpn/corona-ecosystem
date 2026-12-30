const fs = require('node:fs'),
  vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const api = vm.createContext({ window: {} });
for (const f of ['call-video', 'rtc']) vm.runInContext(fs.readFileSync('web/src/' + f + '.js', 'utf8'), api);
test('receiver meter ignores microphone, video and remote feedback reports', () => {
  const report = [
    { type: 'media-source', kind: 'audio', audioLevel: 0.9 },
    { type: 'inbound-rtp', kind: 'video', audioLevel: 0.7 },
    { type: 'inbound-rtp', kind: 'audio', isRemote: true, audioLevel: 1 },
  ];
  assert.equal(api.coronaMetrics(report).outputLevel, undefined);
  report.push({ type: 'inbound-rtp', mediaType: 'audio', audioLevel: 0.13 });
  assert.equal(api.coronaMetrics(report).outputLevel, 0.13);
  assert.equal(api.coronaMetrics(report).inputLevel, 0.9);
});
test('compact device labels distinguish tablets, phones and computers', () => {
  assert.equal(api.callPlatform('Macintosh', 5), 'iPad');
  assert.equal(api.callPlatform('Macintosh', 0), 'Mac');
  assert.equal(api.callPlatform('Linux Android', 2), 'Android');
  assert.equal(api.callPlatform('Linux', 0), 'Linux');
  assert.equal(api.callPlatform('iPhone', 5), 'iPhone');
  assert.equal(api.callPlatform('', 0), 'Browser');
});
test('a covered stage reduces one sender without touching the camera or other viewers', () => {
  const full = Object.freeze({ height: 720, fps: 24, bitrate: 720000, priority: 'medium' });
  const low = api.coveredVideo(full);
  assert.deepEqual({ ...low }, { height: 144, fps: 4, bitrate: 64000, priority: 'low' });
  const limited = { height: 90, fps: 2, bitrate: 42000, priority: 'low' };
  assert.deepEqual({ ...api.coveredVideo(limited) }, limited);
  assert.equal(api.coveredVideo(undefined), undefined);
  assert.equal(full.height, 720);
});
test('screen codecs use only native capabilities and preserve recovery and legacy codecs', () => {
  const list = [
    'video/VP8',
    'video/rtx',
    'video/VP9',
    'video/ULPFEC',
    'video/red',
    'video/H264',
    'video/H264',
  ].map((mimeType, i) => ({
    mimeType,
    sdpFmtpLine: i === 6 ? 'profile-level-id=42e01f;packetization-mode=1' : '',
  }));
  const source = list.slice();
  const priority = api.coronaPresentationCodecs(source);
  assert.deepEqual(
    priority.map((c) => list.indexOf(c)),
    [6, 5, 2, 0, 1, 3, 4]
  );
  assert.deepEqual(source, list);
  const legacy = list.slice(0, 2);
  assert.deepEqual(api.coronaPresentationCodecs(legacy), legacy);
  let calls = 0;
  const t = {
    setCodecPreferences() {
      calls++;
      throw new Error('Unsupported');
    },
  };
  api.preferVideoCodecs(t, 'display');
  assert.equal(calls, 0);
  api.window.RTCRtpReceiver = { getCapabilities: () => ({ codecs: list }) };
  api.preferVideoCodecs(t, 'video');
  assert.equal(calls, 0);
  api.preferVideoCodecs(t, 'display');
  assert.equal(calls, 1);
});
test('Firefox answers explicitly with VP8 on both slots without filtering H.264 or repair codecs', () => {
  const context = vm.createContext({
    window: { navigator: { userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/162.0' } },
  });
  vm.runInContext(fs.readFileSync('web/src/call-video.js', 'utf8'), context);
  const list = ['H264', 'rtx', 'VP8', 'VP9', 'ulpfec', 'H264', 'red'].map((name) => ({
    mimeType: 'video/' + name,
  }));
  const want = [list[2], list[0], list[1], ...list.slice(3)];
  const accepted = [];
  const receiver = (codecs) => ({ getCapabilities: () => ({ codecs }) });
  const t = {
    setCodecPreferences(values) {
      accepted.push([...values]);
    },
  };
  for (const codecs of [list, want]) {
    context.window.RTCRtpReceiver = receiver(Object.freeze(codecs));
    for (const role of ['video', 'display']) context.preferVideoCodecs(t, role);
  }
  assert.equal(accepted.length, 4);
  for (const result of accepted) {
    assert.deepEqual(result, want);
    result.forEach((value, i) => assert.equal(value, want[i]));
  }
  context.window.RTCRtpReceiver = receiver([list[0]]);
  context.preferVideoCodecs(t, 'video');
  assert.equal(accepted.length, 4);
  context.window.navigator.userAgent = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 FxiOS/142.0';
  context.window.RTCRtpReceiver = receiver(list);
  context.preferVideoCodecs(t, 'video');
  assert.equal(accepted.length, 4);
  context.preferVideoCodecs(t, 'display');
  assert.equal(accepted.at(-1)[0].mimeType, 'video/H264');
});
test('only the congested grid copy gives up pixels, then recovers in steps', () => {
  for (const links of [2, 5]) {
    const viewer = { tier: 0 };
    const healthy = { tier: 0 };
    const budget = (tier) => api.coronaVideoPlan(links, tier, true, true, false).total;
    const step = (metrics) => api.coronaQualityStep(viewer, metrics, budget(0), budget(viewer.tier));
    const height = (peer) => api.coronaGridScreenHeight(720, links, peer.networkTier);
    const original = links === 2 ? 720 : 540;
    const clean = { rtt: 0.02, loss: 0, available: 2 * budget(0) };
    assert.equal(height(viewer), original);
    assert(!step({ loss: 0.09 }), 'a single dip must not resize a stream');
    assert.equal(height(viewer), original);
    assert(!step(clean));
    assert(!step({ rtt: 0.55 }));
    assert(step({ rtt: 0.55 }));
    assert.equal(height(viewer), 540);
    assert(step({ audioLoss: 0.21 }));
    assert.equal(height(viewer), 360);
    assert.equal(height(healthy), original);
    assert(!step({}));
    assert.equal(height(viewer), 360);
    for (const target of [540, original]) {
      assert(!step(clean));
      assert(!step(clean));
      assert(step(clean));
      assert.equal(height(viewer), target);
    }
    assert.equal(viewer.tier, 0);
    assert.equal(viewer.networkTier, 0);
  }
});
test('a CPU warning or manual data saver cannot trigger an emergency screen scale', () => {
  const viewer = { tier: 0 };
  for (let i = 0; i < 5; i++) api.coronaQualityStep(viewer, { cpu: true }, 1150000);
  assert.equal(viewer.tier, 2);
  assert.equal(viewer.networkTier, 0);
  const height = api.coronaVideoPlan(2, 2, true, true, true).display.height;
  assert.equal(api.coronaGridScreenHeight(height, 2, viewer.networkTier), 720);
  assert(api.coronaQualityStep(viewer, { available: 91000 }, 1150000));
  assert.equal(viewer.networkTier, 2, 'new link pressure can arrive at an existing low camera tier');
  assert.equal(api.coronaGridScreenHeight(270, 2, viewer.networkTier), 270);
});
test('only a severely congested dual stream uses the small camera budget', () => {
  for (const links of [2, 3, 4, 5])
    for (const tier of [0, 1, 2]) {
      for (const saver of [true, false]) {
        const base = () => api.coronaVideoPlan(links, saver ? 2 : tier, true, true, saver);
        const grid = base(),
          fullCamera = base(),
          single = api.coronaVideoPlan(links, tier, true, false, saver);
        api.adaptPresentationLink(grid, links, tier, { grid: true, cameraExpanded: false, saver });
        api.adaptPresentationLink(fullCamera, links, tier, { grid: true, cameraExpanded: true, saver });
        api.adaptPresentationLink(single, links, tier, { grid: true, cameraExpanded: false, saver });
        assert.equal(single.video, single.display);
        assert.equal(single.display.bitrate, single.total);
        assert.deepEqual(fullCamera.video, base().video);
        assert.equal(grid.total, grid.video.bitrate + grid.display.bitrate);
        assert(grid.total <= base().total);
        if (links < 4 || tier !== 2) {
          assert.deepEqual(grid.video, base().video);
          assert.equal(grid.display.priority, undefined);
        } else {
          assert(grid.total * links <= 640000);
          assert.equal(grid.video.height, 120);
          assert.equal(grid.video.priority, 'very-low');
          assert.equal(grid.display.height, 240);
          assert.equal(grid.display.fps, saver ? 10 : 12);
          assert.equal(grid.display.priority, 'medium');
          assert.equal(grid.display.preference, 'maintain-framerate');
        }
      }
    }
});
test('only sustained screen encoder pressure scales a large room thumbnail', () => {
  const peer = { pressure: {} };
  let time = 0;
  const sample = (cpu) => {
    time += 1000;
    const display = { source: 12, frames: time / 50, work: time / 100000, time, cpu };
    api.updateEncoderPressure(peer, { outgoing: { display } });
  };
  function target(links, grid = true, tier = 0) {
    const plan = api.coronaVideoPlan(links, tier, true, true, false);
    api.adaptPresentationLink(plan, links, tier, {
      grid,
      encoderLimited: peer.pressure.display?.limited,
    });
    return plan.display.height;
  }
  sample(false);
  sample(true);
  assert.equal(target(5), 540);
  sample(true);
  assert.equal(target(2), 1080);
  assert.equal(target(3), 540);
  assert.equal(target(4), 450);
  assert.equal(target(5), 450);
  assert.equal(target(5, false), 720);
  assert.equal(target(5, true, 2), 240);
  for (let i = 0; i < 4; i++) sample(false);
  assert.equal(target(5), 450);
  sample(false);
  assert.equal(target(5), 540);
});
test('a focused document keeps extra detail within the congested connection budget', () => {
  for (const links of [1, 2, 3, 4, 5])
    for (const dual of [false, true]) {
      const profile = (tier, grid = false, saver = false) => {
        const plan = api.coronaVideoPlan(links, saver ? 2 : tier, true, dual, saver);
        api.adaptPresentationLink(plan, links, tier, { grid, cameraExpanded: false, saver });
        return plan;
      };
      const grid = profile(2, true),
        full = profile(2),
        healthy = profile(0);
      assert.deepEqual(healthy, api.coronaVideoPlan(links, 0, true, dual, false));
      assert(full.display.height > grid.display.height);
      assert(full.display.height < healthy.display.height);
      assert(full.display.height <= profile(1).display.height);
      assert(full.display.bitrate >= grid.display.bitrate);
      assert.equal(full.total, full.display.bitrate + (dual ? full.video.bitrate : 0));
      assert(full.total * links <= 950000);
      assert(profile(2, false, true).display.fps <= 10);
      if (links === 5 && dual) {
        assert.equal(full.display.bitrate, 164000);
        assert.equal(full.display.priority, 'medium');
        assert.equal(full.video.priority, 'very-low');
      }
    }
});
test('priority changes are applied once and reset with the healthy profile', async () => {
  const sender = fakeSender('full');
  const constrained = { ...plan, priority: 'medium' };
  assert.notEqual(api.videoProfileKey(sender.track, constrained), api.videoProfileKey(sender.track, plan));
  assert((await api.setVideoLimits(sender, constrained)).complete);
  assert.equal(sender.getParameters().encodings[0].priority, 'medium');
  assert((await api.setVideoLimits(sender, plan)).complete);
  assert.equal(sender.getParameters().encodings[0].priority, 'low');
});
test('motion and slides have separate pressure and individual observations', () => {
  const measurements = new Map([
    [
      'camera',
      {
        id: 'a',
        mid: '1',
        kind: 'video',
        type: 'outbound-rtp',
        timestamp: 0,
        ssrc: 10,
        framesEncoded: 13,
        totalEncodeTime: 0,
        qualityLimitationReason: 'cpu',
        bytesSent: 100,
        frameHeight: 180,
      },
    ],
    [
      'screen',
      {
        id: 'b',
        mid: '2',
        kind: 'video',
        type: 'outbound-rtp',
        timestamp: 0,
        ssrc: 11,
        framesEncoded: 10,
        totalEncodeTime: 0,
        qualityLimitationReason: 'none',
        bytesSent: 100,
        frameHeight: 540,
      },
    ],
    ['watch', { mid: '2', kind: 'video', type: 'inbound-rtp', framesPerSecond: 0, frameHeight: 540 }],
    ['person', { mid: '1', kind: 'video', type: 'inbound-rtp', framesPerSecond: 18, frameHeight: 180 }],
  ]);
  const slots = new Map([
    ['1', 'video'],
    ['2', 'display'],
  ]);
  const state = { pressure: {} };
  const read = () => api.coronaMetrics(measurements, slots);
  assert.equal(read().incoming.display.fps, 0);
  assert.equal(read().incoming.video.fps, 18);
  assert.equal(read().outgoing.display.cpu, false);
  assert.equal(read().outgoing.display.bytes, 100);
  assert.equal(read().cpu, false);
  api.updateEncoderPressure(state, read());
  function step() {
    for (const name of ['screen', 'camera']) {
      const data = measurements.get(name);
      data.timestamp += 1000;
      data.framesEncoded += 10;
      data.totalEncodeTime += 0.02;
    }
    return api.updateEncoderPressure(state, read());
  }
  assert.equal(step(), false);
  assert.equal(step(), true);
  assert.equal(state.pressure.video.limited, true);
  const plan = api.coronaVideoPlan(2, 0, true, true, false);
  const pixels = plan.display.height,
    threshold = plan.display.fps;
  api.adaptToEncoders(plan, state.pressure, true);
  assert.equal(plan.video.height, 180);
  assert.equal(plan.display.height, pixels);
  assert.equal(plan.display.fps, threshold);
  measurements.get('camera').qualityLimitationReason = 'none';
  for (let i = 0; i < 4; i++) assert.equal(step(), false);
  assert.equal(step(), true);
  assert.equal(state.pressure.video.limited, false);
  // Replacing a track invalidates previous samples.
  const screen = measurements.get('screen');
  screen.ssrc = 12;
  screen.totalEncodeTime = 21;
  step();
  assert.equal(state.pressure.display.hot, 0);
  // A static screen is not CPU pressure.
  api.updateEncoderPressure(state, read());
  assert.equal(state.pressure.display.limited, false);
});
test('thumbnail limits cannot shrink a single legacy presentation', () => {
  const plan = api.coronaVideoPlan(5, 0, true, false, false);
  const initial = plan.display.height;
  api.adaptToEncoders(plan, { video: { limited: true } }, true);
  assert.equal(plan.video.height, initial);
  assert.equal(plan.video.fps, 16);
});
const plan = { height: 540, bitrate: 340000, fps: 24, preference: 'maintain-resolution' };
function fakeSender(mode) {
  let params = { encodings: [{}] },
    updates = 0;
  return {
    track: { readyState: 'live', getSettings: () => ({ width: 720, height: 1280 }) },
    getParameters() {
      return structuredClone(params);
    },
    async setParameters(value) {
      updates++;
      if (mode === 'legacy' && value.encodings[0].maxFramerate) throw Error('encoding unsupported');
      if (mode === 'encoding' && value.degradationPreference) throw Error('preference unsupported');
      params = value;
    },
    attempts() {
      return updates;
    },
  };
}
test('fallback makes a fresh parameters transaction and reports actual support', async () => {
  for (const [mode, count] of [
    ['full', 1],
    ['encoding', 2],
    ['legacy', 3],
  ]) {
    const sender = fakeSender(mode);
    const result = await api.setVideoLimits(sender, plan);
    assert.equal(result.complete, mode !== 'legacy');
    assert.equal(result.mode, mode === 'legacy' ? 'bitrate' : mode);
    assert.equal(sender.attempts(), count);
    assert.equal(sender.getParameters().encodings[0].maxBitrate, plan.bitrate);
    if (mode !== 'legacy') assert.equal(sender.getParameters().encodings[0].scaleResolutionDownBy, 4 / 3);
  }
  const replaced = fakeSender();
  replaced.setParameters = async function () {
    this.track = null;
  };
  assert.equal(await api.setVideoLimits(replaced, plan), null);
  assert.equal(await api.setVideoLimits({ track: null }, plan), null);
});

test('a focused camera keeps the normal capture while other viewers use tiles', () => {
  for (let links = 1; links <= 5; links++) {
    for (const n of [0, 1, 2]) {
      const expected = n < 2 || links < 2 ? 0 : links >= 4 ? 180 : 270;
      const normal = api.coronaCapturePlan(links, false, false);
      const tile = api.coronaTileHeight(links, n, false);
      assert.equal(tile, expected);
      const standard = api.coronaVideoPlan(links, 0, false, false, false).video;
      assert.equal(normal.frameRate.ideal, standard.fps);
      assert.equal(normal.height.ideal, standard.height);
      assert.equal(api.coronaTileHeight(links, n, true), 0);
      for (const tier of [0, 1, 2]) {
        const original = api.coronaVideoPlan(links, tier, false, false, false).video;
        const scaled = api.coronaCameraTarget(original, tile);
        assert.equal(scaled.bitrate, original.bitrate);
        assert.equal(scaled.fps, original.fps);
        assert.equal(scaled.height, Math.min(expected || Infinity, original.height));
      }
    }
  }
});
test('a late selection cannot replace a newer focus or leave an expanded sender behind', async () => {
  const requested = [],
    replies = [];
  const choose = api.coronaDetailWriter(
    (value) =>
      new Promise((resolve) => {
        requested.push(value);
        replies.push(resolve);
      })
  );
  const first = choose('full');
  await choose('grid');
  await choose('full');
  await choose('grid');
  assert.deepEqual(requested, ['full']);
  replies.shift()(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requested, ['full', 'grid']);
  replies.shift()(true);
  await first;
  await choose('grid');
  assert.equal(replies.length, 0);
  const failed = choose('full');
  replies.shift()(false);
  await failed;
  const again = choose('full');
  replies.shift()(true);
  await again;
  assert.deepEqual(requested, ['full', 'grid', 'full', 'full']);
});

test('a lost grid restore gets one retry on a healthy poll, only for the affected viewer', async () => {
  for (const links of [2, 5]) {
    const sent = [];
    let online = true;
    const choices = Array.from({ length: links }, (_, id) =>
      api.coronaDetailWriter(async (value) => {
        sent.push([id, value]);
        return online;
      })
    );
    const poll = () => Promise.all(choices.map((choose) => choose.recover()));
    await choices[0]('full');
    await choices[1]('full');
    online = false;
    await choices[0]('grid');
    online = true;
    await poll();
    await poll();
    assert.deepEqual(sent, [
      [0, 'full'],
      [1, 'full'],
      [0, 'grid'],
      [0, 'grid'],
    ]);
    online = false;
    await choices[1]('grid');
    await poll();
    await poll();
    assert.deepEqual(sent.slice(4), [
      [1, 'grid'],
      [1, 'grid'],
    ]);
  }
});

test('a focus change during a restore retry wins without parallel writes', async () => {
  const sent = [];
  let release;
  const choose = api.coronaDetailWriter(async (value) => {
    sent.push(value);
    if (sent.length === 2) return false;
    if (sent.length === 3) return new Promise((resolve) => (release = resolve));
    return true;
  });
  await choose('full');
  await choose('grid');
  const pending = choose.recover();
  await choose.recover();
  await choose('full');
  assert.deepEqual(sent, ['full', 'grid', 'grid']);
  release(true);
  await pending;
  await choose.recover();
  assert.deepEqual(sent, ['full', 'grid', 'grid', 'full']);
});

// The ceiling applies to one viewer, after three independent samples of real demand.
function screenRun({ links = 5, dual = true, grid = true } = {}) {
  const peer = { pressure: {}, tier: 0 };
  const makePlan = () => {
    const plan = api.coronaVideoPlan(links, 0, true, dual, false);
    api.adaptPresentationLink(plan, links, 0, { grid });
    return plan;
  };
  const plan = makePlan();
  function observe(tick, { measurements = {}, stream = {}, enabled = true, demand = 1 } = {}) {
    const display = {
      time: tick * 1000,
      frames: tick * 24,
      source: 37,
      bytes: Math.floor((plan.display.bitrate * tick * demand) / 8),
      ...stream,
    };
    const metrics = {
      outgoing: { display },
      rtt: 0.03,
      loss: 0,
      audioLoss: 0,
      available: 2000000,
      ...measurements,
    };
    return api.updatePresentationHeadroom(peer, metrics, plan, links, enabled);
  }
  function actual() {
    const result = makePlan();
    api.applyPresentationHeadroom(result, peer.headroom, links);
    return result;
  }
  return { peer, plan, observe, actual };
}

test('spare capacity needs sustained demand and expires after a quiet page', () => {
  const { plan, peer, observe, actual } = screenRun();
  assert.equal(plan.total, 460000);
  for (const tick of [0, 0, 1, 1.3, 2, 2.1]) {
    assert.equal(observe(tick), false);
    assert.deepEqual(actual(), plan);
  }
  assert.equal(observe(3), true);
  assert(actual().display.bitrate > plan.display.bitrate);
  assert.deepEqual(actual().video, plan.video);
  assert.equal(observe(4, { measurements: { rtt: 0.19, loss: 0.02 } }), false);
  assert.equal(peer.headroom.active, true, 'a small fluctuation should not make a sender oscillate');
  const idle = { stream: { frames: 96, bytes: peer.headroom.sample.bytes } };
  for (const tick of [5, 6, 7, 8]) {
    assert.equal(observe(tick, idle), false);
    assert.equal(peer.headroom.active, true);
  }
  assert.equal(observe(9, idle), true);
  assert.deepEqual(actual(), plan);
  for (let tick = 10; tick < 20; tick++) assert.equal(observe(tick, { demand: 0.35 }), false);
  assert.deepEqual(actual(), plan);
});

test('one viewer cannot raise another budget, starve speech or outrun the aggregate cap', () => {
  for (const links of [1, 2, 3, 4, 5, 6, 9, 16])
    for (const dual of [true, false])
      for (const grid of [true, false]) {
        const { plan, peer, observe, actual } = screenRun({ links, dual, grid });
        const neighbor = screenRun({ links, dual, grid });
        for (let i = 0; i < 5; i++) observe(i);
        const result = actual();
        assert.deepEqual(neighbor.actual(), plan);
        assert.equal(result.total, result.display.bitrate + (dual ? result.video.bitrate : 0));
        if (dual) assert.deepEqual(result.video, plan.video);
        else assert.equal(result.video, result.display);
        assert(result.total * links <= 4000000);
        if (links <= 2) assert.deepEqual(result, plan);
        if (links === 5) assert(result.display.bitrate > plan.display.bitrate);
        const other = neighbor.actual();
        api.applyPresentationHeadroom(other, peer.headroom, links + 1);
        assert.deepEqual(other, plan);
      }
});

test('switching view size or enabling a camera requires a fresh bandwidth measurement', () => {
  const links = 4;
  for (const dual of [true, false]) {
    const grid = screenRun({ links, dual, grid: dual });
    for (let i = 0; i < 4; i++) grid.observe(i);
    assert.equal(grid.peer.headroom.active, true);
    const larger = screenRun({ links, dual: true, grid: false });
    larger.peer.headroom = grid.peer.headroom;
    assert.deepEqual(larger.actual(), larger.plan);
    larger.observe(4, { measurements: { available: 1050000 } });
    assert.deepEqual(larger.actual(), larger.plan);
    for (let i = 5; i < 8; i++) larger.observe(i);
    assert.deepEqual(larger.actual(), larger.plan);
    larger.observe(8);
    assert(larger.actual().total > larger.plan.total);
  }
});

test('saving, poor estimates, changing the display and CPU pressure withdraw spare capacity immediately', () => {
  for (const trouble of [
    { enabled: false },
    { tier: 1 },
    { tier: 2 },
    { pressure: { video: { limited: true } } },
    { pressure: { display: { limited: true } } },
    { measurements: { cpu: true } },
    { stream: { cpu: true } },
    { measurements: { available: 730000 } },
    { measurements: { available: undefined } },
    { measurements: { rtt: 0.4 } },
    { measurements: { rtt: NaN } },
    { measurements: { loss: 0.035 } },
    { measurements: { audioLoss: 0.03 } },
    { measurements: { loss: undefined, audioLoss: undefined } },
    { measurements: { outgoing: {} } },
    { stream: { source: 95 } },
    { stream: { bytes: undefined } },
    { stream: { time: 0 } },
    { stream: { time: 9000 } },
    { stream: { bytes: 50 } },
    { stream: { frames: 3 } },
    { stream: { frames: NaN } },
    { stream: { source: null } },
    { stream: { bytes: Infinity } },
  ]) {
    const { plan, peer, observe, actual } = screenRun();
    for (let tick = 0; tick <= 3; tick++) observe(tick);
    assert.equal(peer.headroom.active, true);
    if (trouble.tier) peer.tier = trouble.tier;
    if (trouble.pressure) peer.pressure = trouble.pressure;
    assert.equal(observe(4, trouble), true, JSON.stringify(trouble));
    assert.deepEqual(actual(), plan);
    assert.equal(observe(5), false);
  }
  const { observe, actual, plan } = screenRun();
  for (let tick = 0; tick < 8; tick++) observe(tick, { measurements: { available: 750000 } });
  assert.deepEqual(actual(), plan, 'do not expand on a marginal connection');
});

test('one scale keeps both axes even for wide windows, phone shares and thumbnail cameras', () => {
  const factor = (width, height, target) =>
    api.videoScale({ getSettings: () => ({ width, height }) }, target);
  assert.equal(factor(1280, 720, 540), 4 / 3);
  assert.equal(factor(640, 360, 720), 1);
  assert.equal(factor(0, 0, 180), 1);
  assert.equal(factor(1, 1, 1), 1);
  assert.equal(api.videoScale({}, 480), 1);
  const pair = factor(1280, 720, 480);
  assert.deepEqual([Math.round(1280 / pair), Math.round(720 / pair)], [854, 480]);
  for (const [w, h] of [
    [1280, 720],
    [720, 1280],
    [591, 1280],
    [590, 1280],
    [1512, 982],
    [1920, 1080],
    [320, 568],
    [1755, 1756],
    [1281, 719],
    [2560, 1440],
    [3840, 2160],
    [1440, 900],
  ]) {
    for (const limit of [120, 180, 240, 270, 360, 450, 480, 486, 504, 540, 720, 900, 1080]) {
      const down = factor(w, h, limit);
      assert(down >= 1 && Number.isFinite(down));
      assert.equal(down, factor(h, w, limit));
      const a = Math.round(w / down),
        b = Math.round(h / down);
      assert(a <= w && b <= h && a % 2 === 0 && b % 2 === 0, [w, h, limit, a, b].join(' / '));
      assert.equal(Math.min(a, b), Math.floor(Math.min(w, h, limit) / 2) * 2);
    }
  }
});

test('a late native size or rotation retunes the same sender only when needed', () => {
  let size = { width: 0, height: 0 };
  const source = { id: 'window', getSettings: () => size };
  const plan = { height: 540, fps: 24, bitrate: 340000, preference: 'maintain-resolution' };
  const profile = { signature: api.videoProfileKey(source, plan), complete: true };
  const due = (now) => api.videoProfileDue(profile, source, plan, now);
  assert(!due(100));
  size = { width: 1280, height: 720 };
  assert(due(101));
  profile.signature = api.videoProfileKey(source, plan);
  size = { width: 720, height: 1280 };
  assert(!due(102));
  size = { width: 900, height: 1600 };
  assert(due(103));
  profile.signature = api.videoProfileKey(source, plan);
  profile.complete = false;
  profile.retryAfter = 15000;
  assert(!due(14999));
  assert(due(15000));
  source.readyState = 'ended';
  assert(!due(15001));
});

test('a late ICE report cannot replace a newer route or a disconnected session', async () => {
  const pending = [],
    labels = [];
  const peer = {
    pc: {
      getStats: () => new Promise((resolve) => pending.push(resolve)),
      getTransceivers: () => [{ mid: '2', receiver: { track: { id: 'slide' } } }],
    },
  };
  const measure = (now) =>
    api.readConnectionMetrics(
      peer,
      () => 'display',
      () => labels.push(peer.route),
      now
    );
  const report = (endpoint) =>
    new Map([
      ['t', { type: 'transport', selectedCandidatePairId: 'p' }],
      ['p', { localCandidateId: 'l', remoteCandidateId: 'r' }],
      ['l', { candidateType: 'host' }],
      ['r', { candidateType: endpoint }],
      ['track', { type: 'inbound-rtp', kind: 'video', trackIdentifier: 'slide', framesPerSecond: 24 }],
    ]);
  const old = measure(0);
  assert.equal(measure(400), old, 'nearby readers share a single request');
  peer.reading = null;
  const newer = measure(401);
  assert.equal(pending.length, 2);
  pending[1](report('relay'));
  const current = await newer;
  assert.equal(current.route, 'TURN');
  assert.equal(current.incoming.display.fps, 24);
  pending[0](report('host'));
  assert.equal(await old, current);
  const disconnected = measure(2000);
  peer.reading = null;
  pending[2](report('host'));
  assert.equal((await disconnected).route, undefined);
  const closed = measure(3000);
  peer.closed = true;
  pending[3](report('host'));
  assert.equal((await closed).route, undefined);
  assert.deepEqual(labels, ['TURN']);
});
