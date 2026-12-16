// Render the static fallback and link card from the same WebGL program as the site.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const source = (file) => path.resolve(__dirname, '..', file);
const read = (file) => fs.readFileSync(source(file), 'utf8');

(async () => {
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--enable-unsafe-swiftshader', '--mute-audio'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await page.context().setOffline(true);
    const font = fs.readFileSync(source('manual/fonts/onest-latin.woff2')).toString('base64');
    const mark = read('web/assets/mark.svg');
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
   @font-face{font-family:Onest;src:url(data:font/woff2;base64,${font});font-weight:100 900}
   *{box-sizing:border-box;margin:0}body{overflow:hidden;background:#09090e;color:#f8f7fb;padding:56px 66px;font:450 26px/1.36 Onest,sans-serif}
   p{color:#c0bfc9;letter-spacing:-.02em;}
   header{display:flex;align-items:center;font-size:36px;font-weight:595;letter-spacing:-.035em;gap:12px}
   svg{width:47px;height:47px}h1{font-size:76px;letter-spacing:-.05em;line-height:1.04;font-weight:505;margin:105px 0 26px}
   figure{width:1140px;height:800px;position:absolute;inset:0 auto auto 0}
   canvas{width:100%;height:100%;mix-blend-mode:screen;mask-image:radial-gradient(ellipse,black 54%,transparent 73%)}
   footer{position:absolute;bottom:47px;left:66px;color:#a8aabc;font-size:20px}
   </style><header>${mark}Corona</header><h1>Group chat<br>on your server.</h1>
   <p>Messages, files, events and calls.</p><footer>Free and open source · Apache-2.0</footer>
   <figure><canvas></canvas></figure>`);
    await page.addScriptTag({ path: source('web/src/light.js') });
    const data = await page.evaluate(async () => {
      await document.fonts.ready;
      const host = document.querySelector('figure'),
        canvas = host.firstElementChild;
      const draw = window.makeLight(canvas, host, { poster: true });
      if (!draw) throw Error('WebGL 2 is required for generating artwork');
      const color = [3.5, 4.2, 5.55, 1.2, 0.9, 0.4];
      draw(0.69, 0, 0, 0, 0, color);
      const image = canvas.toDataURL('image/webp', 0.94);
      host.style.cssText = 'width:684px;height:480px';
      draw(0.69, 0, 0, 0, 0, color);
      const compact = canvas.toDataURL('image/webp', 0.9);
      host.style.cssText = 'width:576px;height:465px;left:602px;top:77px';
      draw(1.15, 0, 0, 0, 0, color);
      return { pearl: image, 'pearl-small': compact };
    });
    for (const [label, image] of Object.entries(data)) {
      if (!image.startsWith('data:image/webp;')) throw Error('WebP export failed');
      fs.writeFileSync(source('site/' + label + '.webp'), Buffer.from(image.split(',')[1], 'base64'));
    }
    await page.screenshot({ path: source('site/share.jpg'), quality: 95 });
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
