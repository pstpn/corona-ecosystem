const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scope = vm.createContext({});
for (const name of ['call-video', 'rtc'])
  vm.runInContext(fs.readFileSync('web/src/' + name + '.js', 'utf8'), scope);

assert.equal(scope.coronaVoiceLevel(0), 0);
assert.equal(scope.coronaVoiceLevel(0.001), 0);
assert(scope.coronaVoiceLevel(0.003) > 0.18);
assert.equal(scope.coronaVoiceLevel(0.5), 1);
assert(scope.coronaVoiceLevel(0, 0.8) < 0.8 && scope.coronaVoiceLevel(0, 0.8) > 0);
assert.equal(scope.coronaVolume([0, 0]), 0);
assert.equal(scope.coronaVolume([-0.25, 0.25]), 0.25);
assert.equal(scope.coronaMeterScale(0), 0);
assert.equal(scope.coronaMeterScale(1), 1);
assert.equal(scope.coronaMeterScale(1.2), 1);
assert.ok(scope.coronaMeterScale(0.01) > 0.3, 'quiet speech should move the level bar');

for (const [connectionState, iceConnectionState, ready] of [
  ['connecting', 'connected', false],
  ['new', 'completed', false],
  ['failed', 'completed', false],
  ['closed', 'connected', false],
  ['connected', 'failed', false],
  ['connected', 'disconnected', false],
  ['connected', 'completed', true],
  [undefined, 'connected', true],
  [undefined, 'completed', true],
  [undefined, 'checking', false],
]) {
  assert.equal(scope.coronaTransportConnected({ connectionState, iceConnectionState }), ready);
}

const state = { tier: 0 };
const apply = (metric, count = 1) => {
  for (let i = 0; i < count; i++)
    scope.coronaQualityStep(state, metric, 1350000, [1350000, 891000, 235000][state.tier]);
  return state.tier;
};
const clear = { loss: 0, rtt: 0.04, available: 2700000, limited: true };
assert.equal(apply(clear, 6), 0, 'an encoder cap does not imply congestion');
assert.equal(apply({ limited: true }, 3), 0, 'missing network observations');
assert.equal(apply({ available: 740000 }), 0, 'a single dip');
assert.equal(apply(clear, 1), 0);
assert.equal(apply({ rtt: 0.65 }, 2), 1, 'sustained latency');
assert.equal(apply({ loss: 0.11 }, 2), 2, 'sustained loss');
assert.equal(apply(clear, 2), 2, 'slow recovery');
assert.equal(apply(clear), 1);
assert.equal(apply(clear, 3), 0);
assert.equal(apply({ available: 220000 }), 2, 'critical path capacity');
assert.equal(apply({ rtt: 0.12 }, 6), 0, 'browser without capacity estimates');
assert.equal(apply({ cpu: true }, 2), 1, 'sustained encoder CPU pressure');
assert.equal(apply({ available: 250000 }), 2);
assert.equal(apply({ available: 350000, loss: 0.01, rtt: 0.07 }, 6), 2, 'avoid increasing on a narrow path');
assert.equal(apply({ available: 590000, loss: 0, rtt: 0.01 }, 3), 1, 'move beyond a low cap');
assert.equal(apply({ available: 1140000, loss: 0, rtt: 0.01 }, 3), 0, 'try full resolution after recovery');
assert.equal(
  apply({ audioLoss: 0.19, loss: 0, rtt: 0.08 }),
  2,
  'protect speech even before video reports loss'
);
assert.equal(apply(clear, 6), 0);
const fixture = new Map([
  ['transport', { type: 'transport', selectedCandidatePairId: 'chosen' }],
  [
    'chosen',
    {
      type: 'candidate-pair',
      currentRoundTripTime: 0.01,
      localCandidateId: 'left',
      remoteCandidateId: 'right',
      availableOutgoingBitrate: 1500000,
    },
  ],
  ['left', { type: 'local-candidate', candidateType: 'host' }],
  ['right', { type: 'remote-candidate', candidateType: 'relay' }],
  ['audio', { type: 'remote-inbound-rtp', kind: 'audio', fractionLost: 0.004, roundTripTime: 0.007 }],
  [
    'video',
    {
      type: 'outbound-rtp',
      kind: 'video',
      frameHeight: 720,
      qualityLimitationReason: 'bandwidth',
      bytesSent: 20,
      framesEncoded: 13,
    },
  ],
]);
const stats = scope.coronaMetrics(fixture);
assert.equal(stats.route, 'TURN');
fixture.delete('right');
assert.equal(
  scope.coronaMetrics(fixture).route,
  '',
  'do not infer a direct route if a browser hides a candidate'
);
fixture.set('right', { type: 'remote-candidate', candidateType: 'srflx' });
assert.equal(scope.coronaMetrics(fixture).route, 'direct');
assert.equal(stats.rtt, 0.01);
assert.equal(stats.available, 1500000);
assert.equal(stats.frames, 13);
assert.equal(stats.height, 720);
assert.equal(stats.audioLoss, 0.004);
assert.equal(stats.loss, undefined);
assert(stats.limited);
// A slow audio path and an explicit zero capacity must not be hidden by
// good video or transport samples, regardless of report iteration order.
assert.equal(scope.coronaLoss({ audioLoss: 0.25, loss: 0 }), 0.25);
assert.equal(scope.coronaLoss({}), undefined);
fixture.set('audio', { type: 'remote-inbound-rtp', kind: 'audio', roundTripTime: 0.83 });
fixture.set('videoReception', { type: 'remote-inbound-rtp', kind: 'video', roundTripTime: 0.44 });
for (const map of [fixture, new Map([...fixture.entries()].reverse())])
  assert.equal(scope.coronaMetrics(map).rtt, 0.83);
assert.equal(apply({ available: 0, rtt: 0.03 }, 6), 2);
assert.equal(apply(clear, 6), 0);

const track = {},
  speaker = {};
const packet = (count) => ({ count, source: 11 });
const read = (prior, sent, received, clock, mic = track) =>
  scope.coronaAudioHealth(prior, {
    mic,
    speaker,
    clock,
    sent: sent == null ? null : packet(sent),
    received: packet(received),
  });
let health = read(null, 10, 5, 0);
health = read(health, 10, 6, 0.1);
health = read(health, 10, 7, 0.2);
assert.equal(health.sendStalls, 2);
assert.equal(health.playStalls, 0);
health = read(health, null, 8, 0.2);
assert.equal(health.sendStalls, 0);
assert.equal(health.playStalls, 1);
health = read(health, 13, 8, 0.2);
assert.equal(health.playStalls, 0);
assert.equal(health.receiveStalls, 1);
assert.equal(read(health, 13, 9, 0.3, {}).sendStalls, 0);
assert.equal(read(health, 13, 9, 0.3, null).sendStalls, 0);
assert.equal(scope.coronaProgress(packet(3), packet(1)), null);
assert.equal(scope.coronaProgress(packet(3), { source: 2, count: 4 }), null);
assert.equal(scope.coronaAudioSample(new Map(), 'send'), null);
console.log('Call policy, independent audio clocks, quality recovery and route counters passed.');

for (let links = 1; links <= 5; links++) {
  for (const sharing of [false, true]) {
    for (const saving of [false, true]) {
      const target = scope.coronaCapturePlan(links, saving, sharing);
      const budget = scope.coronaVideoPlan(links, saving ? 2 : 0, sharing, true, saving);
      assert.equal(target.height.ideal, budget.video.height);
      assert.equal(target.frameRate.ideal, budget.video.fps);
      assert.equal(target.width.ideal / target.height.ideal, 16 / 9);
    }
  }
  for (const tier of [0, 1, 2]) {
    const plan = scope.coronaVideoPlan(links, tier, true, true, false);
    assert.equal(plan.video.bitrate + plan.display.bitrate, plan.total);
    assert(plan.total * links <= (tier === 2 ? 950000 : 2300000));
    assert(plan.display.bitrate > plan.video.bitrate);
    assert(plan.display.height >= 720 && plan.video.height <= 360);
    assert.equal(scope.coronaVideoPlan(links, tier, true, false, false).total, plan.total);
  }
}
