// Run three browser engines in one call. A connected transport or a
// working incoming camera alone can miss an encoder that sends no video.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { chromium, webkit, firefox } = require('playwright');
const demoDevices = require('./call-devices.cjs');

async function observe({ count, shares, sending }) {
  const tiles = [...document.querySelectorAll('.rtc-visible[data-local="false"]')];
  const camera = tiles.filter((t) => !t.classList.contains('rtc-casting'));
  const screens = tiles.filter((t) => t.classList.contains('rtc-casting'));
  const players = [...document.querySelectorAll('.rtc audio')].filter(
    (a) => a.srcObject?.getAudioTracks().length
  );
  if (
    camera.length !== count - 1 ||
    screens.length !== shares - Number(sending) ||
    players.length !== count - 1
  )
    return false;
  const videos = tiles.map((t) => t.querySelector('video'));
  const active = (media) => media.isConnected && !media.paused && media.readyState >= 2;
  if (!videos.every((v) => active(v) && v.videoWidth > 0) || !players.every((p) => active(p) && !p.muted))
    return false;
  const clocks = players.map((p) => p.currentTime);
  // Firefox reports zero totalVideoFrames for remote WebRTC streams.
  const seen = videos.map((v) => {
    const row = { count: 0 };
    const tick = () => {
      row.count++;
      row.id = v.requestVideoFrameCallback(tick);
    };
    row.id = v.requestVideoFrameCallback(tick);
    return row;
  });
  await new Promise((resolve) => setTimeout(resolve, 1350));
  for (const [i, v] of videos.entries()) v.cancelVideoFrameCallback(seen[i].id);
  return (
    videos.every((v, i) => active(v) && seen[i].count >= 3) &&
    players.every((p, i) => active(p) && p.currentTime > clocks[i] + 0.2)
  );
}

async function run(count) {
  const server = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    [
      '-demo',
      '-listen',
      '127.0.0.1:0',
      '-relay-ip',
      '127.0.0.1',
      '-relay-bind',
      '127.0.0.1:0',
      '-relay-only',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const clients = new Map(),
    pages = [],
    errors = [];
  try {
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Test server did not start')), 12000);
      server.stdout.on('data', (data) => {
        const url = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
        if (url) {
          clearTimeout(timer);
          resolve(url[0]);
        }
      });
      server.once('error', reject);
      server.once('exit', () => {
        clearTimeout(timer);
        reject(Error('Test server stopped'));
      });
    });
    const create = async (page, route, data = {}) => {
      const response = await page.request.post(origin + '/api/v1/' + route, { data });
      assert.equal(response.status(), 200, route);
      return response.json();
    };
    const engines = [firefox, webkit, chromium];
    for (let i = 0; i < count; i++) {
      const engine = engines[i % 3];
      if (!clients.has(engine)) {
        let options = {};
        if (engine === chromium)
          options = {
            channel: process.env.CHROME_CHANNEL || undefined,
            args: ['--mute-audio', '--allow-loopback-in-peer-connection', '--disable-renderer-backgrounding'],
          };
        if (engine === firefox)
          options = {
            firefoxUserPrefs: { 'media.peerconnection.ice.loopback': true, 'media.volume_scale': '0.0' },
          };
        clients.set(engine, await engine.launch(options));
      }
      const page = await clients.get(engine).newPage({
        serviceWorkers: 'block',
        viewport: i % 2 ? { width: 393, height: 852 } : { width: 1100, height: 780 },
      });
      page.setDefaultTimeout(25000);
      page.on('pageerror', (error) => errors.push([engine.name(), error.message]));
      const name = 'Viewer' + i;
      if (!i) await create(page, 'demo');
      else {
        const { invite } = await create(pages[0], 'spaces/1/invites');
        await create(page, 'register', { invite, handle: name, name, password: randomUUID() });
      }
      pages.push(page);
      await page.addInitScript(demoDevices, { index: i, name, audio: true });
      await page.goto(origin + '/calls?space=1');
      assert(
        await page.evaluate(() => !!window.testDevices && navigator.mediaDevices === window.testDevices)
      );
      await page.click(i ? '.live-row' : '[data-action=audio]');
      for (const id of i < 2 ? ['camera', 'display'] : ['camera']) {
        const button = '[data-rtc="' + id + '"]';
        await page.click(button);
        await page.waitForSelector(button + '[aria-pressed=true]');
      }
    }
    const check = async (shares) =>
      Promise.all(
        pages.map(async (page, i) => {
          try {
            await page.waitForSelector('.rtc-stage[data-shares="' + shares + '"]');
            await page.waitForFunction(
              observe,
              { count, shares, sending: i === 1 || (i === 0 && shares === 2) },
              { polling: 250 }
            );
          } catch (error) {
            throw Error(engines[i % 3].name() + ' peer ' + i + ' with ' + shares + ' screens', {
              cause: error,
            });
          }
        })
      );
    await check(2);
    await pages[0].click('[data-rtc=display]');
    await check(1);
    await pages[0].click('[data-rtc=display]');
    await check(2);
    for (const page of pages) await page.click('[data-rtc=leave]');
    assert.deepEqual(errors, []);
    console.log(
      'Mixed browsers',
      count,
      'participants, all remote cameras, audio and two screens, stop and resume passed'
    );
  } finally {
    await Promise.allSettled([...clients.values()].map((b) => b.close()));
    if (server.pid && server.exitCode === null && !server.signalCode) {
      const exit = once(server, 'exit');
      server.kill('SIGINT');
      await exit;
    }
  }
}
(async () => {
  for (const n of [3, 6]) await run(n);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
