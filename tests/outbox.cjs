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
    () => !document.querySelector('.composer[data-sending],.composer[data-busy],#log [data-motion]')
  );
const frames = (page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function hold(page, mode) {
  const request = Promise.withResolvers(),
    deliver = Promise.withResolvers(),
    finish = Promise.withResolvers();
  let done, failure;
  await page.route('**' + chat, async (route) => {
    if (done || route.request().method() !== 'POST') return route.continue();
    done = Promise.withResolvers();
    request.resolve(route.request().postDataJSON());
    try {
      await deliver.promise;
      if (mode === 'fail') await route.abort('failed');
      else if (mode === 'denied') await route.fulfill({ status: 403, json: { error: 'Forbidden' } });
      else {
        const response = await route.fetch();
        await finish.promise;
        if (mode === 'lost') await route.abort('failed');
        else await route.fulfill({ response });
      }
    } catch (error) {
      failure = error;
    } finally {
      done.resolve();
    }
  });
  return {
    request: request.promise,
    send: deliver.resolve,
    release: async () => {
      deliver.resolve();
      finish.resolve();
      await done?.promise;
      await page.unrouteAll({ behavior: 'wait' });
      if (failure) throw failure;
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
    assert.equal(await page.textContent('#reply-bar'), '', 'the next draft inherited an earlier reply');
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

async function changeRoom(page, id) {
  await page.click('.top .switch');
  await page.click('#switch-options [data-action=room][data-id="' + id + '"]');
  await page.waitForURL(new RegExp('room=' + id + '$'));
}

async function tapSend(page, text) {
  await page.fill(field, text);
  await page.locator('.send-btn').tap();
  assert.equal(await page.inputValue(field), '');
  assert(await page.locator(field).evaluate((input) => document.activeElement === input));
}

async function burst(page, base) {
  const lines = ['First exposure', 'Second exposure', 'Third exposure'];
  const gate = await hold(page);
  const resume = Promise.withResolvers();
  const writes = [];
  const watch = (r) => {
    if (r.method() === 'POST' && r.url().endsWith(chat)) writes.push(r.postDataJSON());
  };
  page.on('request', watch);
  try {
    await tapSend(page, lines[0]);
    await gate.request;
    await page.fill(field, lines[0]);
    assert(await page.isDisabled('.send-btn'));
    await page.locator(field).evaluate((input) => input.form.requestSubmit());
    assert.equal(await page.inputValue(field), lines[0]);
    await tapSend(page, lines[1]);
    await tapSend(page, lines[2]);
    await page.fill(field, 'Unsent fourth line');
    const pending = page.locator('#log #outbox .outbox-text');
    assert.deepEqual(await pending.allTextContents(), lines);
    const second = await pending.nth(1).elementHandle();
    assert.equal(writes.length, 1, 'a later request must not overtake a held POST');
    await page.route(
      '**' + chat,
      async (route) => {
        await resume.promise;
        await route.continue();
      },
      { times: 1 }
    );
    const next = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(chat));
    gate.send();
    await next;
    // The stream alone must start the next POST and keep its existing row.
    assert(await second.evaluate((node) => node.isConnected));
    await second.dispose();
    assert.deepEqual(await pending.allTextContents(), lines.slice(1));
    assert.equal(await sent(page, lines[0]).count(), 1);
    resume.resolve();
    await sent(page, lines[2]).waitFor();
    await idle(page);
    assert.deepEqual(
      writes.map((entry) => entry.text),
      lines
    );
    assert.equal(new Set(writes.map((entry) => entry.client)).size, lines.length);
    const { messages } = await (await page.request.get(base + chat)).json();
    assert.deepEqual(
      messages.slice(-3).map((entry) => entry.text),
      lines
    );
    assert.equal(await page.inputValue(field), 'Unsent fourth line');
  } finally {
    resume.resolve();
    await gate.release();
    page.off('request', watch);
  }
}

async function interruptedBurst(page, denied) {
  const gate = await hold(page, denied ? 'denied' : 'fail');
  const first = denied ? 'Permission revoked' : 'Connection dropped';
  const next = 'After ' + first;
  const writes = [];
  const watch = (r) => {
    if (r.method() === 'POST' && r.url().endsWith(chat)) writes.push(r.postDataJSON());
  };
  page.on('request', watch);
  try {
    await tapSend(page, first);
    await gate.request;
    await tapSend(page, next);
    await page.fill(field, 'Keep writing');
  } finally {
    await gate.release();
  }
  await page.waitForSelector('#send-feedback');
  await idle(page);
  assert.deepEqual(
    writes.map((entry) => entry.text),
    denied ? [first] : [first, next]
  );
  assert.equal(await sent(page, next).count(), denied ? 0 : 1);
  assert.equal(await page.inputValue(field), 'Keep writing');
  await page.click('[data-action=retry-message]');
  await idle(page);
  assert.deepEqual(writes.at(-1), writes[0]);
  if (denied) {
    await page.click('[data-action=retry-message]');
    await idle(page);
    assert.equal(writes.at(-1).text, next);
  }
  page.off('request', watch);
  assert(await page.isHidden('#send-feedback'));
  assert.equal(await page.inputValue(field), 'Keep writing');
}

async function delayedHistory(page, base) {
  const release = Promise.withResolvers();
  const history = '**' + chat + '*';
  const lines = ['Across a gap', 'Without waiting for history'];
  const reads = [];
  await page.route(history, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const resume = release.promise.then(() => route.continue());
    reads.push(resume);
    return resume;
  });
  try {
    // A write in a different room leaves a gap in the ordered message IDs.
    const gap = await page.request.post(base + chat.replace('/rooms/1/', '/rooms/2/'), {
      data: { text: 'Between rooms' },
    });
    assert(gap.ok());
    for (const text of lines) {
      const response = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(chat));
      await tapSend(page, text);
      assert((await response).ok());
    }
    assert.deepEqual(await page.locator('#outbox .outbox-text').allTextContents(), lines);
  } finally {
    release.resolve();
    await Promise.all(reads);
    await page.unroute(history);
  }
  await sent(page, lines[1]).waitFor();
  await idle(page);
  for (const text of lines) assert.equal(await sent(page, text).count(), 1);
}

async function removedReply(page, base) {
  const original = page.locator('#log [data-msg].outgoing').last();
  const id = await original.getAttribute('data-msg');
  await original.locator('[data-action=message-options]').click();
  await page.click('#modal [data-action=reply]');
  const gate = await hold(page);
  try {
    await tapSend(page, 'Unavailable original');
    assert.equal((await gate.request).reply, Number(id));
    await tapSend(page, 'Independent of the original');
    const removed = await page.request.delete(base + '/api/v1/spaces/1/messages/' + id);
    assert(removed.ok());
  } finally {
    await gate.release();
  }
  await sent(page, 'Independent of the original').waitFor();
  await idle(page);
  await page.click('[data-action=retry-message]');
  await page.waitForSelector('#reply-bar [role=alert]');
  assert.equal(await page.inputValue(field), 'Unavailable original');
  assert(await page.isDisabled('.send-btn'));
  await page.click('[data-action=cancel-reply]');
  assert.equal(await sent(page, 'Unavailable original').count(), 0);
}

async function switchBurst(page, base) {
  const gate = await hold(page);
  const lines = ['General one', 'General two'];
  try {
    await tapSend(page, lines[0]);
    await gate.request;
    await tapSend(page, lines[1]);
    await page.fill(field, 'Draft in general');
    await changeRoom(page, 2);
    await tapSend(page, 'Independent room');
    await sent(page, 'Independent room').waitFor();
    await page.fill(field, 'Draft in second room');
    const switched = await page.evaluate(async () => {
      const first = window.go('chat', 1, 1);
      const second = window.go('chat', 1, 2);
      const [old, latest] = await Promise.allSettled([first, second]);
      return [old.reason?.name, latest.status];
    });
    assert.deepEqual(switched, ['AbortError', 'fulfilled']);
    assert.equal(await page.inputValue(field), 'Draft in second room');
    assert(await page.isHidden('#outbox'));
    await changeRoom(page, 1);
    assert.deepEqual(await page.locator('#outbox .outbox-text').allTextContents(), lines);
    assert.equal(await page.inputValue(field), 'Draft in general');
    await changeRoom(page, 2);
  } finally {
    await gate.release();
  }
  await changeRoom(page, 1);
  await sent(page, lines[1]).waitFor();
  await idle(page);
  assert.equal(await page.inputValue(field), 'Draft in general');
  const { messages } = await (await page.request.get(base + chat)).json();
  assert.deepEqual(
    messages.slice(-2).map((entry) => entry.text),
    lines
  );
  assert(!messages.some((entry) => entry.text === 'Independent room'));
}

async function rooms(page) {
  const gate = await hold(page, 'fail');
  const text = 'Only for general';
  const change = (id) => changeRoom(page, id);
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

async function sessionEnded(page, base) {
  await changeRoom(page, 1);
  const gate = await hold(page, 'fail');
  let requests = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith(chat)) requests++;
  });
  try {
    await tapSend(page, 'In flight');
    await gate.request;
    await tapSend(page, 'Waiting at disconnect');
    await page.evaluate(() => window.disconnect());
  } finally {
    await gate.release();
  }
  await frames(page);
  await page.goto(base + '/chat?space=1&room=1');
  await page.waitForSelector(field);
  assert.equal(await page.inputValue(field), 'Waiting at disconnect');
  assert.equal(requests, 1, 'disconnect or reload dispatched a queued message');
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
    await burst(page, base);
    await interruptedBurst(page, false);
    await interruptedBurst(page, true);
    await delayedHistory(page, base);
    await removedReply(page, base);
    await switchBurst(page, base);
    await rooms(page);
    await sessionEnded(page, base);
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
