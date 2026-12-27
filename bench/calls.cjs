// Compare local one-publisher rooms using a fixed synthetic camera and microphone.
// Every session is disposable. Only aggregate media counters leave this process.
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { randomBytes } = require('node:crypto'),
  { spawn } = require('node:child_process'),
  { once } = require('node:events');
const { performance } = require('node:perf_hooks'),
  net = require('node:net');
const { chromium } = require('playwright');
const { PeerServer } = require('peer');
const { AccessToken } = require('livekit-server-sdk');
const observer = require('./rtc-client.js');
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-rtc-'));
const variations = (process.env.CLIENTS || 'Corona,PeerJS,LiveKit').split(',');
const size = (process.env.ROOMS || '2,4').split(',').map(Number);
const seconds = Number(process.env.SECONDS_PER_TRIAL || 10),
  samples = Number(process.env.ROUNDS || 5);
const voiceOnly = process.env.AUDIO_ONLY === '1';
const impairment =
  process.env.IMPAIR === '1'
    ? { begin: 4, end: 16, loss: 3, latencyMs: 80, uploadKbps: 420, queueMs: 140 }
    : null;
const outcomes = [];
const workers = [];
const nonce = (n) => randomBytes(n).toString('hex');
const wait = (n) => new Promise((r) => setTimeout(r, n));
const secret = nonce(23),
  key = nonce(12);
const peerScript = path.join(path.dirname(require.resolve('peerjs')), 'peerjs.min.js');
const liveScript = require.resolve('livekit-client');
const original = process.env.CORONA_BEFORE_ROOT;
let peerServer, browser, port, lkPort, origin, previous, fixture;
async function availablePort() {
  const s = net.createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const p = s.address().port;
  s.close();
  return p;
}
async function host(bin) {
  const opts = ['-demo', '-listen', '127.0.0.1:0'];
  const relayPort = impairment ? await availablePort() : 0;
  if (impairment) opts.push('-relay-ip', '127.0.0.1', '-relay-bind', '127.0.0.1:' + relayPort, '-relay-only');
  const child = spawn(path.resolve(bin), opts, {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  workers.push(child);
  const [msg] = await once(child.stdout, 'data');
  const address = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  return { address, relayPort };
}
async function start() {
  fixture = require('node:http').createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><meta charset="utf-8"><title>Call test</title><div class="rtc"></div>');
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  origin = await host(process.env.CORONA_BINARY || 'build/corona');
  if (variations.includes('Before')) previous = await host(process.env.CORONA_BEFORE);
  if (variations.includes('PeerJS')) {
    port = await availablePort();
    peerServer = await new Promise((resolve) =>
      PeerServer({ host: '127.0.0.1', port, path: '/rtc' }, resolve)
    );
  }
  if (variations.includes('LiveKit')) {
    lkPort = await availablePort();
    const config = path.join(temp, 'server.yaml');
    fs.writeFileSync(
      config,
      [
        'port: ' + lkPort,
        'bind_addresses: ["127.0.0.1"]',
        'keys:',
        '  ' + key + ': ' + secret,
        'rtc:',
        '  node_ip: "127.0.0.1"',
        '  use_external_ip: false',
        '  enable_loopback_candidate: true',
        '  ips:',
        '    includes: ["127.0.0.1/32"]',
        '  tcp_port: 0',
        '  port_range_start: 53100',
        '  port_range_end: 53200',
        'logging:',
        '  level: error',
      ].join('\n'),
      { mode: 0o600 }
    );
    const child = spawn(process.env.LIVEKIT_SERVER || 'livekit-server', ['--config', config], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    workers.push(child);
    child.stderr.on('data', (chunk) => {
      const lines = String(chunk)
        .split('\n')
        .filter((line) => /field .+ not found|could not|yaml:|config.*error/i.test(line));
      if (lines.length)
        console.error(lines.join('\n').replaceAll(key, '…').replaceAll(secret, '…').slice(0, 200));
    });
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw Error('LiveKit did not start');
      try {
        if ((await fetch('http://127.0.0.1:' + lkPort)).ok) break;
      } catch {}
      if (i === 59) throw Error('LiveKit readiness timeout');
      await wait(150);
    }
  }
  const chart = path.resolve(process.env.CAMERA_CHART || 'chart.y4m');
  assert(fs.existsSync(chart), 'Missing synthetic chart');
  browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: [
      ...(impairment ? ['--allow-loopback-in-peer-connection'] : []),
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-video-capture=' + chart,
      '--use-fake-ui-for-media-stream',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  });
}
async function rpc(page, url, data) {
  const r = await page.request.post(url, { data });
  assert(r.ok(), 'Local request failed: ' + r.status());
  return r.json();
}
async function run(variant, n, trial) {
  const pages = [],
    name = 'study-' + nonce(5);
  const { address: hostURL, relayPort } = variant === 'Before' ? previous : origin;
  if (impairment)
    assert(
      n === 2 && ['Before', 'Corona', 'Saver'].includes(variant),
      'Use two Corona clients for the relay test'
    );
  const link = impairment ? await require('./network.cjs')(relayPort, impairment, trial) : null;
  const base = hostURL + '/api/v1';
  const ids = Array.from({ length: n }, (_, i) => name + '-' + i);
  const isCorona = ['Before', 'Corona', 'Saver'].includes(variant);
  let roomID;
  try {
    for (let i = 0; i < n; i++) {
      const page = await browser.newPage({
        viewport: { width: 640, height: 420 },
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      pages.push(page);
      page.setDefaultTimeout(12500);
      if (isCorona) {
        if (!i) {
          await rpc(page, base + '/demo', {});
          roomID = (await rpc(page, base + '/spaces', { name })).id;
        } else {
          const { invite } = await rpc(pages[0], base + '/spaces/' + roomID + '/invites', {});
          await rpc(page, base + '/register', { invite, handle: ids[i], name: ids[i], password: nonce(16) });
        }
      }
      const pageHost = isCorona ? hostURL : 'http://127.0.0.1:' + fixture.address().port;
      if (isCorona)
        await page.route(pageHost + '/bench', (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><meta charset="utf-8"><title>Call test</title><div class="rtc"></div>',
          })
        );
      await page.addInitScript(observer);
      await page.goto(pageHost + '/bench');
      const err = [];
      page.on('pageerror', (e) => err.push(e.name));
      let token, endpoint;
      if (isCorona) {
        const rootPath = variant === 'Before' ? original : root;
        const state = await (await page.request.get(base + '/spaces/' + roomID)).json();
        const room = state.rooms[0].id;
        endpoint = '/api/v1/spaces/' + roomID + '/rooms/' + room + '/call';
        await page.addScriptTag({ path: path.join(rootPath, 'web/src/locale.js') });
        for (const name of [
          'meeting.js',
          'call-layout.js',
          'call-motion.js',
          'presentation.js',
          'call-video.js',
          'rtc.js',
        ]) {
          const script = path.join(rootPath, 'web/src', name);
          if (fs.existsSync(script)) await page.addScriptTag({ path: script });
        }
        await page.addStyleTag({ path: path.join(rootPath, 'web/rtc.css') });
      } else if (variant === 'PeerJS') await page.addScriptTag({ path: peerScript });
      else {
        const ticket = new AccessToken(key, secret, { identity: ids[i], ttl: 600 });
        ticket.addGrant({ roomJoin: true, room: name, canPublish: i === 0, canSubscribe: true });
        token = await ticket.toJwt();
        await page.addScriptTag({ path: liveScript });
      }
      await page.evaluate((config) => window.localTest.prepare(config), {
        variant,
        user: ids[i],
        token,
        endpoint,
        peerPort: port,
        testRelay: link ? (i === 0 ? link.port : relayPort) : null,
        liveURL: 'ws://127.0.0.1:' + lkPort,
      });
      if (i) await page.evaluate(() => window.localTest.listen());
      assert.equal(err.length, 0, 'Browser errors');
    }
    const listeners = pages.slice(1);
    if (isCorona && n > 2)
      await Promise.all(
        listeners.map((p) => p.waitForFunction((count) => window.localTest.connected() >= count, n - 2))
      );
    const snap = () => Promise.all(pages.map((page) => page.evaluate(() => window.localTest.snapshot())));
    const start = performance.now();
    const pub = pages[0].evaluate(([a, b]) => window.localTest.publish(a, b), [ids.slice(1), voiceOnly]);
    let firstAudio = null,
      firstVideo = null,
      first = null;
    await Promise.all([
      pub,
      (async () => {
        while (performance.now() - start < 18000) {
          const data = (await snap()).slice(1);
          const elapsed = performance.now() - start;
          if (firstAudio === null && data.every((s) => s.downAudio > 0)) firstAudio = elapsed;
          if (!voiceOnly && firstVideo === null && data.every((s) => s.frames > 0)) firstVideo = elapsed;
          if (firstAudio !== null && (voiceOnly || firstVideo !== null)) {
            first = elapsed;
            return;
          }
          await wait(32);
        }
        const diagnosis = await Promise.all(
          pages.map((page) => page.evaluate(() => window.localTest.diagnostics()))
        );
        console.log('Media and signaling counters', JSON.stringify(diagnosis));
        if (link) console.log('Loopback relay counters', link.counters);
        throw Error('Timed out waiting for all receivers');
      })(),
    ]);
    await wait(2200);
    const a = await snap(),
      telemetry = [];
    for (let second = 0; second < seconds; second++) {
      const at = performance.now();
      if (link && (second === impairment.begin || second === impairment.end))
        link.shape(second === impairment.begin);
      const data = await pages[0].evaluate(() => window.localTest.telemetry());
      if (link) {
        const inbound = await listeners[0].evaluate(() => window.localTest.snapshot());
        for (const v of data)
          v.receiver = {
            decoded: inbound.frames,
            time: inbound.time,
            width: inbound.width,
            height: inbound.height,
            audio: inbound.audioSamples,
            concealed: inbound.concealed,
            freezes: inbound.freezeCount,
            lost: inbound.lost,
            received: inbound.received,
          };
      }
      telemetry.push(data);
      await wait(Math.max(0, 1000 - (performance.now() - at)));
    }
    const b = await snap();
    const delta = (i, f) => b[i][f] - a[i][f],
      rate = (i, f) => (delta(i, f) * 1000) / delta(i, 'time');
    const mean = (f) => listeners.reduce((n, _, k) => n + f(k + 1), 0) / listeners.length;
    const row = {
      variant,
      people: n,
      trial,
      firstMs: first,
      firstAudioMs: firstAudio,
      firstVideoMs: firstVideo,
      upVideoKbps: rate(0, 'upVideo') * 0.008,
      upAudioKbps: rate(0, 'upAudio') * 0.008,
      encodeMsPerSecond: rate(0, 'encodeSeconds') * 1000,
      encodedFramesPerSecond: rate(0, 'encoded'),
      receiveFps: mean((i) => rate(i, 'frames')),
      minReceiveFps: Math.min(...listeners.map((_, k) => rate(k + 1, 'frames'))),
      receiveVideoKbps: mean((i) => rate(i, 'downVideo') * 0.008),
      audioJitterMs: mean((i) => b[i].audioJitter * 1000),
      videoJitterMs: mean((i) => b[i].videoJitter * 1000),
      lossPct: mean((i) => (100 * delta(i, 'lost')) / Math.max(1, delta(i, 'lost') + delta(i, 'received'))),
      audioConcealPct: mean((i) => (100 * delta(i, 'concealed')) / Math.max(1, delta(i, 'audioSamples'))),
      freezes: mean((i) => delta(i, 'freezeCount')),
      frozenSeconds: mean((i) => delta(i, 'freezeSeconds')),
      telemetry,
      ...(link ? { shaped: link.counters } : {}),
      dimensions: b.slice(1).map((s) => s.width + 'x' + s.height),
      video: b[1].videoCodec,
      audio: b[1].audioCodec,
      totalPeerConnections: b.reduce((n, p) => n + p.links, 0),
      elapsedMs: delta(0, 'time'),
    };
    if (link) assert(link.counters.packets > 0 && link.counters.loss > 0, 'Uplink simulation was not active');
    assert(row.upAudioKbps > 0 && (!voiceOnly ? row.minReceiveFps > 0 : true), 'Missing steady-state media');
    return JSON.parse(
      JSON.stringify(row, (_, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))
    );
  } finally {
    try {
      await Promise.all(pages.map((p) => p.evaluate(() => window.localTest?.close()).catch(() => {})));
      if (isCorona && roomID) {
        const result = await pages[0].request.get(base + '/spaces/' + roomID + '/calls');
        assert.equal(result.status(), 200);
        const data = await result.json();
        assert.equal(data.calls.length, 0, 'Call still active after teardown');
      }
    } finally {
      await Promise.all(pages.map((p) => p.close()));
      link?.close();
    }
  }
}
(async () => {
  try {
    await start();
    const results = {
      browser: browser.version(),
      arch: os.arch(),
      platform: os.platform(),
      cpu: os.cpus()[0].model,
      seconds,
      samples,
      voiceOnly,
      impairment,
      outcomes,
    };
    for (let i = 0; i < samples; i++)
      for (const n of size) {
        const order = variations.map((_, j) => variations[(i + j) % variations.length]);
        for (const v of order) {
          try {
            const result = await run(v, n, i + 1);
            outcomes.push(result);
            console.log(
              v,
              n,
              i + 1,
              'first',
              result.firstMs.toFixed(0),
              'ms · video',
              result.upVideoKbps.toFixed(1),
              'kbit/s · min',
              result.minReceiveFps.toFixed(1),
              'fps ·',
              result.dimensions.join(',')
            );
          } catch (error) {
            console.error(
              v,
              n,
              i + 1,
              error.message
                .replaceAll(secret, '…')
                .replaceAll(key, '…')
                .replace(/eyJ[\w.-]+/g, '…')
                .slice(0, 224)
            );
            outcomes.push({ variant: v, people: n, trial: i + 1, failed: true });
            process.exitCode = 1;
          }
          fs.writeFileSync(
            process.env.OUTPUT || 'calls-measured.json',
            JSON.stringify(results, null, 2) + '\n'
          );
          await wait(450);
        }
      }
  } finally {
    await browser?.close();
    peerServer?.close();
    fixture?.close();
    for (const p of workers) if (p.exitCode === null) p.kill('SIGINT');
    await Promise.all(
      workers.map((p) => (p.exitCode === null ? Promise.race([once(p, 'exit'), wait(3500)]) : null))
    );
    for (const p of workers) if (p.exitCode === null) p.kill('SIGTERM');
    fs.rmSync(temp, { recursive: true, force: true });
  }
})()
  .then(() => process.exit(process.exitCode || 0))
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
