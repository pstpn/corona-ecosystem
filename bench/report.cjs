// Produce portable, aggregate measurements from the separate benchmark runs.
// Only allow-listed counters are included. No raw application or session data.
const fs = require('node:fs'),
  path = require('node:path');
const assert = require('node:assert/strict');
const load = (file) =>
  JSON.parse(fs.readFileSync(path.resolve(process.argv[2] || '.', file + '.json'), 'utf8'));
const number = (n) => Number(n.toFixed(3));
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i] + sorted[i - 1]) / 2;
};
function summarize(experiment) {
  const { outcomes, samples, seconds, voiceOnly, browser, cpu, platform, impairment } = load(experiment);
  const groups = new Map();
  for (const entry of outcomes) {
    const key = entry.variant + '/' + entry.people;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const rows = [];
  for (const items of groups.values()) {
    const { people, variant } = items[0];
    assert.equal(items.length, samples);
    assert.deepEqual(
      items.map((item) => item.trial).toSorted((a, b) => a - b),
      Array.from({ length: samples }, (_, i) => i + 1)
    );
    const completed = items.filter((item) => !item.failed);
    const failed = items.length - completed.length;
    if (!completed.length) {
      rows.push({ people, variant, failed });
      continue;
    }
    const q = (key) => number(median(completed.map((item) => item[key])));
    const common = [
      'firstMs',
      'firstAudioMs',
      'upAudioKbps',
      'audioJitterMs',
      'audioConcealPct',
      'lossPct',
      'totalPeerConnections',
    ];
    const video = [
      'firstVideoMs',
      'upVideoKbps',
      'receiveFps',
      'minReceiveFps',
      'encodeMsPerSecond',
      'freezes',
      'frozenSeconds',
    ];
    const keys = voiceOnly ? common : common.concat(video);
    const counters = Object.fromEntries(keys.map((k) => [k, q(k)]));
    const summary = { variant, people, failed, completed: completed.length, median: counters };
    summary.firstRangeMs = [
      Math.min(...completed.map((t) => t.firstMs)),
      Math.max(...completed.map((t) => t.firstMs)),
    ];
    if (!voiceOnly) summary.endSizes = [...new Set(completed.flatMap((t) => t.dimensions))];
    if (impairment) {
      summary.recovery = completed.map((t) => {
        const values = t.telemetry.map((batch) => batch[0]?.receiver?.height || 0);
        const first = values.findIndex((height, i) => i >= impairment.end && height >= 720);
        const allocation = t.telemetry.map((batch) => Math.round((batch[0]?.max || 0) / 1000));
        return {
          trial: t.trial,
          secondsTo720: first < 0 ? null : first - impairment.end,
          packets: t.shaped.packets,
          loss: t.shaped.loss,
          queueDrops: t.shaped.queueDrops,
          freezes: t.freezes,
          audioConcealPct: t.audioConcealPct,
          height: values,
          capKbps: allocation,
        };
      });
    }
    if (failed) summary.failedTrials = items.filter((item) => item.failed).map((item) => item.trial);
    summary.trials = completed.map((t) => [t.trial, ...keys.map((k) => t[k])]);
    rows.push(summary);
  }
  return {
    browser,
    cpu,
    platform,
    samples,
    seconds,
    voiceOnly,
    impairment,
    trialColumns: ['trial', ...Object.keys(rows.find((r) => r.median).median)],
    rows,
  };
}
const result =
  process.argv[3] === '--calls'
    ? {
        video: summarize('camera'),
        audio: summarize('audio'),
        recovery: summarize('recovery'),
      }
    : {
        video: summarize('calls-final'),
        audio: summarize('voice-final'),
        recovery: summarize('weak-main'),
        search: load('search-main'),
        fromContent: load('routing-content'),
        fromPhrases: load('routing-queries'),
        server: load('server-main'),
      };
console.log(
  JSON.stringify(result, null, 2).replace(
    /\[\n\s+([\d.\-,\n ]+)\n\s+\]/g,
    (_, s) => '[' + s.replace(/\s+/g, ' ') + ']'
  )
);
