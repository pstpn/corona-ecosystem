// Exercise a real invitation with two accounts, local media and muted speakers.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function run() {
  const server = spawn(process.env.CORONA_BINARY || 'build/corona', ['-demo', '-listen', '127.0.0.1:0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  try {
    const [line] = await once(server.stdout, 'data');
    const host = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: [
        '--allow-loopback-in-peer-connection',
        '--disable-webgl',
        '--mute-audio',
        '--autoplay-policy=no-user-gesture-required',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
      ],
    });
    const page = async (width, storageState) => {
      const p = await browser.newPage({
        viewport: { width, height: 820 },
        storageState,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      p.setDefaultTimeout(14000);
      p.on('pageerror', (e) => console.error(e.message));
      return p;
    };

    const caller = await page(1280),
      phone = await page(393);
    const post = async (p, path, data = {}) => {
      const response = await p.request.post(host + '/api/v1/' + path, { data });
      assert.equal(response.status(), 200);
      return response.json();
    };
    await post(caller, 'demo');
    const { invite } = await post(caller, 'spaces/1/invites');
    const { user } = await post(phone, 'register', {
      invite,
      handle: 'sky',
      name: 'Sky',
      password: 'only a local fixture',
    });
    const direct = await post(caller, 'spaces/1/direct', { user: user.id });
    await phone.addInitScript(() => {
      window.ringers = [];
      const create = AudioContext.prototype.createBufferSource;
      AudioContext.prototype.createBufferSource = function (...args) {
        const source = create.apply(this, args),
          start = source.start.bind(source);
        source.start = (...times) => {
          if (source.loop) window.ringers.push(this);
          return start(...times);
        };
        return source;
      };
    });
    await Promise.all([caller.goto(host + '/calls?space=' + direct.id), phone.goto(host + '/chat?space=1')]);
    const start = async () => {
      await caller.click('[data-action=audio]');
      await caller.waitForSelector('[data-rtc=leave]:visible');
      await phone.waitForSelector('#incoming-call .answer');
    };
    const end = () => caller.click('[data-rtc=leave]');
    const stopped = async () =>
      phone.waitForFunction(
        () =>
          !document.querySelector('#incoming-call') &&
          window.ringers.length > 0 &&
          window.ringers.every((c) => c.state === 'closed'),
        null,
        { timeout: 3500 }
      );
    await start();
    await phone.waitForFunction(() => window.ringers.some((c) => c.state === 'running'));
    // Cancellation must work even when the next roster request cannot complete.
    await phone.route('**/api/v1/calls', (route) => route.abort());
    await end();
    await stopped();
    await phone.unroute('**/api/v1/calls');
    await phone.reload();
    await phone.waitForSelector('.workspace');
    // A fresh offer follows the short duplicate protection window.
    await caller.waitForTimeout(4200);
    await start();
    await phone.click('#incoming-call .answer');
    await phone.waitForSelector('.rtc-state.is-online');
    await end();
    await phone.waitForSelector('#rtc-window', { state: 'detached', timeout: 4500 });
    await phone.evaluate(() => {
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => {
        await new Promise((r) => (window.permit = r));
        return capture(c);
      };
    });
    await start();
    await phone.click('#incoming-call .answer');
    await phone.waitForFunction(() => typeof window.permit === 'function');
    await end();
    await caller.waitForFunction(async () => !(await (await fetch('/api/v1/calls')).json()).calls.length);
    await phone.evaluate(() => window.permit());
    await phone.waitForSelector('#rtc-window', { state: 'detached', timeout: 6000 });
    assert.equal((await (await phone.request.get(host + '/api/v1/calls')).json()).calls.length, 0);
    console.log(
      'Caller hung up before answer, after answer and during permission prompt. Player closed without a roster refresh.'
    );
  } finally {
    await browser?.close();
    server.kill();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
