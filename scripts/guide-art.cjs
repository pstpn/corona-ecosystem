// Bake one frame of the Corona sculpture. Readers never need a WebGL context.
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || undefined,
    args: ['--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 760, height: 466 }, deviceScaleFactor: 1 });
    await page.context().setOffline(true);
    await page.setContent(
      '<style>body{margin:0}canvas{display:block;width:760px;height:466px}</style><canvas></canvas>'
    );
    await page.addScriptTag({ path: path.join(root, 'web/src/light.js') });
    const image = await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false }))
        throw Error('Use a browser with WebGL 2');
      const render = window.makeLight(canvas, canvas, { pixelRatio: 1, scale: 0.91 });
      render(0.63, -0.16, 0.11, 0, 0);
      return canvas.toDataURL('image/webp', 0.8);
    });
    if (!image.startsWith('data:image/webp;base64,')) throw Error('WebP unavailable');
    fs.writeFileSync(path.join(root, 'manual/corona.webp'), Buffer.from(image.split(',')[1], 'base64'));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
