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
      window.selectForTest = select;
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
          '<div class="rtc-display-frame"><video autoplay playsinline muted></video></div><div class="rtc-label"><b>' +
          name +
          '</b></div><button class="rtc-focus"><svg width="18" height="18"></svg></button>';
        const vid = surface.querySelector('video');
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
        for (const el of screens.querySelectorAll('video')) el.srcObject.getTracks()[0].stop();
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
    const idle = () => page.waitForFunction(() => !document.querySelector('.rtc-featured[data-zooming]'));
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
      const progress = await page.evaluate(async () => {
        const view = document.querySelector('.rtc-featured video');
        const plus = document.querySelector('.rtc-zoom-plus');
        const label = document.querySelector('.rtc-zoom-reset');
        const map = document.querySelector('.rtc-viewport-map');
        const samples = [];
        plus.click();
        do {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const matrix = new DOMMatrix(getComputedStyle(view).transform);
          const display = Number(label.textContent.replace('×', '').replace(',', '.'));
          samples.push({
            display,
            actual: matrix.a,
            visible: !map.hidden,
            x: plus.getBoundingClientRect().x,
          });
        } while (document.querySelector('.rtc-featured[data-zooming]'));
        return samples;
      });
      assert(progress.every((s) => Math.abs(s.actual - s.display) < 0.0051));
      assert(progress.every((s) => s.visible === s.display > 1));
      assert(progress.every((s) => Math.abs(s.x - zoom[2].x) < 0.5));
      assert(Math.abs((await read()).mag - 1.5) < 0.01);
      await page.click('.rtc-zoom-plus');
      await idle();
      const magnified = await read();
      assert(Math.abs(magnified.mag - 2.25) < 0.01);
      if (height > width) {
        const edge = await video.evaluate(
          (v) => v.getBoundingClientRect().left - v.closest('.rtc-tile').getBoundingClientRect().left
        );
        assert(Math.abs(edge) < 1, 'keep column one in view on the second zoom');
      }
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
    await page.locator('.rtc-featured .rtc-focus').click();
    assert.equal(await page.locator('.rtc-faces .rtc-tile[inert]').count(), 0);
    // Inspect the same reflow in a paused timeline. No test depends on
    // running at 60 Hz. A real track must survive grid and focus changes.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addScriptTag({ path: path.resolve('web/src/call-layout.js') });
    const reflow = await page.evaluate(async () => {
      const stage = document.querySelector('.rtc-stage');
      const faces = stage.querySelector('.rtc-faces');
      const screen = stage.querySelector('.rtc-casting video');
      const original = screen.srcObject;
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const first = faces.firstElementChild;
      for (const seat of faces.children) {
        seat.innerHTML =
          '<div class="rtc-portrait"><span>C</span></div><video muted></video><div class="rtc-label"><b>Person</b></div>';
        seat.querySelector('video').muted = true;
      }
      await frame();
      const movement = window.callLayoutMotion(stage);
      const old = first.getBoundingClientRect();
      movement.before();
      stage.dataset.shares = '0';
      await frame();
      const animations = stage
        .getAnimations({ subtree: true })
        .filter((a) => a.effect.getTiming().duration > 0);
      const positions = [];
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        for (const a of animations) {
          a.pause();
          a.currentTime = fraction * a.effect.getTiming().duration;
        }
        const rect = first.getBoundingClientRect();
        const avatar = first.querySelector('span').getBoundingClientRect();
        positions.push({ top: rect.top, shape: avatar.width / avatar.height });
      }
      movement.stop();
      const end = first.getBoundingClientRect();
      movement.collapse(true);
      movement.before();
      stage.dataset.shares = '2';
      await frame();
      const whileHidden = first.getAnimations({ subtree: true }).length;
      movement.collapse(false);
      stage.dataset.shares = '0';
      movement.before();
      stage.dataset.shares = '2';
      await frame();
      movement.before();
      stage.dataset.total = '3';
      movement.destroy();
      movement.before();
      stage.dataset.total = '6';
      await frame();
      return {
        whileHidden,
        start: old.top,
        end: end.top,
        positions,
        same: original === screen.srcObject && original.active,
        count: first.getAnimations({ subtree: true }).length,
      };
    });
    assert.equal(reflow.same, true);
    assert.equal(reflow.whileHidden, 0);
    assert.equal(reflow.count, 0);
    assert(Math.abs(reflow.positions[0].top - reflow.start) < 1, JSON.stringify(reflow));
    assert(Math.abs(reflow.positions.at(-1).top - reflow.end) < 1);
    assert(reflow.positions[1].top > reflow.end && reflow.positions[1].top < reflow.start);
    for (const pos of reflow.positions) assert(Math.abs(1 - pos.shape) < 0.025, JSON.stringify(reflow));
    const transition = await page.evaluate(async () => {
      const stage = document.querySelector('.rtc-stage');
      const screens = [...stage.querySelectorAll('.rtc-screens .rtc-tile')];
      const first = screens[0],
        second = screens[1];
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const motion = window.callLayoutMotion(stage);
      const select = (previous, next) => {
        motion.before(previous && next ? 'switch' : next ? 'enter' : 'exit', next || previous);
        window.selectForTest(next);
      };
      const mid = () => {
        for (const a of stage.getAnimations({ subtree: true })) {
          a.pause();
          a.currentTime = 0.35 * a.effect.getTiming().duration;
        }
      };
      const track = second.querySelector('video').srcObject;
      const before = second.getBoundingClientRect();
      select(null, first);
      await frame();
      mid();
      const shaded = second.getBoundingClientRect();
      const initial = Number(getComputedStyle(second).opacity);
      const inert = second.inert;
      // Reverse before the expand animation finishes and switch presenters
      // twice before the browser can paint the next frame.
      select(first, null);
      await frame();
      mid();
      select(null, second);
      select(second, first);
      select(first, second);
      await frame();
      const onlySecond = second.classList.contains('rtc-featured') && first.inert && !second.inert;
      motion.stop();
      second.querySelector('.rtc-zoom-plus').click();
      second.querySelector('.rtc-zoom-rotate').click();
      await frame();
      select(second, null);
      await frame();
      mid();
      const height = second.getBoundingClientRect().height;
      motion.stop();
      const reset =
        second.querySelector('video').style.transform === '' && !second.hasAttribute('data-zooming');
      // Stop an expanded share while its zoom is unfinished. The source
      // is disposed before the remaining video or its controls are drawn.
      select(null, first);
      await frame();
      for (const effect of stage.getAnimations({ subtree: true })) effect.finish();
      await frame();
      first.querySelector('.rtc-zoom-plus').click();
      motion.before();
      const removed = first.querySelector('video');
      const old = removed.srcObject;
      old.getTracks().forEach((t) => t.stop());
      removed.srcObject = null;
      first.remove();
      stage.dataset.shares = '1';
      select(first, null);
      await frame();
      const remaining = stage.querySelectorAll('video[src],.rtc-casting video').length;
      const media = second.querySelector('video');
      const noImageCopies = !stage.querySelector('img,canvas,.rtc-fading-seat');
      const independent =
        media.srcObject === track && track.active && removed.srcObject === null && !old.active;
      motion.destroy();
      await frame();
      return {
        initial,
        inert,
        onlySecond,
        reset,
        independent,
        remaining,
        noImageCopies,
        geometry: [
          before.x - shaded.x,
          before.y - shaded.y,
          before.width - shaded.width,
          before.height - shaded.height,
        ],
        height,
        animations: stage.getAnimations({ subtree: true }).length,
        stale: stage.querySelectorAll('.rtc-zoom,.rtc-presenters,[inert],[data-zooming],.rtc-fading-seat')
          .length,
      };
    });
    assert(transition.initial > 0 && transition.initial < 1, JSON.stringify(transition));
    assert(transition.inert && transition.onlySecond);
    assert(
      transition.geometry.every((value) => Math.abs(value) < 1.5),
      JSON.stringify(transition)
    );
    assert(transition.height > 1 && transition.reset);
    assert(transition.independent && transition.noImageCopies);
    assert.equal(transition.remaining, 1);
    assert.equal(transition.animations, 0);
    assert.equal(transition.stale, 0);
    const cleanup = await page.evaluate(async () => {
      const stage = document.querySelector('.rtc-stage');
      const screen = stage.querySelector('.rtc-casting');
      const source = screen.querySelector('video').srcObject;
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const results = [];
      for (const finish of ['abort', 'collapse', 'visibility', 'timeout']) {
        const motion = window.callLayoutMotion(stage);
        const tile = screen.cloneNode(true);
        const player = tile.querySelector('video');
        player.srcObject = source;
        player.muted = true;
        screen.after(tile);
        await player.play();
        await frame();
        motion.before();
        tile.dataset.local = 'true';
        const local = motion.dismissScreen(tile, player);
        tile.dataset.local = 'false';
        tile.inert = true;
        const background = motion.dismissScreen(tile, player);
        tile.inert = false;
        const faded = motion.dismissScreen(tile, player);
        tile.remove();
        const paused =
          player.paused &&
          player.muted &&
          !player.autoplay &&
          player.getAttribute('aria-hidden') === 'true' &&
          getComputedStyle(player).pointerEvents === 'none';
        if (finish === 'abort') motion.destroy();
        if (finish === 'collapse') motion.collapse(true);
        if (finish === 'visibility') document.dispatchEvent(new Event('visibilitychange'));
        if (finish === 'timeout') await new Promise((resolve) => setTimeout(resolve, 240));
        results.push({
          finish,
          local,
          background,
          faded,
          paused,
          removed: !player.isConnected && player.srcObject === null,
          original: source.active && screen.querySelector('video').srcObject === source,
        });
        motion.destroy();
      }
      return results;
    });
    for (const result of cleanup) {
      assert(!result.local && !result.background && result.faded && result.paused, JSON.stringify(result));
      assert(result.removed && result.original, JSON.stringify(result));
    }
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
