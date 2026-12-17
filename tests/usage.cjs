// The server exposes cumulative CPU time, including on multi-core machines.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync('web/src/usage.js', 'utf8'), context);

const samples = [];
function record(uptimeMs, cpuMs) {
  context.recordUsage(samples, { uptimeMs, cpuMs, memoryBytes: 4096 });
  return samples.at(-1).cpu;
}

assert.equal(record(1000, 100), null);
assert.equal(record(2000, 1600), 150, 'a process can use multiple cores');
assert.equal(record(3000, 1600), 0);
assert.equal(record(4000, null), null);
assert.equal(record(5000, 1700), null, 'a missing observation breaks the interval');
assert.equal(record(26000, 2000), null, 'do not bridge a long gap');
assert.equal(samples.length, 1);
assert.equal(record(1, 0), null, 'the host restarted');
assert.equal(samples.length, 1);
for (let seconds = 1; seconds <= 150; seconds++) record(seconds * 1000, seconds * 250);
assert.equal(samples.length, 120);
assert.equal(record(165000, 41000), (100 * 3500) / 15000);
assert.equal(samples[0].time, 45000);
console.log('Server usage samples, restarts and history bounds passed');
