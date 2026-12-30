// The same viewer is used in the browser, Desktop and phone browsers.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const play = require('playwright');
const engine = process.env.BROWSER || 'chromium';

async function run(page, origin) {
  const panel = page.locator('#modal.photo-viewer[open]');
  const frame = panel.locator('.photo-stage');
  const image = frame.locator('.large-photo');
  const zoom = panel.locator('[data-action=photo-zoom]');
  const more = panel.locator('[data-action=photo-more]');
  const settle = async () => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => a.effect.getTiming().iterations !== Infinity)
          .map((a) => a.finished)
      );
    });
  };
  const capture = async (label) => {
    await settle();
    if (process.env.QA)
      await page.screenshot({ path: path.join(process.env.QA, engine + '-photo-' + label + '.png') });
  };
  const visible = async () => {
    await panel.waitFor();
    await panel.locator('.photo-stage img[style]').waitFor();
    await settle();
  };
  const drag = async (dx, dy, hold = false) => {
    const { x, y, width, height } = await frame.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 6 });
    if (hold) await page.waitForTimeout(100);
    await page.mouse.up();
    await settle();
  };
  const nav = (app) => page.tap('[data-nav=' + app + ']');
  const moon = page.locator('#files button').filter({ hasText: 'moonrise.jpg' });
  await page.goto(origin);
  await page.tap('[data-action=demo]');
  await nav('drive');
  await page.tap('[data-filter=photos]');
  await page.fill('#file-search', 'moon');
  await page.evaluate(() => {
    const animate = HTMLImageElement.prototype.animate;
    HTMLImageElement.prototype.animate = function (frames, options) {
      if (this.matches('.photo-stage .large-photo')) {
        window.photoOpening = { duration: options.duration, scale: Number(frames[0].scale) };
        delete HTMLImageElement.prototype.animate;
      }
      return animate.call(this, frames, options);
    };
  });
  await moon.tap();
  await visible();
  const opening = await page.evaluate(() => window.photoOpening);
  assert(
    opening && opening.duration === 248 && opening.scale > 0 && opening.scale < 1,
    'photo opens from its thumbnail'
  );
  assert.equal(await panel.locator('footer').isVisible(), false, 'respect the current search');
  assert.equal(await panel.locator('a[download]').isVisible(), false);
  assert.equal(await panel.locator('[data-action=delete-file]').isVisible(), false);
  await capture('open');
  const start = await image.boundingBox();
  assert(Math.abs(start.width - 393) < 1, JSON.stringify(start));
  const touch = [start.x + start.width * 0.52, start.y + start.height * 0.31];
  await page.touchscreen.tap(...touch);
  await page.touchscreen.tap(...touch);
  await page.waitForSelector('.photo-stage.zoomed');
  await capture('zoom');
  assert((await image.boundingBox()).width > start.width * 2);
  for (const size of [
    { width: 852, height: 393 },
    { width: 393, height: 852 },
  ]) {
    await page.setViewportSize(size);
    await capture(size.width === 852 ? 'landscape' : 'portrait');
    const box = await image.boundingBox();
    assert(box.width > size.width * 1.7 && (await frame.evaluate((el) => el.classList.contains('zoomed'))));
    const focusY = box.y + box.height * 0.31;
    assert(focusY > 0 && focusY < size.height, 'rotation lost the point of interest');
  }
  await drag(-74, 268);
  assert(await panel.isVisible(), 'moving a zoomed image must not dismiss');
  assert((await image.boundingBox()).x < -300);
  await zoom.tap();
  await settle();
  await drag(0, 39, true);
  assert(await panel.isVisible(), 'short pull returned to the origin');
  await more.tap();
  await capture('actions');
  assert.equal(await panel.locator('a[download]').getAttribute('download'), 'moonrise.jpg');
  await page.keyboard.press('Escape');
  assert(await panel.isVisible(), 'Escape dismisses file actions first');
  assert(await more.evaluate((el) => el === document.activeElement));
  await drag(0, 310);
  await panel.waitFor({ state: 'detached' });
  assert.equal(await page.inputValue('#file-search'), 'moon');
  assert.equal(
    await moon.evaluate((el) =>
      document.activeElement === el ? 'thumbnail' : document.activeElement.outerHTML.slice(0, 120)
    ),
    'thumbnail',
    'focus returns to the thumbnail'
  );
  await page.fill('#file-search', '');
  await moon.tap();
  await visible();
  assert(await panel.locator('footer').isVisible());
  for (const size of [
    { width: 393, height: 852 },
    { width: 852, height: 393 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(size);
    await settle();
    const targets = await panel.locator('footer button').evaluateAll((nodes) =>
      nodes.map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        const middle = x + width / 2;
        return {
          middle,
          y,
          reachable: node.disabled || node.contains(document.elementFromPoint(middle, y + height / 2)),
          width,
          height,
        };
      })
    );
    assert.equal(targets.length, 2);
    const [prev, next] = targets;
    assert(
      targets.every((t) => t.width >= 44 && t.height >= 44 && t.reachable),
      JSON.stringify(targets)
    );
    assert(
      Math.abs(prev.y - next.y) < 1 && Math.abs(prev.middle + next.middle - size.width) < 2,
      'gallery controls align on one line'
    );
  }
  await page.setViewportSize({ width: 393, height: 852 });
  await more.tap();
  await frame.tap();
  await page.waitForTimeout(330);
  assert.equal(await panel.locator('#photo-actions').isVisible(), false);
  assert.equal(
    await panel.getAttribute('data-immersive'),
    null,
    'dismissing the menu leaves controls visible'
  );
  await capture('gallery');
  // A swipe at the end resists. Inside the list the next image follows
  // this one, and reversing the drag does not change the current photo.
  const center = await frame.boundingBox();
  const pull = async (dx) => {
    await page.mouse.move(center.width / 2, center.height / 2);
    await page.mouse.down();
    await page.mouse.move(center.width / 2 + dx, center.height / 2, { steps: 5 });
  };
  await pull(118);
  assert((await image.boundingBox()).x < 60, 'edge resistance');
  assert.equal(await frame.locator('.photo-neighbor').count(), 0);
  await page.mouse.up();
  await settle();
  await pull(-140);
  const neighbor = frame.locator('.photo-neighbor');
  await neighbor.waitFor();
  const peer = await neighbor.boundingBox();
  const here = await image.boundingBox();
  assert(Math.abs(peer.x - (here.x + here.width) - 12) < 2, 'the next frame follows the drag');
  await page.mouse.move(center.width / 2 - 3, center.height / 2, { steps: 6 });
  await page.mouse.up();
  await settle();
  assert.equal(await neighbor.count(), 0, 'no stray image after reversal');
  assert.equal(await image.getAttribute('alt'), 'moonrise.jpg');
  await page.keyboard.press('ArrowRight');
  await visible();
  assert.equal(await image.getAttribute('alt'), 'north-light.jpg');
  await drag(140, 0);
  await visible();
  assert.equal(await neighbor.count(), 0, 'one full frame after a swipe');
  assert.equal(await image.getAttribute('alt'), 'moonrise.jpg');
  await page.keyboard.press('Escape');
  await nav('chat');
  const attachment = page.locator('#log .photo').first();
  await attachment.tap();
  await visible();
  await page.keyboard.press('+');
  await page.waitForSelector('.photo-stage.zoomed');
  await page.keyboard.press('0');
  await settle();
  assert.equal(await zoom.getAttribute('aria-pressed'), 'false');
  await more.tap();
  await page.waitForSelector('#photo-actions [data-action=message-options]');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert(await attachment.evaluate((el) => el === document.activeElement));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await attachment.tap();
  await visible();
  await zoom.tap();
  assert.equal(await image.evaluate((el) => el.getAnimations().length), 0);
  await page.tap('#modal [data-action=close]');
  assert(!(await panel.isVisible()));
  await attachment.tap();
  await visible();
  await more.tap();
  await page.tap('#photo-actions [data-action=message-options]');
  await page.tap('#modal [data-action=reply]');
  await page.waitForSelector('#reply-bar .reply-preview');
  assert.equal(
    await page.evaluate(() => document.querySelector('#log .photo').closest('[data-msg]').dataset.msg),
    await page.evaluate(() => String(JSON.parse(localStorage.getItem('corona:draft.1.1.1.v2')).reply))
  );
}
(async () => {
  const server = spawn(
    process.env.CORONA_BINARY || 'build/corona',
    ['-demo', '-demo-lang', 'ru', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const [line] = await once(server.stdout, 'data');
    const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium' ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
    );
    const page = await browser.newPage({
      viewport: { width: 393, height: 852 },
      hasTouch: true,
      locale: 'ru-RU',
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (err) => {
      errors.push(err.message);
      console.error(err.message);
    });
    await run(page, origin);
    assert.deepEqual(errors, []);
    console.log(engine + ' photos, filtered list, double tap, rotation, pan and dismissal passed.');
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
