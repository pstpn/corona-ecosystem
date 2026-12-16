// Pass document text via stdin. Return only row numbers and elapsed times.
const { readFileSync } = require('node:fs');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const { documents, queries } = JSON.parse(readFileSync(0, 'utf8'));
const model = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(process.argv[2]))).exports;

function write(text) {
  const bytes = Buffer.from(text);
  const position = model.reserve(bytes.length);
  new Uint8Array(model.memory.buffer, position, bytes.length).set(bytes);
}
const start = performance.now();
write(documents.map((s) => '2\t' + s.replace(/\s+/g, ' ')).join('\n') + '\n');
assert.equal(model.build(0), documents.length);
const buildMs = performance.now() - start;
function measure(related) {
  function find(query) {
    const t = performance.now();
    write(query);
    const start = model.find(0, Number(related));
    const data = new DataView(model.memory.buffer, start);
    const hits = Array.from({ length: data.getUint32(12, true) }, (_, i) =>
      data.getUint32(20 + 16 * i, true)
    );
    const direct = hits.map((_, i) => data.getUint32(24 + 16 * i, true));
    return { hits, direct, elapsed: performance.now() - t };
  }
  queries.slice(0, 5).forEach(find);
  return queries.map(find);
}
process.stdout.write(JSON.stringify({ buildMs, literal: measure(false), related: measure(true) }));
