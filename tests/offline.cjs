// An installed web client may retain public help, never the active group.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const schema = require('../manual/schema.json');
(async () => {
  const task = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-demo', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  async function stop() {
    if (task.exitCode !== null || task.signalCode) return;
    const exit = once(task, 'exit');
    task.kill('SIGINT');
    await exit;
  }
  try {
    const [first] = await once(task.stdout, 'data');
    const origin = String(first).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: ['--disable-webgl', '--mute-audio'],
    });
    const context = await browser.newContext({ locale: 'en', reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(9500);
    await page.goto(origin + '/');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.click('[data-action=demo]');
    await page.waitForSelector('.workspace');
    await page.evaluate(async () => {
      await fetch('/base.css?transient=1');
      await fetch('/api/v1/spaces/1/files/1');
      await fetch('/api/v1/spaces/1/rooms/1/messages');
      await fetch('/openapi.json');
    });
    await page.goto(origin + '/docs#en/chat');
    await page.waitForSelector('article[data-slug=chat]:visible');
    await page.waitForFunction(
      async () => !!(await caches.match('/docs')) && !!(await caches.match('/openapi.json'))
    );
    const urls = await page.evaluate(async () => {
      const keys = await caches.keys(),
        list = [];
      for (const key of keys) {
        const cache = await caches.open(key);
        for (const entry of await cache.keys()) {
          const u = new URL(entry.url);
          list.push(u.pathname + u.search);
        }
      }
      return list;
    });
    assert(urls.includes('/docs') && urls.includes('/openapi.json'));
    assert(
      urls.every(
        (u) => !u.includes('?') && !u.includes('#') && !u.startsWith('/api/') && !u.includes('/join')
      )
    );
    await stop();
    await context.setOffline(true);
    const visit = await context.newPage();
    visit.setDefaultTimeout(9500);
    await visit.goto(origin + '/chat');
    await visit.click('.offline-manual');
    await visit.waitForSelector('article[lang=en][data-slug=start]:visible');
    await visit.goto(origin + '/docs/#ru/checks/video');
    await visit.waitForSelector('article[lang=ru] .video-study:visible');
    await visit.click('.video-study:visible button[value="6"]');
    assert.deepEqual(await visit.locator('.video-study:visible .study-row b').allTextContents(), [
      'Corona',
      'Экономия трафика',
      'PeerJS',
      'LiveKit',
    ]);
    await visit.goto(origin + '/docs/#ru/structure/database');
    await visit.waitForSelector('article:visible .schema select');
    const tables = visit.locator('article:visible .schema');
    assert.deepEqual(await tables.locator('option').allTextContents(), Object.keys(schema.tables));
    for (const table of ['voice_notes', 'audio_metadata']) {
      await tables.locator('select').selectOption(table);
      await tables.locator('.schema-ref[data-table=files]').click();
      assert.equal(await tables.locator('select').inputValue(), 'files');
    }
    // The guide itself has a no-network CSP and reads its specification inline.
    assert.equal(
      await visit.evaluate(() => JSON.parse(document.getElementById('spec').textContent).openapi),
      '3.1.0'
    );
    const specTab = await context.newPage();
    const response = await specTab.goto(origin + '/openapi.json');
    assert(response.fromServiceWorker());
    assert.equal((await response.json()).openapi, '3.1.0');
    console.log(
      'Offline guide, chart and contract survived shutdown. No API responses or query-bearing URLs in static cache.'
    );
  } finally {
    await browser?.close();
    await stop();
  }
})().catch((err) => {
  console.error(err.message.slice(0, 470));
  process.exitCode = 1;
});
