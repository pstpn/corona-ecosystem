// Verify contextual links in both directions. Never follow a public URL.
const { chromium, webkit, firefox } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
(async () => {
  const task = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-demo', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const [first] = await once(task.stdout, 'data');
    const origin = String(first).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const backend = { chromium, webkit, firefox }[process.env.BROWSER || 'chromium'];
    browser = await backend.launch(
      backend === chromium
        ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--disable-webgl', '--mute-audio'] }
        : undefined
    );
    for (const [w, lang] of [
      [1366, 'en'],
      [390, 'ru'],
    ]) {
      const ctx = await browser.newContext({
        locale: lang,
        hasTouch: w < 600,
        reducedMotion: 'reduce',
        viewport: { width: w, height: 820 },
        serviceWorkers: 'block',
      });
      const errors = [];
      ctx.setDefaultTimeout(7500);
      ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
      const page = await ctx.newPage();
      await page.goto(origin + '/');
      await page.waitForSelector('.ambience[aria-pressed=false]');
      if (backend === chromium) {
        await page.click('.ambience');
        await page.waitForSelector('.ring-volume:visible');
        await page.locator('.ring-volume').press('ArrowLeft');
      }
      await page.click('[data-action=demo]');
      await page.waitForSelector('.workspace');
      assert.equal(await page.locator('.sound-dock').count(), 0);
      for (const slug of ['spaces', 'chat', 'drive', 'events', 'calls']) {
        await page.click('[data-nav="' + slug + '"]');
        await page.waitForSelector('[data-nav="' + slug + '"][aria-current=page]');
        const href = '/docs#' + lang + '/' + slug;
        if (w > 600) {
          await page.waitForSelector('.rail-help:visible');
          assert.equal(await page.getAttribute('.rail-help', 'href'), href);
        } else {
          await page.click('[data-action=settings]');
          assert.equal(await page.getAttribute('.current-help', 'href'), href);
          await page.keyboard.press('Escape');
        }
      }
      if (w > 600) {
        const waiting = ctx.waitForEvent('page');
        await page.focus('[data-nav=calls]');
        await page.keyboard.press('Shift+?');
        const docs = await waiting;
        await docs.waitForSelector('article[data-slug=calls]:visible');
        assert.equal(docs.url(), origin + '/docs#en/calls');
        await docs.close();
      }
      for (const [target, slug] of [
        ['settings', 'account'],
        ['integrations', 'connect'],
        ['search', 'search'],
      ]) {
        await page.goto(origin + '/' + target);
        await page.waitForSelector('#modal[open] .topic-link');
        assert.equal(await page.getAttribute('.topic-link', 'href'), '/docs#' + lang + '/' + slug);
        const bounds = await page.locator('#modal').evaluate((node) => [node.scrollWidth, node.clientWidth]);
        assert(bounds[0] <= bounds[1] + 1, 'dialog on ' + target + ' at ' + w);
      }
      for (const [route, slug] of [
        ['calls/relay', 'relay'],
        ['calls/adapt', 'relay'],
        ['search/routing', 'index'],
        ['search/guide', 'search'],
        ['chat', 'chat'],
      ]) {
        await page.goto(origin + '/docs#' + lang + '/' + route);
        await page.waitForSelector('article[lang=' + lang + '][data-slug=' + slug + ']:visible');
        if (slug === 'chat') {
          const opened = ctx.waitForEvent('page');
          await page.click('article:visible .app-link');
          const app = await opened;
          await app.waitForSelector('[data-nav=chat][aria-current=page]');
          assert.equal(new URL(app.url()).origin, origin);
          await app.close();
        }
      }
      assert.deepEqual(errors, []);
      console.log(w, lang, 'five products, modal help, legacy routes and return to app passed');
      await ctx.close();
    }
  } finally {
    await browser?.close();
    if (task.exitCode === null) {
      task.kill('SIGINT');
      await once(task, 'exit');
    }
  }
})().catch((err) => {
  console.error(err.message.slice(0, 800));
  process.exitCode = 1;
});
