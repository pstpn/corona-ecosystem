// Exercise presentation controls through the public room UI with the real
// CSS and controller. The document source is a local synthetic canvas.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit, firefox } = require('playwright');

async function checkCameraReveal(page) {
  // WebKit can submit real frames for a remote track before exposing its
  // dimensions. Test the fallback and changes to a stream's track in place.
  const lifecycle = await page.evaluate(() => {
    const tile = document.createElement('section');
    tile.className = 'rtc-tile';
    document.querySelector('.rtc').append(tile);
    const frames = [],
      cancelled = [];
    let track = { readyState: 'live', muted: false };
    const source = { getVideoTracks: () => [track] };
    const video = {
      srcObject: source,
      readyState: 4,
      videoWidth: 0,
      videoHeight: 0,
      requestVideoFrameCallback(fn) {
        frames.push(fn);
        return frames.length;
      },
      cancelVideoFrameCallback(id) {
        cancelled.push(id);
      },
    };
    const visible = () => tile.classList.contains('rtc-visible');
    const update = () => window.showCallVideo(tile, video);
    update();
    update();
    const pending = !visible() && frames.length === 1;
    track = { readyState: 'live', muted: false };
    update();
    frames[0]?.();
    const stale = visible();
    frames[1]?.();
    update();
    const shown = visible() && !tile.classList.contains('rtc-camera-pending');
    track.muted = true;
    update();
    const muted = visible();
    track.muted = false;
    update();
    video.srcObject = null;
    update();
    frames.at(-1)?.();
    const late = visible();
    tile.remove();
    return { pending, stale, shown, muted, late, count: frames.length, cancelled };
  });
  assert.deepEqual(lifecycle, {
    pending: true,
    stale: false,
    shown: true,
    muted: false,
    late: false,
    count: 3,
    cancelled: [1, 3],
  });
  const states = await page.evaluate(() => {
    const tile = document.createElement('section');
    tile.className = 'rtc-tile';
    tile.innerHTML = '<div class="rtc-portrait"><span>K</span></div><video muted playsinline></video>';
    document.querySelector('.rtc').append(tile);
    const portrait = tile.firstElementChild,
      player = tile.lastElementChild;
    const track = { readyState: 'live', muted: false };
    const source = { getVideoTracks: () => [track] };
    const frame = { srcObject: source, readyState: 0, videoWidth: 0, videoHeight: 0 };
    const read = () => ({
      present: tile.classList.contains('rtc-visible'),
      pending: tile.classList.contains('rtc-camera-pending'),
      alpha: Number(getComputedStyle(player).opacity),
      portrait:
        getComputedStyle(portrait).visibility === 'visible' && getComputedStyle(portrait).display !== 'none',
    });
    const update = () => {
      window.showCallVideo(tile, frame);
      return read();
    };
    const waiting = update();
    Object.assign(frame, { readyState: 2, videoWidth: 640, videoHeight: 360 });
    update();
    const effects = tile.getAnimations({ subtree: true });
    const phases = [0, 70, 149, 160].map((t) => {
      for (const effect of effects) {
        effect.pause();
        effect.currentTime = t;
      }
      return read();
    });
    for (const effect of effects) effect.finish();
    track.muted = true;
    const muted = update();
    track.muted = false;
    frame.srcObject = null;
    const late = update();
    frame.srcObject = source;
    track.readyState = 'ended';
    const ended = update();
    tile.remove();
    return { waiting, phases, muted, late, ended };
  });
  assert.deepEqual(states.waiting, { present: false, pending: true, alpha: 0, portrait: true });
  for (const s of states.phases) {
    assert(s.present && !s.pending);
    assert(s.portrait || s.alpha >= 0.99, JSON.stringify(states));
  }
  assert(!states.phases.at(-1).portrait && states.phases.at(-1).alpha === 1);
  for (const s of [states.muted, states.late, states.ended])
    assert.deepEqual(s, { present: false, pending: false, alpha: 0, portrait: true });
}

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
    await page.addStyleTag({ path: path.resolve('web/pearl.css') });
    await page.addStyleTag({ path: path.resolve('web/rtc.css') });
    for (const name of ['locale', 'call-layout', 'presentation'])
      await page.addScriptTag({ path: path.resolve('web/src/' + name + '.js') });
    await checkCameraReveal(page);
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
        window.watchPresentationShape(surface, vid);
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        if (i === 0)
          window.turnTestDocument = (portrait) => {
            canvas.width = portrait ? 720 : 1280;
            canvas.height = portrait ? 1280 : 720;
          };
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
      // The room sets this value as soon as the roster changes.
      faces.style.setProperty('--people', String(faces.childElementCount));
      window.cleanViewer = () => {
        viewer.close();
        timers.forEach(clearInterval);
        observer.disconnect();
        for (const el of screens.querySelectorAll('video')) el.srcObject.getTracks()[0].stop();
      };
    });
    // In a short split window the camera row can be narrower than two
    // neighbouring controls. Hit the actual icons, not just their boxes.
    for (const [width, height] of [
      [412, 500],
      [320, 412],
      [390, 455],
      [568, 320],
    ]) {
      await page.setViewportSize({ width, height });
      const buttons = await page.evaluate(async () => {
        const stage = document.querySelector('.rtc-stage');
        stage.style.flex = '0 0 62dvh';
        const cell = stage.querySelector('.rtc-faces .rtc-tile');
        cell.dataset.local = 'true';
        cell.classList.add('rtc-visible');
        cell.innerHTML =
          '<button class="rtc-focus"><svg width="23" height="23"></svg></button><button class="rtc-button" data-rtc="flip"><svg width="23" height="23"></svg></button>';
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        await frame();
        await frame();
        const hit = [...cell.querySelectorAll('button')].map((button) => {
          const icon = button.querySelector('svg').getBoundingClientRect();
          const target = document.elementFromPoint(icon.x + icon.width / 2, icon.y + icon.height / 2);
          const r = button.getBoundingClientRect();
          return [r.width, r.height, button.contains(target)];
        });
        const stacked = stage.classList.contains('rtc-stack');
        cell.removeAttribute('data-local');
        cell.classList.remove('rtc-visible');
        cell.replaceChildren();
        stage.style.flex = '';
        return { stacked, hit };
      });
      assert(
        !buttons.stacked && buttons.hit.every(([w, h, right]) => w >= 44 && h >= 44 && right),
        JSON.stringify({ width, height, buttons })
      );
    }
    await page.setViewportSize({ width: 320, height: 640 });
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
    // A phone sending a system capture hides its own screen to avoid
    // recursion. One remote document and all six camera seats remain.
    await page.evaluate(() => {
      document.querySelector('.rtc-stage').dataset.shares = '1';
      document.querySelector('.rtc-screens').lastElementChild.hidden = true;
    });
    for (const [width, height] of [
      [412, 839],
      [863, 360],
      [412, 839],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(
        () =>
          document.querySelector('.rtc-stage').classList.contains('rtc-stack') ===
          innerHeight > innerWidth * 1.12
      );
      const positions = await page.locator('.rtc-faces .rtc-tile').evaluateAll((nodes) =>
        nodes.map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        })
      );
      const portrait = height > width;
      assert.equal(positions.length, 6);
      assert.equal(new Set(positions.map((item) => item.y)).size, portrait ? 2 : 1);
      assert(
        positions.every(
          (r) => r.height >= (portrait ? 90 : 44) && r.width >= 44 && r.x >= 0 && r.y + r.height <= height + 1
        ),
        JSON.stringify(positions)
      );
      if (portrait) {
        const seat = page.locator('.rtc-faces .rtc-tile').first();
        const slide = page.locator('.rtc-screens .rtc-tile').first();
        assert((await slide.getAttribute('class')).includes('rtc-wide-screen'));
        const wide = (await seat.boundingBox()).height;
        assert(wide >= 135, 'camera grid can use the wide document letterbox');
        await page.evaluate(() => window.turnTestDocument(true));
        await page.waitForSelector('.rtc-screens .rtc-tile:first-child:not(.rtc-wide-screen)');
        const tall = (await seat.boundingBox()).height;
        assert(tall < wide && tall >= 90, JSON.stringify({ wide, tall }));
        await page.evaluate(() => window.turnTestDocument(false));
        await page.waitForSelector('.rtc-screens .rtc-tile:first-child.rtc-wide-screen');
      }
    }
    await page.evaluate(() => {
      document.querySelector('.rtc-stage').dataset.shares = '2';
      document.querySelector('.rtc-screens').lastElementChild.hidden = false;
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
            x: [...document.querySelectorAll('.rtc-zoom button')].map(
              (button) => button.getBoundingClientRect().x
            ),
          });
        } while (document.querySelector('.rtc-featured[data-zooming]'));
        return samples;
      });
      assert(progress.every((s) => Math.abs(s.actual - s.display) < 0.0051));
      assert(progress.every((s) => s.visible === s.display > 1));
      const shift = Math.max(
        ...progress.flatMap((s) => s.x.map((left, index) => Math.abs(left - zoom[index].x)))
      );
      assert(shift < 0.5, JSON.stringify({ width, height, shift }));
      if (process.env.TRACE_GEOMETRY) console.log(engine.name(), width, height, 'toolbar shift in px', shift);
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
      // The corners of the actual document, not the letterboxed player,
      // should stay inside the aperture on every frame of a 1× turn.
      const turn = await page.evaluate(async () => {
        const view = document.querySelector('.rtc-featured');
        const el = view.querySelector('video');
        const width = view.clientWidth;
        const height = view.clientHeight - 2 * view.querySelector('.rtc-zoom').offsetHeight;
        const fit = Math.min(width / el.videoWidth, height / el.videoHeight);
        const w = el.videoWidth * fit;
        const h = el.videoHeight * fit;
        const samples = [];
        view.querySelector('.rtc-zoom-rotate').click();
        do {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const m = new DOMMatrix(getComputedStyle(el).transform);
          const across = Math.abs(m.a * w) + Math.abs(m.c * h) + 2 * Math.abs(m.e);
          const down = Math.abs(m.b * w) + Math.abs(m.d * h) + 2 * Math.abs(m.f);
          samples.push(Math.max(across / width, down / height));
        } while (view.hasAttribute('data-zooming'));
        return samples;
      });
      assert(
        turn.every((ratio) => ratio >= 0.995 && ratio <= 1.005),
        JSON.stringify({ width, height, turn })
      );
      const rotated = await read();
      assert(rotated.quarter);
      const picture = await video.evaluate((el) => {
        const tile = el.closest('.rtc-tile'),
          host = el.closest('.rtc');
        const result = window.coronaPictureGeometry(tile, el);
        host.classList.add('rtc-system-pip');
        const style = getComputedStyle(el);
        const reserve = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        const bar = getComputedStyle(tile, '::before').display;
        const controls = tile.querySelector('.rtc-zoom').getClientRects().length;
        host.classList.remove('rtc-system-pip');
        return { ...result, reserve, bar, controls };
      });
      assert.equal(picture.width, 720);
      assert.equal(picture.height, 1280);
      assert.equal(picture.reserve, 0);
      assert.equal(picture.bar, 'none');
      assert.equal(picture.controls, 0);
      assert(picture.source.every((value) => value >= 0 && value <= 1));
      const [x0, y0, x1, y1] = picture.source;
      assert(x0 < x1 && y0 < y1);
      if (height > width * 1.5) assert(rotated.mag > 1.4);
      // Return to the smaller grid slot while the slide also turns back.
      // Measure the document corners rather than the black letterbox.
      const overflow = await page.evaluate(async () => {
        const stage = document.querySelector('.rtc-stage');
        const tile = stage.querySelector('.rtc-featured');
        const video = tile.querySelector('video');
        const port = tile.querySelector('.rtc-display-frame');
        const motion = window.callLayoutMotion(stage);
        motion.before('exit', tile);
        window.selectForTest(null);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const effects = tile.getAnimations({ subtree: true });
        for (const effect of effects) effect.pause();
        const scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
        const w = video.videoWidth * scale,
          h = video.videoHeight * scale;
        let spill = 0,
          tilted = false;
        for (let i = 0; i <= 60; i++) {
          for (const effect of effects) effect.currentTime = (effect.effect.getTiming().duration * i) / 60;
          const box = port.getBoundingClientRect(),
            screen = video.getBoundingClientRect();
          const style = getComputedStyle(video);
          const m = style.transform === 'none' ? new DOMMatrix() : new DOMMatrix(style.transform);
          const [sx, sy = sx] = style.scale === 'none' ? [1] : style.scale.split(' ').map(Number);
          if (Math.abs(m.a) > 0.1 && Math.abs(m.b) > 0.1) tilted = true;
          const width = ((Math.abs(m.a * w) + Math.abs(m.c * h)) * sx * box.width) / port.clientWidth;
          const height = ((Math.abs(m.b * w) + Math.abs(m.d * h)) * sy * box.height) / port.clientHeight;
          const dx = (screen.left + screen.right - box.left - box.right) / 2;
          const dy = (screen.top + screen.bottom - box.top - box.bottom) / 2;
          spill = Math.max(
            spill,
            Math.abs(dx) + (width - box.width) / 2,
            Math.abs(dy) + (height - box.height) / 2
          );
        }
        motion.destroy();
        window.selectForTest(tile);
        return { spill, tilted };
      });
      assert(overflow.tilted && overflow.spill < 2, JSON.stringify({ width, height, overflow }));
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
    for (let i = 0; i < 4; i++) await page.locator('.rtc-zoom-plus').press('Enter');
    assert.equal((await read()).mag, 5);
    assert(await page.locator('.rtc-zoom-reset:focus').count(), 'focus survives maximum zoom');
    await page.keyboard.press('0');
    assert.equal((await read()).mag, 1);
    await page.locator('.rtc-zoom-plus').press('Enter');
    await page.locator('.rtc-zoom-minus').press('Enter');
    assert(await page.locator('.rtc-zoom-reset:focus').count(), 'focus survives minimum zoom');
    await page.keyboard.press('+');
    assert.equal((await read()).mag, 1.5);
    await page.keyboard.press('0');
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
      const badgeCentre = () => {
        const box = first.querySelector('span').getBoundingClientRect();
        return box.top + box.height / 2;
      };
      const resting = badgeCentre();
      movement.before();
      stage.dataset.shares = '2';
      await frame();
      const sourceFrame = screen.closest('.rtc-display-frame');
      const opening = stage.getAnimations({ subtree: true });
      const entry = [];
      for (const ms of [0, 1000 / 30, 100, 320]) {
        for (const a of opening) {
          a.pause();
          a.currentTime = ms;
        }
        entry.push({
          top: first.getBoundingClientRect().top,
          centre: badgeCentre(),
          opacity: Number(getComputedStyle(sourceFrame).opacity),
        });
      }
      movement.before();
      stage.dataset.total = '3';
      movement.destroy();
      movement.before();
      stage.dataset.total = '6';
      await frame();
      return {
        whileHidden,
        resting,
        entry,
        start: old.top,
        end: end.top,
        positions,
        same: original === screen.srcObject && original.active,
        count: first.getAnimations({ subtree: true }).length,
      };
    });
    assert.equal(reflow.same, true);
    assert.equal(reflow.whileHidden, 0);
    const [closed, early, middle, open] = reflow.entry;
    assert(Math.abs(reflow.resting - closed.centre) < 1, JSON.stringify(reflow));
    assert(
      reflow.entry.slice(1).every((f, i) => f.centre > reflow.entry[i].centre),
      'the portrait must not reverse when its caption appears'
    );
    const distanceToStrip = open.top - closed.top;
    const firstStep = early.top - closed.top;
    assert(
      distanceToStrip > 100 && firstStep > 0 && firstStep < distanceToStrip / 5,
      JSON.stringify(reflow.entry)
    );
    assert(middle.top > early.top && middle.top < open.top);
    assert(
      early.opacity < 0.05 && middle.opacity > 0.15 && open.opacity > 0.99,
      'small opening frames should stay dark until the page can be read ' + JSON.stringify(reflow.entry)
    );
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
      const currentPage = () => {
        const el = first.querySelector('video');
        const box = el.getBoundingClientRect();
        const rails = 2 * (first.querySelector('.rtc-zoom')?.offsetHeight || 0);
        const available = box.height * (1 - rails / el.clientHeight);
        return [
          (box.left + box.right) / 2,
          (box.top + box.bottom) / 2,
          Math.min(box.width, (available * el.videoWidth) / el.videoHeight),
        ];
      };
      select(null, first);
      await frame();
      mid();
      const shaded = second.getBoundingClientRect();
      const initial = Number(getComputedStyle(second).opacity);
      const inert = second.inert;
      const partial = currentPage();
      // Reverse before the expand animation finishes and switch presenters
      // twice before the browser can paint the next frame.
      select(first, null);
      await frame();
      for (const effect of stage.getAnimations({ subtree: true })) {
        effect.pause();
        effect.currentTime = 0;
      }
      const reversed = currentPage().map((n, i) => n - partial[i]);
      mid();
      select(null, second);
      select(second, first);
      select(first, second);
      await frame();
      const onlySecond = second.classList.contains('rtc-featured') && first.inert && !second.inert;
      motion.stop();
      // Controls switch immediately. During the slide both live documents
      // meet at one edge. The active underline travels with that edge.
      select(second, first);
      await frame();
      mid();
      const oldPage = second.querySelector('video');
      const freshPage = first.querySelector('video');
      const moving =
        Number(getComputedStyle(oldPage).opacity) === 1 &&
        second.inert &&
        oldPage.srcObject === track &&
        getComputedStyle(second).pointerEvents === 'none' &&
        getComputedStyle(second).clipPath !== 'none';
      const mark = first.querySelector('.rtc-presenters [aria-pressed=true] .rtc-presenter-mark');
      const center = (el) => {
        const box = el.getBoundingClientRect();
        return box.left + box.width / 2;
      };
      const [to, from] = [...first.querySelectorAll('.rtc-presenters button')].map(center);
      const full = first.getBoundingClientRect();
      let edgeError = 0,
        markError = 0,
        hidden = false;
      for (let i = 0; i < 20; i++) {
        for (const a of stage.getAnimations({ subtree: true }))
          a.currentTime = (i * a.effect.getTiming().duration) / 20;
        const leaving = second.getBoundingClientRect();
        const incoming = freshPage.getBoundingClientRect();
        const portion = (leaving.left - full.left) / full.width;
        edgeError = Math.max(edgeError, Math.abs(leaving.left - incoming.right));
        markError = Math.max(markError, Math.abs(center(mark) - (from + (to - from) * portion)));
        if ([oldPage, freshPage, second, mark].some((el) => Number(getComputedStyle(el).opacity) < 0.99))
          hidden = true;
      }
      const travelled = second.getBoundingClientRect().left - full.left > full.width * 0.9;
      mid();
      const seam = oldPage.getBoundingClientRect().left;
      const pointerX = center(mark);
      select(first, second);
      await frame();
      for (const effect of stage.getAnimations({ subtree: true })) {
        effect.pause();
        effect.currentTime = 0;
      }
      const reversalError = Math.max(
        Math.abs(oldPage.getBoundingClientRect().left - seam),
        Math.abs(center(second.querySelector('.rtc-presenter-mark')) - pointerX)
      );
      motion.stop();
      const stopped = second.getAnimations({ subtree: true }).length === 0;
      second.querySelector('.rtc-zoom-plus').click();
      second.querySelector('.rtc-zoom-rotate').click();
      await frame();
      const zoomButtons = second.querySelector('.rtc-zoom');
      const titles = second.querySelector('.rtc-presenters');
      select(second, null);
      await frame();
      mid();
      const neighbourHidden = Number(getComputedStyle(first).opacity) === 0;
      const footerHidden = Number(getComputedStyle(second.querySelector('.rtc-label')).opacity) === 0;
      const neighbourMotion = first
        .getAnimations()
        .find((a) => a.effect.getKeyframes().some((k) => k.opacity !== undefined));
      if (neighbourMotion) neighbourMotion.currentTime = 134;
      const clearDuringTurn = Number(getComputedStyle(first).opacity) === 0;
      if (neighbourMotion) neighbourMotion.currentTime = neighbourMotion.effect.getTiming().duration * 0.9;
      const neighbourReady = Number(getComputedStyle(first).opacity) > 0.75;
      const exiting = stage.querySelector('.rtc-exiting-controls');
      const chromeFade =
        !!exiting &&
        exiting.inert &&
        exiting.contains(zoomButtons) &&
        exiting.contains(titles) &&
        Array.from(titles.children).every((choice) => choice.onclick === null) &&
        !exiting.querySelector('video,img,canvas') &&
        getComputedStyle(exiting).pointerEvents === 'none' &&
        [titles, zoomButtons].every((control) => {
          const opacity = Number(getComputedStyle(control).opacity);
          const strip = getComputedStyle(control.parentElement);
          return (
            opacity > 0 &&
            opacity < 1 &&
            Number(strip.opacity) === 1 &&
            strip.backgroundColor === 'rgb(23, 29, 40)'
          );
        });
      const noFlash = [52, 76, 108].every((ms) => {
        for (const animation of exiting.getAnimations({ subtree: true })) {
          animation.pause();
          animation.currentTime = ms;
        }
        return [titles, zoomButtons].every((el) => Number(getComputedStyle(el).opacity) < 0.001);
      });
      const height = second.getBoundingClientRect().height;
      motion.stop();
      const reset =
        !exiting?.isConnected &&
        second.querySelector('video').style.transform === '' &&
        !second.hasAttribute('data-zooming');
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
      const noImageCopies = !stage.querySelector('img,canvas,:scope > video');
      const finalPosition = second.getBoundingClientRect();
      const effect = second.querySelector('.rtc-display-frame').getAnimations()[0];
      const softReturn = !!effect && effect.effect.getTiming().duration < 250;
      const independent =
        media.srcObject === track && track.active && removed.srcObject === null && !old.active;
      motion.destroy();
      await frame();
      return {
        initial,
        inert,
        onlySecond,
        reversed,
        moving,
        hidden,
        edgeError,
        markError,
        travelled,
        reversalError,
        neighbourHidden,
        clearDuringTurn,
        footerHidden,
        neighbourReady,
        chromeFade,
        noFlash,
        stopped,
        reset,
        independent,
        remaining,
        noImageCopies,
        softReturn,
        steadyTop: Math.abs(second.getBoundingClientRect().top - finalPosition.top),
        geometry: [
          before.x - shaded.x,
          before.y - shaded.y,
          before.width - shaded.width,
          before.height - shaded.height,
        ],
        height,
        animations: stage.getAnimations({ subtree: true }).length,
        stale: stage.querySelectorAll('.rtc-zoom,.rtc-presenters,[inert],[data-zooming],:scope > video')
          .length,
      };
    });
    assert(transition.initial > 0 && transition.initial < 1, JSON.stringify(transition));
    assert(transition.inert && transition.onlySecond);
    assert(
      transition.reversed.every((v) => Math.abs(v) < 2),
      JSON.stringify(transition.reversed)
    );
    assert(
      transition.moving && transition.travelled && transition.stopped && !transition.hidden,
      JSON.stringify(transition)
    );
    assert(transition.edgeError < 1.5 && transition.markError < 2, JSON.stringify(transition));
    assert(transition.reversalError < 2, JSON.stringify(transition));
    assert(transition.footerHidden, 'wait for the turning page to clear the row of cameras');
    assert(transition.clearDuringTurn, 'do not reveal a clipped page halfway through a turn');
    assert(
      transition.neighbourHidden && transition.neighbourReady,
      'show the other document after the title fits'
    );
    assert(
      transition.geometry.every((value) => Math.abs(value) < 1.5),
      JSON.stringify(transition)
    );
    assert(
      transition.height > 1 && transition.reset && transition.chromeFade && transition.noFlash,
      JSON.stringify(transition)
    );
    assert(
      transition.independent && transition.noImageCopies && transition.softReturn,
      JSON.stringify(transition)
    );
    assert(transition.steadyTop < 1, JSON.stringify(transition));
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
        // A presenter can stop during the same frame the viewer expands.
        // Never animate the departed tile or delay clearing the old source.
        stage.dataset.shares = '2';
        motion.before('enter', tile);
        window.selectForTest(tile);
        motion.before();
        player.srcObject = null;
        tile.remove();
        stage.dataset.shares = '1';
        motion.before('exit', tile);
        window.selectForTest(null);
        await frame();
        const restored = !screen.inert && !stage.querySelector('.rtc-featured,:scope > video');
        const animated = screen.querySelector('.rtc-display-frame').getAnimations().length === 1;
        if (finish === 'abort') motion.destroy();
        if (finish === 'collapse') motion.collapse(true);
        if (finish === 'visibility') document.dispatchEvent(new Event('visibilitychange'));
        if (finish === 'timeout') await new Promise((resolve) => setTimeout(resolve, 240));
        results.push({
          finish,
          restored,
          animated,
          clear: screen.getAnimations({ subtree: true }).length === 0,
          removed: !player.isConnected && player.srcObject === null,
          original: source.active && screen.querySelector('video').srcObject === source,
        });
        motion.destroy();
      }
      return results;
    });
    for (const result of cleanup) {
      assert(result.restored && result.animated && result.clear, JSON.stringify(result));
      assert(result.removed && result.original, JSON.stringify(result));
    }
    const keyboardReturn = await page.evaluate(() => {
      const stage = document.querySelector('.rtc-stage');
      const only = stage.querySelector('.rtc-casting');
      const other = only.cloneNode(true);
      other.dataset.peer = 'another-presenter';
      other.dataset.title = 'Ника';
      only.after(other);
      stage.dataset.shares = '2';
      window.selectForTest(only);
      only.querySelector('.rtc-presenters button').focus();
      other.remove();
      stage.dataset.shares = '1';
      window.selectForTest(only);
      const ready = document.activeElement === only.querySelector('.rtc-focus');
      window.selectForTest(null);
      return ready;
    });
    assert(keyboardReturn, 'focus stays in the room when only one presenter remains');
    await page.evaluate(() => window.cleanViewer());
    await page.setViewportSize({ width: 393, height: 852 });
    const continuity = await page.evaluate(async () => {
      // Three participants become two in one roster update. Both
      // presentations and the remaining person's camera stop together.
      const stage = document.querySelector('.rtc-stage');
      stage.classList.add('rtc-stack');
      stage.dataset.shares = '2';
      stage.dataset.total = '3';
      stage.innerHTML = '<div class="rtc-screens"></div><div class="rtc-faces" style="--people:3"></div>';
      const seats = stage.querySelector('.rtc-faces'),
        screens = stage.querySelector('.rtc-screens');
      const cell = (grid, style) => {
        const view = document.createElement('section');
        view.className = 'rtc-tile ' + style;
        view.innerHTML = '<div class="rtc-portrait"><span>N</span></div><video muted></video>';
        grid.append(view);
        return view;
      };
      for (let i = 0; i < 2; i++) cell(screens, 'rtc-casting rtc-visible');
      const self = cell(seats, '');
      self.dataset.local = 'true';
      const survivor = cell(seats, 'rtc-visible');
      survivor.dataset.local = 'false';
      const leaving = cell(seats, 'rtc-visible');
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const centre = (node) => {
        const rect = node.getBoundingClientRect();
        return [rect.left + rect.width / 2, rect.top + rect.height / 2];
      };
      await frame();
      const from = centre(survivor);
      const oldSize = survivor.getBoundingClientRect();
      const cameraSize = Math.min(oldSize.width, oldSize.height);
      const movement = window.callLayoutMotion(stage);
      movement.before();
      screens.replaceChildren();
      survivor.classList.remove('rtc-visible');
      leaving.remove();
      stage.dataset.shares = '0';
      stage.dataset.total = '2';
      await frame();
      const badge = survivor.querySelector('.rtc-portrait span');
      const effects = stage.getAnimations({ subtree: true });
      const positions = [];
      const widths = [];
      const glow = [];
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        for (const a of effects) {
          a.pause();
          a.currentTime = t * a.effect.getTiming().duration;
        }
        positions.push(centre(badge));
        glow.push(centre(badge.parentElement));
        widths.push(badge.getBoundingClientRect().width);
      }
      movement.destroy();
      const to = centre(badge);
      return {
        from,
        positions,
        glow,
        cameraSize,
        widths,
        to,
        stillVisible: stage.querySelectorAll('.rtc-visible,:scope > video').length,
      };
    });
    const { from, positions, to } = continuity;
    const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    assert.equal(continuity.stillVisible, 0);
    assert(
      positions.every((p, i) => distance(p, continuity.glow[i]) < 1),
      JSON.stringify(continuity)
    );
    const openingSize = continuity.widths[0] / continuity.cameraSize;
    assert(openingSize > 0.5 && openingSize < 0.7, JSON.stringify(continuity));
    assert(continuity.widths.slice(1).every((width, i) => width >= continuity.widths[i] - 0.01));
    assert(distance(from, to) > 80, JSON.stringify(continuity));
    assert(
      distance(positions[0], from) < 1 && distance(positions.at(-1), to) < 1,
      JSON.stringify(continuity)
    );
    assert(
      positions.slice(1).every((p, i) => distance(p, to) < distance(positions[i], to)),
      JSON.stringify(continuity)
    );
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
