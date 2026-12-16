// Generate responsive web assets without changing the original downloads.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (name) => fileURLToPath(new URL('../' + name, import.meta.url));
fs.mkdirSync(path('site/previews'), { recursive: true });
for (const name of ['moonrise', 'north-light']) {
  const versions = name === 'north-light' ? [88, 550, 720, 820, 1600] : [88, 550, 720];
  for (const width of versions) {
    execFileSync('cwebp', [
      '-quiet',
      '-q',
      width < 100 ? '78' : '87',
      '-m',
      '6',
      '-resize',
      String(width),
      '0',
      '-metadata',
      'none',
      path('samples/' + name + '.jpg'),
      '-o',
      path('site/previews/' + name + '-' + width + '.webp'),
    ]);
  }
}
