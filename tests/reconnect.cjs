// Drop individual signaling replies while keeping real local WebRTC streams alive.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

function instrument(loseJoin) {
  const Base = window.RTCPeerConnection;
  const fetch = window.fetch.bind(window);
  const state = (window.diagnostics = {
    seats: [],
    offers: 0,
    manualRequests: 0,
    afterTimeout: 0,
    aborted: 0,
  });
  window.RTCPeerConnection = class extends Base {
    constructor(...args) {
      super(...args);
      window.pc = this;
    }
  };
  window.fetch = async (path, init) => {
    if (!String(path).endsWith('/call') || !init?.body) return fetch(path, init);
    const { action, data } = JSON.parse(init.body);
    if (action === 'join') {
      const result = await fetch(path, init);
      const { peer } = await result.clone().json();
      state.seats.push(peer);
      if (loseJoin && state.seats.length === 1) throw new TypeError('Lost response');
      return result;
    }
    if (action === 'signal') {
      if (data.restart && data.manual) state.manualRequests++;
      if (data.description?.type === 'offer') {
        state.offers++;
        if (state.dropOffers) return Response.json({ ok: true });
      }
      if (state.stale && data.description?.type === 'answer') {
        state.stale = false;
        const wrong = JSON.parse(init.body);
        wrong.data.offerID = 'previous-offer';
        await fetch(path, { ...init, body: JSON.stringify(wrong) });
      }
    }
    if (action === 'poll') {
      if (state.blockOne) {
        state.blockOne = false;
        state.blocked = true;
        return new Promise((_, reject) => {
          init.signal.addEventListener(
            'abort',
            () => {
              state.aborted++;
              reject(new DOMException('Timed out', 'AbortError'));
            },
            { once: true }
          );
        });
      }
      if (state.aborted) {
        const response = await fetch(path, init);
        if (response.ok) state.afterTimeout++;
        return response;
      }
    }
    return fetch(path, init);
  };
}
async function audible(p) {
  await p.waitForSelector('.rtc-state.is-online');
  const before = await p.evaluate(async () => {
    const reports = [...(await window.pc.getStats()).values()];
    return {
      clock: document.querySelector('.rtc audio').currentTime,
      received: reports.find((r) => r.type === 'inbound-rtp' && r.kind === 'audio')?.packetsReceived || 0,
      sent: reports.find((r) => r.type === 'outbound-rtp' && r.kind === 'audio')?.packetsSent || 0,
    };
  });
  await p.waitForFunction(async (initial) => {
    const player = document.querySelector('.rtc audio');
    if (!player || player.paused || player.currentTime <= initial.clock + 0.15) return false;
    const reports = [...(await window.pc.getStats()).values()];
    return (
      reports.some(
        (r) => r.type === 'inbound-rtp' && r.kind === 'audio' && r.packetsReceived > initial.received
      ) &&
      reports.some((r) => r.type === 'outbound-rtp' && r.kind === 'audio' && r.packetsSent > initial.sent)
    );
  }, before);
}

async function test() {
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
        '--allow-loopback-in-peer-connection',
        '--disable-webgl',
        '--mute-audio',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
      ],
    });
    const pages = await Promise.all(
      [390, 844].map((width) =>
        browser.newPage({
          viewport: { width, height: 830 },
          serviceWorkers: 'block',
          reducedMotion: 'reduce',
          locale: 'en',
        })
      )
    );
    const [a, b] = pages,
      errors = [];
    const post = async (page, path, data = {}) => {
      const result = await page.request.post(host + '/api/v1/' + path, { data });
      assert.equal(result.status(), 200, path);
      return result.json();
    };
    await post(a, 'demo');
    const { invite } = await post(a, 'spaces/1/invites');
    const { user } = await post(b, 'register', {
      invite,
      handle: 'spring',
      name: 'Spring',
      password: 'throwaway account',
    });
    const direct = await post(a, 'spaces/1/direct', { user: user.id });
    for (const p of pages) {
      p.setDefaultTimeout(15500);
      p.on('pageerror', (e) => errors.push(e.message));
      await p.addInitScript(instrument, true);
      await p.goto(host + '/calls?space=' + direct.id);
    }
    await a.click('[data-action=audio]');
    await b.click('#incoming-call .answer');
    await Promise.all(pages.map(audible));
    for (const p of pages) {
      const seats = await p.evaluate(() => window.diagnostics.seats);
      assert(seats[0] && seats.length === 2 && seats[0] === seats[1]);
      assert.equal(await p.locator('.rtc-faces .rtc-tile').count(), 2);
    }
    console.log('Both join replies recovered the original participants');
    const leader = (await a.evaluate(() => window.pc.localDescription.type === 'offer')) ? a : b;
    const follower = leader === a ? b : a;
    // Lose all three restart offers. A request on the answering side must
    // reset the retry allowance on the offerer as well.
    await leader.evaluate(() => {
      window.diagnostics.dropOffers = true;
      window.diagnostics.offers = 0;
    });
    for (const p of pages)
      await p.evaluate(() => {
        Object.defineProperty(window.pc, 'iceConnectionState', { value: 'failed', configurable: true });
        window.pc.dispatchEvent(new Event('iceconnectionstatechange'));
      });
    await Promise.all(pages.map((p) => p.waitForSelector('[data-rtc=recover]:visible', { timeout: 44000 })));
    assert.equal(await leader.evaluate(() => window.diagnostics.offers), 3);
    await leader.evaluate(() => {
      window.diagnostics.dropOffers = false;
    });
    await follower.evaluate(() => {
      window.diagnostics.stale = true;
    });
    for (const p of pages)
      await p.evaluate(() => {
        delete window.pc.iceConnectionState;
      });
    await follower.click('[data-rtc=recover]');
    await leader.waitForFunction(
      () => window.diagnostics.offers === 4 && window.pc.signalingState === 'stable'
    );
    assert.equal(await follower.evaluate(() => window.diagnostics.manualRequests), 1);
    await Promise.all(pages.map(audible));
    console.log('Manual retry after exhausted offers restored two-way playback');
    // Keep outgoing media flowing during a stuck long poll. The next request
    // must pick up the missed state without ending or rejoining the room.
    await a.evaluate(() => {
      window.diagnostics.blockOne = true;
    });
    await b.click('[data-rtc=hand]');
    await a.waitForFunction(() => window.diagnostics.blocked);
    await b.click('[data-rtc=mic]');
    await a.waitForFunction(() => window.diagnostics.afterTimeout > 0, null, { timeout: 25500 });
    await a.waitForSelector('.rtc-tile[data-local=false].rtc-muted', { state: 'attached' });
    await b.click('[data-rtc=mic]');
    await a.waitForSelector('.rtc-tile[data-local=false].rtc-muted', { state: 'detached' });
    await Promise.all(pages.map(audible));
    assert.equal(await a.evaluate(() => window.diagnostics.aborted), 1);
    await a.click('[data-rtc=leave]');
    await b.waitForSelector('#rtc-window', { state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('Long-poll timeout retained media and recovered missed mute state');
  } finally {
    await browser?.close();
    server.kill('SIGINT');
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
