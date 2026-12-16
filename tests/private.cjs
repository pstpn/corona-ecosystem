// Forward an isolated socket just as an SSH client does. A tunnel must
// never offer the host's local-network controls or use a desktop cookie.
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('playwright');
const { setTimeout: delay } = require('node:timers/promises');
async function run() {
  if (process.platform === 'win32') return;
  const dir = fs.mkdtempSync('/tmp/corona-private-');
  const socket = path.join(dir, 'http.sock');
  const code = randomBytes(20).toString('hex');
  const file = path.join(dir, 'setup');
  fs.writeFileSync(file, code, { mode: 0o600 });
  const proc = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-listen', 'unix:' + socket, '-data', path.join(dir, 'data')],
    {
      env: { ...process.env, CORONA_SETUP_FILE: file },
      stdio: ['ignore', 'pipe', 'inherit'],
    }
  );
  const forward = net.createServer((c) => {
    const stream = net.connect(socket);
    c.on('error', () => stream.destroy());
    stream.on('error', () => c.destroy());
    c.pipe(stream).pipe(c);
  });
  let browser;
  try {
    for (let i = 0; i < 200 && !fs.existsSync(socket); i++) await delay(40);
    assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
    forward.listen(0, '127.0.0.1');
    await once(forward, 'listening');
    const origin = 'http://127.0.0.1:' + forward.address().port;
    const meta = await (await fetch(origin + '/api/v1/status')).json();
    assert(meta.needsSetup && meta.setupCodeRequired && meta.privateTunnel);
    assert(!meta.localDesktop && !meta.wifi && !meta.demo);
    const denied = await fetch(origin + '/api/v1/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'New visitor',
        handle: 'account',
        space: 'Workspace',
        password: randomBytes(16).toString('hex'),
      }),
    });
    assert.equal(denied.status, 403);
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: ['--disable-webgl'],
    });
    const owner = await browser.newPage({ reducedMotion: 'reduce' });
    await owner.addInitScript(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.clip = text;
          },
        },
      })
    );
    await owner.goto(origin);
    await owner.click('[data-action=setup]');
    for (const [key, value] of Object.entries({
      setup: code,
      name: 'Morgan',
      space: 'Books',
      password: randomBytes(15).toString('hex'),
    }))
      await owner.fill('input[name="' + key + '"]', value);
    await owner.click('.submit');
    await owner.waitForSelector('.space-cover');
    const cookies = await owner.context().cookies();
    assert(cookies.some((c) => c.name === 'corona_tunnel' && c.httpOnly));
    assert.equal(await owner.locator('#lan-control').count(), 0);
    await owner.click('[data-action=invite]');
    await owner.click('.copy-invitation');
    const link = await owner.evaluate(() => window.clip);
    assert(link.startsWith(origin + '/join#'));
    const guest = await browser.newPage({ reducedMotion: 'reduce' });
    await guest.goto(link);
    await guest.waitForSelector('form[data-form=register]');
    await guest.fill('input[name=name]', 'Reader');
    await guest.fill('input[name=password]', randomBytes(15).toString('hex'));
    await guest.click('.submit');
    await guest.waitForSelector('.space-cover');
    console.log('Private socket, setup challenge, cookie isolation, invitation and second account passed');
  } finally {
    await browser?.close();
    forward.close();
    if (proc.exitCode === null) {
      const ended = once(proc, 'exit');
      proc.kill('SIGTERM');
      await ended;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(
    e.name,
    e.stack
      ?.split('\n')
      .filter((l) => l.includes('private.cjs'))
      .join(' ')
  );
  process.exitCode = 1;
});
