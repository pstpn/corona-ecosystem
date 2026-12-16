// Join, leave and rejoin on the same accounts. All participants are local fixtures.
const { chromium } = require('playwright');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const observer = require('./rtc-client.js');
const root = path.resolve(__dirname, '..');
const repeat = Number(process.env.REJOIN_ROUNDS || 18);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const binary = path.resolve(process.env.CORONA_BINARY || 'build/corona');
const sample = process.env.CAMERA_CHART;
const rounds = [];
async function post(page, url, body) {
  const result = await page.request.post(url, { data: body });
  assert.equal(result.status(), 200);
  return result.json();
}
(async () => {
  const task = spawn(binary, ['-demo', '-listen', '127.0.0.1:0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser;
  try {
    const [msg] = await once(task.stdout, 'data');
    const origin = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0],
      base = origin + '/api/v1';
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: [
        '--mute-audio',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        ...(sample ? ['--use-file-for-fake-video-capture=' + sample] : []),
      ],
    });
    const pages = [];
    for (let i = 0; i < 6; i++) {
      const page = await browser.newPage({
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
        viewport: { width: 520, height: 412 },
      });
      page.setDefaultTimeout(9500);
      if (!i) await post(page, base + '/demo', {});
      else {
        const { invite } = await post(pages[0], base + '/spaces/1/invites', {});
        await post(page, base + '/register', {
          handle: 'rejoin' + i,
          name: 'Listener ' + i,
          invite,
          password: randomBytes(18).toString('hex'),
        });
      }
      await page.route(origin + '/trial', (r) =>
        r.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><meta charset="utf-8"><title>Rejoin</title><div class="rtc"></div>',
        })
      );
      await page.addInitScript(observer);
      pages.push(page);
    }
    for (let i = 0; i < repeat; i++) {
      const people = [6, 2, 4][i % 3];
      const variant = i % 2 ? 'Saver' : 'Corona';
      const group = pages.slice(0, people);
      await Promise.all(
        group.map(async (page) => {
          await page.goto(origin + '/trial');
          for (const module of ['locale', 'rtc'])
            await page.addScriptTag({ path: path.join(root, 'web/src/' + module + '.js') });
          await page.addStyleTag({ path: path.join(root, 'web/rtc.css') });
          await page.evaluate(
            (variant) => window.localTest.prepare({ variant, endpoint: '/api/v1/spaces/1/rooms/1/call' }),
            variant
          );
        })
      );
      const receiver = group.slice(1);
      let status = 'joined';
      const start = performance.now();
      const details = () => Promise.all(group.map((p) => p.evaluate(() => window.localTest.diagnostics())));
      try {
        await Promise.all(receiver.map((page) => page.evaluate(() => window.localTest.listen())));
        await group[0].evaluate(() => window.localTest.publish([], false));
        await Promise.all(
          receiver.map((p) =>
            p.waitForFunction(
              async (count) => {
                const state = await window.localTest.snapshot();
                return state.links >= count && state.downAudio > 0 && state.frames >= 2;
              },
              people - 1,
              { timeout: 18000, polling: 80 }
            )
          )
        );
        const check = await details();
        assert.equal(check[0].links.length, people - 1);
        assert(check.every((d) => d.active && d.responses['join-200'] === 1));
        console.log('round', i + 1, variant, people, Math.round(performance.now() - start), 'ms');
      } catch (error) {
        console.error('Media and signaling counters', JSON.stringify(await details()));
        status = error.name;
        process.exitCode = 1;
      } finally {
        await Promise.all(group.map((page) => page.evaluate(() => window.localTest.close())));
        const roster = await (await pages[0].request.get(base + '/spaces/1/calls')).json();
        assert.deepEqual(roster.calls, [], 'Room left on server');
        rounds.push({ people, variant, status });
        await wait(100);
      }
    }
    console.log(
      rounds.filter((row) => row.status === 'joined').length,
      'of',
      repeat,
      'rapid room starts delivered media to every listener'
    );
  } finally {
    await browser?.close();
    if (task.exitCode === null) {
      const exited = once(task, 'exit');
      task.kill('SIGINT');
      await exited;
    }
  }
})().catch((err) => {
  console.error(err.message.slice(0, 250));
  process.exitCode = 1;
});
