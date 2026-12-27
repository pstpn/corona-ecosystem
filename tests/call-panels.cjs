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
    await open();
    assert.equal(await sheet.getAttribute('aria-modal'), 'true');
    assert(await p.locator('.rtc-bottom').evaluate((el) => el.inert));
    const geometry = await sheet.boundingBox();
    assert(Math.abs(geometry.y + geometry.height - 852) <= 1);
    const simulate = async (distance, finish = 'pointerup', target = '.rtc-details') =>
      p.evaluate(
        ({ distance, finish, target }) => {
          const panel = document.querySelector(target),
            h = panel.querySelector('header');
          const position = panel.getBoundingClientRect().top;
          const send = (type, delta) =>
            h.dispatchEvent(
              new PointerEvent(type, {
                clientX: 86,
                clientY: position + 22 + delta,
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
          send('pointerdown', 0);
          send('pointermove', distance);
          const displacement = panel.getBoundingClientRect().top - position;
          send(finish, distance);
          h.setPointerCapture = capture;
          return displacement;
        },
        { distance, finish, target }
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
    await open();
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
      'drag, reversal, lost capture, dismiss, rotate, focus and reduced motion passed'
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
