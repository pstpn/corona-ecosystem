// Isolated accounts, real room signaling and a silent synthetic video.
// No request is sent to a video service. A cross-origin test frame answers
// the same messages as a player and lets us assert viewer opt-in.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { chromium, webkit, firefox } = require('playwright');

// Exercise a local file on CI without a network download, a codec package or
// a fixture committed to the repository. Playwright includes a WebM encoder.
async function recordMovie(browser, dir) {
  const page = await browser.newPage({
    viewport: { width: 320, height: 180 },
    recordVideo: { dir, size: { width: 320, height: 180 } },
  });
  const video = page.video();
  try {
    await page.setContent(`<style>body{display:grid;place-items:center;background:#12243c;color:white;font:60px monospace}</style><body><script>
      function frame(t){document.body.textContent=(t/1000).toFixed(1); requestAnimationFrame(frame)}
      requestAnimationFrame(frame)
    </script>`);
    await page.waitForFunction(() => Number(document.body.textContent) > 7.5);
  } finally {
    await page.close();
  }
  return video.path();
}

async function exercise(engine) {
  const server = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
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
  let browser, recordings;
  const screenshots = process.env.QA;
  try {
    const [line] = await once(server.stdout, 'data');
    const origin = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const options =
      engine === chromium
        ? {
            channel: process.env.CHROME_CHANNEL || undefined,
            args: [
              '--allow-loopback-in-peer-connection',
              '--mute-audio',
              '--disable-webgl',
              '--autoplay-policy=no-user-gesture-required',
            ],
          }
        : engine === firefox
          ? { firefoxUserPrefs: { 'media.peerconnection.ice.loopback': true, 'media.volume_scale': '0.0' } }
          : {};
    browser = await engine.launch(options);
    const errors = [];
    async function device(width, height, locale) {
      const p = await browser.newPage({
        viewport: { width, height },
        locale,
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      });
      p.setDefaultTimeout(10500);
      p.on('pageerror', (e) => errors.push(e.message));
      p.external = [];
      await p.route(/^https:\/\//, async (r) => {
        const url = new URL(r.request().url());
        p.external.push(url.origin + url.pathname);
        if (
          !['www.youtube-nocookie.com', 'player.vimeo.com', 'rutube.ru', 'vkvideo.ru'].includes(url.hostname)
        )
          return r.abort();
        await r.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><body><script>
        const commands=window.commands=[];
        function signal(data){parent.postMessage(JSON.stringify(data),${JSON.stringify(origin)})}
        addEventListener('message',e=>{
          const item=typeof e.data==='string'?JSON.parse(e.data):e.data;
          commands.push(item);
          if(item.event==='listening')signal({event:'initialDelivery',info:{duration:128,playerState:2,currentTime:0}});
          if(item.method==='ping')signal({event:'ready'});
          if(item.method==='init')signal({event:'inited'});
        });
        if(location.hostname==='rutube.ru')signal({type:'player:ready'});
        </script>`,
        });
      });
      return p;
    }
    const a = await device(1180, 800, 'ru'),
      b = await device(393, 852, 'ru');
    async function post(p, route, data = {}) {
      const response = await p.request.post(origin + '/api/v1/' + route, { data });
      assert.equal(response.status(), 200, route);
      return response.json();
    }
    async function shot(p, id) {
      if (screenshots)
        await p.screenshot({ path: path.join(screenshots, engine.name() + '-' + id + '.png') });
    }
    await post(a, 'demo');
    const { invite } = await post(a, 'spaces/1/invites');
    await post(b, 'register', { name: 'Мира', handle: 'mira', invite, password: 'local fixture only' });
    let movie = process.env.TEST_MOVIE;
    if (!movie && engine === chromium) {
      recordings = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-movie-'));
      movie = await recordMovie(browser, recordings);
    }
    if (movie) {
      const file = fs.readFileSync(movie);
      const upload = await a.request.post(
        origin + '/api/v1/spaces/1/files?name=trailer' + path.extname(movie) + '&room=1',
        {
          headers: { 'Content-Type': 'application/octet-stream' },
          data: file,
        }
      );
      assert.equal(upload.status(), 200);
    }
    const click = (p, id) => p.click('[data-ballot="' + id + '"]:visible');
    const watch = (p, id) => p.click('[data-watch="' + id + '"]:visible');
    for (const p of [a, b]) {
      await p.goto(origin + '/calls?space=1');
      await p.click('[data-action=listen]');
      await p.waitForSelector('[data-ballot=open]:visible');
    }
    await a.waitForSelector('.rtc-stage[data-total="2"]');
    await click(a, 'open');
    await shot(a, 'together');
    await watch(a, 'decide');
    await click(a, 'pick');
    const rows = a.locator('.ballot-file');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    await rows.first().click();
    await rows.last().click();
    await click(a, 'chosen');
    await a.waitForSelector('.ballot-thumb img');
    await a.fill('[data-field=question]', 'Что отправим на выставку?');
    await click(a, 'start');
    await b.waitForSelector('[data-ballot=prompt]');
    assert.equal(await b.locator('.ballot-thumb img').count(), 0);
    // A failed thumbnail must not turn its retry control into a vote.
    let breakPreview = true;
    await b.route('**/rooms/1/call', async (route) => {
      const { action, data } = route.request().postDataJSON();
      if (breakPreview && action === 'choice' && data?.op === 'preview') {
        breakPreview = false;
        return route.fulfill({ json: { image: 'unavailable' } });
      }
      return route.continue();
    });
    await click(b, 'prompt');
    await b.waitForSelector('[data-ballot=retry]:visible');
    assert.equal(await b.locator('button button').count(), 0);
    await click(b, 'retry');
    await b.locator('.ballot-thumb img').nth(1).waitFor();
    assert.equal(await b.locator('[data-option][aria-pressed=true]').count(), 0);
    await shot(b, 'vote');
    await click(b, 'compare');
    await b.locator('.ballot-layer img').nth(1).waitFor();
    const compareSize = await b.locator('.ballot-wipe').boundingBox();
    assert(
      Math.abs(compareSize.width / compareSize.height - 16 / 9) < 0.02,
      'wide pictures should use the frame'
    );
    const divider = b.locator('.ballot-wipe input');
    await divider.focus();
    await b.keyboard.press('ArrowRight');
    assert.equal(await divider.inputValue(), '51');
    await b.setViewportSize({ width: 852, height: 393 });
    await shot(b, 'compare');
    await b.keyboard.press('Escape');
    await b.setViewportSize({ width: 393, height: 852 });
    await b.click('[data-option="1"]');
    await b.waitForSelector('[data-option="1"][aria-pressed=true]');
    await b.click('[data-option="2"]');
    await b.waitForSelector('[data-option="2"][aria-pressed=true]');
    await click(b, 'compare');
    await b.getByRole('button', { name: 'К вариантам', exact: true }).click();
    await b.waitForSelector('[data-option="2"][aria-pressed=true]');
    await a.click('[data-option="2"]');
    await a.getByText('2 / 2', { exact: false }).first().waitFor();
    assert.equal(await b.locator('.ballot-totals').count(), 0);
    await click(a, 'close');
    await b.waitForSelector('.ballot-totals');
    assert.equal(await b.locator('.ballot-totals').last().textContent(), '2 · 100%');
    assert.equal(await b.locator('[data-ballot=publish-view]').count(), 0);
    await shot(a, 'results');
    await click(a, 'publish-view');
    await click(a, 'back');
    const summaries = async () => {
      const response = await b.request.get(origin + '/api/v1/spaces/1/rooms/1/messages');
      return (await response.json()).messages.filter((m) => m.text?.includes('Что отправим на выставку?'));
    };
    assert.equal((await summaries()).length, 0);
    await click(a, 'publish-view');
    await click(a, 'publish');
    await b.waitForSelector('.ballot-totals');
    await a.waitForSelector('.ballot-sent');
    assert.equal((await summaries()).length, 1);
    await click(a, 'clear-view');
    await click(a, 'clear');
    for (const p of [a, b]) await p.waitForSelector('.rtc-ballot:visible', { state: 'detached' });
    await click(b, 'open');
    await watch(b, 'decide');
    await click(b, 'words');
    await b.fill('[data-field=first]', 'Один');
    await b.fill('[data-field=second]', 'один');
    assert(await b.locator('[data-ballot=start]').isDisabled());
    await b.fill('[data-field=second]', 'Два <img src=x>');
    await click(b, 'start');
    await click(a, 'prompt');
    await a.getByText('Два <img src=x>').waitFor();
    assert.equal(await a.locator('.ballot-option img').count(), 0);
    await click(b, 'close');
    await click(b, 'clear-view');
    await click(b, 'clear');
    await a.waitForSelector('.rtc-ballot:visible', { state: 'detached' });
    console.log(engine.name(), 'private photo and text choices, reveal, cleanup and chat publication passed');
    const openMovie = async (p) => {
      await click(p, 'open');
      await watch(p, 'movie');
    };
    const ended = async () => {
      const area = await b.locator('.rtc-bottom').boundingBox();
      await watch(a, 'stop');
      for (const p of [a, b]) await p.waitForSelector('.rtc-theater:visible', { state: 'detached' });
      assert.equal(await b.locator('.rtc-notice:visible').count(), 0, 'no extra row above the controls');
      const restored = await b.locator('.rtc-bottom').boundingBox();
      assert(Math.abs(restored.y - area.y) <= 1, 'keep call buttons in place when playback ends');
    };
    // A companion timer cues a separate player without embedding or loading it.
    await openMovie(b);
    await shot(b, 'mobile-sources');
    await b.click('.movie-tools summary');
    await b.waitForSelector('.movie-tools[open]');
    await shot(b, 'mobile-options');
    await watch(b, 'device');
    await b.keyboard.press('Escape');
    await b.waitForSelector('.movie-tools[open] [data-watch=device]:focus');
    await watch(b, 'back');
    await b.waitForSelector('[data-watch=movie]:focus');
    assert.equal(await b.locator('[data-ballot=open]').getAttribute('aria-expanded'), 'true');
    await watch(b, 'movie');
    await watch(b, 'stream');
    assert.equal(await b.locator('.rtc-ballot:visible').count(), 1);
    assert.equal(await b.locator('.rtc-ballot').evaluate((el) => el.getAnimations().length), 0);
    await watch(b, 'back');
    await b.waitForSelector('[data-watch=stream]:focus');
    await b.keyboard.press('Escape');
    await b.waitForSelector('[data-watch=movie]:focus');
    await b.keyboard.press('Escape');
    await b.waitForSelector('[data-ballot=open]:focus');
    await openMovie(b);
    await watch(b, 'dismiss');
    await b.waitForSelector('[data-ballot=open]:focus');
    await openMovie(a);
    assert.equal(await a.locator('.rtc-watch .together-item:visible').count(), 3);
    await a.click('.movie-tools summary');
    await watch(a, 'timer');
    await watch(a, 'begin-timer');
    await watch(b, 'prompt');
    await watch(b, 'enter');
    await b.waitForSelector('.timer-digits:visible');
    assert.equal(await b.locator('[data-watch=count]:visible').count(), 0);
    const movieBounds = await a.locator('.movie-screen').boundingBox();
    const participantBounds = await a.locator('.rtc-stage').boundingBox();
    assert(Math.abs(participantBounds.x - movieBounds.x) < 14, 'participants follow the left edge');
    await watch(a, 'faces');
    assert.equal(await a.locator('.rtc-stage:visible').count(), 0);
    assert.deepEqual(await a.locator('.movie-screen').boundingBox(), movieBounds);
    assert(await b.locator('.rtc-stage').isVisible(), 'focus must be local');
    await watch(a, 'faces');
    assert(await a.locator('.rtc-stage').isVisible());
    assert.deepEqual(await a.locator('.movie-screen').boundingBox(), movieBounds);
    // Exercise compact camera controls without requiring a physical webcam.
    const thumb = b.locator('.rtc-faces .rtc-tile[data-local="false"]').first();
    const portrait = thumb.locator('.rtc-portrait span').first();
    assert((await portrait.boundingBox()).width <= (await thumb.boundingBox()).width);
    await thumb.evaluate((tile) => tile.classList.add('rtc-visible'));
    const expand = thumb.locator('.rtc-focus');
    assert.equal(await thumb.locator('.rtc-pip:visible').count(), 0);
    assert.equal((await expand.boundingBox()).width, (await thumb.boundingBox()).width);
    await expand.click();
    assert((await thumb.boundingBox()).width > 280, 'camera expands beyond the strip');
    await expand.click();
    assert((await thumb.boundingBox()).width < 100);
    await thumb.evaluate((tile) => tile.classList.remove('rtc-visible'));
    await watch(a, 'edit-time');
    const fields = a.locator('.timer-edit input');
    await fields.nth(1).fill('61');
    assert(await a.locator('[data-watch=count]').isDisabled());
    await fields.nth(1).fill('04');
    await fields.nth(2).fill('29');
    await watch(a, 'count');
    const expectClock = (p, t) => p.locator('.timer-digits').filter({ hasText: t }).waitFor();
    await expectClock(b, '04:29');
    await shot(a, 'timer');
    await watch(a, 'count');
    await expectClock(b, /^[123]$/);
    await watch(a, 'count');
    await expectClock(b, '04:29');
    await watch(a, 'count');
    await expectClock(b, /^[123]$/);
    await shot(b, 'countdown');
    await expectClock(b, '04:30');
    await watch(a, 'count');
    await b.waitForFunction(() => document.querySelector('.timer-cue')?.textContent.includes('паузу'));
    assert.equal(
      await b.locator('.timer-digits').textContent(),
      await a.locator('.timer-digits').textContent()
    );
    for (const p of [a, b]) {
      assert.equal(p.external.length, 0);
      assert.equal(await p.locator('.movie-screen :is(video,iframe)').count(), 0);
    }
    await ended();
    console.log(engine.name(), 'shared cue, edits, cancellation and synchronized pause passed');
    await openMovie(a);
    await shot(a, 'movies');
    await watch(a, 'link');
    const link = a.locator('.rtc-watch input');
    await link.fill('https://youtube.com.example.org/watch?v=0123456789a');
    await watch(a, 'timer');
    await watch(a, 'back');
    await a.waitForSelector('[data-watch=timer]:focus');
    assert.equal(await link.inputValue(), 'https://youtube.com.example.org/watch?v=0123456789a');
    await watch(a, 'start');
    await a.waitForSelector('.rtc-watch .rtc-feedback:visible');
    assert.equal(a.external.length, 0);
    for (const [url, host] of [
      ['https://youtu.be/0123456789a?t=5', 'www.youtube-nocookie.com'],
      ['https://vimeo.com/98765', 'player.vimeo.com'],
      ['https://rutube.ru/video/' + 'a'.repeat(32) + '/', 'rutube.ru'],
      ['https://vkvideo.ru/video-23_45', 'vkvideo.ru'],
    ]) {
      if (!url.includes('youtu.be')) {
        await openMovie(a);
        await watch(a, 'link');
      }
      const n = b.external.length;
      const initial =
        url.includes('youtu.be') &&
        a.waitForRequest((request) => {
          if (!request.url().endsWith('/rooms/1/call')) return false;
          const { action, data } = request.postDataJSON();
          return action === 'watch' && data?.op === 'sync';
        });
      await link.fill(url);
      await watch(a, 'start');
      await a.waitForSelector('.movie-screen iframe');
      if (initial)
        assert.equal((await initial).postDataJSON().data.position, 5, 'start at the linked timestamp');
      await b.waitForSelector('[data-watch=prompt]');
      assert.equal(b.external.length, n);
      await watch(b, 'prompt');
      assert.equal(b.external.length, n);
      await watch(b, 'enter');
      await b.waitForSelector('.movie-screen iframe');
      await b.waitForFunction(() => document.querySelector('.movie-status').textContent.includes('Смотрим'));
      assert.equal(new URL(b.external.at(-1)).hostname, host);
      assert.equal(
        await b.locator('.movie-screen iframe').getAttribute('sandbox'),
        'allow-scripts allow-same-origin allow-presentation'
      );
      const aFrame = a.frames().find((f) => f.url().includes(host));
      const bFrame = b.frames().find((f) => f.url().includes(host));
      const playing = host.includes('youtube')
        ? { event: 'infoDelivery', info: { playerState: 1, currentTime: 18, duration: 128 } }
        : host.includes('vimeo')
          ? { event: 'play', data: { seconds: 18, duration: 128 } }
          : host.includes('rutube')
            ? { type: 'player:changeState', data: { state: 'playing', time: 18, duration: 128 } }
            : { state: 'playing', event: 'started', time: 18, duration: 128 };
      let lostPlay = false;
      if (host.includes('youtube')) {
        await a.route('**/rooms/1/call', async (route) => {
          const { action, data } = route.request().postDataJSON();
          if (!lostPlay && action === 'watch' && data?.op === 'sync' && data.playing) {
            lostPlay = true;
            return route.fulfill({ status: 503, json: { error: 'Temporary interruption' } });
          }
          return route.continue();
        });
      }
      await aFrame.evaluate((data) => window.signal(data), playing);
      await bFrame.waitForFunction(
        () =>
          window.commands.some(
            (m) => m.func === 'playVideo' || m.method === 'play' || m.type === 'player:play'
          ),
        null,
        { timeout: 6500 }
      );
      if (host.includes('youtube')) {
        assert(lostPlay, 'the simulated interruption must happen');
        const pauseCount = await bFrame.evaluate(
          () => window.commands.filter((m) => m.func === 'pauseVideo').length
        );
        await aFrame.evaluate(() => window.signal({ event: 'onStateChange', info: 3 }));
        await bFrame.waitForFunction(
          (count) => window.commands.filter((m) => m.func === 'pauseVideo').length > count,
          pauseCount
        );
        await aFrame.evaluate(() => window.signal({ event: 'onStateChange', info: 1 }));
        await bFrame.waitForFunction(() => window.commands.filter((m) => m.func === 'playVideo').length > 1);
      }
      await ended();
      assert.equal(await b.locator('.movie-screen iframe').count(), 0);
    }
    console.log(engine.name(), 'four isolated player protocols, source validation and opt-in passed');
    if (movie) {
      const pick = async (p, file = movie) => p.locator('.rtc-watch input[type=file]').setInputFiles(file);
      const parts = [];
      let delayedStart = false;
      a.on('request', (r) => {
        if (r.method() === 'POST' && r.url().includes('/call/playback/'))
          parts.push(r.url().split('/').pop());
      });
      for (const source of ['drive', 'device', 'stream']) {
        await openMovie(a);
        if (source === 'device') await a.click('.movie-tools summary');
        await watch(a, source);
        if (source === 'drive') await watch(a, 'file');
        else await pick(a, source === 'stream' ? process.env.TEST_CAMERA_MOVIE : movie);
        if (source === 'stream') {
          await a.waitForSelector('[data-watch=share-stream]:enabled');
          await shot(a, 'before-stream');
          assert.equal(await b.locator('[data-watch=prompt]:visible').count(), 0);
          await watch(a, 'back');
          assert.equal(await a.locator('.movie-preview').count(), 0);
          await watch(a, 'stream');
          await pick(a, process.env.TEST_CAMERA_MOVIE);
          await watch(a, 'share-stream');
        }
        const video = (p) => p.locator('.movie-screen video');
        await video(a).waitFor();
        await a.waitForFunction(() => document.querySelector('.movie-screen video')?.duration > 5);
        await watch(b, 'prompt');
        assert.deepEqual(parts, [], 'no video bytes until a member opens the movie');
        if (source === 'stream') {
          // Start before the remote player has any metadata, as happens
          // with a camera recording whose index is at the end of the file.
          await a.route('**/rooms/1/call', async (route) => {
            const { action, data } = route.request().postDataJSON();
            if (!delayedStart && action === 'watch' && data?.op === 'sync' && data.playing) {
              delayedStart = true;
              await new Promise((resolve) => setTimeout(resolve, 900));
            }
            await route.continue();
          });
          await a.route('**/call/playback/**', async (route) => {
            await new Promise((resolve) => setTimeout(resolve, parts.length === 1 ? 350 : 45));
            await route.continue();
          });
          await video(a).evaluate((v) => v.play());
          await a.waitForFunction(() => document.querySelector('.movie-screen video').currentTime > 1.1);
          assert.deepEqual(parts, [], 'playing locally must not bypass viewer consent');
        }
        if (source === 'device') await pick(b);
        else await watch(b, 'enter');
        await video(b).waitFor();
        await b.waitForFunction(() => document.querySelector('.movie-screen video')?.duration > 5);
        if (source === 'stream') {
          assert(parts.includes('0'));
          assert.equal(new URL(await video(b).getAttribute('src'), origin).origin, origin);
          await shot(a, 'host');
          await video(a).evaluate((v) => {
            window.movieUnderTest = v;
          });
          await watch(a, 'faces');
          assert.equal(await a.locator('.rtc-stage:visible').count(), 0);
          await watch(a, 'faces');
          assert(await video(a).evaluate((v) => window.movieUnderTest === v));
        }
        await video(a).evaluate((v) => v.play());
        await b.waitForFunction(() => document.querySelector('.movie-screen video').currentTime > 0.25);
        if (source === 'stream') {
          const sample = (p) =>
            video(p).evaluate((v) => ({
              at: v.currentTime,
              running: !v.paused && !v.seeking && v.readyState >= 2,
            }));
          const together = async () => {
            const until = Date.now() + 4500;
            while (Date.now() < until) {
              const [host, viewer] = await Promise.all([sample(a), sample(b)]);
              if (host.running && viewer.running && Math.abs(host.at - viewer.at) < 0.35) return;
              await b.waitForTimeout(100);
            }
            assert.fail('both devices must play the same moment');
          };
          assert(delayedStart);
          await together();
          await video(b).evaluate((v) => v.pause());
          await b.waitForTimeout(1050);
          assert(await video(b).evaluate((v) => v.paused), 'local pause must be respected');
          await watch(b, 'sync');
          await together();
        }
        await video(a).evaluate((v) => {
          v.pause();
          v.currentTime = 5;
        });
        await b.waitForFunction(() => {
          const v = document.querySelector('.movie-screen video');
          return v.paused && Math.abs(v.currentTime - 5) < 0.3;
        });
        await shot(b, 'watch-' + source);
        await watch(b, 'fold');
        await b.waitForSelector('.rtc-stage:visible');
        await watch(b, 'prompt');
        await video(b).waitFor();
        await b.waitForFunction(
          () => Math.abs(document.querySelector('.movie-screen video').currentTime - 5) < 0.3
        );
        await ended();
        assert.equal(await b.locator('.movie-screen video').count(), 0);
      }
      console.log(engine.name(), 'Drive, separate copies and one shared file, seek, pause and return passed');
    }
    for (const p of [a, b]) await p.click('[data-rtc=leave]');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.kill('SIGINT');
    if (recordings) fs.rmSync(recordings, { recursive: true, force: true });
  }
}
exercise({ chromium, webkit, firefox }[process.env.BROWSER || 'chromium']).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
