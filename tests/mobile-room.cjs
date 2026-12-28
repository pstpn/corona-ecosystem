// Start a disposable room. Browsers use synthetic video. In the optional
// sender check, only the tester can approve sharing the emulator's screen.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');

const demoDevices = require('./call-devices.cjs');

// Wait for every receiver to present frames in the new orientation. Also
// verify that the first presentation continues through the turn and stop.
function phoneMonitor(pages, presenter) {
  let state = '',
    counts = null;
  return async () => {
    const views = await Promise.all(
      pages.map((page) =>
        page.evaluate((id) => {
          const tiles = [...document.querySelectorAll('.rtc-screens .rtc-tile')];
          const first = tiles.find((tile) => tile.dataset.peer === id)?.querySelector('video');
          const shown = (video) => {
            const quality = video.getVideoPlaybackQuality();
            return quality.totalVideoFrames - quality.droppedVideoFrames;
          };
          if (!first?.videoWidth || first.paused) return { state: 'waiting' };
          const other = tiles.find((tile) => tile.dataset.peer !== id);
          if (!other) return { state: 'off', first: shown(first) };
          const v = other.querySelector('video');
          if (!v.videoWidth || !v.videoHeight || v.paused || !other.classList.contains('rtc-visible'))
            return { state: 'waiting' };
          return {
            state: v.videoWidth > v.videoHeight ? 'landscape' : 'portrait',
            first: shown(first),
            frames: shown(v),
          };
        }, presenter)
      )
    );
    if (!views.every((v) => v.state === views[0].state)) return;
    const mode = views[0].state;
    if (mode === 'waiting') return;
    if (mode !== state) {
      state = mode;
      counts = views;
    } else if (
      counts &&
      views.every(
        (v, i) => v.first >= counts[i].first + 3 && (mode === 'off' || v.frames >= counts[i].frames + 3)
      )
    ) {
      if (mode === 'off') console.log('Phone screen off', views.length);
      else console.log('Phone screen playing', mode, views.length);
      counts = null;
    }
  };
}

async function start() {
  const seats = Number(process.env.MOBILE_PEERS || 2);
  assert([2, 5].includes(seats), 'Use two or five browsers plus one phone');
  const duration = Number(process.env.MOBILE_SECONDS || 240);
  const fromPhone = process.env.MOBILE_PRESENTER === '1';
  const russian = process.env.MOBILE_LANGUAGE === 'ru';
  const presenters = fromPhone ? 1 : 2;
  assert(Number.isInteger(duration) && duration >= 12 && duration <= 900);
  let browser,
    stopping = false;
  const pages = [];
  const server = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    [
      '-demo',
      '-listen',
      '127.0.0.1:7480',
      '-relay-ip',
      '127.0.0.1',
      '-relay-bind',
      '127.0.0.1:7482',
      '-relay-only',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const stop = () => {
    stopping = true;
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Demo server did not start')), 12000);
      server.stdout.on('data', (data) => {
        if (data.toString().includes('http://127.0.0.1:7480')) {
          clearTimeout(timer);
          resolve();
        }
      });
      server.once('error', reject);
      server.once('exit', () => {
        clearTimeout(timer);
        reject(new Error('Demo server exited'));
        stop();
      });
    });
    const origin = 'http://127.0.0.1:7480';
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: [
        '--mute-audio',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--allow-loopback-in-peer-connection',
      ],
    });
    const create = async (p, url, data = {}) => {
      const response = await p.request.post(origin + '/api/v1' + url, { data });
      assert.equal(response.status(), 200, url);
      return response.json();
    };
    const owner = await browser.newPage({ serviceWorkers: 'block' });
    await create(owner, '/demo');
    const errors = [];
    const names = ['Nika', 'Lev', 'Masha', 'Anna', 'Ilya'];
    const labels = russian ? ['Ника', 'Лев', 'Маша', 'Анна', 'Илья'] : names;
    for (const [index, handle] of names.slice(0, seats).entries()) {
      const name = labels[index];
      const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 980, height: 708 } });
      pages.push(page);
      page.on('pageerror', (error) => errors.push(error.name));
      page.setDefaultTimeout(20000);
      const { invite } = await create(owner, '/spaces/1/invites');
      await create(page, '/register', { invite, handle, name, password: randomUUID() });
      await page.addInitScript(demoDevices, { name, index, russian });
      await page.goto(origin + '/calls?space=1');
      assert(
        await page.evaluate(() => !!window.testDevices && navigator.mediaDevices === window.testDevices)
      );
      await page.click('[data-action=listen]');
      await page.waitForSelector('.rtc-stage[data-total="' + (index + 1) + '"]');
      await page.click('[data-rtc=camera]');
      if (index < presenters) await page.click('[data-rtc=display]');
    }
    await Promise.all(
      pages.map((page) =>
        page.waitForFunction((n) => {
          const videos = document.querySelectorAll('.rtc-visible video');
          return videos.length === n && [...videos].every((v) => v.videoWidth > 0 && !v.paused);
        }, seats + presenters)
      )
    );
    assert.deepEqual(errors, []);
    const monitor = fromPhone
      ? phoneMonitor(
          pages,
          await pages[0].locator('.rtc-screens .rtc-tile[data-local=true]').getAttribute('data-peer')
        )
      : null;
    const deadline = Date.now() + duration * 1000;
    let last = 0;
    console.log('Mobile room ready', seats);
    while (!stopping && Date.now() < deadline) {
      const size = await pages[0].locator('.rtc-stage').getAttribute('data-total');
      if (last !== size) {
        console.log('Connected devices', size);
        last = size;
      }
      if (monitor && Number(size) === seats + 1) await monitor();
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      server.kill('SIGINT');
      await once(server, 'exit').catch(() => {});
    }
  }
}
start().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
