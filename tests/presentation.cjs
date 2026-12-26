// Exercise presentation controls through the public room UI with the real
// CSS and controller. The document source is a local synthetic canvas.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit, firefox } = require('playwright');

async function inspect(engine) {
  const browser = await engine.launch(
    engine === chromium
      ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--disable-webgl', '--mute-audio'] }
      : {}
  );
  try {
    const page = await browser.newPage({
      locale: 'ru',
      hasTouch: true,
      viewport: { width: 320, height: 640 },
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(7500);
    await page.setContent(
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;height:100dvh}</style><main class="rtc"><div class="rtc-stage" data-total="6" data-shares="2"><div class="rtc-screens"></div><div class="rtc-faces"></div></div></main>'
    );
    await page.addStyleTag({ path: path.resolve('web/rtc.css') });
    for (const name of ['locale', 'presentation'])
      await page.addScriptTag({ path: path.resolve('web/src/' + name + '.js') });
    await page.evaluate(() => {
      const stage = document.querySelector('.rtc-stage');
      const screens = document.querySelector('.rtc-screens');
      const faces = document.querySelector('.rtc-faces');
      let shown;
      const viewer = window.presentationViewer(stage, () => '<svg width="20" height="20"></svg>', select);
      function select(view) {
        shown = view;
        for (const n of stage.querySelectorAll('.rtc-tile')) {
          n.classList.toggle('rtc-featured', shown === n);
          n.inert = !!shown && n !== shown;
        }
        viewer.open(shown);
      }
      const observer = new ResizeObserver(() =>
        stage.classList.toggle('rtc-stack', stage.clientHeight > stage.clientWidth * 1.12)
      );
      observer.observe(stage);
      const timers = [];
      for (const [i, name] of ['Ника', 'Лев'].entries()) {
        const surface = document.createElement('section');
        surface.className = 'rtc-tile rtc-visible rtc-casting';
        surface.dataset.peer = String(i);
        surface.dataset.title = name;
        surface.innerHTML =
          '<video autoplay playsinline muted></video><div class="rtc-label"><b>' +
          name +
          '</b></div><button class="rtc-focus"><svg width="18" height="18"></svg></button>';
        const vid = surface.firstElementChild;
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        surface.querySelector('button').onclick = () => select(shown === surface ? null : surface);
        screens.append(surface);
        vid.muted = true;
        const brush = canvas.getContext('2d');
        brush.fillRect(0, 0, 1280, 720);
        vid.srcObject = canvas.captureStream(10);
        vid.play().catch(() => {});
        timers.push(
          setInterval(() => {
            brush.clearRect(0, 0, 200, 30);
            brush.fillRect(Date.now() % 170, 0, 24, 24);
          }, 100)
        );
      }
      for (let i = 0; i < 6; i++)
        faces.append(Object.assign(document.createElement('section'), { className: 'rtc-tile' }));
      window.cleanViewer = () => {
        viewer.close();
        timers.forEach(clearInterval);
        observer.disconnect();
        for (const el of document.querySelectorAll('video')) el.srcObject.getTracks()[0].stop();
      };
    });
    const first = page.locator('.rtc-focus').first();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('video')].every((v) => v.videoWidth === 1280)
    );
    const video = page.locator('.rtc-featured video');
    const read = () =>
      video.evaluate((v) => {
        const m = new DOMMatrix(getComputedStyle(v).transform);
        return { mag: Math.hypot(m.a, m.b), quarter: Math.abs(m.b) > 0.2, x: m.e, y: m.f };
      });
    const idle = () =>
      page.waitForFunction(
        () =>
          !document
            .querySelector('.rtc-featured video')
            ?.getAnimations()
            .some((a) => a.playState === 'running')
      );
    for (const [width, height] of [
      [320, 640],
      [393, 852],
      [844, 390],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(
        () =>
          document.querySelector('.rtc-stage').classList.contains('rtc-stack') ===
          innerHeight > innerWidth * 1.12
      );
      assert(
        await page.evaluate(() =>
          [...document.querySelectorAll('.rtc-casting')].every((tile) => {
            const video = tile.querySelector('video').getBoundingClientRect();
            const id = tile.querySelector('.rtc-label').getBoundingClientRect();
            const tileBox = tile.getBoundingClientRect();
            return id.top >= video.bottom - 1 && id.bottom <= tileBox.bottom + 1 && video.height > 36;
          })
        )
      );
      await first.click();
      await page.waitForSelector('.rtc-zoom-plus');
      const zoom = await page
        .locator('.rtc-zoom button:visible')
        .evaluateAll((items) => items.map((b) => b.getBoundingClientRect().toJSON()));
      assert.equal(zoom.length, 4);
      assert(zoom.every((b) => b.width >= 44 && b.height >= 44 && b.x >= 0 && b.right <= width + 1));
      assert.equal((await read()).mag, 1);
      await page.click('.rtc-zoom-plus');
      await idle();
      assert(Math.abs((await read()).mag - 1.5) < 0.01);
      await page.click('.rtc-zoom-reset');
      await idle();
      assert.equal((await read()).mag, 1);
      await page.click('.rtc-zoom-rotate');
      await idle();
      const rotated = await read();
      assert(rotated.quarter);
      if (height > width * 1.5) assert(rotated.mag > 1.4);
      await page.locator('.rtc-presenters button').nth(1).click();
      assert.equal(await page.locator('.rtc-featured').getAttribute('data-peer'), '1');
      assert.equal((await read()).quarter, false);
      await page.locator('.rtc-featured .rtc-focus').click();
      assert.equal(await page.locator('.rtc-featured,.rtc-zoom,.rtc-presenters').count(), 0);
    }
    await page.setViewportSize({ width: 393, height: 852 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await first.click();
    await page.locator('.rtc-zoom-plus').press('Enter');
    assert.equal((await read()).mag, 1.5);
    assert.equal(await video.evaluate((v) => v.getAnimations().length), 0);
    await page.keyboard.press('0');
    assert.equal((await read()).mag, 1);
    // Forward two pointers to the same viewport and pan until it clamps.
    // These are synthetic browser events, not a physical pinch.
    const pinch = await page.evaluate(() => {
      const tile = document.querySelector('.rtc-featured');
      const view = tile.querySelector('video');
      const box = tile.getBoundingClientRect(),
        y = box.top + box.height / 2;
      tile.setPointerCapture = () => {};
      const move = (type, id, x) =>
        view.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerType: 'touch',
            pointerId: id,
            clientX: x,
            clientY: y,
            isPrimary: id === 1,
            button: 0,
          })
        );
      move('pointerdown', 1, 145);
      move('pointerdown', 2, 225);
      move('pointermove', 1, 105);
      move('pointermove', 2, 265);
      const zoomed = new DOMMatrix(getComputedStyle(view).transform);
      move('pointerup', 2, 265);
      move('pointermove', 1, 800);
      move('pointerup', 1, 800);
      const panned = new DOMMatrix(getComputedStyle(view).transform);
      return [zoomed.a, panned.e, box.width];
    });
    assert(Math.abs(pinch[0] - 2) < 0.01);
    assert(Math.abs(pinch[1] - pinch[2] / 2) < 0.5);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(() => !document.querySelector('.rtc-stage').classList.contains('rtc-stack'));
    await page.click('.rtc-zoom-reset');
    const fit = await read();
    assert.equal(fit.mag, 1);
    assert.equal(fit.x, 0);
    assert.equal(fit.y, 0);
    await page.evaluate(() => window.cleanViewer());
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      'screen labels, touch targets, rotation, pinch, clamping, switching, keyboard and reduced motion passed'
    );
  } finally {
    await browser.close();
  }
}

(async () => {
  for (const engine of process.env.BROWSER
    ? [{ chromium, webkit, firefox }[process.env.BROWSER]]
    : [chromium, webkit, firefox])
    await inspect(engine);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
