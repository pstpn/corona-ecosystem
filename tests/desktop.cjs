const { _electron: electron } = require('playwright');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

function executable() {
  if (process.env.CORONA_ELECTRON) return process.env.CORONA_ELECTRON;
  if (!process.env.CORONA_PACKAGED) return require('../desktop/node_modules/electron');
  const name = {
    darwin: 'Corona Desktop.app/Contents/MacOS/Corona Desktop',
    linux: 'corona-desktop',
    win32: 'Corona Desktop.exe',
  }[process.platform];
  return path.resolve(
    process.env.CORONA_DESKTOP_OUT || 'dist/desktop',
    'Corona Desktop-' + process.platform + '-' + process.arch,
    name
  );
}

test('desktop, demo, persistent local host and isolation', { timeout: 90000 }, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-desktop-'));
  const args = ['--user-data-dir=' + data, '--mute-audio'];
  if (process.env.SOFTWARE_PREVIEW) args.push('--disable-gpu');
  if (!process.env.CORONA_PACKAGED) args.push(path.resolve('desktop'));
  let app;
  try {
    app = await electron.launch({ executablePath: executable(), args, timeout: 35000 });
    const first = await app.firstWindow();
    first.setDefaultTimeout(9000);
    const errors = [];
    first.on('pageerror', (err) => errors.push(err.message));
    await first.locator('#host').waitFor();
    await first.evaluate(() => document.fonts.ready);
    const language = await first.locator('html').getAttribute('lang');
    const mark = first.locator('header img');
    await mark.evaluate((image) => image.decode());
    assert.match(await mark.getAttribute('src'), /mark\.svg$/);
    for (let i = 0; i < 2; i++) {
      await first.click('#lang');
      assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    assert.equal(await first.locator('html').getAttribute('lang'), language);
    assert.deepEqual(errors, []);
    if (process.env.QA) await first.screenshot({ path: path.join(process.env.QA, 'desktop.png') });
    await first.fill('#host', 'http://example.org');
    await first.click('#submit');
    await first.waitForSelector('#error:visible');
    const next = app.waitForEvent('window');
    await first.click('[data-mode=demo]');
    const demo = await next;
    demo.setDefaultTimeout(13000);
    await demo.waitForSelector('[data-action=demo]');
    assert(
      await demo.evaluate(
        () => !!window.coronaDesktop && !window.launcher && !window.require && !window.process
      )
    );
    await demo.click('[data-action=demo]');
    await demo.waitForSelector('.workspace');
    if (process.env.QA) await demo.screenshot({ path: path.join(process.env.QA, 'workspace.png') });
    await demo.click('[data-action=switch-server]');
    const hostWindow = app.waitForEvent('window');
    await first.click('[data-mode=local]');
    const host = await hostWindow;
    host.setDefaultTimeout(11000);
    await host.waitForSelector('[data-action=setup]');
    assert.notEqual(new URL(host.url()).origin, new URL(demo.url()).origin);
    assert(await host.evaluate(() => !window.launcher && !window.require));
    await demo.bringToFront();
    await demo.click('[data-nav=calls]');
    await demo.waitForSelector('.calls-cover');
    await demo.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+k' : 'Control+Shift+k');
    await demo.waitForSelector('.space-filter input');
    await demo.keyboard.press('Escape');
    await demo.click('[data-action=listen]');
    await demo.waitForSelector('.rtc-bottom:visible');
    await demo.click('[data-rtc=hand]');
    await demo.waitForSelector('.rtc-raised:visible');
    await demo.click('[data-ballot=open]');
    await demo.click('[data-watch=movie]');
    await demo.waitForSelector('[data-watch=stream]');
    await demo.click('.movie-tools summary');
    const timer = demo.locator('.movie-tools[open] [data-watch=timer]');
    await timer.waitFor({ state: 'visible' });
    // The newly revealed row can still be moving inside the sheet's
    // scrolling area even when the button itself has a stable size.
    await demo.waitForFunction(() => {
      const sheet = document.querySelector('.rtc-watch:not([hidden])');
      return sheet && !sheet.getAnimations({ subtree: true }).some((a) => a.playState === 'running');
    });
    await timer.click();
    await demo.waitForSelector('[data-watch=begin-timer]:visible');
    await demo.click('[data-watch=begin-timer]');
    await demo.click('[data-watch=count]');
    await demo.waitForSelector('.movie-timer.on-cue');
    await demo.click('[data-watch=stop]');
    await demo.waitForSelector('.rtc-stage:visible');
    assert(await demo.locator('.rtc-raised:visible').count());
    await demo.click('[data-rtc=shrink]');
    await demo.waitForSelector('#return-call');
    await demo.click('#return-call');
    await demo.click('[data-rtc=leave]');
    await demo.waitForSelector('#rtc-window', { state: 'detached' });
    await demo.click('[data-nav=chat]');
    await demo.waitForSelector('.composer');
    assert.deepEqual(errors, []);
  } finally {
    if (app) await app.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});
