// Two isolated sessions and a disposable loopback workspace. Record actual
// animation starts so an acknowledgement and its watch event count only once.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');
const engine = process.env.BROWSER || 'chromium';
const chat = '/api/v1/spaces/1/rooms/1/messages';
const field = '.composer textarea';
const menu = '#modal.message-menu[open]';
const more = '[data-action=message-options]';
const editor = '.composer[data-edit] textarea';
const action = (page, name) => page.locator('#modal [data-action="' + name + '"]').first();
const row = (page, text) =>
  page.locator('#log [data-msg]').filter({ has: page.locator('.words', { hasText: text }) });
const frame = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function open(page, origin, errors) {
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(7500);
  await page.addInitScript(() => {
    window.messageEffects = [];
    window.messageTimings = {};
    document.addEventListener('animationstart', (event) => {
      if (/^message-(send|receive|edit|delete)$/.test(event.animationName)) {
        window.messageEffects.push(event.animationName.slice('message-'.length));
        window.messageTimings[event.animationName] =
          parseFloat(getComputedStyle(event.target).animationDuration) * 1000;
      }
    });
  });
  await Promise.all([
    page.waitForResponse(origin + '/api/v1/watch'),
    page.goto(origin + '/chat?space=1&room=1'),
  ]);
  await page.waitForSelector('#log .words');
}

async function effects(page, expected) {
  await frame(page);
  await page.waitForFunction(() => !document.querySelector('#log [data-motion]'));
  // An incoming message can beat a concurrent edit back from the server.
  // Require each effect exactly once without prescribing network order.
  const actual = await page.evaluate(() => window.messageEffects.splice(0));
  assert.deepEqual(actual.sort(), [...expected].sort());
}

async function hold(page, target) {
  const box = await target.boundingBox();
  const point = { x: Math.round(box.x + 25), y: Math.round(box.y + box.height / 2) };
  if (engine === 'chromium') {
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await page.waitForSelector(menu);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
      await session.detach();
    }
  } else {
    const pointer = {
      pointerType: 'touch',
      pointerId: 45,
      isPrimary: true,
      clientX: point.x,
      clientY: point.y,
    };
    await target.dispatchEvent('pointerdown', pointer);
    await page.waitForSelector(menu);
    await target.dispatchEvent('pointerup', pointer);
  }
  await frame(page);
  assert(await page.isVisible(menu), 'a long press opens just one sheet');
}

async function changes(owner, guest) {
  const draft = 'Keep this draft';
  const original = 'Please bring the lenses';
  const revised = 'Please bring the filters too';
  const tap = () =>
    owner.locator('.composer [data-action=upload]').evaluate((button) => {
      const pointer = { bubbles: true, isPrimary: true, pointerId: 7, pointerType: 'touch' };
      button.dispatchEvent(new PointerEvent('pointerdown', pointer));
      const rays = document.querySelectorAll('.touch-rays i');
      const duration = rays[0]?.getAnimations()[0]?.effect.getTiming().duration;
      button.dispatchEvent(new PointerEvent('pointercancel', pointer));
      return [rays.length, duration ?? 0, document.querySelectorAll('.touch-rays').length];
    });
  assert.deepEqual(await tap(), [6, 286, 0]);
  const upload = owner.locator('.composer [data-action=upload]');
  await upload.evaluate((el) => el.setAttribute('aria-expanded', 'true'));
  assert.deepEqual(await tap(), [0, 0, 0], 'closing an open control never emits rays');
  await upload.evaluate((el) => el.removeAttribute('aria-expanded'));
  const send = async (value) => {
    await owner.fill(field, value);
    await owner.press(field, 'Enter');
    await Promise.all([owner, guest].map((p) => row(p, value).waitFor()));
  };
  await effects(owner, []);
  await send(original);
  await effects(owner, ['send']);
  assert.equal(await owner.evaluate(() => window.messageTimings['message-send']), 232);
  await effects(guest, ['receive']);
  const message = row(owner, original);
  const target = message.locator(more);
  const before = owner.locator('#log [data-msg]').nth(-2);
  const reference = await before.elementHandle();
  await before.locator(more).click();
  await action(owner, 'reply').click();
  await owner.fill(field, draft);
  const quote = await owner.innerText('#reply-bar');
  await owner.evaluate(() => window.loadMessages('refresh'));
  assert(await reference.evaluate((el) => el.isConnected), 'unchanged rows stay mounted');
  await effects(owner, []);
  const mobile = row(guest, original);
  assert.equal(await mobile.locator(more).count(), 1);
  await hold(guest, mobile.locator('.words'));
  assert.equal(await action(guest, 'edit-message').count(), 0);
  assert.equal(await action(guest, 'delete-message').count(), 0);
  await guest.keyboard.press('Escape');
  await target.focus();
  await owner.keyboard.press('Shift+F10');
  await action(owner, 'edit-message').click();
  assert.equal(await owner.inputValue(editor), original);
  await owner.fill(editor, '    ');
  assert.equal(await owner.locator('#modal[open]').count(), 0, 'edits stay in the composer');
  await owner.waitForSelector('#modal', { state: 'hidden' });
  assert(await owner.isDisabled('.composer .send-btn'));
  await owner.keyboard.press('Escape');
  assert(await target.evaluate((el) => el === document.activeElement));
  assert.equal(await owner.inputValue(field), draft);
  await message.locator('.words').click({ button: 'right' });
  await action(owner, 'edit-message').click();
  await owner.fill(editor, revised);
  await owner.press(editor, 'Control+Enter');
  for (const p of [owner, guest]) {
    await row(p, revised).locator('.who small').waitFor();
    await effects(p, ['edit']);
    assert.equal(await p.evaluate(() => window.messageTimings['message-edit']), 303);
  }
  assert(await reference.evaluate((el) => el.isConnected));
  const edited = row(owner, revised);
  assert(await edited.locator(more).evaluate((el) => el === document.activeElement));
  await edited.locator(more).click();
  await action(owner, 'delete-message').click();
  assert(
    await owner
      .locator('#modal .modal-body [data-action=close]')
      .evaluate((el) => el === document.activeElement)
  );
  await owner.keyboard.press('Escape');
  assert(await edited.isVisible());
  await edited.locator(more).click();
  await action(owner, 'delete-message').click();
  await action(owner, 'remove-message').click();
  for (const p of [owner, guest]) {
    await row(p, revised).waitFor({ state: 'detached' });
    await effects(p, ['delete']);
  }
  assert(
    await reference.evaluate((el) => el.contains(document.activeElement)),
    'focus returns to a surviving message'
  );
  assert.equal(await owner.inputValue(field), draft);
  assert.equal(await owner.innerText('#reply-bar'), quote);
  await owner.click('[data-action=cancel-reply]');
  await owner.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await tap(), [0, 0, 0]);
  await send('Quiet arrival');
  await effects(owner, []);
  await effects(guest, ['receive']);
  await owner.emulateMedia({ reducedMotion: 'no-preference' });
}

async function selection(owner, guest, origin) {
  const text = 'Quiet arrival';
  const message = row(owner, text);
  const id = await message.getAttribute('data-msg');
  const words = message.locator('.words');
  await words.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await words.dispatchEvent('pointerdown', { button: 2, pointerType: 'mouse' });
  await words.dispatchEvent('contextmenu', { button: 2 });
  assert(!(await owner.isVisible(menu)), 'selection keeps the native context menu');
  const reaction = await guest.request.post(origin + '/api/v1/spaces/1/messages/' + id + '/react', {
    data: { emoji: '👍' },
  });
  assert.equal(reaction.status(), 200);
  await message.locator('.reactions').waitFor();
  assert.equal(await owner.evaluate(() => getSelection().toString()), text);
  await owner.evaluate(() => getSelection().removeAllRanges());
  await effects(owner, []);
  const link = 'https://example.test/album';
  await guest.fill(field, link);
  await guest.tap('.send-btn');
  const target = row(guest, link);
  await target.locator('a').waitFor();
  await effects(guest, ['send']);
  await effects(owner, ['receive']);
  const pointer = { pointerType: 'touch', pointerId: 32, isPrimary: true, clientX: 87, clientY: 325 };
  await target.locator('.words').dispatchEvent('pointerdown', pointer);
  await target.locator('.words').dispatchEvent('pointercancel', pointer);
  await target.locator('a').dispatchEvent('pointerdown', pointer);
  await guest.waitForTimeout(500);
  await target.locator('a').dispatchEvent('pointerup', pointer);
  assert(!(await guest.isVisible(menu)), 'cancelled gestures and links must not open actions');
  await target.locator(more).tap();
  assert(await action(guest, 'edit-message').isVisible());
  assert(await action(guest, 'delete-message').isVisible());
  await guest.keyboard.press('Escape');
  await row(owner, link).locator(more).click();
  assert.equal(await action(owner, 'edit-message').count(), 0);
  assert(await action(owner, 'delete-message').isVisible(), 'owner can moderate another author');
  await owner.keyboard.press('Escape');
}

async function reactions(owner, guest) {
  const text = 'Quiet arrival';
  const message = row(owner, text);
  const id = Number(await message.getAttribute('data-msg'));
  const url = '**/spaces/1/messages/' + id + '/react';
  const state = '[data-mark=heart]';
  const original = await message.locator('.words').elementHandle();
  const writes = [],
    reads = [];
  const first = Promise.withResolvers(),
    release = Promise.withResolvers();
  const onRead = (request) => {
    const target = new URL(request.url());
    if (request.method() === 'GET' && target.pathname === chat) reads.push(target.searchParams);
  };
  guest.on('request', onRead);
  await owner.route(url, async (route) => {
    writes.push(route.request().postDataJSON().selected);
    if (writes.length === 1) {
      first.resolve();
      await release.promise;
    }
    await route.continue();
  });
  try {
    await message.locator(more).click();
    const buttons = owner.locator('.emoji-line button');
    assert.equal(await buttons.count(), 6);
    assert(
      await buttons.evaluateAll((items) =>
        items.every(
          (b) => b.querySelector('svg') && b.getAttribute('aria-label') && b.textContent.trim() === ''
        )
      )
    );
    await owner.evaluate(() => {
      window.addEventListener(
        'click',
        () => {
          window.reactionRays = document.querySelectorAll('body > .touch-rays i').length;
        },
        { once: true }
      );
    });
    await owner.locator('.emoji-line ' + state).click();
    assert.equal(await owner.evaluate(() => window.reactionRays), 6);
    await first.promise;
    await message.locator(state + '[aria-pressed=true]').waitFor();
    assert.equal(await row(guest, text).locator(state).count(), 0, 'no server response yet');
    await message.locator(state).click();
    assert.equal(await message.locator(state).count(), 0);
    assert.deepEqual(writes, [true], 'one active write per mark');
    const removed = owner.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url().endsWith('/' + id + '/react') &&
        r.request().postDataJSON().selected === false
    );
    release.resolve();
    await removed;
    assert.deepEqual(writes, [true, false]);
    await message.locator(more).click();
    await owner.locator('.emoji-line [data-mark=fire]').click();
    await row(guest, text).locator('[data-mark=fire]').waitFor();
    assert(
      reads.length > 0 &&
        reads.every(
          (params) => Number(params.get('after')) === id - 1 && Number(params.get('before')) === id + 1
        ),
      'reaction must read a single message'
    );
    assert(await original.evaluate((node) => node.isConnected), 'text was not replaced');
    assert.equal(await message.locator(state).count(), 0);
  } finally {
    release.resolve();
    guest.off('request', onRead);
    await owner.unroute(url);
  }
}

async function racingRefresh(owner, guest, origin) {
  const id = await row(owner, 'Quiet arrival').getAttribute('data-msg');
  const changed = 'Changed while loading';
  const arriving = 'Arrived while loading';
  const previous = await owner.request.get(origin + chat);
  const held = Promise.withResolvers();
  const history = '**' + chat + '*';
  await owner.route(
    history,
    async (route) => {
      await held.promise;
      await route.fulfill({ response: previous });
    },
    { times: 1 }
  );
  try {
    const pending = owner.waitForRequest(history);
    const patch = await owner.request.patch(origin + '/api/v1/spaces/1/messages/' + id, {
      data: { text: changed },
    });
    assert.equal(patch.status(), 200);
    await pending;
    const sent = await guest.request.post(origin + chat, { data: { text: arriving } });
    assert.equal(sent.status(), 200);
    await row(owner, arriving).waitFor();
    await row(owner, changed).waitFor();
    await effects(owner, ['edit', 'receive']);
  } finally {
    held.resolve();
  }
  await owner.unrouteAll({ behavior: 'wait' });
  await effects(owner, []);
  assert.equal(await row(owner, changed).count(), 1);
  assert.equal(await row(owner, arriving).count(), 1);
}

async function delayed(owner, guest, origin) {
  const submitted = 'Delivered once';
  const next = 'The next draft';
  const held = Promise.withResolvers();
  await owner.route(
    '**' + chat,
    async (route) => {
      const response = await route.fetch();
      await held.promise;
      await route.fulfill({ response });
    },
    { times: 1 }
  );
  await owner.fill(field, submitted);
  await owner.press(field, 'Enter');
  try {
    await row(owner, submitted).waitFor();
    await effects(owner, ['send']);
    await owner.fill(field, next);
    await owner.locator('#log').evaluate((log) => {
      log.scrollTop = -320;
    });
    await frame(owner);
  } finally {
    held.resolve();
  }
  await owner.waitForFunction(() => !document.querySelector('.composer').dataset.busy);
  assert.equal(await owner.inputValue(field), next);
  assert.equal(await row(owner, submitted).count(), 1);
  assert(
    Math.abs((await owner.locator('#log').evaluate((log) => log.scrollTop)) + 320) < 2,
    'late acknowledgement moved the reader'
  );
  await effects(owner, []);
  await owner.unrouteAll({ behavior: 'wait' });

  // Revalidation after an edit may have fetched an extra history page.
  await owner.reload();
  await owner.waitForSelector('#log [data-action=older]');
  await effects(owner, []);
  await owner.click('#log [data-action=older]');
  await owner.waitForFunction(() => document.querySelectorAll('#log [data-msg]').length > 60);
  await effects(owner, []);
  const ref = await owner.locator('#log [data-msg]').nth(2).elementHandle();
  const top = (await ref.boundingBox()).y;
  const incoming = 'Below the viewport';
  const response = await guest.request.post(origin + chat, { data: { text: incoming } });
  assert.equal(response.status(), 200);
  await row(owner, incoming).waitFor({ state: 'attached' });
  await owner.evaluate(() => window.loadMessages('refresh'));
  assert(Math.abs((await ref.boundingBox()).y - top) < 2, 'incoming messages displaced an older page');
  await effects(owner, []);
  await owner.click('[data-nav=drive]');
  await owner.waitForSelector('#file-search');
  await owner.click('[data-nav=chat]');
  await owner.waitForSelector('#log .words');
  await effects(owner, []);
  assert.equal(await owner.inputValue(field), next);

  await owner.click('[data-action=search-chat]');
  await owner.fill('#searchbar input', 'Photo note 49');
  await owner.press('#searchbar input', 'Enter');
  await owner.waitForFunction(() => document.querySelectorAll('#log [data-msg]').length === 1);
  await effects(owner, []);
  await owner.press(field, 'Enter');
  await row(owner, next).waitFor();
  await effects(owner, ['send']);
  assert(await owner.isHidden('#searchbar'));
}

(async () => {
  const server = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-demo', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const [line] = await once(server.stdout, 'data');
    const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium' ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
    );
    const owner = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      serviceWorkers: 'block',
      locale: 'en',
    });
    const guest = await browser.newPage({
      viewport: { width: 393, height: 852 },
      serviceWorkers: 'block',
      hasTouch: true,
      locale: 'ru',
    });
    const post = async (page, url, data = {}) => {
      const response = await page.request.post(origin + url, { data });
      assert.equal(response.status(), 200, url);
      return response.json();
    };
    await post(owner, '/api/v1/demo');
    const { invite } = await post(owner, '/api/v1/spaces/1/invites');
    await post(guest, '/api/v1/register', {
      invite,
      handle: 'reader',
      name: 'Reader',
      password: 'a local test password',
    });
    for (let i = 0; i < 62; i++) await post(guest, chat, { text: 'Photo note ' + i });
    const errors = [];
    await Promise.all([owner, guest].map((p) => open(p, origin, errors)));
    await changes(owner, guest);
    await selection(owner, guest, origin);
    await reactions(owner, guest);
    await racingRefresh(owner, guest, origin);
    await delayed(owner, guest, origin);
    assert.deepEqual(errors, []);
    console.log(
      engine + ' chat delivery, edit, deletion, focus, long press, reduced motion and scroll anchors passed.'
    );
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      const ended = once(server, 'exit');
      server.kill('SIGTERM');
      await ended;
    }
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
