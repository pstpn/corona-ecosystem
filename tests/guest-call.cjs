// Isolated browser contexts. Only the two member devices share a session.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function run() {
  const server = spawn(process.env.CORONA_BINARY || 'build/corona', ['-demo', '-listen', '127.0.0.1:0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  try {
    const [line] = await once(server.stdout, 'data');
    const host = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: [
        '--allow-loopback-in-peer-connection',
        '--disable-webgl',
        '--mute-audio',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
      ],
    });
    const page = async (width, storageState) => {
      const p = await browser.newPage({
        viewport: { width, height: 820 },
        hasTouch: width < 600,
        storageState,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      p.setDefaultTimeout(14000);
      p.on('pageerror', (e) => console.error(e.message));
      return p;
    };
    const phone = await page(393);
    assert.equal((await phone.request.post(host + '/api/v1/demo', { data: {} })).status(), 200);
    const mac = await page(1200, await phone.context().storageState());
    await phone.goto(host + '/calls?space=1');
    await phone.click('[data-action=audio]');
    await phone.click('[data-rtc=invite]');
    const box = phone.locator('.rtc-guests');
    await box.getByText('Guest link').click();
    const choices = box.locator('.rtc-duration button');
    assert.deepEqual(await choices.allTextContents(), ['15 min', '30 min', '60 min']);
    assert.equal(await choices.first().evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
    for (const index of [1, 2, 0]) {
      await choices.nth(index).tap();
      assert.equal(await choices.nth(index).getAttribute('aria-pressed'), 'true');
      assert.equal(await box.locator('.rtc-duration button[aria-pressed=true]').count(), 1);
      const bounds = await choices.nth(index).boundingBox();
      assert(bounds.height >= 44 && bounds.width >= 44);
    }
    assert(await box.locator('input[type=checkbox]').isChecked());
    await box.getByText('Create link').click();
    const url = await box.locator('[readonly]').inputValue();
    const guest = await page(390);
    await guest.goto(url);
    assert.equal(await guest.evaluate(() => location.hash), '');
    await guest.fill('input', 'Rain');
    await guest.click('[type=submit]');
    await guest.getByText('Waiting for the host').waitFor();
    assert.equal(await guest.locator('.rtc-stage').count(), 0);
    await box.getByText('Admit').click();
    await guest.waitForSelector('.rtc-state.is-online');
    assert.equal((await guest.request.get(host + '/api/v1/me')).status(), 401);
    assert.equal(await guest.locator('[data-rtc=invite]:visible').count(), 0);
    await phone.click('[data-meeting=done]');
    await phone.click('[data-rtc=camera]');
    await guest.waitForSelector('[data-local=false].rtc-visible video');
    if (await guest.evaluate(() => document.pictureInPictureEnabled)) {
      const pip = guest.locator('.rtc-visible .rtc-pip');
      await pip.click();
      await guest.waitForFunction(() => !!document.pictureInPictureElement);
      await pip.click();
      await guest.waitForFunction(() => !document.pictureInPictureElement);
      console.log('Entered and exited camera Picture in Picture');
    }
    const small = await phone.locator('[data-local=true].rtc-visible').boundingBox();
    const big = await phone.locator('[data-local=false]').boundingBox();
    assert(small.width < big.width / 3 && small.x > big.x + big.width / 2);
    const self = phone.locator('.rtc-faces [data-local=true]');
    const focus = self.locator('.rtc-focus');
    assert(await focus.isHidden());
    assert(await self.locator('.rtc-move').isVisible());
    await phone.click('[data-rtc=settings]');

    await phone.click('[data-rtc=saver]');
    assert.equal(
      await phone.locator('[data-rtc=saver]').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgba(0, 0, 0, 0)'
    );
    await phone.click('[data-rtc=dismiss]');
    await mac.goto(host + '/calls?space=1');
    await mac.click('.live-row');
    await mac.waitForSelector('.rtc-stage[data-total="3"]');
    await phone.waitForSelector('.rtc-stage[data-total="3"]');
    const widths = await phone
      .locator('.rtc-faces .rtc-tile')
      .evaluateAll((nodes) => nodes.map((el) => el.offsetWidth));
    assert.equal(widths.length, 3);
    assert(Math.max(...widths) - Math.min(...widths) < 2);
    // The full tile opens the camera, with one accessible button and a
    // separate switch for the lens. Rotating must not remount the video.
    const source = await self.locator('video').elementHandle();
    for (const [width, height] of [
      [320, 640],
      [568, 320],
      [393, 820],
    ]) {
      await phone.setViewportSize({ width, height });
      await phone.waitForFunction(
        () =>
          document.querySelector('.rtc-stage').classList.contains('rtc-stack') === innerHeight > innerWidth
      );
      const tile = await self.boundingBox();
      const action = await focus.boundingBox();
      assert(Math.abs(action.width - tile.width) < 1 && Math.abs(action.height - tile.height) < 1);
      assert(await focus.getAttribute('aria-label'));
      assert(await focus.locator('svg').isHidden());
      await focus.tap({ position: { x: action.width * 0.75, y: action.height * 0.6 } });
      await self.locator('.rtc-focus[aria-pressed=true] svg').waitFor();
      await focus.tap();
      assert.equal(await focus.getAttribute('aria-pressed'), 'false');
      assert(await source.evaluate((el) => el.isConnected && !!el.srcObject));
    }
    await mac.waitForFunction(() =>
      document.querySelector('.rtc-state').textContent.includes('Connected · 3')
    );
    const move = mac.getByText('Move call here');
    await mac.click('[data-rtc=mic]');
    await move.click();
    await mac.locator('.rtc-notice').getByText('Turn on microphone').waitFor();
    assert(await phone.locator('[data-rtc=leave]').isVisible());
    await mac.click('[data-rtc=mic]');
    await mac.waitForFunction(
      () => document.querySelector('[data-rtc=mic]').getAttribute('aria-pressed') === 'true'
    );
    await guest.waitForSelector('[data-local=false]:not(.rtc-muted)');
    for (let n = 0; n < 12 && (await move.isVisible()); n++) {
      await move.click();
      await mac.waitForTimeout(300);
    }
    await phone.waitForSelector('.rtc-stage', { state: 'detached' });
    await mac.waitForSelector('.rtc-stage[data-total="2"]');
    await mac.click('[data-rtc=invite]');
    await mac.getByText('Revoke link').click();
    await guest.waitForSelector('.rtc-stage', { state: 'detached' });
    await mac.waitForSelector('.rtc-stage[data-total="1"]');
    await mac.click('[data-meeting=done]');
    await mac.click('[data-rtc=leave]');
    console.log('Guest approval, portrait layout, mute guard, handoff and live revocation passed');
  } finally {
    await browser?.close();
    server.kill();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
