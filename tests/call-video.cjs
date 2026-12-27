const fs = require('node:fs'),
  vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const api = vm.createContext({ window: {} });
for (const f of ['call-video', 'rtc']) vm.runInContext(fs.readFileSync('web/src/' + f + '.js', 'utf8'), api);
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
  api.preferPresentationCodecs(t);
  assert.equal(calls, 0);
  api.window.RTCRtpReceiver = { getCapabilities: () => ({ codecs: list }) };
  api.preferPresentationCodecs(t);
  assert.equal(calls, 1);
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
