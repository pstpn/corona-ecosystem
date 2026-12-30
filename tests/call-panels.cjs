// Validate real call panels with a local, listen-only participant. Touch
// sequences are synthetic so that loss of pointer capture is reproducible.
const assert = require('node:assert/strict');
const { chromium, webkit, firefox } = require('playwright');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');

// Sample the rendered frame just before and after each navigation. Stepping
// the clock makes reversals deterministic on both fast and slow runners.
async function checkPages(page) {
  const traces = await page.evaluate(async () => {
    const room = document.querySelector('.rtc');
    const panel = room.querySelector('.rtc-ballot');
    const heading = panel.querySelector('header');
    const stage = room.querySelector('.rtc-stage');
    const shade = room.querySelector('.rtc-shade');
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const read = () => {
      const r = panel.getBoundingClientRect();
      const h = heading.getBoundingClientRect();
      const y = panel.querySelector('.ballot-body').getBoundingClientRect().y;
      return {
        top: r.top,
        visible: Math.min(r.bottom, innerHeight) - Math.max(r.top, 0),
        opacity: Number(getComputedStyle(panel).opacity),
        transform: getComputedStyle(panel).transform,
        shade: Number(getComputedStyle(shade).opacity),
        gap: y - h.bottom,
        grip: h.top - r.top,
        stage: stage.getBoundingClientRect().height,
        panels: room.querySelectorAll('.rtc-dialog:not([hidden])').length,
        same: room.querySelector('.rtc-dialog:not([hidden])') === panel,
      };
    };
    const traces = [];
    for (const fraction of [0.3, 0.7, 1]) {
      for (const key of ['movie', 'back', 'movie', 'stream', 'back', 'back']) {
        const samples = [read()];
        panel.querySelector('[data-watch="' + key + '"]').click();
        samples.push(read());
        await frame();
        const all = panel.getAnimations({ subtree: true });
        for (const animation of all) animation.pause();
        for (let i = 0; i <= 8; i++) {
          for (const animation of all)
            animation.currentTime = (i / 8) * fraction * animation.effect.getTiming().duration;
          samples.push(read());
        }
        traces.push({ key, fraction, samples });
      }
      for (const animation of panel.getAnimations({ subtree: true })) animation.finish();
      await frame();
    }
    return traces;
  });
  const first = traces[0].samples[0];
  for (const { key, fraction, samples } of traces) {
    const where = key + ' @ ' + fraction;
    const start = samples[0].top;
    const delta = samples.at(-1).top - start;
    assert(Math.abs(start - samples[1].top) < 1, 'no target flash on ' + where);
    assert(Math.abs(delta) > 1, 'the sheet must resize on ' + where);
    for (const [i, sample] of samples.entries()) {
      assert(sample.same && sample.panels === 1 && sample.visible > 100, 'single visible sheet on ' + where);
      assert.equal(sample.stage, first.stage, 'the call scene stays mounted on ' + where);
      assert.equal(sample.shade, 1, 'the backdrop stays steady on ' + where);
      assert.equal(sample.opacity, 1);
      assert.equal(sample.transform, first.transform);
      assert(
        Math.abs(sample.gap - first.gap) < 1 && Math.abs(sample.grip) < 1,
        'attached header on ' + where
      );
      if (i) assert(Math.sign(delta) * (sample.top - samples[i - 1].top) >= -0.5, 'no jump on ' + where);
    }
  }
  await page.waitForSelector('[data-watch=movie]:focus');
  assert.equal(await page.locator('[data-ballot=open]').getAttribute('aria-expanded'), 'true');
}

async function checkExit(page) {
  await page.evaluate(async () => {
    const sheet = document.querySelector('.rtc-details');
    const shade = document.querySelector('.rtc-shade');
    const opener = document.querySelector('[data-rtc=settings]');
    const close = sheet.querySelector('[data-rtc=dismiss]');
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const box = () => sheet.getBoundingClientRect();
    const shadeAlpha = () => Number(getComputedStyle(shade).opacity);
    const step = (fraction) => {
      for (const element of [sheet, shade]) {
        const [animation] = element.getAnimations();
        if (!animation) throw Error('A moving sheet and backdrop are required');
        animation.pause();
        animation.currentTime = animation.effect.getTiming().duration * fraction;
      }
    };
    const continuous = (run) => {
      const top = box().top;
      const opacity = shadeAlpha();
      run();
      if (Math.abs(box().top - top) > 1 || Math.abs(shadeAlpha() - opacity) > 0.02)
        throw Error('The rendered sheet or shade jumped on reversal');
    };
    opener.click();
    for (const fraction of [0.3, 0.7]) {
      step(fraction);
      continuous(() => close.click());
      step(fraction);
      const at = opener.getBoundingClientRect();
      const exposed = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
      if (!opener.contains(exposed)) throw Error('The closing shade blocks the trigger');
      continuous(() => opener.click());
    }
    for (const element of [sheet, shade]) for (const animation of element.getAnimations()) animation.finish();
    await frame();
    // Interrupt a dismiss from a nested page, without activating anything
    // under the moving header or dropping its navigation history.
    sheet.querySelector('[data-pane=processing]').click();
    await frame();
    for (const animation of sheet.getAnimations({ subtree: true })) animation.finish();
    await frame();
    const header = sheet.querySelector('header');
    close.click();
    step(0.12);
    const x = box().x + box().width / 2;
    const y = box().top + 10;
    const target = document.elementFromPoint(x, y);
    if (target !== shade) throw Error('The departing sheet must guard the call controls');
    const capture = header.setPointerCapture;
    header.setPointerCapture = () => {};
    const send = (to, type, dy) =>
      to.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 31,
          isPrimary: true,
          pointerType: 'touch',
          clientX: x,
          clientY: y + dy,
        })
      );
    try {
      continuous(() => send(target, 'pointerdown', 0));
      await frame();
      await frame();
      if (sheet.hidden || Math.abs(box().top + 10 - y) > 1) throw Error('Could not catch the sheet');
      send(header, 'pointermove', -16);
      if (Math.abs(box().top + 10 - y + 16) > 1) throw Error('Lost 1:1 motion on regrab');
      send(header, 'pointerup', -16);
    } finally {
      header.setPointerCapture = capture;
    }
  });
  await page.waitForSelector('[data-section=processing]:visible');
  await page.tap('[data-pane=audio]');
  await page.waitForSelector('[data-pane=processing]:focus');
  await page.tap('[data-rtc=dismiss]');
}

// Emulate hot-plug without requesting microphone or camera permissions.
// Use a fixed set of descriptive names, including two with the same prefix.
async function checkDevices(page) {
  const shot = async (id) => {
    if (process.env.QA) await page.screenshot({ path: path.join(process.env.QA, 'devices-' + id + '.png') });
  };
  await page.evaluate(() => {
    const devices = [
      ['audioinput', 'studio', 'Студийный микрофон'],
      ['audioinput', 'headset', 'Гарнитура'],
      ['audiooutput', 'headset', 'Наушники с пространственным звуком'],
      ['videoinput', 'left', 'Видеокамера конференц-зала на втором этаже — слева'],
      ['videoinput', 'right', 'Видеокамера конференц-зала на втором этаже — справа'],
    ].map(([kind, deviceId, label]) => ({ kind, deviceId, label }));
    const media = navigator.mediaDevices;
    window.panelDevices = devices;
    window.captureAttempts = [];
    media.enumerateDevices = async () => window.panelDevices;
    media.getUserMedia = async (constraints) => {
      window.captureAttempts.push(constraints);
      throw new DOMException('Denied', 'NotAllowedError');
    };
    if (!HTMLMediaElement.prototype.setSinkId) HTMLMediaElement.prototype.setSinkId = async () => {};
  });
  const panel = page.locator('.rtc-details');
  const device = (name) => panel.locator('[data-device="' + name + '"]');
  const tip = panel.locator('.rtc-output-note');
  const choose = async (key, text) => {
    await device(key).tap();
    const item = panel.locator('.rtc-option').filter({ hasText: text });
    await item.tap();
    await page.waitForSelector('[data-device="' + key + '"]:focus');
    assert((await device(key).textContent()).includes(text));
  };
  await page.tap('[data-rtc=settings]');
  await page.waitForSelector('[data-device=video]:enabled');
  assert(await tip.isHidden(), 'no unplug warning until there is an affected route');
  await choose('video', 'справа');
  await choose('audio', 'Студийный');
  await choose('output', 'Наушники');
  assert(await tip.isVisible());
  await shot('selected');
  assert.equal(await page.locator('[data-rtc=mic]').getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('[data-rtc=camera]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(await page.evaluate(() => window.captureAttempts), []);
  for (const [width, height, size] of [
    [320, 568, 16],
    [320, 568, 32],
    [852, 393, 24],
    [768, 1024, 16],
    [1440, 900, 16],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size + 'px';
    }, size);
    await page.waitForFunction(() => {
      const room = document.querySelector('.rtc');
      return (
        room.classList.contains('rtc-sheet-phone') === (room.clientWidth <= 620 && room.clientHeight > 485)
      );
    });
    await panel.evaluate((el) => {
      el.scrollTop = 0;
    });
    await shot(width + '-' + size);
    const check = await panel.evaluate((sheet) => {
      const list = [...sheet.querySelectorAll('[data-section=audio] .rtc-row')];
      const header = sheet.querySelector('header');
      const violations = [];
      for (const row of list) {
        row.scrollIntoView({ block: 'center' });
        const r = row.getBoundingClientRect();
        const y = Math.max(header.getBoundingClientRect().bottom + 1, r.y + r.height / 2);
        if (
          row.scrollWidth > row.clientWidth + 1 ||
          r.width < 48 ||
          r.height < 48 ||
          !row.contains(document.elementFromPoint(r.left + r.width / 2, y))
        )
          violations.push(row.innerText);
      }
      return { overflow: sheet.scrollWidth - sheet.clientWidth, violations };
    });
    assert.deepEqual(check, { overflow: 0, violations: [] }, width + '×' + height + ' at ' + size);
  }
  await page.setViewportSize({ width: 393, height: 852 });
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await device('video').tap();
  await panel.locator('.rtc-option[aria-pressed=true]:focus').waitFor();
  await page.evaluate(() => {
    window.panelDevices.reverse();
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  });
  await panel.locator('.rtc-option:nth-child(2):focus').filter({ hasText: 'справа' }).waitFor();
  await page.evaluate(() => {
    window.panelDevices = window.panelDevices.filter((d) => !['right', 'headset'].includes(d.deviceId));
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  });
  const offline = panel.locator('.rtc-option[aria-pressed=true]:disabled');
  await offline.waitFor();
  assert((await offline.textContent()).includes('справа'));
  assert.equal(await offline.locator('svg').count(), 0, 'disconnected devices must not appear active');
  await page.waitForSelector('.rtc-back:focus');
  await shot('disconnected');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-device=video][data-disconnected]:focus');
  assert.equal(await panel.locator('.rtc-device[data-disconnected]').count(), 2);
  await shot('replace');
  await choose('video', 'слева');
  await device('output').tap();
  await panel.locator('.rtc-option:enabled').tap();
  await page.waitForSelector('[data-device=output]:disabled');
  assert(await tip.isHidden());
  assert.deepEqual(await page.evaluate(() => window.captureAttempts), []);
  await page.tap('[data-rtc=dismiss]');
  await page.tap('[data-rtc=camera]');
  await page.waitForSelector('.rtc-notice:visible');
  const attempts = await page.evaluate(() => window.captureAttempts);
  assert.equal(attempts.length, 1, 'never retry a declined permission');
  assert.equal(attempts[0].video.deviceId.exact, 'left');
  assert.equal(await page.locator('[data-rtc=camera]').getAttribute('aria-pressed'), 'false');
}

async function inspect(engine) {
  const server = spawn(process.env.CORONA_BINARY || 'build/corona', ['-demo', '-listen', '127.0.0.1:0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  try {
    const [line] = await once(server.stdout, 'data');
    const host = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await engine.launch(
      engine === chromium
        ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--disable-webgl', '--mute-audio'] }
        : {}
    );
    const p = await browser.newPage({
      locale: 'ru',
      hasTouch: true,
      viewport: { width: 393, height: 852 },
      serviceWorkers: 'block',
    });
    p.setDefaultTimeout(8500);
    const errors = [];
    p.on('pageerror', (err) => errors.push(err.message));
    assert.equal((await p.request.post(host + '/api/v1/demo', { data: {} })).status(), 200);
    await p.goto(host + '/calls?space=1');
    await p.tap('[data-action=listen]');
    const control = (name) => p.locator('[data-rtc="' + name + '"]');
    await control('leave').waitFor();
    const sheet = p.locator('.rtc-details'),
      contacts = p.locator('.rtc-people');
    const idle = async () =>
      p.waitForFunction(
        () =>
          ![...document.querySelectorAll('.rtc .rtc-dialog,.rtc-shade')].some(
            (s) => s.style.height || s.getAnimations().some((a) => a.playState === 'running')
          )
      );
    const open = async () => {
      await control('settings').tap();
      await sheet.waitFor();
      await idle();
    };
    const expectClosed = async () => {
      await idle();
      await sheet.waitFor({ state: 'hidden' });
      await contacts.waitFor({ state: 'hidden' });
      assert.equal(await p.locator('.rtc-shade:visible').count(), 0);
      assert(await control('leave').isVisible());
      assert.equal(await p.locator('.rtc-bottom[inert]').count(), 0);
    };
    // A renderer may cancel an exit during a viewport change. Its backdrop
    // must release the conversation even if no finish event is delivered.
    await open();
    const portrait = await p.evaluate(async () => {
      const avatar = document.querySelector('.rtc-stage .rtc-portrait span');
      await Promise.allSettled(avatar.getAnimations().map((a) => a.finished));
      const face = avatar.getBoundingClientRect();
      const sheet = document.querySelector('.rtc-details').getBoundingClientRect();
      const scene = document.querySelector('.rtc-stage').getBoundingClientRect();
      return { width: face.width, top: face.top - scene.top, bottom: sheet.top - face.bottom };
    });
    assert(portrait.width >= 44 && portrait.top >= 0 && portrait.bottom >= 0, JSON.stringify(portrait));
    await sheet.evaluate((panel) => {
      panel.querySelector('[data-rtc=dismiss]').click();
      for (const animation of panel.getAnimations()) animation.cancel();
    });
    await expectClosed();
    // Touchend can arrive without a compatibility click after a drag.
    // Suppress that browser default on every engine and verify one action.
    await open();
    const dismiss = control('dismiss');
    await dismiss.evaluate((button) => {
      button.dataset.closes = '0';
      button.addEventListener('click', () => {
        button.dataset.closes = String(Number(button.dataset.closes) + 1);
      });
      button.addEventListener('touchend', (e) => e.preventDefault(), { once: true, passive: false });
    });
    await dismiss.tap();
    await expectClosed();
    assert.equal(await dismiss.getAttribute('data-closes'), '1', 'a single touch must close exactly once');
    await open();
    assert.equal(await sheet.getAttribute('aria-modal'), 'true');
    assert(await p.locator('.rtc-bottom').evaluate((el) => el.inert));
    const geometry = await sheet.boundingBox();
    assert(Math.abs(geometry.y + geometry.height - 852) <= 1);
    await p.touchscreen.tap(geometry.x + geometry.width / 2, geometry.y + 10);
    await idle();
    assert(await sheet.isVisible());
    const simulate = async (distance, finish = 'pointerup', target = '.rtc-details', during = '') =>
      p.evaluate(
        async ({ distance, finish, target, during }) => {
          const panel = document.querySelector(target),
            shade = document.querySelector('.rtc-shade'),
            h = panel.querySelector('header');
          const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
          // Resolve the actual hit target at the centre of the painted grip.
          const grip = () => {
            const rect = panel.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + 10;
            const hit = document.elementFromPoint(x, y);
            if (hit !== h) throw Error('The handle must be part of the draggable header');
            return { x, y };
          };
          let point;
          const send = (type, delta) =>
            h.dispatchEvent(
              new PointerEvent(type, {
                clientX: point.x,
                clientY: point.y + delta,
                bubbles: true,
                cancelable: true,
                isPrimary: true,
                button: 0,
                pointerType: 'touch',
                pointerId: 30,
              })
            );
          // There is no hardware pointer for these dispatched events.
          const capture = h.setPointerCapture;
          h.setPointerCapture = () => {};
          try {
            if (during === 'open') document.querySelector('[data-rtc=settings]').click();
            if (during === 'return') {
              point = grip();
              send('pointerdown', 0);
              send('pointermove', 133);
              send('pointercancel', 0);
            }
            if (during === 'resize') {
              panel.querySelector('[data-pane=processing]').click();
              await frame();
            }
            const motion = panel.getAnimations()[0];
            if (during) {
              if (!motion) throw Error('Expected an active animation on ' + during);
              motion.currentTime = 32;
              for (const fade of shade.getAnimations()) fade.currentTime = 32;
            }
            point = grip();
            const opacity = () => Number(getComputedStyle(shade).opacity);
            const start = opacity();
            if (during === 'return') {
              const r = panel.getBoundingClientRect();
              const expected = (innerHeight - r.top) / r.height;
              if (Math.abs(start - expected) > 0.02) throw Error('Shade lost the return spring');
            }
            send('pointerdown', 0);
            if (during) {
              await frame();
              await frame();
              if (motion.playState !== 'paused' || Math.abs(grip().y - point.y) >= 1)
                throw Error('The panel moved under a stationary finger on ' + during);
              if (Math.abs(opacity() - start) > 0.01) throw Error('Shade changed on grab');
            }
            send('pointermove', distance);
            const displacement = panel.getBoundingClientRect().top + 10 - point.y;
            if (during && Math.abs(distance) <= 12 && Math.abs(opacity() - start) > 0.12)
              throw Error('Shade jumped on first move');
            send(finish, distance);
            if (during && !distance && motion.playState !== 'running')
              throw Error('The original animation must resume after a hold');
            return displacement;
          } finally {
            h.setPointerCapture = capture;
          }
        },
        { distance, finish, target, during }
      );
    for (const cancel of ['pointercancel', 'lostpointercapture']) {
      assert(Math.abs((await simulate(133, cancel)) - 133) < 1);
      await idle();
      assert(Math.abs((await sheet.boundingBox()).y - geometry.y) < 1);
    }
    const stretch = await simulate(-100, 'pointercancel');
    assert(stretch < 0 && stretch >= -12, 'upward drag meets resistance');
    await idle();
    assert(Math.abs((await sheet.boundingBox()).y - geometry.y) < 1);
    await simulate(12);
    await idle();
    assert(await sheet.isVisible());
    await simulate(175);
    await expectClosed();
    await checkExit(p);
    await expectClosed();
    await simulate(0, 'pointerup', '.rtc-details', 'open');
    await idle();
    assert(await sheet.isVisible());
    await simulate(0, 'pointerup', '.rtc-details', 'return');
    await idle();
    assert(Math.abs((await simulate(-12, 'pointerup', '.rtc-details', 'return')) + 12) < 1);
    await idle();
    assert(Math.abs((await sheet.boundingBox()).y - geometry.y) < 1);
    await simulate(0, 'pointerup', '.rtc-details', 'resize');
    await idle();
    await sheet.locator('[data-pane=audio]').tap();
    await idle();
    assert(await sheet.locator('[data-section=audio]').isVisible());
    const step = async (name) =>
      sheet.evaluate(async (panel, key) => {
        panel.querySelector('[data-pane="' + key + '"]').click();
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const animations = panel.getAnimations({ subtree: true });
        const header = panel.querySelector('header');
        const section = panel.querySelector('[data-section]:not([hidden])');
        const positions = [];
        for (const fraction of [0, 0.15, 0.38, 0.72, 1]) {
          for (const a of animations) {
            a.pause();
            a.currentTime = fraction * a.effect.getTiming().duration;
          }
          const rect = section.getBoundingClientRect();
          positions.push({ gap: rect.top - header.getBoundingClientRect().bottom, top: rect.top });
        }
        for (const a of animations) a.finish();
        return positions;
      }, name);
    const shorter = await step('processing');
    await idle();
    const taller = await step('audio');
    await idle();
    assert(
      [...shorter, ...taller].every((p) => p.gap >= -1),
      'rows must not pass through the title'
    );
    for (const samples of [shorter, taller]) {
      const gaps = samples.map((p) => p.gap);
      assert(
        Math.max(...gaps) < 12 && Math.max(...gaps) - Math.min(...gaps) < 1,
        'the first row and heading must move together'
      );
      const sign = Math.sign(samples.at(-1).top - samples[0].top);
      assert(
        samples.every((p, i) => !i || sign * (p.top - samples[i - 1].top) >= -0.5),
        'page motion never reverses before settling'
      );
    }
    assert.equal(await sheet.locator('[data-pane=more]').count(), 0);
    assert.equal(await sheet.locator('.rtc-device:visible').count(), 3);
    await p.tap('[data-pane=network]');
    await sheet.locator('.rtc-network-more').waitFor();
    await p.keyboard.press('Escape');
    await p.waitForSelector('[data-pane=network]:focus');
    await p.keyboard.press('Escape');
    await expectClosed();
    assert(await control('settings').evaluate((el) => el === document.activeElement));
    await open();
    await p.setViewportSize({ width: 852, height: 393 });
    await p.waitForFunction(() => !document.querySelector('.rtc').classList.contains('rtc-sheet-phone'));
    const rect = await sheet.boundingBox();
    assert(rect.y >= 0 && rect.y + rect.height <= 394);
    await control('dismiss').tap();
    await expectClosed();
    await p.setViewportSize({ width: 393, height: 852 });
    await control('invite').tap();
    await contacts.waitFor();
    await idle();
    await simulate(225, 'pointerup', '.rtc-people');
    await expectClosed();
    await p.tap('[data-ballot=open]');
    await idle();
    await checkPages(p);
    await p.tap('[data-watch=movie]');
    await p.tap('[data-watch=link]');
    await idle();
    const keyboard = await p.evaluate(() => {
      const field = document.querySelector('.rtc-watch input[type=url]');
      const panel = field.closest('.rtc-dialog');
      const stage = document.querySelector('.rtc-stage');
      const height = stage.getBoundingClientRect().height;
      const viewport = window.visualViewport;
      field.focus();
      try {
        Object.defineProperty(viewport, 'height', { configurable: true, value: 286 });
        Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: 42 });
        viewport.dispatchEvent(new Event('resize'));
        const box = panel.getBoundingClientRect();
        const header = panel.querySelector('header').getBoundingClientRect();
        const input = field.getBoundingClientRect();
        return {
          visible: box.top >= 42 && box.bottom <= 329,
          typing: input.top >= header.bottom && input.bottom <= 328,
          stable: stage.getBoundingClientRect().height === height,
        };
      } finally {
        delete viewport.height;
        delete viewport.offsetTop;
        viewport.dispatchEvent(new Event('resize'));
      }
    });
    assert.deepEqual(keyboard, { visible: true, typing: true, stable: true });
    await p.tap('[data-watch=back]');
    await p.tap('[data-watch=stream]');
    await p.tap('[data-watch=dismiss]');
    await expectClosed();
    await p.waitForSelector('[data-ballot=open]:focus');
    await p.keyboard.press('Enter');
    await p.keyboard.press('Shift+Tab');
    await p.waitForSelector('[data-watch=decide]:focus');
    await p.keyboard.press('Tab');
    await p.waitForSelector('[data-ballot=dismiss]:focus');
    await p.keyboard.press('Tab');
    await p.waitForSelector('[data-watch=movie]:focus');
    await p.keyboard.press('Enter');
    await p.waitForSelector('[data-watch=back]:focus');
    assert.equal(await p.locator('.rtc-watch').evaluate((el) => el.getAnimations().length), 0);
    await p.keyboard.press('Escape');
    await p.waitForSelector('[data-watch=movie]:focus');
    await p.keyboard.press('Escape');
    await p.waitForSelector('[data-ballot=open]:focus');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await open();
    assert(Math.abs((await simulate(84, 'pointercancel')) - 84) < 1);
    assert(Math.abs((await sheet.boundingBox()).y - geometry.y) < 1);
    assert.equal(await sheet.evaluate((el) => el.getAnimations().length), 0);
    const exit = await control('leave').boundingBox();
    // The short tap anywhere over the action strip must leave the call intact.
    await p.touchscreen.tap(exit.x + exit.width / 2, exit.y + exit.height / 2);
    if (await sheet.isVisible()) await control('dismiss').tap();
    await expectClosed();
    await checkDevices(p);
    await control('leave').tap();
    await p.locator('#rtc-window').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      'sheet handoff, regrab, reversal, focus, rotation, reduced motion and device changes passed'
    );
  } finally {
    await browser?.close();
    server.kill('SIGINT');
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
