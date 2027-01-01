// Two sessions plus an uninvolved member. Only loopback and synthetic media.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const server = spawn(
  path.resolve(process.env.CORONA_BINARY || 'build/corona'),
  ['-demo', '-listen', '127.0.0.1:0', '-relay-ip', '127.0.0.1', '-relay-bind', '127.0.0.1:0'],
  { stdio: ['ignore', 'pipe', 'inherit'] }
);
let browser;
async function run() {
  const [line] = await once(server.stdout, 'data');
  const host = line.toString().match(/http:\/\/127.0.0.1:\d+/)[0];
  browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: [
      '--allow-loopback-in-peer-connection',
      '--disable-webgl',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  });
  const users = [],
    errors = [];
  for (const width of [1360, 390, 820]) {
    const p = await browser.newPage({
      viewport: { width, height: 800 },
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      locale: width === 390 ? 'ru' : 'en',
    });
    p.setDefaultTimeout(12000);
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().includes('resource')) console.warn(msg.text().slice(0, 120));
    });
    await p.addInitScript(() => {
      // Exercise both real transports even on a host where the local TURN
      // server wins the initial ICE race against an interface behind a VPN.
      // Keep the advertised relay for the explicit switch below.
      const Peer = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Peer {
        constructor(config) {
          super(config?.iceTransportPolicy === 'all' ? { ...config, iceServers: [] } : config);
        }
      };
      const native = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.captured = [];
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const stream = await native(constraints);
        window.captured.push(...stream.getTracks());
        return stream;
      };
    });
    users.push(p);
  }
  const [a, b, c] = users;
  const post = async (p, route, data = {}) => {
    const r = await p.request.post(host + '/api/v1' + route, { data });
    assert.equal(r.status(), 200, route);
    return r.json();
  };
  await post(a, '/demo');
  let guest;
  for (const [p, name] of [
    [b, 'River'],
    [c, 'Valley'],
  ]) {
    const { invite } = await post(a, '/spaces/1/invites');
    const { user } = await post(p, '/register', {
      invite,
      handle: name,
      name,
      password: 'temporary test phrase',
    });
    if (p === b) guest = user.id;
  }
  const direct = await post(a, '/spaces/1/direct', { user: guest });
  const enter = (page, slug = 'calls', space = 1) => page.goto(host + '/' + slug + '?space=' + space);
  const button = (page, id) => page.locator('[data-rtc="' + id + '"]');
  const end = (page) => button(page, 'leave').click();
  const photo = async (p, id) => {
    if (process.env.QA) await p.screenshot({ path: path.join(process.env.QA, id + '.png') });
  };
  await Promise.all([enter(a), enter(b, 'chat'), enter(c, 'chat')]);
  await a.click('[data-action=call-check]');
  await a.waitForSelector('.rtc-preview video:visible');
  await a.waitForFunction(() => document.querySelector('.rtc-preview video').videoWidth > 0);
  assert.equal(
    await a.locator('.rtc-preview video').evaluate((el) => getComputedStyle(el).transform),
    'none'
  );
  assert.equal((await (await a.request.get(host + '/api/v1/calls')).json()).calls.length, 0);
  await photo(a, 'preview');
  assert.equal(await button(a, 'shrink').isVisible(), false);
  await button(a, 'close').click();
  assert(await a.evaluate(() => window.captured.every((track) => track.readyState === 'ended')));
  await a.click('[data-action=audio]');
  await b.waitForSelector('#callbar:visible');
  assert.equal(await b.locator('#incoming-call').count(), 0);
  await button(a, 'invite').click();
  await a
    .locator('.rtc-contacts button')
    .filter({ has: a.getByText('River', { exact: true }) })
    .click();
  await b.waitForSelector('#incoming-call');
  await photo(b, 'incoming');
  assert.equal(await c.locator('#incoming-call').count(), 0);
  assert.equal(await b.evaluate(() => window.captured.length), 0);
  await b.click('#incoming-call .answer');
  await a.waitForSelector('.rtc-state.is-online');
  await b.waitForSelector('.rtc-state.is-online');
  assert.equal(await button(b, 'camera').getAttribute('aria-pressed'), 'false');
  assert.equal(await button(b, 'mic').getAttribute('aria-pressed'), 'true');
  await button(b, 'settings').click();
  await b.waitForSelector('.rtc-device:visible');
  await b.waitForFunction(
    () => Number(document.querySelector('.rtc-meter').getAttribute('aria-valuenow')) > 0
  );
  // Inside a device row the live level must not inherit the slider's
  // dimensions or an extra thumb from the adjacent preference switches.
  assert(
    await b.locator('.rtc-meter').evaluate((meter) => {
      const fill = meter.firstElementChild;
      const knob = getComputedStyle(fill, '::before').content;
      return (
        fill.offsetWidth === meter.clientWidth &&
        fill.offsetHeight === meter.clientHeight &&
        ['none', 'normal'].includes(knob)
      );
    })
  );
  await b.waitForSelector('.rtc-path:not([hidden])', { state: 'attached' });
  assert(await b.locator('.rtc-path').isHidden(), 'room status takes priority on a phone');
  assert(await b.locator('.rtc-state.is-online').isVisible());
  assert.equal(await b.locator('.rtc-path').textContent(), 'Напрямую');
  await photo(b, 'mic-phone');
  assert(await b.locator('[data-rtc=saver]').isVisible());
  assert.deepEqual(
    await b.locator('.rtc-device:visible').evaluateAll((buttons) => buttons.map((el) => el.dataset.device)),
    ['audio', 'output', 'video']
  );
  assert.equal(await b.locator('.rtc-mirror').count(), 0);
  await b.check('.rtc-mirror-choice');
  assert.equal(await b.locator('.rtc-mirror').count(), 1);
  assert.equal(await a.locator('.rtc-mirror').count(), 0);
  await b.uncheck('.rtc-mirror-choice');
  await b.waitForSelector('[data-devices=video] .rtc-device');
  await b.click('[data-pane=processing]');
  await b.waitForSelector('[data-processing=noiseSuppression]:visible');
  await b.click('[data-pane=audio]');
  await b.waitForSelector('[data-pane=processing]:focus');
  assert.equal(await button(b, 'camera').getAttribute('aria-pressed'), 'false');
  await b.click('[data-pane=network]');
  await b.waitForSelector('.rtc-links li span');
  assert.equal(await b.locator('.rtc-metrics').isVisible(), false);
  await b.click('.rtc-network-more summary');
  await b.waitForSelector('.rtc-direction:visible');
  await b.keyboard.press('Escape');
  await b.waitForSelector('[data-pane=network]:focus');
  await b.keyboard.press('Escape');
  assert.equal(await button(b, 'settings').evaluate((el) => el === document.activeElement), true);
  await a.click('[data-meeting=done]');
  await button(a, 'hand').click();
  await b.waitForSelector('.rtc-raised:visible');
  await button(a, 'hand').click();
  await b.waitForSelector('.rtc-raised:visible', { state: 'hidden' });
  await button(a, 'mic').click();
  await a.waitForSelector('[data-rtc=mic][aria-pressed=false]:enabled');
  const mic = button(a, 'mic');
  await a.keyboard.press('Space');
  await a.waitForSelector('[data-rtc=mic][aria-pressed=true]:enabled');
  await a.keyboard.press('Space', { delay: 320 });
  assert.equal(await mic.getAttribute('aria-pressed'), 'true', 'holding preserves an open microphone');
  await a.keyboard.press('Space');
  await a.waitForSelector('[data-rtc=mic][aria-pressed=false]:enabled');
  await a.keyboard.down('Space');
  await a.evaluate(() => window.dispatchEvent(new Event('blur')));
  await a.keyboard.up('Space');
  assert.equal(await mic.getAttribute('aria-pressed'), 'false', 'focus loss cancels a tap');
  await a.keyboard.down('Space');
  await a.waitForSelector('[data-rtc=mic][aria-pressed=true]');
  await a.keyboard.down('Space');
  await a.keyboard.up('Space');
  await a.waitForSelector('[data-rtc=mic][aria-pressed=false]');
  await button(a, 'details').click();
  await a.click('[data-meeting=route]');
  await button(a, 'details').click();
  await a.locator('.rtc-links').getByText('Via TURN').waitFor({ timeout: 22000 });
  await photo(a, 'relay');
  // A tap on the shaded hang-up button dismisses the sheet, never the call.
  const hangup = await button(a, 'leave').boundingBox();
  assert(await button(a, 'leave').evaluate((el) => !!el.closest('[inert]')));
  await a.mouse.click(hangup.x + hangup.width / 2, hangup.y + hangup.height / 2);
  await a.waitForSelector('.rtc-details', { state: 'hidden' });
  assert(await button(a, 'leave').isVisible());
  assert.equal(await button(a, 'leave').evaluate((el) => el.closest('[inert]')), null);
  await end(a);
  await end(b);
  await enter(a, 'calls', direct.id);
  await a.click('[data-action=audio]');
  await b.keyboard.press('Control+Shift+k');
  await b.waitForSelector('#modal[open] .space-filter');
  await b.waitForSelector('#incoming-call .answer');
  assert.equal(await b.locator('#incoming-call button').count(), 2);
  assert.equal(await b.locator('#incoming-call .video').count(), 0);
  await b.click('#modal #incoming-call .decline');
  await b.waitForSelector('#modal[open] .space-filter');
  await b.keyboard.press('Escape');
  await a.getByText('Call declined', { exact: true }).waitFor();
  assert.equal(await b.locator('#incoming-call').count(), 0);
  assert.equal(await c.locator('#incoming-call').count(), 0);
  await end(a);
  await a.keyboard.press('Control+Shift+k');
  await a.fill('.space-filter input', 'Afterglow');
  await a.keyboard.press('Enter');
  await a.waitForURL(/space=1(&|$)/);
  await a.click('[data-action=audio]');
  await button(a, 'invite').click();
  await a.locator('.rtc-contacts button').filter({ hasText: 'Valley' }).click();
  await c.waitForSelector('#incoming-call');
  await a.click('[data-meeting=done]');
  await end(a);
  await c.waitForSelector('#incoming-call', { state: 'detached' });
  await c.click('[data-nav=calls]');
  await c.waitForSelector('.missed-row');
  await c.click('[data-action=missed-dismiss]');
  await c.waitForSelector('.missed-row', { state: 'detached' });
  assert.deepEqual(errors, []);
  console.log(
    'Private preview, quiet groups, targeted ring, direct decline, answer, relay retry, raise hand, push-to-talk, missed calls and space switching passed'
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    server.kill('SIGINT');
  });
