const traceNames = [
  ['message', 'Message', 'Сообщение'],
  ['search', 'Search', 'Поиск'],
  ['call', 'Call', 'Звонок'],
];
function traceFlow(type, relay, query, response) {
  const t = choose;
  const text = (o) => JSON.stringify(o, null, 2);
  if (type === 'search') {
    const data = response.body;
    const c = data.coverage || {};
    return {
      title: t('Inside a search', 'Как работает поиск'),
      route: 'search',
      actors: [
        ['laptop', t('Client', 'Клиент')],
        ['host', 'Go'],
        ['wasm', 'Wasm'],
        ['shards', t('Shards', 'Шарды')],
      ],
      steps: [
        [
          0,
          1,
          'POST',
          t('Check the request', 'Проверка запроса'),
          t(
            'The server checks membership and accepts a query of up to 180 characters.',
            'Сервер проверяет участие в группе. В запросе может быть до 180 символов.'
          ),
          'search.go',
          text({ query, kind: 'all', related: true }),
        ],
        [
          1,
          2,
          'build()',
          t('Prepare the index', 'Подготовка индекса'),
          t(
            'The Rust module groups terms that appear together. The server reuses each space’s index until the content changes.',
            'Модуль на Rust объединяет слова, которые встречаются вместе. Индекс группы используется повторно до изменения данных.'
          ),
          'search/lib.rs',
          text({ documents: data.documents, cached: c.cached, source: c.source }),
        ],
        [
          2,
          3,
          'find()',
          t('Pick the shards', 'Выбор шардов'),
          t(
            'The router covers the query’s known terms, favoring shards with rarer terms first. These counts come from the embedded index.',
            'Алгоритм выбирает шарды так, чтобы покрыть известные слова запроса. Редкие слова имеют больший вес. Здесь показан результат локального индекса.'
          ),
          'search/lib.rs',
          text(c),
        ],
        [
          3,
          2,
          'BM25',
          t('Rank matches', 'Ранжирование'),
          t(
            'Remove duplicate candidates. Direct matches come first, followed by related results. Each hit carries a score and cosine similarity.',
            'Кандидаты объединяются без повторов. Прямые совпадения идут перед похожими. Каждая запись получает оценку и косинусную близость.'
          ),
          'search/lib.rs',
          text((data.results || []).slice(0, 3).map((r) => ({ id: r.id, score: r.score, cosine: r.cosine }))),
        ],
        [
          2,
          1,
          'top 48',
          t('Return the best hits', 'Лучшие совпадения'),
          t(
            'The module returns at most 48 rows. The server checks that the index revision is still current.',
            'Модуль возвращает до 48 строк. Сервер проверяет, не изменились ли данные группы.'
          ),
          'search.go',
          text({ total: data.total, first: data.results?.[0] || null }),
        ],
        [
          1,
          0,
          '200',
          t('Open a result', 'Открытие результата'),
          t(
            'The server checks membership again before returning each result. The sample uses the same Rust search module.',
            'Сервер снова проверяет участие в группе. Тип и ID указывают на исходную запись. Этот пример использует тот же модуль Rust локально.'
          ),
          'web/src/search.js',
          text(data.results?.slice(0, 2) || data),
        ],
      ],
    };
  }
  if (type === 'call') {
    const media = t(
      'Devices exchange encrypted audio and video. Signaling stays on the server.',
      'Устройства передают зашифрованные звук и видео. Сигнализация остаётся на сервере.'
    );
    const end = [
      0,
      1,
      'leave',
      t('Leave the call', 'Выход из звонка'),
      t(
        'Stop capture and close each peer connection. Corona releases the slot and revokes temporary relay access.',
        'Клиент выключает камеру и микрофон, затем закрывает соединения. Сервер освобождает место и отзывает временный доступ к ретранслятору.'
      ),
      'calls.go',
      'POST /rooms/2/call\n' + text({ action: 'leave', peer: '…', key: '…' }),
    ];
    return {
      title: t('How a call connects', 'Соединение звонка'),
      route: 'call',
      actors: [
        ['audio', t('Caller', 'Устройство 1')],
        ['host', 'Corona'],
        ['relay', 'TURN'],
        ['audio', t('Peer', 'Устройство 2')],
      ],
      steps: [
        [
          0,
          1,
          'join',
          t('Join the channel', 'Вход в канал'),
          t(
            'The server checks the channel, opens one slot for this account and returns the peer list and ICE settings.',
            'Сервер проверяет канал, выделяет одно место аккаунту и возвращает список участников и настройки ICE.'
          ),
          'calls.go',
          text({ action: 'join', device: 'browser-demo', mic: true, camera: false, screen: false }),
        ],
        [
          3,
          1,
          'join',
          t('Meet the other peer', 'Второй участник'),
          t(
            'The second device joins the same room. Up to six members can participate. One device joins per account.',
            'Второе устройство входит в тот же канал. В звонке участвуют до шести человек, по одному устройству на аккаунт.'
          ),
          'calls.go',
          text({ action: 'join', device: 'phone-demo', mic: true, camera: true, screen: false }),
        ],
        [
          1,
          3,
          'poll',
          t('Exchange signals', 'Обмен сигналами'),
          t(
            'Offers, answers and ICE candidates travel through the room’s signaling queue. Each device tests a route to its peer.',
            'Предложения, ответы и кандидаты ICE передаются через очередь сигнализации. Устройства проверяют доступные маршруты.'
          ),
          'web/src/rtc.js',
          'signal → poll\nSDP offer / answer\nICE candidates',
        ],
        ...(relay
          ? [
              [
                0,
                2,
                'TURN',
                t('Reach the relay', 'Доступ к TURN'),
                t(
                  'If direct paths fail, ICE can use a configured TURN allocation. Both endpoints still encrypt the media.',
                  'Если прямое соединение недоступно, ICE может выбрать настроенный сервер TURN. Медиа шифруются на устройствах.'
                ),
                'relay.go',
                t('Caller → TURN\nDTLS-SRTP', 'Устройство 1 → TURN\nDTLS-SRTP'),
              ],
              [
                2,
                3,
                'SRTP',
                t('Relay the media', 'Передача через TURN'),
                media,
                'relay.go',
                t('TURN → Peer\nSRTP', 'TURN → Устройство 2\nSRTP'),
              ],
            ]
          : [
              [
                0,
                3,
                'SRTP',
                t('Send media directly', 'Прямая передача'),
                media,
                'web/src/rtc.js',
                t('Caller ↔ Peer\nDTLS-SRTP', 'Устройство 1 ↔ Устройство 2\nDTLS-SRTP'),
              ],
            ]),
        end,
      ],
    };
  }
  const m = response.body;
  return {
    title: t('Follow a message', 'Путь сообщения'),
    route: 'sendMessage',
    actors: [
      ['laptop', t('Sender', 'Отправитель')],
      ['host', 'Corona'],
      ['sql', 'SQLite'],
      ['phone', t('Recipient', 'Получатель')],
    ],
    steps: [
      [
        0,
        1,
        'POST',
        t('Send the message', 'Отправка'),
        t(
          'The sender submits the text and a retry key. Corona checks the session, space membership and channel.',
          'Отправитель передаёт текст и ключ повтора. Corona проверяет сеанс, участие в группе и доступ к каналу.'
        ),
        'main.go',
        text({ text: query, client: 'trip-42' }),
      ],
      [
        1,
        2,
        'INSERT',
        t('Store one copy', 'Сохранение'),
        t(
          'A transaction saves the message. The client key is unique per sender. Retrying in the same room reuses the saved row.',
          'Транзакция сохраняет сообщение. Ключ повтора уникален для отправителя. Повторный запрос в том же канале возвращает сохранённую запись.'
        ),
        'schema.sql',
        'INSERT INTO messages\n  (room, user, text, created,\n   reply, client)\nVALUES (?, ?, ?, ?, ?, ?)',
      ],
      [
        2,
        1,
        'COMMIT',
        t('Commit the write', 'Подтверждение записи'),
        t(
          'The transaction commits before the server notifies other clients. The sender receives the full message.',
          'Сервер уведомляет остальных только после фиксации транзакции. Отправитель получает сообщение со всеми полями.'
        ),
        'chat.go',
        text(m),
      ],
      [
        1,
        3,
        'SSE',
        t('Notify the group', 'Уведомление группы'),
        t(
          'The recipient gets a message ID. Retrying with the same key sends no second notification.',
          'Получатель видит ID сообщения. При повторном запросе с тем же ключом сервер не дублирует уведомление.'
        ),
        'chat.go',
        'GET /api/v1/watch\n\ndata: ' +
          JSON.stringify({ kind: 'message', space: 1, room: m.room, id: m.id, actor: m.user }),
      ],
      [
        3,
        1,
        'GET',
        t('Fetch new rows', 'Загрузка изменений'),
        t(
          'The recipient requests messages after the last known ID. Reconnecting refreshes the channel.',
          'Получатель запрашивает сообщения после последнего известного ID. После разрыва клиент обновляет канал.'
        ),
        'web/src/chat.js',
        'GET /api/v1/spaces/1/rooms/2/messages?after=' + (m.id - 1),
      ],
      [
        1,
        3,
        '200',
        t('Read it on the phone', 'На экране телефона'),
        t(
          'The phone displays the new text in chronological order. Try sending different text.',
          'Телефон показывает новые сообщения по времени. Измените текст и повторите отправку.'
        ),
        'chat.go',
        text({ messages: [m], more: false }),
      ],
    ],
  };
}
let sendCount = 0;
function renderTrace(container, type, view = 'live') {
  const t = choose;
  const ctx = { type, view, offline: false, reconnected: false };
  const isCall = type === 'call',
    isSearch = type === 'search';
  let step = 0,
    running = false,
    timer,
    relay = false,
    flow;
  let draft = isSearch ? t('pier', 'маяка') : t('Meet at the north pier?', 'Встретимся у причала?');
  const board = tag('div', 'trace-board');
  const nav = tag('div', 'trace-nav');
  const steps = tag('div', 'trace-steps');
  const reader = localLink(t('System architecture', 'Архитектура системы'), 'structure');
  reader.prepend(symbol('structure'));
  nav.append(tag('h2', '', t('Diagrams', 'Схемы')), reader);
  const head = tag('div', 'trace-head'),
    title = tag('h1'),
    selector = tag('div', 'flow-tabs');
  const linkBox = tag('div', 'trace-heading');
  linkBox.append(title, headingActions('trace/' + type, language));
  for (const [key, en, ru] of traceNames) {
    const a = localLink(t(en, ru), 'trace/' + key);
    a.prepend(symbol({ message: 'protocol', search: 'search', call: 'calls' }[key]));
    selector.append(a);
    if (key === type) {
      a.setAttribute('aria-current', 'page');
      selector.append(steps);
    }
  }
  nav.append(selector);
  head.append(linkBox);
  board.append(head);
  container.append(nav, board);
  const frame = tag('div', 'trace-grid'),
    left = tag('div', 'drawing'),
    aside = tag('div', 'inspector');
  const stage = tag('div', 'sequence');
  const bar = tag('div', 'playback');
  const prev = hint(
    action('', () => go(step - 1)),
    t('Previous step', 'Назад')
  );
  prev.append(symbol('back'));
  const next = hint(
    action('', () => go(step + 1)),
    t('Next step', 'Вперёд')
  );
  next.append(symbol('arrow'));
  const play = action(
    '',
    () => {
      stop();
      if (step >= flow.steps.length - 1) step = 0;
      start();
    },
    'run play'
  );
  const playbackStatus = tag('span', 'trace-status');
  const controls = tag('div', 'player-buttons');
  controls.append(prev, play, next);
  const field = tag('div', 'trace-field');
  const input = tag('input', 'trial');
  const error = tag('span', 'trace-error');
  error.setAttribute('role', 'status');
  const info = tag('div', 'trace-info');
  info.setAttribute('aria-live', 'polite');
  const footer = tag('div', 'inspector-links');
  const views = switcher(
    [
      ['live', t('Live demo', 'Пример')],
      ['timeline', t('Timeline', 'По времени')],
      ['details', t('Inspect', 'Данные')],
    ],
    ctx.view,
    (value) => {
      ctx.view = value;
      const hash = '#' + language + '/trace/' + type + '/' + value;
      history.replaceState(null, '', hash);
      one('#trace-mode').href = hash;
      alternateChapter('trace/' + type + '/' + value);
      stop();
      show();
    },
    t('Diagram view', 'Вид схемы')
  );
  const commands = tag('div', 'trace-options');
  const connection = action(
    '',
    () => {
      const reconnect = ctx.offline;
      ctx.offline = !ctx.offline;
      ctx.reconnected = reconnect;
      update();
      go(reconnect ? 4 : 3);
    },
    'receiver-state'
  );
  commands.append(views);
  if (type === 'message') commands.append(connection);
  const scrubber = tag('input', 'trace-cursor');
  scrubber.type = 'range';
  scrubber.min = 0;
  scrubber.step = 1;
  scrubber.setAttribute('aria-label', t('Step', 'Шаг'));
  scrubber.oninput = () => go(Number(scrubber.value));
  bar.replaceChildren(controls, scrubber, playbackStatus);
  aside.append(info);
  left.append(commands, stage, bar);
  frame.append(left, aside);
  head.append(footer);
  board.append(field, error, frame);
  function update() {
    stop();
    step = 0;
    if (!ctx.answer) {
      ctx.answer = isCall
        ? null
        : isSearch
          ? exampleSpace.search({ query: draft, kind: 'all', related: true })
          : sampleSpace().message({ text: draft, client: 'trip-42' });
    }
    const answer = ctx.answer;
    flow = traceFlow(type, relay, draft, answer);
    if (type === 'message') {
      flow.steps[0][6] = JSON.stringify({ text: draft, client: ctx.client || 'trip-42' }, null, 2);
      if (ctx.offline) {
        flow.steps[3] = [
          1,
          3,
          'SSE',
          t('Wait for a connection', 'Ожидание сети'),
          t(
            'The server saved the message, but the recipient cannot receive a live event. Reconnect to load the channel.',
            'Сервер сохранил сообщение. Получатель без сети не видит событие. Восстановите соединение, чтобы обновить канал.'
          ),
          'chat.go',
          'GET /api/v1/watch\n' + t('Connection closed', 'Нет соединения'),
        ];
      } else if (ctx.reconnected) {
        flow.steps[3] = [
          3,
          1,
          'GET',
          t('Refresh the space', 'Обновить группу'),
          t(
            'After a disconnect, reload membership and the current space. The event stream does not replay missed updates.',
            'После разрыва клиент заново загружает список групп и открытую группу. Поток событий не повторяет пропущенные обновления.'
          ),
          'spaces.go',
          'GET /api/v1/me\nGET /api/v1/spaces/1',
        ];
        flow.steps[4][3] = t('Reload the channel', 'Обновить канал');
        flow.steps[4][4] = t(
          'The recipient loads the channel and recovers the missed message.',
          'Клиент загружает канал и находит пропущенное сообщение.'
        );
        flow.steps[4][6] = 'GET /api/v1/spaces/1/rooms/2/messages';
      }
      connection.textContent = ctx.offline
        ? t('Reconnect', 'Подключить')
        : t('Take recipient offline', 'Отключить получателя');
      connection.setAttribute('aria-pressed', String(ctx.offline));
    }
    Object.assign(ctx, { flow, result: answer?.body, relay, draft });
    title.textContent = flow.title;
    document.title = flow.title + ' · Corona';
    stage.replaceChildren();
    steps.replaceChildren();
    flow.steps.forEach(([, , , summary], i) => {
      const entry = action('', () => go(i), 'transfer');
      entry.append(tag('span', 'step-no', digits(i + 1)), tag('span', 'step-name', summary));
      entry.disabled = ctx.offline && i > 3;
      steps.append(entry);
    });
    makeDiagram(stage, ctx, go);
    reserve();
    const open = localLink(t('Open in API', 'Открыть в API'), 'api/' + flow.route);
    open.append(symbol('arrow'));
    footer.replaceChildren(open);
    show();
  }
  function reserve() {
    if (!stage.isConnected || !stage.clientWidth || !flow) return;
    stage.reserve?.();
    const ghost = tag('div', 'trace-info');
    ghost.style.visibility = 'hidden';
    ghost.setAttribute('aria-hidden', 'true');
    info.after(ghost);
    let max = 0;
    for (const [, , , heading, body] of flow.steps) {
      const title = tag('h2', '', heading);
      title.prepend(tag('span', 'trace-number', '00'));
      ghost.replaceChildren(title, tag('p', '', body));
      max = Math.max(max, ghost.offsetHeight);
    }
    ghost.remove();
    info.style.minHeight = max + 'px';
  }
  function show() {
    const n = flow.steps.length;
    const limit = ctx.offline ? 3 : n - 1;
    scrubber.max = String(limit);
    scrubber.value = String(step);
    scrubber.style.setProperty('--progress', (step * 100) / limit + '%');
    stage.dataset.view = ctx.view;
    stage.focusStep?.(step);
    const [, , , short, body] = flow.steps[step];
    scrubber.setAttribute('aria-valuetext', step + 1 + ' · ' + short);
    const label = tag('span', 'trace-number', digits(step + 1));
    const sectionTitle = tag('h2', '', short);
    sectionTitle.prepend(label);
    info.replaceChildren(sectionTitle, tag('p', '', body));
    all('.transfer', steps).forEach((el, i) => {
      el.setAttribute('aria-pressed', String(i === step));
      el.classList.toggle('past', i < step);
    });
    prev.disabled = step === 0;
    next.disabled = step === limit;
    playbackStatus.textContent = String(step + 1).padStart(2, '0') + ' / ' + String(n).padStart(2, '0');
    play.disabled = running;
    play.replaceChildren(
      symbol(step === limit ? 'reset' : 'play'),
      step === limit ? t('Replay', 'Повтор') : t('Play', 'Пуск')
    );
  }
  function go(to) {
    stop();
    step = Math.max(0, Math.min(ctx.offline ? 3 : flow.steps.length - 1, to));
    show();
  }
  function stop() {
    clearTimeout(timer);
    const refresh = running;
    running = false;
    if (refresh) show();
  }
  function tick() {
    show();
    if (step === (ctx.offline ? 3 : flow.steps.length - 1)) {
      stop();
      return;
    }
    timer = setTimeout(() => {
      step++;
      tick();
    }, 1850);
  }
  function start() {
    if (step === (ctx.offline ? 3 : flow.steps.length - 1)) step = 0;
    running = true;
    tick();
  }
  steps.onkeydown = (e) => {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    go(step + (e.key === 'ArrowDown' ? 1 : -1));
    all('.transfer', steps)[step].focus();
  };
  if (isCall) {
    const buttons = switcher(
      [
        ['direct', t('Direct', 'Напрямую')],
        ['relay', t('Via TURN', 'Через TURN')],
      ],
      'direct',
      (key) => {
        relay = key === 'relay';
        update();
        go(3);
      },
      t('Media path', 'Путь медиаданных')
    );
    field.append(tag('span', '', t('Media path', 'Медиаданные')), buttons);
  } else {
    const name = isSearch
      ? t('Search sample data', 'Поиск по примеру')
      : t('Message text', 'Текст сообщения');
    input.value = draft;
    input.maxLength = isSearch ? 180 : 240;
    input.setAttribute('aria-label', name);
    input.autocomplete = 'off';
    input.placeholder = name;
    const submit = () => {
      if (!input.value.trim()) {
        input.focus();
        error.textContent = t('Enter some text.', 'Введите текст.');
        return;
      }
      draft = input.value.trim();
      ctx.client = 'docs-' + ++sendCount;
      ctx.reconnected = false;
      ctx.answer = isSearch
        ? exampleSpace.search({ query: draft, kind: 'all', related: true })
        : exampleSpace.message({ text: draft, client: ctx.client });
      if (ctx.answer.status !== 200) {
        error.textContent = ctx.answer.body.error;
        return;
      }
      update();
      if (isSearch) go(5);
      else start();
    };
    const submitButton = action(
      isSearch ? t('Search', 'Найти') : t('Send', 'Отправить'),
      submit,
      'trial-submit'
    );
    submitButton.append(symbol('arrow'));
    input.oninput = () => error.replaceChildren();
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) submit();
    };
    field.append(input, submitButton);
  }
  update();
  let width = 0;
  const sizing = new ResizeObserver(([entry]) => {
    if (!entry || entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    reserve();
  });
  sizing.observe(stage);
  document.fonts.ready.then(reserve);
  if (ctx.view !== 'live') {
    alternateChapter('trace/' + type + '/' + ctx.view);
  }
  return () => {
    clearTimeout(timer);
    sizing.disconnect();
  };
}
