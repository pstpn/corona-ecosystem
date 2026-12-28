// Load the last single-video client (0.6.0) against the current
// server. A single legacy participant must not downgrade modern links.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');
const servers = [];
let browser;

async function start(file) {
  const app = spawn(path.resolve(file), ['-demo', '-listen', '127.0.0.1:0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  servers.push(app);
  const [msg] = await once(app.stdout, 'data');
  return msg.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
}
async function rpc(page, origin, route, body = {}) {
  const res = await page.request.post(origin + '/api/v1' + route, { data: body });
  assert.equal(res.status(), 200, route);
  return res.json();
}
async function test(origin, old, legacyServer) {
  const pages = await Promise.all(
    [0, 1, 2].map(() => browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' }))
  );
  const [sender, viewer, guest] = pages;
  const errors = [];
  for (const p of pages) p.on('pageerror', (error) => errors.push(error.message));
  try {
    await rpc(sender, origin, '/demo');
    for (const [page, name] of [
      [viewer, 'Tomas'],
      [guest, 'Rae'],
    ]) {
      const { invite } = await rpc(sender, origin, '/spaces/1/invites');
      await rpc(page, origin, '/register', {
        invite,
        handle: name,
        name,
        password: randomBytes(18).toString('hex'),
      });
    }
    const source = legacyServer ? pages.slice(0, 2) : [guest];
    for (const p of source)
      for (const filename of ['/src/rtc.js', '/rtc.css']) {
        const response = await p.request.get((legacyServer ? old.current : old.previous) + filename);
        assert(response.ok());
        // The old HTML has just one call script. Load the complete current
        // room in that slot, in the same order used by the native bundles.
        if (legacyServer && filename === '/src/rtc.js') {
          const scripts = [];
          for (const file of [
            'meeting',
            'choice',
            'watch-media',
            'watch-stream',
            'watch-timer',
            'watch',
            'call-layout',
            'call-motion',
            'presentation',
            'call-video',
          ]) {
            const src = await p.request.get(old.current + '/src/' + file + '.js');
            assert(src.ok());
            scripts.push(await src.text());
          }
          scripts.push(await response.text());
          const body = scripts.join('\n');
          await p.route(origin + filename, (r) => r.fulfill({ contentType: 'text/javascript', body }));
        } else if (legacyServer && filename === '/rtc.css') {
          const sheet = await p.request.get(old.current + '/pearl.css');
          const activities = await p.request.get(old.current + '/choice.css');
          assert(sheet.ok() && activities.ok());
          const body = (await sheet.text()) + (await response.text()) + (await activities.text());
          await p.route(origin + filename, (r) => r.fulfill({ contentType: 'text/css', body }));
        } else await p.route(origin + filename, (r) => r.fulfill({ response }));
      }
    await sender.addInitScript(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 800;
        canvas.height = 400;
        const ctx = canvas.getContext('2d');
        const capture = canvas.captureStream(10);
        const timer = setInterval(() => {
          if (!capture.active) return clearInterval(timer);
          ctx.fillStyle = '#153040';
          ctx.fillRect(0, 0, 800, 400);
          ctx.fillStyle = 'white';
          ctx.fillRect((Date.now() / 7) % 764, 180, 36, 45);
        }, 100);
        return capture;
      };
    });
    for (const p of pages) {
      p.setDefaultTimeout(15500);
      await p.goto(origin + '/calls?space=1');
    }
    await sender.click('[data-action=audio]');
    await sender.click('[data-rtc=camera]');
    assert.deepEqual(errors, []);
    for (const p of [guest, viewer]) {
      // Only the room script changes for the guest. The surrounding server
      // page determines whether Join has an intermediate device screen.
      if (legacyServer) {
        await p.click('.live-row');
        await p.click('[data-rtc=listen]');
      } else await p.click('[data-action=listen]');
      await p.waitForSelector('.rtc-visible video');
    }
    await sender.click('[data-rtc=display]');
    await guest.waitForSelector('.rtc-casting.rtc-visible');
    if (legacyServer) await viewer.waitForSelector('.rtc-casting.rtc-visible');
    else await viewer.waitForSelector('.rtc-screens .rtc-visible');
    await guest.waitForFunction(() => document.querySelector('.rtc-casting video')?.videoWidth > 0);
    assert.equal(await guest.locator('.rtc-visible').count(), 1);
    assert.equal(await viewer.locator('.rtc-visible').count(), legacyServer ? 1 : 2);
    assert.equal(await sender.locator('[data-rtc=camera]').getAttribute('aria-pressed'), 'true');
    await sender.click('[data-rtc=display]');
    for (const p of [guest, viewer]) {
      await p.waitForSelector('.rtc-casting', { state: 'detached' });
      await p.waitForSelector('.rtc-visible video');
    }
    for (const p of pages) await p.click('[data-rtc=leave]');
    assert.deepEqual(errors, []);
    console.log(
      legacyServer
        ? 'Old server fallback and automatic camera return passed'
        : 'Mixed room kept screen and camera on compatible links only'
    );
  } finally {
    await Promise.all(pages.map((p) => p.close()));
  }
}
(async () => {
  try {
    const previous = await start(process.env.LEGACY_CALLS_BINARY);
    const current = await start(process.env.CORONA_BINARY);
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: [
        '--allow-loopback-in-peer-connection',
        '--disable-webgl',
        '--mute-audio',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
      ],
    });
    await test(current, { current, previous }, false);
    await test(previous, { current, previous }, true);
  } finally {
    await browser?.close();
    for (const s of servers)
      if (s.exitCode === null) {
        const ended = once(s, 'exit');
        s.kill('SIGINT');
        await ended;
      }
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
