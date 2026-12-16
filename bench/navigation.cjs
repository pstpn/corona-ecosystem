// Compare click-to-frame latency on one watched space with a predictable
// delay on the space snapshot. No user account or external service is used.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const assert = require('node:assert/strict');

async function run(browser, binary, latency) {
  const app = spawn(path.resolve(binary), ['-listen', '127.0.0.1:0', '-demo'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let page;
  try {
    const [msg] = await once(app.stdout, 'data');
    const address = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    page = await browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' });
    const failures = [];
    page.on('pageerror', (e) => failures.push(e.message));
    await page.addInitScript(() => {
      const Transport = window.EventSource;
      window.EventSource = class extends Transport {
        constructor(...args) {
          super(...args);
          this.addEventListener('open', () => {
            window.liveSpaceReady = true;
          });
        }
      };
    });
    await page.goto(address);
    await page.click('[data-action=demo]');
    await page.waitForSelector('.space-cover');
    await page.waitForFunction(() => window.liveSpaceReady);
    let snapshots = 0;
    await page.route('**/api/v1/spaces/1', async (route) => {
      snapshots++;
      if (latency) await new Promise((resolve) => setTimeout(resolve, latency));
      await route.continue();
    });
    const cycle = async () =>
      page.evaluate(async () => {
        const times = [];
        for (const [tab, selector] of [
          ['drive', '#files'],
          ['events', '.event-entry'],
          ['chat', '.composer'],
          ['calls', '.calls-cover'],
        ]) {
          const start = performance.now();
          document.querySelector('[data-nav="' + tab + '"]').click();
          while (
            !document.querySelector(selector) ||
            !document.querySelector('[data-nav="' + tab + '"][aria-current]')
          ) {
            if (performance.now() - start > 5000) throw Error('Navigation timed out at ' + tab);
            await new Promise((r) => requestAnimationFrame(r));
          }
          // Wait for the next presentation opportunity, in both versions.
          await new Promise((r) => requestAnimationFrame(r));
          times.push(performance.now() - start);
        }
        return times;
      });
    await cycle();
    snapshots = 0;
    const timings = [];
    for (let i = 0; i < 10; i++) timings.push(...(await cycle()));
    assert.deepEqual(failures, []);
    timings.sort((a, b) => a - b);
    const q = (n) => Number(timings[Math.ceil(timings.length * n) - 1].toFixed(2));
    return {
      snapshotDelayMs: latency,
      switches: timings.length,
      snapshots,
      frameP50Ms: q(0.5),
      frameP95Ms: q(0.95),
    };
  } finally {
    await page?.close();
    if (app.exitCode === null) {
      const exit = once(app, 'exit');
      app.kill('SIGINT');
      await exit;
    }
  }
}

(async () => {
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--disable-webgl', '--mute-audio'],
  });
  try {
    const data = {};
    for (const [version, binary] of [
      ['previous', process.env.PREVIOUS_CORONA_BINARY],
      ['current', process.env.CORONA_BINARY || 'build/corona'],
    ]) {
      if (binary) data[version] = [await run(browser, binary, 0), await run(browser, binary, 90)];
    }
    console.log(JSON.stringify({ chromium: browser.version(), ...data }, null, 2));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
