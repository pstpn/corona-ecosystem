// Build an allowlisted app directory so user data and signing material never enter an archive.
import { version, buildNumber } from '../release/version.mjs';
import { packager } from '@electron/packager';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const desktop = fileURLToPath(new URL('.', import.meta.url));
const root = path.dirname(desktop);
process.chdir(desktop);
const build = path.join(desktop, 'build');
const out = path.resolve(process.env.CORONA_DESKTOP_OUT || path.join(root, 'dist', 'desktop'));
const meta = JSON.parse(fs.readFileSync('package.json'));
const electronVersion = meta.devDependencies.electron;
const zipDir = process.env.CORONA_ELECTRON_ZIPS;
const run = (exe, args, options = {}) => execFileSync(exe, args, { stdio: 'inherit', ...options });
const copy = (file, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(file, to);
};
const platforms = { darwin: 'darwin', linux: 'linux', win32: 'windows' };
const archs = { x64: 'amd64', arm64: 'arm64' };

function prepare(folder, platform, arch) {
  const exe = platform === 'win32' ? 'corona-server.exe' : 'corona-server';
  const binary = path.join(folder, exe);
  const flags = platform === 'win32' ? '-s -w -H=windowsgui' : '-s -w';
  run('go', ['build', '-buildvcs=false', '-trimpath', '-ldflags=' + flags, '-o', binary, '.'], {
    cwd: root,
    env: { ...process.env, CGO_ENABLED: '0', GOOS: platforms[platform], GOARCH: archs[arch] },
  });
  fs.chmodSync(binary, 0o755);
  for (const name of ['mark.svg', 'app-192.png', 'manrope.woff2', 'cyrillic.woff2', 'OFL.txt'])
    copy('../web/assets/' + name, path.join(folder, 'ui', name));
  copy('../site/pearl.webp', path.join(folder, 'ui', 'pearl.webp'));
  copy('../web/src/light.js', path.join(folder, 'ui', 'light.js'));
  return binary;
}

function makeIcon(tmp, platform) {
  const src = path.resolve('../web/assets/app-1024.png');
  if (platform === 'darwin') {
    const dir = path.join(tmp, 'corona.iconset');
    fs.mkdirSync(dir);
    for (const size of [16, 32, 128, 256, 512])
      for (const scale of [1, 2]) {
        const pixels = String(size * scale);
        run(
          'sips',
          [
            '-z',
            pixels,
            pixels,
            src,
            '--out',
            path.join(dir, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`),
          ],
          { stdio: 'ignore' }
        );
      }
    const icns = path.join(tmp, 'corona.icns');
    run('iconutil', ['-c', 'icns', dir, '-o', icns]);
    return icns;
  }
  if (platform === 'win32') {
    const data = fs.readFileSync('../web/assets/app-192.png');
    const header = Buffer.alloc(22);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);
    header[6] = header[7] = 192;
    header.writeUInt16LE(1, 10);
    header.writeUInt16LE(32, 12);
    header.writeUInt32LE(data.length, 14);
    header.writeUInt32LE(22, 18);
    const ico = path.join(tmp, 'corona.ico');
    fs.writeFileSync(ico, Buffer.concat([header, data]));
    return ico;
  }
  return path.resolve('../web/assets/app-512.png');
}

async function pack(platform, arch) {
  if (!Object.hasOwn(platforms, platform) || !Object.hasOwn(archs, arch))
    throw Error('Use darwin, linux or win32 and arm64 or x64');
  if (platform === 'darwin' && process.platform !== 'darwin')
    throw Error('Build the Mac application on macOS.');
  if (zipDir) {
    const filename = `electron-v${electronVersion}-${platform}-${arch}.zip`;
    const hash = createHash('sha256')
      .update(fs.readFileSync(path.join(zipDir, filename)))
      .digest('hex');
    if (hash !== JSON.parse(fs.readFileSync('node_modules/electron/checksums.json'))[filename])
      throw Error('Invalid Electron runtime digest.');
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-pack-'));
  try {
    const src = path.join(temp, 'src');
    const binary = prepare(path.join(temp, 'resources'), platform, arch);
    for (const name of [
      'main.cjs',
      'launcher.cjs',
      'picker.cjs',
      'bridge.cjs',
      'policy.cjs',
      'home.html',
      'home.js',
      'share.html',
      'share.js',
      'shell.css',
    ])
      copy(name, path.join(src, name));
    fs.cpSync(path.join(temp, 'resources', 'ui'), path.join(src, 'build', 'ui'), { recursive: true });
    fs.writeFileSync(
      path.join(src, 'package.json'),
      JSON.stringify({
        name: meta.name,
        productName: meta.productName,
        version,
        main: meta.main,
        license: meta.license,
      })
    );
    const [folder] = await packager({
      dir: src,
      platform,
      arch,
      out,
      overwrite: true,
      name: meta.productName,
      executableName: platform === 'linux' ? 'corona-desktop' : meta.productName,
      appBundleId: 'org.pstpn.corona.desktop',
      appVersion: version,
      buildVersion: String(buildNumber),
      win32metadata: {
        CompanyName: 'Corona contributors',
        FileDescription: meta.productName,
        ProductName: meta.productName,
      },
      electronVersion,
      electronZipDir: zipDir,
      icon: makeIcon(temp, platform),
      asar: true,
      prune: false,
      extraResource: [binary, path.join(root, 'LICENSE'), path.join(root, 'docs', 'notice.txt')],
      extendInfo: {
        NSMicrophoneUsageDescription: 'Use the microphone when you start or answer an audio or video call.',
        NSCameraUsageDescription: 'Show your camera in video calls.',
        NSLocalNetworkUsageDescription: 'Connect to a group on your local network.',
      },
      osxSign: false,
    });
    const base = 'corona-desktop-' + platforms[platform] + '-' + archs[arch];
    if (platform === 'darwin') {
      const app = path.join(folder, meta.productName + '.app');
      run('codesign', ['--force', '--deep', '--sign', '-', app]);
      run('codesign', ['--verify', '--deep', '--strict', app]);
      run('ditto', ['-c', '-k', '--norsrc', '--keepParent', app, path.join(out, base + '.zip')]);
    } else if (platform === 'linux') {
      copy('../web/assets/app-512.png', path.join(folder, 'corona.png'));
      copy('corona.desktop', path.join(folder, 'corona.desktop'));
      run('tar', ['-czf', path.join(out, base + '.tar.gz'), '-C', out, path.basename(folder)]);
    } else {
      const archive = path.join(out, base + '.zip');
      if (fs.existsSync(archive)) fs.unlinkSync(archive);
      if (process.platform === 'win32') run('tar', ['-a', '-cf', archive, '-C', out, path.basename(folder)]);
      else run('zip', ['-qr', '-X', archive, path.basename(folder)], { cwd: out });
    }
    console.log('Packaged', base);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--dev') {
  fs.mkdirSync(build, { recursive: true });
  prepare(build, process.platform, process.arch);
} else await pack(process.argv[2] || process.platform, process.argv[3] || process.arch);
