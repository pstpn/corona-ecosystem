const { _electron: electron } = require('playwright');
const { checkVoiceRecording } = require('./voice-recording.cjs');
const { test } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');

function executable() {
  if (process.env.CORONA_ELECTRON) return process.env.CORONA_ELECTRON;
  if (!process.env.CORONA_PACKAGED) return require('../desktop/node_modules/electron');
  const name = {
    darwin: 'Corona Desktop.app/Contents/MacOS/Corona Desktop',
    linux: 'corona-desktop',
    win32: 'Corona Desktop.exe',
  }[process.platform];
  return path.resolve(
    process.env.CORONA_DESKTOP_OUT || 'dist/desktop',
    'Corona Desktop-' + process.platform + '-' + process.arch,
    name
  );
}

// Serve the status response and the first workspace document independently.
// Neither request leaves the loopback interface.
async function checkConnections(home, app) {
  let step = 'status';
  const server = http.createServer((request, response) => {
    if (step === 'error') {
      response.writeHead(503).end();
    } else if (step !== 'status' && request.url === '/api/v1/status') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ name: 'Corona' }));
    } else if (step === 'ready') {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><title>Workspace</title><p>Connected</p>');
    } else server.emit('held', response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = 'http://127.0.0.1:' + server.address().port;
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  const pending = async (control) => {
    const wait = once(server, 'held');
    await home.click(control);
    const [response] = await wait;
    await home.waitForSelector('#cancel:visible');
    return { closed: once(response, 'close') };
  };
  try {
    await home.fill('#host', address);
    const first = await pending('#submit');
    for (const selector of ['#lang', '[data-mode=demo]', '[data-mode=local]', '#host'])
      assert(await home.isEnabled(selector), selector);
    if (process.env.QA) await home.screenshot({ path: path.join(process.env.QA, 'desktop-pending.png') });
    await home.click('#lang');
    await home.click('#lang');
    await home.keyboard.press('Escape');
    await first.closed;
    assert(!(await home.isVisible('#progress')));
    assert.equal(await home.inputValue('#host'), address);
    assert(await home.locator('#host').evaluate((el) => el === document.activeElement));

    // Editing a different address supersedes the pending request.
    const editing = await pending('#submit');
    await home.fill('#host', address + '/');
    await editing.closed;
    assert(!(await home.isVisible('#error')));
    step = 'error';
    await home.click('#submit');
    await home.waitForSelector('#retry:visible');
    step = 'document';
    const request = await pending('#retry');
    await home.click('#cancel');
    await request.closed;
    assert.deepEqual(await home.evaluate(() => window.launcher.list()), []);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    assert(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));

    // Leave the last attempt pending. Opening the demo must cancel it.
    step = 'status';
    const last = await pending('#submit');
    return {
      finished: last.closed,
      close,
      async checkSelection(demo) {
        await home.fill('#host', address);
        step = 'document';
        const loading = await pending('#submit');
        // Select the demo through the same command used in the tray.
        await app.evaluate(({ Menu }) => {
          const item = Menu.getApplicationMenu()
            .items.flatMap((menu) => menu.submenu?.items || [])
            .find((entry) => ['Temporary demo', 'Демо'].includes(entry.label));
          if (!item) throw Error('Missing open demo in Servers');
          item.click();
        });
        await home.waitForSelector('#progress', { state: 'hidden' });
        await loading.closed;
        await demo.waitForFunction(() => document.hasFocus());
        assert.equal(await home.inputValue('#host'), address);
        assert(!(await home.isVisible('#error')));
        assert.deepEqual(await home.evaluate(() => window.launcher.list()), []);
        assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2);

        step = 'ready';
        await demo.click('[data-action=switch-server]');
        const opened = app.waitForEvent('window');
        await home.click('#submit');
        const remote = await opened;
        await remote.waitForSelector('p');
        await home.waitForFunction(() => document.querySelector('#host').value === '');
        await checkInvitation(home, app, demo, remote, address);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

async function checkInvitation(home, app, demo, remote, address) {
  const invite = address + '/join#' + 'x'.repeat(32);
  const original = remote.url();
  const openedAt = await remote.evaluate(() => performance.timeOrigin);
  await demo.bringToFront();
  await demo.click('[data-action=switch-server]');
  await home.fill('#host', invite);
  // Only stub the native answer. Exercise the real launcher, IPC and window selection.
  await app.evaluate(({ dialog }) => {
    const show = dialog.showMessageBox;
    dialog.showMessageBox = async (parent) => {
      dialog.showMessageBox = show;
      if (!parent.webContents.getURL().startsWith('file:')) throw Error('Wrong invitation owner');
      return { response: 0 };
    };
  });
  await home.click('#submit');
  await home.waitForFunction(() => document.querySelector('#progress').hidden);
  assert.equal(remote.url(), original);
  assert.equal(await home.inputValue('#host'), invite);
  assert(!(await home.isVisible('#error')));
  assert(await home.evaluate(() => document.hasFocus() && document.activeElement.id === 'host'));
  assert.deepEqual(await home.evaluate(() => window.launcher.list()), [address]);
  // Selecting an existing server hides the launcher immediately. Waiting
  // for navigation in that hidden renderer can stall on Windows. The
  // destination must take focus without reloading or creating a window.
  await home.locator('#list button:not(.forget)').click({ noWaitAfter: true });
  await remote.waitForFunction(() => document.hasFocus());
  assert.equal(remote.url(), original);
  assert.equal(await remote.evaluate(() => performance.timeOrigin), openedAt);
  const state = await app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    const launcher = windows.find((win) => win.webContents.getURL().startsWith('file:'));
    return { count: windows.length, launcherVisible: launcher?.isVisible() };
  });
  assert.deepEqual(state, { count: 3, launcherVisible: false });
}

test('desktop, demo, persistent local host and isolation', { timeout: 90000 }, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-desktop-'));
  const args = ['--user-data-dir=' + data, '--mute-audio'];
  if (process.env.SOFTWARE_PREVIEW) args.push('--disable-gpu');
  if (!process.env.CORONA_PACKAGED) args.push(path.resolve('desktop'));
  let app, connection;
  try {
    app = await electron.launch({ executablePath: executable(), args, timeout: 35000 });
    const first = await app.firstWindow();
    first.setDefaultTimeout(9000);
    const errors = [];
    first.on('pageerror', (err) => errors.push(err.message));
    await first.locator('#host').waitFor();
    await first.evaluate(() => document.fonts.ready);
    const language = await first.locator('html').getAttribute('lang');
    const mark = first.locator('header img');
    await mark.evaluate((image) => image.decode());
    assert.match(await mark.getAttribute('src'), /mark\.svg$/);
    for (let i = 0; i < 2; i++) {
      await first.click('#lang');
      assert.equal(await first.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    assert.equal(await first.locator('html').getAttribute('lang'), language);
    assert.deepEqual(errors, []);
    if (process.env.QA) await first.screenshot({ path: path.join(process.env.QA, 'desktop.png') });
    await first.fill('#host', 'http://example.org');
    await first.click('#submit');
    await first.waitForSelector('#error:visible');
    connection = await checkConnections(first, app);
    const next = app.waitForEvent('window');
    await first.click('[data-mode=demo]');
    const demo = await next;
    await connection.finished;
    assert.deepEqual(await first.evaluate(() => window.launcher.list()), []);
    demo.setDefaultTimeout(13000);
    await demo.waitForSelector('[data-action=demo]');
    assert(
      await demo.evaluate(
        () => !!window.coronaDesktop && !window.launcher && !window.require && !window.process
      )
    );
    await demo.click('[data-action=demo]');
    await demo.waitForSelector('.workspace');
    if (process.env.QA) await demo.screenshot({ path: path.join(process.env.QA, 'workspace.png') });
    await demo.click('[data-action=switch-server]');
    await connection.checkSelection(demo);
    await demo.bringToFront();
    await demo.click('[data-action=switch-server]');
    const hostWindow = app.waitForEvent('window');
    await first.click('[data-mode=local]');
    const host = await hostWindow;
    host.setDefaultTimeout(11000);
    await host.waitForSelector('[data-action=setup]');
    assert.notEqual(new URL(host.url()).origin, new URL(demo.url()).origin);
    assert(await host.evaluate(() => !window.launcher && !window.require));
    await demo.bringToFront();
    await demo.click('[data-nav=calls]');
    await demo.waitForSelector('.calls-cover');
    await demo.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+k' : 'Control+Shift+k');
    await demo.waitForSelector('.space-filter input');
    await demo.keyboard.press('Escape');
    await demo.click('[data-action=listen]');
    await demo.waitForSelector('.rtc-bottom:visible');
    await demo.click('[data-rtc=hand]');
    await demo.waitForSelector('.rtc-raised:visible');
    await demo.click('[data-ballot=open]');
    await demo.click('[data-watch=movie]');
    await demo.waitForSelector('[data-watch=stream]');
    await demo.click('.movie-tools summary');
    const timer = demo.locator('.movie-tools[open] [data-watch=timer]');
    await timer.waitFor({ state: 'visible' });
    // The newly revealed row can still be moving inside the sheet's
    // scrolling area even when the button itself has a stable size.
    await demo.waitForFunction(() => {
      const sheet = document.querySelector('.rtc-watch:not([hidden])');
      return sheet && !sheet.getAnimations({ subtree: true }).some((a) => a.playState === 'running');
    });
    await timer.click();
    await demo.waitForSelector('[data-watch=begin-timer]:visible');
    await demo.click('[data-watch=begin-timer]');
    await demo.click('[data-watch=count]');
    await demo.waitForSelector('.movie-timer.on-cue');
    await demo.click('[data-watch=stop]');
    await demo.waitForSelector('.rtc-stage:visible');
    assert(await demo.locator('.rtc-raised:visible').count());
    await demo.click('[data-rtc=shrink]');
    await demo.waitForSelector('#return-call');
    await demo.click('#return-call');
    await demo.click('[data-rtc=leave]');
    await demo.waitForSelector('#rtc-window', { state: 'detached' });
    await demo.click('[data-nav=chat]');
    await demo.waitForSelector('.composer');
    await demo.click('.top [data-action=settings]');
    await demo.click('#modal [data-action=speech-settings]');
    await demo.waitForSelector('#modal [data-pack=install]');
    assert.equal(await demo.locator('#log [data-pack]').count(), 0);
    await demo.keyboard.press('Escape');
    await demo.waitForSelector('#modal[open]', { state: 'hidden' });
    await demo.setInputFiles('#upload', path.resolve('kit/eclipse.mp4'));
    const clip = demo.locator('.upload-stage .video-note');
    await clip.locator('.film-play').waitFor();
    assert(await clip.locator('video').evaluate((video) => video.paused && !video.controls));
    await clip.locator('.film-speech').click();
    await clip.getByText(/нет звуковой дорожки|no audio track/i).waitFor();
    await demo.keyboard.press('Escape');
    await demo.waitForSelector('#modal[open]', { state: 'hidden' });
    await checkVoiceRecording(demo);
    assert.deepEqual(errors, []);
  } finally {
    connection?.close();
    if (app) await app.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});
