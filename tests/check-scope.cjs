const assert = require('node:assert/strict');
const { classify, scope } = require('../scripts/check-scope.mjs');

assert.equal(
  classify(['README.md', 'docs/ru/calls.md', 'manual/reader.js', 'docs/screens/spaces.jpg']),
  'docs'
);
assert.equal(classify(['docs/start.md', 'site/motion.js']), 'site');
assert.equal(classify(['desktop/readme.md', 'desktop/readme.ru.md']), 'docs');
assert.equal(classify(['desktop/main.cjs']), 'full');
assert.equal(classify(['site/pearl.webp']), 'site');
assert.equal(classify([]), 'full');
for (const file of [
  'main.go',
  'web/src/app.js',
  'samples/field-kit.md',
  'ios/Corona/App.swift',
  'scripts/site.mjs',
  'docs/x.go',
  '.github/workflows/checks.yml',
  'docs/x\nother.md',
]) {
  assert.equal(classify(['docs/index.md', file]), 'full', file);
}
const base = 'a'.repeat(40),
  head = 'b'.repeat(40);
const push = {
  GITHUB_SHA: head,
  GITHUB_REF: 'refs/heads/main',
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_EVENT_NAME: 'push',
};
const pr = { ...push, GITHUB_EVENT_NAME: 'pull_request', PR_BASE: base };
const commands = [];
function simulate(event, files) {
  commands.length = 0;
  return scope(event, (tool, ...args) => {
    commands.push([tool, ...args]);
    if (tool === 'gh') return base + '\n';
    if (args[0] === 'merge-base') return '';
    assert.deepEqual(args, ['diff', '--name-only', '--no-renames', '-z', base, head, '--']);
    return files.join('\0') + '\0';
  });
}
assert.equal(simulate(push, ['docs/a file.md']), 'docs');
assert.match(commands[0][2], /event=push&status=success/);
assert.deepEqual(commands[1], ['git', 'merge-base', '--is-ancestor', base, head]);
assert.equal(simulate(pr, ['manual/reader.css']), 'docs');
assert(!commands.some(([tool]) => tool === 'gh'));
assert.equal(simulate(push, ['server.go', 'docs/server.md']), 'full');
assert.equal(simulate(push, [...Array(401).fill('docs/guide.md'), 'web/index.html']), 'full');
assert.equal(simulate({ ...pr, PR_BASE: undefined }, ['docs/index.md']), 'full');
assert.equal(simulate({ ...push, GITHUB_EVENT_NAME: 'workflow_dispatch' }, ['README.md']), 'full');
assert.equal(
  scope(push, () => ''),
  'full'
);
assert.equal(
  scope(push, () => head),
  'full'
);
assert.equal(
  scope(pr, () => {
    throw new Error('Missing ancestor');
  }),
  'full'
);
console.log('Docs, landing, mixed changes, large diffs and unverified bases checked');
