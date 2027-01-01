/* global voiceResults, displayTranscript, playingVoice, playbackBreaths, isVoiceFile, recordingTitle, recordingPlayer */
/* global voiceWave, measureRecording, uploadRecordings, recordingHeaders */
// The ordinary suite stays offline. A local copy of the three pinned models
// plus a short synthetic sample exercises the real recognizer as well.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');

const engine = process.env.BROWSER || 'chromium';
const pack = process.env.CORONA_SPEECH_MODELS;
const film = process.env.CORONA_SPEECH_VIDEO;
const shots = process.env.CORONA_SPEECH_SHOTS;
const models =
  'https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models/';
const files = ['silero_vad.onnx.gz', 'en-ru-uk.tzf.gz', 'tinylid.bin.gz'];
function silence() {
  const wav = Buffer.alloc(64044);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}
async function shot(page, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, engine + '-' + name + '.png'), animations: 'disabled' });
}
async function recordingFormats(page) {
  const cases = [
    ['video/mp4', 'Встреча в 7.30.M4A', true],
    ['VIDEO/WebM; codecs=opus', 'Заметка.weba', true],
    ['audio/wave', 'Voice', true],
    ['application/ogg', 'Meeting.OPUS', true],
    ['video/mp4', 'Movie.mp4', false],
    ['video/quicktime', 'Movie.mov', false],
    ['video/mp4', 'Movie.mp3', false],
    ['video/mp4', 'Movie.weba', false],
    ['video/webm', 'Movie.m4a', false],
    ['video/webm', 'Movie.webm', false],
    ['video/mpeg', 'Movie.wav', false],
    ['image/png', 'Picture.mp3', false],
  ];
  const results = await page.evaluate(
    (rows) => rows.map(([mime, name]) => [isVoiceFile({ mime, name }), isVoiceFile({ type: mime, name })]),
    cases
  );
  assert.deepEqual(
    results,
    cases.map(([, , audio]) => [audio, audio])
  );
  const titles = await page.evaluate(() =>
    ['Встреча в 7.30.M4A', 'Заметка.weba', 'Voice.final', '.mp3'].map((name) => recordingTitle({ name }))
  );
  assert.deepEqual(titles, ['Встреча в 7.30', 'Заметка', 'Voice.final', '.mp3']);
  const hints = await page.evaluate((waveform) => {
    const host = document.createElement('div');
    return [undefined, '1234', 0, -1, 0.1, 2147483648, 1, 2147483647].map((durationMs) => {
      host.innerHTML = recordingPlayer({ name: 'clip.wav', size: 1024, durationMs, waveform });
      return [
        host.querySelector('.voice-time').textContent,
        !!host.querySelector('[data-waveform]'),
        host.querySelector('input').disabled,
      ];
    });
  }, Buffer.alloc(64, 255).toString('base64'));
  for (const [label, sampled, disabled] of hints.slice(0, 6)) {
    assert.match(label, /^1 (?:КБ|KB)$/);
    assert(!sampled && disabled);
  }
  assert.deepEqual(hints.slice(-2), [
    ['0:01', true, true],
    ['35791:24', true, true],
  ]);
}

async function longRecording(page) {
  const result = await page.evaluate(async () => {
    // Below 4 MiB, but over the limit for background waveform measurement.
    const samples = 16000 * 121;
    const file = voiceWave([new Uint8Array(samples * 2)], samples);
    const host = document.createElement('div');
    host.hidden = true;
    host.innerHTML = recordingPlayer(file, true);
    document.body.append(host);
    let reads = 0;
    file.arrayBuffer = async () => {
      reads++;
      throw Error('Unexpected decode');
    };
    try {
      await measureRecording(host.firstElementChild, file, new AbortController().signal);
      return { reads, headers: recordingHeaders(uploadRecordings.get(file)) };
    } finally {
      host.remove();
    }
  });
  assert.deepEqual(result, { reads: 0, headers: { 'X-Corona-Audio-Duration-Ms': '121000' } });
}

async function playbackFeedback(page, note, other) {
  const button = note.locator('.voice-play');
  const running = note.locator('.recording-player[data-playing]');
  const label = await button.getAttribute('aria-label');
  const layout = () =>
    note
      .locator('.recording-player')
      .evaluate((player) =>
        [...player.querySelectorAll('button,.voice-seek')].map((el) => [
          el.offsetLeft,
          el.offsetTop,
          el.offsetWidth,
          el.offsetHeight,
        ])
      );
  await page.evaluate(() => document.fonts.ready);
  const initial = await layout();
  assert.equal(initial.length, 4);
  assert(initial.every(([, , width, height]) => width >= 44 && height >= 44));
  const [time, text, play, track] = initial;
  assert(time[0] < text[0] && text[0] < play[0] && track[1] > play[1] + play[3]);
  assert(track[2] > 0.85 * (await note.boundingBox()).width);
  assert.equal(await note.locator('.voice-line.sampled').count(), 0);
  assert.match(await note.locator('.voice-time').textContent(), /^\d+(?:\.\d)? (?:Б|КБ|МБ|B|KB|MB)$/);
  await button.evaluate((el) => {
    el.addEventListener(
      'pointerdown',
      () => {
        el.pressTime = el.querySelector('.playback-disc').getAnimations()[0]?.effect.getTiming().duration;
      },
      { once: true }
    );
  });
  await button.click();
  await running.waitFor();
  await note.locator('input:enabled').waitFor();
  assert(await page.locator('#modal[open]').isHidden());
  const timing = await button.evaluate((el) => {
    const disc = el.querySelector('.playback-disc');
    const shape = getComputedStyle(disc.firstElementChild, '::before');
    const effect = playbackBreaths.get(disc).effect;
    return [
      el.pressTime,
      parseFloat(shape.transitionDuration) * 1000,
      effect.getTiming().duration,
      effect.getKeyframes()[1].offset,
    ];
  });
  assert.deepEqual(timing, [205, 240, 292, 0.42]);
  for (const delay of [80, 220]) {
    const result = await button.evaluate(async (el, ms) => {
      const { audio, player } = playingVoice;
      const glyph = el.querySelector('.playback-glyph');
      // Firefox resamples a transition at reversal. Compare both polygons
      // in CSS pixels within one frame, including every point of each half.
      const shape = () =>
        ['::before', '::after'].flatMap((side) => {
          const style = getComputedStyle(glyph, side);
          const size = [parseFloat(style.width), parseFloat(style.height)];
          return Array.from(
            style.clipPath.matchAll(/([\d.]+)%/g),
            ([, n], i) => (Number(n) * size[i % 2]) / 100
          );
        });
      await new Promise((resolve) => setTimeout(resolve, ms));
      await new Promise(requestAnimationFrame);
      const before = shape();
      el.click();
      const after = shape();
      return {
        paused: audio.paused && !player.hasAttribute('data-playing'),
        sameGlyph: glyph.isConnected && before.length === 40 && after.length === 40,
        shift: Math.max(...before.map((value, i) => Math.abs(value - after[i]))),
        enabled: !el.disabled && !el.hasAttribute('aria-busy'),
      };
    }, delay);
    assert(result.paused && result.sameGlyph && result.enabled, JSON.stringify(result));
    assert(result.shift < 0.5, `playback glyph moved ${result.shift}px on reversal at ${delay}ms`);
    assert.equal(await button.getAttribute('aria-label'), label);
    if (delay === 80) {
      await note.locator('.voice-line.sampled').waitFor();
      assert.deepEqual(await layout(), initial);
      assert.match(await note.locator('.voice-time').textContent(), /^\d+:\d\d$/);
      assert.equal(await other.locator('.voice-line.sampled').count(), 0);
    }
    await button.click();
    await running.waitFor();
  }
  await other.locator('.voice-play').click();
  await other.locator('.recording-player[data-playing]').waitFor();
  assert(await note.locator('input').isDisabled());
  assert.equal(await button.getAttribute('aria-label'), label);
  await page.evaluate(() => document.dispatchEvent(new Event('corona-call-audio')));
  assert.equal(await page.locator('.recording-player[data-playing]').count(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await button.click();
  await running.waitFor();
  assert.equal(await button.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
  await button.press('Space');
  await running.waitFor({ state: 'detached' });
  assert.equal(await button.getAttribute('aria-label'), label);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await button.press('Enter');
  await running.waitFor();
  assert.equal(await button.locator('[data-motion]').count(), 0);
  await page.evaluate(() => {
    const { audio } = playingVoice;
    audio.currentTime = audio.duration - 0.1;
  });
  await page.waitForFunction(() => !playingVoice);
  assert.equal(await button.getAttribute('aria-label'), label);
  assert.deepEqual(await layout(), initial);
}

async function recordingSeek(page, player) {
  await player.locator('.voice-play').click();
  const slider = player.locator('input:enabled');
  const track = player.locator('.voice-line');
  await track.waitFor();
  assert.equal(await track.evaluate((el) => getComputedStyle(el, '::after').position), 'absolute');
  await slider.evaluate((el) => {
    const { audio } = playingVoice;
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    el.writes = 0;
    el.onpointerdown = (event) => (el.pointer = event.pointerId);
    Object.defineProperty(audio, 'currentTime', {
      configurable: true,
      get: () => get.call(audio),
      set: (value) => {
        el.writes++;
        set.call(audio, value);
      },
    });
  });
  const { x, y, width, height } = await slider.boundingBox();
  const point = (fraction, offset = 0) => page.mouse.move(x + fraction * width, y + height / 2 + offset);
  const check = async (target, writes) => {
    const value = await track.evaluate((el) => parseFloat(el.style.getPropertyValue('--played')) / 100);
    assert(Math.abs(value - target) < 0.015, `expected ${target}, saw ${value}`);
    assert.equal(await slider.evaluate((el) => el.writes), writes);
  };
  await point(0.2);
  await page.mouse.down();
  await point(0.4);
  await check(0.4, 0);
  await point(0.45, 28);
  await check(0.4, 0);
  assert.equal(await player.locator('.voice-seek[data-precise]').count(), 1);
  await point(0.7, 28);
  await check(0.45, 0);
  await point(0.8);
  await check(0.45, 0);
  assert.equal(await player.locator('.voice-seek[data-precise]').count(), 0);
  await point(0.85);
  await page.mouse.up();
  await check(0.5, 1);
  await point(0.3);
  await page.mouse.down();
  await point(1.03);
  await check(1, 1);
  await point(0.98);
  await check(0.95, 1);
  await slider.evaluate((el) =>
    el.dispatchEvent(new PointerEvent('pointercancel', { pointerId: el.pointer }))
  );
  await page.mouse.up();
  await check(0.5, 1);
  await page.mouse.click(x + width * 0.25, y + height / 2);
  await check(0.25, 2);
  await slider.press('Home');
  await check(0, 3);
  await slider.press('ArrowRight');
  assert(Number(await slider.inputValue()) > 0);
  assert(await slider.getAttribute('aria-valuetext'));
  await page.evaluate(() => delete playingVoice.audio.currentTime);
}

// Exercise the presentation independently of the optional model download.
// The worker, real decoder and consent flow have separate coverage below.
async function disclosure(page, note) {
  await page.locator('#log').click({ position: { x: 2, y: 2 } });
  const phrase = 'Встретимся в семь. Идём к северному входу?';
  const control = note.locator('.voice-text');
  const output = note.locator('.voice-output');
  const read = async (value) =>
    note.evaluate((el, text) => {
      const result = { type: 'result', text, language: 'ru', hint: 'auto' };
      voiceResults.set(el, result);
      displayTranscript(el, result);
      return Array.from(el.querySelectorAll('.transcript-word')).map((word) =>
        Math.round(word.getAnimations()[0].effect.getTiming().delay)
      );
    }, value);
  const cloud = await control.locator('svg').elementHandle();
  const starts = await read(phrase);
  assert.deepEqual(starts, [54, 139, 224, 309, 394, 479, 564]);
  assert.equal(await control.getAttribute('aria-expanded'), 'true');
  assert(await cloud.evaluate((svg) => svg.isConnected));
  assert.equal(await output.locator('.transcript-body').textContent(), phrase);
  assert.equal(await output.locator('.transcript-copy').count(), 1);
  await control.evaluate(async (button) => {
    for (let i = 0; i < 6; i++) {
      button.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
  await page.waitForFunction(
    () => !document.querySelector('.voice-output:not([hidden])')?.getAnimations({ subtree: true }).length
  );
  assert.equal(await output.locator('.transcript-body').textContent(), phrase);
  await control.click();
  await output.waitFor({ state: 'hidden' });
  assert.equal(await control.getAttribute('aria-expanded'), 'false');
  assert(await cloud.evaluate((svg) => svg.isConnected));
  await cloud.dispose();

  const long = (phrase + ' ').repeat(170) + '<b>текст</b>';
  await page.locator('#log').evaluate((log) => (log.scrollTop = 0));
  const groups = await read(long);
  assert(groups.length > 14 && groups.length < 120, 'long transcripts use bounded word groups');
  assert.deepEqual(groups.slice(0, 3), [54, 93, 132]);
  assert(groups.at(-1) > 1050 && groups.at(-1) <= 1114);
  assert.equal(await output.locator('.transcript-body').textContent(), long);
  assert.equal(await output.locator('b').count(), 0);
  const paragraph = output.locator('.transcript-body');
  assert.equal(await paragraph.count(), 1);
  assert(
    await paragraph.evaluate((p) => {
      const log = p.closest('#log');
      const bounds = log.getBoundingClientRect();
      const firstLine = p.getBoundingClientRect().top;
      return (
        firstLine >= bounds.top &&
        firstLine < bounds.bottom &&
        p.clientHeight > log.clientHeight &&
        p.scrollHeight <= p.clientHeight + 1 &&
        p.scrollWidth <= p.clientWidth + 1 &&
        p.tabIndex === -1 &&
        !document.querySelector('dialog[open]')
      );
    })
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await control.click();
  await output.waitFor({ state: 'hidden' });
  await control.click();
  assert.equal(await output.locator('.transcript-body').textContent(), long);
  assert.equal(await output.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
  await control.click();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}

async function run(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    locale: 'ru-RU',
    hasTouch: true,
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  const errors = [],
    traffic = [],
    reads = [];
  const attachments = new Set();
  page.setDefaultTimeout(7500);
  page.on('pageerror', (e) => errors.push(e.message));
  context.on('request', (request) => {
    const link = new URL(request.url());
    if (link.origin === url && attachments.has(link.pathname)) reads.push(link.pathname);
    if (link.protocol === 'https:')
      traffic.push({ url: request.url(), method: request.method(), headers: request.headers() });
  });
  const audio = pack ? fs.readFileSync(path.join(pack, 'sample-ru.wav')) : silence();
  const received = Promise.withResolvers(),
    release = Promise.withResolvers();
  let mode = 'hold';
  await context.route(/^https:/, async (route) => {
    const file = files.find((name) => models + name === route.request().url());
    if (!file) return route.abort();
    const headers = { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' };
    if (mode === 'hold') {
      received.resolve();
      await release.promise;
      return route.abort().catch(() => {});
    }
    if (mode === 'fail') return route.fulfill({ status: 503, headers });
    if (mode === 'corrupt') return route.fulfill({ body: Buffer.from('corrupt'), headers });
    if (mode !== 'local') return route.abort();
    return route.fulfill({ path: path.join(pack, file), headers });
  });
  try {
    assert.equal((await page.request.post(url + '/api/v1/demo', { data: {} })).status(), 200);
    const upload = async (data, name, kind = 'voice') => {
      const response = await page.request.post(
        url + '/api/v1/spaces/1/files?room=1&name=' + encodeURIComponent(name),
        { data, headers: { 'Content-Type': 'application/octet-stream' } }
      );
      assert.equal(response.status(), 200);
      const { id } = await response.json();
      attachments.add('/api/v1/spaces/1/files/' + id);
      return page.locator('#log [data-' + kind + '="' + id + '"]');
    };
    const silent = await upload(silence(), 'Пауза.wav');
    const note = await upload(audio, 'Встреча в пятницу.wav');
    const toggle = note.locator('.voice-text');
    const settings = page.locator('#modal.speech-preferences[open]');
    const install = settings.locator('[data-pack=install]');
    const output = note.locator('.voice-output');
    const chat = url + '/chat?space=1&room=1';
    await page.goto(chat);
    await toggle.waitFor();
    assert.equal(reads.length, 0);
    await recordingFormats(page);
    await longRecording(page);
    assert.equal(await note.locator('.voice-name').textContent(), 'Встреча в пятницу');
    await note.locator('.voice-time').click();
    const nearby = page.locator('dialog.recording-actions[open]');
    await nearby.locator('a[download]').waitFor();
    assert.equal(await nearby.locator('bdi').textContent(), 'Встреча в пятницу.wav');
    assert.equal(await nearby.locator('a[download]').getAttribute('download'), 'Встреча в пятницу.wav');
    assert.equal(await nearby.locator('[data-action=delete-file]').count(), 0);
    await page.keyboard.press('Escape');
    await nearby.waitFor({ state: 'detached' });
    assert(await note.locator('.voice-time').evaluate((el) => el === document.activeElement));
    assert.equal(reads.length, 0);
    await toggle.click();
    await install.waitFor();
    assert(await output.isHidden());
    assert.equal(await output.textContent(), '');
    assert.doesNotMatch(await settings.innerText(), /GitHub/);
    await settings.locator('[data-speech-info]').click();
    assert.match(await settings.innerText(), /GitHub/);
    await page.keyboard.press('Escape');
    await install.waitFor();
    assert.doesNotMatch(await settings.innerText(), /GitHub/);
    assert.deepEqual(traffic, []);
    assert.deepEqual(reads, []);
    await shot(page, 'confirm');
    await install.click();
    await Promise.race([received.promise, settings.locator('[data-pack=install]').waitFor()]);
    await settings.locator('[data-pack=cancel]').click();
    await install.waitFor();
    release.resolve();
    mode = 'fail';
    await install.click();
    await settings.getByText(/подключение|connection/i).waitFor();
    mode = 'corrupt';
    await install.click();
    await settings.getByText(/проверка пакета|failed verification/i).waitFor();
    assert.deepEqual(reads, []);
    if (pack) {
      mode = 'local';
      await install.click();
      const text = note.locator('.transcript-body');
      await text.waitFor({ timeout: 30000 });
      assert.match(await text.innerText(), /северного входа/iu);
      assert.equal(reads.length, 1);
      const before = traffic.length;
      await shot(page, 'result');
      for (const width of [320, 375, 430, 744, 1220, 393]) {
        await page.setViewportSize({ width, height: width > 500 ? 740 : 760 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const sizes = await note.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          const buttons = Array.from(element.querySelectorAll('button'))
            .filter((b) => b.offsetWidth)
            .map((b) => b.getBoundingClientRect());
          return {
            fits:
              bounds.left >= 0 &&
              bounds.right <= innerWidth + 1 &&
              element.scrollWidth <= element.clientWidth + 1,
            contained: buttons.every((b) => b.left >= bounds.left - 1 && b.right <= bounds.right + 1),
            distinct: buttons.every((a, i) =>
              buttons
                .slice(i + 1)
                .every(
                  (b) =>
                    b.left >= a.right - 1 ||
                    a.left >= b.right - 1 ||
                    a.top >= b.bottom - 1 ||
                    b.top >= a.bottom - 1
                )
            ),
          };
        });
        await shot(page, 'w' + width);
        assert(Object.values(sizes).every(Boolean), JSON.stringify({ width, sizes }));
      }
      await toggle.click();
      await output.waitFor({ state: 'hidden' });
      await toggle.click();
      await text.waitFor();
      assert.equal(reads.length, 1);
      assert.equal(await output.locator('.transcript-copy').count(), 1);
      const options = note.locator('xpath=ancestor::article').locator('[data-action=message-options]');
      await options.click();
      await nearby.locator('[data-more]').click();
      await page.locator('#modal [data-action=voice-copy]').waitFor();
      await page.locator('#modal [data-action=voice-options]').click();
      await page.click('[data-language=ru]');
      await text.waitFor();
      await silent.locator('.voice-text').click();
      await silent.getByText(/речь не найдена|no speech/i).waitFor();
      if (film) {
        const movie = await upload(fs.readFileSync(film), path.basename(film), 'video');
        await movie.waitFor();
        await movie.locator('.film-speech').click();
        const words = movie.locator('.transcript-body');
        await words.waitFor({ timeout: 30000 });
        assert.match(await words.textContent(), /северного входа|семь|7/iu);
        const loaded = reads.length;
        await movie.locator('.film-speech').click();
        await movie.locator('.film-speech').click();
        await words.waitFor();
        assert.equal(await words.count(), 1);
        assert.equal(reads.length, loaded, 'reopening uses the same transcript');
        assert.equal(await movie.locator('.transcript-copy').count(), 1);
      }
      await page.reload();
      mode = 'offline';
      await toggle.click();
      await text.waitFor();
      assert.equal(traffic.length, before);
      await page.locator('.top [data-action=settings]').click();
      await page.click('#modal [data-action=speech-settings]');
      await page.waitForSelector('[data-pack=done]');
      await settings.locator('[data-speech-info]').click();
      await page.click('[data-pack=forget]');
      await page.click('[data-pack=remove]');
      await page
        .getByText(/пакет речи удалён|speech pack removed/i)
        .first()
        .waitFor();
      await page.reload();
      await toggle.click();
      await install.waitFor();
      assert.equal(traffic.length, before);
    }
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'hidden' });
    assert(await output.isHidden());
    await disclosure(page, note);
    // Older spaces have no measurements, even for simple PCM recordings.
    await page.route(url + '/api/v1/spaces/1', async (route) => {
      const response = await route.fetch();
      const snapshot = await response.json();
      for (const file of snapshot.files) {
        delete file.durationMs;
        delete file.waveform;
      }
      await route.fulfill({ response, json: snapshot });
    });
    await page.reload();
    await note.waitFor();
    await playbackFeedback(page, note, silent);
    await page.locator('[data-nav=drive]:visible').first().click();
    await page
      .locator('#files [data-action=file]')
      .filter({ hasText: 'Встреча в пятницу.wav' })
      .first()
      .click();
    await page.locator('#modal .player-preview').waitFor();
    assert.equal(await page.locator('audio[controls]').count(), 0);
    await page.locator('#modal .voice-play').click();
    await page.waitForSelector('#modal .recording-player[data-playing]');
    await recordingSeek(page, page.locator('#modal .recording-player'));
    await page.locator('#modal [data-action=recording-options]').click();
    await nearby.locator('a[download]').waitFor();
    await nearby.locator('[data-action=file-link]').waitFor();
    await page.keyboard.press('Escape');
    await nearby.waitFor({ state: 'detached' });
    assert(await page.locator('#modal .player-preview').isVisible());
    await page.keyboard.press('Escape');
    await page.locator('#modal[open]').waitFor({ state: 'hidden' });
    await page.setInputFiles('#upload', { name: 'sample.wav', mimeType: 'audio/wav', buffer: audio });
    await page.locator('.upload-stage .player-preview').waitFor();
    assert.equal(await page.locator('audio[controls]').count(), 0);
    assert.equal(await page.locator('.upload-stage [data-playing]').count(), 0);
    await page.locator('.upload-stage .voice-play').click();
    await page.waitForSelector('.upload-stage [data-playing]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !playingVoice);
    for (const request of traffic) {
      assert(files.some((name) => models + name === request.url));
      assert.equal(request.method, 'GET');
      for (const header of ['authorization', 'cookie', 'referer']) assert(!request.headers[header]);
    }
    assert.deepEqual(errors, []);
    console.log(
      engine,
      'audio, consent, cancellation, bad pack' + (pack ? ', speech, language, offline reuse and removal' : '')
    );
  } catch (error) {
    await shot(page, 'failed').catch(() => {});
    console.error(errors, await page.locator('.voice-output').allTextContents());
    throw error;
  } finally {
    release.resolve();
    await context.close();
  }
}

async function main() {
  const local = spawn(
    process.env.CORONA_BINARY || path.resolve('build/corona'),
    ['-demo', '-demo-lang', 'ru', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const origin = String((await once(local.stdout, 'data'))[0]).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium' ? { channel: process.env.CHROME_CHANNEL, args: ['--mute-audio'] } : {}
    );
    await run(browser, origin);
  } finally {
    await browser?.close();
    local.kill();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
