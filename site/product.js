'use strict';

assets.north ??= one('.night').src;
const baseRelease = releaseURL + '/download/v@VERSION@/';
const languages = ['en', 'ru'];
const homeRepo = '@REPO@';
const textEscape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
function svg(name) {
  const contents = drawings[name] || '';
  return `<svg aria-hidden="true" viewBox="0 0 24 24">${contents || '<use href="#' + name + '"/>'}</svg>`;
}
const el = (tag, attrs, text) => {
  const n = document.createElement(tag);
  for (const [key, v] of Object.entries(attrs)) n.setAttribute(key, v);
  if (text != null) n.textContent = text;
  return n;
};
const screenNames = {
  spaces: ['Spaces', 'Группы'],
  chat: ['Chat', 'Чат'],
  drive: ['Drive', 'Диск'],
  events: ['Events', 'События'],
  calls: ['Calls', 'Звонки'],
};
const products = Object.keys(screenNames);
const screenTitle = (v) => say(...screenNames[v]);
const initial = location.hash.slice(1).split('/');
const languageHint = initial[0] === 'tour' && languages.includes(initial[1]) ? initial[1] : null;
const tour = one('#tour'),
  panel = one('#demo'),
  menuTabs = one('#tour-tabs');
const osName = () => {
  const id = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent;
  if (/iPhone|iPad|Android/i.test(navigator.userAgent) || (/Mac/.test(id) && navigator.maxTouchPoints > 1))
    return 'mobile';
  return /Win/.test(id) ? 'windows' : /Mac/.test(id) ? 'darwin' : 'linux';
};
function tabs(node, options, selected, panelId, activate) {
  const list = [];
  node.replaceChildren();
  for (const [id, title, icon] of options) {
    const active = id === selected;
    const b = el('button', {
      type: 'button',
      id: panelId + '-' + id,
      role: 'tab',
      'aria-controls': panelId,
      'aria-selected': active,
      tabindex: active ? 0 : -1,
      'data-tab': id,
    });
    if (icon) b.innerHTML = svg(icon);
    b.append(el('span', {}, title));
    b.onclick = () => activate(id);
    b.onkeydown = (event) => {
      if (!['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight', 'End', 'Home'].includes(event.key)) return;
      event.preventDefault();
      const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
      const i =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? list.length - 1
            : (list.indexOf(b) + direction + list.length) % list.length;
      list[i].click();
      one('#' + list[i].id).focus({ preventScroll: true });
    };
    list.push(b);
    node.append(b);
  }
  one('#' + panelId).setAttribute('aria-labelledby', panelId + '-' + selected);
}
function choosePackage(system = osName()) {
  const d = one('#downloads'),
    list = one('#packages');
  const row = (asset, name, desc) =>
    `<a href="${baseRelease + asset}" class="package"><span><strong>${name}</strong><small>${desc}</small></span>${svg('download')}</a>`;
  const desktop =
    row('corona-mac.zip', say('Mac app', 'Приложение для Mac'), 'macOS 14+ · Apple silicon + Intel') +
    `<p>${say('Move Corona to Applications. macOS may warn that it can’t verify the developer.', 'Перенесите Corona в папку «Программы». macOS может предупредить, что не удалось проверить разработчика.')} <a href="docs/index.html#${lang}/install/mac">${say('Installation help', 'Как установить')}</a></p>`;
  const phone = `<h3>${say('iPhone, iPad and Android', 'iPhone, iPad и Android')}</h3>
  <p>${say('Open your invitation in Safari or Chrome. You can add Corona to your Home Screen from the browser menu.', 'Откройте приглашение в Safari или Chrome. Через меню браузера можно добавить Corona на главный экран.')}</p>
  <div class="sources"><a href="docs/index.html#${lang}/install/mobile">${say('Phone setup', 'Как войти с телефона')} ${svg('right')}</a></div>`;
  let os = ['darwin', 'windows', 'linux'].includes(system) ? system : 'linux';
  const server = `<h3>${say('Portable server', 'Сервер из архива')}</h3>
 <div id="os-options" role="tablist" aria-label="${say('Operating system', 'Операционная система')}"></div><div role="tabpanel" id="binaries"></div>
 <p><a href="docs/index.html#${lang}/install/portable">${say('Which archive do I need?', 'Какой архив выбрать?')}</a></p>`;
  const sections =
    system === 'mobile'
      ? [phone, desktop, server]
      : system === 'darwin'
        ? [desktop, server, phone]
        : [server, desktop, phone];
  list.innerHTML =
    sections.map((content) => `<div>${content}</div>`).join('') +
    `<p class="verify">v@VERSION@ · <a href="${baseRelease}sha256sums.txt">SHA-256</a> · <a href="${releaseURL}/tag/v@VERSION@">${say('All downloads', 'Все файлы')}</a></p>`;
  const select = (id) => {
    os = id;
    const systems = { darwin: 'macOS', windows: 'Windows', linux: 'Linux' };
    tabs(one('#os-options'), Object.entries(systems), os, 'binaries', (v) => {
      select(v);
      one('#binaries-' + v).focus({ preventScroll: true });
    });
    const chip = (arch) =>
      row(
        'corona-' + os + '-' + arch + '.zip',
        systems[os] + ' · ' + (arch === 'arm64' ? 'ARM64' : 'x86-64'),
        arch === 'arm64'
          ? os === 'darwin'
            ? 'Apple silicon'
            : 'ARM64'
          : os === 'darwin'
            ? 'Intel'
            : 'Intel / AMD'
      );
    one('#binaries').innerHTML =
      os === 'darwin' ? chip('arm64') + chip('amd64') : chip('amd64') + chip('arm64');
  };
  select(os);
  d.showModal();
  d.scrollTop = 0;
}
const download = one('.hero [data-download]');
download.setAttribute('aria-haspopup', 'dialog');
for (const link of [download, one('#get-corona')])
  link.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    choosePackage();
  });
for (const d of all('dialog')) {
  one('[data-dismiss]', d).onclick = () => d.close();
  d.onclick = (event) => {
    if (event.target !== d) return;
    const r = d.getBoundingClientRect();
    if (
      event.clientX < r.left ||
      event.clientX > r.right ||
      event.clientY < r.top ||
      event.clientY > r.bottom
    )
      d.close();
  };
}
let profile = { windows: 'local', linux: 'service', darwin: 'mac', mobile: 'mac' }[osName()];
let copyTimer;
function install(id, focus = false) {
  profile = id;
  const methods = {
    mac: {
      name: 'Mac',
      intro: say(
        'Download the Mac app for Apple silicon or Intel. It requires macOS 14 or later.',
        'Скачайте приложение для Mac с чипом Apple или Intel. Понадобится macOS 14 или новее.'
      ),
      steps: say(
        'Unzip the archive and drag Corona to Applications. Open the app and choose Join or sign in, or start a group on this Mac.',
        'Распакуйте архив и перетащите Corona в папку «Программы». Откройте приложение и нажмите «Войти» или создайте группу на этом Mac.'
      ),
      route: 'install/mac',
      link: say('Mac instructions', 'Инструкция для Mac'),
    },
    local: {
      name: 'Windows',
      shell: 'PowerShell',
      intro: say(
        'Extract the Windows server archive. Double-click start.bat or run this command in the extracted folder.',
        'Распакуйте архив для Windows. Дважды щёлкните по файлу start.bat или выполните команду в этой папке.'
      ),
      command: '.\\start.bat',
      steps: say(
        'Your browser opens the local app. The runtime folder holds your messages and files.',
        'Откроется веб-приложение на этом компьютере. Переписка и файлы сохранятся в папке runtime.'
      ),
      route: 'install/portable',
      link: say('Portable server guide', 'Как запустить сервер'),
    },
    service: {
      name: 'Linux',
      shell: 'Linux',
      intro: say(
        'Extract the Linux archive. Open a terminal in the folder that contains the corona executable.',
        'Распакуйте архив для Linux. Откройте в терминале папку, где лежит файл corona.'
      ),
      command: './corona -listen 127.0.0.1:7474 -data ./data',
      steps: say(
        'Open http://127.0.0.1:7474 on this computer. For a remote server, follow the SSH or HTTPS instructions.',
        'Откройте http://127.0.0.1:7474 на этом компьютере. Для подключения к удалённому серверу используйте SSH или HTTPS.'
      ),
      route: 'host/private',
      link: say('Connect over SSH or HTTPS', 'Подключение по SSH или HTTPS'),
    },
    compose: {
      name: 'Docker',
      shell: 'Compose + Caddy',
      intro: say(
        'Point a domain at your server. Open TCP ports 80 and 443 and replace the example hostname.',
        'Направьте домен на сервер, откройте TCP-порты 80 и 443 и замените адрес из примера своим.'
      ),
      command:
        'git clone --branch v@VERSION@ --depth 1 ' +
        homeRepo +
        ".git\ncd corona-ecosystem\nprintf '%s\\n' 'CORONA_DOMAIN=chat.example.org' > .env\ndocker compose up -d --build --wait\ndocker compose exec -T corona /corona check\ndocker compose logs --tail=20 corona",
      steps: say(
        'Open the HTTPS link printed next to Connect. Use the private setup code from the log to create the first account.',
        'Откройте ссылку из строки Connect. Чтобы создать первый аккаунт, введите код из журнала. Не отправляйте его другим людям.'
      ),
      route: 'host/compose',
      link: say('Deployment guide', 'Инструкция для Docker'),
    },
  };
  const method = methods[id];
  const bar = one('#install-tabs');
  tabs(
    bar,
    Object.entries(methods).map(([k, v]) => [k, v.name]),
    id,
    'instructions',
    (v) => install(v, true)
  );
  bar.setAttribute('aria-label', say('Installation method', 'Способ установки'));
  if (focus) one('#instructions-' + id).focus({ preventScroll: true });
  const heading = one('#method');
  heading.textContent = method.intro;
  if (id !== 'compose') {
    const source = el(
      'a',
      {
        href: id === 'mac' ? baseRelease + 'corona-mac.zip' : releaseURL + '/latest',
        class: 'setup-download',
      },
      id === 'mac' ? 'corona-mac.zip' : say('Download for ', 'Скачать для ') + method.name
    );
    source.insertAdjacentHTML('beforeend', svg('download'));
    if (id !== 'mac')
      source.onclick = (e) => {
        e.preventDefault();
        choosePackage(id === 'local' ? 'windows' : 'linux');
      };
    heading.append(source);
  }
  one('#instructions .terminal').hidden = !method.command;
  const code = one('#command');
  code.replaceChildren();
  for (const [index, line] of (method.command || '').split('\n').entries()) {
    if (index) code.append('\n');
    const [cmd, ...args] = line.split(' ');
    code.append(el('span', {}, cmd));
    if (args.length) code.append(' ' + args.join(' '));
  }
  one('#shell-name').textContent = method.shell || '';
  const note = one('#install-note');
  note.textContent = method.steps + ' ';
  note.append(el('a', { href: 'docs/index.html#' + lang + '/' + method.route }, method.link));
  resetCopy();
  if (focus && !reduce.matches)
    one('#instructions').animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: 165 });
}
function resetCopy() {
  clearTimeout(copyTimer);
  one('#copy-command use').setAttribute('href', '#copy');
  one('#copy-command span').textContent = say('Copy', 'Скопировать');
}
one('#copy-command').onclick = async () => {
  const code = one('#command');
  try {
    if (!navigator.clipboard) throw Error();
    await navigator.clipboard.writeText(code.textContent);
    one('#copy-command use').setAttribute('href', '#check');
    one('#copy-command span').textContent = say('Copied', 'Скопировано');
  } catch {
    const range = document.createRange();
    range.selectNodeContents(code);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    one('#copy-command span').textContent = say('Selected', 'Выделено');
  }
  clearTimeout(copyTimer);
  copyTimer = setTimeout(resetCopy, 2000);
};
// A disposable group lives in this page. Neither chat nor media uses a server.
const people = ['Alex Park', 'Mara Chen', 'Noah Rivera', 'Iris Song'];
const photos = {
  moon: {
    name: 'moonrise.jpg',
    label: ['Moon rising over the ridge', 'Луна поднимается над хребтом'],
    author: 0,
  },
  north: {
    name: 'north-light.jpg',
    label: ['Aurora above a fjord', 'Северное сияние над фьордом'],
    author: 3,
  },
  list: { name: 'field-kit.md', label: ['Field kit', 'Что взять с собой'], author: 2 },
};
const today = new Date();
const eventTime = (days) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, 18, 30);
const walks = [
  {
    title: ['Moonrise walk', 'Вечерняя фотопрогулка'],
    place: ['North overlook', 'Северная смотровая'],
    start: eventTime(2),
    rsvps: 2,
  },
  {
    title: ['Print night', 'Печать фотографий'],
    place: ['Studio 04', 'Студия 04'],
    start: eventTime(7),
    rsvps: 3,
  },
];
const originalPosts = () => [
  {
    author: 1,
    text: ['Who’s in for the moonrise walk?', 'Кто идёт снимать луну?'],
    time: '17:06',
  },
  {
    author: 0,
    text: ['I’m in! Here’s my last shot.', 'Я иду! Вот мой прошлый кадр.'],
    time: '17:08',
    file: 'moon',
    likes: 2,
  },
  {
    author: 3,
    text: ['I’ll bring the tripod.', 'Я возьму штатив.'],
    time: '17:12',
  },
];
let posts = originalPosts(),
  rsvp = [0, 0],
  draft = '',
  view = 'chat',
  calling = false,
  share = false,
  mic = false,
  sort = 'recent',
  selectedFile;
const describe = (id) => say(...photos[id].label);
const face = (n) =>
  `<span class="avatar person${n}" aria-hidden="true">${people[n]
    .split(' ')
    .map((s) => s[0])
    .join('')}</span>`;
const faces = () => `<div class="faces">${people.map((p, n) => face(n)).join('')}</div>`;
function thumb(id, variant = 'tile') {
  if (id === 'list') return `<span class="note-cover">${svg('file')} MD</span>`;
  const key = photos[id].name.slice(0, -4);
  const versions = assets.previews;
  const compact = variant === 'icon';
  const src = !versions || variant === 'original' ? assets[id] : versions[key + (compact ? '-88' : '-720')];
  const sizes =
    versions && variant === 'tile'
      ? ` srcset="${versions[key + '-550']} 550w, ${src} 720w" sizes="(max-width:560px) 272px,365px"`
      : '';
  return `<img loading="lazy" decoding="async" width="1672" height="941" src="${src}"${sizes} alt="${describe(id)}">`;
}
const stamp = (event) =>
  `<time datetime="${event.start.toISOString()}"><span>${event.start.toLocaleDateString(lang, { month: 'short' }).replace(/\.$/, '')}</span>${event.start.getDate()}</time>`;
const entries = () =>
  Object.keys(photos).sort((a, b) => (sort === 'name' ? photos[a].name.localeCompare(photos[b].name) : 0));
const formatDate = (d) =>
  d.toLocaleString(lang, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
function screenBar(title, action = '') {
  return `<div class="demo-header"><strong>${title}</strong>${action}</div>`;
}
const tourRing = () =>
  `<button type="button" class="artwork" aria-label="${say('Hold to change the ring color', 'Удерживайте, чтобы изменить цвет кольца')}"></button>`;
function spacesView() {
  return `<div class="workspace-overview">
   <div class="group-title"><div><h3>Afterglow</h3><p>${say('Long exposures and evenings outdoors.', 'Длинные выдержки и вечерние прогулки.')}</p>
   <div class="members">${faces()}${say('4 members', '4 участника')}</div></div>${tourRing()}</div>
   <div class="quick-pages">
    <button data-go="chat">${svg('hash')} <span>general<small>${say('Group chat', 'Чат группы')}</small></span>${svg('right')}</button>
    <button data-go="events">${stamp(walks[0])}<span>${say(...walks[0].title)}<small>${formatDate(walks[0].start)}</small></span>${svg('right')}</button>
   </div>
   <button class="demo-text" data-go="drive">${say('Recent files', 'Недавние файлы')} ${svg('arrow')}</button>
   <div class="recents">${fileTiles()}</div>
 </div>`;
}
const postRow = (post, i) => `<article class="post">${face(post.author)}
 <div class="message-copy"><div><strong>${people[post.author]}</strong><small>${post.time}</small></div>
 ${post.text ? '<p>' + textEscape(say(...post.text)) + '</p>' : ''}
 ${post.file ? '<button class="in-chat" type="button" data-file="' + post.file + '" aria-label="' + photos[post.file].name + '">' + thumb(post.file) + '</button>' : ''}
 ${post.likes ? `<button class="reaction" aria-pressed="${!!post.liked}" data-like="${i}"><span class="sr">${say('Like this post', 'Нравится')}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20 4 12C-2 5 7 0 12 6 17 0 26 5 20 12Z"/></svg> ${post.likes + Number(!!post.liked)}</button>` : ''}
 </div></article>`;
function chatView() {
  return (
    screenBar(
      svg('hash') + 'general',
      `<button data-go="calls" aria-label="${say('Preview call', 'Пример звонка')}">${svg('calls')}</button>`
    ) +
    `<div id="thread" role="log" tabindex="0" aria-label="${say('Messages', 'Сообщения')}">${posts.map(postRow).join('')}</div>
  <form id="sample-form">
    <button type="button" data-go="drive" aria-label="${say('Choose a file', 'Выбрать файл')}">${svg('attach')}</button>
    <label class="sr" for="line">${say('Message #general', 'Сообщение в #general')}</label>
    <input id="line" type="text" autocomplete="off" maxlength="400" value="${textEscape(draft)}" placeholder="${say('Message #general', 'Написать в #general')}">
    <button type="submit" ${draft.trim() ? '' : 'disabled'} aria-label="${say('Send', 'Отправить')}">${svg('send')}</button>
  </form>`
  );
}
function fileTiles() {
  return entries()
    .map(
      (id) =>
        `<button class="file-tile" data-file="${id}">${thumb(id)}<span>${photos[id].name}</span></button>`
    )
    .join('');
}
function driveView() {
  return (
    screenBar(
      screenTitle('drive'),
      `<select id="sort" aria-label="${say('Sort files', 'Порядок файлов')}"><option value="recent">${say('Recent', 'Недавние')}</option><option value="name" ${sort === 'name' ? 'selected' : ''}>${say('Name', 'По имени')}</option></select>`
    ) +
    `<div class="file-room"><div class="recents">${fileTiles()}</div><p>${say('Open a file to download it or share it in the group chat.', 'Откройте файл, чтобы скачать его или отправить в чат группы.')}</p></div>`
  );
}
function filePreview(id, source) {
  selectedFile = id;
  const item = photos[id];
  one('#file-title').textContent = item.name;
  const list = say(
    'Camera and spare battery\nTelephoto and wide lenses\nTripod and release cable\nWarm layer and headlamp',
    'Камера и запасная батарея\nТелеобъектив и широкоугольный объектив\nШтатив и спусковой тросик\nТёплая одежда и налобный фонарь'
  );
  one('#file-body').innerHTML =
    `${id === 'list' ? '<p class="packing">' + list + '</p>' : thumb(id, 'original')}
 <div class="file-actions"><a class="button secondary" href="${id === 'list' && lang === 'ru' ? assets.russianList : assets[id]}" download="${item.name}">${svg('download')}${say('Download', 'Скачать')}</a>
 <button class="button primary" id="share-photo">${svg('send')}${say('Share in chat', 'В чат')}</button></div>`;
  one('#share-photo').onclick = () => {
    one('#preview').close();
    posts.push({ file: selectedFile, author: 0, likes: 1, time: clockText() });
    selectView('chat');
    document.dispatchEvent(new Event('tour-content'));
    if (source?.closest('#find'))
      tour.scrollIntoView({ block: 'center', behavior: reduce.matches ? 'instant' : 'smooth' });
    markChanged(say('Shared in #general', 'Отправлено в #general'));
    one('#line').focus({ preventScroll: true });
  };
  one('#preview').showModal();
  const detail = one('#file-body img');
  if (detail && source && !reduce.matches) {
    const from = source.querySelector('img')?.getBoundingClientRect();
    const to = detail.getBoundingClientRect();
    if (from && to.width) {
      detail.animate(
        [
          {
            transform:
              'translate(' +
              (from.x - to.x) +
              'px,' +
              (from.y - to.y) +
              'px) scale(' +
              from.width / to.width +
              ')',
            transformOrigin: '0 0',
          },
          { transform: 'none', transformOrigin: '0 0' },
        ],
        { duration: 340, easing: 'cubic-bezier(.16,.76,.25,1)' }
      );
    }
  }
}
function calendar(event) {
  const format = (d) => d.toISOString().replaceAll(/[-:]/g, '').slice(0, 15) + 'Z';
  const start = format(event.start),
    end = format(new Date(event.start.getTime() + 7200000));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Corona//Product tour//EN',
    'BEGIN:VEVENT',
    'UID:tour-' + start + '@corona.invalid',
    'DTSTAMP:' + format(today),
    'DTSTART:' + start,
    'DTEND:' + end,
    'SUMMARY:' + say(...event.title),
    'LOCATION:' + say(...event.place),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ];
  return 'data:text/calendar;charset=utf-8,' + encodeURIComponent(lines.join('\r\n'));
}
function eventsView() {
  const responses = [say('Going', 'Пойду'), say('Maybe', 'Возможно'), say('Can’t go', 'Не пойду')];
  return (
    screenBar(screenTitle('events')) +
    `<div class="walks">${walks
      .map(
        (walk, i) => `<div class="walk">
  ${stamp(walk)}
  <div>
   <h3>${say(...walk.title)}</h3>
   <p>${formatDate(walk.start)} · ${say(...walk.place)}</p>
   <div class="rsvps" role="group" aria-label="${say(...walk.title)}">
    ${responses.map((name, k) => `<button data-walk="${i}" data-response="${k + 1}" aria-pressed="${rsvp[i] === k + 1}">${name}</button>`).join('')}
   </div>
   <div class="meeting-links">
    <a href="${calendar(walk)}" download="Afterglow-${i + 1}.ics">${svg('download')}${say('Calendar file', 'В календарь')}</a>
    <button data-go="calls">${svg('calls')} ${say('Channel call', 'В звонок')}</button>
   </div>
  </div>
  <span class="attending">${walk.rsvps + Number(rsvp[i] === 1)} ${say('going', 'идут')}</span>
 </div>`
      )
      .join('')}</div>`
  );
}
const micGlyph = (off) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>${off ? '<path d="M3 3l18 18"/>' : ''}</svg>`;
function callsView() {
  const explain = say(
    'Call preview · Your camera and microphone stay off',
    'Пример звонка · Камера и микрофон выключены'
  );
  if (!calling)
    return (
      screenBar(screenTitle('calls')) +
      `<div class="sample-lobby">${tourRing()}<h3>#general</h3><p>${explain}</p>
 <button class="demo-action" data-preview-call>${svg('calls')} ${say('Try call controls', 'Открыть пример')}</button></div>`
    );
  return (
    screenBar(svg('hash') + 'general') +
    `<div class="sample-call">
  <p>${explain}</p>
  <div class="speakers" data-count="${share ? 2 : 1}">
    ${(share ? [1, 0] : [1])
      .map(
        (n) => `<button type="button" class="speaker" data-file="${n ? 'moon' : 'north'}">
      ${thumb(n ? 'moon' : 'north')}<span>${people[n]}</span></button>`
      )
      .join('')}
  </div>
  <div class="sample-faces">
    ${[0, 1].map((n) => `<div>${face(n)} <span>${people[n]}</span>${!n && !mic ? micGlyph(true) : ''}</div>`).join('')}
  </div>
  <div class="call-options">
   <button id="speak" aria-pressed="${mic}">${micGlyph(!mic)}${mic ? say('Mute', 'Выключить') : say('Unmute', 'Включить')}</button>
   <button id="broadcast" aria-pressed="${share}">${svg('drive')}${share ? say('Stop sharing', 'Завершить') : say('Show photo', 'Показать фото')}</button>
   <button id="hangup">${svg('calls')}${say('Leave', 'Выйти')}</button>
  </div>
 </div>`
  );
}
const renders = {
  chat: chatView,
  drive: driveView,
  events: eventsView,
  spaces: spacesView,
  calls: callsView,
};
function renderView() {
  panel.innerHTML = renders[view]();
  one('.demo-group').title = say('Hold to change the ring color', 'Удерживайте, чтобы изменить цвет кольца');
  document.dispatchEvent(new CustomEvent('tour-ring', { detail: one('.artwork', panel) }));
  if (view === 'chat') {
    const thread = one('#thread');
    for (const img of all('img', thread))
      if (!img.complete)
        img.onload = () => {
          if (posts.length > 3) thread.scrollTop = thread.scrollHeight;
        };
    if (posts.length > 3) thread.scrollTop = thread.scrollHeight;
  }
  const guide = one('#tour-doc');
  guide.href = 'docs/index.html#' + lang + '/' + view;
  one('span', guide).textContent = say(
    'Read the ' + screenTitle(view) + ' guide',
    'Руководство · ' + screenTitle(view)
  );
}
function selectView(id, focus = false, route = true) {
  if (!products.includes(id)) id = 'chat';
  const previous = products.indexOf(view);
  const marker = one('[aria-selected=true]', menuTabs)?.getBoundingClientRect();
  view = id;
  one('.tour-frame').dataset.view = id;
  menuTabs.setAttribute('aria-label', say('Product tour', 'Обзор Corona'));
  menuTabs.setAttribute(
    'aria-orientation',
    matchMedia('(max-width:760px)').matches ? 'horizontal' : 'vertical'
  );
  tabs(
    menuTabs,
    products.map((k) => [k, screenTitle(k), k]),
    id,
    'demo',
    (name) => selectView(name, true)
  );
  renderView();
  const currentTab = one('#demo-' + id);
  if (focus) currentTab.focus({ preventScroll: true });
  if (marker && !reduce.matches && previous !== products.indexOf(id)) {
    const after = currentTab.getBoundingClientRect();
    const delta = matchMedia('(max-width:760px)').matches ? after.x - marker.x : after.y - marker.y;
    currentTab.animate([{ color: 'var(--paper)' }, { color: 'var(--accent)' }], { duration: 210 });
    const indicator = el('i', { 'aria-hidden': 'true', class: 'tour-slide' });
    currentTab.append(indicator);
    const axis = matchMedia('(max-width:760px)').matches ? 'X' : 'Y';
    const effect = indicator.animate(
      [{ transform: 'translate' + axis + '(' + -delta + 'px)' }, { transform: 'none' }],
      { duration: 285, easing: 'cubic-bezier(.22,.79,.22,1)' }
    );
    effect.onfinish = () => indicator.remove();
    panel.getAnimations().forEach((a) => a.cancel());
    panel.animate([{ opacity: 0.72 }, { opacity: 1 }], { duration: 180 });
  }
  if (route) history.replaceState(null, '', '#tour/' + lang + '/' + id);
}
function markChanged(status) {
  one('#restart').disabled = false;
  one('#tour-status').textContent = status;
}
function clockText() {
  return new Date().toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit', hour12: false });
}
panel.oninput = (e) => {
  if (e.target.id !== 'line') return;
  draft = e.target.value;
  one('#sample-form [type=submit]').disabled = !draft.trim();
  one('#restart').disabled = false;
};
panel.onsubmit = (e) => {
  e.preventDefault();
  if (!draft.trim()) return;
  posts.push({ author: 0, time: clockText(), text: [draft.trim(), draft.trim()] });
  draft = '';
  const thread = one('#thread');
  thread.insertAdjacentHTML('beforeend', postRow(posts.at(-1), posts.length - 1));
  thread.scrollTop = thread.scrollHeight;
  one('#line').value = '';
  one('#sample-form [type=submit]').disabled = true;
  one('#line').focus({ preventScroll: true });
  document.dispatchEvent(new Event('tour-content'));
  markChanged(say('Sent in demo', 'Сообщение отправлено в демо'));
};
panel.onchange = (e) => {
  if (e.target.id === 'sort') {
    sort = e.target.value;
    renderView();
    one('#sort').focus({ preventScroll: true });
    markChanged('');
  }
};
panel.onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.go) {
    selectView(d.go, true);
    return;
  }
  if (d.file) {
    filePreview(d.file, b);
    return;
  }
  if (d.like != null) {
    const post = posts[Number(d.like)];
    post.liked = !post.liked;
    b.setAttribute('aria-pressed', String(post.liked));
    b.lastChild.textContent = ' ' + (post.likes + Number(post.liked));
    markChanged(say('Reaction updated', 'Реакция изменена'));
    return;
  }
  if (d.walk != null) {
    const index = Number(d.walk);
    rsvp[index] = Number(d.response);
    const area = b.closest('.walk');
    for (const el of all('[data-response]', area)) el.setAttribute('aria-pressed', String(el === b));
    one('.attending', area).textContent =
      walks[index].rsvps + Number(rsvp[index] === 1) + ' ' + say('going', 'идут');
    markChanged(say('Response saved', 'Ответ сохранён'));
    return;
  }
  if (d.previewCall != null) calling = true;
  else if (b.id === 'speak') mic = !mic;
  else if (b.id === 'broadcast') share = !share;
  else if (b.id === 'hangup') {
    calling = share = mic = false;
  } else return;
  const id = b.id;
  renderView();
  const f = one(id && id !== 'hangup' ? '#' + id : calling ? '#speak' : '[data-preview-call]');
  f?.focus({ preventScroll: true });
  markChanged('');
};
one('#restart').onclick = () => {
  posts = originalPosts();
  document.dispatchEvent(new CustomEvent('tour-content', { detail: 'reset' }));
  draft = '';
  rsvp = [0, 0];
  calling = mic = share = false;
  sort = 'recent';
  selectView('chat', true);
  one('#restart').disabled = true;
  one('#tour-status').textContent = say('Demo reset', 'Демо сброшено');
};
function routeToTour() {
  const [target, l, product] = location.hash.slice(1).split('/');
  if (languages.includes(target)) {
    location.replace('docs/index.html' + location.hash);
    return;
  }
  if (target === 'tour') {
    if (languages.includes(l) && lang !== l) switchLanguage(l);
    if (products.includes(product)) selectView(product, false, false);
    tour.scrollIntoView({ block: 'start' });
  }
}
document.addEventListener('site-language', () => {
  for (const b of all('[data-dismiss]')) b.setAttribute('aria-label', say('Close', 'Закрыть'));
  selectView(view, false, location.hash.startsWith('#tour/'));
  install(profile);
});
addEventListener('hashchange', routeToTour);
view = products.includes(initial[2]) ? initial[2] : 'chat';
switchLanguage(languageHint || preference('lang', navigator.language.startsWith('ru') ? 'ru' : 'en'));
routeToTour();
