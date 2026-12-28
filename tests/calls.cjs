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
async function verifyLandscape(room) {
  const prior = room.viewportSize();
  for (const [width, height] of [
    [568, 320],
    [852, 393],
  ]) {
    await room.setViewportSize({ width, height });
    await room.waitForFunction(() => !document.querySelector('.rtc-stage').classList.contains('rtc-stack'));
    const layout = await room.evaluate(() => {
      const all = (query) => Array.from(document.querySelectorAll(query));
      const buttons = all('.rtc-bottom button').filter((button) => button.getClientRects().length);
      const screens = all('.rtc-screens video').map((v) => {
        const area = v.getBoundingClientRect();
        const scale = Math.min(area.width / v.videoWidth, area.height / v.videoHeight);
        return Math.round(v.videoWidth * scale);
      });
      const namesClear = all('.rtc-faces .rtc-tile:not(.rtc-visible)').every((view) => {
        const label = view.querySelector('.rtc-label').getBoundingClientRect();
        const avatar = view.querySelector('.rtc-portrait span').getBoundingClientRect();
        return label.top >= avatar.bottom - 1;
      });
      const reachable = buttons.every((button) => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return rect.width >= 44 && rect.height >= 44 && button.contains(hit);
      });
      return { screens, namesClear, reachable, count: buttons.length };
    });
    assert.equal(layout.count, 6);
    assert(layout.reachable && layout.namesClear, JSON.stringify(layout));
    assert(layout.screens.length === 2 && layout.screens.every((w) => w >= 200), JSON.stringify(layout));
  }
  await room.setViewportSize(prior);
  await room.waitForFunction(() => document.querySelector('.rtc-stage').classList.contains('rtc-stack'));
}

async function measureShares(viewer, participants) {
  if (!process.env.SHARE_SECONDS) return;
  const seconds = Number(process.env.SHARE_SECONDS);
  assert(Number.isInteger(seconds) && seconds >= 3 && seconds <= 600);
  if (process.env.ALL_CAMERAS === '1')
    return require('./shared-video.cjs')(pages.slice(0, participants), seconds);
  const counters = () =>
    viewer.evaluate(async () => {
      const streams = [];
      const video = new Map(
        [...document.querySelectorAll('.rtc-visible video')].map((el) => [
          el.srcObject.getVideoTracks()[0].id,
          el.closest('.rtc-screens') ? 'screen' : 'camera',
        ])
      );
      for (const pc of window.rtcPeers) {
        for (const row of (await pc.getStats()).values()) {
          if (row.type !== 'inbound-rtp' || row.kind !== 'video' || !video.has(row.trackIdentifier)) continue;
          streams.push({
            id: row.trackIdentifier,
            role: video.get(row.trackIdentifier),
            frames: row.framesDecoded,
            bytes: row.bytesReceived,
            t: row.timestamp,
            frozen: row.totalFreezesDuration || 0,
            width: row.frameWidth,
            height: row.frameHeight,
          });
        }
      }
      return streams;
    });
  await viewer.waitForTimeout(1400);
  const start = await counters();
  // A start/end sample alone can hide a stalled or replaced stream. Long runs
  // also cover idle timeouts and the two-minute regression reported on mobile.
  let end = start;
  let audio = await audioStats(viewer);
  for (let elapsed = 0; elapsed < seconds; elapsed += 10) {
    await viewer.waitForTimeout(Math.min(10, seconds - elapsed) * 1000);
    const sample = await counters();
    assert.equal(sample.length, 4);
    for (const track of sample) {
      const old = end.find((other) => other.id === track.id);
      assert(old && track.frames > old.frames, track.role + ' stopped decoding');
    }
    const next = await audioStats(viewer);
    assert.equal(next.length, participants - 1);
    for (const [i, streams] of next.entries()) {
      const bytes = (list) => list.find(([kind]) => kind === 'audio')?.[1] || 0;
      assert(bytes(streams) > bytes(audio[i]), 'inbound audio stopped');
    }
    end = sample;
    audio = next;
  }
  assert.equal(end.length, 4);
  const rows = end.map((to) => {
    const from = start.find((ref) => ref.id === to.id);
    assert(from && to.frames > from.frames, 'every presentation and camera must keep decoding');
    const duration = (to.t - from.t) / 1000;
    return {
      role: to.role,
      width: to.width,
      height: to.height,
      fps: Number(((to.frames - from.frames) / duration).toFixed(2)),
      rateKbps: Math.round(((to.bytes - from.bytes) * 0.008) / duration),
      freezeMs: Math.round((to.frozen - from.frozen) * 1000),
    };
  });
  console.log('Presentations', JSON.stringify({ participants, seconds, rows }));
}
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
        // All the peers run on this host. A VPN or a restricted LAN can
        // prevent the browser from reaching its own interface address.
        '--allow-loopback-in-peer-connection',
        '--enable-unsafe-swiftshader',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--mute-audio',
        ...(process.env.CAMERA_CHART
          ? ['--use-file-for-fake-video-capture=' + path.resolve(process.env.CAMERA_CHART)]
          : []),
        ...(process.env.SHARE_SECONDS
          ? ['--disable-background-timer-throttling', '--disable-renderer-backgrounding']
          : []),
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
          c.width = 1280;
          c.height = 720;
          const ctx = c.getContext('2d');
          const timer = setInterval(() => {
            if (!stream.active) {
              clearInterval(timer);
              return;
            }
            ctx.fillStyle = innerWidth > 1100 ? '#194742' : '#593152';
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.font = '54px sans-serif';
            ctx.fillStyle = '#fff';
            ctx.fillText(innerWidth > 1100 ? 'Meeting notes' : 'Photo walk', 72, 131);
            ctx.font = '25px sans-serif';
            for (let n = 0; n < 11; n++)
              ctx.fillText(
                'Section ' + (n + 1) + '    Plan the evening walk and pack the camera kit.',
                74,
                208 + 36 * n
              );
            ctx.fillRect((Date.now() / 7) % 1220, 636, 60, 8);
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
    assert.equal(await a.locator('[data-action=video]').count(), 0);
    await a.click('[data-action=audio]');
    await a.waitForSelector('[data-rtc=camera][aria-pressed=false]');
    await click(a, 'camera');
    await a.waitForSelector('.rtc-tile.rtc-visible');
    await b.waitForSelector('.live-row');
    // Simulate a denied mobile permission, followed by a device that can
    // only satisfy the browser's default audio constraints.
    await b.evaluate(() => {
      const devices = navigator.mediaDevices;
      const original = devices.getUserMedia.bind(devices);
      window.attempts = [];
      devices.getUserMedia = async (constraints) => {
        window.attempts.push(constraints);
        if (window.attempts.length === 1) throw new DOMException('Denied', 'NotAllowedError');
        if (window.attempts.length === 2) throw new DOMException('Constraints', 'OverconstrainedError');
        devices.getUserMedia = original;
        return original(constraints);
      };
    });
    await b.click('.live-row');
    await b.locator('.rtc-lobby p').filter({ hasText: 'Allow microphone access' }).waitFor();
    assert.equal(await b.evaluate(() => window.attempts.length), 1);
    await click(b, 'audio');
    console.log('Audio and video received', JSON.stringify(await waitForMedia(b, 1, true)));
    console.log('Audio received', JSON.stringify(await waitForMedia(a, 1, false)));
    assert.deepEqual(await b.evaluate(() => window.attempts[2]), { audio: true, video: false });
    assert.equal(
      await b.locator('.rtc-relay').textContent(),
      process.env.RELAY ? 'TURN relay configured' : 'No TURN relay configured'
    );
    await b.waitForSelector('.rtc-stack[data-total="2"]');
    const negotiating = await b.evaluate(() => {
      const peer = window.rtcPeers[0];
      // ICE may finish before the secure media transport is ready.
      Object.defineProperty(peer, 'connectionState', { value: 'connecting', configurable: true });
      try {
        peer.dispatchEvent(new Event('iceconnectionstatechange'));
        return document.querySelector('.rtc-state').textContent;
      } finally {
        delete peer.connectionState;
        peer.dispatchEvent(new Event('connectionstatechange'));
      }
    });
    assert.equal(negotiating, 'Reconnecting…');
    assert.equal(await b.locator('.rtc-state').textContent(), 'Connected · 2');
    const tiles = await b
      .locator('.rtc-tile')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    assert.ok(
      tiles[1].width > 320 && tiles[1].height > 500 && tiles[0].width === 0,
      'remote fills the stage while local camera is off'
    );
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
      const mic = a.locator('.rtc-device').first();
      await click(a, 'settings');
      await shot(a, 'audio-settings');
      await a.waitForSelector('.rtc-device:enabled');
      const prior = await mic.getAttribute('data-index');
      const list = await mic.getAttribute('aria-haspopup');
      await mic.click();
      if (list) await a.locator('.rtc-option[aria-pressed=false]').first().click();
      await a.waitForFunction((old) => {
        const el = document.querySelector('.rtc-device');
        return el && !el.disabled && el.dataset.index !== old;
      }, prior);
      await a.keyboard.press('Escape');
      await waitForMedia(b, 1, true);
    }
    await click(a, 'settings');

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
    await a.keyboard.press('Escape');
    console.log('Camera caps changed from 300 kbit/s to 1.35 Mbit/s');
    await click(b, 'camera');
    await waitForMedia(a, 1, true);
    // A one-to-one self view must not cover the same area for the entire call.
    const preview = b.getByRole('button', { name: 'Move my preview' });
    const frame = await preview.boundingBox();
    assert(frame.x > 195);
    await b.mouse.move(frame.x + 18, frame.y + 25);
    await b.mouse.down();
    await b.mouse.move(42, frame.y + 32, { steps: 10 });
    await b.mouse.up();
    await b.waitForFunction(() => document.querySelector('.rtc-move').getBoundingClientRect().x < 50);
    await preview.press('Enter');
    await b.waitForFunction(() => document.querySelector('.rtc-move').getBoundingClientRect().x > 195);
    await b.waitForSelector('[data-rtc=camera][aria-pressed=true]');
    await a.evaluate(() => {
      window.controlIcons = ['mic', 'camera', 'display'].map((id) =>
        document.querySelector('[data-rtc="' + id + '"] svg')
      );
    });
    await click(a, 'mic');
    await a.waitForSelector('[data-rtc=mic][aria-pressed=false]');
    await b.waitForFunction(() => document.querySelector('.rtc-tile.rtc-muted') !== null);
    await click(a, 'mic');
    await click(a, 'display');
    await b.waitForSelector('.rtc-casting');
    assert.equal(await preview.isVisible(), false);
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
    await b.locator('.rtc-featured .rtc-focus').focus();
    await click(a, 'display');
    await b.waitForSelector('.rtc-featured', { state: 'detached' });
    await b.waitForSelector('[data-rtc=mic]:focus');
    assert.equal(await b.locator('.rtc-tile[inert]').count(), 0);
    console.log('Portrait layout, enlarge, Escape and automatic grid restoration passed');
    assert.equal(await a.evaluate(() => window.testCapture.getTracks()[0].readyState), 'ended');
    await c.click('[data-action=listen]');
    await waitForMedia(c, 2, false);
    await a.waitForSelector('.rtc-stage[data-total="3"]');
    await shot(a, 'call-grid');
    // Keep two independent camera senders live, even when both owners
    // present. The third participant must decode all four video tracks.
    if (process.env.MOVING_SHARES === '1') {
      const moving = require('./moving-shares.cjs');
      await Promise.all([a, b].map((page, i) => page.evaluate(moving, i)));
      console.log('Presenting a scrolling document and moving shapes at 24 fps');
    }
    await Promise.all([a, b].map((p) => click(p, 'display')));
    for (const p of [a, b, c]) {
      await p.waitForSelector('.rtc-stage[data-shares="2"]');
      await p.waitForFunction(
        () =>
          document.querySelectorAll('.rtc-screens .rtc-visible').length === 2 &&
          document.querySelectorAll('.rtc-faces .rtc-visible').length === 2 &&
          [...document.querySelectorAll('.rtc-visible video')].every((v) => v.videoWidth && !v.paused)
      );
      assert.equal(
        await p.locator('.rtc-screens video').evaluateAll((nodes) => nodes.every((v) => v.muted)),
        true
      );
      assert.equal(await p.locator('.rtc-faces .rtc-tile').count(), 3);
      assert(
        await p.locator('.rtc-faces .rtc-tile').evaluateAll((nodes) =>
          nodes.every((node) => {
            const r = node.getBoundingClientRect();
            return r.width >= 48 && r.height >= 48 && r.bottom <= innerHeight + 1;
          })
        ),
        'Camera strip has visible dimensions'
      );
    }
    await c.waitForFunction(
      async () => {
        const decoded = await Promise.all(
          window.rtcPeers.map(
            async (pc) =>
              [...(await pc.getStats()).values()].filter(
                (r) => r.type === 'inbound-rtp' && r.kind === 'video' && r.framesDecoded > 2
              ).length
          )
        );
        return decoded.filter((n) => n === 2).length === 2;
      },
      null,
      { timeout: 20000 }
    );
    for (const p of [a, b]) {
      await p.waitForFunction(() =>
        window.rtcPeers
          .filter((pc) => pc.connectionState === 'connected')
          .every((pc) => {
            const tracks = pc.getSenders().filter((s) => s.track?.kind === 'video');
            const budget = tracks.map((s) => s.getParameters().encodings?.[0]?.maxBitrate);
            return tracks.length === 2 && budget.every((b) => b > 0) && budget[0] + budget[1] <= 1150000;
          })
      );
      assert(await p.isEnabled('[data-rtc=camera]'));
    }
    await measureShares(c, 3);
    await shot(a, 'presenters');
    await shot(b, 'presenters-phone');
    await shot(c, 'presenters-viewer');
    await c.evaluate(() => {
      window.initialScreens = [...document.querySelectorAll('.rtc-screens video')].map((video) => ({
        video,
        stream: video.srcObject,
      }));
    });
    await click(a, 'camera');
    await c.waitForFunction(
      () =>
        document.querySelectorAll('.rtc-faces .rtc-visible').length === 1 &&
        document.querySelectorAll('.rtc-screens .rtc-visible').length === 2
    );
    await c.waitForFunction(() =>
      [...document.querySelectorAll('.rtc-faces .rtc-tile:not(.rtc-visible) video')].every(
        (v) => !v.srcObject
      )
    );
    await click(a, 'camera');
    await c.waitForFunction(() => {
      const resumed = [...document.querySelectorAll('.rtc-faces .rtc-visible video')];
      return resumed.length === 2 && resumed.every((v) => v.videoWidth > 0 && !v.paused);
    });
    // While the viewer is already operating a call control, a remote stop
    // should not redirect their next keypress to another presentation.
    const presenterID = await a.locator('.rtc-screens [data-local=true]').getAttribute('data-peer');
    assert(presenterID);
    await c.locator('.rtc-screens [data-peer="' + presenterID + '"] .rtc-focus').click();
    await c.waitForSelector('.rtc-featured.rtc-casting');
    await c.locator('[data-rtc=leave]').focus();
    await a.evaluate(() => {
      const track = window.testCapture.getVideoTracks()[0];
      track.stop();
      track.dispatchEvent(new Event('ended'));
    });
    await c.waitForSelector('.rtc-stage[data-shares="1"]');
    assert(await c.locator('[data-rtc=leave]:focus').count(), 'remote stop preserved call controls');
    assert.equal(await c.locator('.rtc-featured').count(), 0);
    assert(
      await c.evaluate(() => {
        const screen = document.querySelector('.rtc-screens video');
        return window.initialScreens.every(({ video, stream }) =>
          video === screen
            ? video.srcObject === stream && !video.paused
            : !video.isConnected && video.srcObject === null
        );
      }),
      'Only the remaining presentation stays attached'
    );
    assert.equal(await c.locator('.rtc-faces .rtc-visible').count(), 2);
    await click(b, 'display');
    await c.waitForSelector('.rtc-stage[data-shares="0"]');
    assert(
      await a.evaluate(() => {
        const current = ['mic', 'camera', 'display'].map((id) =>
          document.querySelector('[data-rtc="' + id + '"] svg')
        );
        const held = window.controlIcons.every((icon, i) => icon && icon === current[i]);
        delete window.controlIcons;
        return held;
      }),
      'button feedback survived toggling the microphone, camera and two screen shares'
    );
    assert(
      await c.evaluate(() => {
        const stopped = window.initialScreens.every(({ video }) => !video.isConnected && !video.srcObject);
        delete window.initialScreens;
        return stopped;
      }),
      'No stopped presentation is retained during the transition'
    );
    console.log(
      'Two simultaneous screen shares, two cameras, four decoded videos and independent stop passed'
    );
    if (process.env.FULL_CALL) {
      await Promise.all([a, b].map((p) => click(p, 'display')));
      for (const p of pages.slice(3)) {
        await p.click('.live-row');
        await p.waitForSelector('[data-rtc=leave]:visible', { timeout: 24000 });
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
      for (const p of pages) {
        await p.waitForFunction(
          () =>
            document.querySelectorAll('.rtc-visible video').length === 4 &&
            [...document.querySelectorAll('.rtc-visible video')].every((video) => video.videoWidth > 0),
          null,
          { timeout: 20000 }
        );
        const controls = await p.locator('.rtc-bottom button:visible').evaluateAll((nodes) =>
          nodes.map((button) => {
            const rect = button.getBoundingClientRect();
            return { y: Math.round(rect.top + rect.height / 2), width: rect.width, height: rect.height };
          })
        );
        assert(
          controls.every(({ width, height }) => width >= 44 && height >= 44),
          'Call controls need touch-sized targets'
        );
        if (controls.length <= 6)
          assert.equal(new Set(controls.map((c) => c.y)).size, 1, 'Keep hang up on the same row');
      }
      // The grid needs two smaller slides. Enlarging one must leave the
      // other alone, without replacing the call or losing the camera strip.
      await c.waitForFunction(
        () =>
          [...document.querySelectorAll('.rtc-screens video')].filter(
            (v) => v.videoHeight > 0 && v.videoHeight <= 540
          ).length === 2
      );
      // A tiny speaking avatar should not allocate a full-size canvas.
      await c.waitForFunction(() => {
        const rings = [...document.querySelectorAll('.rtc-faces .rtc-voice')].filter(
          (el) => el.getBoundingClientRect().width > 0
        );
        return rings.length > 0 && rings.every((el) => el.width < 300 && el.width === el.height);
      });
      await measureShares(c, 6);
      await c.locator('.rtc-screens .rtc-focus').first().click();
      await c.waitForFunction(
        () =>
          document.querySelector('.rtc-featured video')?.videoHeight >= 720 &&
          document.querySelector('.rtc-screens .rtc-tile:not(.rtc-featured) video')?.videoHeight <= 540,
        null,
        { timeout: 16000 }
      );
      await c.keyboard.press('Escape');
      await c.waitForFunction(
        () =>
          [...document.querySelectorAll('.rtc-screens video')].filter(
            (v) => v.videoHeight > 0 && v.videoHeight <= 540
          ).length === 2
      );
      console.log('Selected screen restored 720p independently and returned to the grid');
      await shot(a, 'six');
      await shot(pages[3], 'six-phone');
      await verifyLandscape(pages[3]);
      // A third camera uses a thumbnail while both screens are open.
      // Only the viewer asking for the full camera should receive it.
      const owner = pages[3];
      const id = await owner.locator('.rtc-faces [data-local="true"]').getAttribute('data-peer');
      const seat = '.rtc-faces .rtc-tile[data-peer="' + id + '"]';
      await click(owner, 'camera');
      // A shared test camera can supply 320×240 even when asked for 640×360.
      // Compare against the live source. Never count an unchanged tile as a win.
      const source = owner.locator(seat + '.rtc-visible video');
      const readSource = () =>
        source.evaluate((el) => {
          const track = el.srcObject.getVideoTracks()[0];
          const { width, height } = track.getSettings();
          return { id: track.id, edge: Math.min(width, height) };
        });
      const original = await readSource();
      assert(original.edge > 180, 'camera must have detail beyond the thumbnail');
      const expectSize = (viewer, large) =>
        viewer.waitForFunction(
          ([selector, large, full]) => {
            const video = document.querySelector(selector + '.rtc-visible video');
            const edge = Math.min(video?.videoWidth || 0, video?.videoHeight || 0);
            return large ? edge > 180 && edge >= full - 2 : edge > 0 && edge <= 180;
          },
          [seat, large, Math.min(original.edge, 360)],
          { timeout: 17000 }
        );
      await Promise.all([expectSize(a, false), expectSize(c, false)]);
      await c.locator(seat + ' .rtc-focus').click();
      await expectSize(c, true);
      await expectSize(a, false);
      await c.keyboard.press('Escape');
      await expectSize(c, false);
      assert.deepEqual(await readSource(), original, 'remote focus must not change capture');
      await click(owner, 'camera');
      await c.waitForSelector(seat + '.rtc-visible', { state: 'detached' });
      console.log('The focused camera returned to full size without enlarging other receivers');
      // A presenter sends two videos on each of five independent links.
      // Check the settings on the actual encoders, including the switch
      // back from data saver without replacing any capture tracks.
      const checkBudget = async (saving) => {
        await a.waitForFunction((saving) => {
          const senders = window.rtcPeers
            .filter((pc) => pc.connectionState === 'connected')
            .flatMap((pc) => pc.getSenders())
            .filter((sender) => sender.track?.kind === 'video');
          const limits = senders.map((sender) => sender.getParameters().encodings?.[0]?.maxBitrate);
          if (limits.length !== 10 || !limits.every((value) => Number.isFinite(value) && value > 0))
            return false;
          const total = limits.reduce((a, b) => a + b, 0);
          return saving ? total <= 950000 : total > 950000 && total <= 4000000;
        }, saving);
      };
      await checkBudget(false);
      await click(a, 'settings');
      await click(a, 'saver');
      await checkBudget(true);
      await click(a, 'saver');
      await checkBudget(false);
      await a.keyboard.press('Escape');
      assert(await a.evaluate(() => window.testCapture.getVideoTracks()[0].readyState === 'live'));
      await Promise.all([a, b].map((p) => click(p, 'display')));
      for (const p of pages.slice(3)) await click(p, 'leave');
      await a.waitForSelector('.rtc-stage[data-total="3"]');
      console.log(
        'Six people, fifteen peer connections and at least four received audio streams each passed'
      );
    }
    await click(c, 'leave');
    await a.waitForSelector('.rtc-stage[data-total="2"]');
    await Promise.all([a, b].map((p) => click(p, 'camera')));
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
    // A second sign-in for the same account can join here or start a separate call.
    const second = await browser.newPage({ serviceWorkers: 'block', locale: 'en-US' });
    second.setDefaultTimeout(10500);
    second.on('pageerror', (error) => errors.push(error.message));
    try {
      const { id } = await rpc(a, api + '/spaces/1/rooms', { name: 'studio' });
      await rpc(second, api + '/login', { handle: 'Ada', password: 'a local test password' });
      await b.click('[data-action=audio]');
      await click(b, 'camera');
      await b.waitForSelector('.rtc-tile.rtc-visible');
      await second.goto(origin + '/calls?space=1');
      await second.click('.live-row');
      await second.waitForSelector('[data-rtc=leave]:visible');
      await click(second, 'camera');
      for (const device of [b, second]) {
        await device.waitForSelector('.rtc-stage[data-total="2"]');
        await device.locator('.rtc-top').getByText('Your other device', { exact: true }).waitFor();
        await device.waitForFunction(() =>
          [...document.querySelectorAll('.rtc-visible[data-local="false"] video')].some(
            (el) => el.muted && el.videoWidth > 0
          )
        );
      }
      await click(second, 'leave');
      await b.waitForSelector('.rtc-stage[data-total="1"]');
      await second.click('#target-room');
      await second.click('[data-action=call-room][data-id="' + id + '"]');
      assert.equal(await second.locator('#target-room').getAttribute('value'), String(id));
      await second.click('[data-action=audio]');
      await second.waitForSelector('.rtc-stage[data-total="1"]');
      const { calls } = await (await second.request.get(api + '/calls')).json();
      assert.equal(calls.length, 2);
      assert(calls.some((room) => room.room === id));
      assert.equal(calls[0].peers[0].user, calls[1].peers[0].user);
      await click(second, 'leave');
      assert(await b.locator('.rtc-visible video').isVisible());
      await click(b, 'leave');
      console.log('Same account on two devices, independent video, separate calls and hangup passed');
    } finally {
      await second.close();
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
