// Export the same guide and HTTP contract served by the executable.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binary =
  process.env.CORONA_BINARY ||
  path.join(root, 'build', process.platform === 'win32' ? 'corona.exe' : 'corona');
const directory = path.resolve(process.argv[2] || path.join(root, 'dist'));
fs.mkdirSync(directory, { recursive: true });
for (const [command, name] of [
  ['manual', 'Corona-Guide.html'],
  ['openapi', 'openapi.json'],
]) {
  const data = execFileSync(binary, [command], { maxBuffer: 8 * 1024 * 1024 });
  fs.writeFileSync(path.join(directory, name), data);
}
