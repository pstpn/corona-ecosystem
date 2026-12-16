// Real RTCPeerConnections, isolated users and synthetic tracks only.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process'),
  { once } = require('node:events');
const path = require('node:path'),
  assert = require('node:assert/strict');
let browser, server;
const pages = [];
const shot = async (p, id) => {
  if (process.env.QA) await p.screenshot({ path: path.join(process.env.QA, id + '.png') });
};
const rpc = async (p, url, value) => {
  const response = await p.request.post(url, { data: value });
  assert.ok(response.ok(), url);
  return response.json();
};
const click = (p, id) => p.click('[data-rtc="' + id + '"]');
const audioStats = async (page) =>
  page.evaluate(async () => {
    const items = [];
    for (const pc of window.rtcPeers)
      if (pc.connectionState === 'connected') {
        const stats = await pc.getStats();
        const inbound = [];
        stats.forEach((s) => {
          if (s.type === 'inbound-rtp') inbound.push([s.kind, s.bytesReceived, s.framesDecoded || 0]);
        });
        items.push(inbound);
      }
    return items;
  });
async function waitForMedia(page, count, video) {
  const end = Date.now() + 15000;
  for (;;) {
    const links = await audioStats(page);
    if (
      links.length >= count &&
      links[0].some((track) => track[0] === 'audio' && track[1] > 200) &&
      (!video || links[0].some((t) => t[0] === 'video' && t[2] > 1))
    )
      return links;
    if (Date.now() > end) throw new Error('No decoded media: ' + JSON.stringify(links));
    await page.waitForTimeout(140);
  }
}
(async () => {
  try {
    server = spawn(
      path.resolve(process.env.CORONA_BINARY || './corona'),
      [
        '-demo',
        '-listen',
        '127.0.0.1:0',
        ...(process.env.RELAY ? ['-relay-ip', '127.0.0.1', '-relay-bind', '127.0.0.1:0', '-relay-only'] : []),
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    );
    const [buf] = await once(server.stdout, 'data');
    const origin = buf.toString().match(/http:\/\/[^\s]+/)[0],
      api = origin + '/api/v1';
    browser = await chromium.launch({
      channel: process.env.CHROME_CHANNEL || undefined,
      args: [
        '--enable-unsafe-swiftshader',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--mute-audio',
      ],
    });
    const errors = [];
    for (const [w, h] of [
      [1440, 900],
      [390, 844],
      [900, 750],
      ...(process.env.FULL_CALL
        ? [
            [320, 640],
            [820, 1024],
            [1240, 810],
          ]
        : []),
    ]) {
      const p = await browser.newPage({ viewport: { width: w, height: h }, serviceWorkers: 'block' });
      pages.push(p);
      p.setDefaultTimeout(10500);
      p.on('pageerror', (e) => {
        errors.push(e.message);
        console.error(e.message);
      });
      p.on('console', (m) => {
        if (m.type() === 'warning' && !m.text().includes('WebGL')) console.log(m.text().slice(0, 130));
      });
      await p.addInitScript((tcpOnly) => {
        window.rtcPeers = [];
        const Native = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Native {
          constructor(...p) {
            if (tcpOnly) {
              p[0].iceServers = p[0].iceServers.map((server) => ({
                ...server,
                urls: server.urls.filter((url) => url.endsWith('?transport=tcp')),
              }));
            }
            super(...p);
            window.rtcPeers.push(this);
          }
        };
        // A test card stands in for a desktop. It is the only shareable stream here.
        navigator.mediaDevices.getDisplayMedia = async () => {
          const c = document.createElement('canvas');
          c.width = 640;
          c.height = 320;
          const ctx = c.getContext('2d');
          const timer = setInterval(() => {
            if (!stream.active) {
              clearInterval(timer);
              return;
            }
            ctx.fillStyle = '#153040';
            ctx.fillRect(0, 0, 640, 320);
            ctx.font = '36px sans-serif';
            ctx.fillStyle = '#fff';
            ctx.fillText('Shared canvas', 42, 145);
            ctx.fillRect((Date.now() / 9) % 615, 199, 22, 22);
          }, 80);
          const stream = c.captureStream(12);
          window.testCapture = stream;
          return stream;
        };
      }, Boolean(process.env.TCP_ONLY));
    }
    const [a, b, c] = pages;
    await rpc(a, api + '/demo', {});
    for (const [p, name] of [
      [b, 'Ada'],
      [c, 'Jon'],
      ...pages.slice(3).map((page, i) => [page, ['Tess', 'Nora', 'Mika'][i]]),
    ]) {
      const { invite } = await rpc(a, api + '/spaces/1/invites', {});
      await rpc(p, api + '/register', { invite, handle: name, name, password: 'a local test password' });
    }
    await Promise.all(pages.map((p) => p.goto(origin + '/calls?space=1')));
    for (const p of pages) await p.waitForSelector('.calls-cover');
    await a.waitForTimeout(500);
    await shot(a, 'calls');
    await shot(b, 'calls-phone');
    await a.click('[data-action=video]');
    await a.waitForSelector('.rtc-tile.rtc-visible');
    await b.waitForSelector('.live-row');
    await b.click('.live-row');
    await click(b, 'audio');
    console.log('Audio and video received', JSON.stringify(await waitForMedia(b, 1, true)));
    console.log('Audio received', JSON.stringify(await waitForMedia(a, 1, false)));
    await b.waitForSelector('.rtc-stack[data-total="2"]');
    const tiles = await b
      .locator('.rtc-tile')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    assert.ok(tiles[1].top > tiles[0].bottom && tiles[0].width > 320, 'stack two feeds on phones');
    await b.click('.rtc-visible .rtc-focus');
    await b.waitForSelector('.rtc-featured .rtc-focus[aria-pressed=true]');
    await b.keyboard.press('Escape');
    await b.waitForSelector('.rtc-featured', { state: 'detached' });
    await b.waitForSelector('#rtc-window[open]');
    if (process.env.RELAY) {
      const route = await a.evaluate(async () => {
        const s = await window.rtcPeers[0].getStats();
        let pair;
        s.forEach((v) => {
          if (v.type === 'transport' && v.selectedCandidatePairId) pair = s.get(v.selectedCandidatePairId);
        });
        return pair
          ? [s.get(pair.localCandidateId)?.candidateType, s.get(pair.remoteCandidateId)?.candidateType]
          : [];
      });
      assert.deepEqual(route, ['relay', 'relay']);
      console.log('Verified selected pair:', route);
    }
    for (const p of [a, b]) {
      await click(p, 'details');
      await p.waitForFunction(
        (route) => document.querySelector('.rtc-links li span')?.textContent === route,
        process.env.RELAY ? 'Via TURN' : 'Direct link'
      );
      assert(!(await p.locator('.rtc-details').evaluate((e) => e.scrollWidth > e.clientWidth)));
      await shot(p, p === a ? 'call-details' : 'call-details-phone');
      await p.keyboard.press('Escape');
      await p.waitForSelector('.rtc-details', { state: 'hidden' });
      await p.waitForSelector('#rtc-window[open]');
    }
    if (!process.env.RELAY) {
      const leader = (await a.evaluate(() => window.rtcPeers[0].localDescription.type === 'offer')) ? a : b;
      await leader.evaluate(() => {
        const pc = window.rtcPeers[0];
        window.originalDescription = pc.localDescription.sdp.match(/^a=ice-ufrag:.+$/m)[0];
        window.restarts = 0;
        const offer = pc.createOffer.bind(pc);
        pc.createOffer = (opts) => {
          if (opts?.iceRestart) window.restarts++;
          return offer(opts);
        };
        // Browsers can report both events for one interrupted path.
        Object.defineProperty(pc, 'iceConnectionState', { value: 'failed', configurable: true });
        pc.dispatchEvent(new Event('iceconnectionstatechange'));
        pc.dispatchEvent(new Event('connectionstatechange'));
        delete pc.iceConnectionState;
      });
      await leader.waitForFunction(() => {
        const pc = window.rtcPeers[0];
        return (
          pc.signalingState === 'stable' &&
          pc.connectionState === 'connected' &&
          !pc.localDescription.sdp.includes(window.originalDescription)
        );
      });
      assert.equal(await leader.evaluate(() => window.restarts), 1);
      await waitForMedia(b, 1, true);
      console.log('Duplicate failure notifications triggered a single negotiated ICE restart');
      const inputs = a.locator('.rtc-inputs select');
      await click(a, 'details');
      await a.waitForFunction(() => document.querySelector('.rtc-inputs select')?.options.length > 1);
      const selection = await inputs.first().evaluate((s) => (s.selectedIndex === 0 ? 1 : 0));
      await inputs.first().selectOption({ index: selection });
      await a.waitForFunction(
        (target) =>
          document.querySelector('.rtc-inputs select')?.selectedIndex === target &&
          !document.querySelector('.rtc-inputs select')?.disabled,
        selection
      );
      await a.keyboard.press('Escape');
      await waitForMedia(b, 1, true);
    }
    await click(a, 'saver');
    await a.waitForSelector('[data-rtc=saver][aria-pressed=true]');
    const maxRate = (p) =>
      p.evaluate(
        () =>
          window.rtcPeers[0]
            .getSenders()
            .find((s) => s.track?.kind === 'video')
            ?.getParameters().encodings?.[0]?.maxBitrate
      );
    await a.waitForFunction(() =>
      window.rtcPeers[0]
        .getSenders()
        .some((s) => s.track?.kind === 'video' && s.getParameters().encodings?.[0]?.maxBitrate === 300000)
    );
    assert.equal(await maxRate(a), 300000);
    await click(a, 'saver');
    await a.waitForFunction(() =>
      window.rtcPeers[0]
        .getSenders()
        .some((s) => s.track?.kind === 'video' && s.getParameters().encodings?.[0]?.maxBitrate === 1350000)
    );
    console.log('Camera caps changed from 300 kbit/s to 1.35 Mbit/s');
    await click(b, 'camera');
    await waitForMedia(a, 1, true);
    await click(a, 'mic');
    await a.waitForSelector('[data-rtc=mic][aria-pressed=false]');
    await b.waitForFunction(() => document.querySelector('.rtc-tile.rtc-muted') !== null);
    await click(a, 'mic');
    await click(a, 'display');
    await b.waitForSelector('.rtc-casting');
    await b.click('.rtc-casting .rtc-focus');
    await b.waitForSelector('.rtc-featured.rtc-casting');
    const bounds = await b.evaluate(() => {
      const stage = document.querySelector('.rtc-stage').getBoundingClientRect();
      const display = document.querySelector('.rtc-featured video');
      return [
        display.offsetWidth >= stage.width - 1,
        display.offsetHeight >= stage.height - 1,
        getComputedStyle(display).objectFit,
      ];
    });
    assert.deepEqual(bounds, [true, true, 'contain']);
    await shot(b, 'screen-enlarged');
    await click(a, 'display');
    await b.waitForSelector('.rtc-featured', { state: 'detached' });
    assert.equal(await b.locator('.rtc-tile[inert]').count(), 0);
    console.log('Portrait layout, enlarge, Escape and automatic grid restoration passed');
    assert.equal(await a.evaluate(() => window.testCapture.getTracks()[0].readyState), 'ended');
    await c.click('.live-row');
    await click(c, 'listen');
    await waitForMedia(c, 2, false);
    await a.waitForSelector('.rtc-stage[data-total="3"]');
    await shot(a, 'call-grid');
    if (process.env.FULL_CALL) {
      for (const p of pages.slice(3)) {
        await p.click('.live-row');
        await click(p, 'audio');
      }
      for (const p of pages) {
        await p.waitForFunction(
          () => window.rtcPeers.filter((pc) => pc.connectionState === 'connected').length === 5,
          null,
          { timeout: 24000 }
        );
        await p.waitForSelector('.rtc-stage[data-total="6"]');
        await p.waitForFunction(async () => {
          let received = 0;
          for (const pc of window.rtcPeers) {
            const report = await pc.getStats();
            report.forEach((v) => {
              if (v.type === 'inbound-rtp' && v.kind === 'audio' && v.bytesReceived > 0) received++;
            });
          }
          return received >= 4;
        });
      }
      await shot(a, 'six');
      await shot(pages[3], 'six-phone');
      for (const p of pages.slice(3)) await click(p, 'leave');
      await a.waitForSelector('.rtc-stage[data-total="3"]');
      console.log(
        'Six people, fifteen peer connections and at least four received audio streams each passed'
      );
    }
    await click(c, 'leave');
    await a.waitForSelector('.rtc-stage[data-total="2"]');
    await click(b, 'camera');
    await a.waitForFunction(() => [...document.querySelectorAll('.rtc-visible')].length === 0);
    await shot(a, 'voice-grid');
    await shot(b, 'voice-grid-phone');
    await click(a, 'shrink');
    await a.click('[data-nav=chat]');
    await a.click('#return-call');
    await click(a, 'leave');
    await b.waitForSelector('.rtc-stage[data-total="1"]');
    await click(b, 'leave');
    await a.waitForTimeout(500);
    for (const p of pages)
      assert.ok(
        await p.evaluate(() =>
          window.rtcPeers.every(
            (pc) =>
              pc.connectionState === 'closed' &&
              pc.getSenders().every((s) => !s.track || s.track.readyState === 'ended')
          )
        )
      );
    assert.deepEqual((await (await a.request.get(api + '/spaces/1/calls')).json()).calls, []);
    if (!process.env.RELAY) {
      let delayed = false;
      await b.route('**/rooms/*/call', async (route) => {
        if (!delayed && route.request().postDataJSON().action === 'leave') {
          delayed = true;
          await new Promise((resolve) => setTimeout(resolve, 750));
        }
        await route.continue();
      });
      for (let i = 0; i < 2; i++) {
        await b.click('[data-action=audio]');
        await b.waitForSelector('.rtc-stage[data-total="1"]');
        await click(b, 'leave');
      }
      assert(delayed, 'the first hangup should be delayed');
      await b.waitForFunction(
        async () => !(await (await fetch('/api/v1/spaces/1/calls')).json()).calls.length
      );
      console.log('Rapid rejoin while the previous hangup was in flight passed');
    }
    assert.deepEqual(errors, []);
    console.log(
      'Three participants, camera changes, mic, synthetic screen share, minimize, leave and track cleanup passed'
    );
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
    for (const [i, p] of pages.entries())
      if (!p.isClosed()) {
        await shot(p, 'call-err-' + i).catch(() => {});
        console.log(
          'client',
          i,
          await p
            .evaluate(() => ({
              status: document.querySelector('.rtc-state')?.textContent,
              error: document.querySelector('.rtc-notice')?.textContent,
              peers: (window.rtcPeers || []).map((pc) => [
                pc.connectionState,
                pc.signalingState,
                pc.iceConnectionState,
              ]),
            }))
            .catch(() => {})
        );
      }
  } finally {
    if (browser) await browser.close();
    if (server && server.exitCode === null) {
      server.kill('SIGINT');
      await once(server, 'exit');
    }
  }
})();
