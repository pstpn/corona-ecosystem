// Build the Corona radial mark and its five home screen variants.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { halo, pearl } from './mark.mjs';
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
for (const [file, color] of [
  ['mark.svg', undefined],
  ['mark-light.svg', (i) => (i < 8 ? pearl.beam : pearl.ink)],
]) {
  const shape = halo(50, 50, 48, color);
  fs.writeFileSync(
    new URL(file, assets),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${shape}</svg>\n`
  );
}
// A dedicated tab asset gives browsers a fresh URL after an identity change.
fs.writeFileSync(
  new URL('../site/pearl-tab.png', import.meta.url),
  execFileSync('rsvg-convert', ['-w', '64', '-h', '64'], {
    input: fs.readFileSync(new URL('mark.svg', assets)),
  })
);
const vector = halo(54, 54, 31).replace(
  /<path fill="([^"]*)" d="([^"]*)"\/>/g,
  '  <path android:fillColor="$1" android:pathData="$2"/>'
);
fs.writeFileSync(
  new URL('../android/app/src/main/res/drawable/rays.xml', import.meta.url),
  `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">\n${vector}\n</vector>\n`
);
for (const [id, glyph] of Object.entries(glyphs)) {
  const ink = {
    chat: [67, 180, 255],
    drive: [73, 219, 168],
    events: [255, 110, 167],
    calls: [125, 139, 255],
  }[id];
  const mark = halo(
    50,
    50,
    38,
    (i, n) => {
      const l = (Math.sin((2 * Math.PI * i) / n + 0.25) + 1) / 2;
      const from = ink || [126, 140, 171];
      const to = ink ? [238, 248, 255] : [242, 245, 255];
      return 'rgb(' + from.map((x, j) => Math.round(x + l * (to[j] - x))).join(',') + ')';
    },
    id === 'app' ? 0.52 : 0.6
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 100 100"><rect width="100" height="100" fill="${pearl.coal}"/>${mark}<g fill="none" stroke="#f6f7fc" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`;
  for (const n of [192, 512, ...(id === 'app' ? [1024] : [])]) {
    const bin = execFileSync('rsvg-convert', ['-w', String(n), '-h', String(n)], { input: svg });
    fs.writeFileSync(new URL(id + '-' + n + '.png', assets), bin);
    if (n === 1024)
      fs.writeFileSync(
        new URL('../ios/Corona/Assets.xcassets/AppIcon.appiconset/Corona.png', import.meta.url),
        bin
      );
  }
  const title = id === 'app' ? 'Corona' : 'Corona ' + id.charAt(0).toUpperCase() + id.slice(1);
  const manifest = {
    name: title,
    short_name: title,
    id: id === 'app' ? '/' : '/' + id,
    start_url: id === 'app' ? '/' : '/' + id,
    scope: '/',
    display: 'standalone',
    background_color: pearl.coal,
    theme_color: pearl.coal,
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
