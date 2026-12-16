// Static language routes are only emitted for the public website. Each
// release still includes a single, self-contained bilingual HTML guide.
import assert from 'node:assert/strict';

const origin = 'https://ecorona.space';
const languages = ['en', 'ru'];
const home = {
  en: {
    title: 'Corona — Self-hosted group chat with files and video calls',
    description:
      'Run an open-source chat for your group. Share files, plan events and make video calls. Try the demo or download Corona for Mac, Windows or Linux.',
    alt: 'The Pearl ring and Corona’s open-source group chat',
  },
  ru: {
    title: 'Corona — групповой чат и видеозвонки на своём сервере',
    description:
      'Запустите бесплатный чат для своей группы. Делитесь файлами, планируйте встречи и созванивайтесь. Попробуйте демо или скачайте Corona для Mac, Windows и Linux.',
    alt: 'Световое кольцо Corona. Групповой чат с открытым исходным кодом',
  },
};
const manual = {
  en: {
    title: 'Corona documentation — installation, calls and HTTP API',
    description:
      'Join a group, install the server and configure HTTPS or TURN. Explore the architecture, trace a call and try API requests with local examples.',
    alt: home.en.alt,
  },
  ru: {
    title: 'Документация Corona — установка, звонки и HTTP API',
    description:
      'Как войти в группу, установить сервер и настроить HTTPS и TURN. Изучите устройство Corona, проследите путь звонка и попробуйте запросы к API на примерах.',
    alt: home.ru.alt,
  },
};
function locales(section, copy) {
  return Object.fromEntries(
    languages.map((lang) => {
      const route = (lang === 'en' ? '/' : '/ru/') + section;
      return [
        lang,
        { ...copy[lang], lang, path: route, url: origin + route, locale: lang === 'ru' ? 'ru_RU' : 'en_US' },
      ];
    })
  );
}
const pages = locales('', home),
  guides = locales('docs/', manual);
const json = (value) => JSON.stringify(value).replaceAll('<', '\\u003c');
const attribute = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const other = (lang) => (lang === 'en' ? 'ru' : 'en');

function meta(all, lang, version, repo) {
  const { url, title, description, locale, alt } = all[lang];
  const site = {
    '@type': 'WebSite',
    '@id': origin + '/#website',
    name: 'Corona',
    url: origin + '/',
    inLanguage: languages,
  };
  const page = {
    '@type': 'WebPage',
    '@id': url + '#page',
    name: title,
    url,
    description,
    inLanguage: lang,
    isPartOf: { '@id': site['@id'] },
  };
  const graph = [site, page];
  if (all === pages) {
    const app = {
      '@type': 'SoftwareApplication',
      '@id': origin + '/#software',
      name: 'Corona',
      url: origin + '/',
      softwareVersion: version,
      applicationCategory: 'CommunicationApplication',
      operatingSystem: 'macOS, Windows, Linux',
      downloadUrl: repo + '/releases/tag/v' + version,
      license: repo + '/blob/main/LICENSE',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    };
    page.mainEntity = { '@id': app['@id'] };
    graph.push(app);
  } else {
    page.mainEntity = { '@type': 'TechArticle', headline: title, description, inLanguage: lang, url };
  }
  return `<title>${attribute(title)}</title>
<meta name="description" content="${attribute(description)}">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="en" href="${all.en.url}">
<link rel="alternate" hreflang="ru" href="${all.ru.url}">
<link rel="alternate" hreflang="x-default" href="${all.en.url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Corona">
<meta property="og:title" content="${attribute(title)}">
<meta property="og:description" content="${attribute(description)}">
<meta property="og:locale" content="${locale}">
<meta property="og:locale:alternate" content="${all[other(lang)].locale}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${origin}/share.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${attribute(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${attribute(title)}">
<meta name="twitter:description" content="${attribute(description)}">
<meta name="twitter:image" content="${origin}/share.jpg">
<meta name="twitter:image:alt" content="${attribute(alt)}">
<script id="page-graph" type="application/ld+json">${json({ '@context': 'https://schema.org', '@graph': graph })}</script>`;
}

function landing(shell, lang, version, repo) {
  const ru = lang === 'ru';
  const header = `${meta(pages, lang, version, repo)}
<script id="editions" type="application/json">${json(pages)}</script>
<link rel="preload" href="/media/pearl.webp" media="(width > 640px)" as="image" type="image/webp" fetchpriority="high">
<link rel="preload" href="/media/pearl-small.webp" media="(width <= 640px)" as="image" type="image/webp" fetchpriority="high">
${ru ? '<link rel="preload" href="/media/onest-cyrillic.woff2" as="font" type="font/woff2" crossorigin>' : ''}`;
  let html = shell
    .replace(/<link rel="canonical"[^>]+>\n/, '')
    .replace(/<title>[^<]+<\/title>[\s\S]*?<meta name="twitter:card"[^>]+>/, () => header)
    .replace('<html lang="en"', `<html lang="${lang}" data-edition="${lang}"`)
    .replaceAll('href="docs/index.html#en/', `href="${pages[lang].path}docs/#${lang}/`)
    .replace('href="ru/"', 'href="/ru/"');
  assert(html.includes('id="editions"'));
  if (!ru) return html;
  // Only leaf nodes carry data-ru. Keep their English text for in-place
  // language changes, including while a visitor is using the demo.
  const declared = html.match(/\sdata-ru="/g).length;
  let localized = 0;
  html = html.replace(/ data-ru="([^"]*)"([^<>]*)>([^<>]*)<\//g, (_, r, rest, en) => {
    localized++;
    return ' data-en="' + en.replaceAll('"', '&quot;') + '" data-ru="' + r + '"' + rest + '>' + r + '</';
  });
  assert.equal(localized, declared, 'Translate every landing page label');
  return html
    .replace(
      'href="/ru/" lang="ru" hreflang="ru" aria-label="RU · Русский"',
      'href="/" lang="en" hreflang="en" aria-label="EN · English"'
    )
    .replace('<span>RU</span>', '<span>EN</span>')
    .replaceAll('aria-label="Navigation"', 'aria-label="Навигация"')
    .replace('aria-label="Menu"', 'aria-label="Меню"')
    .replace(
      'aria-label="Hold and drag to twist the ribbons"',
      'aria-label="Нажмите и потяните, чтобы закрутить ленты"'
    )
    .replace('aria-label="Hold to send a pulse"', 'aria-label="Удерживайте, чтобы отправить импульс"')
    .replace('placeholder="Search Afterglow"', 'placeholder="Поиск в Afterglow"')
    .replace('href="#tour/en/calls"', 'href="#tour/ru/calls"');
}

// Serve just one edition of the guide over HTTP. Preserve existing links
// such as /docs/index.html#ru/host as well as diagram and API subviews.
function guidePage(source, lang, version, repo) {
  const ru = lang === 'ru';
  const next = guides[other(lang)];
  assert(
    source.includes('document.documentElement.dataset.edition'),
    'Rebuild the server for localized guides.'
  );
  let page = source
    .replace('<html lang="en">', '<html lang="' + lang + '" data-edition="' + lang + '">')
    .replace(/<meta name="description"[^>]+>\n<title>[^<]+<\/title>/, () => meta(guides, lang, version, repo))
    .replace(/<nav lang="(en|ru)"(?: hidden)?>([\s\S]*?)<\/nav>/g, (_, locale, links) =>
      locale === lang ? `<nav lang="${lang}">${links}</nav>` : ''
    )
    .replace(
      /<article data-slug="([\w-]+)" data-file="([\w-]+)" lang="(en|ru)" hidden>([\s\S]*?)<\/article>/g,
      (_, slug, file, locale, body) => {
        if (locale !== lang) return '';
        const visibility = slug === 'start' ? '' : ' hidden';
        return `<article id="${lang}/${slug}" data-slug="${slug}" data-file="${file}" lang="${lang}"${visibility}>${body}</article>`;
      }
    )
    .replaceAll(/href="(?:\.\.\/)+manual\/openapi.json"/g, 'href="/openapi.json"')
    .replaceAll('href="#en/', 'href="#' + lang + '/')
    .replace(
      'href="#ru/start">Русский</a>',
      `href="${next.path}" hreflang="${next.lang}" lang="${next.lang}">${ru ? 'English' : 'Русский'}</a>`
    )
    .replaceAll('https://ecorona.space/#tour/ru/', origin + '/ru/#tour/ru/')
    .replace(
      'article[hidden]{display:block!important}',
      'article[hidden]{display:block!important}article{scroll-margin-top:90px}article+article{margin-top:57px;border-top:1px solid var(--line);padding-top:38px}article pre{max-width:100%;overflow:auto;line-height:1.55}article img{max-width:100%;height:auto}article h2{margin-top:34px}#theme,.search-wrap,.reading-actions,.modes,#contents,footer{display:none!important}.mast{display:flex;align-items:center;justify-content:space-between;min-height:60px}.mast #language{margin-left:auto}'
    );
  assert(page.includes('hreflang="' + next.lang + '" lang="' + next.lang + '"'));
  assert(page.includes('data-file="start" lang="' + lang + '"><h1>'));
  assert(!page.includes('data-file="start" lang="' + next.lang + '"'));
  if (ru)
    page = page
      .replace('>Skip to content<', '>К содержанию<')
      .replace('>Guide<', '>Руководство<')
      .replace('>Trace<', '>Схемы<')
      .replace('>Contents<', '>Разделы<')
      .replace('aria-label="Theme"', 'aria-label="Сменить тему"')
      .replaceAll('Search guide', 'Найти в справке')
      .replace('aria-label="Search results"', 'aria-label="Результаты поиска"');
  return page;
}

export function webPages(source, guide, version, repo) {
  // Translate only static markup. Reuse the same executable script for both editions.
  const bodyEnd = source.lastIndexOf('<script>');
  assert(bodyEnd > 0);
  const shell = source.slice(0, bodyEnd),
    script = source.slice(bodyEnd);
  const output = {};
  for (const lang of languages) {
    const relative = pages[lang].path.slice(1);
    output[relative + 'index.html'] = landing(shell, lang, version, repo) + script;
    output[relative + 'docs/index.html'] = guidePage(guide, lang, version, repo);
  }
  const urls = [...Object.values(pages), ...Object.values(guides)];
  output['sitemap.xml'] = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((entry) => '  <url><loc>' + entry.url + '</loc></url>').join('\n')}
</urlset>
`;
  output['robots.txt'] = 'User-agent: *\nAllow: /\n\nSitemap: ' + origin + '/sitemap.xml\n';
  return output;
}
