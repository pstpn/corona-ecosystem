// Build the Corona radial mark and its five home screen variants.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const assets = new URL('../web/assets/', import.meta.url);
const web = new URL('../web/', import.meta.url);
const glyphs = {
  app: '',
  spaces:
    '<ellipse cx="46" cy="50" rx="9" ry="14" transform="rotate(32 46 50)"/><ellipse cx="54" cy="50" rx="9" ry="14" transform="rotate(32 54 50)"/>',
  chat: '<path d="M64 49a14 13 0 0 1-19 12l-9 3 3-8a14 13 0 1 1 25-7zm-20-2h12m-12 5h8"/>',
  drive: '<path d="M37 40h10l4 4h12v17H37Zm0 9h26"/>',
  calls: '<path d="M39 37h6l3 7-5 4c2 5 4 7 9 9l4-5 7 3v6a3 3 0 0 1-3 3C47 63 37 53 36 40a3 3 0 0 1 3-3Z"/>',
  events:
    '<rect x="38" y="40" width="24" height="22" rx="4"/><path d="M44 37v6m12-6v6m-18 5h24m-17 6h2m5 0h2"/>',
};
for (const [id, glyph] of Object.entries(glyphs)) {
  const ink = {
    chat: [67, 180, 255],
    drive: [73, 219, 168],
    events: [255, 110, 167],
    calls: [170, 141, 255],
  }[id];
  const mark = Array.from({ length: 36 }, (_, i) => {
    const length = id === 'app' ? 16 : 21;
    const c = Math.round(156 + 70 * Math.sin((i / 36) * 2 * Math.PI + 2));
    const tone = ink
      ? ink.map((v) => Math.round(v + ((255 - v) * (c - 75)) / 240))
      : [255, c, Math.round(c * 0.49)];
    return `<path d="M51 ${50 - length}L44 14" stroke="rgb(${tone.join(',')})" stroke-width="${id === 'app' ? 2.17 : 2.55}" transform="rotate(${i * 10} 50 50)"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 100 100"><rect width="100" height="100" fill="#130d09"/>${mark}<g fill="none" stroke="#fff1df" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`;
  for (const n of [192, 512, ...(id === 'app' ? [1024] : [])]) {
    const bin = execFileSync('rsvg-convert', ['-w', String(n), '-h', String(n)], { input: svg });
    fs.writeFileSync(new URL(id + '-' + n + '.png', assets), bin);
  }
  const title = id === 'app' ? 'Corona' : 'Corona ' + id.charAt(0).toUpperCase() + id.slice(1);
  const manifest = {
    name: title,
    short_name: title,
    id: id === 'app' ? '/' : '/' + id,
    start_url: id === 'app' ? '/' : '/' + id,
    scope: '/',
    display: 'standalone',
    background_color: '#0d0b0a',
    theme_color: '#0d0b0a',
    icons: [192, 512].map((n) => ({
      src: '/assets/' + id + '-' + n + '.png',
      sizes: n + 'x' + n,
      type: 'image/png',
      purpose: 'any maskable',
    })),
    shortcuts: Object.keys(glyphs)
      .filter((k) => k !== 'app' && k !== id)
      .map((k) => ({ name: k[0].toUpperCase() + k.slice(1), url: '/' + k })),
  };
  fs.writeFileSync(new URL(id + '.webmanifest', web), JSON.stringify(manifest, null, 2) + '\n');
}
