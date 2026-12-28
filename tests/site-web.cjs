// Intercept every request, including the public hostname. Exercise the
// output of the Pages build without starting a server or using the network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const host = 'https://ecorona.space';
const routes = ['/', '/ru/', '/docs/', '/ru/docs/'];
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'corona-pages-'));
const read = (name) => fs.readFileSync(path.join(output, name), 'utf8');

async function run() {
  execFileSync(process.execPath, ['scripts/site.mjs', output, '--web']);
  assert.match(read('robots.txt'), /^Sitemap: https:\/\/ecorona\.space\/sitemap\.xml$/m);
  const locations = [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locations.sort(), routes.map((r) => host + r).sort());
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--disable-webgl', '--mute-audio'],
  });
  const errors = [];
  try {
    const context = await browser.newContext({
      locale: 'ru',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const name = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
      const file = path.join(output, name);
      if (url.origin !== host || !file.startsWith(output + path.sep) || !fs.existsSync(file)) {
        errors.push(url.pathname);
        return route.abort();
      }
      return route.fulfill({ path: file });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on('pageerror', (err) => errors.push(err.message));
    for (const route of routes) {
      const isGuide = route.includes('docs/');
      const lang = route.startsWith('/ru/') ? 'ru' : 'en';
      const section = isGuide ? 'docs/' : '';
      const original = read(route + 'index.html');
      assert(original.includes('<html lang="' + lang + '"'));
      assert(!original.includes('noindex'));
      assert(original.includes('<link rel="canonical" href="' + host + route + '">'));
      assert(
        original.includes('<link rel="alternate" hreflang="ru" href="' + host + '/ru/' + section + '">')
      );
      assert(original.includes('<link rel="alternate" hreflang="en" href="' + host + '/' + section + '">'));
      const graph = JSON.parse(original.match(/<script id="page-graph"[^>]+>(.*?)<\/script>/)[1])['@graph'];
      const entry = graph.find((item) => item['@type'] === 'WebPage');
      assert.equal(entry.url, host + route);
      assert.equal(entry.inLanguage, lang);
      assert.equal(/[А-Яа-я]/.test(entry.description), lang === 'ru');
      await page.goto(host + route);
      assert.equal(await page.title(), entry.name);
      assert.equal(await page.locator('link[rel=canonical]').count(), 1);
      assert.equal(await page.getAttribute('html', 'lang'), lang);
      assert.equal(await page.locator('h1:visible').count(), 1);
      if (isGuide) {
        const articles = page.locator('article[lang="' + lang + '"]');
        assert.equal(await articles.count(), 21);
        for (const slug of await articles.evaluateAll((nodes) => nodes.map((n) => n.dataset.slug))) {
          await page.goto(host + route + '#' + lang + '/' + slug);
          await page.waitForSelector('article[data-slug="' + slug + '"]:visible');
          assert.equal(await page.locator('h1:visible').count(), 1);
          const intro = page.locator('article:visible .chapter-lead');
          const stacked = await intro.evaluate((lead) => {
            const blocks = Array.from(lead.children).filter((el) => el.matches('h1, p, .interactive-link'));
            const boxes = blocks.map((el) => el.getBoundingClientRect()).filter((box) => box.height);
            return boxes.every((box, i) => !i || box.top >= boxes[i - 1].bottom - 0.5);
          });
          assert(stacked, 'Overlapping chapter introduction in ' + lang + '/' + slug);
        }
        await page.fill('#query', lang === 'ru' ? 'звонки' : 'calls');
        await page.waitForSelector('#results [role="option"]');
        await page.keyboard.press('Escape');
        await page.goto(host + route + '#' + lang + '/uninstall/compose');
        const removal = page.locator('article[data-slug=uninstall]:visible section[data-jump=compose]');
        await removal.waitFor();
        assert((await removal.textContent()).includes('docker compose down'));
        await page.goto(host + route + '#' + lang + '/linux/certificate');
        const ip = page.locator('article[data-slug=linux]:visible section[data-jump=certificate]');
        await ip.waitFor();
        assert((await ip.textContent()).includes('profile shortlived'));
        assert((await ip.textContent()).includes('reverse_proxy 127.0.0.1:7474'));
        await page.goto(host + route + '#' + lang + '/host/systemd');
        await page.waitForSelector('article[data-slug=host]:visible a[href="#' + lang + '/linux"]');
        for (const part of ['trace/message', 'api/sendMessage']) {
          await page.goto(host + route + '#' + lang + '/' + part);
          await page.waitForSelector('#interactive:visible');
        }
        await page.goto(host + route + '#' + lang + '/install/mobile');
        await page.waitForSelector('article[data-slug=install]:visible');
        await page.click('#language');
        await page.waitForSelector('article[data-slug=install]:visible');
        assert.equal(new URL(page.url()).pathname, lang === 'ru' ? '/docs/' : '/ru/docs/');
      } else {
        for (const title of await page.locator('main h1, main h2').allTextContents()) {
          assert.doesNotMatch(title.trim(), /\.$/, 'Landing headings have no trailing period');
        }
        const cue =
          lang === 'ru' ? 'Нажмите и потяните, чтобы закрутить ленты' : 'Hold and drag to twist the ribbons';
        assert(original.includes('aria-label="' + cue + '"'));
        assert.equal(await page.getAttribute('.sunrise', 'aria-label'), cue);
        const app = graph.find((item) => item['@type'] === 'SoftwareApplication');
        assert.equal(app.offers.price, '0');
        assert.equal(await page.getAttribute('.release', 'href'), app.downloadUrl);
        assert.equal(await page.getAttribute('.legal a', 'href'), app.license);
        assert.equal(await page.getAttribute('#tour-doc', 'href'), route + 'docs/#' + lang + '/chat');
        await page.fill('#line', 'Keep the draft');
        await page.click('#lang');
        const other = lang === 'ru' ? '/' : '/ru/';
        assert.equal(await page.inputValue('#line'), 'Keep the draft');
        assert.equal(new URL(page.url()).pathname, other);
        assert.equal(await page.getAttribute('link[rel=canonical]', 'href'), host + other);
        assert.equal(await page.getAttribute('meta[property="og:url"]', 'content'), host + other);
      }
    }
    await page.goto(host + '/docs/index.html#ru/host');
    await page.waitForSelector('article[data-slug=host]:visible');
    assert.equal(page.url(), host + '/ru/docs/#ru/host');
    assert.deepEqual(errors, []);
    console.log('Static pages, both languages, downloads, alternate links, metadata and legacy URLs passed');
  } finally {
    await browser.close();
  }
}
run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(output, { recursive: true, force: true }));
