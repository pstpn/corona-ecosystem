// Maintainer commands use the signed-in GitHub CLI. A release always starts
// as a draft. Publishing the website is a separate, fast-forward Git push.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [operation, ...args] = process.argv.slice(2);
const dry = args.includes('--dry-run');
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
const version = git('show', head + ':main.go').match(/const version = "(\d+\.\d+\.\d+)"/)[1];
const tag = 'v' + version;
const packages = ['corona-mac.zip', 'corona-guide.html', 'openapi.json', 'sha256sums.txt'];
for (const name of ['darwin', 'linux', 'windows']) {
  for (const arch of ['amd64', 'arm64']) packages.push('corona-' + name + '-' + arch + '.zip');
}

function checkSource() {
  assert(repository, 'Use a GitHub origin over HTTPS or SSH.');
  assert.equal(git('branch', '--show-current'), 'main', 'Switch to the main branch.');
  assert.equal(git('status', '--porcelain'), '', 'Commit or set aside local edits first.');
  assert.equal(api('commits/main').sha, head, 'Local and published main must match.');
  const runs = api('actions/workflows/checks.yml/runs?branch=main&head_sha=' + head + '&per_page=1');
  assert.equal(runs.workflow_runs[0]?.conclusion, 'success', 'Wait for Checks to pass on this commit.');
}

function build(command, ...args) {
  run(command, args, {
    cwd: source,
    stdio: 'inherit',
    env: { ...process.env, CORONA_BINARY: path.join(source, 'build/corona'), COPYFILE_DISABLE: '1' },
  });
}

function draft() {
  assert.equal(process.platform, 'darwin', 'Build the universal Mac app on macOS with Xcode.');
  if (!dry) {
    const existing = api('releases?per_page=100');
    assert(!existing.some((entry) => entry.tag_name === tag), 'This version already has a release or draft.');
    assert(
      !git('ls-remote', '--tags', 'origin', 'refs/tags/' + tag),
      'Choose a new version instead of replacing an existing tag.'
    );
  }
  const out = path.join(temp, 'packages');
  build('bash', 'scripts/servers.sh', out);
  build('bash', 'scripts/mac-app.sh', out);
  build(
    'ditto',
    '-c',
    '-k',
    '--norsrc',
    '--keepParent',
    path.join(out, 'Corona.app'),
    path.join(out, 'corona-mac.zip')
  );
  build('python3', 'scripts/packages.py', out, '--mac');
  const notes = path.join(temp, 'notes.md');
  const sections = ['', 'ru/'].map((dir) => {
    const md = read(path.join(source, 'docs', dir, 'release.md'));
    assert(md.startsWith('# Corona ' + version + '\n'), 'Refresh both release chapters first.');
    return md
      .slice(md.indexOf('\n'))
      .trim()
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
  console.log('Review the ten downloads and notes at ' + result);
}

function pages() {
  const out = path.join(temp, 'pages');
  if (!dry) {
    const live = api('releases/latest');
    assert.equal(live.tag_name, tag, 'Publish the matching release first.');
    for (const name of packages)
      assert(
        live.assets.some((item) => item.name === name && item.state === 'uploaded'),
        'Missing published asset: ' + name
      );
  }
  build('go', 'build', '-trimpath', '-buildvcs=false', '-o', path.join(source, 'build/corona'), '.');
  build('node', 'scripts/site.mjs', out, '--web');
  const host = read(path.join(out, 'CNAME')).trim();
  const names = fs.readdirSync(out, { recursive: true }).sort();
  const allow =
    /^(?:\.nojekyll|CNAME|index\.html|favicon\.ico|openapi\.json|share\.jpg|docs\/index\.html|media\/(?:index\.wasm|[a-z0-9.-]+\.(?:jpg|png|md|webp)))$/;
  const files = [];
  for (const name of names) {
    const item = fs.lstatSync(path.join(out, name));
    if (item.isDirectory()) continue;
    assert(item.isFile() && allow.test(name), 'Unexpected site file: ' + name);
    files.push(name);
  }
  assert.equal(JSON.parse(read(path.join(out, 'openapi.json'))).info.version, version);
  assert(read(path.join(out, 'index.html')).includes('https://' + host + '/'));
  console.log(host + ' · ' + files.length + ' site files · ' + tag);
  if (dry) {
    console.log('Pages verified locally. No push.');
    return;
  }
  const settings = api('pages');
  assert(settings.https_enforced, 'Enable HTTPS in Pages before deploying.');
  assert.equal(settings.cname, host, 'The canonical URL differs from the configured Pages domain.');
  assert.equal(settings.source?.branch, 'gh-pages');
  assert.equal(settings.source?.path, '/');
  git('fetch', '--no-tags', 'origin', 'refs/heads/gh-pages');
  const parent = git('rev-parse', 'FETCH_HEAD');
  assert.equal(git('show', parent + ':CNAME'), host, 'The Pages branch has a different domain.');
  const env = { ...process.env, GIT_INDEX_FILE: path.join(temp, 'index') };
  const stage = (...argv) => run('git', argv, { env }).trim();
  stage('read-tree', '--empty');
  for (const file of files) {
    const oid = git('hash-object', '-w', '--', path.join(out, file));
    stage('update-index', '--add', '--cacheinfo', '100644', oid, file);
  }
  const tree = stage('write-tree');
  if (tree === git('rev-parse', parent + '^{tree}')) {
    console.log('Pages is already current.');
    return;
  }
  assert.equal(api('commits/main').sha, head, 'main changed during the build.');
  const account = JSON.parse(gh('api', 'user'));
  const email = account.id + '+' + account.login + '@users.noreply.github.com';
  const commit = git(
    '-c',
    'user.name=' + account.login,
    '-c',
    'user.email=' + email,
    'commit-tree',
    tree,
    '-p',
    parent,
    '-m',
    '[*]: deploy website and guide for ' + tag
  );
  git('push', 'origin', commit + ':refs/heads/gh-pages');
  console.log('Pages push complete. Verify https://' + host + '/ after the Pages build finishes.');
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-publish-'));
const source = path.join(temp, 'src');
try {
  assert(
    ['draft', 'pages'].includes(operation) && args.every((a) => a === '--dry-run'),
    'Use draft or pages with optional --dry-run.'
  );
  if (!dry) checkSource();
  fs.mkdirSync(source);
  const archive = run('git', ['archive', '--format=tar', head], { encoding: 'buffer' });
  run('tar', ['-xf', '-', '-C', source], { input: archive });
  fs.mkdirSync(path.join(source, 'build'), { recursive: true });
  if (operation === 'draft') draft();
  else pages();
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
