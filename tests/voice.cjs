// Verify playout, not just ICE or the arrival of RTP packets. Two real
// peer connections use distinct synthetic tones; no camera is opened on join.
const { chromium, webkit } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

async function hear(page, frequency) {
  // WebKitGTK can shift the dominant spectral bin between Web Audio and
  // GStreamer. Verify the source by modulation below on every platform.
  const checkPitch = process.platform !== 'linux' || page.context().browser().browserType() !== webkit;
  const elapsed = await page.locator('.rtc audio').evaluate((el) => el.currentTime);
  await page
    .waitForFunction(
      ([hz, elapsed, checkPitch]) => {
        const audio = document.querySelector('.rtc audio');
        if (!audio || audio.paused || audio.muted || audio.volume === 0 || audio.currentTime <= 0)
          return false;
        const stream = audio.srcObject;
        if (!stream || stream.getAudioTracks().length !== 1 || stream.getVideoTracks().length !== 0)
          return false;
        if (window.probe?.trackID !== stream.getAudioTracks()[0].id) {
          const ctx = window.voiceContext;
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 2048;
          analyser.smoothingTimeConstant = 0;
          const source = ctx.createMediaStreamSource(stream);
          source.connect(analyser);
          window.probe = {
            trackID: stream.getAudioTracks()[0].id,
            source,
            analyser,
            values: new Float32Array(analyser.frequencyBinCount),
            start: audio.currentTime,
          };
        }
        const { analyser, values, start } = window.probe;
        analyser.getFloatFrequencyData(values);
        const peak = Math.max(...values);
        const received = (values.indexOf(peak) * analyser.context.sampleRate) / analyser.fftSize;
        return (
          audio.currentTime > Math.max(start, elapsed) + 0.12 &&
          peak > -58 &&
          (!checkPitch || Math.abs(received - hz) < 40)
        );
      },
      [frequency, elapsed, checkPitch],
      { timeout: 15000 }
    )
    .catch(async (error) => {
      const state = await page.evaluate(() => {
        const el = document.querySelector('.rtc audio');
        const track = el?.srcObject?.getAudioTracks()[0];
        const probe = window.probe;
        const peak = probe && Math.max(...probe.values);
        return {
          context: window.voiceContext?.state,
          contextTime: window.voiceContext?.currentTime,
          playerTime: el?.currentTime,
          paused: el?.paused,
          muted: el?.muted,
          readyState: el?.readyState,
          track: track?.readyState,
          trackMuted: track?.muted,
          peak,
          tone:
            probe &&
            (probe.values.indexOf(peak) * probe.analyser.context.sampleRate) / probe.analyser.fftSize,
          requiresGesture: !!document.querySelector('[data-rtc=sound]:not([hidden])'),
        };
      });
      console.error('Audio playout', { frequency, elapsed, ...state });
      throw error;
    });
}

async function checkDirection(sender, receiver, returnTone, outboundTone) {
  // Silence one source and disable its track without renegotiating.
  // Verify a sustained gap at the opposite end while return audio continues.
  await sender.evaluate(() => {
    window.toneGain.gain.value = 0;
    window.toneTrack.enabled = false;
  });
  try {
    await receiver.waitForFunction(
      () => {
        const { analyser, values } = window.probe;
        analyser.getFloatFrequencyData(values);
        if (Math.max(...values) > -72) window.quietSince = 0;
        else if (!window.quietSince) window.quietSince = performance.now();
        return window.quietSince > 0 && performance.now() - window.quietSince >= 180;
      },
      null,
      { timeout: 8500 }
    );
    await hear(sender, returnTone);
    // Each side sees only the other person's audio on the large portrait.
    await Promise.all(
      [
        [sender, false],
        [receiver, true],
      ].map(([side, localSpeaks]) =>
        side.waitForFunction(
          (expected) => {
            const mic = document.querySelector('[data-rtc=mic]');
            const remote = document.querySelector('.rtc-tile[data-local=false]');
            return (
              mic?.classList.contains('rtc-speaking') === expected &&
              remote?.classList.contains('rtc-speaking') === !expected &&
              !document.querySelector('.rtc-tile[data-local=true].rtc-speaking')
            );
          },
          localSpeaks,
          { timeout: 4500 }
        )
      )
    );
  } finally {
    await sender.evaluate(() => {
      window.toneGain.gain.value = 0.08;
      window.toneTrack.enabled = true;
    });
  }
  await hear(receiver, outboundTone);
}

async function checkCoveredSpeaker(viewer, speaker) {
  const remote = '.rtc-tile[data-local=false]';
  const focus = viewer.locator('.rtc-tile[data-local=true] .rtc-focus');
  await viewer.waitForSelector(remote + '.rtc-speaking');
  await focus.evaluate((button) => button.click());
  await speaker.click('[data-rtc=mic]');
  await viewer.waitForSelector(remote + '[inert].rtc-muted', { state: 'attached' });
  assert.equal(await viewer.locator(remote + '.rtc-speaking').count(), 0);
  await viewer.waitForSelector('[data-rtc=mic].rtc-speaking');
  await speaker.click('[data-rtc=mic]');
  await viewer.waitForSelector(remote + '[inert]:not(.rtc-muted)', { state: 'attached' });
  // Inspect the restored portrait synchronously, before the next audio sample.
  const stale = await focus.evaluate((button) => {
    button.click();
    return !!document.querySelector('.rtc-tile[data-local=false].rtc-speaking');
  });
  assert.equal(stale, false);
  await viewer.waitForSelector(remote + '.rtc-speaking:not([inert])');
}

async function checkCameraFlip(page) {
  const result = await page.evaluate(() => {
    const before = window.cameraTracks.length;
    const old = document.querySelector('.rtc-tile[data-local=true] video').srcObject.getVideoTracks()[0];
    // Exercise the mobile control even on desktop engines. Issue both
    // taps in one task, before the first capture promise can settle.
    document.querySelector('[data-rtc=flip]').click();
    document.querySelector('[data-rtc=camera]').click();
    return { starts: window.cameraTracks.length - before, old: old.readyState };
  });
  assert.deepEqual(result, { starts: 1, old: 'ended' });
  await page.waitForFunction(() => {
    const video = document.querySelector('.rtc-tile[data-local=true] video');
    const track = video.srcObject?.getVideoTracks()[0];
    return (
      track?.readyState === 'live' &&
      track === window.cameraTracks.at(-1) &&
      !document.querySelector('[data-rtc=camera]:disabled,[data-rtc=flip]:disabled')
    );
  });
}

async function movingRing(page) {
  const ring = page.locator('.rtc-tile[data-local=false].rtc-speaking canvas.rtc-voice');
  await ring.waitFor({ state: 'visible' });
  const frames = new Set();
  for (let i = 0; i < 10 && frames.size < 4; i++) {
    frames.add(await ring.evaluate((canvas) => canvas.toDataURL()));
    await page.waitForTimeout(100);
  }
  assert.equal(frames.size, 4, 'remote speech must change the rendered ring');
}

async function pair(engine, origin) {
  const browser = await engine.launch(
    engine === chromium
      ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--mute-audio', '--disable-webgl'] }
      : {}
  );
  try {
    const pages = await Promise.all(
      [440, 760].map(async (hz) => {
        const page = await browser.newPage({
          viewport: { width: 393, height: 822 },
          serviceWorkers: 'block',
          reducedMotion: 'reduce',
        });
        page.on('pageerror', (e) => console.error(e.message));
        page.setDefaultTimeout(13000);
        await page.addInitScript((freq) => {
          window.cameraTracks = [];
          const createSource = AudioContext.prototype.createMediaStreamSource;
          AudioContext.prototype.createMediaStreamSource = function (stream) {
            if (this !== window.voiceContext) window.meterContext = this;
            return createSource.call(this, stream);
          };
          window.getTone = async (constraints) => {
            if (constraints.video) {
              const canvas = document.createElement('canvas');
              const ctx = canvas.getContext('2d');
              const s = canvas.captureStream(10);
              window.cameraTracks.push(s.getVideoTracks()[0]);
              const timer = setInterval(() => {
                if (!s.active) return clearInterval(timer);
                ctx.fillRect(0, 0, 100, 100);
              }, 100);
              return s;
            }
            const ctx = (window.voiceContext ??= new AudioContext({ sampleRate: 48000 }));
            ctx.resume().catch(() => {});
            const source = ctx.createOscillator(),
              gain = ctx.createGain(),
              sink = ctx.createMediaStreamDestination();
            source.frequency.value = freq;
            window.toneGain = gain;
            window.toneTrack = sink.stream.getAudioTracks()[0];
            gain.gain.value = 0.08;
            source.connect(gain).connect(sink);
            source.start();
            return sink.stream;
          };
          Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: {
              getUserMedia: window.getTone,
              enumerateDevices: async () => [],
              getSupportedConstraints: () => ({}),
            },
          });
        }, hz);
        return page;
      })
    );
    const [a, b] = pages;
    const post = async (p, path, data = {}) => {
      const res = await p.request.post(origin + '/api/v1/' + path, { data });
      assert.equal(res.status(), 200);
      return res.json();
    };
    await post(a, 'demo');
    const { invite } = await post(a, 'spaces/1/invites');
    await post(b, 'register', { invite, handle: 'sonata', name: 'Sonata', password: 'only a local fixture' });
    for (const p of pages) await p.goto(origin + '/calls?space=1');
    for (const p of pages)
      assert(
        await p.evaluate(
          () =>
            typeof window.getTone === 'function' && navigator.mediaDevices?.getUserMedia === window.getTone
        )
      );
    await a.click('[data-action=audio]');
    await a.waitForSelector('[data-rtc=leave]:visible');
    await b.click('.live-row');
    console.log(engine.name(), 'joined');
    for (const p of pages) {
      await p.waitForSelector('.rtc-state.is-online');
      assert.equal(await p.locator('.rtc-lobby:visible').count(), 0);
      assert.equal(await p.evaluate(() => window.cameraTracks.length), 0);
    }
    await Promise.all([hear(a, 760), hear(b, 440)]);
    // On rotation the backing store must follow the actual tile, even when
    // motion is disabled and the speaker is silent.
    for (const [width, height] of [
      [822, 393],
      [393, 822],
    ]) {
      await a.setViewportSize({ width, height });
      await a.waitForFunction(() => {
        const ring = document.querySelector('.rtc-tile[data-local=false] canvas.rtc-voice');
        const size = ring?.getBoundingClientRect().width;
        return size > 0 && ring.width === ring.height && Math.abs(ring.width - size * devicePixelRatio) <= 1;
      });
      assert.equal(await a.locator('.rtc-tile[data-local=true] .rtc-voice').count(), 0);
    }
    await a.emulateMedia({ reducedMotion: 'no-preference' });
    await movingRing(a);
    if (engine === chromium) {
      // Suspend only the analyser. The incoming WebRTC track keeps playing.
      await a.evaluate(() => window.meterContext.suspend());
      try {
        await a.waitForTimeout(1000);
        await movingRing(a);
        await b.click('[data-rtc=mic]');
        await a.waitForSelector('.rtc-tile[data-local=false].rtc-muted:not(.rtc-speaking)');
        await b.click('[data-rtc=mic]');
        await movingRing(a);
      } finally {
        await a.evaluate(() => window.meterContext.resume());
      }
    }
    await checkDirection(a, b, 760, 440);
    await checkDirection(b, a, 440, 760);
    for (const p of pages) assert.equal(await p.evaluate(() => window.cameraTracks.length), 0);
    await a.click('[data-rtc=shrink]');
    await hear(a, 760);
    await a.click('#return-call');
    await movingRing(a);
    await a.click('[data-rtc=mic]');
    await b.waitForSelector('.rtc-tile[data-local=false].rtc-muted');
    await a.click('[data-rtc=mic]');
    await b.waitForSelector('.rtc-tile[data-local=false]:not(.rtc-muted)');
    await Promise.all([hear(a, 760), hear(b, 440)]);
    await a.click('[data-rtc=camera]');
    await b.waitForSelector('.rtc-visible video');
    await checkCoveredSpeaker(a, b);
    await checkCameraFlip(a);
    await a.click('[data-rtc=camera]');
    await b.waitForSelector('.rtc-visible video', { state: 'hidden' });
    await b.emulateMedia({ reducedMotion: 'no-preference' });
    await movingRing(b);
    assert(await a.evaluate(() => window.cameraTracks.every((track) => track.readyState === 'ended')));
    await Promise.all([hear(a, 760), hear(b, 440)]);
    await a.click('[data-rtc=leave]');
    await b.waitForSelector('.rtc audio', { state: 'detached' });
    await b.click('[data-rtc=leave]');
    console.log(
      engine.name() + ': both tones played before camera, minimize, mute, resume and cleanup passed'
    );
  } finally {
    await browser.close();
  }
}
(async () => {
  for (const engine of process.argv.includes('--webkit') ? [webkit] : [chromium, webkit]) {
    const server = spawn(
      process.env.CORONA_BINARY || 'build/corona',
      [
        '-demo',
        '-listen',
        '127.0.0.1:0',
        '-relay-ip',
        '127.0.0.1',
        '-relay-bind',
        '127.0.0.1:0',
        '-relay-only',
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    );
    try {
      const [msg] = await once(server.stdout, 'data');
      await pair(engine, String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0]);
    } finally {
      server.kill();
    }
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
