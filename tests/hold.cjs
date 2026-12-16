// Press on the ring, move over adjacent text and release outside the artwork.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, webkit, firefox } = require('playwright');
const site =
  process.env.HOLD_URL || pathToFileURL(path.resolve(process.env.SITE || 'build/site', 'index.html')).href;
const engine = process.env.BROWSER || 'chromium';

function gesture(page, touch) {
  return async (type, point) => {
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
    } else if (type === 'touchStart') {
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
    } else if (type === 'touchMove') {
      await page.mouse.move(point.x, point.y, { steps: 10 });
    } else {
      await page.mouse.up();
    }
  };
}

async function exercise(page, touch) {
  const box = await page.locator('.field-art').boundingBox();
  const link = await page.locator('.hero .secondary span').boundingBox();
  const center = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const first = center(box);
  const last = center(link);
  const send = gesture(page, touch);
  const favicon = page.locator('#tab-mark');
  const pearl = await favicon.evaluate((link) => link.href);
  await send('touchStart', first);
  await page.waitForSelector('html[data-holding]');
  await page.waitForTimeout(720);
  const contact = await favicon.evaluate((link) => link.href);
  assert.match(contact, /^data:image\/png/);
  assert.notEqual(contact, pearl);
  const state = await page.evaluate(() => {
    const elements = [
      ...document.querySelectorAll('.field-art, .field-art canvas, .hero .actions a span,.site-head .brand'),
    ];
    const selectable = elements.filter((el) => {
      const css = getComputedStyle(el);
      return (css.userSelect || css.webkitUserSelect) !== 'none';
    });
    const allowed = (target, type) =>
      document.querySelector(target).dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    return {
      elements: elements.length,
      selectable: selectable.map((el) => el.tagName),
      context: allowed('.field-art', 'contextmenu'),
      select: allowed('.hero .secondary span', 'selectstart'),
      selected: window.getSelection().toString(),
    };
  });
  assert(state.elements >= 5);
  assert.deepEqual(state.selectable, []);
  assert.equal(state.context, false);
  assert.equal(state.select, false);
  assert.equal(state.selected, '');
  if (touch) {
    await send('touchMove', { x: first.x + 32, y: first.y });
  } else {
    await send('touchMove', last);
  }
  await send('touchEnd');
  await page.waitForSelector('html[data-holding]', { state: 'detached' });
  assert.equal(await favicon.evaluate((link) => link.href), pearl);
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  assert(
    await page.evaluate(() =>
      document
        .querySelector('.intro p')
        .dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))
    )
  );
  assert.equal(await page.locator('dialog[open]').count(), 0);
}

// With reduced motion, only a deliberate gesture should change these samples.
async function checkVeil(page, touch) {
  const footer = page.locator('.sunrise');
  await footer.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  // The intersection observer sizes the canvas on its first visible frame.
  await footer.locator('canvas[width][height]').waitFor();
  const bounds = await footer.boundingBox();
  const point = (fraction) => ({ x: bounds.x + fraction * bounds.width, y: bounds.y + bounds.height * 0.28 });
  const send = gesture(page, touch);
  const sample = () =>
    footer.locator('canvas').evaluate(async (canvas) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ctx = canvas.getContext('2d');
      return [0.25, 0.75].map((u, side) => {
        const { data } = ctx.getImageData(Math.floor(canvas.width * u), 0, 1, canvas.height);
        let tint = 0,
          weight = 0,
          profile = 0;
        for (let i = 0; i < data.length; i += 4) {
          const blue = data[i + 2] - data[i];
          tint = Math.max(tint, side ? -blue : blue);
          const light = Math.max(0, data[i] + data[i + 1] + data[i + 2] - 32);
          weight += light;
          profile += light * (i / 4);
        }
        return { tint, center: profile / weight };
      });
    });
  const rest = await sample();
  await send('touchStart', point(0.25));
  await page.waitForSelector('.sunrise.holding');
  const left = await sample();
  await send('touchMove', point(0.75));
  const right = await sample();
  const movement = (a, b) => Math.max(...a.map((sample, i) => Math.abs(sample.center - b[i].center)));
  assert(movement(left, right) > 2, 'A drag must move the fold');
  assert(movement(rest, left) > 2, 'A press must twist the ribbons');
  for (const pair of [rest, left, right]) {
    assert(
      pair.every(({ tint }) => tint > 9),
      'Veil retains its blue and rose edges'
    );
  }
  await send('touchEnd');
  await page.waitForSelector('.sunrise.holding', { state: 'detached' });
  // Canvas readback can change antialiasing between GPU and software draws.
  assert(movement(await sample(), rest) < 2, 'Releasing restores the still frame');
}

(async () => {
  const browser = await { chromium, webkit, firefox }[engine].launch(
    engine === 'chromium'
      ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--disable-webgl', '--mute-audio'] }
      : {}
  );
  try {
    for (const width of [393, 1280]) {
      const page = await browser.newPage({
        viewport: { width, height: 820 },
        hasTouch: width < 500,
        isMobile: width < 500 && engine !== 'firefox',
        locale: 'en',
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(7500);
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(site);
      await page.waitForSelector('.field-art');
      const touch = width < 500 && engine === 'chromium' ? await page.context().newCDPSession(page) : null;
      await exercise(page, touch);
      await page.locator('.hero [data-download]').focus();
      await page.keyboard.down('Space');
      assert(await page.locator('html[data-holding]').count());
      await page.keyboard.up('Space');
      await page.keyboard.press('Enter');
      await page.waitForSelector('dialog[open]');
      await page.keyboard.press('Escape');
      const icon = page.locator('#tab-mark');
      const original = await icon.evaluate((link) => link.href);
      await page.goto(site + '#tour/en/spaces');
      await page.waitForSelector('#demo-spaces[aria-selected=true]');
      assert.equal(
        await page
          .locator('.tour-frame')
          .evaluate((node) => getComputedStyle(node).getPropertyValue('--tint').trim()),
        '#e5e9f4'
      );
      const holds = async (selector) => {
        const trigger = page.locator(selector);
        await trigger.scrollIntoViewIfNeeded();
        await trigger.hover();
        await trigger.focus();
        const artwork = page.locator('.artwork');
        const image = await artwork.evaluate((el) => getComputedStyle(el).backgroundImage);
        assert(image.startsWith('url('), 'The tour retains its illustration on hover');
        await page.keyboard.down('Space');
        assert.notEqual(await icon.evaluate((link) => link.href), original);
        assert.equal(await artwork.evaluate((el) => getComputedStyle(el).backgroundImage), image);
        assert.equal(
          await page
            .locator('.tour-frame')
            .evaluate((node) => getComputedStyle(node).getPropertyValue('--tint').trim()),
          'rgb(128 205 255)'
        );
        await page.keyboard.up('Space');
        assert.equal(await icon.evaluate((link) => link.href), original);
        assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
      };
      if (width > 600) {
        await holds('.demo-group');
        await holds('.group-title .artwork');
      }
      await page.click('#demo-calls');
      await holds('.sample-lobby .artwork');
      await checkVeil(page, touch);
      assert.deepEqual(errors, []);
      console.log(engine, width, 'hold, drag, text selection and keyboard passed');
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
