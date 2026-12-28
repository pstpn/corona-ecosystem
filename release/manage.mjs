import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { version, buildNumber, manifest, nextRelease, formatRelease } from './version.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const file = (name) => new URL('../' + name, import.meta.url);
const read = (name) => fs.readFileSync(file(name), 'utf8');
const api = file('manual/openapi.json');

function verify() {
  execFileSync(process.execPath, ['scripts/api.mjs', '--check'], { cwd: root, stdio: 'inherit' });
  for (const [name, markers] of Object.entries({
    'ios/config/version.xcconfig': [
      'release/version.properties',
      'MARKETING_VERSION = $(CORONA_VERSION)',
      'CURRENT_PROJECT_VERSION = $(CORONA_BUILD)',
    ],
    'ios/project.yml': ['Debug: config/version.xcconfig', 'Release: config/version.xcconfig'],
    'android/app/build.gradle.kts': [
      'release/version.properties',
      'getProperty("CORONA_VERSION")',
      'getProperty("CORONA_BUILD")',
    ],
    'mac/Info.plist': ['$(CORONA_VERSION)', '$(CORONA_BUILD)'],
    Dockerfile: ['release/version.properties'],
  })) {
    const source = read(name);
    if (!markers.every((part) => source.includes(part)))
      throw Error('Missing shared release settings in ' + name);
  }
  if (
    /\b(?:CURRENT_PROJECT_VERSION|MARKETING_VERSION)\s*=/.test(read('ios/Corona.xcodeproj/project.pbxproj'))
  )
    throw Error('Remove the Xcode version override.');
  console.log(`Corona ${version} · build ${buildNumber} · release settings match`);
}

function prepare(kind, dry) {
  const next = nextRelease({ version, buildNumber }, kind);
  console.log(`Corona ${version} → ${next.version} · build ${buildNumber} → ${next.buildNumber}`);
  if (dry) return;
  // Refuse to overwrite independent API edits. If generation fails, restore
  // both original files. No signing material or project files are touched.
  verify();
  const original = fs.readFileSync(manifest);
  const oldAPI = fs.readFileSync(api);
  try {
    fs.writeFileSync(manifest, formatRelease(next));
    execFileSync(process.execPath, ['scripts/api.mjs'], { cwd: root, stdio: 'inherit' });
    if (JSON.parse(fs.readFileSync(api, 'utf8')).info.version !== next.version)
      throw Error('Unexpected OpenAPI version');
  } catch (error) {
    fs.writeFileSync(manifest, original);
    fs.writeFileSync(api, oldAPI);
    throw error;
  }
  console.log(
    'Update the English and Russian release notes, then run npm run release:check. No tag or release was created.'
  );
}

const [action = 'status', ...args] = process.argv.slice(2);
if (args.length && (!['feature', 'fix'].includes(action) || args.length !== 1 || args[0] !== '--dry-run'))
  throw Error('Use --dry-run with feature or fix.');
switch (action) {
  case 'tag':
    console.log('v' + version);
    break;
  case 'status':
    console.log(`Corona ${version} · build ${buildNumber}`);
    break;
  case 'check':
    verify();
    break;
  case 'feature':
  case 'fix':
    prepare(action, args.length !== 0);
    break;
  default:
    throw Error('Use status, check, tag, feature or fix.');
}
