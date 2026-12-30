// Load the exact bundled mobile page at its private HTTPS origin. Nothing in
// this test needs an Internet connection or a signed app.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const play = require('playwright');
const pack = process.env.CORONA_SPEECH_MODELS;
const engine = process.env.BROWSER || 'chromium';
function mobilePage() {
  const resource = (name, encoding = 'utf8') => fs.readFileSync(path.resolve('web/speech', name), encoding);
  return resource('native.html')
    .replace('BUNDLED_WASM', () => resource('tinyasr.wasm', 'base64'))
    .replace('BUNDLED_WORKER', () => resource('worker.js'))
    .replace('/* BUNDLED_CLIENT */', () => resource('client.js'))
    .replace('/* BUNDLED_BRIDGE */', () => resource('bridge.js'));
}
async function main() {
  const browser = await play[engine].launch(
    engine === 'chromium' ? { channel: process.env.CHROME_CHANNEL } : {}
  );
  try {
    const origin = 'https://speech.corona.invalid/';
    const page = await browser.newPage();
    const errors = [];
    let downloads = 0;
    page.on('pageerror', (e) => errors.push(e.message));
    if (process.env.DEBUG_SPEECH) page.on('console', (m) => console.log(m.type(), m.text().slice(0, 200)));
    await page.addInitScript(() => {
      window.received = [];
      window.CoronaSpeechHost = { postMessage: (s) => window.received.push(JSON.parse(s)) };
    });
    const combined = mobilePage();
    await page.context().route(/^https:/, (route) => {
      const target = route.request().url();
      if (target === origin) return route.fulfill({ contentType: 'text/html', body: combined });
      if (
        !target.startsWith(
          'https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models/'
        )
      )
        return route.abort();
      downloads++;
      const name = path.basename(new URL(target).pathname);
      assert(['en-ru-uk.tzf.gz', 'tinylid.bin.gz', 'silero_vad.onnx.gz'].includes(name));
      if (!pack) return route.abort();
      return route.fulfill({
        path: path.join(pack, name),
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' },
      });
    });
    const next = async (id) => {
      const data = await page.waitForFunction(
        (id) =>
          window.received.find(
            (m) =>
              m.id === id &&
              ['ready', 'error', 'read', 'result', 'cleared', 'installed', 'missing'].includes(m.type)
          ),
        id,
        { timeout: 20000 }
      );
      const result = await data.jsonValue();
      await page.evaluate((id) => {
        window.received = window.received.filter((m) => m.id !== id);
      }, id);
      return result;
    };
    const begin = async (id, operation = 'transcribe') => {
      await page.evaluate((p) => window.coronaSpeech.begin(p.id, 'auto', p.operation), { id, operation });
      return next(id);
    };
    const feed = (id, chunk) =>
      page.evaluate(([id, chunk]) => window.coronaSpeech.feed(id, chunk), [id, chunk]);
    await page.goto(origin);
    assert.deepEqual(await next(0), { type: 'ready', id: 0 });
    assert.deepEqual(await begin(1), { id: 1, type: 'error', code: 'setup' });
    assert.equal(downloads, 0);
    assert.equal((await begin(11, 'status')).type, 'missing');
    const second = await begin(12, 'install');
    if (pack) {
      assert.equal(second.type, 'installed', JSON.stringify(second));
      assert.equal((await begin(13, 'status')).type, 'installed');
      assert.equal((await begin(2)).type, 'read');
      await page.evaluate(() => window.coronaSpeech.cancel(2));
      assert.equal(await feed(2, 'CQ=='), false);
      assert.equal((await begin(3)).type, 'read');
      assert.equal(await feed(2, ''), false);
      const file = fs.readFileSync(path.join(pack, 'sample-en.wav'));
      for (let offset = 0; offset < file.length; offset += 131072) {
        assert(await feed(3, file.subarray(offset, offset + 131072).toString('base64')));
      }
      assert(await feed(3, ''));
      const result = await next(3);
      assert.equal(result.type, 'result', JSON.stringify(result));
      assert.equal(result.language, 'en');
      assert.match(result.text, /train leaves tomorrow/i);
      assert.equal((await begin(4)).type, 'read');
      assert(!(await feed(4, '')));
      assert.equal((await next(4)).code, 'file');
      assert.equal((await begin(5, 'forget')).type, 'cleared');
      assert.equal((await begin(6)).code, 'setup');
      assert.equal(downloads, 3);
    } else {
      assert.equal(second.code, 'network');
      assert.equal(downloads, 1);
    }
    assert.deepEqual(errors, []);
    console.log(engine, 'mobile speech bridge OK');
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
