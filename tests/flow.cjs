// A real server, two isolated browsers, no external services or accounts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const engine = process.env.BROWSER || 'chromium';
const platform = require('playwright')[engine];
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { performance } = require('node:perf_hooks');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-flow-'));
let run, browser;
async function flow() {
  const bin = path.resolve(process.env.CORONA_BINARY || './corona');
  run = spawn(bin, ['-listen', '127.0.0.1:0', '-data', data, '-nearby', '127.0.0.1:0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const host = await new Promise((resolve, reject) => {
    run.stdout.on('data', (chunk) => {
      const address = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (address) resolve(address[0]);
    });
    run.once('exit', () => reject(Error('Host stopped')));
  });
  browser = await platform.launch(
    engine === 'chromium'
      ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--enable-unsafe-swiftshader'] }
      : {}
  );
  const a = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const b = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: engine !== 'firefox',
  });
  const errors = [];
  for (const p of [a, b]) {
    p.setDefaultTimeout(12000);
    p.on('pageerror', (err) => {
      errors.push(err.message);
      console.error(err.message);
    });
    p.on('console', (m) => {
      if (m.type() === 'warning' && !m.text().includes('WebGL')) console.log(m.text().slice(0, 120));
    });
  }
  const action = (p, name) =>
    p
      .locator('[data-action="' + name + '"]:visible')
      .first()
      .click();
  const nav = (p, name) => p.click('[data-nav="' + name + '"]');
  const submit = (p) => p.locator('.submit:visible').first().click();
  const fill = async (p, fields) => {
    for (const [k, v] of Object.entries(fields)) await p.fill('[name="' + k + '"]', v);
  };
  const identity = (name) => ({ name, password: 'playwright test passphrase' });
  await a.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    })
  );
  await a.goto(host);
  await action(a, 'setup');
  await fill(a, { space: 'Yellow room', ...identity('Mara') });
  await submit(a);
  await a.getByRole('heading', { name: 'Yellow room' }).waitFor();
  await action(a, 'invite');
  await a.click('.copy-invitation');
  const link = await a.evaluate(() => window.copied);
  assert(link.startsWith('corona://join/'));
  await a.keyboard.press('Escape');
  await b.goto(host + '/join');
  await b.fill('input[name=invite]', link);
  await submit(b);
  await b.waitForSelector('form[data-form=register]');
  await fill(b, identity('Niki'));
  await submit(b);
  await b.getByRole('heading', { name: 'Yellow room' }).waitFor();
  await a.getByText('2 members').first().waitFor();
  console.log('Owner and visitor joined');
  await nav(a, 'chat');
  await nav(b, 'chat');
  await b.waitForSelector('#log');
  await a.fill('.composer textarea', 'Meeting tomorrow?');
  await a.reload();
  await a.waitForSelector('.composer textarea');
  assert.equal(await a.inputValue('.composer textarea'), 'Meeting tomorrow?');
  const t = performance.now();
  await a.press('.composer textarea', 'Enter');
  await b.getByText('Meeting tomorrow?', { exact: true }).waitFor();
  console.log('Browser-to-browser delivery with selector wait:', Math.round(performance.now() - t), 'ms');
  await action(b, 'message-options');
  await action(b, 'reply');
  await b.fill('.composer textarea', 'Yes, tomorrow at 9.');
  await b.click('.send-btn');
  await a.getByText('Yes, tomorrow at 9.', { exact: true }).waitFor();
  await a.locator('.message').last().hover();
  await a.locator('.message').last().locator('[data-action=message-options]').click();
  await action(a, 'react');
  await b.waitForSelector('.reactions');
  await a.locator('.message').first().hover();
  await a.locator('.message').first().locator('[data-action=message-options]').click();
  await action(a, 'event-from');
  assert.equal(await a.inputValue('[name=title]'), 'Meeting tomorrow?');
  await fill(a, { title: 'Breakfast', location: 'Market' });
  await submit(a);
  await a.waitForSelector('.event-detail');
  await a.keyboard.press('Escape');
  await b.waitForSelector('.attachment .event-row');
  assert.equal(await b.locator('#log .attachment .votes').count(), 0);
  await b.click('.attachment .event-row');
  await b.click('.event-detail [data-vote=going]');
  await b.keyboard.press('Escape');
  await nav(a, 'events');
  await a.getByText('2 going', { exact: true }).waitFor();
  await a.locator('.event-row').first().click();
  // A repeated snapshot must not detach the link under the pointer.
  await a.locator('.event-detail a[download]').evaluate((node) => {
    node.addEventListener(
      'pointerdown',
      () => window.eventDetail(Number(node.closest('[data-event]').dataset.event), true),
      { once: true }
    );
  });
  const [calendar] = await Promise.all([a.waitForEvent('download'), a.click('.event-detail a[download]')]);
  assert.match(fs.readFileSync(await calendar.path(), 'utf8'), /SUMMARY:Breakfast/);
  await a.keyboard.press('Escape');
  console.log('Message, reply, reaction, event, RSVP and calendar passed');
  await nav(a, 'drive');
  await a.waitForSelector('#files');
  const file = { name: 'notes with space.txt', mimeType: 'text/plain', buffer: Buffer.from('abc123') };
  await a.setInputFiles('#upload', file);
  await a.click('[data-accept-upload]');
  await b.waitForSelector('.message .file-row');
  await b.click('.message .file-row');
  const [download] = await Promise.all([b.waitForEvent('download'), b.click('dialog [download]')]);
  assert.equal(fs.readFileSync(await download.path(), 'utf8'), 'abc123');
  await b.keyboard.press('Escape');
  await a.waitForSelector('.file-tile');
  await a.fill('#file-search', 'MISSING');
  await a.getByText('No matching files').waitFor();
  await a.fill('#file-search', 'notes');
  await action(a, 'view-list');
  await a.waitForSelector('.file-row');
  await nav(a, 'spaces');
  await a.waitForSelector('.space-cover');
  await action(a, 'members');
  const [zip] = await Promise.all([a.waitForEvent('download'), a.click('dialog a[download]')]);
  assert.equal(
    fs
      .readFileSync(await zip.path())
      .subarray(0, 2)
      .toString(),
    'PK'
  );
  await a.keyboard.press('Escape');
  await action(a, 'new-room');
  await fill(a, { name: 'Weekends' });
  await submit(a);
  await a.getByRole('heading', { name: 'Weekends' }).waitFor();
  await a.fill('.composer textarea', 'Only in this channel');
  await a.click('.send-btn');
  await a.getByText('Only in this channel').waitFor();
  await b.click('.room-title');
  await b.locator('dialog').getByText('Weekends', { exact: true }).click();
  await b.getByText('Only in this channel', { exact: true }).waitFor();
  await action(a, 'switch');
  await action(a, 'space-more');
  await action(a, 'new-space');
  await fill(a, { name: 'Other group' });
  await submit(a);
  await a.getByRole('heading', { name: 'Other group' }).waitFor();
  await action(a, 'switch');
  await a.getByText('Yellow room', { exact: true }).last().click();
  await a.getByRole('heading', { name: 'Yellow room' }).waitFor();
  await action(a, 'members');
  await action(a, 'direct');
  await a.waitForSelector('.room-title');
  await a.fill('.composer textarea', 'Our one-to-one thread');
  await a.click('.send-btn');
  await a.getByText('Our one-to-one thread').waitFor();
  await action(a, 'members');
  await action(a, 'pause-direct');
  await a.waitForSelector('#paused-chat');
  const pausedText = a.locator('#log .message').filter({ hasText: 'Our one-to-one thread' });
  await pausedText.locator('[data-action=message-options]').click();
  for (const action of ['reply', 'react', 'edit-message', 'event-from'])
    assert.equal(await a.locator('#modal [data-action="' + action + '"]').count(), 0);
  for (const action of ['delete-message', 'copy-message'])
    assert(await a.locator('#modal [data-action="' + action + '"]').isVisible());
  await a.keyboard.press('Escape');
  await action(a, 'members');
  await action(a, 'pause-direct');
  await a.waitForSelector('.composer');
  await action(a, 'switch');
  await a.locator('dialog').getByText('Yellow room', { exact: true }).click();
  await a.waitForSelector('.room-title');
  await action(a, 'members');
  await action(a, 'remove');
  await action(a, 'confirm-remove');
  await b.getByRole('heading', { name: 'Mara', exact: true }).waitFor();
  await action(b, 'settings');
  await action(b, 'logout');
  await b.waitForSelector('[data-action=login]');
  await action(b, 'login');
  await fill(b, { handle: 'niki', password: 'playwright test passphrase' });
  await submit(b);
  await b.getByRole('heading', { name: 'Mara', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'One-to-one conversations, Drive download, archive, channels, isolation, removal and sign-in passed'
  );
}
(async () => {
  try {
    await flow();
  } catch (e) {
    console.error(e);
    if (browser)
      for (const p of browser.contexts().flatMap((c) => c.pages()))
        console.error('State:', (await p.locator('body').innerText()).slice(-600));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    if (run && run.exitCode === null) {
      run.kill('SIGINT');
      await once(run, 'exit');
    }
    fs.rmSync(data, { recursive: true, force: true });
  }
})();
