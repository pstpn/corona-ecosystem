// Validate real call panels with a local, listen-only participant. Touch
// sequences are synthetic so that loss of pointer capture is reproducible.
const assert = require('node:assert/strict');
const { chromium, webkit, firefox } = require('playwright');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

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
          ![...document.querySelectorAll('.rtc aside,.rtc-shade')].some((s) =>
            s.getAnimations().some((a) => a.playState === 'running')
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
              panel.querySelector('[data-pane=more]').click();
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
    await simulate(12);
    await idle();
    assert(await sheet.isVisible());
    await simulate(175);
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
    const shorter = await step('more');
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
    await p.tap('[data-pane=more]');
    await p.tap('[data-pane=network]');
    await sheet.locator('.rtc-network-more').waitFor();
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
    await control('leave').tap();
    await p.locator('#rtc-window').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      'grip, hold, regrab, reversal, lost capture, dismiss, rotate, focus and reduced motion passed'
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
