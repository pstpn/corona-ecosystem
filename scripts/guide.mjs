// Static exports must include the current documents even when the version
// in main.go did not change and a previously built server is still present.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

export function renderGuide() {
  const version = fs.readFileSync(new URL('main.go', root), 'utf8').match(/const version = "([0-9.]+)"/)[1];
  const api = fs.readFileSync(new URL('manual/openapi.json', root));
  assert.equal(
    JSON.parse(api).info.version,
    version,
    'Regenerate the API reference with node scripts/api.mjs'
  );
  const guide = execFileSync(
    'go',
    ['run', '-mod=readonly', '-trimpath', '-buildvcs=false', './cmd/guide', version],
    {
      cwd: fileURLToPath(root),
      maxBuffer: 8 << 20,
    }
  );
  return { version, guide, api };
}
