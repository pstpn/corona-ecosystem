// An independent desktop guest signs in through a loopback-only Nearby bridge.
// The host publishes a synthetic stream. The guest denies capture and can listen.
const browsers = require('playwright');
const { spawn } = require('node:child_process'),
  { once } = require('node:events');
const path = require('node:path'),
  assert = require('node:assert/strict');
const binary = path.resolve(process.env.CORONA_BINARY || './corona');
const processes = [],
  windows = [];
async function launch(args, input = '') {
  const server = spawn(binary, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  processes.push(server);
  server.stdin.end(input);
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Timed out starting test host')), 15000);
    server.stdout.on('data', (data) => {
      const found = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (found) {
        clearTimeout(timeout);
        resolve(found[0]);
      }
    });
    server.once('exit', () => {
      clearTimeout(timeout);
      reject(Error('Host stopped'));
    });
  });
  return url;
}
async function windowFor(engine, width) {
  const browser = await browsers[engine].launch(
    engine === 'chromium'
      ? {
          channel: process.env.CHROME_CHANNEL || undefined,
          args: [
            '--allow-loopback-in-peer-connection',
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
            '--mute-audio',
            '--enable-unsafe-swiftshader',
          ],
        }
      : // Direct and relayed test peers both live on this machine.
        // Firefox omits loopback ICE candidates unless the profile opts in.
        engine === 'firefox'
        ? {
            firefoxUserPrefs: {
              'media.peerconnection.ice.loopback': true,
              'media.navigator.streams.fake': true,
              'media.navigator.permission.fake': true,
              'media.navigator.permission.disabled': true,
              'media.volume_scale': '0.0',
            },
          }
        : {}
  );
  windows.push(browser);
  const page = await browser.newPage({ viewport: { width, height: 820 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12800);
  page.on('pageerror', (err) => console.error(engine, err.message));
  if (process.env.DEBUG_CALL) {
    page.on('response', async (res) => {
      if (!res.url().endsWith('/call')) return;
      const body = res.request().postDataJSON();
      const data = await res.json().catch(() => ({}));
      console.log(
        engine,
        body.action,
        body.data?.description?.type || '',
        res.status(),
        data.signals?.map((s) => s.data?.description?.type || 'candidate') || ''
      );
    });
  }
  page.on('console', (m) => {
    if (m.text().includes('negotiation')) console.error(m.text());
  });
  return page;
}
const post = async (p, url, data = {}) => {
  const r = await p.request.post(url, { data });
  assert.equal(r.status(), 200, url);
  return r.json();
};
(async () => {
  try {
    const host = await launch([
      '-demo',
      '-listen',
      '127.0.0.1:0',
      '-nearby',
      '127.0.0.1:0',
      ...(process.env.RELAY ? ['-relay-ip', '127.0.0.1', '-relay-bind', '127.0.0.1:0', '-relay-only'] : []),
    ]);
    const a = await windowFor('chromium', 1300);
    const api = host + '/api/v1';
    await post(a, api + '/demo');
    const people = await (await a.request.get(api + '/me')).json();
    const ticket = await post(a, api + '/spaces/1/invites');
    const guest = await launch(['-connect-stdin'], people.nearby + '#' + ticket.invite);
    const engine = process.env.GUEST || 'webkit';
    const b = await windowFor(engine, 940);
    const help = await b.request.get(guest + '/docs');
    assert.equal(help.status(), 200);
    assert.equal(help.headers()['x-corona-document'], 'guide');
    const page = await help.text();
    assert(page.includes('data-slug="calls"'));
    assert(!page.includes(ticket.invite));
    assert(!page.includes(people.nearby));
    const spec = await b.request.get(guest + '/openapi.json');
    assert.equal((await spec.json()).openapi, '3.1.0');
    await b.addInitScript((useLoopback) => {
      window.sessions = [];
      // Firefox otherwise restricts a listener to the default route even
      // when loopback is allowed. Keep one synthetic input in this disposable
      // profile, separate from the application's denied capture request.
      if (useLoopback) {
        const fake = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        window.prepareLoopback = async () => {
          const input = await fake({ audio: true, fake: true });
          window.addEventListener('pagehide', () => input.getTracks().forEach((t) => t.stop()), {
            once: true,
          });
        };
      }
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException('Denied', 'NotAllowedError');
      };
      if (!window.RTCPeerConnection) return;
      const native = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends native {
        constructor(...args) {
          super(...args);
          window.sessions.push(this);
        }
      };
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        this.muted = true;
        return play.call(this);
      };
    }, engine === 'firefox');
    await b.goto(guest + '/join#' + ticket.invite);
    await b.waitForSelector('form[data-form=register]');
    await b.fill('[name=name]', 'Anya');
    await b.fill('[name=password]', 'Temporary group passphrase');
    await b.click('.submit');
    await b.waitForSelector('.space-cover');
    await b.click('[data-action=lens]');
    await b.fill('.lens-query input', 'moonrise');
    await b.waitForSelector('.lens-hit[data-type=event]');
    await b.click('#modal [data-action=close]');
    await b.click('[data-action=switch]');
    await b.click('[data-action=space-more]');
    await b.click('[data-action=new-space]');
    await b.fill('[name=name]', 'Other Space');
    await b.click('.submit');
    await b.getByRole('heading', { name: 'Other Space' }).waitFor();
    await a.addInitScript(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const card = document.createElement('canvas');
        card.width = 800;
        card.height = 450;
        const ctx = card.getContext('2d');
        const stream = card.captureStream(10);
        const timer = setInterval(() => {
          if (!stream.active) return clearInterval(timer);
          ctx.fillStyle = '#2950bd';
          ctx.fillRect(0, 0, 800, 450);
          ctx.fillStyle = '#fff';
          ctx.fillRect((Date.now() / 8) % 760, 210, 40, 30);
        }, 100);
        return stream;
      };
    });
    await a.goto(host + '/chat?space=1&room=1');
    await a.click('[data-action=audio]');
    await b.waitForSelector('#callbar:not([hidden])');
    // The host may turn on video while a guest is pressing Join. A media
    // update must keep the original button alive until pointerup.
    const join = await b.waitForSelector('#callbar [data-action=call-join]');
    const bounds = await join.boundingBox();
    assert(bounds);
    await b.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await b.mouse.down();
    const cameraUpdate = b.waitForResponse(async (response) => {
      if (!response.url().endsWith('/api/v1/calls') || !response.ok()) return false;
      const roster = await response.json();
      return roster.calls.some((call) => call.peers.some((person) => person.camera));
    });
    await a.click('[data-rtc=camera]');
    await cameraUpdate;
    await b.evaluate(
      () => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted)))
    );
    const stable = await join.evaluate((el) => el.isConnected);
    await b.mouse.up();
    assert(stable, 'The camera update replaced a pressed Join button');
    await b.locator('.rtc-lobby p').filter({ hasText: 'Allow microphone access' }).waitFor();
    if (engine === 'firefox') await b.evaluate(() => window.prepareLoopback());
    await b.click('[data-rtc=listen]');
    await b.waitForSelector('.rtc-state.is-online', { timeout: 22000 });
    assert(
      await b.evaluate(
        () =>
          window.sessions.length > 0 &&
          window.sessions.every((pc) => pc.getSenders().every((sender) => !sender.track))
      ),
      'A listen-only guest must send no media'
    );
    let inbound = [];
    for (let turn = 0; turn < 100; turn++) {
      const snapshot = await b.evaluate(async () => {
        const report = [];
        for (const pc of window.sessions) {
          const stats = await pc.getStats();
          stats.forEach((v) => {
            if (v.type === 'inbound-rtp')
              report.push([v.kind || v.mediaType, v.bytesReceived, v.framesDecoded || 0]);
          });
        }
        return JSON.stringify(report);
      });
      inbound = JSON.parse(snapshot);
      if (
        inbound.some((v) => v[0] === 'video' && v[2] > 0) &&
        inbound.some((v) => v[0] === 'audio' && v[1] > 0)
      )
        break;
      await b.waitForTimeout(140);
    }
    console.log(engine, 'received', JSON.stringify(inbound));
    assert(inbound.some((v) => v[0] === 'video' && v[2] > 0));
    assert(inbound.some((v) => v[0] === 'audio' && v[1] > 0));
    const remoteCamera = b.locator(
      '.rtc-stage[data-shares="0"] .rtc-faces .rtc-visible[data-local="false"] video'
    );
    await remoteCamera.waitFor();
    const originalCamera = await remoteCamera.elementHandle();
    await a.click('[data-rtc=display]');
    await b.waitForFunction(
      async () => {
        const pc = window.sessions.find((link) => link.connectionState === 'connected');
        if (!pc) return false;
        const decoded = [...(await pc.getStats()).values()].filter(
          (v) => v.type === 'inbound-rtp' && (v.kind || v.mediaType) === 'video' && v.framesDecoded > 1
        );
        return decoded.length === 2 && document.querySelectorAll('.rtc-visible').length === 2;
      },
      null,
      { timeout: 20000 }
    );
    await a.click('[data-rtc=display]');
    await remoteCamera.waitFor();
    assert(
      await remoteCamera.evaluate(
        (video, before) =>
          video === before && !video.paused && video.srcObject?.getVideoTracks()[0]?.readyState === 'live',
        originalCamera
      ),
      'the original camera player should remain live after screen sharing'
    );
    console.log(engine, 'decoded separate camera and screen tracks.');
    await b.click('[data-rtc=leave]');
    await a.click('[data-rtc=leave]');
    await b.click('[data-nav=chat]');
    await b.fill('.composer textarea', 'The guest is connected.');
    await b.click('.send-btn');
    await a.getByText('The guest is connected.', { exact: true }).waitFor();
    console.log(engine, 'Nearby registration, search, cross-space call and guest messaging passed.');
  } catch (e) {
    console.error(e.message);
    for (const win of windows) {
      for (const p of win.contexts().flatMap((c) => c.pages())) {
        console.log(
          await p
            .evaluate(() => [
              location.pathname,
              document.querySelector('.rtc-state')?.textContent,
              document.querySelector('.rtc-notice')?.textContent,
              window.sessions?.map((pc) => [
                pc.connectionState,
                pc.iceConnectionState,
                pc.iceGatheringState,
                pc.signalingState,
                pc.localDescription?.type,
                pc.remoteDescription?.type,
              ]),
            ])
            .catch(() => {})
        );
      }
    }
    process.exitCode = 1;
  } finally {
    for (const win of windows.reverse()) await win.close();
    for (const s of processes.reverse())
      if (s.exitCode === null) {
        s.kill('SIGINT');
        await once(s, 'exit');
      }
  }
})();
