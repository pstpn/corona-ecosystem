// English UI strings are the keys on every platform. Generate the runtime
// dictionaries without requiring a network or a localization SDK in the apps.
import fs from 'node:fs';
import { format } from 'prettier';

const read = (path) => fs.readFileSync(path, 'utf8');
const verify = process.argv.includes('--check');
const { shared, web, native } = JSON.parse(read('locales/ru.json'));
const labels = new Set();
for (const group of [shared, web, native]) {
  for (const [key, value] of Object.entries(group)) {
    if (labels.has(key)) throw Error('Use shared for duplicate labels: ' + key);
    if (!value.trim()) throw Error('Missing translation: ' + key);
    labels.add(key);
  }
}
const browser = { ...shared, ...web };
const apps = { ...shared, ...native };
const packageDir = 'android/app/src/main/java/org/pstpn/corona';

function requireKeys(files, pattern, dictionary) {
  const missing = new Set();
  for (const file of files)
    for (const [, key] of read(file).matchAll(pattern)) {
      if (!Object.hasOwn(dictionary, key)) missing.add(file + ' · ' + key);
    }
  if (missing.size) throw Error('Missing keys in locales/ru.json\n' + [...missing].join('\n'));
}
const paths = (folder, ext) =>
  fs
    .readdirSync(folder)
    .filter((file) => file.endsWith(ext))
    .map((file) => folder + '/' + file);
requireKeys([...paths('web/src', '.js'), ...paths('mobile', '.js')], /\btr\('([^'\\]+)'\)/g, browser);
requireKeys(
  [...paths('ios/Corona', '.swift'), ...paths('mac', '.swift'), ...paths(packageDir, '.kt')],
  /\blocalCopy\("([^"\\]+)"\)/g,
  apps
);
requireKeys(
  paths('.', '.go').filter((f) => !f.endsWith('_test.go')),
  /\b(?:fail\(\w+,\s*|invalid\(|connectionNotice\(|problem\{\d+,\s*)"([^"\\]+)"/g,
  shared
);

function save(file, content) {
  if (read(file) === content) return;
  if (verify) throw Error('Run node scripts/locales.mjs to update ' + file);
  fs.writeFileSync(file, content);
}
const quote = JSON.stringify;
const keys = Object.keys(apps).sort();
const line = 'Generated from locales/ru.json by scripts/locales.mjs.';
save(
  'ios/Corona/ru.lproj/Localizable.strings',
  '/* ' + line + ' */\n' + keys.map((k) => quote(k) + ' = ' + quote(apps[k]) + ';\n').join('')
);
const kt = packageDir + '/Labels.kt';
const kotlin = (s) => quote(s).replaceAll('$', () => '\\$');
const prefix = (src) => src.replace(/\/\/ Generated from locales\/ru.json by scripts\/locales.mjs.\n/, '');
const before = prefix(read(kt)).split('private val russianLabels =')[0];
save(
  kt,
  before +
    '// ' +
    line +
    '\nprivate val russianLabels = mapOf(\n' +
    keys.map((k) => '    ' + kotlin(k) + ' to ' + kotlin(apps[k]) + ',\n').join('') +
    ')\n'
);
const file = 'web/src/locale.js';
const original = prefix(read(file));
const source = original.replace(
  /const translations = [\s\S]*?;\nconst tr =/,
  () => '// ' + line + '\nconst translations = ' + quote(browser) + ';\nconst tr ='
);
save(
  file,
  await format(source, { filepath: file, printWidth: 110, singleQuote: true, trailingComma: 'es5' })
);
console.log(labels.size + ' Russian labels checked · ' + Object.keys(shared).length + ' shared');
