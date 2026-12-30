'use strict';
const one = (s, r = document) => r.querySelector(s),
  all = (s, r = document) => [...r.querySelectorAll(s)];
const side = one('aside'),
  input = one('#query'),
  output = one('#results'),
  menu = one('#contents'),
  large = one('#large');
const records = [],
  catalogs = new Map();
let language, activeArticle, engine;
async function openGuide() {
  // Compile off the main thread. A browser without either API can still
  // read the manual and use its plain text search.
  try {
    const bytes = Uint8Array.from(atob(one('#index').textContent), (s) => s.charCodeAt(0));
    const data = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    engine = await WebAssembly.compile(await new Response(data).arrayBuffer());
  } catch {
    engine = null;
  }
  window.onhashchange = display;
  display();
}
let stopTrace = () => {};
let lastGuide = 'start',
  lastTrace = 'trace/message',
  lastApi = 'api/sendMessage';
const spec = JSON.parse(one('#spec').textContent);
const operations = readOperations(spec);
function prefers(key, otherwise) {
  try {
    return localStorage.getItem('corona:' + key) || otherwise;
  } catch {
    return otherwise;
  }
}
function save(key, value) {
  try {
    localStorage.setItem('corona:' + key, value);
  } catch {}
}
const choose = (en, ru) => (language === 'ru' ? ru : en);
// Public editions have language-specific URLs. Downloads and self-hosted
// guides keep both languages in the same document.
const hostedEdition = document.documentElement.dataset.edition;
const guideTitle = document.title;
const preferred = hostedEdition || prefers('language', navigator.language.startsWith('ru') ? 'ru' : 'en');
function guideEditionURL(lang) {
  return hostedEdition ? (lang === 'ru' ? '/ru/docs/' : '/docs/') : '';
}
function alternateChapter(path) {
  const next = choose('ru', 'en');
  one('#language').href = guideEditionURL(next) + '#' + next + '/' + path;
}
function diagrams() {
  const dark = document.documentElement.classList.contains('dark');
  for (const img of all('article img[data-dark]')) {
    img.dataset.light ??= img.src;
    if (dark && !img.dataset.dark && img.dataset.palette) {
      // Only ASCII color codes change, so leave the original UTF-8 bytes intact.
      const palette = JSON.parse(img.dataset.palette);
      const prefix = 'data:image/svg+xml;base64,';
      const svg = atob(img.dataset.light.slice(prefix.length));
      img.dataset.dark = prefix + btoa(svg.replace(/#[a-fA-F0-9]{6}/g, (color) => palette[color]));
    }
    img.src = dark ? img.dataset.dark : img.dataset.light;
  }
}
document.documentElement.classList.toggle('dark', prefers('docs-theme', 'dark') === 'dark');
diagrams();
one('#theme').onclick = () => {
  save('docs-theme', document.documentElement.classList.toggle('dark') ? 'dark' : 'light');
  diagrams();
};
const symbols = {
  chat: 'M21 11a9 8.5 0 0 1-9 8.5 10 10 0 0 1-3.7-.7L3 21l1.5-5A8 8 0 0 1 3 11a9 8.5 0 0 1 18 0ZM8 10h8m-8 4h5',
  drive: 'M4 5h6l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM2 10h20',
  events:
    'M6 5h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3ZM7.5 3v4m9-4v4M3 10h18m-13 5h2m4 0h2',
  spaces: 'M12 5C5-1-2 13 5 19S20 10 12 5ZM12 19C19 25 26 11 19 5S4 14 12 19Z',
  account: 'M16 7.5a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',
  notifications: 'M5 10a7 7 0 0 1 14 0c0 5 2 6 2 7H3c0-1 2-2 2-7M10 20a2 2 0 0 0 4 0',
  relay:
    'M6 5a9.5 9.5 0 0 0 0 14m12 0a9.5 9.5 0 0 0 0-14M9 8a5.5 5.5 0 0 0 0 8m6 0a5.5 5.5 0 0 0 0-8m-2 4a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  index: 'M3 5q9-5 18 0v14q-9 5-18 0ZM3 5q9 5 18 0M3 12q9 5 18 0',
  start: 'M4 10l8-7 8 7v10h-6v-6h-4v6H4z',
  install: 'M12 3v12m-5-5 5 5 5-5M4 15v4h16v-4',
  uninstall: 'M4 4h16v16H4zM8 12h8',
  host: 'M4 4h16v6H4zM4 14h16v6H4zM7 7h1M7 17h1',
  linux: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  structure: 'm2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
  connect: 'M9 4v5m6-5v5M6 9h12v2a6 6 0 0 1-12 0zM12 17v4',
  calls: 'M5 3h4l2 5-3 2q2 5 6 6l2-3 5 2v4a2 2 0 0 1-2 2C10 20 4 14 3 5a2 2 0 0 1 2-2Z',
  data: 'M4 5h16v4H4zM6 9v11h12V9M10 13h4',
  search: 'M17 17l4 4M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5',
  flask: 'M8 3h8m-6 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3M7 15h10',
  external: 'M6 18 18 6M7 6H18V17',
  prompt: 'm4 6 6 6-6 6m9 0h7',
  close: 'm6 6 12 12M6 18 18 6',
  play: 'M7 4v16l13-8Z',
  pause: 'M7 4v16M17 4v16',
  reset: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  down: 'm6 9 6 6 6-6',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  edit: 'M16 5l3 3M5 16 17 4l3 3L8 19l-5 2z',
  download: 'M4 16v4h16v-4M12 3v12m-5-5 5 5 5-5',
  protocol: 'M8 7l-6 5 6 5M16 7l6 5-6 5M14 4l-4 16',
  checks: 'M4 12l4 4L20 4M3 5V3h8M3 15v6h18V11',
  release: 'M3 4h9l9 9-8 8-10-10zM9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  link: 'M8 15l8-8M13 5l1-1a4 4 0 1 1 6 6l-4 4M9 9l-5 5a4 4 0 0 0 6 6l1-1',
  print: 'M6 8V3h12v5M6 18H3V8h18v10h-3M6 14h12v7H6zM17 11h1',
  copy: 'M9 9h11v12H9zM5 15H3V3h11v2',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  back: 'M20 12H4m6-6-6 6 6 6',
  menu: 'M3 6h18M3 12h18M3 18h18',
};
function symbol(key) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('viewBox', '0 0 24 24');
  node.setAttribute('aria-hidden', 'true');
  node.classList.add('glyph');
  const path = document.createElementNS(node.namespaceURI, 'path');
  path.setAttribute('d', symbols[key]);
  node.append(path);
  return node;
}
const groups = {
  start: ['Start here', 'Знакомство'],
  spaces: ['In the app', 'В приложении'],
  host: ['Self-hosting', 'Свой сервер'],
  structure: ['Developers', 'Разработка'],
};
for (const nav of all('nav')) {
  for (const link of all('a', nav)) {
    const slug = link.dataset.target;
    link.prepend(symbol(slug));
    if (groups[slug]) link.before(tag('h2', '', groups[slug][nav.lang === 'ru' ? 1 : 0]));
  }
}
for (const a of all('article')) {
  const slug = a.dataset.slug;
  const title = one('h1', a).textContent;
  let block,
    index = 0;
  for (const node of [...a.children]) {
    if (!block || ['H1', 'H2', 'H3'].includes(node.tagName)) {
      block = document.createElement('section');
      block.dataset.legacy = 's' + index;
      block.dataset.jump = index === 0 ? 'overview' : sectionIds[slug][index - 1] || 's' + index;
      index++;
      a.insertBefore(block, node);
    }
    block.append(node);
  }
  for (const section of all('section', a)) {
    const heading = section.firstElementChild.textContent;
    const content = section.textContent.replace(/\s+/g, ' ').slice(0, 6000);
    records.push({
      lang: a.lang,
      slug,
      heading,
      title,
      section,
      content: (title + ' ' + heading + ' ' + content).replace(/[\n\r\t]/g, ' '),
    });
  }
  if (slug === 'checks') videoComparison(a);
  const lead = one('section', a);
  lead.classList.add('chapter-lead');
  if (slug !== 'structure') {
    const light = tag('div', 'halo');
    light.setAttribute('aria-hidden', 'true');
    lead.append(light);
  }
  for (const heading of all('h2,h3', a)) {
    const row = tag('div', 'heading-row');
    const key = slug + '/' + heading.parentElement.dataset.jump;
    heading.before(row);
    row.append(heading, headingActions(key, a.lang));
  }
  for (const pre of all('pre', a)) terminal(pre, a.lang, slug === 'start');
  if (slug === 'protocol') {
    const specLink = one('a[href$="openapi.json"]', a);
    specLink.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(one('#spec').textContent);
    specLink.download = 'corona-openapi.json';
  }
  const server =
    !hostedEdition &&
    /^https?:$/.test(location.protocol) &&
    !['ecorona.space', 'www.ecorona.space'].includes(location.hostname) &&
    /^\/docs\/?$/.test(location.pathname);
  const screens = {
    spaces: 'spaces',
    chat: 'chat',
    drive: 'drive',
    events: 'events',
    calls: 'calls',
    account: 'settings',
    search: 'search',
    connect: 'integrations',
  };
  const route = screens[slug];
  if (route && (server || ['spaces', 'chat', 'drive', 'events', 'calls'].includes(slug))) {
    const lang = a.lang;
    const base = hostedEdition ? (lang === 'ru' ? '/ru/' : '/') : 'https://ecorona.space/';
    const url = server ? '/' + route : base + '#tour/' + lang + '/' + route;
    const title = server
      ? lang === 'ru'
        ? 'Открыть в Corona'
        : 'Open in Corona'
      : lang === 'ru'
        ? 'Попробовать в демо'
        : 'Try in the tour';
    const cta = anchor(title, url, 'interactive-link app-link');
    cta.target = '_blank';
    cta.rel = 'noopener noreferrer';
    cta.append(symbol('external'));
    lead.append(cta);
  }
  const jumpTargets = {
    host: ['linux', 'Install a Linux service', 'Установить службу в Linux'],
    structure: ['trace/message', 'Trace a message', 'Путь сообщения'],
    index: ['trace/search', 'Run a search', 'Проверить поиск'],
    relay: ['trace/call', 'Trace a call', 'Схема звонка'],
    protocol: ['api/sendMessage', 'Try the API', 'Примеры API'],
  };
  if (jumpTargets[slug]) {
    const [url, en, ru] = jumpTargets[slug];
    const cta = anchor(a.lang === 'ru' ? ru : en, '#' + a.lang + '/' + url, 'interactive-link');
    cta.append(symbol('arrow'));
    if (slug === 'structure') one('p', lead).after(cta);
    else lead.append(cta);
  }
  for (const table of all('table', a)) {
    const label = one('h1,h2,h3', table.closest('section'));
    if (label) table.setAttribute('aria-label', label.textContent);
    table.tabIndex = 0;
  }
  for (const img of all('img', a)) {
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.onclick = () => {
      showDiagram(img);
    };
    img.onkeydown = (e) => {
      if (['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        img.click();
      }
    };
  }
}
one('#close-diagram').onclick = () => large.close();
large.onclick = (e) => {
  if (e.target === large) large.close();
};
function menuState(open) {
  side.classList.toggle('expanded', open);
  menu.setAttribute('aria-expanded', String(open));
}
let activeResult = -1,
  previousFocus;

// Paths select existing sections, so commands, search results and old links share one source.
const guidePaths = {
  install: [
    ['browser', 'Join in a browser', 'Войти через браузер', 'browser'],
    ['mobile', 'Phone or tablet', 'Телефон или планшет', 'mobile'],
    ['desktop', 'Corona Desktop', 'Corona Desktop', 'desktop'],
    ['mac', 'Mac host app', 'Сервер для Mac', 'mac'],
    ['portable', 'Run on this computer', 'Запустить на своём компьютере', 'portable'],
    ['verify', 'Check a download', 'Проверить скачанный файл', 'verify'],
    ['host', 'Host a group online', 'Разместить группу на сервере', '#host'],
  ],
  host: [
    ['domain', 'Linux with a domain', 'Linux с доменом', '#linux/overview/domain'],
    ['ip', 'Linux with a public IP', 'Linux без домена', '#linux/overview/ip'],
    ['compose', 'Docker Compose with Caddy', 'Docker Compose с Caddy', 'prepare compose first owner'],
    ['proxy', 'Docker behind my proxy', 'Docker со своим прокси', 'prepare proxy first owner'],
    ['private', 'Test over SSH', 'Проверить через SSH', 'private'],
    ['ssh', 'Keep a private SSH service running', 'Оставить доступ только по SSH', '#linux/overview/ssh'],
    ['upgrade', 'Update a Linux service', 'Обновить службу в Linux', '#linux/overview/upgrade'],
    ['usage', 'Check server usage', 'Посмотреть нагрузку на сервер', '#account/usage'],
    ['operations', 'Maintain a server', 'Обслуживание сервера', 'operations'],
  ],
  linux: [
    ['domain', 'Set up a domain', 'Настроить домен', 'connect download dns config systemd check https first'],
    [
      'ip',
      'Use a public IP only',
      'Использовать только IP',
      'connect download address config systemd check ip caddy certificate first',
    ],
    ['ssh', 'Private access over SSH', 'Доступ только по SSH', 'connect download private linger tunnel'],
    ['upgrade', 'Update an existing service', 'Обновить службу', 'connect download upgrade'],
    ['manage', 'Start, stop or restart', 'Запустить или остановить', 'manage'],
    ['trouble', 'Troubleshoot a connection', 'Проверить подключение', 'troubleshoot'],
  ],
  relay: [
    ['service', 'Linux service', 'Служба в Linux', 'relay systemd'],
    ['docker', 'Docker Compose', 'Docker Compose', 'relay compose'],
    ['external', 'External TURN server', 'Внешний сервер TURN', 'external'],
    ['quality', 'Check route and video quality', 'Маршрут и качество видео', 'routes budgets adapt'],
  ],
};

function showPath(article, jump, path) {
  const slug = article.dataset.slug;
  const options = guidePaths[slug];
  if (!options) return '';
  const manual = slug === 'linux' && ['domain-manual', 'ip-manual'].includes(path);
  const routeId = manual ? path.slice(0, -7) : path;
  const selected = options.find(([id, , , steps]) => id === routeId && !steps.startsWith('#'));
  const steps = selected?.[3].split(' ');
  if (manual) steps[steps.indexOf('systemd')] = 'manual';
  const focused = steps && (jump === 'overview' || steps.includes(jump));
  const picking = !jump;
  const lead = one('.chapter-lead', article);
  article.classList.toggle('guided', !!focused);
  article.classList.toggle('choosing', picking);
  if (slug === 'linux') {
    const env = one('[data-jump="config"] code.language-env', article);
    const address = focused && routeId === 'ip' ? '192.0.2.10' : 'chat.example.org';
    colorCode(env, 'CORONA_PUBLIC_URL=https://' + address, 'env');
  }
  if (slug === 'host') {
    const logs = one('[data-jump="first"] pre code', article);
    const compose =
      focused && routeId === 'proxy' ? 'docker compose -f compose.origin.yaml' : 'docker compose';
    colorCode(logs, logs.textContent.replace(/^docker compose(?: -f compose\.origin\.yaml)?/, compose));
  }
  let box = one('.guide-paths', article);
  if (!box) {
    box = tag('div', 'guide-paths');
    lead.after(box);
  }
  box.replaceChildren();
  box.classList.toggle('picking', picking);
  if (picking) {
    box.append(tag('h2', '', choose('What do you need?', 'Что вы хотите сделать?')));
    const list = tag('div', 'path-list');
    for (const [id, en, ru, route] of options) {
      const target = route.startsWith('#') ? route.slice(1) : slug + '/overview/' + id;
      const item = localLink(choose(en, ru), target);
      item.append(symbol('arrow'));
      list.append(item);
    }
    box.append(list, localLink(choose('Read the full chapter', 'Читать раздел целиком'), slug + '/overview'));
  } else {
    const back = localLink(choose('All options', 'Все варианты'), slug);
    back.prepend(symbol('back'));
    box.append(back);
    if (focused) box.append(tag('strong', '', choose(selected[1], selected[2])));
  }
  for (const section of all(':scope > section:not(.chapter-lead)', article)) {
    const key = section.dataset.jump;
    section.hidden = picking || (focused && !steps.includes(key));
    const h = one('h2,h3', section);
    const hash = one('.heading-tools .hash', section);
    hash.href = '#' + language + '/' + slug + '/' + key + (focused ? '/' + path : '');
    one('.method-switch', section)?.remove();
    if (slug === 'linux' && focused && !section.hidden && ['systemd', 'manual'].includes(key)) {
      const alternative = manual ? 'systemd/' + routeId : 'manual/' + routeId + '-manual';
      const label = manual
        ? choose('Use the installer instead', 'Использовать установщик')
        : choose('Install manually instead', 'Установить вручную');
      one('.heading-row', section).after(localLink(label, 'linux/' + alternative, 'method-switch'));
    }
    if (focused && steps.length > 1 && !section.hidden) h.dataset.step = steps.indexOf(key) + 1;
    else delete h.dataset.step;
  }
  return focused ? '/' + path : '';
}

function reset() {
  activeResult = -1;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  input.value = '';
  output.replaceChildren();
  output.hidden = true;
  for (const n of all('nav')) n.hidden = n.lang !== language;
  menuState(false);
}
function display() {
  const [l, original, section, subview] = location.hash.slice(1).split('/');
  if (hostedEdition && (l === 'ru' || l === 'en') && l !== hostedEdition) {
    location.replace(guideEditionURL(l) + location.hash);
    return;
  }
  const oldSections = {
    structure: ['overview', 'message', 'disk', 'memory', 'media', 'capacity'],
    host: ['overview', 'compose', 'proxy', 'systemd', 'systemd', 'operations'],
    calls: ['overview', 'controls', 'screen', 'quality', 'adapt', 'relay', 'external'],
    search: ['overview', 'matches', 'guide', 'index', 'routing', 'phrases', 'limits'],
  };
  const renamed = {
    host: { binary: 'prepare' },
    checks: { linux: 'reproduce', tests: 'reproduce', scenarios: 'reproduce' },
  };
  const jump =
    oldSections[original]?.[/^s(\d+)$/.exec(section)?.[1]] ||
    (Object.hasOwn(renamed[original] || {}, section) && renamed[original][section]) ||
    section;
  const route =
    original === 'calls' && ['adapt', 'relay', 'external'].includes(jump)
      ? 'relay'
      : original === 'search' && ['index', 'routing', 'phrases', 'limits'].includes(jump)
        ? 'index'
        : original;
  const slug = route === 'api' && /^s\d+$/.test(jump) ? 'protocol' : route;
  stopTrace();
  language = ['en', 'ru'].includes(l) ? l : preferred === 'ru' ? 'ru' : 'en';
  const pages = all('article').filter((a) => a.lang === language);
  activeArticle = pages.find((a) => a.dataset.slug === slug) || pages[0];
  for (const a of all('article')) a.hidden = a !== activeArticle;
  document.documentElement.lang = language;
  const mode = ['api', 'trace'].includes(slug) ? slug : 'guide';
  const page = one('#interactive');
  page.hidden = mode === 'guide';
  one('.layout').hidden = mode !== 'guide';
  page.replaceChildren();
  document.body.dataset.mode = mode;
  document.documentElement.dataset.mode = mode;
  const former =
    route === 'start'
      ? ['overview', 'join', 'demo', 'host', 'shortcuts']
      : route === 'api'
        ? choose(
            [
              'overview',
              'identity',
              'search',
              'signaling',
              'sync',
              'pairing',
              'local',
              'sources',
              'connections',
            ],
            ['overview', 'identity', 'spaces', 'connections']
          )
        : null;
  const legacy = former && /^s\d+$/.test(jump) ? former[Number(jump.slice(1))] : null;
  const normalized = all('section', activeArticle).find((el) =>
    legacy ? el.dataset.jump === legacy : el.dataset.legacy === jump || el.dataset.jump === jump
  );
  const old = normalized?.dataset.jump;
  const suffix = mode === 'guide' ? showPath(activeArticle, old, subview) : '';
  if (mode === 'guide') lastGuide = activeArticle.dataset.slug + (old ? '/' + old : '') + suffix;
  if (mode === 'trace') lastTrace = 'trace/' + (traceNames.find(([id]) => id === jump)?.[0] || 'message');
  if (mode === 'api')
    lastApi = 'api/' + (operations.find((op) => op.operationId === jump)?.operationId || 'sendMessage');
  if (
    mode === 'guide' &&
    slug === 'structure' &&
    old === 'database' &&
    Object.hasOwn(database.tables, subview)
  )
    lastGuide += '/' + subview;
  const currentPath = { guide: lastGuide, trace: lastTrace, api: lastApi }[mode];
  for (const [id, title, path] of [
    ['guide', choose('Guide', 'Руководство'), lastGuide],
    ['trace', choose('Diagrams', 'Схемы'), lastTrace],
    ['api', 'API', lastApi],
  ]) {
    const el = one('#' + id + '-mode');
    el.textContent = title;
    el.href = '#' + language + '/' + path;
    if (id === mode) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  one('.release').href = '#' + language + '/release';
  one('#theme').setAttribute('aria-label', choose('Switch theme', 'Сменить тему'));
  one('#contents').textContent = choose('Contents', 'Разделы');
  const edit = one('#edit');
  edit.textContent = choose('Edit on GitHub', 'Править на GitHub');
  edit.href = sourceRoot + '/edit/main/docs/' + choose('', 'ru/') + activeArticle.dataset.file + '.md';
  edit.prepend(symbol('edit'));
  menu.prepend(symbol('menu'));
  const current = activeArticle.dataset.slug;
  const index = one('#toc');
  index.replaceChildren();
  for (const s of all('section', activeArticle)) {
    if (suffix && s.hidden) continue;
    const h = one('h2,h3', s);
    if (!h) continue;
    const a = document.createElement('a');
    a.href = '#' + language + '/' + current + '/' + s.dataset.jump + suffix;
    a.dataset.jump = s.dataset.jump;
    a.textContent = (h.dataset.step ? h.dataset.step + '. ' : '') + h.textContent;
    if (h.tagName === 'H3') a.classList.add('level-three');
    index.append(a);
  }
  const link = one('#copy-link'),
    print = one('#print');
  const copyText = choose('Copy page link', 'Ссылка на страницу');
  link.hidden = false;
  link.textContent = copyText;
  link.prepend(symbol('link'), symbol('checks'));
  print.textContent = choose('Print page', 'Распечатать');
  print.prepend(symbol('print'));
  link.onclick = () => clipboard(permalink(lastGuide), link);
  print.onclick = () => window.print();

  one('#language').textContent = choose('RU', 'EN');
  hint(one('#language'), choose('RU · Русский', 'EN · English'));
  alternateChapter(currentPath);
  one('.word').href = '#' + language + '/start';
  input.placeholder = choose('Search guide', 'Найти в справке');
  input.setAttribute('aria-label', input.placeholder);
  one('kbd').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  document.title =
    hostedEdition && (!location.hash || location.hash === '#' + language + '/start')
      ? guideTitle
      : one('h1', activeArticle).textContent + ' · Corona';
  const entries = all('nav[lang="' + language + '"] a[data-target]');
  const idx = pages.indexOf(activeArticle);
  all('nav a').forEach((a) => a.removeAttribute('aria-current'));
  entries[idx].setAttribute('aria-current', 'page');
  entries[idx].after(index);
  const target = entries[idx].getBoundingClientRect();
  const bounds = side.getBoundingClientRect();
  if (target.bottom > bounds.bottom || target.top < bounds.top)
    side.scrollTop += target.top - bounds.top - 18;
  for (const [where, next, left] of [
    ['#prev', idx - 1, true],
    ['#next', idx + 1, false],
  ]) {
    const el = one(where);
    el.hidden = !entries[next];
    if (entries[next]) {
      el.href = entries[next].hash;
      el.textContent = entries[next].textContent;
      if (left) el.prepend(symbol('back'));
      else el.append(symbol('arrow'));
    }
  }
  reset();
  const skip = one('.skip-main');
  skip.textContent = choose('Skip to content', 'К содержанию');
  skip.href = mode === 'guide' ? '#reading' : '#interactive';
  skip.onclick = (e) => {
    e.preventDefault();
    one(skip.hash).focus();
  };
  const selected = normalized;
  document.documentElement.dataset.page =
    mode === 'api'
      ? 'protocol'
      : mode === 'trace'
        ? { message: 'host', search: 'search', call: 'calls' }[lastTrace.split('/')[1]]
        : current;
  if (mode === 'guide' && current === 'structure') {
    architecture(activeArticle, one('section', activeArticle));
    tableExplorer(activeArticle, section === 'database' ? subview : undefined);
    if (section === 'full') showDiagram(one('img[data-dark]', activeArticle));
  }
  if (large.open && (current !== 'structure' || section !== 'full')) large.close();
  window.scrollTo(0, 0);
  if (mode !== 'guide') {
    activeArticle = null;
    if (mode === 'trace')
      stopTrace = renderTrace(
        page,
        lastTrace.split('/')[1],
        ['live', 'timeline', 'details'].includes(subview) ? subview : 'live'
      );
    else renderApi(page, lastApi.split('/')[1]);
    return;
  }
  if (selected && old !== 'overview') {
    selected.tabIndex = -1;
    selected.focus({ preventScroll: true });
    selected.scrollIntoView({ block: 'start' });
  }
  highlight();
}
let marking = false;
function highlight() {
  marking = false;
  if (!activeArticle) return;
  const visible = all('section:not([hidden])', activeArticle);
  let current = visible.filter((s) => one('h2,h3', s) && s.getBoundingClientRect().top <= 155).at(-1);
  const toc = all('#toc a');
  if (scrollY + innerHeight >= document.documentElement.scrollHeight - 4 && scrollY > 0)
    current = visible.at(-1);
  toc.forEach((a, i) => {
    if (current ? a.dataset.jump === current.dataset.jump : i === 0)
      a.setAttribute('aria-current', 'location');
    else a.removeAttribute('aria-current');
  });
}
window.addEventListener(
  'scroll',
  () => {
    if (!marking) {
      marking = true;
      requestAnimationFrame(highlight);
    }
  },
  { passive: true }
);
document.addEventListener('pointerdown', (e) => {
  if (!output.hidden && !e.target.closest('.search-wrap')) reset();
  if (!e.target.closest('.api-nav,.api-select')) {
    one('.api-nav')?.classList.remove('open');
    one('.api-select')?.setAttribute('aria-expanded', 'false');
  }
  if (side.classList.contains('expanded') && !side.contains(e.target) && !menu.contains(e.target))
    menuState(false);
});

const zoom = one('.zoom', large);
const preview = new Image();
preview.draggable = false;
const zoomLevels = [1, 1.5, 2, 3, 4, 5];
let zoomLevel = 0;
function scaleDiagram(index, point) {
  zoomLevel = Math.min(zoomLevels.length - 1, Math.max(0, index));
  const before = preview.getBoundingClientRect();
  const viewport = zoom.getBoundingClientRect();
  const x = point?.clientX ?? viewport.left + viewport.width / 2;
  const y = point?.clientY ?? viewport.top + viewport.height / 2;
  const relativeX = before.width ? (x - before.left) / before.width : 0;
  const relativeY = before.height ? (y - before.top) / before.height : 0;
  const factor = zoomLevels[zoomLevel];
  const base = Math.min(zoom.clientWidth, zoom.clientHeight * (1560 / 1480));
  preview.style.width = Math.floor(base * factor) + 'px';
  const after = preview.getBoundingClientRect();
  zoom.scrollLeft = zoomLevel ? zoom.scrollLeft + (after.left + relativeX * after.width - x) : 0;
  zoom.scrollTop = zoomLevel ? zoom.scrollTop + (after.top + relativeY * after.height - y) : 0;
  preview.classList.toggle('enlarged', zoomLevel > 0);
  const counter = one('#zoom-fit');
  counter.textContent = factor * 100 + '%';
  counter.setAttribute('aria-label', counter.textContent + ' · ' + counter.title);
  one('#zoom-out').disabled = !zoomLevel;
  one('#zoom-in').disabled = zoomLevel === zoomLevels.length - 1;
}
function showDiagram(img) {
  preview.alt = img.alt;
  preview.src = img.src;
  if (!preview.isConnected) zoom.append(preview);
  one('#diagram-title').textContent = choose('System architecture', 'Архитектура');
  const saveButton = one('#save-diagram');
  saveButton.href = img.src;
  saveButton.download = choose('architecture.svg', 'architecture.ru.svg');
  for (const [id, glyph, en, ru] of [
    ['zoom-out', 'minus', 'Zoom out', 'Уменьшить'],
    ['zoom-in', 'plus', 'Zoom in', 'Увеличить'],
    ['save-diagram', 'download', 'Save SVG', 'Скачать SVG'],
    ['close-diagram', 'close', 'Close', 'Закрыть'],
  ]) {
    const control = one('#' + id);
    hint(control, choose(en, ru));
    control.replaceChildren(symbol(glyph));
  }
  hint(one('#zoom-fit'), choose('Fit diagram to window', 'Показать схему целиком'));
  if (!large.open) large.showModal();
  scaleDiagram(0);
}
one('#zoom-out').onclick = () => scaleDiagram(zoomLevel - 1);
one('#zoom-in').onclick = () => scaleDiagram(zoomLevel + 1);
one('#zoom-fit').onclick = () => scaleDiagram(0);
preview.onclick = (e) => scaleDiagram(zoomLevel ? 0 : zoom.clientWidth < 600 ? 3 : 2, e);
large.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (['+', '=', '-', '0'].includes(e.key)) {
    e.preventDefault();
    scaleDiagram(e.key === '0' ? 0 : zoomLevel + (e.key === '-' ? -1 : 1));
  }
});
new ResizeObserver(() => {
  if (large.open) scaleDiagram(zoomLevel);
}).observe(zoom);
large.addEventListener('close', () => {
  if (location.hash.endsWith('/structure/full')) {
    history.replaceState(null, '', '#' + language + '/structure');
  }
});

function indexDocs(lang) {
  const rows = records.filter((r) => r.lang === lang);
  for (const op of operations) {
    const heading = op.method + ' ' + localized(op, 'summary');
    rows.push({
      lang,
      slug: 'api',
      heading,
      title: op.path,
      section: { dataset: { jump: op.operationId } },
      content: [heading, op.path, op.operationId, op.summary, localized(op, 'description')].join(' '),
    });
  }
  for (const [key, en, ru] of traceNames) {
    const heading = choose(en, ru);
    rows.push({
      lang,
      slug: 'trace',
      heading,
      title: choose('Trace', 'Схемы'),
      section: { dataset: { jump: key } },
      content: heading + ' ' + choose('Interactive diagram', 'Интерактивная схема'),
    });
  }
  try {
    const index = buildIndex(rows.map((r) => '2\t' + r.content));
    return (q) =>
      index(q, 0, true)
        .hits.slice(0, 12)
        .map(({ row, related }) => ({ ...rows[row], related }));
  } catch {
    return (q) => rows.filter((r) => r.content.toLowerCase().includes(q.toLowerCase())).slice(0, 12);
  }
}
function chooseResult(index, scroll = false) {
  const links = all('a', output);
  activeResult = index;
  links.forEach((v, i) => v.setAttribute('aria-selected', String(index === i)));
  const selected = links[index];
  if (selected) {
    input.setAttribute('aria-activedescendant', selected.id);
    if (scroll) selected.scrollIntoView({ block: 'nearest' });
  } else input.removeAttribute('aria-activedescendant');
}
function emphasize(label, text, query) {
  const match = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (match < 0) {
    label.textContent = text;
    return;
  }
  label.append(
    text.slice(0, match),
    tag('mark', '', text.slice(match, match + query.length)),
    text.slice(match + query.length)
  );
}
function search() {
  const term = input.value.trim();
  if (!term) {
    reset();
    return;
  }
  if (!catalogs.has(language)) catalogs.set(language, indexDocs(language));
  const hits = catalogs.get(language)(term);
  const heading = (hit) => !hit.related && hit.heading.toLowerCase().includes(term.toLowerCase());
  hits.sort((a, b) => Number(heading(b)) - Number(heading(a)));
  output.replaceChildren();
  output.hidden = false;
  menuState(false);
  output.setAttribute('aria-label', choose('Search results', 'Результаты поиска'));
  input.setAttribute('aria-expanded', 'true');
  const summary = hits.length
    ? choose('Results', 'Результаты') + ' · ' + hits.length
    : choose('No matches', 'Ничего не найдено');
  one('#announced').textContent = summary;
  const header = tag('div', 'result-header', summary);
  header.setAttribute('role', 'presentation');
  output.append(header);
  hits.forEach((hit, i) => {
    const link = document.createElement('a');
    link.href = '#' + language + '/' + hit.slug + '/' + hit.section.dataset.jump;
    link.id = 'match-' + i;
    link.setAttribute('role', 'option');
    link.tabIndex = -1;
    link.onpointermove = (e) => {
      if (e.pointerType === 'mouse' && activeResult !== i) chooseResult(i);
    };
    const title = tag('span', 'result-title');
    emphasize(title, hit.heading, term);
    link.append(title);
    const section = document.createElement('small');
    section.textContent =
      (hit.related ? choose('Related · ', 'Похожее · ') : '') +
      (hit.heading === hit.title ? choose('Overview', 'Обзор') : hit.title);
    link.append(section);
    output.append(link);
  });
  output.scrollTop = 0;
  chooseResult(hits.length ? 0 : -1);
}
input.oninput = search;
function focusSearch() {
  if (document.activeElement !== input) previousFocus = document.activeElement;
  input.focus();
  input.select();
}
menu.onclick = () => {
  if (input.value) reset();
  menuState(!side.classList.contains('expanded'));
};
document.addEventListener('keydown', (e) => {
  if (e.isComposing || large.open) return;
  if (
    e.key === '/' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.target.closest('input,textarea,select,[contenteditable]')
  ) {
    e.preventDefault();
    focusSearch();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    focusSearch();
  }
  if (e.key === 'Escape') {
    const searchActive = e.target === input;
    reset();
    one('.api-nav')?.classList.remove('open');
    one('.api-select')?.setAttribute('aria-expanded', 'false');
    if (searchActive) {
      input.blur();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
      previousFocus = null;
    }
    return;
  }
  if (output.hidden || e.target !== input) return;
  const targets = all('a', output);
  if (e.key === 'Enter') {
    e.preventDefault();
    targets[activeResult]?.click();
  } else if (targets.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    chooseResult((activeResult + targets.length + (e.key === 'ArrowDown' ? 1 : -1)) % targets.length, true);
  } else if (e.key === 'Tab') reset();
});
document.addEventListener('click', (e) => {
  const item = e.target.closest('a[href^="#"]');
  if (!item) return;
  if (item.classList.contains('skip-main')) return;
  if (item.id === 'language') save('language', choose('ru', 'en'));
  if (item.hash === location.hash) {
    e.preventDefault();
    display();
  }
});
