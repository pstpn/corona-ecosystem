import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const inline = (file, mime) =>
  'data:' + mime + ';base64,' + fs.readFileSync(path.join(root, file)).toString('base64');
const data = {
  mark: inline('web/assets/mark.svg', 'image/svg+xml'),
  font: inline('web/assets/manrope.woff2', 'font/woff2'),
  lightJS: read('web/src/light.js'),
  motionJS: read('web/src/motion.js'),
};
for (const key of ['spaces', 'chat', 'drive', 'events', 'home', 'calls', 'search', 'voice'])
  data[key] = inline('docs/screens/' + key + '.jpg', 'image/jpeg');
for (const key of ['mac', 'android', 'ios', 'join', 'share'])
  data[key] = inline('docs/screens/' + key + '.png', 'image/png');
const page = read('kit/start.html').replace(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!data[key]) throw Error(key);
  return data[key];
});
const directory = process.argv[2] || path.join(root, 'dist');
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(
  path.join(directory, 'Start.html'),
  page + '\n<!--\n' + read('web/assets/OFL.txt') + '\n-->'
);
