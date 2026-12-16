// Both the tour and the offline guide use the same Rust search interface.
function indexRows(engine, lines) {
  const api = new WebAssembly.Instance(engine).exports;
  const write = (text) => {
    const bytes = new TextEncoder().encode(text);
    const p = api.reserve(bytes.length);
    new Uint8Array(api.memory.buffer, p, bytes.length).set(bytes);
  };
  write(lines.join('\n') + '\n');
  if (api.build(0) !== lines.length) throw Error('Document count');
  return (q, kind, related) => {
    write(q);
    const pointer = api.find(kind, Number(related));
    const v = new DataView(api.memory.buffer, pointer);
    const read = (n) => v.getUint32(n * 4, true);
    const hits = Array.from({ length: Math.min(read(3), 48) }, (_, i) => ({
      row: read(5 + 4 * i),
      related: !read(6 + 4 * i),
      score: read(7 + 4 * i) / 10000,
      cosine: read(8 + 4 * i) / 10000,
    }));
    return {
      hits,
      total: read(2),
      coverage: {
        shards: read(0),
        probed: read(1),
        sets: read(4),
        source: 'content',
        limited: false,
        vectors: 'off',
      },
    };
  };
}
