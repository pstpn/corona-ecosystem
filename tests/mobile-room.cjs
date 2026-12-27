// Start a disposable room. Browsers use synthetic video. In the optional
// sender check, only the tester can approve sharing the emulator's screen.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');

function demoDevices({ name, index, russian }) {
  // Synthetic moving sources make a frozen WebView distinguishable from
  // a still diagram. Avoid noisy audio in unattended simulator runs.
  const source = (display) => {
    const canvas = document.createElement('canvas');
    const w = display ? 1280 : 640,
      h = display ? 720 : 360;
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d', { alpha: false });
    const stream = canvas.captureStream(display ? 12 : 18);
    const color = ['#173c37', '#273451', '#482e50', '#143447', '#5a4331'][index];
    const start = performance.now();
    const draw = () => {
      if (!stream.active) {
        clearInterval(timer);
        return;
      }
      const t = (performance.now() - start) / 1000;
      g.fillStyle = color;
      g.fillRect(0, 0, w, h);
      if (display) {
        g.fillStyle = '#f0f3ff';
        g.font = '600 64px system-ui';
        const titles = russian ? ['Вечерний маршрут', 'Профиль тропы'] : ['Night walk', 'Trail profile'];
        g.fillText(titles[index], 72, 112);
        g.font = '34px system-ui';
        g.fillText(name + '    ' + Math.floor(t) + (russian ? ' с' : ' s'), 76, 171);
        g.fillStyle = '#94e5cd';
        for (let i = 0; i < 34; i++) {
          const v = 100 * (1 + Math.sin(i * 0.27 + t * 0.86)) + 70 * (1 + Math.sin(i * 0.65 - t));
          g.fillRect(75 + 33 * i, 602 - v, 22, v);
        }
        g.fillStyle = '#cfdaed';
        g.fillRect(72, 616, 1118, 3);
        g.fillText('16:00', 72, 664);
        g.fillText('18:30', 1094, 664);
      } else {
        const x = w / 2 + 45 * Math.sin(t * 0.8 + index);
        const y = h / 2 + 24 * Math.cos(t + index);
        g.fillStyle = '#a7c3fd';
        g.beginPath();
        g.arc(x, y, 82, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#162638';
        g.font = '600 86px system-ui';
        g.textAlign = 'center';
        g.fillText(name[0], x, y + 29);
      }
    };
    const timer = setInterval(draw, display ? 80 : 54);
    draw();
    return stream;
  };
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (c.audio || !c.video) throw new Error('Only synthetic video is available');
    return source(false);
  };
  navigator.mediaDevices.getDisplayMedia = async () => source(true);
}

// A resize can change dimensions without delivering any new pixels. Wait
// for all viewers to advance in the same orientation before logging it.
function phoneMonitor(pages, presenter) {
  let state = '',
    counts = null;
  return async () => {
    const views = await Promise.all(
      pages.map((page) =>
        page.evaluate((id) => {
          const tiles = [...document.querySelectorAll('.rtc-screens .rtc-tile')];
          const other = tiles.find((tile) => tile.dataset.peer !== id);
          if (!other) return { state: 'off' };
          const v = other.querySelector('video');
          if (!v.videoWidth || !v.videoHeight || v.paused || !other.classList.contains('rtc-visible'))
            return { state: 'waiting' };
          return {
            state: v.videoWidth > v.videoHeight ? 'landscape' : 'portrait',
            frames: v.getVideoPlaybackQuality().totalVideoFrames,
          };
        }, presenter)
      )
    );
    if (!views.every((v) => v.state === views[0].state)) return;
    const mode = views[0].state;
    if (mode === 'waiting') return;
    if (mode !== state) {
      state = mode;
      counts = mode === 'off' ? null : views.map((v) => v.frames);
      if (!counts) console.log('Phone screen off', views.length);
    } else if (counts && views.every((v, i) => v.frames >= counts[i] + 3)) {
      console.log('Phone screen playing', mode, views.length);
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
