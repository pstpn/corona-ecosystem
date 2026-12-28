// Only the disposable demo server and Chromium's synthetic media are used.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { chromium } = require('playwright');

async function checkChat(page) {
  for (const [width, height] of [
    [320, 568],
    [568, 320],
    [852, 393],
    [1366, 820],
    [393, 852],
  ]) {
    await page.setViewportSize({ width, height });
    const layout = await page.evaluate(async () => {
      await document.fonts.ready;
      const strip = document.querySelector('#return-call');
      const send = document.querySelector('.send-btn');
      const hit = (element) => {
        const r = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      };
      const r = strip.getBoundingClientRect();
      return {
        reachable: hit(strip) && hit(send),
        clear: r.bottom <= document.querySelector('#panel').getBoundingClientRect().top + 1,
        fits: strip.scrollWidth <= strip.clientWidth && r.height >= 44 && r.height <= 48,
        title: strip.querySelector('b').clientWidth > 40,
      };
    });
    assert(Object.values(layout).every(Boolean), width + '×' + height + ' ' + JSON.stringify(layout));
  }
}

async function checkPullDown(page) {
  const cdp = await page.context().newCDPSession(page);
  const room = page.locator('#rtc-window[open] .rtc');
  await page.waitForSelector('[data-rtc=shrink]:visible');
  const stage = await room.locator('.rtc-stage').boundingBox();
  const point = { x: Math.round(stage.x + stage.width / 2), y: Math.round(stage.y + stage.height * 0.28) };
  const touch = async (type, dy = 0) => {
    const active = type === 'touchStart' || type === 'touchMove';
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: active ? [{ ...point, y: point.y + dy, id: 1 }] : [],
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(true))));
  };
  const offset = () => room.evaluate((el) => parseFloat(el.style.translate.split(' ')[1]) || 0);
  const settled = () =>
    page.waitForFunction(() => {
      const room = document.querySelector('#rtc-window[open] .rtc');
      return room && !room.style.translate && !room.style.scale && !room.getAnimations().length;
    });
  try {
    await settled();
    const settings = page.locator('[data-rtc=settings]');
    const box = await settings.boundingBox();
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }],
    });
    assert.equal(await settings.getAttribute('data-touching'), '', 'press draws before releasing');
    assert.equal(await settings.getAttribute('aria-expanded'), 'false');
    await touch('touchCancel');
    assert.equal(await settings.getAttribute('data-touching'), null);
    assert.equal(await settings.getAttribute('aria-expanded'), 'false', 'no action after a cancelled tap');
    await touch('touchStart');
    await touch('touchMove', 44);
    assert(Math.abs((await offset()) - 44) < 2, 'the viewport follows the finger');
    await touch('touchCancel');
    await settled();
    await page.tap('[data-rtc=settings]');
    await page.waitForSelector('.rtc-details:visible');
    await touch('touchStart');
    await touch('touchMove', 142);
    assert.equal(await offset(), 0, 'a sheet owns its backdrop');
    await touch('touchEnd');
    assert(await room.isVisible());
    // The closing panel remains painted briefly but is already inert. Do
    // not send a second tap through its fading surface.
    const panel = page.locator('.rtc-details');
    if (await panel.evaluate((el) => !el.hidden)) {
      await panel.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
      if (await panel.evaluate((el) => !el.hidden)) {
        const close = page.locator('[data-rtc=dismiss]');
        const rect = await close.boundingBox();
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, id: 1 }],
        });
        await touch('touchCancel');
        assert.equal(
          await settings.getAttribute('aria-expanded'),
          'true',
          'a cancelled close must leave the panel open'
        );
        await close.tap();
      }
    }
    await page.waitForSelector('.rtc-shade', { state: 'hidden' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await touch('touchStart');
    await touch('touchMove', 125);
    assert.equal(await offset(), 0);
    await touch('touchCancel');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))
    );
    await touch('touchStart');
    await touch('touchMove', 145);
    await touch('touchEnd');
    await page.locator('#return-call').waitFor();
    // Reproduce touchend without a compatibility click after the swipe.
    await page.locator('#return-call').evaluate((el) => {
      el.addEventListener('touchend', (event) => event.preventDefault(), { once: true, passive: false });
    });
    await page.tap('#return-call');
    await settled();
  } finally {
    await cdp.detach();
  }
}

async function run() {
  const server = spawn(process.env.CORONA_BINARY || 'build/corona', ['-demo', '-listen', '127.0.0.1:0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  try {
    const [line] = await once(server.stdout, 'data');
    const host = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: [
        '--disable-webgl',
        '--mute-audio',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
      ],
    });
    const phone = await browser.newPage({
      hasTouch: true,
      isMobile: true,
      locale: 'en-US',
      viewport: { width: 393, height: 852 },
      serviceWorkers: 'block',
    });
    const other = await browser.newPage({ serviceWorkers: 'block' });
    const errors = [],
      sessions = [];
    for (const page of [phone, other]) {
      page.setDefaultTimeout(11000);
      page.on('pageerror', (error) => errors.push(error.message));
    }
    phone.on('request', (req) => {
      if (req.method() !== 'POST' || !req.url().endsWith('/call')) return;
      const { action } = req.postDataJSON();
      if (['join', 'transfer', 'leave'].includes(action)) sessions.push(action);
    });
    await phone.addInitScript(() => {
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.captures = [];
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const stream = await capture(constraints);
        window.captures.push(...stream.getTracks());
        return stream;
      };
    });
    async function post(page, path, data = {}) {
      const res = await page.request.post(host + '/api/v1/' + path, { data });
      assert.equal(res.status(), 200, path);
      return res.json();
    }
    await post(phone, 'demo');
    const { invite } = await post(phone, 'spaces/1/invites');
    const name = 'Jordan Westwood Maple Highlands North Shore';
    await post(other, 'register', { name, invite, handle: 'jordan', password: 'a local test password' });
    // Populate both the missed and live rows in another channel.
    const path = 'spaces/1/rooms/2/call';
    const { peer, key } = await post(other, path, { action: 'join', device: 'desk' });
    await post(other, path, { action: 'ring', peer, key, user: 1 });
    await post(other, path, { action: 'leave', peer, key });
    await post(other, path, { action: 'join', device: 'desk' });

    const roster = '**/api/v1/calls';
    const strip = phone.locator('#return-call');
    const dialog = phone.locator('#rtc-window[open]');
    const nav = (app) => phone.tap('[data-nav="' + app + '"]');
    await phone.route(roster, (route) => route.abort());
    await phone.goto(host + '/calls?space=1&room=1');
    await phone.tap('[data-action=listen]');
    await checkPullDown(phone);
    await phone.tap('[data-rtc=shrink]');
    await strip.waitFor();
    assert.match(await strip.getAttribute('aria-label'), /Return to call .*Microphone is off/);
    await phone.unroute(roster);
    await nav('chat');
    const draft = phone.locator('.composer textarea');
    await draft.fill('Keep this draft');
    const original = await strip.elementHandle();
    await other.goto(host + '/calls?space=1&room=1');
    await other.click('[data-action=listen]');
    await strip.locator('b').filter({ hasText: name }).waitFor();
    assert(await original.evaluate((el) => el === document.querySelector('#return-call')));
    await checkChat(phone);
    await strip.tap();
    await dialog.waitFor();
    assert.equal(await phone.evaluate(() => window.captures.length), 0);

    // A platform dismiss request first closes the active sheet.
    await phone.tap('[data-rtc=settings]');
    await dialog.evaluate((el) => el.dispatchEvent(new Event('cancel', { cancelable: true })));
    await phone.locator('.rtc-details').waitFor({ state: 'hidden' });
    assert(await dialog.isVisible());
    await phone.tap('[data-rtc=mic]');
    await phone.waitForSelector('[data-rtc=mic][aria-pressed=true]:enabled');
    await phone.emulateMedia({ reducedMotion: 'reduce' });
    await phone.keyboard.press('Escape');
    await strip.waitFor();
    assert.match(await strip.getAttribute('aria-label'), /Microphone is on/);
    assert(await strip.evaluate((el) => document.activeElement === el && !el.getAnimations().length));
    // Simulate a device disappearing while the call is out of sight.
    await phone.evaluate(() => {
      const mic = window.captures.find((track) => track.kind === 'audio');
      mic.stop();
      mic.dispatchEvent(new Event('ended'));
    });
    assert.match(await strip.getAttribute('aria-label'), /Microphone is off/);
    await phone.keyboard.press('Enter');
    await dialog.waitFor();
    assert.equal(await phone.locator('[data-rtc=mic]').getAttribute('aria-pressed'), 'false');
    await phone.keyboard.press('Escape');
    await strip.waitFor();
    assert.equal(await draft.inputValue(), 'Keep this draft');

    await phone.emulateMedia({ reducedMotion: 'no-preference' });
    await nav('home');
    await phone.waitForSelector('body > #return-call');
    await phone.tap('[data-action=open-product][data-id=calls]');
    await phone.tap('.top [data-action=switch]');
    await phone.route(roster, (route) => route.abort());
    await phone.tap('[data-action=switch-to][data-id="2"]');
    await phone.waitForURL(/space=2/);
    await phone.waitForSelector('.workspace > #return-call');
    assert(await original.evaluate((el) => el.isConnected && !el.getAnimations().length));
    assert.equal(await strip.count(), 1);
    await strip.tap();
    await phone.tap('[data-rtc=shrink]');
    await phone.unroute(roster);
    await nav('events');
    await phone.waitForURL(/\/events\?space=2/);
    await nav('calls');
    const current = phone.locator('#call-list [data-id="1"]');
    const busy = phone.locator('#call-list [data-id="2"]');
    await current.waitFor();
    assert.equal(await current.locator('strong').textContent(), 'Return');
    assert(await busy.isDisabled());
    assert(await phone.locator('[data-action=call-back]').isDisabled());
    assert(await phone.locator('[data-action=missed-dismiss]').isEnabled());
    await current.tap();
    await dialog.waitFor();
    assert.equal(new URL(phone.url()).searchParams.get('space'), '2');
    assert.equal(await phone.evaluate(() => window.captures.length), 1);
    assert.deepEqual(sessions, ['join']);
    await phone.tap('[data-rtc=leave]');
    await phone.locator('#rtc-window').waitFor({ state: 'detached' });
    assert.equal(await strip.count(), 0);
    assert(await busy.isEnabled());
    assert(await phone.locator('[data-action=call-back]').isEnabled());
    assert.deepEqual(errors, []);
    console.log('Compact call, interrupted media, chat layout and cross-space return passed');
  } finally {
    await browser?.close();
    server.kill();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
