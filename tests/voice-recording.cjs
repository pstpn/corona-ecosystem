/* global go, sentVoicePeaks, S, showMessages */
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');

// Only an oscillator feeds the recording graph. Neither a device nor a real
// permission request is ever involved, including in the Electron test.
function fakeMicrophone() {
  const mic = (window.testMic = { mode: 'allow', requests: [], tracks: [], contexts: [] });
  const capture = async (constraints) => {
    mic.requests.push(constraints);
    if (mic.mode === 'deny') throw new DOMException('Denied', 'NotAllowedError');
    const context = new AudioContext();
    mic.contexts.push(context);
    const output = context.createMediaStreamDestination();
    const tone = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = mic.mode === 'silent' ? 0 : 0.06;
    tone.connect(gain).connect(output);
    tone.start();
    await context.resume();
    const track = output.stream.getAudioTracks()[0];
    mic.tracks.push(track);
    if (mic.mode === 'late')
      await new Promise((resolve) => {
        mic.allow = resolve;
      });
    return output.stream;
  };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: capture } });
  const Processor = window.AudioWorkletNode;
  window.AudioWorkletNode = class extends Processor {
    constructor(context, name, options) {
      if (name === 'voice-pcm') {
        mic.limit = options.processorOptions.limit;
        if (mic.mode === 'short') options.processorOptions.limit = 7201;
      }
      super(context, name, options);
    }
  };
  const makeURL = URL.createObjectURL.bind(URL);
  const revokeURL = URL.revokeObjectURL.bind(URL);
  mic.urls = new Set();
  URL.createObjectURL = (blob) => {
    const url = makeURL(blob);
    if (blob.name === 'voice.wav') mic.urls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    mic.urls.delete(url);
    revokeURL(url);
  };
  if (navigator.mediaDevices.getUserMedia !== capture) throw Error('Synthetic microphone missing');
}

const action = (page, name) => page.locator('.voice-recorder[open] [data-record="' + name + '"]');
const cleanup = (page) =>
  page.evaluate(async () => {
    await Promise.all(window.testMic.contexts.map((context) => context.close()));
    window.testMic.contexts = [];
  });
const mode = (page, name) =>
  page.evaluate((value) => {
    window.testMic.mode = value;
  }, name);
const stopped = (page) =>
  page.waitForFunction(() => window.testMic.tracks.every((t) => t.readyState === 'ended'));

async function assertRecorderFits(page, recording) {
  await page.waitForFunction(() => {
    const dock = document.querySelector('#modal.voice-recorder[open]');
    if (!dock || dock.getAnimations().some((a) => a.playState === 'running')) return false;
    return (
      dock.getBoundingClientRect().top + 1 >= document.querySelector('#log').getBoundingClientRect().bottom
    );
  });
  if (recording) {
    const h = await page.locator('#modal.voice-recorder').evaluate((el) => el.offsetHeight);
    assert(h >= 48 && h <= 52, 'active recorder should fit the single input row, got ' + h);
  }
}

async function openRecorder(page, kind = 'allow') {
  await mode(page, kind);
  const mic = page.locator('.composer [data-action=record-voice]');
  await page.waitForFunction(
    () => performance.now() >= (document.querySelector('.composer')?.voiceAfter || 0)
  );
  const count = await page.evaluate(() => window.testMic.requests.length);
  await mic.click();
  await page.waitForFunction((previous) => window.testMic.requests.length === previous + 1, count);
  if (kind !== 'short') {
    assert.equal(await action(page, 'send').isVisible(), false);
    assert.match(await page.locator('.record-clock').innerText(), /10:00/);
  }
}

async function recorderFailures(page) {
  const status = page.locator('.voice-recorder .record-status');
  const closed = () => page.locator('.voice-recorder[open]').waitFor({ state: 'hidden' });
  await openRecorder(page, 'deny');
  await status.filter({ hasText: /микрофон|microphone/i }).waitFor();
  await mode(page, 'late');
  await action(page, 'start').click();
  await page.waitForFunction(() => !!window.testMic.allow);
  await action(page, 'cancel').click();
  await closed();
  await page.evaluate(() => window.testMic.allow());
  await stopped(page);
  await cleanup(page);
  await openRecorder(page, 'silent');
  await page.locator('.record-clock span').filter({ hasText: '0:01' }).waitFor();
  await assertRecorderFits(page, true);
  await action(page, 'stop').click();
  await status.filter({ hasText: /звук|sound/i }).waitFor();
  await assertRecorderFits(page, false);
  await stopped(page);
  await mode(page, 'allow');
  await action(page, 'start').click();
  await action(page, 'stop').waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event('corona-call-audio')));
  await closed();
  await stopped(page);
  await cleanup(page);
  await openRecorder(page);
  await action(page, 'stop').waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  await closed();
  await stopped(page);
  await cleanup(page);
  await openRecorder(page, 'short');
  await action(page, 'send').waitFor();
  await stopped(page);
  assert.equal(await page.evaluate(() => window.testMic.limit), 16000 * 10 * 60);
  await mode(page, 'allow');
  const beforeRetry = await page.evaluate(() => window.testMic.requests.length);
  await action(page, 'again').click();
  await action(page, 'start').waitFor();
  assert.equal(await page.evaluate(() => window.testMic.requests.length), beforeRetry);
  assert.equal(await page.evaluate(() => window.testMic.urls.size), 0);
  await action(page, 'start').click();
  await action(page, 'stop').waitFor();
  await page.keyboard.press('Escape');
  await closed();
  await stopped(page);
  await cleanup(page);
  await openRecorder(page, 'short');
  await action(page, 'send').waitFor();
  const previous = await action(page, 'send').elementHandle();
  await page.evaluate(() => go('chat', 1, 2));
  await previous.evaluate((button) => button.click());
  await previous.dispose();
  await closed();
  assert.equal(await page.evaluate(() => window.testMic.urls.size), 0);
  await page.evaluate(() => go('chat', 1, 1));
  await cleanup(page);
}

function checkWav(data) {
  assert.equal(data.toString('ascii', 0, 4), 'RIFF');
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.equal(data.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(data.readUInt16LE(20), 1);
  assert.equal(data.readUInt16LE(22), 1);
  assert.equal(data.readUInt32LE(24), 16000);
  assert.equal(data.readUInt16LE(34), 16);
  assert.equal(data.toString('ascii', 36, 40), 'data');
  assert.equal(data.readUInt32LE(40), data.length - 44);
  assert(data.length >= 32044 && data.length <= 19200044);
  assert(data.subarray(44).some((sample) => sample !== 0));
}

async function checkMicrophoneShortcut(page) {
  const field = page.locator('.composer textarea');
  const mic = page.locator('.composer [data-action=record-voice]');
  const send = page.locator('.composer .send-btn');
  await mic.waitFor();
  const entry = await field.boundingBox();
  const slot = await mic.boundingBox();
  assert(slot.width >= 44 && slot.height >= 44);
  assert.equal(await send.isVisible(), false);
  await mic.click();
  await action(page, 'stop').waitFor();
  assert.equal(await page.evaluate(() => window.testMic.requests.length), 1);
  await action(page, 'cancel').click();
  await stopped(page);
  await cleanup(page);
  await field.fill('Keep the same position');
  assert.equal(await mic.isVisible(), false);
  const submit = await send.boundingBox();
  assert.equal(submit.x, slot.x);
  assert.equal((await field.boundingBox()).width, entry.width);
  await send.click();
  await mic.waitFor();
  // Exercise an immediate second tap without depending on runner latency.
  await mic.evaluate((button) => {
    if (!Number.isFinite(button.form.voiceAfter)) throw Error('Send did not guard the mic');
    const original = button.form.voiceAfter;
    button.form.voiceAfter = performance.now() + 420;
    button.click();
    button.form.voiceAfter = original;
  });
  assert.equal(await page.locator('.voice-recorder[open]').count(), 0);
  assert.equal(await page.evaluate(() => window.testMic.requests.length), 1);
  await field.fill(' ');
  assert.equal(await mic.isVisible(), false);
  assert(await send.isDisabled());
}

async function checkVoiceRecording(page, full = false) {
  const posts = [];
  const reads = [];
  const voice = (request) =>
    request.method() === 'POST' && new URL(request.url()).searchParams.get('voice') === '1';
  page.on('request', (request) => {
    if (voice(request)) posts.push(request);
    if (request.method() === 'GET' && request.url().includes('/files/')) reads.push(request.url());
  });
  const draft = page.locator('.composer textarea');
  await page.evaluate(fakeMicrophone);
  if (full) await checkMicrophoneShortcut(page);
  await draft.fill('Draft stays in chat');
  await page.locator('.composer [data-action=upload]').click();
  await page.locator('.attachment-menu[open]').waitFor();
  assert.equal(await page.locator('[data-source=voice]').count(), 0);
  assert.equal(await page.locator('[data-action=record-voice]').isVisible(), false);
  await page.keyboard.press('Escape');
  assert.equal(await draft.inputValue(), 'Draft stays in chat');
  await draft.fill('');
  if (full) await recorderFailures(page);
  await openRecorder(page, 'allow');
  await page.locator('.record-clock span').filter({ hasText: '0:01' }).waitFor();
  await action(page, 'stop').click();
  const preview = page.locator('.voice-recorder[open] .recording-player:not(.audio-file)');
  await preview.locator('.voice-line.sampled').waitFor();
  await assertRecorderFits(page, false);
  await stopped(page);
  assert(await page.evaluate(() => window.testMic.requests.every((r) => r.audio && r.video === false)));
  await cleanup(page);
  await preview.locator('.voice-play').click();
  await preview.locator('input:enabled').waitFor();
  assert.equal(posts.length, 0, 'opening, recording, preview and dismissal never upload');
  if (full) {
    await page.route(
      '**/files?*voice=1',
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: 'Test failure' },
        }),
      { times: 1 }
    );
    await action(page, 'send').click();
    await page.locator('.voice-recorder .record-status').filter({ hasText: 'Test failure' }).waitFor();
    assert.equal(posts.length, 1);
    assert(await preview.isVisible());
  }
  const done = page.waitForResponse((response) => voice(response.request()) && response.ok());
  await action(page, 'send').click();
  const { id } = await (await done).json();
  const player = page.locator('#log [data-voice="' + id + '"]');
  await player.locator('.voice-line.sampled').waitFor();
  assert.match(await player.locator('.voice-time').textContent(), /^\d+:\d\d$/);
  assert.equal(await player.locator('.audio-file,.voice-name').count(), 0);
  assert.equal(await player.locator('.voice-text').count(), 1);
  assert.equal(await page.evaluate(() => window.testMic.urls.size), 0);
  assert.equal(await draft.inputValue(), '');
  assert.equal(posts.length, full ? 2 : 1);
  const target = new URL(posts.at(-1).url());
  assert.equal(target.searchParams.get('name'), 'voice.wav');
  const headers = posts.at(-1).headers();
  const waveform = headers['x-corona-audio-waveform'];
  assert.match(waveform, /^[A-Za-z0-9+/]{85}[AQgw]==$/);
  assert.equal(Math.max(...Buffer.from(waveform, 'base64')), 255);
  assert(!reads.some((url) => new URL(url).pathname === target.pathname + '/' + id));
  if (!full) return;
  assert.equal(target.pathname, '/api/v1/spaces/1/files');
  assert.equal(target.searchParams.get('room'), '1');
  const source = target.origin + target.pathname;
  const data = await (await page.request.get(source + '/' + id)).body();
  checkWav(data);
  const durationMs = Math.round((data.length - 44) / 32);
  assert.equal(headers['x-corona-audio-duration-ms'], String(durationMs));
  const ordinary = await page.request.post(source + '?room=1&name=voice.wav', {
    data,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  const other = (await ordinary.json()).id;
  const { files } = await (await page.request.get(target.origin + '/api/v1/spaces/1')).json();
  const voiceFile = files.find((item) => item.id === id);
  assert.equal(voiceFile.voice, true);
  assert.equal(voiceFile.durationMs, durationMs);
  assert.equal(voiceFile.waveform, waveform);
  assert.equal(files.find((item) => item.id === other).voice, undefined);
  const name = page.locator('#log [data-voice="' + other + '"] .audio-file .voice-name');
  await name.waitFor();
  assert.equal(await name.textContent(), 'voice');
  // A named attachment has its own measured envelope, including its silent half.
  const clip = Buffer.from(data);
  clip.fill(0, 44, 44 + 2 * Math.floor((clip.length - 44) / 4));
  await page.setInputFiles('#upload', { name: 'North.wav', mimeType: 'audio/wav', buffer: clip });
  await page.locator('.upload-stage .audio-file .voice-line.sampled').waitFor();
  const upload = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().startsWith(source + '?')
  );
  await page.locator('[data-accept-upload]').click();
  const uploaded = await upload;
  assert(uploaded.ok());
  const attached = uploaded.request().headers();
  assert.equal(attached['x-corona-audio-duration-ms'], String(durationMs));
  const levels = Buffer.from(attached['x-corona-audio-waveform'], 'base64');
  assert.equal(levels.length, 64);
  assert(levels.subarray(0, 30).every((level) => !level));
  assert.equal(Math.max(...levels.subarray(33)), 255);
  const namedID = (await uploaded.json()).id;
  const named = page.locator('#log [data-voice="' + namedID + '"]');
  const paths = [id, other, namedID].map((item) => target.pathname + '/' + item);
  const audioReads = () => reads.filter((url) => paths.includes(new URL(url).pathname));
  await named.waitFor();
  // Reopen with an empty in-memory cache, just like another participant.
  await page.reload();
  await player.locator('.voice-line.sampled').waitFor();
  await named.locator('.voice-line.sampled').waitFor();
  assert.equal(await page.evaluate(() => sentVoicePeaks.size), 0);
  assert.equal(await player.locator('.voice-name').count(), 0);
  assert.equal(await named.locator('.audio-file .voice-name').textContent(), 'North');
  assert.equal(
    await named.locator('.voice-time').textContent(),
    await player.locator('.voice-time').textContent()
  );
  assert(await player.locator('input').isDisabled());
  assert.deepEqual(audioReads(), []);
  // The actual media controls seeking, even with a well-formed but wrong hint.
  await page.route(target.origin + '/api/v1/spaces/1', async (route) => {
    const response = await route.fetch();
    const snapshot = await response.json();
    snapshot.files.find((item) => item.id === id).durationMs = 120000;
    snapshot.files.find((item) => item.id === other).waveform = waveform.slice(0, 85) + 'B==';
    await route.fulfill({ response, json: snapshot });
  });
  await page.reload();
  await player.locator('.voice-line.sampled').waitFor();
  assert.equal(await player.locator('.voice-time').textContent(), '2:00');
  assert.equal(await name.locator('..').locator('.voice-line.sampled').count(), 0);
  assert.deepEqual(audioReads(), []);
  await player.locator('.voice-play').click();
  const slider = player.locator('input:enabled');
  await slider.waitFor();
  assert(Math.abs(Number(await slider.getAttribute('max')) - durationMs / 1000) < 0.02);
  assert.notEqual(await player.locator('.voice-time').textContent(), '2:00');
  await page.locator('[data-nav=drive]:visible').first().click();
  await page.locator('#files [data-action=file][data-id="' + id + '"]').click();
  await page.locator('#modal .audio-file .voice-name').waitFor();
  assert.equal(await page.evaluate(() => sentVoicePeaks.size), 0);
  await page.keyboard.press('Escape');
  await page.locator('[data-action=upload]:visible').first().click();
  await page.locator('.attachment-menu[open]').waitFor();
  assert.equal(await page.locator('[data-source=voice]').count(), 0);
}

async function checkVoiceReply(page, base) {
  await page.goto(base + '/chat?space=1&room=1');
  await page.evaluate(fakeMicrophone);
  const post = page
    .locator('#log .message')
    .filter({ has: page.locator('.words') })
    .first();
  const id = Number(await post.getAttribute('data-msg'));
  assert(id > 0);
  await post.locator('[data-action=message-options]').dispatchEvent('click');
  await page.locator('#modal [data-action=reply]').click();
  const cancel = page.locator('#reply-bar [data-action=cancel-reply]');
  await cancel.waitFor();
  await openRecorder(page);
  await action(page, 'stop').waitFor();
  await action(page, 'cancel').click();
  await stopped(page);
  assert(await cancel.isVisible(), 'discarding the recording lost the quote');
  await openRecorder(page);
  await page.locator('.record-clock span').filter({ hasText: '0:01' }).waitFor();
  await action(page, 'stop').click();
  await action(page, 'send').waitFor();
  const upload = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).searchParams.get('voice') === '1'
  );
  await action(page, 'send').click();
  const result = await upload;
  assert.equal(new URL(result.url()).pathname, '/api/v1/spaces/1/messages/' + id + '/files');
  assert.equal(result.status(), 200);
  const receipt = await result.json();
  const answer = page
    .locator('#log .message')
    .filter({ has: page.locator('[data-voice="' + receipt.id + '"]') });
  await answer.locator('.quote[data-id="' + id + '"]').waitFor();
  await cancel.waitFor({ state: 'detached' });
  assert.equal(await answer.count(), 1);
  // History may precede the file list. When audio arrives, a stale timestamp
  // must not cover the transcript button or strand keyboard focus.
  const owned = await answer.evaluate((row, file) => {
    const files = S.files;
    let placeholder;
    try {
      S.files = files.filter((f) => f.id !== file);
      showMessages(false, 'refresh');
      placeholder = row.querySelector('.message-tools [data-action=message-options]');
      placeholder?.focus({ preventScroll: true });
    } finally {
      S.files = files;
      showMessages(false, 'refresh');
    }
    return [
      !!placeholder,
      row.contains(document.activeElement),
      document.activeElement.matches('.voice-time'),
    ];
  }, receipt.id);
  assert.deepEqual(owned, [true, true, true]);
  assert.equal(await answer.locator('.message-tools').count(), 0);
  await answer.locator('.voice-text').click({ trial: true });
  await cleanup(page);
}

async function run() {
  const engine = process.env.BROWSER || 'chromium';
  const server = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-demo', '-demo-lang', 'ru', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const [message] = await once(server.stdout, 'data');
    const base = String(message).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium'
        ? {
            channel: process.env.CHROME_CHANNEL || undefined,
            args: ['--mute-audio'],
          }
        : {}
    );
    const page = await browser.newPage({
      viewport: { width: 320, height: 568 },
      locale: 'ru-RU',
      hasTouch: true,
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    assert.equal((await page.request.post(base + '/api/v1/demo', { data: {} })).status(), 200);
    await page.goto(base + '/chat?space=1&room=1');
    await checkVoiceRecording(page, true);
    await checkVoiceReply(page, base);
    assert.deepEqual(errors, []);
    console.log(engine + ' voice capture, privacy, cancellation, WAV, upload and playback passed.');
  } finally {
    await browser?.close();
    server.kill();
  }
}

module.exports = { checkVoiceRecording };
if (require.main === module)
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
