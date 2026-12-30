// Classic scripts share one scope at runtime. Lint each entry in its actual
// loading order, then map diagnostics back to the original source lines.
import { readFileSync, readdirSync } from 'node:fs';
import { ESLint } from 'eslint';

const lint = new ESLint();
const read = (file) => readFileSync(file, 'utf8');
const scripts = (dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith('.js'))
    .map((file) => dir + '/' + file);
const entries = {
  catalog: ['kit/catalog.js'],
  launcher: ['web/src/light.js', 'desktop/home.js'],
  share: ['desktop/share.js'],
  speech: ['web/speech/client.js', 'web/speech/bridge.js'],
  web: [...read('web/index.html').matchAll(/<script defer src="\/([^"]+)"/g)].map(
    ([, file]) => 'web/' + file
  ),
  guest: [...read('web/guest.html').matchAll(/<script defer src="\/([^"]+)"/g)].map(
    ([, file]) => 'web/' + file
  ),
  mobile: [
    'web/src/locale.js',
    'web/src/light.js',
    'web/src/motion.js',
    'web/src/meeting.js',
    'web/src/choice.js',
    'web/src/watch-media.js',
    'web/src/watch-stream.js',
    'web/src/watch-timer.js',
    'web/src/watch.js',
    'web/src/call-layout.js',
    'web/src/call-motion.js',
    'web/src/presentation.js',
    'web/src/call-video.js',
    'web/src/rtc.js',
    'mobile/screen.js',
    'mobile/entry.js',
  ],
  site: [
    'web/src/sound.js',
    'web/src/light.js',
    'site/site.js',
    'site/product.js',
    'manual/indexer.js',
    'site/motion.js',
    'site/scenes.js',
    'site/cursor.js',
    'site/controls.js',
  ],
  manual: [...read('internal/guide/render.go').matchAll(/js\("([a-z]+\.js)"\)/g)].map(
    ([, file]) => 'manual/' + file
  ),
};
const used = new Set(Object.values(entries).flat());
for (const folder of ['web/src', 'site', 'manual', 'mobile', 'desktop', 'kit']) {
  for (const name of scripts(folder)) {
    if (!used.has(name)) throw new Error('Unreferenced browser script: ' + name);
  }
}
const results = await lint.lintFiles([
  '*.mjs',
  'scripts/*.{cjs,mjs}',
  'release/*.mjs',
  'tests/*.cjs',
  'desktop/*.{cjs,mjs}',
  'desktop/test/*.cjs',
  'bench/*.{cjs,js}',
  'web/sw.js',
  'web/speech/worker.js',
]);
const errors = new Set();
function report(file, line, msg) {
  errors.add(`${file}:${line}:${msg.column} ${msg.message} (${msg.ruleId || 'syntax'})`);
}
for (const result of results) {
  for (const msg of result.messages) report(result.filePath, msg.line, msg);
}
for (const [name, files] of Object.entries(entries)) {
  const sources = files.map((file) => ({ file, source: read(file) }));
  if (name === 'site')
    sources.splice(3, 0, { file: 'scripts/site.mjs', source: 'const assets = {}, drawings = {};' });
  if (name === 'manual') sources.push({ file: 'internal/guide/render.go', source: 'openGuide();' });
  const code = sources.map(({ source }) => source).join('\n');
  const [result] = await lint.lintText(code, { filePath: 'entry/' + name + '.js' });
  for (const msg of result.messages) {
    let line = msg.line;
    for (const { file, source } of sources) {
      const length = source.split('\n').length;
      if (line <= length) {
        report(file, line, msg);
        break;
      }
      line -= length;
    }
  }
}
if (errors.size) {
  console.error([...errors].join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Checked ${results.length} scripts and ${Object.keys(entries).length} browser entry points.`);
}
