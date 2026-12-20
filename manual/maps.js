// Use a single state for the live view, timeline and packet inspector.
const digits = (n) => String(n).padStart(2, '0');
Object.assign(symbols, {
  laptop: 'M4 5h16v12H4zM2 20h20',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
  sql: 'M4 6a8 3.5 0 0 0 16 0 8 3.5 0 0 0-16 0v12a8 3.5 0 0 0 16 0V6M4 12a8 3.5 0 0 0 16 0',
  wasm: 'M5 5h14v14H5zM9 9h6v6H9zM8 2v3m8-3v3m-8 14v3m8-3v3M2 8h3m-3 8h3m14-8h3m-3 8h3',
  files: 'M3 5h7l2 2h9v12H3z',
  chat: 'M4 4h16v13H9l-5 4zM8 9h8m-8 4h4',
  relay:
    'M8 7a7 7 0 0 0 0 10m8-10a7 7 0 0 1 0 10M5 4a11 11 0 0 0 0 16M19 4a11 11 0 0 1 0 16M12 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4',
  time: 'M12 3a9 9 0 1 1-9 9 9 9 0 0 1 9-9M12 7v5l4 2',
  toggle: 'M5 12h14M14 7l5 5-5 5',
});
function nodeIcon(key) {
  return key === 'host' ? one('.word img').cloneNode() : symbol(key);
}
function routeColor(type, i) {
  return {
    message: ['blue', 'green', 'green', 'pink', 'blue', 'pink'],
    search: ['blue', 'green', 'green', 'pink', 'pink', 'blue'],
    call: ['blue', 'pink', 'blue', 'green', 'green', 'pink'],
  }[type][i];
}
function bridge(label, active, direction, key) {
  const b = tag('div', 'bridge ' + key);
  b.dataset.direction = direction;
  b.classList.toggle('transit', active);
  b.append(tag('span', 'bridge-label', label));
  const line = tag('span', 'beam');
  line.append(tag('span', 'spark'));
  b.append(line);
  return b;
}
function device(icon, label, key) {
  const group = tag('div', 'sim-device ' + key);
  const heading = tag('div', 'device-heading', label);
  heading.prepend(symbol(icon));
  group.append(heading);
  return group;
}
function miniatureChat(label, isSender, stage, message, offline) {
  const t = choose;
  const arrived = stage === 5 && !offline;
  const group = device(isSender ? 'laptop' : 'phone', label, isSender ? 'blue' : 'pink');
  const window = tag('div', isSender ? 'mini-chat' : 'mini-chat mini-phone');
  const top = tag('div', 'mini-title', '# general');
  top.append(tag('span', 'availability', offline ? t('Offline', 'Нет сети') : t('Online', 'В сети')));
  if (offline) top.lastChild.classList.add('disconnected');
  const space = tag('div', 'mini-body');
  const history = tag('div', 'earlier');
  history.append(tag('i'), tag('i'));
  space.append(history);
  if (isSender || arrived) {
    const b = tag('div', 'bubble', message);
    b.title = message;
    space.append(b);
  } else {
    const b = tag(
      'div',
      'pending',
      offline
        ? t('Waiting for network', 'Ожидание сети')
        : stage === 3
          ? t('New message', 'Новое сообщение')
          : stage === 4
            ? t('Loading…', 'Загрузка…')
            : t('Waiting', 'Ожидание')
    );
    if (stage >= 3 && !offline) b.classList.add('notified');
    space.append(b);
  }
  const status = tag(
    'div',
    'mini-status',
    isSender
      ? stage < 2
        ? t('Sending…', 'Отправка…')
        : t('Saved', 'Сохранено')
      : arrived
        ? t('Delivered', 'Доставлено')
        : offline
          ? t('No connection', 'Нет подключения')
          : stage < 3
            ? t('Up to date', 'Нет новых')
            : t('Syncing…', 'Загрузка…')
  );
  if ((isSender && stage >= 2) || arrived) status.prepend(symbol('checks'));
  window.append(top, space, status);
  group.append(window);
  return group;
}
function liveMessage(area, ctx, step) {
  const t = choose;
  const { offline, draft, result, reconnected } = ctx;
  const stage = tag('div', 'message-stage live-stage');
  const sender = miniatureChat(t('Sender', 'Отправитель'), true, step, draft, false);
  const receiver = miniatureChat(t('Recipient', 'Получатель'), false, step, draft, offline);
  const server = tag('div', 'mail-server green');
  const head = tag('div', 'server-name', 'Corona');
  head.prepend(nodeIcon('host'));
  const db = tag('div', 'mini-store');
  const state = step < 1 ? t('Ready', 'Готова') : step === 1 ? t('Writing…', 'Запись…') : 'id ' + result.id;
  db.append(symbol('sql'), tag('strong', '', 'SQLite'), tag('span', 'store-state', state));
  if (step >= 2) db.classList.add('stored');
  const event = bridge(
    step === 1 ? 'INSERT' : step >= 2 ? 'COMMIT' : 'SQL',
    step === 1 || step === 2,
    step === 2 ? 'up' : 'down',
    'green'
  );
  server.append(head, event, db);
  const before = bridge(
    step < 2 ? 'POST' : '200 OK',
    step === 0 || step === 2,
    step < 2 ? 'right' : 'left',
    'blue'
  );
  const next = bridge(
    offline
      ? t('Offline', 'Нет сети')
      : step === 3
        ? reconnected
          ? t('Refresh', 'Сверка')
          : 'SSE'
        : step === 4
          ? 'GET'
          : step === 5
            ? '200 OK'
            : t('Updates', 'События'),
    step >= 3 && !offline,
    step === 4 ? 'left' : 'right',
    step === 4 ? 'blue' : 'pink'
  );
  if (offline) next.classList.add('blocked');
  stage.append(sender, before, server, next, receiver);
  area.replaceChildren(stage);
}
function liveSearch(area, ctx, step) {
  const t = choose;
  const { result, draft } = ctx;
  const { coverage, documents, results } = result;
  if (!coverage) {
    area.replaceChildren(tag('p', '', result.error));
    return;
  }
  const stage = tag('div', 'live-stage search-stage');
  const query = device('search', t('Query', 'Запрос'), 'blue');
  query.append(
    tag('div', 'query-word', draft),
    tag('span', 'part-note', documents + t(' documents', ' документов'))
  );
  const processor = device('wasm', t('Rust index', 'Индекс Rust'), 'green');
  const bars = tag('div', 'shard-grid');
  const count = Math.max(1, Math.min(coverage.shards, 32));
  for (let k = 0; k < count; k++) {
    const filled = coverage.shards <= 32 ? k < coverage.probed : k / 32 < coverage.probed / coverage.shards;
    bars.append(tag('i', filled && step >= 2 ? 'probed' : ''));
  }
  processor.append(
    bars,
    tag(
      'div',
      'part-note',
      step < 2
        ? t('Preparing…', 'Подготовка…')
        : coverage.probed + ' / ' + coverage.shards + t(' shards read', ' шардов')
    )
  );
  const hits = device('checks', t('Results', 'Результаты'), 'pink');
  const n = step >= 3 ? result.total : 0;
  hits.append(
    tag('b', 'hit-count', step >= 3 ? n : '…'),
    tag(
      'div',
      'part-note',
      n && results[0] ? results[0].detail || results[0].title : t('Matches', 'Совпадения')
    )
  );
  stage.append(
    query,
    bridge('POST', step < 2, 'right', 'blue'),
    processor,
    bridge('BM25', step >= 2, 'right', 'pink'),
    hits
  );
  area.replaceChildren(stage);
}
function liveCall(area, ctx, step) {
  const t = choose;
  const { relay } = ctx;
  const stage = tag('div', 'live-stage calling-stage');
  const last = relay ? 5 : 4,
    media = step >= 3 && step < last;
  function endpoint(key, name, joined, icon) {
    const panel = device(icon, name, key);
    const signal = tag('div', 'signal-line');
    for (let i = 0; i < 32; i++) {
      const bar = tag('i');
      bar.style.setProperty('--mag', String(0.14 + 0.8 * Math.abs(Math.sin(i * 0.47) * Math.cos(i * 0.81))));
      bar.style.animationDelay = -i * 0.084 + 's';
      signal.append(bar);
    }
    signal.classList.toggle('active', media);
    panel.append(
      signal,
      tag(
        'span',
        'part-note',
        step === last
          ? t('Left call', 'Звонок завершён')
          : !joined
            ? t('Waiting…', 'Ожидание…')
            : media
              ? t('Audio', 'Звук')
              : t('Joined', 'В звонке')
      )
    );
    return panel;
  }
  const status = tag('div', 'call-path green');
  const center = tag('div', 'server-name', media ? (relay ? 'TURN' : 'WebRTC') : 'Corona');
  center.prepend(nodeIcon(media ? (relay ? 'relay' : 'calls') : 'host'));
  status.append(
    center,
    tag(
      'span',
      'part-note',
      media ? (relay ? t('Relay', 'Через сервер') : t('Direct', 'Напрямую')) : t('Signaling', 'Сигнализация')
    )
  );
  stage.append(
    endpoint('blue', t('Caller', 'Устройство 1'), true, 'laptop'),
    bridge(
      media ? 'SRTP' : step === last ? 'leave' : 'join',
      media || step === 0 || step === last,
      media ? 'both' : 'right',
      media ? 'green' : 'blue'
    ),
    status,
    bridge(
      media ? 'SRTP' : step < 2 ? 'join' : 'poll',
      media || step === 1 || step === 2,
      media ? 'both' : step === 1 ? 'left' : 'right',
      media ? 'green' : 'pink'
    ),
    endpoint('pink', t('Peer', 'Устройство 2'), step >= 1, 'phone')
  );
  area.replaceChildren(stage);
}
function waterfall(area, ctx, step, go) {
  const t = choose,
    list = tag('div', 'timeline');
  const labels = ctx.flow.actors;
  const rows = ctx.flow.steps;
  const waits =
    ctx.type === 'message'
      ? [1, 0.09, 0.13, 1, 1, 1]
      : ctx.type === 'search'
        ? [1, 0.36, 0.15, 0.23, 0.09, 1]
        : rows.map((_, i) => (i === 2 ? 2 : 1));
  const span = waits.reduce((x, y) => x + y);
  let offset = 0;
  rows.forEach(([a, b, label, title], i) => {
    const row = action('', () => go(i), 'timing-line ' + routeColor(ctx.type, i));
    const permitted = !(ctx.offline && i >= 3);
    const heading = tag('span', 'timing-label');
    heading.append(
      tag('span', 'time-verb', ctx.offline && i === 3 ? t('Offline', 'Нет сети') : label),
      tag('span', 'timing-actors', labels[a][1] + ' → ' + labels[b][1])
    );
    const bar = tag('span', 'timing-track');
    const segment = tag('span', 'duration');
    segment.style.left = (offset / span) * 100 + '%';
    segment.style.width = (waits[i] / span) * 100 + '%';
    offset += waits[i];
    if (permitted) bar.append(segment);
    row.append(heading, bar);
    row.disabled = !permitted && i > 3;
    row.setAttribute('aria-pressed', String(i === step));
    row.title = title;
    list.append(row);
  });
  list.append(
    tag(
      'p',
      'time-note',
      t(
        'Illustrative timing. Select a row to inspect that step.',
        'Время условное. Выберите строку, чтобы открыть шаг.'
      )
    )
  );
  area.replaceChildren(list);
}
function packetInspector(area, ctx, step) {
  const t = choose;
  const [a, b, method, , , src, raw] = ctx.flow.steps[step];
  const top = tag('div', 'inspection-title ' + routeColor(ctx.type, step));
  const source = tag('div', 'inspection-from', ctx.flow.actors[a][1]);
  source.append(symbol('arrow'), ctx.flow.actors[b][1]);
  top.append(tag('code', '', method), source, fileLink(src));
  const code = tag('code');
  const pre = tag('pre', 'terminal');
  const frame = tag('div', 'code-box inspect-raw');
  const original = raw;
  colorCode(code, original, 'json');
  pre.append(code);
  const copy = copyButton(() => original, t('Copy', 'Копировать'), true);
  frame.append(pre, copy);
  const gloss = tag('div', 'glossary');
  const words = {
    id: t('Server-assigned identifier of the item.', 'Номер записи, который присвоил сервер.'),
    text: t('The text the sender submitted.', 'Текст сообщения отправителя.'),
    client: t('Reuse this retry key only for this message.', 'Ключ для повтора только этого сообщения.'),
    space: t('The group that received the update.', 'Группа, в которой произошло изменение.'),
    room: t('Channel inside the space.', 'Канал внутри группы.'),
    actor: t('Account that triggered the event.', 'Аккаунт, который вызвал событие.'),
    kind: t('Type of change or result.', 'Тип события или результата.'),
    query: t('Words passed to the index.', 'Слова для поиска по индексу.'),
    related: t('Allow matches beyond the exact terms.', 'Разрешает поиск похожих результатов.'),
    shards: t('Total shards in this index.', 'Всего шардов в индексе.'),
    probed: t('Number of shards visited by this query.', 'Сколько шардов проверено.'),
    documents: t('Records included in the search index.', 'Записи, включённые в индекс.'),
    score: t('Relevance score for this query.', 'Оценка релевантности для запроса.'),
    cosine: t('Cosine similarity with the query.', 'Косинусная близость к запросу.'),
    after: t('Only fetch entries after this ID.', 'Запросить строки после этого ID.'),
    action: t('Requested signaling operation.', 'Действие сигнализации.'),
    device: t('Client ID for this join attempt.', 'ID устройства для этой попытки входа.'),
    key: t('Private value used only during this call.', 'Закрытое значение только для этого звонка.'),
    peer: t('Endpoint within the active call.', 'Устройство в активном звонке.'),
  };
  const line = tag('p', 'explain-field');
  line.setAttribute('aria-live', 'polite');
  const tokens = [
    ...new Set(
      [...original.matchAll(/"([a-zA-Z]+)"\s*:/g)].map((m) => m[1]).filter((key) => Object.hasOwn(words, key))
    ),
  ];
  const select = (key) => {
    line.textContent = words[key];
    for (const child of gloss.children) child.setAttribute('aria-pressed', String(key === child.textContent));
    for (const field of all('.syn-field', pre))
      field.classList.toggle('field-focus', field.textContent === '"' + key + '"');
  };
  for (const key of tokens.slice(0, 7)) gloss.append(action(key, () => select(key)));
  if (gloss.firstChild) select(gloss.firstChild.textContent);
  area.replaceChildren(top, frame);
  if (tokens.length) area.append(gloss, line);
}
function makeDiagram(stage, ctx, go) {
  const render = { message: liveMessage, search: liveSearch, call: liveCall }[ctx.type];
  // Share a grid cell so the tallest view sets the height before any tab is selected.
  const panes = {};
  for (const id of ['live', 'timeline', 'details']) {
    const panel = tag('div', 'diagram-view');
    panel.dataset.view = id;
    panes[id] = panel;
    stage.append(panel);
  }
  let displayed = -1;
  // The hidden packet inspector also participates in grid sizing. Measure all
  // steps once at this width so changing the packet cannot move the controls.
  stage.reserve = () => {
    const holder = tag('div', 'diagram-view');
    holder.dataset.view = 'details';
    holder.setAttribute('aria-hidden', 'true');
    holder.inert = true;
    stage.append(holder);
    let height = 0;
    for (let i = 0; i < ctx.flow.steps.length; i++) {
      packetInspector(holder, ctx, i);
      height = Math.max(height, holder.offsetHeight);
    }
    holder.remove();
    panes.details.style.minHeight = height + 'px';
  };
  stage.focusStep = (step) => {
    if (displayed !== step) {
      const keyboardFocus = one('.timing-line:focus-visible', panes.timeline);
      displayed = step;
      render(panes.live, ctx, step);
      waterfall(panes.timeline, ctx, step, go);
      packetInspector(panes.details, ctx, step);
      if (keyboardFocus) one('[aria-pressed=true]', panes.timeline)?.focus({ preventScroll: true });
    }
    for (const [id, panel] of Object.entries(panes)) {
      panel.inert = id !== ctx.view;
      panel.setAttribute('aria-hidden', String(id !== ctx.view));
    }
  };
}

// Separate the application boundary from the resources it owns.
function componentMap(nodes) {
  const t = choose;
  const plane = tag('div', 'component-map node-view');
  const captions = [
    t('Browser & apps', 'Веб и приложения'),
    t('Go server', 'Сервер Go'),
    'GitHub · MCP · ICS',
    t('Database', 'База данных'),
    'objects/',
    t('Search index', 'Индекс поиска'),
  ];
  const accents = ['blue', 'blue', 'pink', 'green', 'green', 'pink'];
  const buttons = nodes.map(([icon, name], i) => {
    const b = action('', null, 'node-control ' + accents[i]);
    b.dataset.node = i;
    const label = tag('div', '');
    label.append(tag('b', '', name), tag('span', '', captions[i]));
    b.append(nodeIcon(icon), label);
    return b;
  });
  const group = (ids) => {
    const col = tag('div', 'node-stack');
    for (const n of ids) col.append(buttons[n]);
    return col;
  };
  const left = bridge('HTTPS', false, 'both', 'blue');
  const right = bridge(t('Local', 'Локально'), false, 'both', 'green');
  plane.append(group([0, 2]), left, group([1]), right, group([3, 4, 5]));
  const pick = (i) => {
    buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
    left.classList.toggle('transit', i <= 2);
    right.classList.toggle('transit', i >= 3 || i === 1);
    one('.bridge-label', left).textContent = i === 2 ? 'HTTP' : i === 0 ? 'HTTPS · SSE' : 'HTTPS';
    one('.bridge-label', right).textContent = ['SQL', 'File I/O', 'Wasm'][i - 3] || t('Local', 'Локально');
    left.dataset.direction = 'both';
    right.dataset.direction = i === 5 ? 'right' : 'both';
  };
  return { plane, buttons, pick };
}
function architecture(article, lead) {
  if (one('.blueprint', lead)) return;
  const t = choose;
  const nodes = [
    [
      'laptop',
      t('Clients', 'Клиенты'),
      t('Web, Mac and mobile', 'Браузер, Mac и телефоны'),
      t(
        'Every client uses the same HTTP API. The web client listens for changes over a server-sent event stream.',
        'Клиенты используют один HTTP API. Веб-клиент получает уведомления об изменениях через поток SSE.'
      ),
      'web/src/app.js',
      'trace/message',
    ],
    [
      'host',
      'Corona',
      t('One Go process', 'Один процесс Go'),
      t(
        'Go serves the web client, checks access and handles real-time updates. Calls use it to exchange connection details.',
        'Go раздаёт веб-клиент, проверяет права доступа и передаёт обновления. Во время звонков он отвечает за сигнализацию.'
      ),
      'main.go',
      'host',
    ],
    [
      'chat',
      t('Integrations', 'Интеграции'),
      t('Per-space access', 'Доступ на уровне группы'),
      t(
        'Calendar feeds, signed GitHub events and the read-only MCP connector use separate grants.',
        'Подписка на календарь, подписанные события GitHub и коннектор MCP используют независимые права доступа.'
      ),
      'integrations.go',
      'connect',
    ],
    [
      'sql',
      'SQLite',
      t('Persistent records', 'Данные на диске'),
      t(
        'Accounts, channels, messages and events share a database in WAL mode. Run one active server per data directory.',
        'Аккаунты, каналы, сообщения и события хранятся в базе SQLite в режиме WAL. Для каталога данных нужен один активный сервер.'
      ),
      'schema.sql',
      'data/backups',
    ],
    [
      'files',
      t('Files', 'Файлы'),
      t('Original uploads', 'Исходные файлы'),
      t(
        'The objects directory holds the original bytes. File names, types and owners live in SQLite. Back up both together.',
        'В каталоге objects хранятся сами файлы. Имена, типы и авторы записаны в SQLite. Скопируйте их вместе.'
      ),
      'drive.go',
      'data/backups',
    ],
    [
      'wasm',
      'Rust',
      t('Search in memory', 'Поиск в памяти'),
      t(
        'Each space has its own search index. The server keeps recent indexes in memory. Adjust the cache with -search-indexes.',
        'У каждой группы свой индекс. Сервер держит в памяти недавно использованные индексы. Размер кеша задаёт параметр -search-indexes.'
      ),
      'search/lib.rs',
      'trace/search',
    ],
  ];
  const target = componentMap(nodes);
  const box = tag('div', 'blueprint');
  lead.append(box);
  const image = one('img[data-dark]', lead);
  const notes = tag('div', 'map-inspect');
  box.append(target.plane);
  box.append(notes);
  const orig = image?.closest('p');
  if (orig) {
    orig.hidden = true;
  }
  const detail = (i) => {
    target.pick(i);
    const item = nodes[i];
    const header = tag('div', 'map-top');
    header.append(tag('span', 'map-part', item[1]));
    if (image) {
      const large = action(t('Full diagram', 'Общая схема'), () => image.click());
      large.append(symbol('external'));
      header.append(large);
    }
    const links = tag('div', 'map-jumps');
    const jump = localLink(
      item[5].startsWith('trace/') ? t('Play trace', 'Запустить схему') : t('Read more', 'Подробнее'),
      item[5]
    );
    jump.append(symbol('arrow'));
    links.append(fileLink(item[4]), jump);
    notes.replaceChildren(header, tag('strong', 'map-title', item[2]), tag('p', '', item[3]), links);
  };
  target.buttons.forEach((b, i) => (b.onclick = () => detail(i)));
  detail(1);
}

const database = JSON.parse(one('#model').textContent);

// The explorer only reads the metadata from the checked-in SQL schema.
function tableExplorer(article, selected) {
  const area = one('[data-jump="database"]', article);
  let browser = one('.schema', area);
  if (!browser) {
    const t = choose;
    browser = tag('div', 'schema');
    const header = tag('div', 'schema-tools');
    const label = tag('label', '', t('Table', 'Таблица'));
    const picker = tag('select');
    for (const name of Object.keys(database.tables)) {
      const opt = tag('option', '', name);
      opt.value = name;
      picker.append(opt);
    }
    label.append(picker);
    header.append(label, fileLink('schema.sql'));
    const output = tag('div', 'schema-content');
    browser.append(header, output);
    const jump = (name) => {
      browser.renderTable(name);
      const route = 'structure/database/' + name;
      history.replaceState(null, '', '#' + language + '/' + route);
      lastGuide = route;
      alternateChapter(route);
      picker.focus({ preventScroll: true });
    };
    picker.onchange = () => jump(picker.value);
    const targetButton = (name, title) => {
      const node = action(title, () => jump(name), 'schema-ref');
      node.dataset.table = name;
      node.append(symbol('arrow'));
      return node;
    };
    browser.renderTable = (name) => {
      if (!Object.hasOwn(database.tables, name)) name = 'messages';
      picker.value = name;
      const model = database.tables[name];
      const grid = tag('table', 'columns');
      grid.setAttribute('aria-label', name);
      const row = grid.createTHead().insertRow();
      for (const field of [t('Column', 'Поле'), t('Type', 'Тип'), t('Constraints', 'Ограничения')]) {
        const heading = tag('th', '', field);
        heading.scope = 'col';
        row.append(heading);
      }
      const body = grid.createTBody();
      for (const [field, type, pk, required] of model.columns) {
        const column = body.insertRow();
        const head = tag('th', '', field);
        head.scope = 'row';
        column.append(head);
        column.insertCell().textContent = type;
        column.insertCell().textContent =
          [
            pk ? 'PK' + (model.columns.filter((c) => c[2]).length > 1 ? ' ' + pk : '') : '',
            required ? 'NOT NULL' : '',
          ]
            .filter(Boolean)
            .join(' · ') || '—';
      }
      const links = tag('div', 'schema-relations');
      if (model.unique.length) {
        links.append(tag('b', '', 'UNIQUE'));
        for (const keys of model.unique) links.append(tag('code', '', keys.join(', ')));
      }
      if (model.foreign.length) {
        links.append(tag('b', '', t('Foreign keys', 'Внешние ключи')));
        for (const rel of model.foreign) {
          const line = tag('div', 'schema-link');
          line.append(
            tag('code', '', rel.from.join(', ')),
            symbol('arrow'),
            targetButton(rel.table, rel.table + ' (' + rel.to.join(', ') + ')'),
            tag('small', '', 'ON DELETE ' + rel.delete)
          );
          links.append(line);
        }
      }
      const inbound = Object.entries(database.tables).filter(([, other]) =>
        other.foreign.some((rel) => rel.table === name)
      );
      if (inbound.length) {
        links.append(tag('b', '', t('Referenced by', 'На таблицу ссылаются')));
        const back = tag('div', 'schema-back');
        for (const [id] of inbound) back.append(targetButton(id, id));
        links.append(back);
      }
      output.replaceChildren(grid, links);
    };
    area.append(browser);
  }
  browser.renderTable(selected);
}
