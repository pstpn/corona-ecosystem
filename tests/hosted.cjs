// Production-mode integration test. Everything including the certificate,
// TURN relay and three browser profiles exists only for this process.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes, createHash, createHmac, X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const binary = path.resolve(process.env.CORONA_BINARY || 'build/corona');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-https-'));
const setup = randomBytes(24).toString('hex');
const setupFile = path.join(dir, 'setup');
const cert = path.join(dir, 'test.crt'),
  key = path.join(dir, 'test.key');
let proc, browser, addr, origin;
const errors = [];
async function launch(folder, publicAddress = origin) {
  proc = spawn(
    binary,
    [
      '-listen',
      addr,
      '-public-url',
      publicAddress,
      '-cert',
      cert,
      '-key',
      key,
      '-data',
      path.join(dir, folder),
      '-relay-bind',
      '127.0.0.1:0',
      '-relay-ip',
      '127.0.0.1',
      '-relay-only',
    ],
    { env: { ...process.env, CORONA_SETUP_FILE: setupFile }, stdio: ['ignore', 'pipe', 'inherit'] }
  );
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(Error('HTTPS startup timeout')), 15000);
    let output = '';
    proc.once('exit', () => {
      clearTimeout(deadline);
      reject(Error('Server stopped before startup'));
    });
    proc.stdout.on('data', (data) => {
      output += data;
      if (output.includes('Connect: ' + publicAddress + '/')) {
        clearTimeout(deadline);
        if (output.includes(setup)) reject(Error('Unexpected setup disclosure'));
        else resolve();
      }
    });
  });
  if (process.platform === 'linux') {
    const text = execFileSync(binary, ['check', origin + '/readyz'], {
      encoding: 'utf8',
      env: { ...process.env, SSL_CERT_FILE: cert },
    });
    assert.equal(text.trim(), 'Connect: ' + origin + '/');
  }
}
async function stop() {
  if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
    const finished = once(proc, 'exit');
    proc.kill('SIGTERM');
    await finished;
  }
}
async function user(width) {
  const page = await browser.newPage({
    viewport: { width, height: 860 },
    locale: 'en',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(16000);
  page.on('pageerror', (e) => errors.push(e.name));
  await page.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  await page.addInitScript(() => {
    if (location.protocol !== 'https:') return;
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.clip = text;
        },
      },
    });
    const Base = window.RTCPeerConnection;
    window.links = [];
    window.RTCPeerConnection = class extends Base {
      constructor(...args) {
        super(...args);
        window.links.push(this);
      }
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      const card = document.createElement('canvas'),
        ctx = card.getContext('2d');
      card.width = 960;
      card.height = 540;
      const stream = card.captureStream(12);
      const timer = setInterval(() => {
        if (!stream.active) return clearInterval(timer);
        ctx.fillStyle = innerWidth > 1150 ? '#006661' : '#594b8d';
        ctx.fillRect(0, 0, 960, 540);
        ctx.fillStyle = 'white';
        ctx.fillRect((Date.now() / 6) % 920, 180, 40, 90);
      }, 80);
      return stream;
    };
  });
  return page;
}
async function request(page, url, body, options = {}, code = 200) {
  const response = await page.evaluate(
    async ({ url, body, options }) => {
      const r = await fetch(url, {
        method: options.method || (body === undefined ? 'GET' : 'POST'),
        headers: { 'Content-Type': 'application/json', ...options.headers },
        body: JSON.stringify(body),
      });
      return {
        code: r.status,
        json: r.headers.get('content-type')?.includes('application/json'),
        text: await r.text(),
      };
    },
    { url, body, options }
  );
  assert.equal(response.code, code, 'Unexpected hosted response');
  return response.json ? JSON.parse(response.text) : response.text;
}
const post = (p, url, body, code) => request(p, '/api/v1' + url, body, {}, code);
const action = (p, name) =>
  p
    .locator('[data-action="' + name + '"]:visible')
    .first()
    .click();
async function signup(page, name, link) {
  await page.goto(link || origin);
  if (!link) await action(page, 'setup');
  await page.waitForSelector('form[data-form=register]');
  assert.equal(await page.locator('.setup-help').count(), link ? 0 : 1);
  if (!link) assert.equal(await page.getAttribute('.setup-help', 'href'), '/docs#en/host/first');
  for (const [key, value] of Object.entries({
    name,
    password: randomBytes(20).toString('hex'),
    ...(link ? {} : { space: 'Mountains', setup }),
  }))
    await page.fill('input[name="' + key + '"]', value);
  await page.click('.submit');
  await page.waitForSelector('.space-cover');
  const cookie = (await page.context().cookies()).find((c) => c.name === '__Host-corona');
  assert(cookie?.secure && cookie.httpOnly);
  assert(!page.url().includes('#'));
}
async function inspect(a, b) {
  const user = await post(a, '/me');
  assert.equal(user.user.name, 'Morgan');
  const group = await post(b, '/spaces/1');
  assert.equal(group.members.length, 3);
  assert(group.responses.some((r) => r.status === 'maybe'));
  const payload = await post(b, '/spaces/1/files/1');
  assert.equal(payload, 'Silver spruce near the cabin.');
  for (const [kind, query] of [
    ['message', 'lanterns'],
    ['file', 'spruce'],
    ['event', 'weekend'],
  ]) {
    const results = await post(b, '/spaces/1/search', { query, kind });
    assert.equal(results.results[0]?.kind, kind);
  }
  assert.equal((await post(a, '/calls')).calls.length, 0);
}
async function integrations(a, b) {
  const base = '/spaces/1/integrations';
  await post(b, base, { kind: 'calendar' }, 403);
  const feed = await post(a, base, { kind: 'calendar' });
  assert((await request(b, feed.path)).includes('SUMMARY:Weekend trip'));
  const repo = 'sample/trails';
  const hook = await post(a, base, { kind: 'github', room: 1, label: repo });
  const body = {
    repository: { full_name: repo },
    action: 'opened',
    issue: { title: 'Map corrections', number: 25 },
  };
  const digest = createHmac('sha256', hook.secret).update(JSON.stringify(body)).digest('hex');
  const options = {
    headers: {
      'X-GitHub-Delivery': 'synthetic',
      'X-GitHub-Event': 'issues',
      'X-Hub-Signature-256': 'sha256=' + digest,
    },
  };
  await request(b, hook.path, body, options);
  await request(b, hook.path, body, options);
  const history = await post(a, '/spaces/1/rooms/1/messages');
  assert.equal(history.messages.filter((r) => r.source === 'github').length, 1);
  const mcp = await post(a, base, { kind: 'mcp' });
  const auth = { headers: { Authorization: 'Bearer ' + mcp.token } };
  const command = { name: 'corona_search', arguments: { query: 'lanterns' } };
  const found = await request(a, '/api/v1/connector', command, auth);
  assert(JSON.stringify(found).includes('lanterns'));
  await request(a, '/api/v1' + base + '/' + mcp.id, undefined, { method: 'DELETE' });
  await request(a, '/api/v1/connector', command, auth, 401);
}
async function conference([a, b, c]) {
  await Promise.all([a, b, c].map((p) => p.click('[data-nav=calls]')));
  await action(a, 'audio');
  await a.click('[data-rtc=camera]');
  await b.click('.live-row');
  await b.waitForSelector('[data-rtc=leave]:visible');
  await b.click('[data-rtc=camera]');
  for (const p of [a, b]) {
    if (!(await p.locator('[data-rtc=display]').isVisible())) {
      await p.click('[data-rtc=settings]');
      await p.click('[data-pane=more]');
    }
    await p.click('[data-rtc=display]');
  }
  await c.click('[data-action=listen]');
  await c.waitForFunction(
    async () => {
      let decoded = 0;
      for (const pc of window.links) {
        const report = await pc.getStats();
        const all = [...report.values()];
        const pair = all.find((r) => r.type === 'transport' && r.selectedCandidatePairId);
        const route = report.get(pair?.selectedCandidatePairId);
        if (!route || report.get(route.localCandidateId)?.candidateType !== 'relay') return false;
        decoded += all.filter(
          (r) => r.type === 'inbound-rtp' && r.kind === 'video' && r.framesDecoded >= 3
        ).length;
      }
      return decoded === 4 && document.querySelectorAll('.rtc-screens .rtc-visible').length === 2;
    },
    null,
    { timeout: 30000 }
  );
  for (const p of [b, c, a]) await p.click('[data-rtc=leave]');
  await a.waitForFunction(async () => !(await (await fetch('/api/v1/calls')).json()).calls.length);
}
async function main() {
  fs.writeFileSync(setupFile, setup, { mode: 0o600 });
  const config = path.join(dir, 'test.cnf');
  fs.writeFileSync(
    config,
    '[req]\nprompt=no\ndistinguished_name=name\nx509_extensions=ext\n[name]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n'
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-config',
      config,
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' }
  );
  const spki = new X509Certificate(fs.readFileSync(cert)).publicKey.export({ type: 'spki', format: 'der' });
  const pin = createHash('sha256').update(spki).digest('base64');
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  addr = '127.0.0.1:' + probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  origin = 'https://' + addr;
  await launch('state');
  browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: [
      '--disable-webgl',
      '--mute-audio',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--ignore-certificate-errors-spki-list=' + pin,
    ],
  });
  const users = await Promise.all([1320, 1000, 390].map(user));
  const [a, b, c] = users;
  await signup(a, 'Morgan');
  assert.equal((await post(a, '/status')).publicURL, origin);
  assert.equal(await request(a, '/readyz'), 'ok\n');
  assert.equal((await request(a, '/openapi.json')).openapi, '3.1.0');
  assert((await request(a, '/docs')).includes('data-slug="calls"'));
  for (const [page, name] of [
    [b, 'River'],
    [c, 'Sam'],
  ]) {
    await action(a, 'invite');
    await a.click('.copy-invitation');
    const link = await a.evaluate(() => window.clip);
    assert(link.startsWith(origin + '/join#'));
    await a.keyboard.press('Escape');
    await signup(page, name, link);
    await post(a, '/preview', { invite: link.split('#')[1] }, 404);
  }
  console.log('HTTPS, setup file, connection link, secure cookies and two single-use invitations passed');
  await action(a, 'settings');
  await action(a, 'server-usage');
  await a.waitForSelector('.usage-report[aria-busy=false] .usage-summary');
  const usage = await post(a, '/server/usage');
  assert.equal(usage.accounts, 3);
  assert.equal(usage.relayConfigured, true);
  assert.equal(usage.spaces, 1);
  assert.equal(await a.locator('.usage-relay').innerText(), 'TURN relay configured');
  await a.keyboard.press('Escape');
  await action(b, 'settings');
  assert.equal(await b.locator('[data-action=server-usage]').count(), 0);
  await b.keyboard.press('Escape');
  await post(b, '/server/usage', undefined, 403);
  console.log('Only the first account can open server usage');
  await Promise.all([a, b].map((p) => p.click('[data-nav=chat]')));
  await a.fill('.composer textarea', 'Bring two lanterns');
  await a.press('.composer textarea', 'Enter');
  await b.getByText('Bring two lanterns', { exact: true }).waitFor();
  await b.setInputFiles('#upload', {
    name: 'packing.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Silver spruce near the cabin.'),
  });
  await a.waitForSelector('.message .file-row');
  const start = Date.now() + 3600000;
  await post(a, '/spaces/1/events', { room: 1, title: 'Weekend trip', start, end: start + 3600000 });
  await post(b, '/spaces/1/events/1/rsvp', { status: 'maybe' });
  await integrations(a, b);
  if (process.env.CORONA_VECTOR_SOCKET) {
    const search = () =>
      post(b, '/spaces/1/search', { query: 'Возьмите два фонаря', kind: 'message', related: true });
    const deadline = Date.now() + 10000;
    let data = await search();
    while (data.coverage.vectors === 'indexing' && Date.now() < deadline) {
      await b.waitForTimeout(100);
      data = await search();
    }
    assert.equal(data.coverage.vectors, 'ready');
    assert(data.results.some((row) => row.related && row.detail.includes('lanterns')));
    console.log('Local multilingual lookup matched the English message from Russian');
  }
  await inspect(a, b);
  console.log(
    'Channel, attachment, event, RSVP, calendar, signed webhook, read-only connector and revocation passed'
  );
  await conference(users);
  console.log('Three participants via TURN, two cameras and two screens decoded by a late listener');
  await Promise.all(users.map((p) => p.goto('about:blank')));
  await stop();
  fs.cpSync(path.join(dir, 'state'), path.join(dir, 'backup'), { recursive: true });
  for (const folder of ['state', 'backup']) {
    // The operator may enter a mixed-case name and an explicit HTTPS port.
    // Only the spelling of the URL changes when the browser normalizes it.
    await launch(folder, folder === 'backup' ? 'https://Photos.example.org:443' : origin);
    await Promise.all([a, b].map((page) => page.goto(origin + '/spaces')));
    await a.waitForSelector('.space-cover');
    await inspect(a, b);
    if (folder === 'backup') {
      await action(a, 'invite');
      await a.waitForSelector('.copy-invitation');
      const swap = a.getByRole('button', { name: 'Show QR code' });
      assert(await swap.isVisible(), 'QR and copied link must accept equivalent HTTPS origins');
      await swap.click();
      await a.waitForSelector('.delivery .qr');
      await a.click('.copy-invitation');
      assert(await a.evaluate(() => window.clip.startsWith('https://photos.example.org/join#')));
      await a.keyboard.press('Escape');
    }
    await Promise.all([a, b].map((p) => p.goto('about:blank')));
    await stop();
  }
  if (errors.length) console.error('Browser exceptions:', errors);
  assert.deepEqual(errors, []);
  console.log('Restart and offline copy restored sessions, files, messages, search and event responses');
}
main()
  .catch((e) => {
    // A failed browser action can include a private link in its call log.
    const source = e.stack
      ?.split('\n')
      .filter((l) => l.includes('hosted.cjs'))
      .map((l) => l.trim())
      .join(' ');
    console.error(e.name, source);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
