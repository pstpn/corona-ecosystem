// Hold the request and its response separately. The room stream remains live.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const play = require('playwright');
const engine = process.env.BROWSER || 'chromium';
const chat = '/api/v1/spaces/1/rooms/1/messages';
const field = '.composer textarea';
const sent = (page, text) => page.locator('#log [data-msg].outgoing .words').filter({ hasText: text });
const idle = (page) =>
  page.waitForFunction(
    () => !document.querySelector('.composer')?.dataset.busy && !document.querySelector('#log [data-motion]')
  );
const frames = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function hold(page, mode) {
  const request = Promise.withResolvers(),
    deliver = Promise.withResolvers(),
    finish = Promise.withResolvers();
  let done;
  await page.route(
    '**' + chat,
    async (route) => {
      done = Promise.withResolvers();
      request.resolve(route.request().postDataJSON());
      try {
        await deliver.promise;
        if (mode === 'fail') await route.abort('failed');
        else {
          const response = await route.fetch();
          await finish.promise;
          if (mode === 'lost') await route.abort('failed');
          else await route.fulfill({ response });
        }
      } finally {
        done.resolve();
      }
    },
    { times: 1 }
  );
  return {
    request: request.promise,
    send: deliver.resolve,
    release: async () => {
      deliver.resolve();
      finish.resolve();
      await done?.promise;
      await page.unrouteAll({ behavior: 'wait' });
    },
  };
}

async function immediate(page, legacy) {
  const text = legacy ? 'Earlier server' : 'Bring the lenses';
  const gate = await hold(page);
  if (legacy)
    await page.route('**' + chat + '?after=*', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      for (const entry of json.messages) delete entry.client;
      await route.fulfill({ response, json });
    });
  const control = page.locator(field);
  try {
    await control.fill(text);
    const now = await control.evaluate((input) => {
      const prior = document.querySelector('#log [data-msg]:last-child');
      input.form.requestSubmit();
      input.form.requestSubmit();
      const box = document.getElementById('outbox');
      const status = box.querySelector('[role=status]');
      const samples = [];
      let id;
      const frame = () => {
        const preview = box.querySelector('.outbox-text')?.textContent;
        const matching = [...document.querySelectorAll('#log [data-msg].outgoing .words')].filter(
          (el) => el.textContent === value
        );
        const copies =
          Number(!box.hidden && preview === value) + matching.length + Number(input.value === value);
        samples.push({ copies, y: prior.getBoundingClientRect().top });
        id = requestAnimationFrame(frame);
      };
      const value = box.querySelector('.outbox-text')?.textContent;
      frame();
      window.finishOutboxProbe = () => {
        cancelAnimationFrame(id);
        return samples;
      };
      return {
        visible: box.offsetHeight > 0,
        clock: !!status?.querySelector('svg'),
        status: status?.textContent,
        value,
        empty: input.value === '',
        busy: input.form.querySelector('.send-btn').disabled,
        focused: document.activeElement === input,
      };
    });
    assert(now.visible && now.clock && now.empty && now.busy && now.focused, JSON.stringify(now));
    assert.equal(now.value, text);
    assert.match(now.status, /Отправ|Sending/);
    const attempt = await gate.request;
    assert.equal(attempt.text, text);
    await frames(page);
    gate.send();
    await page.locator('#log .outgoing .words').filter({ hasText: text }).waitFor();
    await frames(page);
    if (legacy) {
      assert(await page.isVisible('#outbox [role=status]'));
      assert.equal(await page.textContent('#outbox .outbox-text'), '');
    } else assert(await page.isHidden('#outbox'));
  } finally {
    await gate.release();
  }
  await idle(page);
  await frames(page);
  const samples = await page.evaluate(() => window.finishOutboxProbe());
  assert(samples.length > 2 && samples.every((s) => s.copies === 1), JSON.stringify(samples));
  const first = samples[0].y,
    last = samples.at(-1).y;
  assert(
    samples.every((s) => s.y >= Math.min(first, last) - 3 && s.y <= Math.max(first, last) + 3),
    'scroll bounce ' + JSON.stringify(samples)
  );
  assert(await page.isHidden('#outbox'));
}

async function interrupted(page, lost) {
  const name = lost ? 'Lost response' : 'Not delivered';
  const next = 'Continue writing ' + name;
  const gate = await hold(page, lost ? 'lost' : 'fail');
  const original = page.locator('#log [data-msg]').last();
  const currentID = await original.getAttribute('data-msg');
  await original.locator('[data-action=message-options]').click();
  await page.click('#modal [data-action=reply]');
  await page.fill(field, name);
  await page.click('.send-btn');
  const first = await gate.request;
  let quote = '';
  try {
    assert.equal(first.reply, Number(currentID));
    await page.fill(field, next);
    await page.click('[data-action=cancel-reply]');
    if (lost) {
      await page.locator('#log [data-msg]').nth(-2).locator('[data-action=message-options]').click();
      await page.click('#modal [data-action=reply]');
      quote = await page.textContent('#reply-bar');
      assert(quote);
    }
    await page.focus('#log');
    if (lost) {
      gate.send();
      await sent(page, name).waitFor();
      await idle(page);
      assert(await page.isHidden('#outbox'));
    }
  } finally {
    await gate.release();
  }
  if (!lost) await page.waitForSelector('#send-feedback');
  else await frames(page);
  assert(await page.locator('#log').evaluate((el) => document.activeElement === el), 'failure stole focus');
  assert.equal(await page.inputValue(field), next);
  assert.equal(await page.textContent('#reply-bar'), quote);
  if (lost) await sent(page, name).waitFor();
  assert.equal(await sent(page, name).count(), lost ? 1 : 0);
  if (lost) {
    assert(await page.isHidden('#send-feedback'), 'the author already received the exact server echo');
    if (quote) await page.click('[data-action=cancel-reply]');
    return;
  }
  const route = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(chat));
  await page.click('[data-action=retry-message]');
  const retried = (await route).postDataJSON();
  assert.deepEqual(retried, first);
  await sent(page, name).waitFor();
  await idle(page);
  assert.equal(await sent(page, name).count(), 1);
  assert.equal(await page.inputValue(field), next);
  assert(await page.isHidden('#send-feedback'));
  assert.equal(await page.textContent('#reply-bar'), quote);
  if (quote) await page.click('[data-action=cancel-reply]');
}

async function identicalText(page, base) {
  const peer = await play.request.newContext();
  const text = 'Identical text';
  const gate = await hold(page);
  try {
    const invitation = await page.request.post(base + '/api/v1/spaces/1/invites', { data: {} });
    const { invite } = await invitation.json();
    const registration = await peer.post(base + '/api/v1/register', {
      data: { invite, handle: 'other', name: 'Other', password: 'a local test password' },
    });
    assert.equal(registration.status(), 200);
    await page.fill(field, text);
    await page.click('.send-btn');
    const attempt = await gate.request;
    for (const [author, client] of [
      [peer, 'peer-client'],
      [page.request, 'other-device'],
    ]) {
      const response = await author.post(base + chat, { data: { text, client } });
      assert.equal(response.status(), 200);
      const { id } = await response.json();
      await page.waitForSelector('#log [data-msg="' + id + '"]');
      assert.equal(
        await page.textContent('#outbox .outbox-text'),
        text,
        'unrelated message took the preview'
      );
    }
    await page.fill(field, text);
    gate.send();
    await page.waitForFunction(() => document.getElementById('outbox').hidden);
    const history = await (await page.request.get(base + chat)).json();
    const confirmed = history.messages.filter((m) => m.client === attempt.client);
    assert.equal(confirmed.length, 1);
    const others = await (await peer.get(base + chat)).json();
    assert(!others.messages.find((m) => m.id === confirmed[0].id).client);
  } finally {
    await gate.release();
    await peer.dispose();
  }
  await idle(page);
  assert.equal(await page.inputValue(field), text, 'same text typed again is a new draft');
  assert.equal(await sent(page, text).count(), 2);
}

async function delayedEcho(page, base, typing) {
  const gate = await hold(page, 'fail');
  const text = typing ? 'Newer draft during confirmation' : 'Late confirmation';
  await page.fill(field, text);
  await page.click('.send-btn');
  const payload = await gate.request;
  await gate.release();
  await page.waitForSelector('#send-feedback');
  if (typing) await page.fill(field, 'Next line');
  const response = await page.request.post(base + chat, { data: payload });
  assert.equal(response.status(), 200);
  await sent(page, text).waitFor();
  await idle(page);
  assert(await page.isHidden('#send-feedback'), 'late delivery cancels retry');
  assert.equal(await page.inputValue(field), typing ? 'Next line' : '');
  assert.equal(await sent(page, text).count(), 1);
}

async function rooms(page) {
  const gate = await hold(page, 'fail');
  const text = 'Only for general';
  const change = async (id) => {
    await page.click('.top .switch');
    await page.click('#switch-options [data-action=room][data-id="' + id + '"]');
    await page.waitForURL(new RegExp('room=' + id + '$'));
  };
  try {
    await page.fill(field, text);
    await page.click('.send-btn');
    await gate.request;
    await change(2);
    assert(await page.isHidden('#outbox'));
    await page.fill(field, 'Second room');
  } finally {
    await gate.release();
  }
  assert(await page.isHidden('#send-feedback'));
  assert.equal(await page.inputValue(field), 'Second room');
  await change(1);
  assert.equal(await page.inputValue(field), text);
  assert(await page.isVisible('#send-feedback'));
  const retry = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(chat));
  await page.click('[data-action=retry-message]');
  assert.deepEqual((await retry).postDataJSON(), await gate.request);
  await sent(page, text).waitFor();
  await idle(page);
  assert.equal(await page.inputValue(field), '');
  await change(2);
  assert.equal(await page.inputValue(field), 'Second room');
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
    const base = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await play[engine].launch(
      engine === 'chromium' ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
    );
    const page = await browser.newPage({
      viewport: { width: 393, height: 852 },
      hasTouch: true,
      locale: 'ru',
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    assert.equal((await page.request.post(base + '/api/v1/demo', { data: {} })).status(), 200);
    await Promise.all([
      page.waitForResponse(base + '/api/v1/watch'),
      page.goto(base + '/chat?space=1&room=1'),
    ]);
    await page.waitForSelector('#log .words');
    await immediate(page, false);
    await immediate(page, true);
    await interrupted(page, false);
    await interrupted(page, true);
    await identicalText(page, base);
    await delayedEcho(page, base, false);
    await delayedEcho(page, base, true);
    await rooms(page);
    assert.deepEqual(errors, []);
    console.log(engine + ' immediate send, single echo, retry, focus and room isolation passed.');
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      const exit = once(server, 'exit');
      server.kill('SIGTERM');
      await exit;
    }
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
