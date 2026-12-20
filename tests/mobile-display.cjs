// Exercise the exact bundled call page with synthetic, camera-free frames.
// The system picker and OS capture still require a physical iPhone.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');

async function exercise(engine, origin) {
  const browser = await engine.launch(
    engine === chromium ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
  );
  try {
    const page = await browser.newPage({
      viewport: { width: 393, height: 819 },
      locale: 'ru',
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      const stats = (window.displayTest = { last: 0, stops: 0, media: [], tracks: [] });
      const capture = HTMLCanvasElement.prototype.captureStream;
      HTMLCanvasElement.prototype.captureStream = function (...args) {
        const stream = capture.apply(this, args);
        stats.tracks.push(...stream.getTracks());
        return stream;
      };
      const handler = {
        postMessage(raw) {
          const { id, body } = JSON.parse(raw);
          let data = true;
          switch (body.action) {
            case 'join':
              data = {
                id: 'fixture',
                peer: 'one',
                key: 'test',
                version: 1,
                peers: [{ id: 'one', user: 1, name: 'River', splitVideo: true }],
              };
              break;
            case 'poll':
              return;
            case 'screenStart':
              stats.last = body.token;
              break;
            case 'screenStop':
              stats.stops++;
              break;
            case 'media':
              stats.media.push(body);
              break;
          }
          queueMicrotask(() => window.complete(id, { data }));
        },
      };
      Object.defineProperty(window, 'webkit', {
        configurable: true,
        value: { messageHandlers: { corona: handler } },
      });
    });
    await page.goto(origin);
    await page.evaluate(() => window.ready('Screen test', 'listen', '', true));
    const display = page.locator('[data-rtc=display]');
    await display.waitFor({ state: 'visible' });
    const frame = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 568;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#7798c4';
      ctx.fillRect(0, 0, 320, 568);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    const start = async () => {
      const old = await page.evaluate(() => window.displayTest.last);
      await display.click();
      await page.waitForFunction((value) => window.displayTest.last > value, old);
      return page.evaluate(() => window.displayTest.last);
    };
    const cancel = await start();
    await page.evaluate((token) => window.screenEnded(token, false), cancel);
    assert.equal(await display.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => window.displayTest.tracks.length), 0);
    const send = (token) => page.evaluate(([id, body]) => window.screenFrame(id, body), [token, frame]);
    const first = await start();
    assert.equal(await send(cancel), false);
    assert(await send(first));
    await page.waitForFunction(() => window.displayTest.media.at(-1)?.screen);
    assert.equal(await display.getAttribute('aria-pressed'), 'true');
    assert(await page.locator('.rtc-sharing').isVisible());
    assert.equal(await page.locator('.rtc-screens video').count(), 0);
    assert.equal(await page.evaluate(() => window.displayTest.media.some((m) => m.mic || m.camera)), false);
    await display.click();
    await page.waitForFunction(
      () => window.displayTest.stops === 1 && !window.displayTest.media.at(-1)?.screen
    );
    assert.equal(await send(first), false);
    const second = await start();
    assert(await send(second));
    await page.waitForFunction(() => window.displayTest.media.at(-1)?.screen);
    await page.evaluate((token) => window.screenEnded(token, false), second);
    await page.waitForFunction(() => !window.displayTest.media.at(-1)?.screen);
    const final = await start();
    assert(await send(final));
    await page.waitForFunction(() => window.displayTest.media.at(-1)?.screen);
    await page.click('[data-rtc=leave]');
    assert.equal(
      await page.evaluate(() => window.displayTest.tracks.every((track) => track.readyState === 'ended')),
      true
    );
    assert.equal(await send(final), false);
    assert.deepEqual(errors, []);
    console.log(engine.name() + ': native presentation, cancellation, stale frames and hangup passed');
  } finally {
    await browser.close();
  }
}
(async () => {
  const html = fs.readFileSync('ios/Corona/call.html');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html;charset=utf-8');
    res.end(html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    for (const engine of [chromium, webkit]) {
      await exercise(engine, 'http://127.0.0.1:' + server.address().port);
    }
  } finally {
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
