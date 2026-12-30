// The component catalog opens from disk, even without the application server.
const { chromium, webkit, firefox } = require('playwright');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');

async function check(engine) {
  const browser = await engine.launch(
    engine === chromium ? { channel: process.env.CHROME_CHANNEL || undefined, args: ['--mute-audio'] } : {}
  );
  try {
    const p = await browser.newPage({ locale: 'ru', viewport: { width: 1376, height: 900 } });
    const issues = [];
    p.setDefaultTimeout(7500);
    p.on('pageerror', (error) => issues.push(error.message));
    p.on('console', (message) => {
      if (message.type() === 'error') issues.push(message.text().slice(0, 200));
    });
    await p.route(/^https?:/, (request) => {
      issues.push('External request');
      return request.abort();
    });
    const shot = async (label) => {
      if (process.env.QA)
        await p.screenshot({
          path: path.join(process.env.QA, engine.name() + '-' + label + '.png'),
          fullPage: true,
        });
    };
    await p.goto(pathToFileURL(path.resolve('kit/index.html')).href);
    await p.evaluate(() => document.fonts.ready);
    if (issues.length) assert.fail(JSON.stringify(issues));
    const nav = async (id) => {
      await p.click('nav a[href="#' + id + '"]');
      await p.locator('#' + id + ':visible').waitFor();
    };
    await p.waitForFunction(
      () =>
        document.querySelectorAll('.ballot-layer img').length === 2 &&
        [...document.querySelectorAll('.ballot-layer img')].every((i) => i.naturalWidth > 0)
    );
    await shot('compare');
    const divider = p.locator('#wipe input');
    await divider.focus();
    await p.keyboard.press('ArrowRight');
    assert.equal(await divider.inputValue(), '63');
    await p.click('[data-pick="1"]');
    await p.click('#reveal');
    await p.click('#reveal');
    await p
      .locator('#messages')
      .getByText(/Итоги выбора/)
      .waitFor();
    await p.fill('#compose input', 'В четверг у озера');
    await p.click('#compose button');
    await p.getByText('В четверг у озера', { exact: true }).waitFor();
    await nav('drive');
    await p.click('[data-kind=photo]');
    await p.fill('#query', 'moon');
    assert.equal(await p.locator('#library button').count(), 1);
    await p.click('#library button');
    await p.waitForSelector('dialog[open]');
    await p.keyboard.press('Escape');
    await p.waitForSelector('dialog[open]', { state: 'detached' });
    assert.deepEqual(issues, [], 'the standalone catalog closes without workspace scripts');
    assert.equal(await p.inputValue('#query'), 'moon');
    await p.fill('#query', 'missing');
    await p.click('#clear');
    assert.equal(await p.locator('#library button').count(), 3);
    await nav('watch');
    await p.click('[data-film=timer]');
    await p.click('#leader [data-watch=count]');
    await p.waitForFunction(() =>
      /^[1-3]$/.test(document.querySelector('#viewer .timer-digits').textContent)
    );
    await p.click('#leader [data-watch=count]');
    await p.waitForFunction(() => document.querySelector('#viewer .timer-digits').textContent === '00:00');
    await p.click('[data-film=waves]');
    await p.click('#play');
    await p.locator('#play[data-playing] .playback-glyph').waitFor();
    assert.equal(await p.locator('#play').getAttribute('aria-label'), 'Пауза');
    assert.equal(
      await p
        .locator('#play .playback-glyph')
        .evaluate((el) => parseFloat(getComputedStyle(el, '::before').transitionDuration) * 1000),
      240
    );
    await p.waitForFunction(() => Number(document.querySelector('#seek').value) > 0.1);
    await p.click('#catch');
    await p.locator('#seek').focus();
    await p.keyboard.press('End');
    await p.waitForFunction(
      () => document.querySelector('#guest-time').value !== document.querySelector('#host-time').value
    );
    await p.click('#catch');
    assert.equal(await p.locator('#host-time').textContent(), await p.locator('#guest-time').textContent());
    await p.click('[data-film=eclipse]');
    assert.equal(await p.locator('#play[data-playing]').count(), 0);
    if (process.env.TEST_ECLIPSE) {
      await p.waitForFunction(
        () =>
          [...document.querySelectorAll('.screen video')].filter(
            (v) => v.videoWidth === 768 && v.duration === 14
          ).length === 2
      );
      await p.click('#play');
      await p.waitForFunction(() => document.querySelector('#viewer video').currentTime > 0.4);
      assert.equal(await p.locator('#play[data-playing]').count(), 1);
      await p.click('#play');
      assert.equal(await p.locator('#play[data-playing]').count(), 0);
    }
    await nav('controls');
    await p.click('[data-tone=jade]');
    await p.click('#save');
    await p.click('#undo');
    await p.click('#show-detail');
    assert(await p.locator('#detail').isVisible());
    await nav('motion');
    await p.click('[data-voice=self]');
    await p.click('#reduce');
    assert.equal(await p.locator('#reduce').getAttribute('aria-pressed'), 'true');
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await nav('tokens');
    assert.equal(await p.locator('#palette button').count(), 17);
    for (const [width, height] of [
      [1376, 900],
      [768, 980],
      [393, 852],
      [320, 640],
      [852, 393],
    ]) {
      await p.setViewportSize({ width, height });
      for (const section of ['compare', 'watch', 'spaces', 'chat', 'drive', 'controls', 'motion', 'tokens']) {
        await nav(section);
        const bounds = await p.evaluate(() => ({
          page: document.documentElement.scrollWidth,
          inner: innerWidth,
          controls: [...document.querySelectorAll('main button')]
            .filter(
              (e) =>
                e.clientHeight > 0 &&
                (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1)
            )
            .map((e) => e.textContent),
        }));
        assert(
          bounds.page <= bounds.inner + 1 && bounds.controls.length === 0,
          section + ' at ' + width + ' ' + JSON.stringify(bounds)
        );
        if ([1376, 393].includes(width)) await shot(section + '-' + width);
      }
    }
    assert.deepEqual(issues, []);
    console.log(
      engine.name(),
      '8 offline views, 5 sizes, photo comparison, local clock, motion, file search and keyboard passed'
    );
  } finally {
    await browser.close();
  }
}
check({ chromium, webkit, firefox }[process.env.BROWSER || 'chromium']).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
