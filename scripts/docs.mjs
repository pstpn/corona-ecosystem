// Check repository spelling using the Git index, even on a case-insensitive disk.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(file, 'utf8');
const inventory = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean);
const files = new Set(inventory);
const docs = inventory.filter((file) => file.endsWith('.md'));
const rootDocs = ['README.md', 'README.ru.md', 'PRODUCT.md', 'CONTRIBUTING.md', 'SECURITY.md'];
for (const name of rootDocs) assert(files.has(name), 'Missing root document ' + name);
const problems = [];
const guide = read('internal/guide/render.go');
const chapters = [...guide.matchAll(/\{"([a-z]+)", "([a-z]+)", "[^"]+", "[^"]+"\}/g)];
assert(chapters.length > 10, 'Missing chapter list in internal/guide/render.go');
const ids = read('manual/tools.js').match(/const sectionIds = \{([\s\S]*?)\n\};/)[1];
const routes = new Map();
for (const [, slug, name] of chapters) {
  const match = ids.match(new RegExp('(?:^|\\n)  ' + slug + ': \\[([^\\]]+)\\]'));
  assert(match, 'Missing section list for ' + slug);
  const keys = [...match[1].matchAll(/'([\w-]+)'/g)].map(([, id]) => id);
  assert.equal(new Set(keys).size, keys.length, 'Duplicate section in ' + slug);
  routes.set(slug, new Set(['overview', ...keys]));
  for (const dir of ['docs/', 'docs/ru/']) {
    const file = dir + name + '.md';
    assert(files.has(file), 'Missing ' + file);
    const headings = read(file).match(/^#{2,3} .+/gm) || [];
    if (headings.length !== keys.length)
      problems.push(`${file} has ${headings.length} headings for ${keys.length} section links`);
  }
}
function checkRoute(route, from) {
  const [chapter, section] = route.split('/');
  if (['trace', 'api'].includes(chapter)) return;
  if (chapter === 'structure' && section === 'full') return;
  if (!routes.get(chapter)?.has(section || 'overview'))
    problems.push(from + ' links to unknown section ' + route);
}
const repository = 'https://github.com/pstpn/corona-ecosystem/';
const web = 'https://ecorona.space/';
const pageIds = new Map();
function hasHeading(file, id) {
  if (!pageIds.has(file)) {
    const ids = [...read(file).matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, heading]) =>
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, '')
        .replaceAll(' ', '-')
    );
    pageIds.set(file, new Set(ids));
  }
  return pageIds.get(file).has(decodeURIComponent(id));
}
let links = 0;
for (const file of docs) {
  if (file.includes('/') && file !== file.toLowerCase()) problems.push('Use lowercase in ' + file);
  if (!file.includes('/') && !/^[A-Z][A-Z0-9_-]*(?:\.[a-z]{2})?\.md$/.test(file))
    problems.push('Use an uppercase root document name in ' + file);
  const body = read(file).replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gms, '');
  for (const [, target] of body.matchAll(/(?:\]\(|<img\s+src="|\ssrcset=")([^"\s)]+)/g)) {
    links++;
    if (target.startsWith('#')) {
      if (!hasHeading(file, target.slice(1))) problems.push(file + ' has no heading ' + target);
      continue;
    }
    if (
      target.startsWith(repository + 'releases/latest/download/') &&
      path.posix.basename(target) !== path.posix.basename(target).toLowerCase()
    )
      problems.push(file + ' uses a mixed case archive name');
    if (target.startsWith(web)) {
      const route = target.split('#')[1];
      if (route?.match(/^(en|ru)\//)) checkRoute(route.slice(3), file);
      continue;
    }
    const pathname = target.split('#')[0];
    const project = pathname.startsWith(repository + 'blob/main/');
    if (!project && /^https?:\/\//.test(target)) continue;
    const dest = project
      ? pathname.slice((repository + 'blob/main/').length)
      : path.posix.join(path.posix.dirname(file), decodeURIComponent(pathname));
    if (!files.has(dest)) problems.push(file + ' refers to missing file ' + dest);
    else if (dest.endsWith('.md') && target.includes('#') && !hasHeading(dest, target.split('#')[1]))
      problems.push(file + ' refers to missing heading ' + target);
  }
}
for (const file of ['site/index.html', 'site/product.html', 'site/scenes.html']) {
  for (const [, route] of read(file).matchAll(/data-doc="([^"]+)"/g)) checkRoute(route, file);
}
const version = read('main.go').match(/const version = "([\d.]+)"/)[1];
for (const file of [
  'mac/Info.plist',
  'ios/project.yml',
  'ios/Corona.xcodeproj/project.pbxproj',
  'android/app/build.gradle.kts',
  'manual/openapi.json',
]) {
  if (!read(file).includes(version)) problems.push('Version mismatch in ' + file);
}
if (problems.length) throw Error(problems.join('\n'));
console.log(`Checked ${docs.length} documents, ${links} links and ${routes.size} bilingual chapters.`);
