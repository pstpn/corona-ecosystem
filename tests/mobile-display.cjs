// Exercise the exact bundled call page with synthetic, camera-free frames.
// The system picker and OS capture still require a physical iPhone.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const vm = require('node:vm');
const { once } = require('node:events');

function checkNativeResume() {
  const calls = [];
  const window = { addEventListener() {}, CoronaAndroid: {} };
  const room = {
    classList: { toggle() {} },
    querySelector: (selector) => ({ click: () => calls.push(selector) }),
  };
  vm.runInNewContext(fs.readFileSync('mobile/entry.js', 'utf8'), {
    window,
    document: { querySelector: () => room },
    nativeDisplay: () => ({}),
    coronaRoom: (_, options) => {
      calls.push(options.invite);
      return {
        collapse: (value) => calls.push(value),
        resume: () => calls.push('resume'),
        endPip: () => calls.push('endPip'),
      };
    },
  });
  assert.deepEqual(calls, [], 'no placeholder lobby while waiting for the native route');
  window.ready('Room', 'check', 'incoming');
  window.ready('Room', 'audio', 'different');
  assert.deepEqual(calls.splice(0), ['incoming', '[data-rtc="preview"]']);
  window.collapseCall();
  window.resumeCall();
  window.pictureMode(true);
  window.resumeCall();
  window.pictureMode(false);
  window.collapseCall(false);
  assert.deepEqual(calls, [true, 'resume', 'resume', 'endPip', false]);
}

async function checkInterruptedFrame(page, kind) {
  const result = await page.evaluate(async (kind) => {
    const stats = window.displayTest;
    const token = kind === 'screen' ? stats.last : stats.lastCamera;
    const send = window[kind + 'Frame'].bind(window, token);
    const ctx = stats.lastCanvas.getContext('2d');
    const pixel = () => [...ctx.getImageData(0, 0, 1, 1).data];
    const original = pixel();
    const delayed = stats.hold(kind, token, 0);
    // Neither a duplicate nor an old generation should reach the decoder.
    const duplicate = await send('broken', 0);
    const cleared = await send('', 1);
    const stale = await send(stats.fixture, 0);
    delayed.resolve();
    const ignored = await delayed.ack;
    const blank = pixel();
    // Older clients can send a clear without a generation. Even a failed
    // decode from before that clear must leave the resumed track alone.
    const superseded = stats.hold(kind, token);
    const legacy = await send('');
    const resumed = await send(stats.fixture, 2);
    superseded.reject(new Error('Interrupted'));
    const discarded = await superseded.ack;
    const lateClear = await send('', 1);
    return {
      accepted: [duplicate, cleared, stale, ignored, legacy, resumed, discarded, lateClear].every(Boolean),
      original,
      blank,
      restored: pixel(),
    };
  }, kind);
  assert(result.accepted);
  assert.deepEqual(result.blank, [11, 12, 17, 255]);
  assert.notDeepEqual(result.original, result.blank);
  assert.deepEqual(result.restored, result.original);
}

async function checkFrameChanges(page) {
  const { original, frames } = await page.evaluate(async () => {
    const stats = window.displayTest;
    const canvas = stats.lastCanvas;
    const track = stats.tracks.at(-1);
    const pixel = () => [...canvas.getContext('2d').getImageData(0, 0, 1, 1).data];
    const original = pixel();
    const landscape = document.createElement('canvas');
    landscape.width = 568;
    landscape.height = 320;
    const ctx = landscape.getContext('2d');
    const frames = [];
    // Change pixels without resizing, then return to the original portrait frame.
    for (const color of ['#ff0000', '#00ff00', null]) {
      let jpeg = stats.fixture;
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, landscape.width, landscape.height);
        jpeg = landscape.toDataURL('image/jpeg').split(',')[1];
      }
      const accepted = await window.screenFrame(stats.last, jpeg);
      frames.push({
        accepted,
        sameTrack: stats.tracks.at(-1) === track && track.readyState === 'live',
        size: [canvas.width, canvas.height],
        pixel: pixel(),
      });
    }
    return { original, frames };
  });
  assert(frames.every((frame) => frame.accepted && frame.sameTrack));
  assert.deepEqual(
    frames.map((frame) => frame.size),
    [
      [568, 320],
      [568, 320],
      [320, 568],
    ]
  );
  const [red, green, restored] = frames.map((frame) => frame.pixel);
  assert(red[0] > 240 && red[1] < 15 && red[2] < 15);
  assert(green[0] < 15 && green[1] > 240 && green[2] < 15);
  assert.deepEqual(restored, original);
}

async function updateRoster(page, names, shares = names.length) {
  const previous = await page.evaluate(
    ({ names, shares }) => {
      const { poll } = window.displayTest;
      const version = ++window.displayTest.version;
      const peers = [
        { id: 'one', user: 1, name: 'River', splitVideo: true },
        ...names.map((id, i) => ({
          id,
          user: id.charCodeAt(0),
          name: id,
          screen: i < shares,
          splitVideo: true,
        })),
      ];
      window.complete(poll, { data: { version, peers } });
      return poll;
    },
    { names, shares }
  );
  await page.waitForFunction((id) => window.displayTest.poll !== id, previous);
}
// Reconcile several presenters from one native poll. Their receiver
// slots can exist before the first video packet reaches the WebView.
async function checkPresenterUpdates(page) {
  const poll = (names) => updateRoster(page, names);
  await page.waitForFunction(() => window.displayTest.poll != null);
  await poll(['a']);
  await page.evaluate(() => {
    document.querySelector('.rtc-screens .rtc-focus').click();
    const list = document.querySelector('.rtc-presenters');
    const replace = list.replaceChildren;
    window.displayTest.refreshes = 0;
    list.replaceChildren = function (...args) {
      window.displayTest.refreshes++;
      return replace.apply(this, args);
    };
  });
  await poll(['a', 'b', 'c']);
  const choices = page.locator('.rtc-presenters button');
  assert.deepEqual(await choices.allTextContents(), ['a', 'b', 'c']);
  assert.equal(await page.evaluate(() => window.displayTest.refreshes), 1, 'one refresh per roster');
  await page.locator('[data-rtc=leave]').focus();
  await poll(['a']);
  assert.equal(await page.evaluate(() => window.displayTest.refreshes), 2);
  const picture = await page.evaluate(() => {
    const active = document.querySelector('.rtc-featured video');
    window.pictureMode(true);
    const box = active.getBoundingClientRect();
    const controls = document.querySelector('.rtc-bottom').offsetHeight;
    window.pictureMode(false);
    return {
      visible: box.width > 0 && box.height > 0,
      full: box.width >= innerWidth - 1 && box.height >= innerHeight - 1,
      controls,
      restored: !document.querySelector('.rtc-featured') && active.isConnected,
    };
  });
  assert.deepEqual(picture, { visible: true, full: true, controls: 0, restored: true });
  await page.locator('[data-rtc=leave]').focus();
  await poll([]);
  assert.equal(await page.locator('.rtc-screens video').count(), 0);
  assert(await page.locator('[data-rtc=leave]').evaluate((el) => el === document.activeElement));
}

async function checkNativeFold(page) {
  const exercise = async (reduced) => {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await page.waitForFunction(
      (value) => matchMedia('(prefers-reduced-motion: reduce)').matches === value,
      reduced
    );
    const result = await page.evaluate(() => {
      const room = document.querySelector('.rtc');
      const stage = room.querySelector('.rtc-stage');
      const send = (type, clientY) =>
        stage.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            isPrimary: true,
            pointerId: 7,
            pointerType: 'touch',
            clientY,
          })
        );
      send('pointerdown', 130);
      send('pointermove', 268);
      const from = room.getBoundingClientRect().top;
      send('pointerup', 268);
      window.collapseCall(true);
      const anim = room.getAnimations().find((item) => Math.abs(item.effect.getTiming().duration - 225) < 1);
      if (anim) {
        anim.pause();
        anim.currentTime = 0;
      }
      const folded = room.getBoundingClientRect().top;
      if (anim) anim.currentTime = 80;
      const middle = room.getBoundingClientRect().top;
      window.collapseCall(false);
      const resumed = room.getBoundingClientRect().top;
      anim?.finish();
      return { from, folded, middle, resumed, animated: !!anim };
    });
    assert.equal(result.animated, !reduced, JSON.stringify(result));
    assert(Math.abs(result.from - result.folded) < 1, 'release position survives the native handoff');
    assert(Math.abs(result.middle - result.resumed) < 1, 'restore during the fold keeps the current pose');
    if (reduced) assert.equal(result.from, 0);
    else assert(result.from > result.middle && result.middle > 0);
  };
  await exercise(false);
  await exercise(true);
}

// During a rotation a WebView can report the previous visual height for
// longer than the layout viewport. No follow-up resize is guaranteed.
async function checkRotation(page) {
  for (const names of [
    ['a', 'b'],
    ['a', 'b', 'c', 'd', 'e'],
  ]) {
    await updateRoster(page, names, 2);
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 819 });
    });
    try {
      for (const [width, height] of [
        [852, 393],
        [393, 819],
        [844, 390],
        [393, 819],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        );
        const layout = await page.evaluate(() => {
          const box = (el) => el.getBoundingClientRect().toJSON();
          return {
            room: box(document.querySelector('.rtc')),
            shares: [...document.querySelectorAll('.rtc-screens .rtc-tile')].map(box),
            actions: [...document.querySelectorAll('.rtc-bottom button:not([hidden])')].map(box),
          };
        });
        assert.equal(layout.room.width, width);
        assert.equal(layout.room.height, height, 'old visual height clipped the controls');
        assert.equal(layout.shares.length, 2);
        assert.equal(layout.actions.length, 6);
        for (const box of [...layout.shares, ...layout.actions]) {
          assert(box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0);
          assert(box.right <= width + 0.5 && box.bottom <= height + 0.5, JSON.stringify(box));
        }
        const [left, right] = layout.shares;
        if (width > height) {
          assert(left.right <= right.left && right.right > width * 0.85);
          assert(Math.abs(left.top - right.top) < 1);
        } else assert(left.bottom <= right.top);
      }
    } finally {
      await page.evaluate(() => {
        delete window.visualViewport.height;
      });
    }
  }
  await updateRoster(page, []);
}

async function checkCameraProfile(page, token) {
  const others = ['a', 'b', 'c', 'd', 'e'];
  const saver = page.locator('[data-rtc=saver]');
  const chooseSaving = async (enabled) => {
    if ((await saver.getAttribute('aria-pressed')) === String(enabled)) return;
    await page.click('[data-rtc=settings]');
    await saver.click();
    await page.waitForSelector('[data-rtc=saver][aria-pressed="' + enabled + '"]');
    await page.click('[data-rtc=dismiss]');
  };
  // The earlier hit test can land on the data saver row on a wide
  // phone. Exercise both settings explicitly in this scenario.
  await chooseSaving(false);
  const choices = () => page.evaluate(() => window.displayTest.profiles);
  assert.deepEqual(await choices(), []);
  await updateRoster(page, others, 1);
  await updateRoster(page, others, 1);
  assert.deepEqual(await choices(), [true]);
  // Alternate full and half-size JPEGs in both orientations. The
  // outgoing track must retain its dimensions and its identity.
  const samples = await page.evaluate(async () => {
    const stats = window.displayTest;
    const { lastCamera, cameraCanvas } = stats;
    const video = document.querySelector('.rtc-faces [data-local=true] video');
    const track = video.srcObject.getVideoTracks()[0];
    const sizes = [];
    for (const [w, h, factor] of [
      [640, 480, 1],
      [320, 240, 2],
      [240, 320, 2],
      [480, 640, 1],
    ]) {
      const picture = document.createElement('canvas');
      picture.width = w;
      picture.height = h;
      const ctx = picture.getContext('2d');
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 0, w, h);
      const jpeg = picture.toDataURL('image/jpeg').split(',')[1];
      if (!(await window.cameraFrame(lastCamera, jpeg, undefined, factor))) throw Error('Rejected camera');
      const { width, height } = cameraCanvas;
      const color = cameraCanvas.getContext('2d').getImageData(width - 2, height - 2, 1, 1).data;
      if (color[0] < 240 || video.srcObject.getVideoTracks()[0] !== track)
        throw Error('Camera stream changed');
      sizes.push([width, height]);
    }
    return sizes;
  });
  assert.deepEqual(samples, [
    [640, 480],
    [640, 480],
    [480, 640],
    [480, 640],
  ]);
  const selectSelf = () => page.locator('.rtc-faces [data-local=true] .rtc-focus').evaluate((b) => b.click());
  await selectSelf();
  await selectSelf();
  assert.deepEqual(await choices(), [true, false, true]);
  await updateRoster(page, others.slice(0, 2), 1);
  assert.deepEqual(await choices(), [true, false, true, false]);
  await chooseSaving(true);
  assert.deepEqual(await choices(), [true, false, true, false, true]);
  await chooseSaving(false);
  assert.deepEqual(await choices(), [true, false, true, false, true, false]);
  await updateRoster(page, others, 1);
  await page.evaluate((id) => window.screenEnded(id, false), token);
  assert.deepEqual(await choices(), [true, false, true, false, true, false, true, false]);
  assert.equal(await page.evaluate(() => window.displayTest.cameraStops), 4, 'camera remained active');
  await updateRoster(page, []);
}

async function checkDeviceChoices(page) {
  await page.evaluate(() => {
    const list = (key) => [1, 2, 3].map((n) => ({ deviceId: key + n, label: key + ' ' + n }));
    window.displayTest.routes = {
      devices: list('Mic'),
      outputs: list('Output'),
      selected: 'Mic1',
      output: 'Output1',
    };
  });
  const control = (id) => page.locator('[data-rtc="' + id + '"]');
  const speaker = page.locator('[data-device=output]');
  const mic = page.locator('[data-device=audio]');
  const select = page.locator('.rtc-options button').nth(1);
  const back = page.locator('.rtc-back');
  const feedback = page.locator('.rtc-details .rtc-feedback');
  const open = async () => {
    await speaker.click();
    await select.click();
    await page.waitForSelector('.rtc-options button[aria-busy=true]');
    await page.waitForFunction(() => window.displayTest.pendingRoute != null);
  };
  await control('settings').click();
  const camera = page.locator('[data-device=video]');
  await camera.waitFor();
  const before = await page.evaluate(() => window.displayTest.tracks.length);
  for (const index of [1, 0]) {
    await camera.click();
    await page.locator('.rtc-option[aria-pressed=false]').click();
    await page.waitForSelector('[data-device=video][data-index="' + index + '"]:focus');
    assert.equal(await page.evaluate(() => window.displayTest.cameras), undefined);
    assert.equal(await page.evaluate(() => window.displayTest.tracks.length), before);
    assert.equal(await control('camera').getAttribute('aria-pressed'), 'false');
  }
  await open();
  await page.evaluate(() => {
    const stats = window.displayTest;
    window.complete(stats.pendingRoute, { error: 'Test headset disconnected' });
    delete stats.pendingRoute;
  });
  await feedback.waitFor();
  assert.equal(await feedback.textContent(), 'Test headset disconnected');
  assert.equal(await select.getAttribute('aria-busy'), null);
  assert(await select.evaluate((el) => document.activeElement === el), 'retry remains focused');
  await back.click();
  await page.waitForSelector('[data-device=output]:focus');
  await open();
  await back.click();
  await mic.click();
  await page.evaluate(() => {
    const stats = window.displayTest;
    stats.routes.output = 'Output2';
    window.complete(stats.pendingRoute, { data: stats.routes });
    delete stats.pendingRoute;
  });
  await page.waitForFunction(() =>
    document.querySelector('.rtc-options button')?.textContent.includes('Mic')
  );
  assert(await select.isVisible(), 'late output change left the microphone menu open');
  assert(await feedback.isHidden());
  await back.click();
  await page.waitForSelector('[data-device=audio]:focus');
  await page.waitForFunction(() =>
    document.querySelector('[data-device=output]')?.textContent.includes('Output 2')
  );
  await control('dismiss').click();
  await page.evaluate(() => {
    delete window.displayTest.routes;
  });
}

async function checkNativePicker(page) {
  await page.evaluate(() => {
    const stats = window.displayTest;
    window.complete(stats.poll, {
      data: {
        version: ++stats.version,
        choiceEnabled: true,
        watchEnabled: true,
        watchStream: true,
        peers: [{ id: 'one', user: 1, name: 'River', splitVideo: true }],
      },
    });
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.click('[data-ballot=open]');
  await page.click('[data-watch=movie]');
  await page.click('[data-watch=stream]');
  await page.waitForSelector('[data-watch=pick-stream]:enabled');
  assert.equal(await page.evaluate(() => window.displayTest.picks), 1);
  // Catching an outgoing page must not repeat the user's file request.
  await page.evaluate(() => {
    const panel = document.querySelector('.rtc-watch');
    const header = panel.querySelector('header');
    panel.querySelector('[data-watch=dismiss]').click();
    const [exit] = panel.getAnimations();
    exit.pause();
    exit.currentTime = 20;
    const rect = header.getBoundingClientRect();
    const send = (target, type) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          isPrimary: true,
          pointerId: 5,
          pointerType: 'touch',
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + 10,
        })
      );
    const capture = header.setPointerCapture;
    header.setPointerCapture = () => {};
    try {
      send(document.querySelector('.rtc-shade'), 'pointerdown');
      send(header, 'pointerup');
    } finally {
      header.setPointerCapture = capture;
    }
  });
  await page.waitForSelector('[data-watch=pick-stream]:enabled');
  assert.equal(await page.evaluate(() => window.displayTest.picks), 1);
  await page.click('[data-watch=pick-stream]');
  assert.equal(await page.evaluate(() => window.displayTest.picks), 2);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const target of ['[data-watch=stream]', '[data-watch=movie]', '[data-ballot=open]']) {
    assert(await page.evaluate(() => window.callBack()));
    await page.waitForSelector(target + ':focus');
  }
  assert.equal(await page.evaluate(() => window.displayTest.movieRequests), 0);
}

async function exercise(engine, origin) {
  const browser = await engine.launch(
    engine === chromium ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
  );
  try {
    const page = await browser.newPage({
      viewport: { width: 393, height: 819 },
      locale: 'ru',
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript((android) => {
      const stats = (window.displayTest = {
        last: 0,
        stops: 0,
        version: 1,
        profiles: [],
        media: [],
        picks: 0,
        movieRequests: 0,
        tracks: [],
      });
      const capture = HTMLCanvasElement.prototype.captureStream;
      HTMLCanvasElement.prototype.captureStream = function (...args) {
        const stream = capture.apply(this, args);
        stats.lastCanvas = this;
        if (args[0] === 24) stats.cameraCanvas = this;
        stats.tracks.push(...stream.getTracks());
        return stream;
      };
      stats.hold = (kind, token, generation) => {
        const decode = HTMLImageElement.prototype.decode;
        const held = {};
        const wait = new Promise((resolve, reject) => {
          held.resolve = resolve;
          held.reject = reject;
        });
        HTMLImageElement.prototype.decode = () => wait;
        try {
          held.ack = window[kind + 'Frame'](token, stats.fixture, generation);
          return held;
        } finally {
          HTMLImageElement.prototype.decode = decode;
        }
      };
      const handler = {
        postMessage(raw) {
          const { id, body } = JSON.parse(raw);
          let data = true;
          switch (body.action) {
            case 'close':
              stats.closed = true;
              break;
            case 'join':
              stats.joins = (stats.joins || []).concat(body);
              if (body.invite === 'expired') {
                queueMicrotask(() => window.complete(id, { code: 410, error: 'Call ended' }));
                return;
              }
              data = {
                id: 'fixture',
                peer: 'one',
                key: 'test',
                version: 1,
                mediaRevision: 0,
                ringEnabled: true,
                peers: [{ id: 'one', user: 1, name: 'River', splitVideo: true }],
              };
              break;
            case 'poll':
              stats.poll = id;
              return;
            case 'watchPick':
              stats.picks++;
              data = { cancelled: true };
              break;
            case 'watch':
              stats.movieRequests++;
              break;
            case 'audioDevices':
              if (stats.routes) {
                if (body.output) {
                  stats.pendingRoute = id;
                  return;
                }
                data = stats.routes;
              }
              break;
            case 'cameraStart':
              stats.cameras = (stats.cameras || []).concat(body.facing);
              stats.lastCamera = body.token;
              queueMicrotask(() => window.cameraFrame(body.token, stats.fixture));
              break;
            case 'cameraProfile':
              if (body.token !== stats.lastCamera) throw Error('Profile for a stale camera');
              stats.profiles.push(body.compact);
              break;
            case 'cameraStop':
              stats.cameraStops = (stats.cameraStops || 0) + 1;
              break;
            case 'screenStart':
              stats.last = body.token;
              if (stats.blocked) {
                const code = stats.blocked;
                stats.blocked = '';
                queueMicrotask(() => window.complete(id, { error: 'screenStart', code }));
                return;
              }
              if (stats.deny) {
                stats.deny = false;
                data = false;
              }
              break;
            case 'screenStop':
              stats.stops++;
              break;
            case 'media':
              stats.media.push(body);
              if (stats.holdMedia && body.screen) {
                stats.holdMedia = false;
                stats.pendingMedia = id;
                return;
              }
              break;
          }
          queueMicrotask(() => window.complete(id, { data }));
        },
      };
      if (android) window.CoronaAndroid = { request: (raw) => handler.postMessage(raw) };
      else
        Object.defineProperty(window, 'webkit', {
          configurable: true,
          value: { messageHandlers: { corona: handler } },
        });
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getSupportedConstraints: () => ({ echoCancellation: true, facingMode: true }),
          enumerateDevices: async () => [],
          getUserMedia: async ({ video, audio }) => {
            if (audio || !video) throw Error('No audio access in this scenario');
            const image = document.createElement('canvas');
            const stream = image.captureStream(10);
            const [track] = stream.getVideoTracks();
            Object.defineProperty(track, 'getSettings', {
              value: () => ({ facingMode: video.facingMode.ideal }),
            });
            image.getContext('2d').fillRect(0, 0, 50, 50);
            return stream;
          },
        },
      });
    }, engine === chromium);
    await page.goto(origin);
    // A native check may be opened from the same channel as a ringing call.
    // A declined permission and a late retry must not turn it into a new call.
    assert.equal(await page.locator('.rtc-lobby').count(), 0);
    await page.evaluate(() => {
      window.ready('Private check', 'check', 'expired', true);
      window.ready('Duplicate route', 'listen', '', true);
    });
    await page.waitForSelector('[data-rtc=preview]:enabled');
    assert.equal(await page.locator('.rtc-top strong').textContent(), 'Private check');
    assert.equal(await page.evaluate(() => window.displayTest.joins), undefined);
    await page.click('[data-rtc=audio]');
    await page.waitForSelector('[data-rtc=audio]:enabled');
    await page.click('[data-rtc=listen]');
    await page.waitForFunction(() => window.displayTest.closed);
    assert.deepEqual(
      await page.evaluate(() =>
        window.displayTest.joins.map(({ invite, mic, camera }) => ({ invite, mic, camera }))
      ),
      [{ invite: 'expired', mic: false, camera: false }]
    );
    await page.reload();
    await page.evaluate(
      (native) => window.ready('Screen test', 'listen', '', true, '', native),
      engine === webkit
    );
    const display = page.locator('[data-rtc=display]');
    await page.waitForSelector('[data-rtc=leave]:visible');
    assert(await display.isVisible());
    if (engine === webkit) {
      for (const [code, detail] of [
        ['simulator', 'В симуляторе'],
        ['requiresUpdate', 'iOS или iPadOS 27'],
        ['restricted', 'Проверьте ограничения'],
      ]) {
        await page.evaluate((code) => {
          window.displayTest.blocked = code;
        }, code);
        await display.click();
        await page.waitForFunction((text) => {
          const notice = document.querySelector('.rtc-notice');
          return !notice.hidden && notice.textContent.includes(text);
        }, detail);
        assert(await display.isEnabled());
        assert(await display.isVisible());
        assert.equal(await display.getAttribute('aria-pressed'), 'false');
        assert.equal(await page.locator('[data-rtc=cancel-share]').isVisible(), false);
        assert.equal(await page.evaluate(() => window.displayTest.tracks.length), 0);
      }
    }
    await checkPresenterUpdates(page);
    await checkNativeFold(page);
    await checkRotation(page);
    await checkDeviceChoices(page);
    await checkNativePicker(page);
    for (const [width, height] of [
      [320, 568],
      [375, 800],
      [430, 800],
      [620, 900],
      [621, 864],
      [412, 839],
      [863, 360],
      [412, 839],
      [844, 390],
      [393, 819],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction((height) => {
        const room = document.querySelector('.rtc');
        return room.clientHeight === height && room.clientWidth === window.innerWidth;
      }, height);
      const buttons = await page.locator('.rtc-bottom button:visible').evaluateAll((nodes) =>
        nodes.map((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return {
            id: el.dataset.rtc,
            x: r.x,
            y: r.y + r.height / 2,
            w: r.width,
            h: r.height,
            hit: el.contains(hit),
          };
        })
      );
      assert.deepEqual(
        buttons.map((b) => b.id),
        ['mic', 'camera', 'display', 'hand', 'invite', 'leave']
      );
      const minimum = engine === chromium ? 48 : 44;
      assert(
        buttons.every(
          (b, i) =>
            b.hit &&
            b.w >= minimum &&
            b.h >= minimum &&
            b.x >= 0 &&
            b.x + b.w <= width &&
            Math.abs(b.y - buttons[0].y) < 1 &&
            (!i || b.x >= buttons[i - 1].x + buttons[i - 1].w - 0.1)
        ),
        JSON.stringify({ width, height, buttons })
      );
    }
    await page.click('[data-rtc=settings]');
    assert.equal(await page.locator('.rtc-device:visible').count(), 3);
    await page.click('[data-pane=processing]');
    await page.waitForSelector('[data-section=processing]:visible');
    assert(await page.evaluate(() => window.callBack()));
    await page.waitForSelector('[data-pane=processing]:focus');
    await page.click('[data-pane=network]');
    await page.waitForSelector('.rtc-network-more:visible');
    await page.click('[data-pane=audio]');
    await page.waitForSelector('[data-pane=network]:focus');
    await page.waitForSelector('[data-rtc=saver]:visible');
    const hangup = await page.locator('[data-rtc=leave]').boundingBox();
    await page.mouse.click(hangup.x + hangup.width / 2, hangup.y + hangup.height / 2);
    // Wide sheets can cover this position, so close explicitly in that case.
    if (await page.locator('.rtc-details').isVisible()) await page.click('[data-rtc=dismiss]');
    assert(await page.locator('[data-rtc=leave]').isVisible());
    const frame = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 568;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#7798c4';
      ctx.fillRect(0, 0, 320, 568);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await page.evaluate((jpeg) => {
      window.displayTest.fixture = jpeg;
    }, frame);
    const start = async () => {
      const old = await page.evaluate(() => window.displayTest.last);
      await display.click();
      await page.waitForFunction((value) => window.displayTest.last > value, old);
      return page.evaluate(() => window.displayTest.last);
    };
    const send = (token) => page.evaluate(([id, body]) => window.screenFrame(id, body), [token, frame]);
    const cancel = await start();
    await page.evaluate((token) => window.screenEnded(token, false), cancel);
    await page.waitForSelector('[data-rtc=display]:enabled', { state: 'attached', timeout: 19000 });
    assert.equal(await display.getAttribute('aria-busy'), null);
    const abandoned = await start();
    await page.evaluate((token) => {
      window.displayTest.abandoned = window.displayTest.hold('screen', token);
    }, abandoned);
    await page.click('[data-rtc=cancel-share]');
    await page.waitForSelector('[data-rtc=display]:enabled', { state: 'attached', timeout: 19000 });
    assert.equal(await send(abandoned), false);
    const missing = await start();
    assert.equal(
      await page.evaluate(async () => {
        const { abandoned } = window.displayTest;
        abandoned.resolve();
        return abandoned.ack;
      }),
      false
    );
    await page.waitForSelector('[data-rtc=display]:enabled', { state: 'attached', timeout: 19000 });
    assert.equal(await send(missing), false);
    assert.equal(await display.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => window.displayTest.tracks.length), 0);
    const first = await start();
    assert.equal(await send(cancel), false);
    assert(
      await page.evaluate(async (id) => {
        const pending = window.displayTest.hold('screen', id);
        await window.screenFrame(id, '');
        pending.resolve();
        return pending.ack;
      }, first)
    );
    assert.equal(await page.evaluate(() => window.displayTest.tracks.length), 0);
    assert(await page.locator('[data-rtc=cancel-share]').isVisible());
    await page.evaluate(() => {
      window.displayTest.holdMedia = true;
    });
    assert(await send(first));
    await page.waitForFunction(() => window.displayTest.pendingMedia);
    // The local capture button must be immediately reusable even if the
    // server has still not acknowledged the change.
    await page.waitForSelector('[data-rtc=display]:enabled', { timeout: 1250 });
    assert(await page.evaluate(() => window.displayTest.media.at(-1)?.screen));
    assert.equal(await display.getAttribute('aria-pressed'), 'true');
    await checkFrameChanges(page);
    if (engine === chromium) {
      const readback = await page.evaluate(
        () => window.displayTest.lastCanvas.getContext('2d').getContextAttributes?.().willReadFrequently
      );
      assert.equal(readback, true, 'the display encoder reads every frame');
    }
    await checkInterruptedFrame(page, 'screen');
    assert(await page.evaluate((token) => window.screenFrame(token, ''), first));
    assert.equal(await display.getAttribute('aria-pressed'), 'true');
    assert(await send(first));
    assert(await page.locator('.rtc-sharing').isVisible());
    assert.equal(await page.locator('.rtc-screens video').count(), 0);
    assert.equal(await page.evaluate(() => window.displayTest.media.some((m) => m.mic || m.camera)), false);
    await display.click();
    await page.waitForFunction(
      () => window.displayTest.stops === 3 && !window.displayTest.media.at(-1)?.screen
    );
    const ordered = await page.evaluate(() => {
      const stats = window.displayTest;
      window.complete(stats.pendingMedia, { data: true });
      return stats.media.map((v) => v.mediaRevision);
    });
    assert(
      ordered.length >= 2 && ordered.at(-1) > ordered.at(-2),
      'a delayed start must not restore a stopped stream'
    );
    assert.equal(await send(first), false);
    const second = await start();
    assert(await send(second));
    await page.waitForFunction(() => window.displayTest.media.at(-1)?.screen);
    await page.evaluate((token) => window.screenEnded(token, false), second);
    await page.waitForFunction(() => !window.displayTest.media.at(-1)?.screen);
    await page.evaluate(() => {
      window.displayTest.deny = true;
    });
    const denied = await start();
    await page.waitForSelector('[data-rtc=display]:enabled');
    assert.equal(await send(denied), false);
    for (const fault of ['decode', 'empty', 'throw']) {
      const current = await start();
      const acknowledged = await page.evaluate(
        async ([token, fault]) => {
          const capture = HTMLCanvasElement.prototype.captureStream;
          try {
            if (fault === 'decode') return await window.screenFrame(token, 'broken');
            HTMLCanvasElement.prototype.captureStream = () => {
              if (fault === 'throw') throw Error('Capture failed');
              return new MediaStream();
            };
            return await window.screenFrame(token, window.displayTest.fixture);
          } finally {
            HTMLCanvasElement.prototype.captureStream = capture;
          }
        },
        [current, fault]
      );
      assert.equal(acknowledged, false, fault);
      await page.waitForSelector('[data-rtc=display]:enabled');
      assert.equal(await display.getAttribute('aria-pressed'), 'false');
      assert.equal(await send(current), false);
    }
    assert.equal(await page.evaluate(() => window.displayTest.stops), 6);
    // The local preview follows the lens. Mirroring never changes outgoing pixels.
    await page.click('[data-rtc=camera]');
    await page.waitForSelector('.rtc-mirror[data-local=true]');
    await page.click('[data-rtc=flip]');
    await page.waitForSelector('.rtc-mirror', { state: 'detached' });
    assert(await page.locator('.rtc-mirror-choice').isDisabled(), 'the rear lens cannot be mirrored');
    await page.click('[data-rtc=flip]');
    await page.waitForSelector('.rtc-mirror[data-local=true]');
    assert(await page.locator('.rtc-mirror-choice').isEnabled());
    await page.click('[data-rtc=settings]');
    assert.equal(
      await page.locator('[data-processing=echoCancellation]').count(),
      engine === chromium ? 1 : 0
    );

    await page.uncheck('.rtc-mirror-choice');
    await page.click('[data-rtc=dismiss]');
    await page.click('[data-rtc=flip]');
    await page.click('[data-rtc=flip]');
    await page.waitForSelector('[data-rtc=flip]:enabled');
    assert.equal(await page.locator('.rtc-mirror').count(), 0);
    if (engine === webkit) await checkInterruptedFrame(page, 'camera');
    const stalled = await start();
    assert(await send(stalled));
    await page.waitForFunction(() => window.displayTest.media.at(-1)?.screen);
    assert.equal(
      await page.evaluate((id) => {
        const held = window.displayTest.hold('screen', id);
        window.screenEnded(id, true);
        held.resolve();
        return held.ack;
      }, stalled),
      false
    );
    await page.waitForFunction(() => {
      const state = window.displayTest.media.at(-1);
      return state?.camera && !state.screen;
    });
    let final = await start();
    assert(await send(final));
    await page.waitForFunction(() => window.displayTest.media.at(-1)?.screen);
    if (engine === webkit) {
      await page.waitForFunction(
        () => window.displayTest.media.at(-1)?.screen && window.displayTest.media.at(-1)?.camera
      );
      const state = await page.evaluate(async () => {
        const { cameras, cameraStops, lastCamera, fixture } = window.displayTest;
        const stale = await window.cameraFrame(lastCamera - 1, fixture);
        const blank = await window.cameraFrame(lastCamera, '');
        const restored = await window.cameraFrame(lastCamera, fixture);
        return { cameras, cameraStops, stale, blank, restored };
      });
      assert.deepEqual(state, {
        cameras: ['user', 'environment', 'user', 'environment', 'user'],
        cameraStops: 4,
        stale: false,
        blank: true,
        restored: true,
      });
      await checkCameraProfile(page, final);
      final = await start();
      assert(await send(final));
    }
    // Change lenses from the same first-level row with a presentation
    // running. The previous lens closes, the display remains untouched.
    await page.click('[data-rtc=settings]');
    for (const index of [1, 0]) {
      await page.evaluate(() => {
        window.displayTest.oldLens = document
          .querySelector('.rtc-faces [data-local=true] video')
          .srcObject.getVideoTracks()[0];
      });
      await page.click('[data-device=video]');
      await page.locator('.rtc-option[aria-pressed=false]').click();
      await page.waitForSelector('[data-device=video][data-index="' + index + '"]:focus');
      await page.waitForFunction(() => {
        const previous = window.displayTest.oldLens;
        const current = document
          .querySelector('.rtc-faces [data-local=true] video')
          .srcObject?.getVideoTracks()[0];
        return previous.readyState === 'ended' && current?.readyState === 'live';
      });
      assert.equal(await display.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.rtc-mirror').count(), 0, 'keep each lens’s mirror preference');
    }
    await page.click('[data-rtc=dismiss]');
    assert(await send(final));
    await page.evaluate(() => {
      window.displayTest.images = [...document.querySelectorAll('.rtc video')];
    });
    await page.click('[data-rtc=leave]');
    assert(
      await page.evaluate(
        () =>
          window.displayTest.images.length > 0 &&
          window.displayTest.images.every((video) => video.srcObject === null)
      )
    );
    assert.equal(
      await page.evaluate(() => window.displayTest.tracks.every((track) => track.readyState === 'ended')),
      true
    );
    assert.equal(await send(final), false);
    assert.deepEqual(errors, []);
    console.log(engine.name() + ': native presentation, cancellation, stale frames and hangup passed');
  } finally {
    await browser.close();
  }
}
(async () => {
  checkNativeResume();
  const html = fs.readFileSync('ios/Corona/call.html');
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html;charset=utf-8');
    res.end(html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    for (const engine of [chromium, webkit]) {
      await exercise(engine, 'http://127.0.0.1:' + server.address().port);
    }
  } finally {
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
