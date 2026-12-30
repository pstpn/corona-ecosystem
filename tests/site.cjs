// Check the fully offline product tour and both language routes.
const { chromium, webkit, firefox } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const assert = require('node:assert/strict');
const engine = { chromium, webkit, firefox }[process.env.BROWSER || 'chromium'];
const url = pathToFileURL(path.resolve(process.env.SITE || 'dist/site', 'index.html')).href;
const sizes = process.env.SIZES ? process.env.SIZES.split(',').map(Number) : [1400, 920, 768, 390, 320];
(async () => {
  const browser = await engine.launch(
    engine === chromium
      ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--disable-webgl', '--mute-audio'] }
      : undefined
  );
  try {
    for (const w of sizes) {
      const page = await browser.newPage({
        viewport: { width: w, height: w < 600 ? 844 : 936 },
        locale: 'en-US',
        reducedMotion: 'reduce',
        hasTouch: w < 600,
      });
      const errors = [],
        traffic = [];
      page.on('pageerror', (e) => {
        errors.push(e.message);
        console.error(e.message.slice(0, 160));
      });
      page.on('request', (req) => {
        if (/^https?:/.test(req.url())) traffic.push(new URL(req.url()).host);
      });
      await page.context().setOffline(true);
      page.setDefaultTimeout(5800);
      await page.addInitScript(() => {
        window.touchedDevices = 0;
        window.compiledSearch = false;
        const Original = WebAssembly.Instance;
        WebAssembly.Instance = class extends Original {
          constructor(...args) {
            super(...args);
            window.compiledSearch ||= !!this.exports.find;
          }
        };
        if (navigator.mediaDevices)
          navigator.mediaDevices.getUserMedia = async () => {
            window.touchedDevices++;
            throw Error('Media access');
          };
        try {
          Object.defineProperty(navigator, 'clipboard', {
            value: {
              writeText: async (t) => {
                window.lastCopy = t;
              },
            },
          });
        } catch {}
      });
      const shot = async (label) => {
        if (process.env.QA)
          await page.screenshot({ path: path.join(process.env.QA, 'site-' + w + '-' + label + '.png') });
      };
      const visible = (selector) => page.locator(selector).waitFor({ state: 'visible' });
      const fit = async (where) => {
        const overflow = await page.evaluate(() => {
          const keys = [
            'html',
            '.hero-head',
            '.tour-frame',
            '#demo',
            '#thread',
            '.rsvps',
            '#line',
            '#tour-tabs',
            '.terminal',
            '.walk',
            '.file-actions',
            '.sheet-head',
            'dialog[open]',
            '.speakers',
            '.source-row',
            '.faq-switch',
            '.faq-panels',
            '.faq-index',
            '.answer-text',
            '.menu-inner',
            '.legal',
            '#install-tabs',
            '.finder',
            '#find-results',
            '#calls',
            '.signal',
            '#path-tabs',
          ];
          return keys
            .flatMap((k) => Array.from(document.querySelectorAll(k)))
            .filter((n) => n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 3)
            .map((n) => [n.id || n.className || n.tagName, n.scrollWidth, n.clientWidth]);
        });
        assert.deepEqual(overflow, [], where + ' (' + w + ') ' + JSON.stringify(overflow));
      };
      const tab = async (id) => {
        await page.click('#demo-' + id);
        await visible('#demo-' + id + '[aria-selected=true]');
      };
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      await visible('#line');
      assert.equal(await page.locator('.ambience').getAttribute('aria-pressed'), 'false');
      const cta = page.locator('.hero [data-download]');
      await cta.focus();
      await page.keyboard.down('Space');
      await page.waitForSelector('html[data-holding]');
      await page.keyboard.up('Space');
      await page.waitForSelector('html[data-holding]', { state: 'detached' });
      assert.equal(await page.locator('#downloads[open]').count(), 0);
      await page.keyboard.press('Enter');
      await page.waitForSelector('#downloads[open]');
      await page.keyboard.press('Escape');
      await fit('first paint');
      await shot('start');
      for (const l of ['en', 'ru']) {
        if (l === 'ru') await page.click('#lang');
        assert.equal(await page.getAttribute('html', 'lang'), l);
        await page.click('.hero [data-download]');
        await visible('#downloads[open]');
        await fit('downloads');
        const links = new Set();
        for (const id of ['darwin', 'linux', 'windows']) {
          await page.click('#binaries-' + id);
          const ext = id === 'linux' ? 'tar.gz' : 'zip';
          for (const arch of ['amd64', 'arm64']) {
            const file = 'corona-desktop-' + id + '-' + arch + '.' + ext;
            assert(await page.locator('#binaries a[href$="' + file + '"]').isVisible());
          }
          await page.click('#binaries .server-files summary');
          await fit('downloads ' + id);
          for (const arch of ['amd64', 'arm64']) {
            const file = 'corona-' + id + '-' + arch + '.zip';
            assert(await page.locator('#binaries a[href$="' + file + '"]').isVisible());
          }
          for (const path of await page
            .locator('.package')
            .evaluateAll((nodes) => nodes.map((a) => a.href))) {
            assert.match(
              path,
              /^https:\/\/github\.com\/pstpn\/corona-ecosystem\/releases\/download\/v\d+\.\d+\.\d+\/[^/]+\.(?:zip|tar\.gz)$/
            );
            links.add(path);
          }
        }
        assert.equal(links.size, 13);
        await page.click('#binaries-mobile');
        assert.match(await page.getAttribute('#binaries .package', 'href'), /\/corona-android\.apk$/);
        await fit('mobile downloads');
        await shot('download-' + l);
        await page.keyboard.press('Escape');
        await page.click('.hero a[href="#tour"]');
        await page.waitForURL(/#tour$/);
        await tab('chat');
        await fit('chat');
        await shot('chat-' + l);
        await page.click('.reaction');
        assert.equal(await page.locator('.reaction').first().getAttribute('aria-pressed'), 'true');
        const sample = 'Meet at Silverpine? <b>Тест</b>';
        await page.fill('#line', sample);
        await page.press('#line', 'Enter');
        assert.equal(await page.textContent('.post:last-child p'), sample);
        assert.equal(await page.locator('.post:last-child p b').count(), 0);
        await page.fill('#find-input', 'silverpine');
        await page.waitForFunction(() => window.compiledSearch);
        await visible('[data-hit="post-3"]');
        assert.equal(await page.textContent('[data-hit="post-3"] strong'), sample);
        assert.equal(await page.locator('[data-hit="post-3"] strong b').count(), 0);
        await page.press('#find-input', 'Enter');
        await page.waitForFunction(() => document.activeElement?.classList.contains('post'));
        await page.fill('#find-input', 'zzzzzzzzzzzzzzzz');
        await visible('#find-results .no-hits');
        await page.click('[data-word=tripod]');
        await visible('[data-hit="file-list"]');
        await page.click('[data-hit="file-list"]');
        await visible('#preview[open]');
        await page.keyboard.press('Escape');
        await page.click('[data-word=studio]');
        await page.click('[data-hit="event-1"]');
        await visible('#demo-events[aria-selected=true]');
        await page.fill('#find-input', '');
        await page.click('[data-hit="file-north"]');
        await visible('#preview[open]');
        await page.keyboard.press('Escape');
        await fit('group search');
        await tab('spaces');
        await fit('spaces');
        await shot('spaces-' + l);
        await page.click('[data-go="drive"]');
        await visible('#sort');
        await page.selectOption('#sort', 'name');
        await fit('drive');
        await shot('drive-' + l);
        await page.click('[data-file="north"]');
        await visible('#preview[open]');
        await fit('file');
        assert.equal(await page.getAttribute('#file-body [download]', 'download'), 'north-light.jpg');
        await page.click('#share-photo');
        await visible('.post:last-child [data-file="north"]');
        await tab('events');
        await fit('events');
        await shot('events-' + l);
        const response = '[data-walk="0"][data-response="1"]';
        await page.click(response);
        assert.equal(await page.getAttribute(response, 'aria-pressed'), 'true');
        const ics = decodeURIComponent(await page.locator('.walk [download]').first().getAttribute('href'));
        assert(
          ics.includes('BEGIN:VCALENDAR') && ics.includes('BEGIN:VEVENT') && ics.includes('END:VCALENDAR')
        );
        await page.locator('[data-go="calls"]').first().click();
        await visible('[data-preview-call]');
        await page.click('[data-preview-call]');
        await page.click('#speak');
        await page.click('#broadcast');
        await visible('.speaker[data-file="north"] img');
        assert.equal(await page.locator('.speaker img').count(), 2);
        assert.equal(await page.locator('.sample-faces .avatar').count(), 2);
        await page.locator('.speaker').last().click();
        await visible('#preview[open]');
        await page.keyboard.press('Escape');
        await fit('calls');
        await shot('call-' + l);
        assert.equal(await page.evaluate(() => window.touchedDevices), 0);
        await page.click('#hangup');
        await visible('[data-preview-call]');
        await tab('events');
        assert.equal(await page.getAttribute(response, 'aria-pressed'), 'true');
        await page.click('#restart');
        assert.equal(await page.locator('#thread article').count(), 3);
        await page.focus('#demo-chat');
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'demo-drive');
        assert((await page.getAttribute('#tour-doc', 'href')).endsWith('#' + l + '/drive'));
        assert.equal(await page.inputValue('#find-input'), '');
        await page.fill('#find-input', 'silverpine');
        await visible('#find-results .no-hits');
        await page.fill('#find-input', '');
        await page.click('#call-path-relay');
        await visible('.signal[data-route=relay]');
        assert.equal(await page.getAttribute('#call-path', 'aria-labelledby'), 'call-path-relay');
        assert.equal(await page.getAttribute('#call-path-relay', 'aria-selected'), 'true');
        assert.equal(
          await page.locator('#calls #path-caption,#calls .signal-hint,#calls [data-doc]').count(),
          0
        );
        await page.keyboard.press('ArrowLeft');
        await visible('.signal[data-route=direct]');
        assert.equal(await page.locator('#try-calls').getAttribute('href'), '#tour/' + l + '/calls');
        assert.equal(
          await page.locator('.site-foot [data-doc="structure/full"]').getAttribute('href'),
          'docs/index.html#' + l + '/structure/full'
        );
        await fit('call routes');
        assert.equal(await page.evaluate(() => window.touchedDevices), 0);
        await page.click('#instructions-mac');
        assert((await page.getAttribute('#method a', 'href')).endsWith('/corona-mac.zip'));
        assert.equal(await page.locator('#instructions .terminal').isVisible(), false);
        for (const mode of ['local', 'compose', 'service']) {
          await page.click('#instructions-' + mode);
          const command = await page.textContent('#command');
          if (mode === 'service') {
            assert.equal(
              command,
              'sudo ./deploy/install.sh &&\nsystemctl is-enabled corona.service &&\nsystemctl is-active corona.service &&\n/usr/local/bin/corona check'
            );
            const links = await page
              .locator('#install-note a')
              .evaluateAll((nodes) => nodes.map((a) => a.hash));
            assert.deepEqual(links, ['#' + l + '/linux', '#' + l + '/linux/private']);
          }
          if (mode === 'compose') assert(command.includes('docker compose up -d --build --wait'));
          if (mode === 'local') assert.equal(command, '.\\start.bat');
          await page.click('#copy-command');
          assert.equal(await page.evaluate(() => window.lastCopy), await page.textContent('#command'));
          await fit('install ' + mode);
        }
        await page.locator('#host').scrollIntoViewIfNeeded();
        await shot('install-' + l);
        const split = w >= 800;
        const topics = ['cost', 'privacy', 'network', 'mobile', 'integrations'];
        const hues = new Set();
        if (w < 1000) {
          await page.click('.menu');
          await visible('#contents[open]');
          await fit('navigation');
          await page.click('#chapters [href="#faq"]');
          await page.waitForSelector('#contents[open]', { state: 'detached' });
        } else await page.click('#nav [href="#faq"]');
        await page.waitForURL(/#faq$/);
        const heading = await page.locator('#questions-title').boundingBox();
        assert(heading.y >= 55 && heading.y < 240, 'Skip the fixed header when opening questions');
        for (const key of topics) {
          const label = page.locator(split ? '#topic-' + key : '.answers [data-topic="' + key + '"] summary');
          if (split || (await label.getAttribute('aria-expanded')) !== 'true') await label.click();
          const answer = page.locator('#answer-' + key);
          await answer.waitFor({ state: 'visible' });
          assert.equal(await label.getAttribute(split ? 'aria-selected' : 'aria-expanded'), 'true');
          assert.equal(await page.locator('.answer-text:visible').count(), 1);
          assert.equal(/[А-Яа-я]/.test(await answer.locator('h3').textContent()), l === 'ru');
          const tint = await label.locator('.topic-art').evaluate((n) => getComputedStyle(n).color);
          assert.equal(tint, await label.evaluate((n) => getComputedStyle(n).color));
          hues.add(tint);
          await fit('faq ' + key);
        }
        assert.equal(hues.size, topics.length);
        if (split) {
          await page.focus('#topic-integrations');
          await page.keyboard.press('ArrowDown');
          assert.equal(await page.evaluate(() => document.activeElement.id), 'topic-cost');
          await visible('#panel-cost');
          await page.keyboard.press('End');
          await visible('#panel-integrations');
        } else {
          await page.click('.answers [data-topic="integrations"] summary');
          assert.equal(await page.locator('.answers [open]').count(), 0);
        }
        await page.click('#get-corona');
        await page.waitForSelector('#downloads[open]');
        await page.keyboard.press('Escape');
        await page.click('.legal [href="#top"]');
        await page.waitForURL(/#top$/);
      }
      await page.goto(url + '#tour/ru/calls');
      await visible('[data-preview-call]');
      assert.equal(await page.getAttribute('html', 'lang'), 'ru');
      await page.goto(url + '#en/trace/call');
      await page.waitForURL(/docs\/index.html#en\/trace\/call$/);
      await visible('#interactive');
      assert.deepEqual(errors, []);
      assert.deepEqual(traffic, []);
      console.log(
        engine.name(),
        w,
        'English and Russian · offline tour, files, calendar, call controls, desktop and server packages, commands, docs'
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message.slice(0, 900));
  process.exitCode = 1;
});
