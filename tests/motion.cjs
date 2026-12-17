// Check the animation beyond its old stopping point, then verify that a
// hidden illustration is idle. No audio devices or external traffic.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const site = pathToFileURL(path.resolve(process.env.SITE || 'build/site', 'index.html')).href;
(async () => {
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--enable-unsafe-swiftshader', '--mute-audio'],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1250, height: 875 },
      locale: 'en',
      reducedMotion: 'no-preference',
    });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.stack || err.message));
    await page.addInitScript(() => {
      window.addEventListener('error', () => {
        window.renderFailed = true;
      });
      // The signal clears its frame. The footer clears in WebGL or fills a 2D background.
      for (const method of ['clearRect', 'fillRect']) {
        const draw = CanvasRenderingContext2D.prototype[method];
        CanvasRenderingContext2D.prototype[method] = function (x, y, w, h) {
          if (x === 0 && y === 0 && w > 0 && h > 0) this.canvas.ticks = (this.canvas.ticks || 0) + 1;
          return draw.call(this, x, y, w, h);
        };
      }
      const target = WebGL2RenderingContext.prototype;
      const clear = target.clear;
      target.clear = function (mask) {
        if (this.canvas.closest('.sunrise')) this.canvas.ticks = (this.canvas.ticks || 0) + 1;
        return clear.call(this, mask);
      };
      const strip = target.drawArraysInstanced;
      target.drawArraysInstanced = function (...args) {
        const result = strip.apply(this, args);
        const canvas = this.canvas;
        if (canvas.closest('.sunrise') && !canvas.colors) {
          const pixels = new Uint8Array(this.drawingBufferHeight * 4);
          canvas.colors = [0.25, 0.75].map((u, side) => {
            this.readPixels(
              Math.floor(u * this.drawingBufferWidth),
              0,
              1,
              pixels.length / 4,
              this.RGBA,
              this.UNSIGNED_BYTE,
              pixels
            );
            let peak = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              const blue = pixels[i + 2] - pixels[i];
              peak = Math.max(peak, side ? -blue : blue);
            }
            return peak;
          });
        }
        return result;
      };
      const render = target.drawArrays;
      target.drawArrays = function (...args) {
        const result = render.apply(this, args);
        if (args[0] === this.TRIANGLES && this.canvas.closest('.field-art.holding')) window.heldFrame = true;
        if (args[0] === this.TRIANGLES && !this.canvas.sampled) {
          const w = this.drawingBufferWidth,
            h = this.drawingBufferHeight;
          const data = new Uint8Array(4 * Math.max(w, h));
          let peak = 0;
          for (const [x, y, a, b] of [
            [0, 0, w, 1],
            [0, h - 1, w, 1],
            [0, 0, 1, h],
            [w - 1, 0, 1, h],
          ]) {
            this.readPixels(x, y, a, b, this.RGBA, this.UNSIGNED_BYTE, data);
            for (let i = 0; i < 4 * a * b; i++) if (i % 4 !== 3) peak = Math.max(peak, data[i]);
          }
          this.canvas.sampled = true;
          this.canvas.edgePeak = peak;
        }
        return result;
      };
    });
    await page.context().setOffline(true);
    await page.goto(site);
    await page.waitForSelector('.field-art.ready');
    assert((await page.locator('.field-art canvas').evaluate((el) => el.edgePeak)) <= 2);
    const button = page.locator('.hero [data-download]');
    // A pointer or key event can arrive between the browser sampling
    // the frame timestamp and calling our renderer. Force that ordering.
    await button.evaluate((el) => {
      const now = performance.now.bind(performance);
      try {
        performance.now = () => now() + 1000;
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', cancelable: true }));
      } finally {
        performance.now = now;
      }
    });
    await page.waitForFunction(() => window.heldFrame || window.renderFailed);
    assert.deepEqual(errors, []);
    await button.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keyup', { key: ' ' })));
    await button.hover({ position: { x: 12, y: 14 } });
    await page.waitForSelector('[data-magnet=button]');
    await page.mouse.down();
    await page.waitForSelector('html[data-holding]');
    await page.waitForTimeout(430);
    await page.mouse.up();
    assert.equal(await page.locator('dialog[open]').count(), 0);
    const checkPointer = async (selector, state = 'action') => {
      const control = page.locator(selector).first();
      await control.scrollIntoViewIfNeeded();
      const bounds = await control.boundingBox();
      const x = Math.round(bounds.x + bounds.width * 0.32),
        y = Math.round(bounds.y + bounds.height * 0.55);
      await page.mouse.move(x, y);
      const pointer = page.locator('.pearl-pointer[data-on="' + state + '"] .pointer-core');
      await pointer.waitFor({ state: 'visible' });
      const mark = await pointer.boundingBox();
      assert(
        Math.abs(mark.x + mark.width / 2 - x) < 1.5 && Math.abs(mark.y + mark.height / 2 - y) < 1.5,
        'Cursor stability on ' + selector
      );
      if (state === 'action') assert.equal(await control.getAttribute('data-magnet'), 'button');
    };
    await checkPointer('.hero .button.secondary');
    await button.click();
    await page.waitForSelector('#downloads[open]');
    await checkPointer('#binaries-linux');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#downloads[open]', { state: 'detached' });
    await page.goto(site + '#tour/en/spaces');
    await page.waitForSelector('.artwork canvas[data-lit]');
    assert((await page.locator('.artwork canvas').evaluate((el) => el.edgePeak)) <= 2);
    await page.click('#demo-chat');
    await page.fill('#line', 'hello');
    await checkPointer('#line', 'text');
    assert.equal(await page.locator('#line').evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
    await page.click('#demo-events');
    const choices = page.locator('[data-walk="0"]');
    const colors = [];
    for (const choice of await choices.all()) {
      await choice.click();
      assert.equal(await choice.getAttribute('aria-pressed'), 'true');
      const { actual, expected } = await choice.evaluate(async (el) => {
        // A busy renderer can still be interpolating after the nominal duration.
        const transitions = el.getAnimations().filter((a) => a.transitionProperty === 'background-color');
        await Promise.all(transitions.map((a) => a.finished));
        const style = getComputedStyle(el);
        const swatch = document.createElement('span').style;
        swatch.backgroundColor = style.getPropertyValue('--reply').trim();
        return { actual: style.backgroundColor, expected: swatch.backgroundColor };
      });
      assert.equal(actual, expected);
      colors.push(actual);
    }
    assert.equal(new Set(colors).size, 3);
    await page.fill('#find-input', 'studio');
    assert.equal(
      await page.locator('#find-input').evaluate((el) => getComputedStyle(el).outlineStyle),
      'none'
    );
    const tick = (sel) => page.locator(sel + ' canvas').evaluate((node) => node.ticks);
    for (const mode of ['direct', 'relay']) {
      await page.click('#call-path-' + mode);
      await page.locator('.signal').evaluate((n) => n.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(2440);
      const n = await tick('.signal');
      const line = page.locator('.signal canvas');
      const start = await line.evaluate((c) => c.toDataURL());
      await page.waitForTimeout(300);
      assert((await tick('.signal')) > n);
      assert(await line.evaluate((c, previous) => c.toDataURL() !== previous, start));
      await page.locator('.signal').hover();
      await page.mouse.down();
      await page.waitForSelector('.signal.holding');
      await page.mouse.up();
      await page.waitForSelector('.signal.holding', { state: 'detached' });
    }
    await checkPointer('#topic-mobile');
    await page.click('#topic-mobile');
    await page.waitForSelector('#panel-mobile:not([hidden])');
    await checkPointer('.legal a');
    await page.locator('.sunrise').focus();
    await page.locator('.sunrise').scrollIntoViewIfNeeded();
    await page.keyboard.down('Space');
    await page.waitForSelector('.sunrise.holding');
    await page.waitForTimeout(250);
    const line = await tick('.signal'),
      foot = await tick('.sunrise');
    await page.keyboard.up('Space');
    await page.waitForTimeout(320);
    assert.equal(await tick('.signal'), line);
    assert((await tick('.sunrise')) > foot);
    // Feed the browser 144 Hz timestamps even on a 60 Hz CI runner. Count
    // display opportunities, not milliseconds on the machine running the test.
    const drawn = await page.evaluate(async () => {
      const canvas = document.querySelector('.sunrise canvas');
      const original = window.requestAnimationFrame;
      let previous,
        time = performance.now();
      window.requestAnimationFrame = (callback) =>
        original.call(window, (now) => {
          if (previous !== now) {
            previous = now;
            time += 1000 / 144;
          }
          callback(time);
        });
      const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
      try {
        await next();
        await next();
        const count = canvas.ticks;
        for (let i = 0; i < 16; i++) await next();
        return canvas.ticks - count;
      } finally {
        window.requestAnimationFrame = original;
      }
    });
    assert.equal(drawn, 16, 'Every high-refresh frame should advance the footer');
    const footer = page.locator('.sunrise canvas');
    const gpu = await footer.evaluate((canvas) => {
      const gl = canvas.getContext('webgl2');
      if (!gl) return null;
      const loss = gl.getExtension('WEBGL_lose_context');
      loss?.loseContext();
      return { colors: canvas.colors, lost: !!loss };
    });
    if (gpu) {
      assert(
        gpu.colors?.every((peak) => peak > 9),
        'GPU ribbons must retain both tints'
      );
      if (gpu.lost) {
        await page.waitForFunction(() => {
          const canvas = document.querySelector('.sunrise canvas');
          return canvas.getContext('2d') && canvas.ticks >= 2;
        });
      }
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(320);
    await page.mouse.move(150, 205);
    assert.equal(await page.locator('.has-pearl-pointer').count(), 0);
    const still = await tick('.sunrise');
    await page.waitForTimeout(320);
    assert.equal(await tick('.sunrise'), still);
    assert.deepEqual(errors, []);
    console.log('Ring edges, motion, feedback, call routes, off-screen idle and reduced motion passed');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
