const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');

const engine = process.env.BROWSER || 'chromium';
const waitForTwoFrames = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function checkMovie(page, movie) {
  const video = movie.locator('video');
  const speech = movie.locator('.film-speech');
  assert(await video.evaluate((el) => el.paused && el.hasAttribute('playsinline') && !el.controls));
  await speech.click();
  await movie.getByText(/нет звуковой дорожки|no audio track/i).waitFor();
  assert.equal(await page.locator('[data-pack=install]').count(), 0, 'a silent video needs no speech pack');
  await speech.click();
  if (!(await video.evaluate((el) => el.canPlayType('video/mp4; codecs="avc1.42E01E"')))) return;
  const button = movie.locator('.film-play');
  await button.click();
  await movie.locator('.film-play[data-playing]').waitFor();
  await button.click();
  const slider = movie.locator('input[type=range]:enabled');
  await video.evaluate((el) => {
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    el.writes = 0;
    Object.defineProperty(el, 'currentTime', {
      configurable: true,
      get: () => time.get.call(el),
      set: (value) => {
        el.writes++;
        time.set.call(el, value);
      },
    });
  });
  const box = await slider.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 0.1 * box.width, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 0.6 * box.width, y, { steps: 6 });
  assert.equal(await video.evaluate((el) => el.writes), 0);
  await page.mouse.up();
  assert.deepEqual(await video.evaluate((el) => [el.writes, el.paused]), [1, true]);
  await video.evaluate((el) => delete el.currentTime);
  await movie.locator('.film-size').click();
  await movie.locator('.attachment-film.expanded').waitFor();
  await speech.click();
  await movie.locator('.attachment-film.expanded').waitFor({ state: 'detached' });
  await movie.getByText(/нет звуковой дорожки|no audio track/i).waitFor();
}

async function checkInlineVideo(page, base) {
  const clip = fs.readFileSync(path.resolve('kit/eclipse.mp4'));
  const response = await page.request.post(base + '/api/v1/spaces/1/files?room=1&name=eclipse.mp4', {
    data: clip,
    headers: { 'Content-Type': 'application/octet-stream' },
  });
  assert.equal(response.status(), 200);
  const { id } = await response.json();
  const source = '/api/v1/spaces/1/files/' + id;
  const reads = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === source) reads.push(request.headers().range);
  });
  await page.goto(base + '/chat?space=1&room=1');
  const movie = page.locator('#log [data-video="' + id + '"]');
  await movie.waitFor();
  await movie.locator('.film-speech').click();
  await movie.getByText(/нет звуковой дорожки|no audio track/i).waitFor();
  assert(reads.length && reads.every((range) => range === 'bytes=0-262143'), 'only the first range is read');
  assert(await movie.locator('video').evaluate((video) => video.paused && !video.controls));
  assert.equal(await page.locator('#log [data-voice="' + id + '"]').count(), 0);
  await movie.locator('.film-speech').click();
  await page.locator('[data-nav=drive]:visible').first().click();
  await page.locator('#files [data-action=file][data-id="' + id + '"]').click();
  const detail = page.locator('#modal .video-note');
  await detail.locator('.film-play').waitFor();
  assert.equal(await detail.locator('video[controls]').count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('#modal[open]').waitFor({ state: 'hidden' });
}

async function checkAttachments(page, base) {
  const submitted = [];
  const image = path.resolve('samples/moonrise.jpg');
  const movie = path.resolve('kit/eclipse.mp4');
  const note = { name: 'note & details.txt', mimeType: 'text/plain', buffer: Buffer.from('local preview') };
  const composer = page.locator('.composer textarea');
  const modal = page.locator('.attachment-preview[open]');
  const send = modal.locator('[data-accept-upload]');
  const pick = async (kind) => {
    const button = page.locator('[data-action=upload]:visible').first();
    await button.click();
    const sources = page.locator('.attachment-menu[open] .upload-sources');
    await sources.waitFor();
    const positions = await sources
      .locator('button')
      .evaluateAll((items) => items.map((item) => item.offsetTop));
    assert.equal(new Set(positions).size, 1, 'all attachment sources are in one row');
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.locator('.attachment-menu [data-source="' + kind + '"]').click(),
    ]);
    return chooser;
  };
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/files?'))
      submitted.push(new URL(request.url()));
  });
  await page.goto(base);
  await page.click('[data-action=demo]');
  await page.waitForSelector('.space-cover');
  await page.click('[data-nav=chat]');
  await composer.fill('Draft stays in chat');
  await page.waitForSelector('.top .room-title.switch');
  assert.equal(await page.locator('.chat-head').count(), 1);
  await page.click('.top .lens-button');
  await page.click('.lens-toggle');
  await page.click('#lens-options [data-action=search-chat]');
  assert(await page.locator('#searchbar input').isVisible());
  await page.click('#searchbar [data-action=clear-search]');
  await page.evaluate(() => {
    const create = URL.createObjectURL,
      revoke = URL.revokeObjectURL;
    window.liveFiles = new Set();
    URL.createObjectURL = (blob) => {
      const key = create.call(URL, blob);
      if (blob instanceof File) window.liveFiles.add(key);
      return key;
    };
    URL.revokeObjectURL = (key) => {
      window.liveFiles.delete(key);
      revoke.call(URL, key);
    };
  });
  const urls = () => page.evaluate(() => window.liveFiles.size);
  const pictures = await pick('media');
  assert.equal(await pictures.element().getAttribute('accept'), 'image/*,video/*');
  assert.equal(await pictures.element().getAttribute('capture'), null);
  await pictures.setFiles([image, movie]);
  await page.waitForFunction(() => document.querySelector('.upload-stage img')?.naturalWidth > 0);
  assert.match(await modal.locator('header').innerText(), /Afterglow.*general/);
  assert.equal(await urls(), 1);
  await modal.locator('[data-action=next-upload]').click();
  await page.waitForFunction(
    () =>
      document.querySelector('.upload-stage video')?.paused ||
      document.querySelector('.upload-stage')?.textContent
  );
  assert((await urls()) <= 1, 'Only current selection is decoded');
  await checkMovie(page, modal.locator('.video-note'));
  const closed = await modal.locator('video').elementHandle();
  await modal.locator('[data-action=remove-upload]').click();
  await page.waitForFunction(() => document.querySelector('.upload-stage img')?.naturalWidth > 0);
  assert.equal(await urls(), 1);
  assert(await closed.evaluate((el) => el.paused && !el.isConnected && !el.hasAttribute('src')));
  await closed.dispose();
  await page.keyboard.press('Escape');
  assert.equal(await urls(), 0);
  assert.equal(await composer.inputValue(), 'Draft stays in chat');

  // Do not load an invalid preview, even for one oversized file in a batch.
  const documents = await pick('files');
  assert.equal(await documents.element().getAttribute('accept'), null);
  await page.evaluate(() => {
    const file = new File(['small stub'], 'too-large.jpg', { type: 'image/jpeg' });
    Object.defineProperty(file, 'size', { value: 65 * 1024 * 1024 });
    const input = document.querySelector('#upload');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    delete input.files;
  });
  await modal.waitFor();
  assert.equal(await urls(), 0);
  assert(await send.isDisabled());
  await modal.locator('[data-action=remove-upload]').click();
  await modal.waitFor({ state: 'hidden' });

  await page.evaluate(() => {
    const e = new Event('paste', { cancelable: true, bubbles: true });
    const file = new File(['a'], '<img src=x>.txt', { type: 'text/plain' });
    Object.defineProperty(e, 'clipboardData', { value: { files: [file], getData: () => '' } });
    document.querySelector('.composer textarea').dispatchEvent(e);
  });
  assert.equal(await modal.locator('bdi').innerText(), '<img src=x>.txt');
  assert.equal(await modal.locator('img').count(), 0);
  await page.keyboard.press('Escape');
  // The picker can outlive a channel switch or a call.
  const late = await pick('media');
  await page.click('.top .switch');
  await page.click('#switch-options [data-action=room][data-id="2"]');
  await page.waitForURL(/room=2/);
  await late.setFiles(image);
  await waitForTwoFrames(page);
  assert.equal(await urls(), 0);
  assert.equal(await modal.count(), 0);
  assert.equal(submitted.length, 0);

  await page.setViewportSize({ width: 320, height: 568 });
  assert.match(await page.locator('.top .switch').innerText(), /field-trips/);
  const valid = await pick('files');
  await valid.setFiles(note);
  await modal.waitFor();
  assert.match(await modal.locator('header').innerText(), /field-trips/);
  assert.equal(submitted.length, 0);
  await send.click();
  await page.locator('#log .file-row').filter({ hasText: note.name }).first().waitFor();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].searchParams.get('room'), '2');
  await page.click('[data-nav=drive]');
  const drive = await pick('media');
  await drive.setFiles(image);
  await modal.waitFor();
  await page.setViewportSize({ width: 852, height: 393 });
  await modal.locator('img').waitFor();
  assert.match(await modal.locator('header').innerText(), /Afterglow.*general/);
  await modal.locator('[data-action=close]').click();
  assert.equal(await urls(), 0);
  assert.equal(submitted.length, 1);
}

(async () => {
  const server = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-demo', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const [message] = await once(server.stdout, 'data');
    const base = String(message).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium' ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
    );
    const page = await browser.newPage({
      viewport: { width: 393, height: 852 },
      locale: 'ru-RU',
      hasTouch: true,
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await checkAttachments(page, base);
    await checkInlineVideo(page, base);
    assert.deepEqual(errors, []);
    console.log(
      engine + ' attachment previews, media cleanup, paste, cancellation and recipient checks passed.'
    );
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
