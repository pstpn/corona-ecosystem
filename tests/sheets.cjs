// Input, geometry and interruption checks for the shared browser/desktop sheets.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');
const engine = process.env.BROWSER || 'chromium';

async function rest(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished)
    );
  });
}

// Sample the visual centre and the four edge midpoints after scrolling each
// target into view. Test pointer delivery too, without committing the action.
async function hit(page, selector) {
  const button = page.locator(selector).first();
  await button.evaluate((el) =>
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  );
  await rest(page);
  const bounds = await button.boundingBox();
  assert(bounds, 'missing ' + selector);
  const { x, y, width, height } = bounds;
  assert(width >= 43.95 && height >= 43.95, selector + ' too small ' + JSON.stringify(bounds));
  const points = [
    [x + width / 2, y + height / 2],
    [x + 3, y + height / 2],
    [x + width - 3, y + height / 2],
    [x + width / 2, y + 3],
    [x + width / 2, y + height - 3],
  ];
  const missed = await button.evaluate(
    (el, ps) =>
      ps.flatMap(([x, y]) => {
        const target = document.elementFromPoint(x, y);
        return el.contains(target) ? [] : [[x, y, target?.tagName, target?.className]];
      }),
    points
  );
  assert.deepEqual(missed, [], selector + ' covered at ' + JSON.stringify(missed));
  await button.evaluate((el) => {
    window.touchHit = false;
    window.addEventListener(
      'pointerdown',
      (e) => {
        window.touchHit = el.contains(e.target);
      },
      { capture: true, once: true }
    );
    window.addEventListener('touchstart', (e) => e.preventDefault(), {
      capture: true,
      passive: false,
      once: true,
    });
  });
  await page.touchscreen.tap(...points[1]);
  assert(await page.evaluate(() => window.touchHit), selector + ' failed the edge tap');
}

async function reverse(page, fraction) {
  const result = await page.evaluate((part) => {
    const sheet = document.getElementById('modal');
    const trigger = document.querySelector('[data-action=settings]');
    const sample = () => {
      const current = getComputedStyle(sheet);
      return [sheet.getBoundingClientRect().top, Number(current.opacity)];
    };
    function seek() {
      const a = sheet.getAnimations()[0];
      if (!a) throw Error('Missing motion');
      a.pause();
      a.currentTime = Number(a.effect.getTiming().duration) * part;
    }
    trigger.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', isPrimary: true })
    );
    trigger.click();
    seek();
    const before = sample();
    sheet.querySelector('[data-action=close]').click();
    const closing = sample();
    const released =
      !sheet.open && !sheet.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 30));
    seek();
    const partway = sample();
    trigger.click();
    const reopened = sample();
    return { before, closing, released, partway, reopened };
  }, fraction);
  const same = (a, b) => Math.abs(a[0] - b[0]) < 2 && Math.abs(a[1] - b[1]) < 0.03;
  assert(result.released, 'hidden sheet blocks taps');
  assert(
    result.before[1] === 1 && result.partway[1] === 1,
    'underlying chat must not show through a sliding sheet'
  );
  assert(
    same(result.before, result.closing) && same(result.partway, result.reopened),
    'jump at ' + fraction + ' ' + JSON.stringify(result)
  );
  await rest(page);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#modal').isVisible(), false);
}

async function gestures(page) {
  const trigger = page.locator('.top [data-action=settings]');
  const sheet = page.locator('#modal');
  await trigger.tap();
  await rest(page);
  const bounds = await sheet.boundingBox();
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + 7;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 47, { steps: 4 });
  const moved = await sheet.boundingBox();
  assert(Math.abs(moved.y - bounds.y - 47) < 2, 'sheet should track its handle');
  await page.mouse.move(x, y + 5);
  await page.mouse.up();
  await rest(page);
  assert(Math.abs((await sheet.boundingBox()).y - bounds.y) < 1);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + bounds.height * 0.52, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector('#modal[open]', { state: 'detached' });
  await rest(page);
  assert(await trigger.evaluate((el) => el === document.activeElement), 'swipe returns focus');
  for (const fraction of [0.3, 0.7]) await reverse(page, fraction);
  await page.evaluate(() => {
    const button = document.querySelector('.top [data-action=settings]');
    for (let i = 0; i < 5; i++) {
      button.click();
      document.querySelector('#modal [data-action=close]').click();
    }
    document.querySelector('.top [data-action=switch]').click();
  });
  await rest(page);
  await page.waitForSelector('.space-filter input');
  await page.tap('.space-filter input');
  assert.equal(
    await page.locator('.space-filter').evaluate((el) => getComputedStyle(el).outlineStyle),
    'none'
  );
  const top = (await page.locator('.space-filter').boundingBox()).y;
  await page.fill('.space-filter input', 'Weekend');
  assert(Math.abs((await page.locator('.space-filter').boundingBox()).y - top) < 2);
  await page.keyboard.press('Escape');
  assert.equal(await sheet.isVisible(), false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await trigger.tap();
  assert.equal(await sheet.evaluate((el) => el.getAnimations().length), 0);
  await page.tap('#modal [data-action=close]');
  assert.equal(await sheet.isVisible(), false);
  assert.equal(await trigger.evaluate((node) => getComputedStyle(node).outlineStyle), 'none');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-pointer')), false);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

async function run(page, origin) {
  await page.goto(origin);
  await page.tap('[data-action=demo]');
  await page.waitForSelector('.space-cover');
  await gestures(page);
  for (const [width, height] of [
    [320, 568],
    [393, 852],
    [852, 393],
    [768, 1024],
  ]) {
    await page.setViewportSize({ width, height });
    await page.tap('[data-nav=chat]');
    await page.waitForSelector('#log .words');
    await page.fill('.composer textarea', '');
    assert(!(await page.isVisible('.send-btn')));
    await page.fill('.composer textarea', 'Reply');
    await rest(page);
    for (const target of [
      '.top .brand',
      '.chat-head [data-action=audio]',
      '.send-btn',
      '#log .attachment .event-row',
      '#log .message:last-child [data-action=message-options]',
    ])
      await hit(page, target);
    await page.tap('#log .message:last-child [data-action=message-options]');
    await page.tap('#modal [data-action=reply]');
    await hit(page, '#reply-bar [data-action=cancel-reply]');
    await page.tap('#reply-bar [data-action=cancel-reply]');
    await page.tap('[data-nav=drive]');
    await hit(page, '#sort');
    await hit(page, '#file-search');
    await page.tap('[data-nav=events]');
    await hit(page, '.event-filter a[download]');
    await hit(page, '#month .month-grid button:nth-of-type(16)');
    await page.tap('.top [data-action=lens]');
    await page.fill('.lens-query input', 'moon');
    await page.waitForSelector('.lens-hit');
    await rest(page);
    const toggle = page.locator('.lens-toggle');
    if (await toggle.isVisible()) {
      assert.match(await toggle.innerText(), /Фильтры\s*С похожими/);
      await toggle.tap();
    }
    await hit(page, '[data-kind=file]');
    await page.tap('[data-kind=file]');
    await page.waitForSelector('.lens-hit[data-type=file]');
    await page.tap('.lens-reset');
    assert.equal(await page.inputValue('.lens-query input'), 'moon');
    assert.equal(await page.getAttribute('[data-kind=all]', 'aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await page.tap('[data-nav=spaces]');
  }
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
    page.on('pageerror', (err) => errors.push(err.message));
    await run(page, origin);
    assert.deepEqual(errors, []);
    console.log(engine + ' sheet interruptions, focus, real taps, four touch sizes passed.');
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
