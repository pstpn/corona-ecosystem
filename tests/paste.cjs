// Separate hosts and separate browser contexts. Invitations never touch a real clipboard.
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawn } = require('node:child_process'),
  { once } = require('node:events');
const engine = process.env.BROWSER || 'chromium';
const platform = require('playwright')[engine];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-join-'));
const tasks = new Set();
let browser;
const start = async (name, enabled, bin = process.env.CORONA_BINARY) => {
  const fixture = name === 'owner' && process.env.CORONA_FIXTURE;
  const proc = spawn(
    path.resolve(fixture || bin),
    fixture
      ? ['-test.run=^TestBrowserSharingFixture$', '-test.timeout=4m']
      : [
          '-data',
          path.join(root, name),
          '-listen',
          '127.0.0.1:0',
          ...(enabled ? ['-nearby', '127.0.0.1:0'] : []),
          ...(name === 'visitor' ? ['-connections', path.join(root, 'device')] : []),
        ],
    {
      stdio: [fixture ? 'pipe' : 'ignore', 'pipe', 'inherit'],
      env: { ...process.env, CORONA_BROWSER_FIXTURE: '1' },
    }
  );
  tasks.add(proc);
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Host did not start')), 14000);
    proc.stdout.on('data', (data) => {
      const found = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (found) {
        clearTimeout(timer);
        resolve(found[0]);
      }
    });
    proc.once('exit', () => {
      clearTimeout(timer);
      reject(Error('Host stopped'));
    });
  });
  return { proc, origin };
};
const stop = async (proc) => {
  tasks.delete(proc);
  if (proc.exitCode === null && proc.signalCode === null) {
    const ended = once(proc, 'exit');
    if (proc.stdin) proc.stdin.end();
    else proc.kill('SIGINT');
    await ended;
  }
};
const screen = async (p, id) => {
  if (!process.env.QA) return;
  await p.waitForTimeout(430);
  await p.screenshot({ path: path.join(process.env.QA, id + '.png') });
};
const errors = [];
const page = async (width = 1440, height = 900) => {
  const p = await browser.newPage({
    viewport: { width, height },
    reducedMotion: process.env.QA ? 'no-preference' : 'reduce',
  });
  p.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message.slice(0, 200));
  });
  p.setDefaultTimeout(11000);
  await p.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
        readText: async () => window.mocked || '',
      },
    })
  );
  return p;
};
const act = (p, key) =>
  p
    .locator('[data-action="' + key + '"]:visible')
    .first()
    .click();
const fill = (p, key, text) => p.fill('input[name="' + key + '"]', text);
const submit = (p) => p.locator('.submit:visible').first().click();
const sign = async (p, name) => {
  await fill(p, 'name', name);
  await fill(p, 'password', 'local test account');
  await submit(p);
  await p.waitForSelector('.space-cover');
};
(async () => {
  try {
    const owner = await start('owner', true);
    let visitor = await start('visitor', false);
    browser = await platform.launch(
      engine === 'chromium'
        ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--enable-unsafe-swiftshader'] }
        : {}
    );
    const a = await page(),
      b = await page(1250, 800);
    await a.goto(owner.origin);
    await a.waitForSelector('.landing');
    await screen(a, 'start');
    await act(a, 'setup');
    await fill(a, 'space', 'Afterglow');
    await fill(a, 'name', 'Lena');
    await screen(a, 'create');
    await sign(a, 'Lena');
    await screen(a, 'empty');
    await act(a, 'invite');
    if (process.env.CORONA_FIXTURE) {
      await a.waitForSelector('[data-action=wifi-invite]');
      await screen(a, 'wifi-on');
      await act(a, 'wifi-invite');
    }
    await a.waitForSelector('.copy-invitation');
    await screen(a, 'invite');
    const [file] = await Promise.all([a.waitForEvent('download'), a.click('.save-invite')]);
    await a.click('.copy-invitation');
    const short = await a.evaluate(() => window.copied);
    assert.equal(short.length, 102);
    assert.equal(fs.readFileSync(await file.path(), 'utf8').trim(), short);
    await a.click('.target-swap');
    await a.waitForSelector('.qr');
    await a.click('.copy-invitation');
    const full = await a.evaluate(() => window.copied);
    assert(full.length > 400);
    await a.keyboard.press('Escape');
    await b.goto(visitor.origin);
    await b.waitForSelector('.landing');
    let connects = 0;
    b.on('request', (req) => {
      if (req.url().endsWith('/local/connect')) connects++;
    });
    const pasteOnWelcome = async (text) =>
      b.evaluate((value) => {
        const event = new Event('paste', { cancelable: true, bubbles: true });
        Object.defineProperty(event, 'clipboardData', { value: { getData: () => value } });
        document.body.dispatchEvent(event);
      }, text);
    await pasteOnWelcome('A regular message');
    assert.equal(await b.locator('.join-form').count(), 0);
    await pasteOnWelcome(short);
    await b.waitForSelector('.short-invite:visible');
    assert.equal(connects, 0, 'paste must wait for Continue');
    await b.click('.entry-back');
    await act(b, 'join');
    await screen(b, 'join');
    const token = full.split('#')[1];
    // Both wrong formats must give an actionable error without sending the ticket.
    for (const [text, pattern] of [
      [token, /no address/],
      ['http://127.0.0.1:7474/join#' + token, /only on the host/],
      [short.slice(0, -6), /incomplete/],
    ]) {
      await fill(b, 'invite', text);
      await submit(b);
      await b.locator('.feedback').filter({ hasText: pattern }).waitFor();
      await screen(b, 'wrong');
      await b.getByRole('button', { name: 'Change invite' }).click();
      await b.waitForSelector('input[name=invite]:visible');
    }
    await b.evaluate((text) => (window.mocked = text), full.replaceAll('_', '\\_').replace('://', '\\://'));
    await b.click('.paste-code');
    await b.waitForSelector('.short-invite:visible');
    await screen(b, 'pasted');
    assert(!(await b.locator('body').innerText()).includes(token));
    await submit(b);
    await b.waitForSelector('form[data-form=register]');
    assert(new URL(b.url()).origin !== owner.origin);
    assert(new URL(b.url()).origin !== visitor.origin);
    assert(await b.getByRole('heading', { name: 'Join Afterglow' }).isVisible());
    await fill(b, 'name', 'Аня');
    assert.equal(await b.inputValue('[name=handle]'), 'anya');
    await screen(b, 'registration');
    await sign(b, 'Аня');
    await a.getByText('2 members').first().waitFor();
    await a.click('[data-nav=chat]');
    await b.click('[data-nav=chat]');
    await b.fill('.composer textarea', 'Let’s meet after sunset.');
    await b.click('.send-btn');
    await a.getByText('Let’s meet after sunset.', { exact: true }).waitFor();
    await screen(a, 'talk');
    console.log('Legacy Wi-Fi message → browser paste → Cyrillic name → live chat passed.');
    await b.goto(visitor.origin);
    await stop(visitor.proc);
    visitor = await start('visitor', false);
    await b.goto(visitor.origin + '/join');
    await b.waitForSelector('.recent-open');
    assert.equal((await b.locator('.recent-open').first().innerText()).trim(), 'Afterglow');
    await screen(b, 'recent');
    await b.click('.recent-open');
    await b.waitForSelector('.space-cover');
    await b.click('[data-nav=chat]');
    await b.getByText('Let’s meet after sunset.', { exact: true }).waitFor();
    console.log('Returning after a complete app restart passed.');
    await a.click('[data-nav=spaces]');
    await act(a, 'invite');
    await a.click('.copy-invitation');
    const fresh = await a.evaluate(() => window.copied);
    const c = await page(390, 844);
    await c.goto(visitor.origin);
    await act(c, 'setup');
    await fill(c, 'space', 'My own space');
    await sign(c, 'Sam');
    await act(c, 'invite');
    await c.waitForSelector('.delivery [data-action=wifi-invite], .delivery [data-action=invite]');
    assert.equal(await c.locator('.copy-invitation').count(), 0);
    await screen(c, 'share-off');
    await c.keyboard.press('Escape');
    await act(c, 'switch');
    await act(c, 'space-more');
    await act(c, 'join');
    await fill(c, 'invite', fresh);
    await screen(c, 'join-modal');
    await submit(c);
    await c.waitForSelector('form[data-form=register]');
    await sign(c, 'Sam');
    await c.getByRole('heading', { name: 'Afterglow' }).waitFor();
    await a.getByText('Sam joined', { exact: true }).waitFor();
    await screen(a, 'accepted');
    await a.locator('.delivery [data-action=room]').click();
    await a.waitForSelector('.composer');
    await screen(c, 'joined-mobile');
    await c.goto(visitor.origin);
    await c.getByRole('heading', { name: 'My own space' }).waitFor();
    console.log('Short invite in local browser with an existing account left that account intact.');
    // An invitation must remain single-use.
    const d = await page(820, 1024);
    await d.goto(visitor.origin + '/join');
    await fill(d, 'invite', fresh);
    await submit(d);
    await d.getByText('This invite was used or expired.', { exact: false }).waitFor();
    await screen(d, 'expired');
    if (process.env.CORONA_FIXTURE) {
      await act(a, 'settings');
      await act(a, 'wifi-settings');
      await act(a, 'wifi-stop');
      await a.waitForSelector('[data-action=wifi-enable]');
      await a.keyboard.press('Escape');
      await a.click('[data-nav=spaces]');
      await act(a, 'invite');
      await a.waitForSelector('[data-action=wifi-invite]');
      assert.equal(await a.locator('.copy-invitation').count(), 0);
      console.log('Start and stop sharing from the browser passed.');
    }
    if (process.env.PREVIOUS_CORONA_BINARY) {
      const old = await start('previous', true, process.env.PREVIOUS_CORONA_BINARY);
      const endpoint = old.origin + '/api/v1';
      const send = async (path, token, body) => {
        const r = await fetch(endpoint + path, {
          method: body ? 'POST' : 'GET',
          headers: {
            'X-Corona-Client': 'native',
            'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.equal(r.status, 200, path);
        return r.json();
      };
      const previousUser = await send('/register', '', {
        handle: 'previous',
        name: 'Previous',
        space: 'Old friends',
        password: 'ephemeral test password',
      });
      const me = await send('/me', previousUser.token),
        ticket = await send('/spaces/1/invites', previousUser.token, {});
      await d.goto(visitor.origin + '/join');
      await fill(d, 'invite', me.nearby + '#' + ticket.invite);
      await submit(d);
      await d.getByRole('heading', { name: 'Join Old friends' }).waitFor();
      await sign(d, 'Rita');
      const roster = await send('/spaces/1', previousUser.token);
      assert.equal(roster.members.length, 2);
      console.log('Legacy host with a current desktop guest passed.');
    }
    assert.deepEqual(errors, []);
    console.log('One-use checks and local sharing guard passed', engine);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
    if (browser)
      for (const [i, p] of browser
        .contexts()
        .flatMap((c) => c.pages())
        .entries())
        await screen(p, 'error-' + i).catch(() => {});
  } finally {
    if (browser) await browser.close();
    for (const t of tasks) await stop(t);
    fs.rmSync(root, { recursive: true, force: true });
  }
})();
