// One palette and scale for the workspace, embedded calls and native apps.
import fs from 'node:fs';
import { format, resolveConfig } from 'prettier';

const read = (file) => fs.readFileSync(file, 'utf8');
const tokens = JSON.parse(read('kit/tokens.json'));
const { colors, spacing, rounded, target, motion, typography } = tokens;
const verify = process.argv.includes('--check');
const entries = Object.entries;
const credit = 'Generated from kit/tokens.json by scripts/design.mjs.';

function save(file, content) {
  if (fs.existsSync(file) && read(file) === content) return;
  if (verify) throw Error('Run npm run design to update ' + file);
  fs.writeFileSync(file, content);
}

for (const [name, hex] of entries(colors)) {
  if (!/^#[a-f0-9]{6}$/.test(hex)) throw Error('Invalid color for ' + name);
}
for (const [name, n] of entries({ ...spacing, ...rounded, ...target })) {
  if (!Number.isInteger(n) || n < 1) throw Error('Invalid dimension for ' + name);
}
if (target.web < 44 || target.ios < 44 || target.android < 48) throw Error('Check minimum touch targets');

const css = [`/* ${credit} */`, ':root {'];
const declare = (name, value) => css.push(`  --ui-${name}: ${value};`);
for (const [name, hex] of entries(colors)) declare(name, hex);
for (const [name, n] of entries(spacing)) declare(name, n + 'px');
for (const [name, n] of entries(rounded)) declare('radius-' + name, n + 'px');
declare('target', target.web + 'px');
for (const [name, n] of entries(motion)) declare(name, typeof n === 'number' ? n + 'ms' : n);
for (const [name, role] of entries(typography)) {
  declare(name, `${role.fontWeight} ${role.fontSize}/${role.lineHeight} Manrope, system-ui, sans-serif`);
  declare(name + '-tracking', role.letterSpacing);
}
css.push('}', '', read('kit/controls.css'));
const sheet = 'web/pearl.css';
save(sheet, await format(css.join('\n'), { ...(await resolveConfig(sheet)), filepath: sheet }));

const distances = {
  ...spacing,
  radius: rounded.regular,
  radiusSmall: rounded.small,
  radiusLarge: rounded.large,
};
const times = entries(motion).filter(([, value]) => typeof value === 'number');
function rgb(name) {
  const channels = colors[name]
    .slice(1)
    .match(/../g)
    .map((hex) => parseInt(hex, 16));
  return ['red', 'green', 'blue'].map((key, i) => key + ': ' + channels[i] + ' / 255').join(', ');
}
const ios = {
  coronaPearl: 'pearl',
  coronaBeam: 'slate',
  coal: 'ink',
  raised: 'panel',
  quiet: 'quiet',
  lagoon: 'sky',
  fern: 'jade',
  bloom: 'rose',
  iris: 'iris',
};
const swift = [
  '// ' + credit,
  'extension Color {',
  ...entries(ios).map(([field, name]) => `  static let ${field} = Color(${rgb(name)})`),
  '  static let products: [Color] = [.coronaPearl, .lagoon, .fern, .bloom, .iris]',
  '}',
  '',
  'enum CoronaStyle {',
  ...entries({ ...distances, minimumTarget: target.ios }).map(
    ([field, n]) => `  static let ${field}: CGFloat = ${n}`
  ),
  ...times.map(([field, n]) => `  static let ${field}: Double = ${n / 1000}`),
  '}',
].join('\n');
const glow = 'ios/Corona/Glow.swift';
const block = /\/\/ Generated from kit\/tokens.json[\s\S]*?(?=\n\/\/ End of shared styles\.)/;
if (!block.test(read(glow))) throw Error('Missing style markers in ' + glow);
save(
  glow,
  read(glow).replace(block, () => swift)
);

const android = {
  Sky: 'sky',
  Jade: 'jade',
  Rose: 'rose',
  Iris: 'iris',
  Coal: 'ink',
  Pearl: 'pearl',
  Snow: 'snow',
  Quiet: 'quiet',
  Panel: 'panel',
  Line: 'line',
};
const kotlin = [
  'package org.pstpn.corona',
  '',
  'import androidx.compose.ui.graphics.Color',
  'import androidx.compose.ui.unit.dp',
  '',
  '// ' + credit,
  ...entries(android).map(
    ([field, name]) => `val ${field} = Color(0xFF${colors[name].slice(1).toUpperCase()})`
  ),
  '',
  'internal object CoronaStyle {',
  ...entries({ ...distances, minimumTarget: target.android }).map(
    ([field, n]) => `    val ${field} = ${n}.dp`
  ),
  ...times.map(([field, n]) => `    const val ${field} = ${n}`),
  '}',
  '',
];
save('android/app/src/main/java/org/pstpn/corona/PearlTheme.kt', kotlin.join('\n'));

// Keep the wire values stable while rendering the same marks on every screen.
const marks = JSON.parse(read('kit/reactions.json'));
const languages = JSON.parse(read('locales/ru.json'));
for (const { id, label, tint, path } of marks) {
  if (
    !/^[a-z]+$/.test(id) ||
    !/^#[a-f0-9]{6}$/.test(tint) ||
    !/^[MLHCASVZQ0-9. ,-]+$/.test(path) ||
    !languages.shared[label]
  )
    throw new Error('Invalid reaction asset: ' + id);
  const asset = 'reaction_' + id;
  const imageset = 'ios/Corona/Assets.xcassets/' + asset + '.imageset';
  if (!verify) fs.mkdirSync(imageset, { recursive: true });
  const manifest = {
    images: [{ filename: asset + '.svg', idiom: 'universal' }],
    info: { author: 'xcode', version: 1 },
    properties: { 'preserves-vector-representation': true, 'template-rendering-intent': 'template' },
  };
  save(
    imageset + '/Contents.json',
    await format(JSON.stringify(manifest), { parser: 'json', ...(await resolveConfig('kit/reactions.json')) })
  );
  save(
    imageset + '/' + asset + '.svg',
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
  <path d="${path}" fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`
  );
  save(
    'android/app/src/main/res/drawable/' + asset + '.xml',
    `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp"
    android:viewportWidth="24" android:viewportHeight="24">
    <path
        android:pathData="${path}"
        android:strokeColor="#FFFFFFFF" android:strokeWidth="1.8"
        android:strokeLineCap="round" android:strokeLineJoin="round" />
</vector>
`
  );
}
const file = 'web/src/reaction-icons.js';
save(
  file,
  await format(
    "// Generated from kit/reactions.json by scripts/design.mjs.\n'use strict';\nconst reactionIcons = " +
      JSON.stringify(marks) +
      ';\n',
    { ...(await resolveConfig(file)), filepath: file }
  )
);

// Keep the portable design reference in sync without rewriting its prose.
const guide = [
  '---',
  'name: Corona Pearl',
  'colors:',
  ...entries(colors).map(([key, value]) => `  ${key}: "${value}"`),
  'typography:',
  ...entries(typography).flatMap(([key, values]) => [
    '  ' + key + ':',
    '    fontFamily: "Manrope, system-ui, sans-serif"',
    ...entries(values).map(([prop, value]) => '    ' + prop + ': ' + JSON.stringify(value)),
  ]),
  'rounded:',
  ...entries(rounded).map(([key, n]) => `  ${key}: "${n}px"`),
  'spacing:',
  ...entries(spacing).map(([key, n]) => `  ${key}: "${n}px"`),
  '---',
  '',
];
save('DESIGN.md', guide.join('\n') + read('DESIGN.md').replace(/^---\n[\s\S]*?\n---\n/, ''));
console.log('Pearl · ' + Object.keys(colors).length + ' colors · web, iOS and Android');
