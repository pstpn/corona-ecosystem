// Read benchmark input from a private pipe. Do not write document text or queries.
const fs = require('node:fs');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const assert = require('node:assert/strict');
const MiniSearch = require('minisearch');
const FlexSearch = require('flexsearch');
const { documents, training, queries, rounds } = JSON.parse(fs.readFileSync(0, 'utf8'));
const wasm = new WebAssembly.Module(fs.readFileSync(path.resolve(__dirname, '../search/index.wasm')));
const corpus = documents.map((body, id) => ({ body, id }));
const tokenize = (text) =>
  text.split(' ').filter((token) => token.length > 1 && Buffer.byteLength(token) <= 128);

function corona(data, compiled = wasm) {
  const api = new WebAssembly.Instance(compiled).exports;
  const write = (s) => {
    const bytes = Buffer.from(s);
    const position = api.reserve(bytes.length);
    new Uint8Array(api.memory.buffer, position, bytes.length).set(bytes);
  };
  write(data.map((s) => s + '\n').join('') + documents.map((text) => '2\t' + text + '\n').join(''));
  assert.equal(api.build(data.length), documents.length);
  return (query) => {
    write(query);
    const p = api.find(0, 0);
    const v = new DataView(api.memory.buffer, p);
    return Array.from({ length: v.getUint32(12, true) }, (_, i) => v.getUint32(20 + 16 * i, true));
  };
}
const engines = {
  Corona: () => corona([]),
  'Corona + phrases': () => corona(training),
  MiniSearch: () => {
    const index = new MiniSearch({ fields: ['body'], tokenize, processTerm: (s) => s });
    index.addAll(corpus);
    return (query) =>
      index
        .search(query, { combineWith: 'OR', prefix: false, fuzzy: false })
        .slice(0, 48)
        .map((hit) => hit.id);
  },
  FlexSearch: () => {
    const index = new FlexSearch.Index({ tokenize: 'strict', encode: tokenize, cache: false });
    for (const { body, id } of corpus) index.add(id, body);
    return (query) => index.search(query, { limit: 48, suggest: true });
  },
};
if (process.env.CORONA_BEFORE_ROOT) {
  const before = new WebAssembly.Module(
    fs.readFileSync(path.resolve(process.env.CORONA_BEFORE_ROOT, 'search/index.wasm'))
  );
  engines.Before = () => corona([], before);
}
const raw = Object.keys(engines).map(() => ({ times: [], runs: [] }));
const names = Object.keys(engines);
const metric = (rows, q) => rows.toSorted((a, b) => a - b)[Math.ceil(rows.length * q) - 1];
const topics = queries.filter(([, ids]) => ids.length > 0).length;
assert(topics > 0);
function trial(i, round) {
  const name = names[i],
    out = raw[i];
  global.gc?.();
  const start = performance.now(),
    search = engines[name]();
  const build = performance.now() - start;
  for (const q of training.slice(-100)) search(q);
  let hit = 0,
    top = 0,
    rr = 0,
    empty = 0;
  const trialTimes = [];
  for (let k = 0; k < queries.length; k++) {
    const [q, labels] = queries[(k + round * 317) % queries.length];
    const before = performance.now();
    const ids = search(q);
    const elapsed = performance.now() - before;
    trialTimes.push(elapsed);
    assert(ids.length <= 48 && ids.every((id) => id >= 0 && id < documents.length));
    if (!ids.length) empty++;
    const rank = ids.slice(0, 10).findIndex((id) => labels.includes(id));
    if (rank >= 0) {
      hit++;
      rr += 1 / (1 + rank);
    }
    if (rank === 0) top++;
  }
  out.times.push(...trialTimes);
  out.runs.push({
    buildMs: build,
    p50: metric(trialTimes, 0.5),
    p95: metric(trialTimes, 0.95),
    empty,
    hit1: top / topics,
    hit10: hit / topics,
    mrr10: rr / topics,
  });
}
for (let round = 0; round < rounds; round++)
  for (let j = 0; j < names.length; j++) trial((j + round) % names.length, round);
const rows = raw.map(({ times, runs }, i) => ({
  engine: names[i],
  buildMs: metric(
    runs.map((r) => r.buildMs),
    0.5
  ),
  p50: metric(times, 0.5),
  p95: metric(times, 0.95),
  p99: metric(times, 0.99),
  hit1: runs[0].hit1,
  hit10: runs[0].hit10,
  mrr10: runs[0].mrr10,
  runs,
}));
console.log(
  JSON.stringify(
    {
      version: process.version,
      cpu: os.cpus()[0].model,
      documents: documents.length,
      training: training.length,
      queries: queries.length,
      topics,
      rounds,
      rows,
    },
    (_, v) => (typeof v === 'number' ? Number(v.toFixed(5)) : v),
    2
  )
);
