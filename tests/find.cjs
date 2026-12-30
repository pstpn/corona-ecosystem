const { chromium } = require('playwright');
const { spawn } = require('node:child_process'),
  { once } = require('node:events');
const path = require('node:path'),
  assert = require('node:assert/strict');
(async () => {
  const task = spawn(
    path.resolve(process.env.CORONA_BINARY || './corona'),
    ['-demo', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const [buf] = await once(task.stdout, 'data');
  const host = buf.toString().match(/http:\/\/[^\s]+/)[0];
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--enable-unsafe-swiftshader'],
  });
  try {
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
      [820, 1180],
      [320, 640],
      [1024, 768],
    ]) {
      const p = await browser.newPage({
        viewport: { width: w, height: h },
        isMobile: w < 700,
        hasTouch: w < 700,
      });
      const errors = [];
      p.setDefaultTimeout(7500);
      p.on('pageerror', (err) => {
        errors.push(err.message);
        console.error(err.message);
      });
      const shot = async (label) => {
        await p.waitForTimeout(330);
        const failures = await p.evaluate(() =>
          [...document.querySelectorAll('h1,h2,.tabs a,.btn,.top button,.page-title,.space-info,.votes')]
            .filter(
              (el) => el.getBoundingClientRect().right > innerWidth + 3 || el.getBoundingClientRect().x < -3
            )
            .map((x) => x.textContent.trim().slice(0, 40))
        );
        if (failures.length) console.log('Overflows', label, w, failures);
        if (process.env.QA) await p.screenshot({ path: path.join(process.env.QA, label + w + '.png') });
      };
      await p.goto(host);
      await p.waitForSelector('.front-copy');
      await p.waitForTimeout(1200);
      await shot('home');
      await p.click('[data-action=demo]');
      await p.waitForSelector('.space-cover');
      await p.waitForTimeout(600);
      await shot('spaces');
      await p.keyboard.press('Control+k');
      await p.fill('.lens-query input', 'moonrise');
      await p.waitForSelector('.lens-hit[data-type=event]');
      await shot('search');
      const filter = async (type) => {
        const toggle = p.locator('.lens-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await p.click('[data-kind=' + type + ']');
        await p.waitForSelector('[data-kind=' + type + '][aria-pressed=true]', { state: 'attached' });
        assert(await p.locator('.lens-reset').isVisible());
      };
      await filter('file');
      await p.waitForSelector('.lens-hit[data-type=file]');
      await p.locator('.lens-hit').first().click();
      await p.waitForSelector('.media-dialog[open]');
      await p.keyboard.press('Escape');
      await p.click('[data-action=lens]');
      await p.fill('.lens-query input', 'tripod');
      await filter('message');
      await p.fill('.lens-query input', 'light');
      await p.waitForSelector('.lens-hit[data-type=message]');
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      await p.waitForSelector('.found');
      for (const name of ['chat', 'drive', 'events', 'calls']) {
        await p.click('[data-nav=' + name + ']');
        await p.waitForSelector(
          { chat: '.message', drive: '.file-tile', events: '.event-entry', calls: '.calls-cover' }[name]
        );
        await shot(name);
      }
      await p.click('[data-action=lens]');
      await p.fill('.lens-query input', 'Mara');
      await filter('person');
      await p.waitForSelector('.lens-hit[data-type=person]');
      await p.keyboard.press('Escape');
      assert.deepEqual(errors, []);
      await p.close();
      console.log(w, 'Search, files, people, keyboard and routes passed');
    }
  } finally {
    await browser.close();
    task.kill('SIGINT');
    await once(task, 'exit');
  }
})();
