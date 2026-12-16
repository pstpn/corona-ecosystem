// Build the standalone product site with the guide from the matching executable.
import fs from 'node:fs';
import { webPages } from './search-pages.mjs';
import { pearl } from './mark.mjs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const folder = path.resolve(process.argv[2] || 'dist/site');
const publish = process.argv.includes('--web');
const binary = path.resolve(process.env.CORONA_BINARY || 'build/corona');
const text = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const b64 = (name) => fs.readFileSync(path.join(root, name)).toString('base64');
const run = (arg) => execFileSync(binary, [arg], { maxBuffer: 4 << 20 });
const version = text('main.go').match(/const version = "([0-9.]+)"/)[1];
assert(run('version').toString().includes(version), 'Build the matching server version first.');
const symbol = text('web/assets/mark.svg')
  .replace(/<svg[^>]*>|<\/svg>/g, '')
  .trim()
  .replaceAll(pearl.tint, 'var(--tint)')
  .replaceAll(pearl.beam, 'var(--beam)');
assert.equal(symbol.match(/var\(--tint\)/g)?.length, 8, 'Rebuild the Corona mark with scripts/identity.mjs');
assert.equal(symbol.match(/var\(--beam\)/g)?.length, 8);
const icons = {};
for (const [, key, value] of text('web/src/ui.js').matchAll(
  /(?:^ {2}|^paths\.)(\w+)(?::| =)\s*'(<[^']+)'/gm
)) {
  if (
    [
      'chat',
      'spaces',
      'drive',
      'events',
      'calls',
      'file',
      'clock',
      'user',
      'send',
      'video',
      'people',
      'search',
      'right',
      'left',
      'attach',
      'hash',
      'plus',
      'lock',
      'check',
    ].includes(key)
  )
    icons[key] = value;
}
for (const key of ['chat', 'spaces', 'drive', 'events', 'calls']) assert(icons[key], key);
const mediaFile = (name, mime, filename = path.basename(name)) => {
  if (!publish) return 'data:' + mime + ';base64,' + b64(name);
  const relative = 'media/' + filename;
  fs.mkdirSync(path.join(folder, 'media'), { recursive: true });
  fs.copyFileSync(path.join(root, name), path.join(folder, relative));
  return '/' + relative;
};
const media = {
  index: mediaFile('search/index.wasm', 'application/wasm'),
  north: mediaFile('samples/north-light.jpg', 'image/jpeg'),
  moon: mediaFile('samples/moonrise.jpg', 'image/jpeg'),
  list: mediaFile('samples/field-kit.md', 'text/markdown'),
  russianList: mediaFile('samples/field-kit.ru.md', 'text/markdown'),
};
// Offline files already contain the originals. The hosted tour fetches
// compact previews until the visitor chooses to open or save a photo.
if (publish) {
  media.previews = {};
  for (const name of fs.readdirSync(path.join(root, 'site/previews')).sort()) {
    if (!/^(?:north-light|moonrise)-(?:88|550|720|820|1600)\.webp$/.test(name)) continue;
    media.previews[name.slice(0, -5)] = mediaFile('site/previews/' + name, 'image/webp');
  }
  assert.equal(Object.keys(media.previews).length, 8, 'Run node scripts/previews.mjs');
}
// Store the large offline image only once. The gallery can reuse its source.
const night = media.previews?.['north-light-1600'] || media.north;
if (!publish) delete media.north;
const tokens = {
  PRODUCT: text('site/product.html'),
  SCENES: text('site/scenes.html'),
  NIGHT: night,
  RESPONSIVE: publish
    ? `hidden fetchpriority="low" sizes="100vw" srcset="${media.previews['north-light-820']} 820w, ${night} 1600w"`
    : '',
  STYLE: [
    text('site/site.css'),
    publish
      ? '@media (max-width:640px) { .fallback { background-image:url(' +
        mediaFile('site/pearl-small.webp', 'image/webp') +
        ') } }'
      : '',
    text('web/sound.css'),
    text('site/product.css'),
    text('site/scenes.css'),
    text('site/experience.css'),
  ].join('\n'),
  JS: [
    text('web/src/sound.js'),
    text('web/src/light.js'),
    text('site/site.js'),
    'const assets=@MEDIA@,drawings=@ICONS@;',
    text('site/product.js'),
    text('manual/indexer.js'),
    text('site/motion.js'),
    text('site/scenes.js'),
    text('site/cursor.js'),
    text('site/controls.js'),
  ].join('\n'),
  SYMBOL: symbol,
  TAB: mediaFile('site/pearl-tab.png', 'image/png'),
  TOUCH: mediaFile('web/assets/app-192.png', 'image/png', 'pearl-touch.png'),
  // Keep the first render independent of an extra font request.
  LATIN: 'data:font/woff2;base64,' + b64('manual/fonts/onest-latin.woff2'),
  CYR: mediaFile('manual/fonts/onest-cyrillic.woff2', 'font/woff2'),
  HALO: mediaFile('manual/corona.webp', 'image/webp', 'pearl-tour.webp'),
  FIELD: mediaFile('site/pearl.webp', 'image/webp'),
  FONTS: text('manual/fonts/onest.txt'),
  ICONS: JSON.stringify(icons),
  MEDIA: JSON.stringify(media),
  VERSION: version,
  REPO: 'https://github.com/pstpn/corona-ecosystem',
};
let html = text('site/index.html');
for (const [key, value] of Object.entries(tokens)) html = html.split('@' + key + '@').join(value);
assert(!/@[A-Z]+@/.test(html), 'Unresolved site token');
const guide = run('manual'),
  api = run('openapi');
const pages = publish
  ? webPages(html, guide.toString(), version, tokens.REPO)
  : { 'index.html': html, 'docs/index.html': guide };
for (const [file, body] of Object.entries({ '.nojekyll': '', ...pages, 'openapi.json': api })) {
  fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  fs.writeFileSync(path.join(folder, file), body);
}
fs.copyFileSync(path.join(root, 'site/share.jpg'), path.join(folder, 'share.jpg'));
if (publish) {
  // The implicit /favicon.ico request also needs the current Pearl mark.
  const png = fs.readFileSync(path.join(root, 'site/pearl-tab.png'));
  const icon = Buffer.alloc(22);
  icon.writeUInt16LE(1, 2);
  icon.writeUInt16LE(1, 4);
  icon[6] = icon[7] = 64;
  icon.writeUInt16LE(1, 10);
  icon.writeUInt16LE(32, 12);
  icon.writeUInt32LE(png.length, 14);
  icon.writeUInt32LE(icon.length, 18);
  fs.writeFileSync(path.join(folder, 'favicon.ico'), Buffer.concat([icon, png]));
}
console.log(
  'Corona',
  version,
  '· site',
  Buffer.byteLength(pages['index.html']),
  'bytes · guide',
  Buffer.byteLength(pages['docs/index.html']),
  'bytes'
);
