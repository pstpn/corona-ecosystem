// Maintainer commands use the signed-in GitHub CLI. A release always starts
// as a draft. The Pages workflow publishes the site from verified main.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newerThan, parseRelease } from './version.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [operation, ...args] = process.argv.slice(2);
const dry = args.includes('--dry-run');
const artifact = args.includes('--artifact');
const read = (file) => fs.readFileSync(file, 'utf8');
const run = (bin, argv, options = {}) =>
  execFileSync(bin, argv, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
    maxBuffer: 64 << 20,
    ...options,
  });
const git = (...args) => run('git', args).trim();
const gh = (...args) => run('gh', args).trim();
const api = (endpoint) => JSON.parse(gh('api', 'repos/' + repository + '/' + endpoint));
const repository = git('remote', 'get-url', 'origin').match(
  /(?:^https:\/\/github\.com\/|^git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/
)?.[1];
const head = git('rev-parse', 'HEAD');
const { version, buildNumber } = parseRelease(git('show', head + ':release/version.properties'));
const tag = 'v' + version;
const android = 'corona-android.apk';
const packages = [android, 'corona-mac.zip', 'corona-guide.html', 'openapi.json', 'sha256sums.txt'];
for (const name of ['darwin', 'linux', 'windows']) {
  for (const arch of ['amd64', 'arm64']) packages.push('corona-' + name + '-' + arch + '.zip');
}

function checkSource() {
  assert(repository, 'Use a GitHub origin over HTTPS or SSH.');
  assert.equal(git('branch', '--show-current'), 'main', 'Switch to the main branch.');
  assert.equal(git('status', '--porcelain'), '', 'Commit or set aside local edits first.');
  assert.equal(api('commits/main').sha, head, 'Local and published main must match.');
  const runs = api(
    'actions/workflows/checks.yml/runs?branch=main&event=push&head_sha=' + head + '&per_page=1'
  );
  assert.equal(runs.workflow_runs[0]?.conclusion, 'success', 'Wait for Checks to pass on this commit.');
}

function build(command, ...args) {
  run(command, args, {
    cwd: source,
    stdio: 'inherit',
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
}

function draft() {
  assert.equal(process.platform, 'darwin', 'Build the universal Mac app on macOS with Xcode.');
  if (!dry) {
    const existing = api('releases?per_page=100');
    const previous = existing.find((entry) => !entry.draft && !entry.prerelease);
    if (previous) {
      assert(newerThan(version, previous.tag_name), 'Choose a version newer than ' + previous.tag_name + '.');
      const last = previous.tag_name;
      if (git('ls-tree', '--name-only', last, 'release/version.properties')) {
        const old = parseRelease(git('show', last + ':release/version.properties'));
        assert(buildNumber > old.buildNumber, 'The mobile build number must increase for each release.');
      }
      for (const file of ['docs/release.md', 'docs/ru/release.md']) {
        assert(
          git('diff', '--name-only', previous.tag_name, head, '--', file),
          'Refresh ' + file + ' for this release.'
        );
      }
    }
    assert(!existing.some((entry) => entry.tag_name === tag), 'This version already has a release or draft.');
    assert(
      !git('ls-remote', '--tags', 'origin', 'refs/tags/' + tag),
      'Choose a new version instead of replacing an existing tag.'
    );
  }
  const out = path.join(temp, 'packages');
  build('bash', 'release/servers.sh', out);
  build('bash', 'release/mac-app.sh', out);
  build(
    'ditto',
    '-c',
    '-k',
    '--norsrc',
    '--keepParent',
    path.join(out, 'Corona.app'),
    path.join(out, 'corona-mac.zip')
  );
  const apk = process.env.CORONA_ANDROID_APK;
  assert(dry || apk, 'Set CORONA_ANDROID_APK to the signed release APK.');
  if (apk) {
    const file = path.join(out, android);
    fs.copyFileSync(apk, file);
    const signer = run('apksigner', ['verify', '--print-certs', file]);
    assert(
      signer.includes(
        'Signer #1 certificate SHA-256 digest: 7b20292faf6357d5e935956b5c073efe53fd1248da5848dfc7c53c9b315e12f9'
      ),
      'Unexpected Android signing key.'
    );
    const manifest = run('aapt', ['dump', 'badging', file]);
    assert(
      manifest.startsWith(
        `package: name='org.pstpn.corona' versionCode='${buildNumber}' versionName='${version}'`
      )
    );
    assert(!manifest.includes('application-debuggable'));
  }
  build('python3', 'release/packages.py', out, '--mac', ...(apk ? ['--android'] : []));
  const notes = path.join(temp, 'notes.md');
  const sections = ['', 'ru/'].map((dir) => {
    const md = read(path.join(source, 'docs', dir, 'release.md'));
    assert(md.startsWith('# Corona\n'), 'Check the release chapter heading in docs/' + dir + 'release.md');
    return md
      .slice(md.indexOf('\n'))
      .trim()
      .replaceAll('/releases/latest/download/', '/releases/download/' + tag + '/')
      .replaceAll('/releases/latest)', '/releases/tag/' + tag + ')')
      .replaceAll('/tree/main/', '/tree/' + tag + '/')
      .replaceAll('/blob/main/', '/blob/' + tag + '/')
      .replace(
        /\]\(([a-z-]+\.md)\)/g,
        (_, name) => '](https://github.com/' + repository + '/blob/' + tag + '/docs/' + dir + name + ')'
      );
  });
  fs.writeFileSync(notes, sections.join('\n\n## На русском\n\n'));
  if (dry) {
    console.log('Draft verified locally. No upload.');
    return;
  }
  assert.equal(api('commits/main').sha, head, 'main changed during the build.');
  const files = packages.map((file) => path.join(out, file));
  const result = gh(
    'release',
    'create',
    tag,
    '--repo',
    repository,
    '--draft',
    '--target',
    head,
    '--title',
    'Corona ' + version,
    '--notes-file',
    notes,
    ...files
  );
  console.log('Review the downloads and notes at ' + result);
}

function pages() {
  const out = path.join(temp, 'pages');
  if (!dry) {
    const live = api('releases/latest');
    if (artifact && live.tag_name !== tag) {
      console.log('Keeping the current site until ' + tag + ' is published.');
      return;
    }
    assert.equal(live.tag_name, tag, 'Publish the matching release first.');
    for (const name of packages)
      assert(
        live.assets.some((item) => item.name === name && item.state === 'uploaded'),
        'Missing published asset: ' + name
      );
  }
  build('node', 'scripts/site.mjs', out, '--web');
  const html = read(path.join(out, 'index.html'));
  const host = new URL(html.match(/<link rel="canonical" href="([^"]+)"/)[1]).hostname;
  const names = fs.readdirSync(out, { recursive: true }).sort();
  const allow =
    /^(?:\.nojekyll|(?:ru\/)?(?:docs\/)?index\.html|favicon\.ico|openapi\.json|share\.jpg|robots\.txt|sitemap\.xml|media\/(?:index\.wasm|onest-cyrillic\.woff2|[a-z0-9.-]+\.(?:jpg|png|md|webp)))$/;
  const files = [];
  for (const name of names) {
    const item = fs.lstatSync(path.join(out, name));
    if (item.isDirectory()) continue;
    assert(item.isFile() && allow.test(name), 'Unexpected site file: ' + name);
    files.push(name);
  }
  assert.equal(JSON.parse(read(path.join(out, 'openapi.json'))).info.version, version);
  assert(html.includes('https://' + host + '/'));
  for (const required of [
    'index.html',
    'docs/index.html',
    'ru/index.html',
    'ru/docs/index.html',
    'robots.txt',
    'sitemap.xml',
    'media/onest-cyrillic.woff2',
    'openapi.json',
    'favicon.ico',
    'media/index.wasm',
    'share.jpg',
  ])
    assert(files.includes(required), 'Missing public file: ' + required);
  console.log(host + ' · ' + files.length + ' site files · ' + tag);
  if (dry) {
    console.log('Pages verified locally. No push.');
    return;
  }
  const settings = api('pages');
  assert(settings.https_enforced, 'Enable HTTPS in Pages before deploying.');
  assert.equal(settings.cname, host, 'The canonical URL differs from the configured Pages domain.');
  assert.equal(settings.build_type, 'workflow', 'Use GitHub Actions as the Pages source.');
  if (artifact) {
    assert(process.env.GITHUB_OUTPUT, 'Only the Pages workflow produces a deployment artifact.');
    const dest = path.join(root, 'build/pages');
    assert(!fs.existsSync(dest), 'The artifact directory must be empty.');
    fs.mkdirSync(dest, { recursive: true });
    for (const file of files) {
      const target = path.join(dest, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(out, file), target);
    }
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'ready=true\n');
  } else {
    gh('workflow', 'run', 'pages.yml', '--repo', repository, '--ref', 'main');
    console.log('Pages requested. Follow https://github.com/' + repository + '/actions/workflows/pages.yml');
  }
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-publish-'));
const source = path.join(temp, 'src');
try {
  assert(
    ['draft', 'pages'].includes(operation) &&
      args.length <= 1 &&
      args.every((a) => a === '--dry-run' || (operation === 'pages' && a === '--artifact')),
    'Use draft or pages with optional --dry-run.'
  );
  if (!dry) checkSource();
  fs.mkdirSync(source);
  const archive = run('git', ['archive', '--format=tar', head], { encoding: 'buffer' });
  run('tar', ['-xf', '-', '-C', source], { input: archive });
  if (operation === 'draft') draft();
  else pages();
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
