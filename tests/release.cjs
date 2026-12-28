const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('a feature release advances the minor number and each release advances the build', async () => {
  const { formatRelease, nextRelease, parseRelease } = await import('../release/version.mjs');
  const start = { version: '0.9.4', buildNumber: 14 };
  const feature = nextRelease(start, 'feature');
  assert.deepEqual(feature, { version: '0.10.0', buildNumber: 15 });
  assert.deepEqual(nextRelease(feature, 'fix'), { version: '0.10.1', buildNumber: 16 });
  assert.deepEqual(parseRelease(formatRelease(start).replaceAll('\n', '\r\n')), start);
  for (const version of ['v0.9.1', '01.1.1', '1.2', '1.2.-1'])
    assert.throws(() => formatRelease({ ...start, version }));
  assert.throws(() => nextRelease({ ...start, buildNumber: 2100000000 }, 'fix'));
  assert.throws(() => nextRelease(start, 'unknown'));
});

test('a release cannot repeat or go backwards, including multi-digit components', async () => {
  const { newerThan } = await import('../release/version.mjs');
  assert.equal(newerThan('0.10.0', 'v0.9.9'), true);
  assert.equal(newerThan('0.9.11', 'v0.10.0'), false);
  assert.equal(newerThan('1.0.0', 'v1.0.0'), false);
  assert.equal(newerThan('1.0.1', 'v1.0.0'), true);
  assert.throws(() => newerThan('1.2.3', 'unknown'));
});

test('preview, bump and restore in a scratch checkout', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-version-'));
  t.after(() => fs.rmSync(work, { force: true, recursive: true }));
  for (const name of [
    'release/manage.mjs',
    'release/version.mjs',
    'release/version.properties',
    'scripts/api.mjs',
    'main.go',
    'manual/openapi.json',
    'ios/config/version.xcconfig',
    'ios/project.yml',
    'ios/Corona.xcodeproj/project.pbxproj',
    'android/app/build.gradle.kts',
    'mac/Info.plist',
    'Dockerfile',
  ]) {
    const target = path.join(work, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(name, target);
  }
  const run = (...args) =>
    execFileSync(process.execPath, ['release/manage.mjs', ...args], {
      cwd: work,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const read = (name) => fs.readFileSync(path.join(work, name), 'utf8');
  const file = 'release/version.properties';
  const before = read(file);
  const spec = JSON.parse(read('manual/openapi.json'));
  assert.equal(run('tag').trim(), 'v' + spec.info.version);
  run('feature', '--dry-run');
  assert.equal(read(file), before);
  run('feature');
  const [major, minor] = spec.info.version.split('.');
  assert.equal(
    JSON.parse(read('manual/openapi.json')).info.version,
    major + '.' + (Number(minor) + 1) + '.0'
  );
  run('check');
  const feature = read(file);
  const after = read('manual/openapi.json');
  fs.appendFileSync(
    path.join(work, 'scripts/api.mjs'),
    "\nif (!process.argv.includes('--check')) throw Error('fixture');\n"
  );
  assert.throws(() => run('fix'));
  assert.equal(read(file), feature);
  assert.equal(read('manual/openapi.json'), after);
});
