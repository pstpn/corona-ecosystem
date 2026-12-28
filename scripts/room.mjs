// Produce the exact same self-contained call screen for WebKit and Android System WebView.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (source) => fs.readFileSync(path.join(root, source), 'utf8');
const players = read('http.go').match(/^const videoFrames = "([^"]+)"$/m)[1];
// Follow the native view's layout in both axes. During rotation the visual
// viewport can still report the portrait height after the view has turned.
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src 'self' blob: corona-movie:; img-src data:; frame-src ${players}; form-action 'none'; base-uri 'none'">` +
  '<style>html,body{height:100%;padding:0;margin:0;background:#09090e;overflow:hidden}' +
  read('web/pearl.css') +
  read('web/rtc.css') +
  read('web/choice.css') +
  '</style></head>' +
  '<body><div class="rtc rtc-embedded"></div><script>' +
  read('web/src/locale.js') +
  '\n' +
  read('web/src/light.js') +
  '\n' +
  read('web/src/motion.js') +
  '\n' +
  read('web/src/meeting.js') +
  '\n' +
  read('web/src/choice.js') +
  '\n' +
  read('web/src/watch-media.js') +
  '\n' +
  read('web/src/watch-stream.js') +
  '\n' +
  read('web/src/watch-timer.js') +
  '\n' +
  read('web/src/watch.js') +
  '\n' +
  read('web/src/call-layout.js') +
  '\n' +
  read('web/src/call-motion.js') +
  '\n' +
  read('web/src/presentation.js') +
  '\n' +
  read('web/src/call-video.js') +
  '\n' +
  read('web/src/rtc.js') +
  '\n' +
  read('mobile/screen.js') +
  '\n' +
  read('mobile/entry.js') +
  '</script></body></html>';
// Resource names must be stable across languages. Only visible labels are localized.
if (process.argv.includes('--check')) {
  const sources = [
    ['ios/Corona/Conversations.swift', 'forResource: "call", withExtension: "html"'],
    ['android/app/src/main/java/org/pstpn/corona/Conversation.kt', 'assets.open("call.html")'],
  ];
  for (const [file, text] of sources) {
    if (!read(file).includes(text)) throw Error('Check the bundled call view path in ' + file);
  }
}
for (const name of ['ios/Corona/call.html', 'android/app/src/main/assets/call.html']) {
  const dest = path.join(root, name);
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(dest, 'utf8') !== html) throw Error('Run node scripts/room.mjs to update ' + name);
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, html);
  }
}
