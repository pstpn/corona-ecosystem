// Check the public hold gesture on actual Web Audio nodes. The test output is muted.
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const assert = require('node:assert/strict');
const site = pathToFileURL(path.resolve(process.env.SITE || 'dist/site', 'index.html')).href;
(async () => {
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--disable-webgl', '--mute-audio'],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: 'no-preference',
      locale: 'en',
    });
    page.setDefaultTimeout(7500);
    await page.context().setOffline(true);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await page.addInitScript(() => {
      const Base = window.AudioContext;
      window.AudioContext = class extends Base {
        constructor(...args) {
          super(...args);
          const muted = this.createGain();
          muted.gain.value = 0;
          muted.connect(this.destination);
          const levels = [],
            filters = [],
            oscillators = [],
            pans = [],
            sources = [];
          const connect = AudioNode.prototype.connect;
          AudioNode.prototype.connect = function (node, ...rest) {
            return connect.call(this, node === window.ambient.destination ? muted : node, ...rest);
          };
          for (const [method, nodes] of [
            ['createGain', levels],
            ['createBiquadFilter', filters],
            ['createOscillator', oscillators],
            ['createStereoPanner', pans],
            ['createBufferSource', sources],
          ]) {
            const original = this[method].bind(this);
            this[method] = (...a) => {
              const node = original(...a);
              nodes.push(node);
              return node;
            };
          }
          window.ambient = this;
          window.readMix = () => ({
            state: this.state,
            tone: filters.find((f) => f.type === 'highshelf').gain.value,
            bass: levels.at(-1).gain.value,
            pan: pans[0].pan.value,
            speed: sources[0].playbackRate.value,
            pitch: oscillators[0].detune.value,
          });
        }
      };
    });
    await page.goto(site);
    await page.waitForSelector('.ambience');
    assert.equal(await page.evaluate(() => !!window.ambient), false);
    const level = () => page.evaluate(() => window.readMix());
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text().slice(0, 120));
    });
    await page.tap('.ambience');
    await page.waitForFunction(() => window.ambient?.state === 'running');
    const start = await level();
    assert.equal(start.bass, 0);
    const bounds = await page.locator('.field-art').boundingBox();
    const x = (f) => bounds.x + bounds.width * f,
      y = (f) => bounds.y + bounds.height * f;
    await page.mouse.move(x(0.26), y(0.5));
    await page.mouse.down();
    await page.waitForFunction(
      () => window.readMix().pitch < -12 && window.readMix().bass > 0.055 && window.readMix().speed < 0.9
    );
    assert.equal(await page.locator('html[data-holding]').count(), 1);
    await page.mouse.move(x(0.9), y(0.1), { steps: 6 });
    await page.waitForFunction(() => window.readMix().pan > 0.15 && window.readMix().tone > 3);
    await page.mouse.move(x(0.08), y(0.91), { steps: 6 });
    await page.waitForFunction(
      () => window.readMix().tone < -4 && window.readMix().pan < -0.1 && window.readMix().speed < 0.62
    );
    const held = await level();
    await page.mouse.up();
    await page.waitForFunction(() => window.readMix().tone > 1);
    const release = await level();
    assert(release.pitch > held.pitch);
    await page.waitForFunction(() => window.readMix().bass < 0.016 && window.readMix().speed > 0.95);
    assert.equal(await page.locator('[data-holding]').count(), 0);
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, f = 0.5) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: x(0.48), y: y(f) }],
      });
    await touch('touchStart');
    await page.waitForFunction(() => window.readMix().bass > 0.075);
    await touch('touchMove', 0.22);
    await page.waitForFunction(() => window.readMix().tone > 1.8);
    await touch('touchEnd');
    assert.equal(await page.evaluate(() => scrollY), 0);
    for (const name of ['.site-head .brand', '.hero [data-download]']) {
      const element = page.locator(name);
      await element.focus();
      await page.keyboard.down('Space');
      await page.waitForFunction(() => window.readMix().bass > 0.14);
      await page.keyboard.up('Space');
      await page.waitForFunction(() => window.readMix().bass < 0.05);
      assert.equal(await page.locator('dialog[open]').count(), 0);
    }
    await page.evaluate(() => document.querySelector('#tour').scrollIntoView());
    await page.waitForFunction(() => window.readMix().state === 'suspended');
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForFunction(() => window.readMix().state === 'running');
    await page.tap('.ambience');
    await page.waitForFunction(() => window.readMix().state === 'suspended');
    assert.deepEqual(errors, []);
    console.log(
      'Silent load, warm bass, slow hold, touch, stereo, release, keyboard, offscreen suspension and mute passed'
    );
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
