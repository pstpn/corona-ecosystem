// Exercise delayed navigation and replies with a real, disposable demo workspace.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');

const engine = process.env.BROWSER || 'chromium';
const waitForTwoFrames = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function checkQuickReaction(page, row) {
  const words = row.locator('.words');
  const mine = row.locator('.reaction-mark[data-mark=heart][aria-pressed=true]');
  const before = await mine.count();
  for (const expected of [1 - before, before]) {
    // The row may move when its first reaction arrives. Locate it again for
    // the second pair. Real touchscreen events must still pass hit testing.
    await words.scrollIntoViewIfNeeded();
    const box = await words.boundingBox();
    const tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tap();
    assert.equal(await mine.count(), 1 - expected, 'single tap changed a reaction');
    await tap();
    await mine.waitFor({ state: expected ? 'visible' : 'detached' });
    assert.equal(await page.locator('#modal[open]').count(), 0);
    assert.equal(await page.textContent('#reply-bar'), '');
    await waitForTwoFrames(page);
  }
}

async function checkSwipe(page, row) {
  const cdp = await page.context().newCDPSession(page);
  const point = await row.locator('.words').boundingBox();
  const origin = { x: Math.round(point.x + 30), y: Math.round(point.y + point.height / 2) };
  const touch = async (type, dx = 0, dy = 0) => {
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        type === 'touchStart' || type === 'touchMove' ? [{ x: origin.x + dx, y: origin.y + dy, id: 1 }] : [],
    });
    await waitForTwoFrames(page);
  };
  const end = () => row.evaluate((el) => Promise.allSettled(el.getAnimations().map((anim) => anim.finished)));
  try {
    await touch('touchStart');
    await touch('touchMove', 38);
    assert(
      Math.abs((await row.locator('.words').boundingBox()).x - point.x - 38) < 2,
      'reply follows the finger'
    );
    await touch('touchCancel');
    await end();
    assert(!(await page.locator('#reply-bar').innerText()));
    await touch('touchStart');
    await touch('touchMove', 72);
    const angle = await row.evaluate((el) => {
      const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return (Math.atan2(m.b, m.a) * 180) / Math.PI;
    });
    assert(Math.abs(angle) < 0.01, 'only the reply arrow rotates, keeping the lines of text level');
    assert(await row.locator('.swipe-reply.ready').isVisible());
    await touch('touchMove', 12);
    await touch('touchEnd');
    await end();
    assert(!(await page.locator('#reply-bar').innerText()), 'reversing a swipe cancels');
    await touch('touchStart');
    await touch('touchMove', 70);
    await touch('touchEnd');
    await page
      .locator('#reply-bar')
      .getByText(/Iris Song/)
      .waitFor();
    await end();
    await page.tap('[data-action=cancel-reply]');
    const now = await row.locator('.words').boundingBox();
    origin.x = Math.round(now.x + Math.min(now.width - 6, 125));
    origin.y = Math.round(now.y + now.height / 2);
    await touch('touchStart');
    await touch('touchMove', -72);
    const visible = await row.boundingBox();
    assert(visible.x >= 0, 'an outward gesture must not clip the message');
    await touch('touchEnd');
    await page
      .locator('#reply-bar')
      .getByText(/Iris Song/)
      .waitFor();
    await end();
    await page.tap('[data-action=cancel-reply]');
  } finally {
    await cdp.detach();
  }
}

async function checkWorkspace(page, base) {
  const composer = page.locator('.composer textarea');
  const send = page.locator('.send-btn');
  const quote = page.locator('#reply-bar');
  const space = page.locator('.top .switch');
  const search = page.locator('.space-filter input');
  const nav = (app) => page.click('[data-nav="' + app + '"]');
  const group = (id) => page.locator('#switch-options [data-action=switch-to][data-id="' + id + '"]');
  const room = (id) => page.locator('#switch-options [data-action=room][data-id="' + id + '"]');
  const replyTo = async (id) => {
    await page.click('#log [data-msg="' + id + '"] [data-action=message-options]');
    await page.click('#modal [data-action=reply]');
  };
  const draft = 'A reply for Iris';
  const chat = '/api/v1/spaces/1/rooms/1/messages';
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/(messages|files)(\?|$)/.test(request.url()))
      posts.push({
        path: new URL(request.url()).pathname,
        body: request.url().endsWith('/messages') ? request.postDataJSON() : null,
      });
  });
  await page.goto(base);
  await page.click('[data-action=demo]');
  await page.waitForSelector('.space-cover');
  const activeChannel = page.locator('.space-grid .channel[aria-current=true]');
  assert.equal(
    await activeChannel.getAttribute('data-id'),
    await page.getAttribute('.resume-chat', 'data-id')
  );
  await space.click();
  const strip = page.locator('#switch-options .space-row');
  await strip.waitFor();
  const rows = await strip.locator('button').evaluateAll((buttons) => buttons.map((b) => b.offsetTop));
  assert(rows.length >= 2 && new Set(rows).size === 1, 'spaces share one horizontal row');
  await strip.locator('button').first().press('ArrowRight');
  assert(
    await strip
      .locator('button')
      .nth(1)
      .evaluate((b) => b === document.activeElement)
  );
  const menu = page.locator('#space-tools');
  const more = page.locator('[data-action=space-more]');
  assert.equal(await menu.isVisible(), false);
  await search.fill('gen');
  await more.click();
  assert(await menu.isVisible());
  for (const key of ['new-room', 'members', 'new-space', 'join']) {
    const control = menu.locator('[data-action="' + key + '"]');
    assert(await control.isVisible());
    const bounds = await control.boundingBox();
    assert(bounds.height >= 44 && bounds.width >= 44);
  }
  await page.keyboard.press('Escape');
  assert(!(await menu.isVisible()));
  assert.equal(await search.inputValue(), 'gen');
  await search.fill('');
  assert.equal(
    await page.getAttribute('#switch-options .channel[aria-current=true]', 'data-id'),
    await activeChannel.getAttribute('data-id')
  );
  await page.keyboard.press('Escape');
  await nav('calls');
  await page.click('#target-room');
  await page.click('[data-action=call-room][data-id="2"]');
  await nav('drive');
  await nav('calls');
  assert.equal(await page.getAttribute('#target-room', 'value'), '2');
  await page.click('#target-room');
  await page.click('[data-action=call-room][data-id="1"]');
  await nav('chat');
  const iris = page.locator('#log .message').filter({ hasText: 'Iris Song' }).last();
  const id = Number(await iris.getAttribute('data-msg'));
  assert(id > 0);
  await checkQuickReaction(page, iris);
  if (engine === 'chromium') {
    await iris.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.evaluate(() =>
      Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => a.effect.getTiming().iterations !== Infinity)
          .map((a) => a.finished)
      )
    );
    await checkSwipe(page, iris);
  }
  await replyTo(id);
  await composer.fill(draft);
  await nav('drive');
  await nav('chat');
  await quote.getByText(/Iris Song/).waitFor();
  assert.equal(await composer.inputValue(), draft);
  await page.reload();
  await quote.getByText(/Iris Song/).waitFor();
  assert.equal(await composer.inputValue(), draft);
  assert(await send.isEnabled());

  // A fetch held on the wire must not silently leave a live composer behind.
  const slowSpace = '**/api/v1/spaces/2';
  const gate = Promise.withResolvers();
  await page.route(slowSpace, async (route) => {
    await gate.promise;
    // WebKit can finish an aborted fetch before the delayed route resumes.
    await route.continue().catch((error) => {
      if (!/Route is already handled/.test(error.message)) throw error;
    });
  });
  try {
    await space.click();
    assert(await room(2).isVisible(), 'channels are available without typing');
    await search.fill('Week');
    const pending = page.waitForRequest(slowSpace);
    await group(2).click();
    await pending;
    await waitForTwoFrames(page);
    assert(await send.isDisabled());
    await page
      .locator('.space-chooser [role=status]')
      .getByText(/Weekend club/)
      .waitFor();
    await composer.evaluate((el) => el.form.requestSubmit());
    await page.setInputFiles('#upload', {
      name: 'draft.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hi'),
    });
    await waitForTwoFrames(page);
    assert.deepEqual(posts, []);
    await page.click('[data-action=cancel-switch]');
    assert.equal(await search.inputValue(), 'Week');
    await group(2).click();
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.space-chooser[open]', { state: 'hidden' });
    assert.equal(await composer.inputValue(), draft);
    assert(await send.isEnabled());
    assert.match(await quote.innerText(), /Iris Song/);
  } finally {
    gate.resolve();
    await page.unroute(slowSpace);
  }
  await page.route(slowSpace, (route) => route.fulfill({ status: 503, json: { error: 'Unavailable' } }), {
    times: 1,
  });
  await space.click();
  await search.fill('Weekend');
  await group(2).click();
  await page.locator('.space-chooser [role=alert]').waitFor();
  assert.equal(await search.inputValue(), 'Weekend');
  await page.click('[data-action=retry-switch]');
  await page.waitForURL(/space=2/);
  assert.equal(await composer.inputValue(), '');
  assert.equal(await quote.textContent(), '');
  assert.match(await space.innerText(), /Weekend club/);
  await space.click();
  await group(1).click();
  await page.waitForURL(/space=1/);
  await quote.getByText(/Iris Song/).waitFor();
  assert.equal(await composer.inputValue(), draft);

  // The chosen channel and its destination stay linked even if both are #general.
  await space.click();
  await room(2).click();
  await page.waitForURL(/room=2/);
  assert.equal(await composer.inputValue(), '');
  await composer.fill('Trip plans');
  await space.click();
  await room(1).click();
  await quote.getByText(/Iris Song/).waitFor();
  assert.equal(await composer.inputValue(), draft);
  await send.click();
  await page.locator('#log .words').filter({ hasText: draft }).first().waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, chat);
  assert.equal(posts[0].body.reply, id);
  await nav('events');
  const date = page.locator('#month .month-grid button:not(.out)').nth(12);
  await date.click();
  const selected = await date.getAttribute('data-id');
  const panel = page.locator('#panel');
  const offset = await panel.evaluate(
    (node) => (node.scrollTop = Math.min(93, node.scrollHeight - node.clientHeight))
  );
  await nav('drive');
  await page.click('[data-filter=photos]');
  await page.fill('#file-search', 'moon');
  await page.selectOption('#sort', 'size');
  await page.click('[data-action=view-list]');
  await nav('chat');
  assert.equal(await composer.inputValue(), '');
  assert.equal(await quote.textContent(), '');
  await nav('events');
  await page.waitForSelector('#month [aria-pressed=true]');
  assert.equal(await page.getAttribute('#month [aria-pressed=true]', 'data-id'), selected);
  assert(Math.abs((await panel.evaluate((el) => el.scrollTop)) - offset) <= 1);
  await nav('events');
  assert.equal(await panel.evaluate((el) => el.scrollTop), 0);
  await nav('drive');
  assert.equal(await page.inputValue('#file-search'), 'moon');
  assert.equal(await page.inputValue('#sort'), 'size');
  assert.equal(await page.getAttribute('[data-filter=photos]', 'aria-pressed'), 'true');
  await page.waitForSelector('#files .file-row');
  await space.click();
  await group(2).click();
  await page.waitForURL(/space=2/);
  assert.equal(await page.inputValue('#file-search'), '');
  assert.equal(await page.inputValue('#sort'), 'latest');
  await space.click();
  await group(1).click();
  await page.waitForURL(/space=1/);
  assert.equal(await page.inputValue('#file-search'), 'moon');

  // Do not turn a reply into a public unquoted message after a deletion.
  await nav('chat');
  const original = page.locator('#log .message').filter({ hasText: draft }).last();
  const localID = Number(await original.getAttribute('data-msg'));
  await replyTo(localID);
  await composer.fill('Second reply');
  await nav('drive');
  const removed = await page.request.delete(base + '/api/v1/spaces/1/messages/' + localID);
  assert.equal(removed.status(), 200);
  await nav('chat');
  await page.waitForSelector('#reply-bar [role=alert]');
  assert(await send.isDisabled());
  await composer.evaluate((el) => el.form.requestSubmit());
  assert.equal(await composer.inputValue(), 'Second reply');
  await waitForTwoFrames(page);
  assert.equal(posts.length, 1);
  await page.click('[data-action=cancel-reply]');
  assert(await send.isEnabled());
  assert.equal(await composer.inputValue(), 'Second reply');

  // Hold the outgoing request before the server sees it. A committed post
  // can also arrive on the live stream and legitimately dismiss the quote
  // before the HTTP response is released (covered in outbox.cjs).
  await replyTo(id);
  const deliver = Promise.withResolvers();
  const pendingPost = Promise.withResolvers();
  const confirmedPost = Promise.withResolvers();
  await page.route(
    '**' + chat,
    async (route) => {
      pendingPost.resolve(route.request().postDataJSON());
      await deliver.promise;
      try {
        const response = await route.fetch();
        await route.fulfill({ response });
        confirmedPost.resolve(response.status());
      } catch (error) {
        confirmedPost.reject(error);
      }
    },
    { times: 1 }
  );
  try {
    await send.click();
    const request = await pendingPost.promise;
    assert.equal(request.text, 'Second reply');
    assert.equal(request.reply, id);
    await page.click('[data-action=cancel-reply]');
    assert.equal(await composer.inputValue(), 'Second reply');
    assert.equal(await quote.textContent(), '');
    await nav('drive');
  } finally {
    deliver.resolve();
  }
  assert.equal(await confirmedPost.promise, 200);
  await page.unrouteAll({ behavior: 'wait' });
  await nav('chat');
  assert.equal(await composer.inputValue(), 'Second reply');
  assert.equal(await quote.textContent(), '');
  await page.reload();
  assert.equal(await composer.inputValue(), 'Second reply');
  assert.equal(await quote.textContent(), '');

  // A transport that ignores cancellation must not commit an older choice.
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (path, init) => {
      if (!String(path).endsWith('/spaces/2')) return fetch(path, init);
      const response = await fetch(path, { ...init, signal: undefined });
      await new Promise((resolve) => (window.finishFirstChoice = resolve));
      window.fetch = fetch;
      return response;
    };
  });
  await space.click();
  await group(2).click();
  await page.waitForFunction(() => window.finishFirstChoice);
  await room(2).click();
  await page.waitForURL(/space=1&room=2/);
  await page.evaluate(() => window.finishFirstChoice());
  await waitForTwoFrames(page);
  assert.equal(await composer.inputValue(), 'Trip plans');
  assert.match(page.url(), /space=1&room=2/);

  // Only store the user's text and reply ID, never a copy of the other person's words.
  await space.click();
  await room(1).click();
  await replyTo(id);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('corona:draft.1.1.1.v2'))), {
    text: 'Second reply',
    reply: id,
  });
  await page.evaluate(() => localStorage.setItem('corona:draft.1.1.3', '{"text":"legacy","reply":1}'));
  // The chooser must also stay cancellable if the space itself loaded but
  // the first page in the destination has not arrived.
  const slowHistory = '**/spaces/1/rooms/3/messages';
  const holdHistory = Promise.withResolvers();
  await page.route(slowHistory, async (route) => {
    await holdHistory.promise;
    await route.continue().catch((error) => {
      if (!/Route is already handled/.test(error.message)) throw error;
    });
  });
  await space.click();
  const requested = page.waitForRequest(slowHistory);
  await room(3).click();
  try {
    await requested;
    assert(await send.isDisabled());
    await composer.evaluate((el) => el.form.requestSubmit());
    assert.equal(posts.length, 2);
    await page.keyboard.press('Escape');
    assert.equal(await composer.inputValue(), 'Second reply');
    assert.match(await quote.innerText(), /Iris Song/);
  } finally {
    holdHistory.resolve();
    await page.unroute(slowHistory);
  }
  await space.click();
  await room(3).click();
  await page.waitForURL(/space=1&room=3/);
  assert.equal(await composer.inputValue(), '{"text":"legacy","reply":1}');
  assert.equal(await quote.textContent(), '');
  await composer.fill('Draft in darkroom');
  assert.equal(await page.evaluate(() => localStorage.getItem('corona:draft.1.1.3')), null);
  await space.click();
  await room(1).click();
  await quote.getByText(/Iris Song/).waitFor();

  // Force the quote past page 1. A temporary lookup failure can be retried
  // without accidentally dropping the reply or sending it as ordinary text.
  await nav('drive');
  for (let n = 0; n < 62; n++) {
    const response = await page.request.post(base + chat, { data: { text: 'Later note ' + n } });
    assert.equal(response.status(), 200);
  }
  const lookup = /\/messages\?after=\d+&before=\d+$/;
  await page.route(lookup, (route) => route.fulfill({ status: 503, json: { error: 'Unavailable' } }));
  await nav('chat');
  await page.waitForSelector('[data-action=retry-reply]');
  assert(await send.isDisabled());
  await page.unroute(lookup);
  await page.click('[data-action=retry-reply]');
  await quote.getByText(/Iris Song/).waitFor();
  assert(await send.isEnabled());
  const log = page.locator('#log');
  await log.evaluate((el) => {
    el.scrollTop = -320;
  });
  await waitForTwoFrames(page);
  const reading = () =>
    log.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const row = [...el.querySelectorAll('.message')].find(
        (item) => item.getBoundingClientRect().bottom > top
      );
      return {
        scroll: el.scrollTop,
        height: el.clientHeight,
        total: el.scrollHeight,
        id: row?.dataset.msg,
        y: row?.getBoundingClientRect().top - top,
      };
    });
  const previous = await reading();
  assert(previous.scroll < -160);
  await nav('drive');
  const fresh = page.waitForResponse(
    (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === chat
  );
  await nav('chat');
  await fresh;
  await quote.getByText(/Iris Song/).waitFor();
  await waitForTwoFrames(page);
  const restored = await reading();
  assert(
    previous.id === restored.id && Math.abs(restored.y - previous.y) < 2,
    'reading position survives a trip to Drive ' + JSON.stringify({ previous, restored })
  );
  await page.click('.top [data-action=settings]');
  const sound = page.locator('[data-action=ring-sound]');
  assert.equal(await sound.getAttribute('aria-checked'), 'true');
  await sound.click();
  assert.equal(await sound.getAttribute('aria-checked'), 'false');
  await sound.click();
  assert.equal(await sound.getAttribute('aria-checked'), 'true');
  await page.click('[data-action=logout]');
  await page.waitForSelector('[data-action=confirm-logout]');
  await page.keyboard.press('Escape');
  assert.equal(await composer.inputValue(), 'Second reply');
  await page.click('.top [data-action=settings]');
  await page.click('[data-action=logout]');
  await page.click('[data-action=confirm-logout]');
  await page.waitForSelector('.front-apps');
  assert.deepEqual(
    await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('corona:draft.1.'))),
    []
  );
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
    await checkWorkspace(page, base);
    assert.deepEqual(errors, []);
    console.log(engine + ' workspace destinations, cancellation, replies, filters and calendar passed.');
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
