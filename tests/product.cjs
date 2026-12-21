// Public-origin links, bilingual workspace and end-to-end connectors on disposable data.
const { chromium, firefox, webkit } = require('playwright');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createHmac } = require('node:crypto');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const bin = path.resolve(process.env.CORONA_BINARY || 'build/corona');
  const server = spawn(bin, ['-listen', '127.0.0.1:0', '-demo', '-public-url', 'https://team.example'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  try {
    const [msg] = await once(server.stdout, 'data');
    const origin = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const platform = { chromium, webkit, firefox }[process.env.BROWSER || 'chromium'];
    browser = await platform.launch(
      platform === chromium
        ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--enable-unsafe-swiftshader'] }
        : {}
    );
    for (const w of [1366, 390, 320]) {
      const page = await browser.newPage({
        locale: 'ru-RU',
        timezoneId: 'Europe/Moscow',
        viewport: { width: w, height: w > 780 ? 888 : 844 },
        hasTouch: w < 780,
        reducedMotion: 'reduce',
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.setDefaultTimeout(7500);
      await page.addInitScript(() =>
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text) => {
              window.copied = text;
            },
          },
        })
      );
      const take = async (label) => {
        await page.waitForTimeout(100);
        const bad = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              'body,.workspace,.top,.group-actions,.entry,.front-copy,.chat-layout,#panel,.lens,.modal-body, .views, .provider, .page-title, .event-filter, .rtc-top, .tabs, .roster'
            ),
          ]
            .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 3)
            .map((n) => n.className || n.tagName)
        );
        if (process.env.QA)
          await page.screenshot({ path: path.join(process.env.QA, 'ru-' + label + w + '.png') });
        assert.deepEqual(bad, [], label + ' ' + w + ' overflow ' + bad.join(','));
      };
      const act = async (k) =>
        page
          .locator('[data-action="' + k + '"]:visible')
          .first()
          .click();
      const copy = async (n) => {
        await page.evaluate(() => (window.copied = ''));
        await page.locator('.copy-secret').nth(n).click();
        return page.evaluate(() => window.copied);
      };
      await page.goto(origin);
      await page.waitForSelector('.front-copy');
      assert.equal(await page.locator('html').getAttribute('lang'), 'ru');
      await take('home');
      await act('demo');
      await page.waitForSelector('.space-cover');
      await take('space');
      await act('integrations');
      await page.waitForSelector('.provider');
      await take('integrations');
      await act('mcp-add');
      await page.fill('input[name=label]', 'Local reader');
      await page.click('#modal .submit');
      await page.waitForSelector('.copy-secret');
      assert.equal(await copy(0), 'https://team.example');
      const token = await copy(1);
      assert.equal(token.length, 43);
      const request = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
      const query = () =>
        execFileSync(bin, ['mcp'], {
          input:
            [
              request(1, 'initialize', {
                protocolVersion: '2025-11-25',
                capabilities: {},
                clientInfo: { name: 'example', version: '1.0' },
              }),
              JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
              request(2, 'tools/list', {}),
              request(3, 'tools/call', { name: 'corona_search', arguments: { query: 'moonrise' } }),
            ].join('\n') + '\n',
          env: { ...process.env, CORONA_URL: origin, CORONA_MCP_TOKEN: token },
          encoding: 'utf8',
          timeout: 17000,
        })
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).result);
      const results = query();
      assert.equal(results[1].tools.length, 5);
      assert.match(results[2].content[0].text, /moonrise/i);
      await page.click('#modal [data-action=integrations]');
      await act('disconnect-link');
      await act('disconnect-confirm');
      await page.waitForSelector('.provider');
      assert.equal(query()[2].isError, true);
      await act('feed-add');
      await page.click('#modal .submit');
      const feed = new URL(await copy(0));
      assert.equal(feed.origin, 'https://team.example');
      const res = await fetch(origin + feed.pathname);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /BEGIN:VEVENT/);
      await page.click('#modal [data-action=integrations]');
      await act('github-add');
      await page.fill('input[name=label]', 'example/sandbox');
      await page.click('#modal .submit');
      const hook = new URL(await copy(0)),
        secret = await copy(1);
      assert.equal(hook.origin, 'https://team.example');
      const payload = JSON.stringify({
        action: 'opened',
        repository: { full_name: 'example/sandbox' },
        issue: { title: 'Собрать альбом', number: 37 },
      });
      const headers = {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'issues',
        'X-GitHub-Delivery': 'test-' + w,
        'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex'),
      };
      const posted = await fetch(origin + hook.pathname, { method: 'POST', headers, body: payload });
      assert.equal(posted.status, 200);
      await page.keyboard.press('Escape');
      await page.locator('[data-nav=chat]').click();
      await page.waitForSelector('.message');
      await take('chat');
      assert.match(await page.locator('#log').innerText(), /Собрать альбом/);
      await act('lens');
      await page.fill('.lens-query input', 'Собрать');
      await page.waitForSelector('.lens-hit');
      await take('search');
      await page.keyboard.press('Escape');
      for (const app of ['events', 'drive', 'calls']) {
        await page.locator('[data-nav="' + app + '"]').click();
        await page.waitForSelector('html[data-app="' + app + '"]');
        await take(app);
      }
      const checkCover = async () => {
        const [text, art] = await Promise.all(
          ['.call-copy', '.voice-art'].map((selector) => page.locator(selector).boundingBox())
        );
        assert(text && art && art.width > 0 && art.height > 0);
        assert(
          art.x >= text.x + text.width - 1 || art.y + art.height <= text.y + 1,
          'call text must stay outside the wave'
        );
        assert.equal(await page.locator('.voice-art svg').count(), 2);
      };
      await checkCover();
      await act('settings');
      await take('settings');
      await act('language');
      await page.waitForSelector('html[lang=en] .calls-cover');
      await checkCover();
      assert.equal(await page.locator('.calls-cover h1').innerText(), 'Calls');
      assert.deepEqual(errors, []);
      console.log(w, 'English / Russian, MCP, revoke, ICS, GitHub and last app passed');
      await page.close();
    }
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      const done = once(server, 'exit');
      server.kill('SIGINT');
      await done;
    }
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
