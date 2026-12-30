/* global go, sentVoicePeaks */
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

async function openRecorder(page) {
  const count = await page.evaluate(() => window.testMic.requests.length);
  await page.locator('[data-action=upload]:visible').first().click();
  const menu = page.locator('.attachment-menu[open]');
  await menu.locator('[data-source=voice]').click();
  await action(page, 'start').waitFor();
  assert.equal(await page.evaluate(() => window.testMic.requests.length), count);
  assert.equal(await action(page, 'send').isVisible(), false);
  assert.match(await page.locator('.record-clock').innerText(), /10:00/);
}

async function recorderFailures(page) {
  const status = page.locator('.voice-recorder .record-status');
  const closed = () => page.locator('.voice-recorder[open]').waitFor({ state: 'hidden' });
  await openRecorder(page);
  await mode(page, 'deny');
  await action(page, 'start').click();
  await status.filter({ hasText: /микрофон|microphone/i }).waitFor();
  await mode(page, 'late');
  await action(page, 'start').click();
  await page.waitForFunction(() => !!window.testMic.allow);
  await action(page, 'cancel').click();
  await closed();
  await page.evaluate(() => window.testMic.allow());
  await stopped(page);
  await cleanup(page);
  await openRecorder(page);
  await mode(page, 'silent');
  await action(page, 'start').click();
  await page.locator('.record-clock span').filter({ hasText: '0:01' }).waitFor();
  await action(page, 'stop').click();
  await status.filter({ hasText: /звук|sound/i }).waitFor();
  await stopped(page);
  await mode(page, 'allow');
  await action(page, 'start').click();
  await action(page, 'stop').waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event('corona-call-audio')));
  await closed();
  await stopped(page);
  await cleanup(page);
  await openRecorder(page);
  await action(page, 'start').click();
  await action(page, 'stop').waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  await closed();
  await stopped(page);
  await cleanup(page);
  await openRecorder(page);
  await mode(page, 'short');
  await action(page, 'start').click();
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
  await openRecorder(page);
  await mode(page, 'short');
  await action(page, 'start').click();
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
  await draft.fill('Draft stays in chat');
  await page.evaluate(fakeMicrophone);
  if (full) await recorderFailures(page);
  await openRecorder(page);
  await mode(page, 'allow');
  await action(page, 'start').click();
  await page.locator('.record-clock span').filter({ hasText: '0:01' }).waitFor();
  await action(page, 'stop').click();
  const preview = page.locator('.voice-recorder[open] .recording-player:not(.audio-file)');
  await preview.locator('.voice-line.sampled').waitFor();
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
  assert.equal(await draft.inputValue(), 'Draft stays in chat');
  assert.equal(posts.length, full ? 2 : 1);
  const target = new URL(posts.at(-1).url());
  assert.equal(target.searchParams.get('name'), 'voice.wav');
  assert(!reads.some((url) => new URL(url).pathname === target.pathname + '/' + id));
  if (!full) return;
  assert.equal(target.pathname, '/api/v1/spaces/1/files');
  assert.equal(target.searchParams.get('room'), '1');
  const source = target.origin + target.pathname;
  const data = await (await page.request.get(source + '/' + id)).body();
  checkWav(data);
  const ordinary = await page.request.post(source + '?room=1&name=voice.wav', {
    data,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  const other = (await ordinary.json()).id;
  const { files } = await (await page.request.get(target.origin + '/api/v1/spaces/1')).json();
  assert.equal(files.find((item) => item.id === id).voice, true);
  assert.equal(files.find((item) => item.id === other).voice, undefined);
  const name = page.locator('#log [data-voice="' + other + '"] .audio-file .voice-name');
  await name.waitFor();
  assert.equal(await name.textContent(), 'voice');
  await page.locator('[data-nav=drive]:visible').first().click();
  await page.locator('#files [data-action=file][data-id="' + id + '"]').click();
  await page.locator('#modal .audio-file .voice-name').waitFor();
  assert.equal(await page.evaluate(() => sentVoicePeaks.size), 0);
  await page.keyboard.press('Escape');
  await page.locator('[data-action=upload]:visible').first().click();
  await page.locator('.attachment-menu[open]').waitFor();
  assert.equal(await page.locator('[data-source=voice]').count(), 0);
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
