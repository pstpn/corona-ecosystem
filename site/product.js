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
  const row = (asset, name, desc, primary = false) =>
    `<a href="${baseRelease + asset}" class="package${primary ? ' suggested' : ''}"><span><strong>${name}</strong><small>${desc}</small></span>${svg('download')}</a>`;
  const labels = { darwin: 'Mac', windows: 'Windows', linux: 'Linux', mobile: say('Mobile', 'Телефон') };
  const link = (chapter, label) => `<a href="${guideURL('install/' + chapter)}">${label} ${svg('right')}</a>`;
  list.innerHTML = `<div role="tablist" id="os-options" aria-label="${say('Device', 'Устройство')}"></div><div role="tabpanel" id="binaries"></div>
    <p class="verify"><a href="${releaseURL}/tag/v@VERSION@">v@VERSION@ ${svg('external')}</a><a href="${baseRelease}sha256sums.txt">SHA-256</a></p>`;
  const section = one('#binaries');
  function select(id, focus = false) {
    tabs(one('#os-options'), Object.entries(labels), id, 'binaries', (v) => select(v, true));
    const previous = section.offsetHeight;
    const OS = id === 'darwin' ? 'macOS' : labels[id];
    const cpu = (arch) =>
      row(
        'corona-' + id + '-' + arch + '.zip',
        OS + ' · ' + (arch === 'amd64' ? 'x86-64' : 'ARM64'),
        (arch === 'arm64'
          ? id === 'darwin'
            ? 'Apple silicon'
            : 'Arm'
          : id === 'darwin'
            ? 'Intel'
            : 'Intel / AMD') + ' · ZIP',
        arch === 'amd64' && id !== 'darwin'
      );
    if (id === 'mobile')
      section.innerHTML = `<h3>${say('iPhone, iPad and Android', 'iPhone, iPad и Android')}</h3>
      <p>${say('Open your invitation in Safari or Chrome, then add Corona to your Home Screen.', 'Откройте приглашение в Safari или Chrome и добавьте Corona на главный экран.')}</p>
      ${link('mobile', say('How to join on a phone', 'Как войти с телефона'))}
      ${row('corona-android.apk', say('Download for Android', 'Скачать для Android'), 'Android 8+ · APK', true)}
      <p>${say('Source code', 'Исходный код')}</p>
      <div class="sources"><a href="${homeRepo}/tree/main/ios">iOS ${svg('external')}</a><a href="${homeRepo}/tree/main/android">Android ${svg('external')}</a></div>`;
    else if (id === 'darwin')
      section.innerHTML = `${row('corona-mac.zip', say('Download for Mac', 'Скачать для Mac'), 'macOS 14+ · Apple silicon & Intel', true)}
       <p>${say('Unzip the app and move it to Applications. If macOS blocks it, see the installation guide.', 'Распакуйте архив и перенесите Corona в «Программы». В инструкции описано, что делать, если macOS блокирует запуск.')}</p>
       ${link('mac', say('Mac installation guide', 'Как установить на Mac'))}
       <details class="server-files"><summary>${say('Server only', 'Только сервер')}${svg('down')}</summary><div>${cpu('arm64')}${cpu('amd64')}</div></details>`;
    else
      section.innerHTML = `<h3>${say('Portable server', 'Сервер из архива')}</h3>
      <p>${say('Choose the processor of the computer that will host your group.', 'Выберите процессор компьютера, на котором будет работать сервер.')}</p>
      ${cpu('amd64')}${cpu('arm64')}${link('portable', say('How to start the server', 'Как запустить сервер'))}`;
    if (focus) {
      one('#binaries-' + id).focus({ preventScroll: true });
      if (!reduce.matches) {
        const h = section.offsetHeight;
        section.getAnimations().forEach((a) => a.cancel());
        section.animate(
          [
            { opacity: 0.46, height: previous + 'px' },
            { opacity: 1, height: h + 'px' },
          ],
          { duration: 280, easing: 'cubic-bezier(.16,.76,.32,1)' }
        );
      }
    }
  }
  select(Object.hasOwn(labels, system) ? system : 'darwin');
  d.showModal();
  d.scrollTop = 0;
}
one('#downloads').addEventListener('close', () => {
  if (!one('#downloads').open) one('#packages').replaceChildren();
});
const download = one('.hero [data-download]');
download.setAttribute('aria-haspopup', 'dialog');
for (const link of [download, one('#get-corona')])
  link.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    choosePackage();
  });
for (const d of all('dialog')) {
  one('[data-dismiss]', d).onclick = () => dismissLayer(d);
  d.onclick = (event) => {
    if (event.target !== d) return;
    const r = d.getBoundingClientRect();
    if (
      event.clientX < r.left ||
      event.clientX > r.right ||
      event.clientY < r.top ||
      event.clientY > r.bottom
    )
      dismissLayer(d);
  };
}
let profile = { windows: 'local', linux: 'service', darwin: 'mac', mobile: 'mac' }[osName()];
let copyTimer;
function installMethods() {
  return {
    mac: {
      name: 'Mac',
      intro: say(
        'Download the Mac app for Apple silicon or Intel. It requires macOS 14 or later.',
        'Скачайте приложение для Mac с чипом Apple или Intel. Понадобится macOS 14 или новее.'
      ),
      steps: say(
        'Unzip the archive and drag Corona to Applications. Open Corona to join an existing server or create a group on your Mac.',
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
      shell: 'Linux · systemd',
      intro: say(
        'For a new server, verify and extract the Linux ZIP. Run these commands from the extracted folder to start Corona at boot.',
        'Проверьте и распакуйте архив на сервере. Для первой установки и автозапуска выполните команды из папки с программой.'
      ),
      command: [
        'sudo ./deploy/install.sh',
        'systemctl is-enabled corona.service',
        'systemctl is-active corona.service',
        '/usr/local/bin/corona check',
      ].join(' &&\n'),
      steps: say(
        'The check tests the local service. Set up HTTPS on your domain or public IP before inviting others.',
        'Проверка покажет локальный адрес. Перед отправкой приглашений настройте HTTPS для домена или публичного IP.'
      ),
      route: 'linux',
      link: say('Full systemd guide', 'Инструкция по systemd'),
    },
    compose: {
      name: 'Docker',
      shell: 'Compose + Caddy',
      intro: say(
        'Point a domain at your server. Open TCP ports 80 and 443 and replace the example hostname.',
        'Направьте домен на сервер, откройте TCP-порты 80 и 443 и замените адрес из примера своим.'
      ),
      command: [
        'git clone --branch v@VERSION@ --depth 1 ' + homeRepo + '.git',
        'cd corona-ecosystem',
        "printf '%s\\n' 'CORONA_DOMAIN=chat.example.org' > .env",
        'docker compose up -d --build --wait',
        'docker compose exec -T corona /corona check',
        'docker compose logs --tail=20 corona',
      ].join('\n'),
      steps: say(
        'Open the HTTPS link printed next to Connect. Use the private setup code from the log to create the first account.',
        'Откройте ссылку из строки Connect. Чтобы создать первый аккаунт, введите код из журнала. Не отправляйте его другим людям.'
      ),
      route: 'host/compose',
      link: say('Deployment guide', 'Инструкция для Docker'),
    },
  };
}

function installIntro(id, method) {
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
}

function installCommand(method) {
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
}

function install(id, focus = false) {
  profile = id;
  const methods = installMethods();
  const method = methods[id];
  const bar = one('#install-tabs');
  tabs(
    bar,
    Object.entries(methods).map(([key, option]) => [key, option.name]),
    id,
    'instructions',
    (v) => install(v, true)
  );
  bar.setAttribute('aria-label', say('Installation method', 'Способ установки'));
  if (focus) one('#instructions-' + id).focus({ preventScroll: true });

  installIntro(id, method);
  installCommand(method);
  const note = one('#install-note');
  note.textContent = method.steps + ' ';
  note.append(el('a', { href: guideURL(method.route) }, method.link));
  if (id === 'service')
    note.append(' · ', el('a', { href: guideURL('linux/private') }, say('SSH only', 'Только по SSH')));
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
  guide.href = guideURL(view);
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
    panel.animate(
      [
        { opacity: 0.55, transform: 'translate' + axis + '(' + Math.sign(delta) * 9 + 'px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 255, easing: 'cubic-bezier(.16,1,.3,1)' }
    );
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
    location.replace(guideURL(location.hash.slice(4), target));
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
switchLanguage(
  languageHint ||
    html.dataset.edition ||
    preference('lang', navigator.language.startsWith('ru') ? 'ru' : 'en')
);
routeToTour();
