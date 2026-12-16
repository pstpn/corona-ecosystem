// Produce the exact same self-contained call screen for WebKit and Android System WebView.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (source) => fs.readFileSync(path.join(root, source), 'utf8');
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src blob:; base-uri 'none'\">" +
  '<style>html,body{min-height:100vh;height:100vh;padding:0;margin:0;background:#0b0a10;overflow:hidden}' +
  read('web/rtc.css') +
  '</style></head>' +
  '<body><div class="rtc"></div><script>' +
  read('web/src/locale.js') +
  '\n' +
  read('web/src/rtc.js') +
  '\n' +
  read('mobile/entry.js') +
  '</script></body></html>';
for (const name of ['ios/Corona/Call.html', 'android/app/src/main/assets/Call.html']) {
  const dest = path.join(root, name);
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(dest, 'utf8') !== html) throw Error('Run node scripts/room.mjs to update ' + name);
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, html);
  }
}
