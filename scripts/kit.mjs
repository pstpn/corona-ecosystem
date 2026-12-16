// Export the same guide and HTTP contract served by the executable.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderGuide } from './guide.mjs';

const directory = path.resolve(process.argv[2] || fileURLToPath(new URL('../dist', import.meta.url)));
const { guide, api } = renderGuide();
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(directory, 'corona-guide.html'), guide);
fs.writeFileSync(path.join(directory, 'openapi.json'), api);
