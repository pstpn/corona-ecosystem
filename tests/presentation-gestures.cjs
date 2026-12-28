// Exercise a real captured pointer on two live, silent video tracks. The
// viewer must follow the hand without changing the selected track early.
const { chromium, webkit, firefox } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function setup(page) {
  await page.setContent(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;height:100dvh}</style><main class="rtc"><div class="rtc-stage rtc-stack" data-total="3" data-shares="2"><div class="rtc-screens"></div><div class="rtc-faces"></div></div></main>'
  );
  await page.addStyleTag({ path: path.resolve('web/pearl.css') });
  await page.addStyleTag({ path: path.resolve('web/rtc.css') });
  for (const name of ['locale', 'call-layout', 'presentation'])
    await page.addScriptTag({ path: path.resolve('web/src/' + name + '.js') });
  await page.evaluate(async () => {
    const stage = document.querySelector('.rtc-stage');
    const screens = stage.querySelector('.rtc-screens');
    // The first remote frame can arrive after the grid started moving.
    // Resolution changes on the same display must not restart that move.
    const pending = document.createElement('section');
    const media = new EventTarget();
    const history = [];
    screens.append(pending);
    window.watchPresentationShape(pending, media, () =>
      history.push(pending.classList.contains('rtc-wide-screen'))
    );
    for (const [w, h] of [
      [0, 0],
      [960, 540],
      [1280, 720],
      [720, 1280],
      [0, 0],
      [540, 960],
      [1280, 720],
    ]) {
      media.videoWidth = w;
      media.videoHeight = h;
      media.dispatchEvent(new Event('resize'));
    }
    if (history.length !== 2 || !history[0] || history[1])
      throw Error('Unexpected layout change on metadata');
    pending.remove();
    stage.addEventListener(
      'pointerdown',
      (e) => {
        window.currentPointer = e.pointerId;
      },
      true
    );
    const motion = window.callLayoutMotion(stage);
    let shown = null;
    const viewer = window.presentationViewer(
      stage,
      () => '<svg width="20" height="20"></svg>',
      select,
      motion
    );
    function select(tile) {
      if (tile !== shown) motion.before(shown && tile ? 'switch' : tile ? 'enter' : 'exit', tile || shown);
      shown = tile;
      for (const item of screens.children) {
        item.classList.toggle('rtc-featured', tile === item);
        item.inert = !!shown && tile !== item;
      }
      viewer.open(shown);
    }
    const timers = [],
      sources = [],
      tracks = [];
    for (const [index, name] of ['Ника', 'Лев'].entries()) {
      const tile = document.createElement('section');
      tile.className = 'rtc-tile rtc-visible rtc-casting';
      tile.dataset.peer = String(index);
      tile.dataset.title = name;
      tile.innerHTML =
        '<div class="rtc-display-frame"><video autoplay muted playsinline></video></div><div class="rtc-label"></div><button class="rtc-focus"></button>';
      tile.querySelector('button').onclick = () => select(tile === shown ? null : tile);
      screens.append(tile);
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d', { alpha: false });
      const paint = () => {
        ctx.fillStyle = index ? '#0c5974' : '#d7e6fb';
        ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = '#372756';
        ctx.fillRect(Date.now() % 540, 90, 80, 40);
      };
      const stream = canvas.captureStream(12);
      const video = tile.querySelector('video');
      video.muted = true;
      video.srcObject = stream;
      paint();
      timers.push(setInterval(paint, 82));
      tracks.push(stream.getVideoTracks()[0]);
      sources.push(video);
      await video.play();
    }
    select(screens.children[0]);
    motion.stop();
    window.scene = {
      get page() {
        return shown.dataset.peer;
      },
      get role() {
        return shown;
      },
      get scale() {
        return shown.querySelector('.rtc-zoom-reset').textContent;
      },
      get valid() {
        return sources.every(
          (v, i) => v.srcObject?.getVideoTracks()[0] === tracks[i] && tracks[i].readyState === 'live'
        );
      },
      destroy() {
        viewer.close();
        motion.destroy();
        timers.forEach(clearInterval);
        for (const video of sources) video.srcObject = null;
        tracks.forEach((t) => t.stop());
      },
      removeOther() {
        const other = Array.from(screens.children).find((v) => v !== shown);
        const video = other.querySelector('video');
        motion.before();
        video.srcObject = null;
        other.remove();
        stage.dataset.shares = '1';
        viewer.refresh();
        return !video.srcObject && !other.getAnimations().length;
      },
    };
  });
  await page.waitForFunction(() => window.scene?.valid && !document.querySelector('[data-zooming]'));
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))
  );
}
async function run(engine) {
  const browser = await engine.launch(
    engine === chromium ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
  );
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 852 } });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await setup(page);
    const stage = page.locator('.rtc-stage');
    const box = await stage.boundingBox(),
      x = Math.round(box.x + box.width * 0.52),
      y = Math.round(box.y + box.height * 0.49);
    const setMotion = async (reducedMotion) => {
      await page.emulateMedia({ reducedMotion });
      await page.waitForFunction(
        (value) => matchMedia('(prefers-reduced-motion: ' + value + ')').matches,
        reducedMotion
      );
      // Wait until the browser delivers the media preference change. The
      // app intentionally stops a gesture if that changes mid-swipe.
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))
      );
    };
    const down = async () => {
      await page.mouse.move(x, y);
      await page.mouse.down();
    };
    const move = async (dx) => {
      await page.mouse.move(x + dx, y);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(true))));
    };
    const up = () => page.mouse.up();
    const settle = () =>
      page.waitForFunction(
        () =>
          !document
            .querySelector('.rtc-stage')
            .getAnimations({ subtree: true })
            .some((a) => ['running', 'paused', 'pending'].includes(a.playState))
      );
    const current = () => page.evaluate(() => window.scene.page);
    const seam = () =>
      page.evaluate(() => {
        const tile = window.scene.role;
        const other = Array.from(tile.parentElement.children).find((t) => t !== tile);
        const frame = tile.getBoundingClientRect();
        const sheet = tile.querySelector('video').getBoundingClientRect();
        const neighbour = other.getBoundingClientRect();
        const mark = tile.querySelector('.rtc-presenter-mark');
        const centre = (node) => {
          const b = node.getBoundingClientRect();
          return b.x + b.width / 2;
        };
        const delta = sheet.x - frame.x;
        const buttons = tile.querySelectorAll('.rtc-presenters button');
        const portion = (centre(mark) - centre(buttons[0])) / (centre(buttons[1]) - centre(buttons[0]));
        return {
          delta,
          edge: delta < 0 ? neighbour.left - sheet.right : neighbour.right - sheet.left,
          portion,
          inactive: other.inert,
          hidden: getComputedStyle(other).opacity,
          live: window.scene.valid,
        };
      });
    await down();
    for (const dx of [-94, -121, 62, 20]) {
      await move(dx);
      const s = await seam();
      assert.equal(await current(), '0');
      assert(s.live && s.inactive && Number(s.hidden) === 1, JSON.stringify(s));
      assert(Math.abs(s.delta - dx) < 2 && Math.abs(s.edge) < 2, JSON.stringify(s));
      assert(Math.abs(s.portion - Math.abs(dx) / box.width) < 0.025, JSON.stringify(s));
    }
    await up();
    await settle();
    assert.equal(await current(), '0', 'a short release returns to the current page');
    await down();
    await move(121);
    await up();
    await settle();
    assert.equal(await current(), '1', 'swipe through the first edge');
    await down();
    await move(-115);
    await page.evaluate(() =>
      window.scene.role.dispatchEvent(
        new PointerEvent('pointercancel', { bubbles: true, pointerId: window.currentPointer })
      )
    );
    await up();
    await settle();
    assert.equal(await current(), '1', 'cancellation must restore the selection');
    await page.locator('.rtc-featured .rtc-focus').focus();
    await page.keyboard.press('ArrowLeft');
    await settle();
    assert.equal(await current(), '0');
    await setMotion('reduce');
    await page.click('.rtc-zoom-plus');
    const zoom = await page.evaluate(() => window.scene.scale);
    // At 1.5× the left edge is pinned in portrait, while landscape can
    // fit the entire document width. Returning must recover column one.
    const scroll = () =>
      page.evaluate(() => {
        const tile = window.scene.role;
        const video = tile.querySelector('video');
        const pose = new DOMMatrix(video.style.transform);
        return { x: pose.m41, width: tile.clientWidth, scale: window.scene.scale, live: window.scene.valid };
      });
    const origin = await scroll();
    assert(origin.x > 40);
    const turn = async (width, height) => {
      // Firefox may paint the new viewport before it dispatches resize.
      // Starting a new drag in that interval results in a real pointercancel.
      await page.evaluate(
        ([w, h]) => {
          window.turnComplete = false;
          const resized = () => {
            if (innerWidth !== w || innerHeight !== h) return;
            window.removeEventListener('resize', resized);
            window.turnComplete = true;
          };
          window.addEventListener('resize', resized);
        },
        [width, height]
      );
      await page.setViewportSize({ width, height });
      await page.waitForFunction(() => window.turnComplete);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      );
      return scroll();
    };
    const wide = await turn(852, 393);
    assert(wide.live && wide.scale === zoom && Math.abs(wide.x) < 1, JSON.stringify(wide));
    const back = await turn(393, 852);
    assert(
      Math.abs(back.x - origin.x) < 1,
      'turn lost the reading position ' + JSON.stringify({ origin, back })
    );
    await page.locator('.rtc-presenters button').nth(1).click();
    assert.equal(await page.evaluate(() => window.scene.scale), '1×');
    // Both tabs can open while in landscape. A saved pixel translation
    // from portrait must not shift the narrower, letterboxed slide.
    await turn(852, 393);
    await page.locator('.rtc-presenters button').first().click();
    assert.deepEqual(await scroll(), wide);
    await page.locator('.rtc-presenters button').nth(1).click();
    await turn(393, 852);
    await page.locator('.rtc-presenters button').first().click();
    assert.deepEqual(await scroll(), origin);
    await page.locator('.rtc-presenters button').nth(1).click();
    // Drag toward a previously enlarged page. Receiving a sharper copy
    // mid-drag must leave the page attached to the pointer.
    await setMotion('no-preference');
    await down();
    await move(-80);
    assert.equal(await page.evaluate(() => window.scene.scale), '1×');
    await page.evaluate(() => window.scene.role.querySelector('video').dispatchEvent(new Event('resize')));
    await move(-Math.round(box.width * 0.525));
    assert.equal(await page.evaluate(() => window.scene.scale), zoom);
    assert(await page.locator('.rtc-viewport-map').isVisible());
    await move(-25);
    assert.equal(await page.evaluate(() => window.scene.scale), '1×');
    await up();
    await settle();
    assert.equal(await current(), '1');
    await setMotion('reduce');
    await page.locator('.rtc-presenters button').first().click();
    assert.equal(await page.evaluate(() => window.scene.scale), zoom);
    await page.locator('.rtc-featured .rtc-focus').click();
    await page.locator('.rtc-screens .rtc-focus').first().click();
    assert.equal(await page.evaluate(() => window.scene.scale), '1×', 'return to the grid forgets the crop');
    await down();
    await move(-108);
    assert.equal(await stage.evaluate((t) => t.getAnimations({ subtree: true }).length), 0);
    await up();
    assert.equal(await current(), '1');
    await setMotion('no-preference');
    await down();
    await move(92);
    assert(await page.evaluate(() => window.scene.removeOther()));
    await up();
    await settle();
    assert.equal(await current(), '1');
    assert.equal(await page.locator('.rtc-presenters button').count(), 0);
    await page.evaluate(() => window.scene.destroy());
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      'live swipe, reversal, continuity, cancel, keyboard, reading position and presenter exit passed'
    );
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of [chromium, webkit, firefox]) await run(engine);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
