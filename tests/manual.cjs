// Compare the downloadable handbook with the one served by the executable.
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { gunzipSync } = require('node:zlib');
const play = require('playwright');
const schema = require('../manual/schema.json');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-docs-'));
  const bin = path.resolve(process.env.CORONA_BINARY || 'build/corona');
  const server = spawn(bin, ['-demo', '-listen', '127.0.0.1:0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser;
  try {
    const [msg] = await once(server.stdout, 'data');
    const origin = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const html = execFileSync(bin, ['manual'], { maxBuffer: 4 << 20 });
    assert(html.length < 1100 * 1024, 'Offline manual size');
    const index = html
      .toString()
      .match(/<script id="index" type="application\/gzip">([a-zA-Z0-9+/=]+)<\/script>/);
    assert(index, 'Missing offline search payload');
    assert(gunzipSync(Buffer.from(index[1], 'base64')).equals(fs.readFileSync('search/index.wasm')));
    fs.writeFileSync(path.join(dir, 'guide.html'), html);
    const machine = JSON.parse(execFileSync(bin, ['openapi']));
    assert.deepEqual(machine, JSON.parse(fs.readFileSync('manual/openapi.json', 'utf8')));
    assert.deepEqual(machine, await (await fetch(origin + '/openapi.json')).json());
    const allOps = Object.values(machine.paths).flatMap(Object.values);
    assert.equal(new Set(allOps.map((v) => v.operationId)).size, allOps.length);
    assert.equal(machine.info.version, execFileSync(bin, ['version'], { encoding: 'utf8' }).trim());
    const served = await fetch(origin + '/docs');
    assert.equal(served.status, 200);
    assert.match(served.headers.get('content-security-policy'), /sha256-/);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), html);
    const platform = play[process.env.BROWSER || 'chromium'];
    browser = await platform.launch(
      platform === play.chromium ? { channel: process.env.CHROME_CHANNEL || undefined } : {}
    );
    for (const [w, url] of [
      [1440, origin + '/docs'],
      [390, pathToFileURL(path.join(dir, 'guide.html')).href],
      [320, origin + '/docs/'],
    ]) {
      const page = await browser.newPage({
        viewport: { width: w, height: w === 1440 ? 930 : 820 },
        reducedMotion: 'reduce',
        locale: 'en-US',
        colorScheme: 'light',
      });
      const errors = [];
      await page.addInitScript(() =>
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: async (text) => {
              window.copied = text;
            },
          },
        })
      );
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('request', (req) => {
        if (/^https?:/.test(req.url())) {
          const used = new URL(req.url());
          if (used.origin !== origin || !['/docs', '/docs/'].includes(used.pathname))
            errors.push('Unexpected request to ' + used.pathname);
        }
      });
      page.setDefaultTimeout(7500);
      if (url.startsWith('file')) await page.context().setOffline(true);
      const shot = async (label) => {
        if (process.env.QA)
          await page.screenshot({ path: path.join(process.env.QA, 'manual-' + label + w + '.png') });
      };
      await page.goto(url + '#en/start');
      await page.locator('article[lang=en][data-slug=start]').waitFor();
      for (const language of ['en', 'ru']) {
        const image = page.locator('article[lang=' + language + '][data-slug=structure] img[data-dark]');
        const prefix = 'docs/architecture' + (language === 'ru' ? '.ru' : '');
        for (const theme of ['light', 'dark']) {
          const actual = await image.getAttribute('data-' + theme);
          const svg = fs.readFileSync(prefix + (theme === 'dark' ? '.dark' : '') + '.svg');
          assert(
            actual === 'data:image/svg+xml;base64,' + svg.toString('base64'),
            language + ' ' + theme + ' drawing changed'
          );
        }
      }
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      await shot('start');
      assert(
        await page.evaluate(() => {
          const a = document.querySelector('article:not([hidden]) .halo').getBoundingClientRect(),
            b = document.querySelector('article:not([hidden]) p').getBoundingClientRect();
          return a.width > 0 && a.height > 0 && (a.bottom <= b.top + 0.5 || a.left >= b.right - 0.5);
        }),
        'Clear space between art and introduction'
      );
      assert.equal(await page.locator('article').count(), 42);
      for (const language of ['en', 'ru']) {
        const push = page.locator('article[lang=' + language + '][data-slug=notifications]');
        assert.equal(await push.locator('section[data-jump]').count(), 6);
        assert.match(await push.textContent(), /CORONA_PUSH_CONFIG/);
      }
      for (const language of ['en', 'ru']) {
        const install = page.locator('article[lang=' + language + '][data-slug=install]');
        const uninstall = page.locator('article[lang=' + language + '][data-slug=uninstall]');
        assert.equal(await install.locator('a[href="#' + language + '/uninstall"]').count(), 1);
        for (const [section, example] of [
          ['mac', 'Application Support/Corona'],
          ['portable', 'runtime'],
          ['systemd', 'systemctl disable --now corona.service'],
          ['ssh', 'systemctl --user disable --now corona-ssh.service'],
          ['compose', 'docker compose down'],
          ['erase', 'systemctl clean --what=state corona.service'],
        ]) {
          const block = uninstall.locator('section[data-jump="' + section + '"]');
          assert((await block.textContent()).includes(example), 'Uninstall ' + section + ' in ' + language);
        }
        const commands = await uninstall.locator('pre').allTextContents();
        assert(
          !commands.join('\n').match(/(?:volume rm|down -v|clean --what=state|rm -rf)/),
          'Data erasure stays out of copyable command blocks'
        );
        assert.equal(await install.locator('section[data-jump=mac]').count(), 1);
        const desktop = install.locator('section[data-jump=desktop]');
        assert.equal(await desktop.locator('a[href*="/corona-desktop-"]').count(), 6);
        assert.equal(await install.locator('a[href$="corona-mac.zip"]').count(), 1);
        const linux = page.locator('article[lang=' + language + '][data-slug=linux]');
        for (const [section, example] of [
          ['download', 'sha256sum --check --ignore-missing'],
          ['manual', 'sudo systemctl enable --now corona.service'],
          ['caddy', 'sha512sum --check --ignore-missing'],
          ['certificate', 'profile shortlived'],
          ['private', 'unix:%t/corona-ssh/http.sock'],
          ['linger', 'systemctl --user enable --now corona-ssh.service'],
          ['tunnel', 'ExitOnForwardFailure=yes'],
        ]) {
          const block = linux.locator('section[data-jump="' + section + '"]');
          assert((await block.textContent()).includes(example), section + ' in ' + language);
        }
        assert(
          (await page.locator('article[lang=' + language + '][data-slug=host]').textContent()).includes(
            'sudo ./deploy/install.sh'
          )
        );
      }
      const demo = page.locator('article[data-slug=start]:visible');
      const command = async (key, expected) => {
        await demo.locator('[data-variant=' + key + ']').click();
        await demo.locator('button.copy').click();
        assert.equal(await page.evaluate(() => window.copied), expected);
      };
      await demo.locator('.variants [data-variant=unix]').focus();
      await page.keyboard.press('ArrowRight');
      assert.equal(await demo.locator('.variants [aria-pressed=true]').getAttribute('data-variant'), 'win');
      await command('win', '.\\corona.exe -demo -open');
      await command('go', 'go run . -demo -open');
      await command('unix', './corona -demo -open');
      await demo.locator('summary').click();
      assert.match(await demo.locator('details code').textContent(), /127\.0\.0\.1/);
      await demo.locator('a[href="#en/start/demo"]').click();
      await page.waitForURL(/#en\/start\/demo$/);
      assert.equal(
        await page.evaluate(() => window.copied),
        url.startsWith('file') ? 'https://ecorona.space/#en/start/demo' : url + '#en/start/demo'
      );
      await page.reload();
      await demo.locator('a[href="#en/start/demo"]').waitFor();
      await page.click('#language');
      await page.waitForURL(/#ru\/start\/demo$/);
      await page.locator('article[lang=ru][data-slug=start]').waitFor();
      await command('win', '.\\corona.exe -demo -demo-lang ru -open');
      await command('go', 'go run . -demo -demo-lang ru -open');
      await command('unix', './corona -demo -demo-lang ru -open');
      await page.locator('article:visible a.hash[href="#ru/start/demo"]').waitFor();
      await page.click('#language');
      await page.waitForURL(/#en\/start\/demo$/);
      await page.waitForSelector('article[lang=en][data-slug=start]');
      await page.evaluate(() => {
        window.wasmRan = false;
        const original = WebAssembly.Instance;
        WebAssembly.Instance = class extends original {
          constructor(...a) {
            super(...a);
            window.wasmRan = true;
          }
        };
      });
      await page.keyboard.press('Control+k');
      await page.keyboard.type('webhook');
      assert.equal(await page.inputValue('#query'), 'webhook');
      assert.deepEqual(errors, []);
      await page.locator('#results a[href*="/connect/"]').first().waitFor();
      if (w <= 560) {
        const bounds = await page.locator('#results').boundingBox();
        const mast = await page.locator('.mast').boundingBox();
        assert(
          Math.abs(bounds.width - mast.width) < 2 && bounds.x >= 0 && bounds.width + bounds.x <= w,
          'Align mobile results with the full header, including the scrollbar gutter'
        );
      }
      assert(await page.evaluate(() => window.wasmRan), 'Guide must use the embedded module');
      await shot('results');
      await page.keyboard.press('ArrowDown');
      assert(await page.evaluate(() => document.activeElement === document.querySelector('#query')));
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      await page.waitForSelector('article[lang=en][data-slug=connect]');
      await page.click('#language');
      await page.waitForSelector('article[lang=ru][data-slug=connect]');
      await page.fill('#query', 'ретранслятор');
      await page.locator('#results a[href*="/relay/"]').first().waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#query').inputValue(), '');
      await page.click('#theme');
      if (w < 861) await page.click('#contents');
      await page.click('nav[lang=ru] a[data-target=structure]');
      await page.waitForSelector('article[lang=ru] .node-view:visible');
      await page.waitForTimeout(250);
      await shot('architecture');
      await page.click('.blueprint [data-node="4"]');
      assert.match(await page.textContent('.map-inspect'), /objects/);
      await page.click('.map-top button');
      await page.waitForSelector('dialog[open]');
      await page.locator('#large img').evaluate((img) => img.decode());
      assert.equal(await page.locator('#save-diagram').getAttribute('download'), 'architecture.ru.svg');
      await shot('system');
      await page.click('#zoom-in');
      assert.equal(await page.textContent('#zoom-fit'), '150%');
      assert.match(await page.getAttribute('#zoom-fit', 'aria-label'), /^150%/);
      await page.keyboard.press('0');
      assert.equal(await page.textContent('#zoom-fit'), '100%');
      await page.keyboard.press('Escape');
      await page.waitForSelector('dialog[open]', { state: 'hidden' });
      await page.goto(url + '#ru/structure/database/messages');
      const model = page.locator('article:visible .schema');
      assert.deepEqual(await model.locator('option').allTextContents(), Object.keys(schema.tables));
      for (const table of ['voice_notes', 'audio_metadata']) {
        await model.locator('select').selectOption(table);
        assert.equal(await model.locator('.schema-ref[data-table=files]').count(), 1);
        assert.match(await model.locator('.schema-link').innerText(), /ON DELETE CASCADE/);
      }
      await model.locator('select').selectOption('messages');
      await model.locator('.schema-ref[data-table=rooms]').first().click();
      assert.equal(await model.locator('select').inputValue(), 'rooms');
      await page.click('#language');
      await page.waitForURL(/#en\/structure\/database\/rooms$/);
      await page.waitForSelector('article[lang=en][data-slug=structure]:visible .schema select');
      assert.equal(await model.locator('select').inputValue(), 'rooms');
      await model.locator('select').selectOption('integrations');
      assert((await model.textContent()).includes('members (space, user)'));
      await shot('database');
      await page.goto(url + '#en/structure/full');
      await page.waitForSelector('#large[open]');
      await page.click('#close-diagram');
      await page.waitForURL(/#en\/structure$/);
      await page.goto(url + '#ru/checks/video');
      await page.waitForSelector('article:visible .video-study');
      const chart = page.locator('article:visible .video-study');
      const baseline = await chart.locator('.study-rate').first().textContent();
      await chart.locator('button[value="6"]').click();
      assert.equal(await chart.locator('button[value="6"]').getAttribute('aria-pressed'), 'true');
      assert.notEqual(await chart.locator('.study-rate').first().textContent(), baseline);
      assert.deepEqual(await chart.locator('.study-row b').allTextContents(), [
        'Corona',
        'Экономия трафика',
        'PeerJS',
        'LiveKit',
      ]);
      assert(await chart.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
      await shot('video');
      await chart.locator('button[value="4"]').click();
      await page.goto(url + '#ru/structure');
      await page.waitForSelector('article[lang=ru] .node-view:visible');
      const invalid = await page.evaluate(() => {
        const issues = [];
        const pages = [...document.querySelectorAll('article')];
        for (const a of pages) {
          for (const img of a.querySelectorAll('img'))
            if (!img.complete || !img.naturalWidth) issues.push('Image ' + img.alt);
          for (const link of a.querySelectorAll('a')) {
            const h = link.getAttribute('href');
            if (link.matches('.app-link')) {
              const routes = {
                spaces: 'spaces',
                chat: 'chat',
                drive: 'drive',
                events: 'events',
                calls: 'calls',
                account: 'settings',
                search: 'search',
                connect: 'integrations',
              };
              const slug = a.dataset.slug;
              const expected =
                location.protocol === 'file:'
                  ? 'https://ecorona.space/#tour/' + a.lang + '/' + slug
                  : '/' + routes[slug];
              if (h !== expected) issues.push('Screen ' + h);
              continue;
            }
            if (h.startsWith('https://') || h.startsWith('http://127.0.0.1:')) continue;
            if (link.download === 'corona-openapi.json' && h.startsWith('data:application/json;')) {
              if (JSON.parse(decodeURIComponent(h.split(',')[1])).openapi !== '3.1.0') issues.push('Spec');
              continue;
            }
            const [lang, slug, key] = h.slice(1).split('/');
            if (
              ['api', 'trace'].includes(slug) &&
              ['en', 'ru'].includes(lang) &&
              ['message', 'call', 'search', 'sendMessage'].includes(key)
            )
              continue;
            const target = pages.find((p) => p.lang === lang && p.dataset.slug === slug);
            if (
              !h.startsWith('#') ||
              !target ||
              (key && ![...target.querySelectorAll('section')].some((s) => s.dataset.jump === key))
            )
              issues.push(h.slice(0, 90));
          }
          const jumps = [...a.querySelectorAll('section')].map((s) => s.dataset.jump);
          const translated = pages.find((p) => p.lang !== a.lang && p.dataset.slug === a.dataset.slug);
          const other = [...translated.querySelectorAll('section')].map((s) => s.dataset.jump);
          if (
            new Set(jumps).size !== jumps.length ||
            jumps.join() !== other.join() ||
            jumps.some((k) => /^s\d/.test(k))
          )
            issues.push('Section keys ' + a.dataset.slug);
          const hidden = a.hidden;
          a.hidden = false;
          if (document.documentElement.scrollWidth > innerWidth + 2)
            issues.push('overflow ' + a.lang + ' ' + a.dataset.slug);
          a.hidden = hidden;
        }
        return issues;
      });
      assert.deepEqual(invalid, []);
      const go = async (path) => {
        await page.goto(url + '#' + path);
        await page.locator('#interactive a.hash[href="#' + path + '"]').waitFor();
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2),
          path + ' overflow'
        );
      };
      await go('en/trace/message');
      await shot('trace');
      await page.fill('.trial', 'Hello from offline docs');
      await page.click('.trial-submit');
      await page.waitForSelector('.play:disabled');
      await page.click('.receiver-state');
      assert.equal(await page.getAttribute('.receiver-state', 'aria-pressed'), 'true');
      assert.equal(await page.getAttribute('.trace-cursor', 'max'), '3');
      assert.equal(await page.locator('.mini-phone .bubble').count(), 0);
      assert.match(await page.textContent('.store-state'), /id /);
      await page.click('.receiver-state');
      await page.fill('.trace-cursor', '5');
      assert.equal(await page.textContent('.mini-phone .bubble'), 'Hello from offline docs');
      await page.click('.trace-options [data-variant=timeline]');
      await page.locator('.timing-line').nth(3).click();
      assert.equal(await page.inputValue('.trace-cursor'), '3');
      await page.locator('.timing-line').last().click();
      await page.click('.trace-options [data-variant=details]');
      assert.match(await page.locator('.inspect-raw code').textContent(), /Hello from offline docs/);
      await page.locator('.glossary button').first().click();
      assert((await page.locator('.field-focus').count()) > 0);
      await go('ru/trace/call');
      await page.evaluate(() =>
        window.scrollTo(0, Math.min(120, document.scrollingElement.scrollHeight - innerHeight))
      );
      const measureTabs = () =>
        page.evaluate(() => {
          const tabs = document.querySelector('.trace-options .variants');
          return {
            position: Math.round(tabs.getBoundingClientRect().top),
            height: document.scrollingElement.scrollHeight,
            scrollY: window.scrollY,
            overflow: tabs.scrollWidth - tabs.clientWidth,
          };
        });
      const before = await measureTabs();
      assert.equal(before.overflow, 0, 'The view switcher fits without a scrollbar');
      for (const name of ['details', 'timeline', 'live']) {
        await page.click('.trace-options [data-variant=' + name + ']');
        assert.deepEqual(await measureTabs(), before, 'View switch moved the page at ' + w);
        assert.equal(await page.locator('.diagram-view:not([inert])').count(), 1);
      }
      const steps = await page.locator('.transfer').count();
      await page.click('.trace-field [data-variant=relay]');
      assert.equal(await page.locator('.transfer').count(), steps + 1);
      await page.click('.trace-field [data-variant=direct]');
      assert.equal(await page.locator('.transfer').count(), steps);
      await go('ru/trace/search');
      await page.evaluate(() => document.fonts.ready);
      const layout = () =>
        page.evaluate(() =>
          ['.search-stage .query-word', '.search-stage .hit-count', '.playback', '.trace-info'].map(
            (selector) => Math.round(document.querySelector(selector).getBoundingClientRect().top + scrollY)
          )
        );
      const coordinates = await layout();
      for (let i = 1; i <= 5; i++) {
        await page.fill('.trace-cursor', String(i));
        assert.deepEqual(await layout(), coordinates, 'Search diagram moved on step ' + i + ' at ' + w);
      }
      await go('en/api/sendMessage');
      await shot('api');
      await page.fill('.json-input textarea', '{');
      await page.click('.run-bar .run');
      assert.equal(await page.textContent('.http-status'), '400');
      await page.locator('.json-alert').waitFor();
      assert.equal(await page.getAttribute('.json-input textarea', 'aria-invalid'), 'true');
      await page.fill('.json-input textarea', '{"text":""}');
      await page.click('.run-bar .run');
      assert.match(await page.textContent('.api-output code'), /8,000/);
      const value = { text: "Aurora at the pier <b>it's time</b>", client: 'docs-example' };
      await page.fill('.json-input textarea', JSON.stringify(value));
      await page.click('.op-intro .hash');
      assert.equal(await page.locator('.json-input textarea').inputValue(), JSON.stringify(value));
      await page.click('.run-bar .run');
      const response = async () => JSON.parse(await page.textContent('.api-output code'));
      const sent = await response();
      assert.equal(sent.text, value.text);
      assert.equal(await page.locator('.api-output b').count(), 0);
      await page.click('.run-bar .run');
      assert.deepEqual(await response(), sent);
      for (const [key, term] of [
        ['curl', '--data-raw'],
        ['js', 'await fetch'],
        ['go', 'http.NewRequest'],
      ]) {
        await page.click('.console [data-variant=' + key + ']');
        await page.locator('.console > .code-head .copy').click();
        assert((await page.evaluate(() => window.copied)).includes(term));
      }
      await page.click('.follow');
      await page.locator('a.hash[href="#en/api/listMessages"]').waitFor();
      await page.click('.run-bar .run');
      assert.equal((await response()).messages.filter((m) => m.text === value.text).length, 1);
      await go('en/api/search');
      await page.fill('.json-input textarea', '{"query":"aurora","kind":"message"}');
      await page.click('.run-bar .run');
      assert.equal((await response()).results[0].id, sent.id);
      await go('en/trace/search');
      await page.fill('.trial', 'aurora');
      await page.click('.trial-submit');
      assert.match(await page.locator('.search-stage .sim-device.pink').textContent(), /Aurora/);
      await page.click('.trace-options [data-variant=details]');
      assert.match(await page.locator('.inspect-raw code').textContent(), /Aurora/);
      await go('en/api/sendMessage');
      await page.click('.parameters summary');
      await page.fill('.arg-value[aria-label=space]', '99');
      await page.click('.run-bar .run');
      assert.equal(await page.textContent('.http-status'), '403');
      await page.click('.restore');
      assert.equal(await page.textContent('.http-status'), '200 OK');
      if (w < 861) await page.click('.api-select');
      await page.fill('.api-filter input', 'github');
      await page.locator('.endpoint-links a[data-operation=githubHook]').click();
      await page.locator('.op-intro a.hash[href="#en/api/githubHook"]').waitFor();
      assert.equal(await page.locator('.run-bar .run').count(), 0);
      assert.equal(await page.locator('.json-input:visible').count(), 0);
      if (w !== 390) {
        for (const operation of allOps) {
          await go((w === 1440 ? 'en' : 'ru') + '/api/' + operation.operationId);
          assert.equal(await page.locator('.run-bar .run').count(), operation['x-interactive'] ? 1 : 0);
          assert.equal(await page.textContent('.http-status'), '200 OK', operation.operationId);
          assert.equal(await page.locator('.api-code code').count(), 1);
          assert.equal(
            await page.locator('.op-notes .file-link').getAttribute('href'),
            'https://github.com/pstpn/corona-ecosystem/blob/main/' + operation['x-source']
          );
        }
      }
      assert.deepEqual(errors, []);
      console.log(w, 'Guide chapters, local search, language, diagrams and links passed');
      await page.close();
    }
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      const done = once(server, 'exit');
      server.kill('SIGTERM');
      await done;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
