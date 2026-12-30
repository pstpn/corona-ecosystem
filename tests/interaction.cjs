// Check message actions with a mouse, a keyboard and a narrow touch viewport.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');
const engine = process.env.BROWSER || 'chromium';
(async () => {
  const task = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-demo', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const [msg] = await once(task.stdout, 'data');
    const base = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium'
        ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--enable-unsafe-swiftshader'] }
        : {}
    );
    for (const w of [1280, 390, 320]) {
      const page = await browser.newPage({
        viewport: { width: w, height: w === 1280 ? 900 : 800 },
        serviceWorkers: 'block',
        reducedMotion: w === 320 ? 'reduce' : 'no-preference',
        hasTouch: w < 600,
        locale: w === 390 ? 'ru' : 'en',
      });
      page.setDefaultTimeout(7500);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(() =>
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text) => {
              window.copied = text;
            },
          },
        })
      );
      const shot = async (label) => {
        if (process.env.QA)
          await page.screenshot({
            path: path.join(process.env.QA, 'interaction-' + label + '-' + engine + w + '.png'),
          });
      };
      await page.goto(base);
      await page.waitForSelector('.front-apps button');
      assert.equal(await page.textContent('#toast'), '', 'unexpected startup error');
      assert.equal(await page.locator('.front-apps button').count(), 5);
      assert.equal(
        await page
          .locator('.front-copy .primary')
          .evaluate((button) => getComputedStyle(button).getPropertyValue('--tone').trim()),
        '#e5e9f4'
      );
      await page.focus('.front-apps [data-id="chat"]');
      assert.equal(
        await page.locator('.orbit').evaluate((node) => node.style.getPropertyValue('--saturation')),
        '2.8'
      );
      await page.focus('.front-copy .primary');
      assert.equal(
        await page.locator('.orbit').evaluate((node) => node.style.getPropertyValue('--saturation')),
        '1'
      );
      await page.click('[data-action=demo]');
      await page.waitForSelector('.space-cover');
      await page.click('[data-nav=chat]');
      await page.waitForSelector('#log .words');
      const composer = page.locator('.composer textarea');
      const log = page.locator('#log');
      const settle = () =>
        page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const distance = () =>
        log.evaluate(
          (box) => box.lastElementChild.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom
        );
      const fullSize = page.viewportSize();
      await log.evaluate((box) => {
        box.scrollTop = 0;
      });
      await settle();
      await composer.fill('Tripod\nCamera\nBatteries\nLenses\nFilters');
      await settle();
      assert(Math.abs(await distance()) < 2, 'The last row stays above a growing draft');
      await page.setViewportSize({ width: w, height: 515 });
      await settle();
      assert(Math.abs(await distance()) < 2, 'The last row stays above a shorter viewport');
      if (w < 600) {
        // On iPhone the keyboard can pan the visual viewport and shrink
        // innerHeight while the page still lays out at its full height.
        await page.evaluate(() => {
          const props = [
            [window, 'innerHeight'],
            [visualViewport, 'height'],
            [visualViewport, 'offsetTop'],
          ];
          const original = props.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
          window.restoreViewport = () => {
            props.forEach(([target, key], i) => {
              if (original[i]) Object.defineProperty(target, key, original[i]);
              else delete target[key];
            });
            delete window.restoreViewport;
          };
          Object.defineProperty(window, 'innerHeight', { configurable: true, value: 287 });
          Object.defineProperties(visualViewport, {
            height: { configurable: true, value: 287 },
            offsetTop: { configurable: true, value: 101 },
          });
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await settle();
        const area = await log.boundingBox();
        const input = await composer.boundingBox();
        assert(area.height >= 100 && area.y >= 100, 'The keyboard leaves room to read');
        assert(area.y + area.height <= input.y && input.y + input.height <= 389, 'Input fits above keyboard');
        assert(Math.abs(await distance()) < 2, 'Keyboard keeps the last row in view');
        await page.evaluate(() => {
          window.restoreViewport();
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await settle();
      }
      await log.evaluate((box) => {
        box.scrollTop = -box.scrollHeight;
      });
      await settle();
      await composer.fill('Short draft');
      await settle();
      assert((await distance()) > 90, 'Editing a draft keeps the position in older messages');
      const firstRow = log.locator('.message').first();
      const beforeDelivery = await firstRow.boundingBox();
      const arrival = 'New photo selection ' + w;
      const response = await page.request.post(base + '/api/v1/spaces/1/rooms/1/messages', {
        data: { text: arrival },
      });
      assert.equal(response.status(), 200);
      await log.getByText(arrival, { exact: true }).waitFor({ state: 'attached' });
      await settle();
      assert(
        Math.abs((await firstRow.boundingBox()).y - beforeDelivery.y) < 2,
        'Delivery preserves reading position'
      );
      await composer.fill('');
      await page.setViewportSize(fullSize);
      await log.evaluate((box) => {
        box.scrollTop = 0;
      });
      await settle();
      const message = page
        .locator('#log .message')
        .filter({ has: page.locator('.words') })
        .last();
      const menu = message.locator('[data-action=message-options]');
      const action = (name) => page.locator('#modal [data-action="' + name + '"]').first();
      assert(await page.isDisabled('.send-btn'));
      const show = async () => {
        await menu.click();
        await page.waitForSelector('dialog.message-menu[open]');
        const box = await page.locator('dialog.message-menu').boundingBox();
        assert(
          await page.evaluate(() => {
            const n = document.querySelector('dialog.message-menu');
            return n.scrollWidth <= n.clientWidth + 1;
          }),
          'Menu text fits'
        );
        assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= w + 1, 'Menu inside screen');
        if (w > 720) {
          const anchor = await menu.boundingBox();
          assert(Math.abs(anchor.x + anchor.width - box.x - box.width) < 18, 'Menu follows its message');
        } else {
          const anchor = await message.locator('.body').boundingBox();
          const separation = Math.max(box.y - anchor.y - anchor.height, anchor.y - box.y - box.height);
          assert(
            separation >= -1 && separation < 20,
            'Actions are adjacent and leave the entire message readable ' + JSON.stringify({ box, anchor })
          );
        }
      };
      await show();
      await shot('options');
      if (w > 720) {
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.action), 'copy-message');
        await page.keyboard.press('Escape');
        assert(await menu.evaluate((b) => document.activeElement === b), 'Focus returned to trigger');
        await message.locator('.words').click({ button: 'right' });
        await page.waitForSelector('dialog.message-menu[open]');
      }
      const expected = await message.locator('.words').textContent();
      await action('copy-message').click();
      await page.waitForSelector('.just-copied');
      assert.equal(await page.evaluate(() => window.copied), expected);
      await show();
      await action('reply').click();
      await page.waitForSelector('#reply-bar span');
      await composer.press('Escape');
      assert.equal(await page.locator('#reply-bar span').count(), 0);
      await show();
      await action('reply').click();
      const input = 'Field notes ' + w;
      await composer.fill(input);
      let requests = [];
      const route = '**/api/v1/spaces/*/rooms/*/messages';
      // Older servers omit retry keys in their history responses. Losing
      // the POST response in that case must still offer a safe retry.
      await page.route(route + '?after=*', async (intercepted) => {
        const response = await intercepted.fetch();
        const json = await response.json();
        for (const m of json.messages) delete m.client;
        await intercepted.fulfill({ response, json });
      });
      await page.route(route, async (intercepted) => {
        if (intercepted.request().method() !== 'POST') return intercepted.continue();
        requests.push(intercepted.request().postDataJSON().client);
        if (requests.length > 1) return intercepted.continue();
        // Lose the response after the server committed. The retry must reuse the key.
        const res = await intercepted.fetch();
        assert.equal(res.status(), 200);
        await new Promise((resolve) => setTimeout(resolve, 380));
        await intercepted.abort('failed');
      });
      await page.click('.send-btn');
      await page.locator('#send-feedback').waitFor();
      assert.equal(await composer.inputValue(), input);
      assert.equal(await page.locator('.send-btn[data-waiting]').count(), 0);
      await shot('retry');
      await page.click('[data-action=retry-message]');
      await page.waitForFunction(() => document.querySelector('.composer textarea').value === '');
      const submitted = page
        .locator('#log article')
        .filter({ has: page.locator('.words', { hasText: input }) });
      await submitted.first().waitFor();
      assert.equal(requests.length, 2);
      assert.equal(requests[0], requests[1]);
      assert.equal(await submitted.count(), 1);
      await submitted.locator('.quote').click();
      await page.locator('#log .found').waitFor();
      await page.unroute(route);
      await page.click('[data-nav=drive]');
      await page.waitForSelector('.file-tile');
      await page.click('[data-nav=chat]');
      await page.waitForSelector('#log .words');
      assert.equal(await submitted.count(), 1);
      assert.deepEqual(errors, []);
      console.log(w, 'Message menu, copy, reply, lost response, retry and quote navigation passed');
      await page.close();
    }
  } finally {
    await browser?.close();
    if (task.exitCode === null) {
      const done = once(task, 'exit');
      task.kill('SIGTERM');
      await done;
    }
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
