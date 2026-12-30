// Exercise a real server with selected responses held at the client boundary.
// These tests operate through the interface, even when a pending request is
// cancelled after the server has already done the work.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const assert = require('node:assert/strict');
const play = require('playwright');

const engine = process.env.BROWSER || 'chromium';
const space = '/api/v1/spaces/1';
const room = (id) => space + '/rooms/' + id;
const frames = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

async function hold(page, path, method = 'GET') {
  await page.evaluate(
    ({ path, method }) => {
      const real = window.fetch;
      const matches = (target, options) => String(target).startsWith(path) && options?.method === method;
      window.reached = false;
      window.fetch = async (target, options) => {
        if (!matches(target, options)) return real(target, options);
        window.fetch = real;
        const response = await real(target, { ...options, signal: undefined });
        window.reached = true;
        await new Promise((resolve) => {
          window.continueDelivery = resolve;
        });
        return response;
      };
    },
    { path, method }
  );
  return {
    waiting: () => page.waitForFunction(() => window.reached),
    finish: async () => {
      await page.evaluate(() => window.continueDelivery());
      await frames(page);
    },
  };
}

async function checkFirstPaint(page) {
  const first = await hold(page, room(1) + '/messages');
  await page.click('[data-nav=chat]');
  await first.waiting();
  await frames(page);
  assert(
    await page.locator('.space-cover').isVisible(),
    'keep the prior page until the first history arrives'
  );
  assert.equal(await page.locator('.composer').count(), 0);
  await first.finish();
  await page.locator('#log .message').last().waitFor();
  assert(await page.locator('.send-btn').isDisabled());

  await page.click('[data-action=lens]');
  await page.fill('.lens-query input', 'moon');
  const files = page.locator('.lens-hit[data-type=file]');
  await files.first().waitFor();
  const count = await files.count();
  const narrow = await hold(page, space + '/search', 'POST');
  await page.click('.lens-toggle');
  await page.click('[data-kind=file]');
  await narrow.waiting();
  assert.equal(await files.count(), count, 'keep matching files during a filter change');
  assert.equal(await page.locator('.lens-hit:not([data-type=file])').count(), 0);
  await page.fill('.lens-query input', 'a completely different query');
  assert.equal(await files.count(), 0, 'a different query must clear old results');
  await narrow.finish();
  assert.equal(await files.count(), 0, 'a late response cannot reinstate old results');
  await page.click('.lens-reset');
  await page.keyboard.press('Escape');
  console.log(engine, 'No empty first frame, filter continuity and stale search cancellation passed');
}

async function position(page) {
  return page.locator('#log').evaluate((log) => {
    const top = log.getBoundingClientRect().top;
    const row = [...log.querySelectorAll('.message')].find(
      (item) => item.getBoundingClientRect().bottom > top
    );
    return { id: row?.dataset.msg, y: row?.getBoundingClientRect().top - top };
  });
}
async function checkTabInterruptions(page) {
  const choose = async (...routes) =>
    page.evaluate((list) => {
      for (const route of list) {
        const tab = document.querySelector('[data-nav="' + route + '"]');
        tab.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, pointerType: 'touch' })
        );
        tab.click();
      }
    }, routes);
  await choose('drive', 'events', 'calls', 'chat');
  await page.waitForSelector('[data-nav=chat][aria-current=page]');
  await frames(page);
  assert(await page.locator('#log .message').first().isVisible());
  await choose('drive', 'calls', 'events');
  await page.waitForSelector('#agenda');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await frames(page);
  await choose('drive');
  await page.waitForSelector('#files');
  assert(!(await page.locator('html[data-tab-motion]').count()), 'no leftover animation layer');
  const marker = page.locator('.tabs [aria-current] .selection-cue');
  assert.deepEqual(
    await marker.evaluate((el) => [el.offsetWidth, el.offsetHeight, el.getAnimations().length]),
    [6, 6, 0]
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await choose('chat');
  await page.waitForSelector('#log .message');
  await marker.evaluate((el) => Promise.allSettled(el.getAnimations().map((a) => a.finished)));
  assert.equal(await page.locator('.tabs .selection-cue').count(), 1);
  assert.equal(await page.locator('.tabs [aria-current]').getAttribute('data-nav'), 'chat');
  console.log(engine, 'Rapid tab choices and reduced motion passed');
}
async function keptPosition(page, before) {
  await frames(page);
  const after = await position(page);
  assert(
    before.id && before.id === after.id && Math.abs(before.y - after.y) < 2,
    JSON.stringify({ before, after })
  );
}

async function checkHistory(page) {
  const lens = () => page.click('[data-action=lens]');
  const firstHit = '.lens-hit[data-type=message]';
  const context = '.context-dialog[open] .message-context';
  const original = page.locator(context + ' .message.found');
  await lens();
  await page.fill('.lens-query input', 'tripod');
  await page.fill('.lens-query input', 'ridge');
  const hit = page
    .locator(firstHit)
    .filter({ hasText: /ridge trail/i })
    .first();
  await hit.click();
  await original.waitFor();
  const id = await original.getAttribute('data-msg');
  assert.equal(await page.locator('#log [data-msg="' + id + '"]').count(), 0);
  await original.locator('[data-action=message-options]').click();
  await page.click('#modal [data-action=reply]');
  await page
    .locator('#reply-bar .reply-preview')
    .filter({ hasText: /ridge trail/i })
    .waitFor();
  await page.fill('.composer textarea', 'Meeting at sunset');
  assert(await page.locator('.send-btn').isEnabled());
  await page.click('[data-action=cancel-reply]');

  // A delayed older result must not replace a newly opened account sheet.
  const slow = await hold(page, room(1) + '/messages?before=');
  await lens();
  await hit.click();
  await slow.waiting();
  await page.click('.top [data-action=settings]');
  await slow.finish();
  assert(await page.locator('#modal.settings-dialog[open]').isVisible());
  await page.keyboard.press('Escape');

  // Closing a search also withdraws the navigation started inside it.
  const delayedChannel = await hold(page, room(2) + '/messages');
  await lens();
  await page.fill('.lens-query input', '');
  await page.click('.lens-results [data-action=room][data-id="2"]');
  await delayedChannel.waiting();
  await page.keyboard.press('Escape');
  await page.waitForSelector('#modal[open]', { state: 'hidden' });
  await delayedChannel.finish();
  assert.match(page.url(), /room=1/);
  assert.equal(await page.inputValue('.composer textarea'), 'Meeting at sunset');

  await page.locator('[data-action=older]').click();
  const first = page.locator('#log [data-msg="' + id + '"]');
  await first.waitFor();
  await first.evaluate((row) => row.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await frames(page);
  const anchored = await position(page);
  const readAgain = page.waitForResponse((r) => r.url().includes(room(1) + '/messages?before='));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await readAgain;
  await keptPosition(page, anchored);
  await first.locator('[data-action=message-options]').click();
  await page.click('.emoji-line button:first-child');
  await page.waitForSelector('#log [data-msg="' + id + '"] [data-action=react][aria-pressed=true]');
  await keptPosition(page, anchored);
  console.log(engine, 'Reply to context, cancelled search navigation, old pages and reaction passed');
}

async function checkBackground(page, base) {
  const receipts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(room(2) + '/read'))
      receipts.push(request.postDataJSON().last);
  });
  const slow = await hold(page, space + '/files?', 'POST');
  await page.setInputFiles('#upload', {
    name: 'in-channel-one.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('for one'),
  });
  await page.click('[data-accept-upload]');
  await slow.waiting();
  await page.click('.top .switch');
  await page.click('#switch-options [data-action=room][data-id="2"]');
  await page.waitForURL(/room=2/);
  await page.locator('#log').evaluate((log) => {
    log.scrollTop = -320;
  });
  await frames(page);
  const before = await position(page);
  await slow.finish();
  await keptPosition(page, before);

  // The receiving chat stays blocked until its own last row is actually seen.
  await page.click('.top [data-action=settings]');
  const res = await page.request.post(base + room(2) + '/messages', { data: { text: 'New while away' } });
  assert.equal(res.status(), 200);
  const { id } = await res.json();
  await page.locator('#log [data-msg="' + id + '"]').waitFor({ state: 'attached' });
  await page.locator('#log').evaluate((log) => {
    log.scrollTop = 0;
  });
  await frames(page);
  assert(!receipts.includes(id), 'no read receipt under a modal');
  const ack = page.waitForRequest((r) => r.url().endsWith(room(2) + '/read') && r.postDataJSON().last === id);
  await page.keyboard.press('Escape');
  await ack;
  assert.equal(await page.locator('#log').getByText('in-channel-one.txt').count(), 0);
  console.log(engine, 'Late upload and read receipts behind a sheet passed');
}

async function checkVotes(page) {
  await page.click('[data-nav=events]');
  const actions = page.locator('#agenda .votes').first();
  const id = await actions.locator('[data-vote=going]').getAttribute('data-id');
  const path = space + '/events/' + id + '/rsvp';
  const slow = await hold(page, path, 'POST');
  const posted = [];
  page.on('request', (req) => {
    if (req.url().endsWith(path)) posted.push(req.postDataJSON().status);
  });
  await actions.locator('[data-vote=going]').click();
  await slow.waiting();
  await actions.locator('[data-vote=maybe]').click();
  await actions.locator('[data-vote=declined]').click();
  assert.equal(await actions.locator('[aria-pressed=true]').getAttribute('data-vote'), 'declined');
  assert(await actions.locator('[aria-pressed=true] svg').isHidden(), 'the check waits for confirmation');
  await page.click('.top [data-action=settings]');
  const saved = page.waitForResponse(
    (r) => r.url().endsWith(path) && r.request().postDataJSON().status === 'declined'
  );
  await slow.finish();
  await saved;
  assert.deepEqual(posted, ['going', 'declined']);
  await frames(page);
  assert(await page.locator('#modal.settings-dialog[open]').isVisible());
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector('#agenda [data-vote=declined][aria-pressed=true]');
  assert(await page.locator('#agenda [data-vote=declined][aria-pressed=true] svg').first().isVisible());
  console.log(engine, 'Latest RSVP wins and leaves the new sheet open');
}

async function checkRecipient(page) {
  const slow = await hold(page, '/api/v1/spaces/2');
  await page.click('.top .switch');
  await page.click('[data-action=switch-to][data-id="2"]');
  await slow.waiting();
  await page.fill('.space-filter input', 'Mara');
  await page.click('#switch-options [data-action=direct]');
  await page.waitForURL(/chat\?space=\d+&room=/);
  await slow.finish();
  await page.locator('.top .switch').filter({ hasText: 'Mara Chen' }).waitFor();
  console.log(engine, 'Direct conversation overrides earlier space selection');
}

(async () => {
  const task = spawn(
    path.resolve(process.env.CORONA_BINARY || 'build/corona'),
    ['-demo', '-listen', '127.0.0.1:0'],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  let browser;
  try {
    const [msg] = await once(task.stdout, 'data');
    const base = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium' ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
    );
    const page = await browser.newPage({
      viewport: { width: 393, height: 852 },
      hasTouch: true,
      locale: 'en-US',
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    assert.equal((await page.request.post(base + '/api/v1/demo', { data: {} })).status(), 200);
    for (const [id, count] of [
      [1, 63],
      [2, 34],
    ]) {
      for (let n = 0; n < count; n++) {
        const res = await page.request.post(base + room(id) + '/messages', {
          data: { text: 'Window ' + id + ' • Row ' + n },
        });
        assert.equal(res.status(), 200);
      }
    }
    await page.goto(base + '/spaces?space=1');
    await page.waitForSelector('.space-cover');
    await checkFirstPaint(page);
    await checkTabInterruptions(page);
    await page.waitForSelector('.composer textarea');
    await page.locator('#log .message').last().waitFor();
    await checkHistory(page);
    await checkBackground(page, base);
    await checkVotes(page);
    await checkRecipient(page);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    task.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
