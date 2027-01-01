// Public HTTP contract and the offline explorer share this file.
import { version } from '../release/version.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const main = readFileSync(new URL('main.go', root), 'utf8');
const spec = {
  openapi: '3.1.0',
  info: {
    title: 'Corona HTTP API',
    version,
    description:
      'One server per origin. All timestamps are Unix milliseconds. Use a session cookie in the browser or a bearer token in native applications.',
    license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
  },
  servers: [{ url: '/api/v1' }],
  tags: [],
  paths: {},
  components: {
    securitySchemes: {
      Session: {
        type: 'http',
        scheme: 'bearer',
        description: 'Native session. Set X-Corona-Client to native when signing in.',
      },
      Browser: {
        type: 'apiKey',
        in: 'cookie',
        name: '__Host-corona',
        description:
          'HTTPS browser session. Loopback uses corona_session, private SSH tunnels use corona_tunnel and demo mode uses corona_demo.',
      },
      Connector: {
        type: 'http',
        scheme: 'bearer',
        description: 'Read-only integration issued to one space.',
      },
      Delivery: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Hub-Signature-256',
        description: 'HMAC-SHA256 of the original request body.',
      },
    },
    schemas: {},
  },
  security: [{ Session: [] }, { Browser: [] }],
};
const type = (type, extra = {}) => ({ type, ...extra });
const str = type('string'),
  int = type('integer', { format: 'int64' }),
  bool = type('boolean'),
  num = type('number');
const id = { ...int, minimum: 1 },
  time = { ...int, description: 'Unix milliseconds' };
const field = (s, en, ru) => ({ ...s, description: en, 'x-ru': ru });
const text = (max) => ({ ...str, minLength: 1, maxLength: max });
const opts = (...values) => ({ ...str, enum: values });
const nullable = (s) => ({ ...s, type: [s.type, 'null'] });
const array = (items) => ({ type: 'array', items });
const obj = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
});
const ref = (name) => ({ $ref: '#/components/schemas/' + name });
function schema(name, def) {
  spec.components.schemas[name] = def;
  return ref(name);
}
const json = 'application/json',
  bytes = 'application/octet-stream',
  ical = 'text/calendar';
const media = (schema, kind = json) => ({ [kind]: { schema } });
const prop = (name, schema, example, where = 'query', required = false) => ({
  name,
  in: where,
  required,
  schema,
  ...(example === undefined ? {} : { example }),
});
const header = (name, example, required = true) => prop(name, str, example, 'header', required);
const error = schema('Error', obj({ error: str }));
// Share the identical response schemas across operations and both offline guides.
const errorLabels = {
  Default: 'Request failed',
  400: 'Invalid request',
  401: 'Sign in again',
  403: 'Access denied',
  404: 'Item unavailable',
  409: 'Conflict',
  410: 'Call ended',
  413: 'Body too large',
  415: 'Unsupported content type',
  416: 'Requested video range is unavailable',
  429: 'Retry later',
  503: 'Source unavailable',
  504: 'Source timed out',
};
spec.components.responses = Object.fromEntries(
  Object.entries(errorLabels).map(([code, description]) => [
    'Error' + code,
    { description, content: media(error) },
  ])
);
const ok = schema('Success', obj({ ok: { const: true, type: 'boolean' } })),
  created = schema('Created', obj({ id }));
const account = schema('Account', obj({ id, handle: str, name: str }));
const session = schema('SignedIn', obj({ user: account, expires: time, token: str }, ['user', 'expires']));
const meta = schema(
  'Status',
  obj({
    name: str,
    version: str,
    signedIn: bool,
    demo: bool,
    publicURL: str,
    localDesktop: bool,
    privateTunnel: bool,
    wifi: bool,
    localTest: str,
    needsSetup: bool,
    setupCodeRequired: bool,
    maxUpload: int,
  })
);
const space = schema(
  'Space',
  obj({
    id,
    name: str,
    about: str,
    color: int,
    owner: int,
    created: time,
    peer: int,
    paused: int,
    pausedByMe: int,
    count: int,
    unread: int,
  })
);
const member = schema('Member', obj({ id, handle: str, name: str, joined: time }));
const channel = schema(
  'Channel',
  obj({ id, name: str, created: time, unread: int, lastRead: int, latest: int })
);
const durationMs = field(
  { type: 'integer', format: 'int32', minimum: 1, maximum: 2147483647 },
  'Audio duration in milliseconds, for display before playback.',
  'Длительность аудио в миллисекундах для показа до воспроизведения.'
);
const waveform = field(
  { ...str, contentEncoding: 'base64', minLength: 88, maxLength: 88, pattern: '^[A-Za-z0-9+/]{85}[AQgw]==$' },
  '64 normalized audio levels (0–255) in time order, encoded as padded standard Base64. Requires duration.',
  '64 нормированных уровня звука (0–255) по времени в стандартном Base64 с дополнением. Требуется длительность.'
);
const file = schema('File', {
  ...obj(
    {
      id,
      user: id,
      name: str,
      size: int,
      mime: str,
      created: time,
      voice: field(
        { type: 'boolean', const: true },
        'Show as a voice message in chat.',
        'Голосовое сообщение в чате.'
      ),
      durationMs,
      waveform,
    },
    ['id', 'user', 'name', 'size', 'mime', 'created']
  ),
  dependentRequired: { waveform: ['durationMs'] },
});
const event = schema(
  'Event',
  obj({
    id,
    user: id,
    title: str,
    location: str,
    details: str,
    start: time,
    end: time,
    created: time,
    updated: nullable(time),
    room: id,
  })
);
const rsvp = opts('going', 'maybe', 'declined');
const snapshot = schema(
  'Snapshot',
  obj({
    space,
    members: array(member),
    rooms: array(channel),
    files: array(file),
    events: array(event),
    responses: array(obj({ user: id, event: id, status: rsvp })),
  })
);
const messageFields = {
  id,
  user: id,
  room: id,
  name: str,
  handle: str,
  text: str,
  created: time,
  edited: nullable(time),
  file: nullable(id),
  event: nullable(id),
  reply: nullable(id),
  source: nullable(str),
  replyText: nullable(str),
  replyName: nullable(str),
  reactions: array(obj({ emoji: str, user: id })),
};
const message = schema(
  'Message',
  obj(
    {
      ...messageFields,
      client: field(
        str,
        'Retry key, returned only to the sender when provided.',
        'Ключ повтора виден только отправителю, если он указал его при отправке.'
      ),
    },
    Object.keys(messageFields)
  )
);
const match = schema(
  'Match',
  obj({
    kind: str,
    id,
    room: int,
    title: str,
    detail: str,
    date: int,
    related: bool,
    score: num,
    cosine: num,
  })
);
const result = schema(
  'SearchResult',
  obj(
    {
      results: array(match),
      documents: int,
      total: int,
      elapsedMicros: int,
      coverage: obj({
        shards: int,
        probed: int,
        sets: int,
        source: str,
        cached: bool,
        limited: bool,
        vectors: opts('off', 'indexing', 'ready', 'unavailable'),
      }),
    },
    ['results', 'documents', 'total', 'coverage']
  )
);
const peer = schema(
  'Peer',
  obj({
    id: str,
    name: str,
    user: int,
    mic: bool,
    camera: bool,
    screen: bool,
    splitVideo: bool,
    screenDetail: bool,
    cameraDetail: bool,
    raised: bool,
    switchRoute: bool,
    preferRelay: bool,
  })
);
const incoming = schema('IncomingCall', obj({ id: str, from: id, name: str, video: bool, expires: time }));
const roster = schema(
  'Roster',
  obj({
    limit: int,
    ringEnabled: bool,
    now: time,
    missed: array(obj({ id: str, room: id, space: id, label: str, name: str, at: time })),
    calls: array(
      obj({ id: str, room: id, space: id, label: str, since: time, peers: array(peer), incoming }, [
        'id',
        'room',
        'space',
        'label',
        'since',
        'peers',
      ])
    ),
  })
);
const pathIds = {
  space: 1,
  room: 2,
  message: 41,
  user: 3,
  event: 7,
  file: 8,
  view: 'VIEW_ID_12345678',
  offset: 0,
  link: 9,
  token: 'CALENDAR_TOKEN',
  hook: 'HOOK_ID',
};
const s = '/spaces/{space}',
  room = s + '/rooms/{room}',
  msg = s + '/messages/{message}',
  ev = s + '/events/{event}',
  publicAccess = [];
const native = header('X-Corona-Client', 'native', false);
let group;
function category(name, ru) {
  group = name;
  spec.tags.push({ name, 'x-ru': ru });
}
function op(
  method,
  path,
  operationId,
  summary,
  ru,
  description,
  translation,
  source,
  response = ok,
  options = {}
) {
  const {
    params = [],
    body,
    example,
    kind = json,
    out = json,
    security,
    sample,
    errors = [],
    interactive = false,
  } = options;
  const parameters = [...path.matchAll(/{(\w+)}/g)]
    .map(([, name]) => {
      const shape = name === 'offset' ? partOffset : typeof pathIds[name] === 'number' ? id : str;
      return prop(name, shape, pathIds[name], 'path', true);
    })
    .concat(params);
  const codes = new Set([
    ...(body ? [400, 415] : []),
    ...(security === undefined ? [401] : []),
    ...(path.startsWith(s) ? [403, 404] : []),
    ...errors,
  ]);
  const responses = {
    200: { description: 'Success', content: media(response, out) },
    default: { $ref: '#/components/responses/ErrorDefault' },
  };
  for (const n of codes) {
    if (!errorLabels[n]) throw Error('Missing response for status ' + n);
    responses[n] = { $ref: '#/components/responses/Error' + n };
  }
  const data = {
    tags: [group],
    operationId,
    summary,
    description,
    'x-ru': { summary: ru, description: translation },
    'x-source': source,
    parameters,
    responses,
  };
  if (security !== undefined) data.security = security;
  if (body)
    data.requestBody = {
      required: true,
      content: { [kind]: { schema: body, ...(example !== undefined ? { example } : {}) } },
    };
  if (sample !== undefined) responses[200].content[out].example = sample;
  if (interactive) data['x-interactive'] = true;
  (spec.paths[path] ??= {})[method.toLowerCase()] = data;
}
const post = (...a) => op('POST', ...a),
  get = (...a) => op('GET', ...a),
  del = (...a) => op('DELETE', ...a);
const auth = 'auth.go',
  spaces = 'spaces.go',
  chat = 'chat.go',
  events = 'events.go',
  calls = 'calls.go',
  drive = 'drive.go',
  links = 'integrations.go';
const exampleName = { name: 'Sender' },
  profile = obj({ name: text(48) });
const body = (body, example, extra = {}) => ({ body, example, ...extra });
const demo = { interactive: true };
const credentials = {
  handle: text(32),
  password: {
    ...str,
    format: 'password',
    writeOnly: true,
    description: '10 or more characters, up to 512 bytes.',
  },
};
const sign = { security: publicAccess, params: [native], errors: [429] };
category('Messages', 'Сообщения');
const draft = field(text(8000), 'Plain text, up to 8,000 characters.', 'Текст до 8 000 символов.');
const retry = field(
  str,
  'Unique per sender, up to 80 bytes. Reuse only for the same send.',
  'Уникальный ключ отправителя до 80 байт. Сохраните для повтора.'
);
post(
  room + '/messages',
  'sendMessage',
  'Send a message',
  'Отправить сообщение',
  'Write a message to a channel. Retries with the same client key return the original message in that channel.',
  'Отправляет сообщение в канал. Повторный запрос с тем же ключом client возвращает исходное сообщение.',
  chat,
  message,
  body(
    obj(
      {
        text: draft,
        client: retry,
        reply: field(id, 'Message in this channel.', 'Сообщение в этом канале.'),
      },
      ['text']
    ),
    { text: 'Meet at the north pier?', client: 'trip-42' },
    { ...demo, errors: [409] }
  )
);
get(
  room + '/messages',
  'listMessages',
  'Read a channel',
  'Прочитать канал',
  'Read up to 60 messages in chronological order. Use after for new messages and before for older history.',
  'Возвращает до 60 сообщений по времени. Параметр after загружает новые сообщения, before — историю.',
  chat,
  obj({ messages: array(message), more: bool }),
  { ...demo, params: [prop('after', id, 40), prop('before', id), prop('q', str)], errors: [400] }
);
op(
  'PATCH',
  msg,
  'editMessage',
  'Edit a message',
  'Изменить сообщение',
  'Only the author can edit an ordinary text message.',
  'Текстовое сообщение может изменить только автор.',
  chat,
  obj({ ok: { const: true, type: 'boolean' }, edited: time }),
  body(
    obj(
      {
        text: draft,
        previousEdit: field(
          { ...int, minimum: 0 },
          'The last edited timestamp, or 0 for an unedited message. A stale revision returns 409.',
          'Время последней правки или 0 для исходного текста. Для устаревшей версии сервер вернёт 409.'
        ),
      },
      ['text']
    ),
    { text: 'Meet at the east pier?' },
    { ...demo, errors: [409] }
  )
);
del(
  msg,
  'deleteMessage',
  'Delete a message',
  'Удалить сообщение',
  'The author or owner may remove the message. Linked files and events remain.',
  'Автор или владелец может удалить сообщение. Вложения и события сохранятся.',
  chat,
  ok,
  demo
);
post(
  msg + '/react',
  'react',
  'Set a reaction',
  'Изменить реакцию',
  'Set selected to true to add or false to remove. Without selected, the same emoji toggles.',
  'Передайте selected со значением true для добавления или false для удаления. Без selected повторное нажатие меняет состояние.',
  chat,
  obj({ ok: { type: 'boolean', const: true }, selected: bool }, ['ok']),
  body(
    obj({ emoji: opts('👍', '❤️', '🔥', '🙌', '😂', '✅'), selected: bool }, ['emoji']),
    { emoji: '🙌', selected: true },
    demo
  )
);
post(
  room + '/read',
  'markRead',
  'Mark as read',
  'Отметить прочитанным',
  'Move the read cursor forward to a message in this channel.',
  'Передвигает отметку прочтения вперёд до сообщения в канале.',
  chat,
  ok,
  body(obj({ last: id }), { last: 41 }, demo)
);
get(
  '/watch',
  'watch',
  'Watch for changes',
  'Следить за изменениями',
  'Keep the stream open and refresh the matching rows after each event. Reconnect with a fresh snapshot.',
  'По каждому событию обновляйте изменившиеся строки. После разрыва заново загрузите данные группы.',
  chat,
  str,
  { out: 'text/event-stream', sample: 'retry: 1800\ndata: {"kind":"ready"}\n\n' }
);
category('Search', 'Поиск');
const kinds = opts('all', 'message', 'file', 'event', 'person', 'channel');
post(
  s + '/search',
  'search',
  'Search a space',
  'Поиск в группе',
  'Search the current space with its Rust index. Enable related results for spelling, keyboard layout, local term relationships and optional multilingual matches.',
  'Ищет по индексу группы на Rust. Параметр related учитывает опечатки, раскладку и связи между словами. Если на сервере настроен поиск по смыслу, он также находит тексты на другом языке.',
  'search.go',
  result,
  body(
    obj(
      {
        query: field(text(180), 'Words to look for.', 'Текст запроса.'),
        kind: kinds,
        related: field(bool, 'Include related results.', 'Включить похожие результаты.'),
      },
      ['query']
    ),
    { query: 'pier', kind: 'all', related: true },
    { ...demo, errors: [409] }
  )
);
category('Server & accounts', 'Сервер и аккаунты');
get(
  '/status',
  'status',
  'Check server status',
  'Состояние сервера',
  'Read the version, bootstrap state and file limit before signing in.',
  'Возвращает версию, параметры регистрации и ограничение на размер файла.',
  auth,
  meta,
  { security: publicAccess, ...demo }
);
post(
  '/login',
  'login',
  'Sign in',
  'Войти',
  'Browser requests receive an HTTP-only cookie. Native clients request a bearer token with the native header.',
  'Браузер получает cookie HttpOnly. Клиент с заголовком X-Corona-Client: native получает токен.',
  auth,
  session,
  body(obj(credentials), { handle: 'sender', password: 'YOUR_PASSWORD' }, { ...sign, errors: [401, 429] })
);
post(
  '/register',
  'register',
  'Create an account',
  'Создать аккаунт',
  'Use a one-time invitation. The first owner supplies a space name and the setup code if required.',
  'Нужно одноразовое приглашение. Первый владелец указывает название группы и код настройки, если он требуется.',
  auth,
  session,
  body(
    obj({ ...credentials, name: text(48), invite: str, space: text(64), setup: str }, [
      'handle',
      'password',
      'name',
    ]),
    { ...exampleName, handle: 'sender', invite: 'INVITATION', password: 'YOUR_PASSWORD' },
    { ...sign, errors: [403, 409, 429] }
  )
);
get(
  '/me',
  'me',
  'Get your profile',
  'Открыть профиль',
  'List your spaces and the local pairing code when enabled.',
  'Возвращает ваши группы и код подключения, если включён локальный доступ.',
  spaces,
  obj({ user: account, spaces: array(space), nearby: str, serverUsage: bool }, ['user', 'spaces', 'nearby']),
  demo
);
get(
  '/server/usage',
  'serverUsage',
  'Server usage',
  'Нагрузка на сервер',
  'First account only. Aggregate activity and storage. CPU time is cumulative across cores.',
  'Только для первого аккаунта. Сводка нагрузки и объёма данных. Время процессора суммируется по ядрам.',
  'usage.go',
  obj({
    uptimeMs: int,
    cpuMs: nullable(int),
    memoryBytes: int,
    memoryKind: opts('rss', 'heap'),
    availableBytes: nullable(int),
    databaseBytes: int,
    uploadBytes: int,
    accounts: int,
    connected: int,
    spaces: int,
    messages: int,
    files: int,
    events: int,
    calls: int,
    participants: int,
    relayConfigured: bool,
    searchIndexes: int,
    searchLimit: int,
    pushConfigured: bool,
    pushAccepted: int,
    pushFailed: int,
    pushDropped: int,
  }),
  { errors: [403] }
);
op(
  'PATCH',
  '/me',
  'profile',
  'Rename your profile',
  'Изменить имя',
  'Update your display name across spaces on this server.',
  'Изменяет имя во всех группах этого сервера.',
  auth,
  ok,
  body(profile, exampleName, demo)
);
post(
  '/password',
  'changePassword',
  'Change password',
  'Сменить пароль',
  'Revoke all other sessions and integrations you created.',
  'Завершает остальные сеансы и отзывает созданные вами подключения.',
  auth,
  ok,
  body(
    obj({ current: str, password: credentials.password }),
    { current: 'OLD_PASSWORD', password: 'NEW_PASSWORD' },
    { errors: [403, 409, 429] }
  )
);
post(
  '/logout',
  'logout',
  'Sign out',
  'Выйти',
  'Revoke this session. Other devices stay signed in.',
  'Завершает текущий сеанс. Остальные устройства остаются подключены.',
  auth
);
category('Spaces', 'Группы');
const groupBody = obj(
  { name: text(64), about: { ...str, maxLength: 300 }, color: { type: 'integer', minimum: 0, maximum: 5 } },
  ['name']
);
const groupValue = { name: 'Harbor', about: 'Weekend sailing', color: 1 };
get(
  s,
  'snapshot',
  'Read a space',
  'Открыть группу',
  'Fetch members, channels, files, events and attendance in one request.',
  'Возвращает участников, каналы, файлы, события и ответы на приглашения.',
  spaces,
  snapshot,
  demo
);
post(
  '/spaces',
  'createSpace',
  'Create a space',
  'Создать группу',
  'Create a group with a general channel. The signed-in user becomes the owner.',
  'Создаёт группу с общим каналом. Вы становитесь владельцем.',
  spaces,
  created,
  body(groupBody, groupValue)
);
op(
  'PATCH',
  s,
  'updateSpace',
  'Update a space',
  'Изменить группу',
  'Replace the name, description and color as the group owner.',
  'Владелец меняет название, описание и цвет группы.',
  spaces,
  ok,
  body(groupBody, groupValue, demo)
);
post(
  s + '/rooms',
  'createRoom',
  'Create a channel',
  'Создать канал',
  'Everyone in the group can read the channel. Names must be unique within the group.',
  'Новый канал доступен всей группе. Название должно быть уникальным в этой группе.',
  spaces,
  created,
  body(obj({ name: text(48) }), { name: 'weather' }, { ...demo, errors: [409] })
);
post(
  s + '/direct',
  'directChat',
  'Open a direct chat',
  'Открыть личный чат',
  'Find or create the separate conversation shared by two members.',
  'Открывает или создаёт отдельную переписку двух участников.',
  'direct.go',
  created,
  body(obj({ user: id }), { user: 3 })
);
post(
  s + '/pause',
  'pauseChat',
  'Pause a direct chat',
  'Приостановить чат',
  'Both participants must resume before either can write.',
  'Чтобы продолжить переписку, оба участника должны снять паузу.',
  'direct.go',
  ok,
  body(obj({ paused: bool }), { paused: true })
);
del(
  s + '/members/{user}',
  'removeMember',
  'Leave or remove a member',
  'Выйти или удалить участника',
  'The owner can remove a member. Other members can leave by specifying their own ID.',
  'Владелец может удалить участника. Для выхода укажите свой ID.',
  spaces,
  ok,
  { errors: [409] }
);
get(
  s + '/export',
  'exportSpace',
  'Export a space',
  'Скачать архив',
  'The owner or a direct chat participant can download the records, calendar and attachments.',
  'Владелец группы или участник личного чата может скачать данные, календарь и вложения.',
  drive,
  { type: 'string', format: 'binary' },
  { out: 'application/zip' }
);
category('Invitations', 'Приглашения');
const ticket = obj({ invite: str }),
  invitation = { invite: 'INVITATION' };
post(
  s + '/invites',
  'invite',
  'Issue an invitation',
  'Создать приглашение',
  'One use within seven days. For HTTPS the QR encodes qrOrigin + /join# + invite. Share it privately.',
  'Одноразовое приглашение на семь дней. Для HTTPS в QR-коде записано qrOrigin + /join# + invite. Отправляйте лично.',
  spaces,
  obj({ invite: str, expires: time, mac: str, nearby: str, image: str, qrOrigin: str }, ['invite', 'expires'])
);
post(
  '/preview',
  'previewInvite',
  'Preview an invitation',
  'Проверить приглашение',
  'Check the group without consuming the invitation.',
  'Показывает группу, сохраняя приглашение действительным.',
  spaces,
  obj({ id, name: str, about: str, color: int }),
  body(ticket, invitation, { security: publicAccess, errors: [404] })
);
post(
  '/join',
  'join',
  'Join a group',
  'Вступить в группу',
  'Consume the invitation and add the current account to the group in one transaction.',
  'В одной транзакции погашает приглашение и добавляет аккаунт в группу.',
  spaces,
  created,
  body(ticket, invitation, { errors: [404, 409] })
);
del(
  s + '/invites',
  'revokeInvites',
  'Revoke invitations',
  'Отозвать приглашения',
  'Cancel all unused invitations to this group.',
  'Отменяет все неиспользованные приглашения в группу.',
  spaces
);
category('Files', 'Файлы');
const binary = { type: 'string', format: 'binary' };
const uploadBody = (reply) => ({
  kind: bytes,
  body: binary,
  params: [
    prop('name', text(200), 'route.txt', 'query', true),
    prop('room', id, 2, 'query', reply),
    prop('voice', opts('0', '1'), '0'),
    prop('X-Corona-Audio-Duration-Ms', durationMs, 2500, 'header'),
    prop('X-Corona-Audio-Waveform', waveform, Buffer.alloc(64).toString('base64'), 'header'),
  ],
  errors: [413],
});
post(
  s + '/files',
  'upload',
  'Upload a file',
  'Загрузить файл',
  'Send raw bytes up to 64 MiB. The room defaults to the first channel. Set voice=1 for a voice message. For any audio attachment, the sender can include measured duration and waveform headers. Invalid hints are ignored.',
  'Передайте до 64 МиБ в теле запроса. По умолчанию используется первый канал. Для голосового сообщения укажите voice=1. Для любого аудиофайла можно передать в заголовках измеренные длительность и форму волны. Сервер игнорирует некорректные значения.',
  drive,
  created,
  uploadBody(false)
);
post(
  msg + '/files',
  'uploadReply',
  'Reply with a file',
  'Ответить файлом',
  'Upload a file or voice message in reply to a message in the specified channel. A missing original or mismatched channel returns 400 and stores no file.',
  'Отправьте файл или голосовое в ответ на сообщение в указанном канале. Если оригинал удалён или канал не совпадает, сервер вернёт 400 и не сохранит файл.',
  drive,
  created,
  uploadBody(true)
);
get(
  s + '/files/{file}',
  'download',
  'Download a file',
  'Скачать файл',
  'Set preview to 1 to view supported media inline. Other types download as attachments.',
  'При preview=1 поддерживаемые медиа открываются в браузере. Остальные файлы скачиваются.',
  drive,
  binary,
  { out: bytes, params: [prop('preview', opts('0', '1'), '0')] }
);
del(
  s + '/files/{file}',
  'deleteFile',
  'Delete a file',
  'Удалить файл',
  'The uploader or owner can remove a file and its announcement.',
  'Автор или владелец может удалить файл и сообщение о загрузке.',
  drive
);
category('Events', 'События');
const eventFields = {
  title: text(120),
  start: time,
  end: time,
  location: { ...str, maxLength: 280 },
  details: { ...str, maxLength: 3000 },
};
const eventInput = { title: 'Sunset sail', start: 1802005200000, end: 1802008800000, location: 'North pier' };
post(
  s + '/events',
  'createEvent',
  'Create an event',
  'Создать событие',
  'Announce the event in a channel. The organizer is marked as going. Times are Unix milliseconds.',
  'Публикует событие в канале и отмечает участие организатора. Время в миллисекундах Unix.',
  events,
  created,
  body(obj({ ...eventFields, room: id }, ['title', 'start', 'end']), { ...eventInput, room: 2 }, demo)
);
op(
  'PUT',
  ev,
  'updateEvent',
  'Replace an event',
  'Изменить событие',
  'Replace the details as organizer or owner. The announcement stays in the original channel.',
  'Организатор или владелец меняет данные события. Объявление остаётся в исходном канале.',
  events,
  created,
  body(obj(eventFields, ['title', 'start', 'end']), eventInput, demo)
);
post(
  ev + '/rsvp',
  'rsvp',
  'Respond to an event',
  'Ответить на приглашение',
  'Set or replace your own attendance response.',
  'Сохраняет или меняет ваш ответ организатору.',
  events,
  ok,
  body(obj({ status: rsvp }), { status: 'going' }, demo)
);
del(
  ev,
  'deleteEvent',
  'Cancel an event',
  'Отменить событие',
  'The organizer or owner can cancel the event for every participant.',
  'Организатор или владелец отменяет встречу для всех участников.',
  events,
  ok,
  demo
);
get(
  s + '/calendar.ics',
  'calendar',
  'Download the calendar',
  'Скачать календарь',
  'Export all events as an iCalendar snapshot. For updates, create a subscription.',
  'Экспортирует все события в iCalendar. Для регулярных обновлений создайте подписку.',
  events,
  str,
  { out: ical }
);
get(
  ev + '/calendar.ics',
  'eventCalendar',
  'Download one event',
  'Скачать событие',
  'Import this meeting in a calendar application.',
  'Откройте скачанный файл в приложении календаря.',
  events,
  str,
  { out: ical }
);
category('Calls', 'Звонки');
get(
  '/calls',
  'liveCalls',
  'List live calls',
  'Активные звонки',
  'List calls visible to this account across all spaces.',
  'Показывает звонки, доступные этому аккаунту во всех группах.',
  calls,
  roster,
  demo
);
get(
  s + '/calls',
  'spaceCalls',
  'List calls in a space',
  'Звонки в группе',
  'List active calls and participants in this space only.',
  'Показывает звонки и участников в выбранной группе.',
  calls,
  roster,
  demo
);
const two = (items) => ({ ...array(items), minItems: 2, maxItems: 2 });
const sourceKind = opts('local', 'drive', 'youtube', 'vimeo', 'rutube', 'vk', 'timer');
const filmTypes = ['video/mp4', 'video/quicktime', 'video/webm'];
const filmSize = { ...id, maximum: Number.MAX_SAFE_INTEGER };
const partOffset = { ...int, minimum: 0, maximum: Number.MAX_SAFE_INTEGER, multipleOf: 524288 };
const playbackTime = { ...num, minimum: 0, maximum: 604800 };
const choiceState = schema(
  'CallChoice',
  nullable(
    obj(
      {
        id: str,
        question: text(160),
        options: two(obj({ label: str, file: id }, ['label'])),
        own: bool,
        voted: { ...int, enum: [0, 1, 2] },
        votes: int,
        eligible: int,
        closed: bool,
        counts: two(int),
        published: bool,
      },
      ['id', 'question', 'options', 'own', 'voted', 'votes', 'eligible', 'closed', 'published']
    )
  )
);
const videoState = schema(
  'CallWatch',
  nullable(
    obj(
      {
        id: str,
        kind: opts(...sourceKind.enum, 'stream'),
        countdown: { ...num, minimum: 0, maximum: 3 },
        size: filmSize,
        mime: opts(...filmTypes),
        source: str,
        displayName: str,
        owner: str,
        own: bool,
        playing: bool,
        position: playbackTime,
        duration: playbackTime,
        revision: int,
      },
      ['id', 'kind', 'source', 'owner', 'own', 'playing', 'position', 'duration', 'revision']
    )
  )
);
const filePage = obj({ files: array(obj({ id, name: str, mime: str, size: int })), more: bool });
const browseFiles = obj(
  { op: { const: 'files', type: 'string' }, filter: { ...str, maxLength: 200 }, before: id },
  ['op']
);
const choiceAction = schema('ChoiceAction', {
  oneOf: [
    browseFiles,
    obj({ op: opts('preview'), file: id }),
    obj({
      op: opts('start'),
      question: text(160),
      options: { oneOf: [two(obj({ label: text(80) })), two(obj({ file: id }))] },
    }),
    obj({ op: opts('vote'), id: str, option: { ...int, enum: [1, 2] } }),
    obj({ op: opts('close', 'clear'), id: str }),
    obj({ op: opts('publish'), id: str, language: opts('en', 'ru') }, ['op', 'id']),
  ],
});
const watchAction = schema('WatchAction', {
  oneOf: [
    browseFiles,
    obj(
      {
        op: opts('start'),
        kind: sourceKind,
        source: field(
          str,
          'Public video ID, Drive file ID or an empty string for local copies and shared timers.',
          'Идентификатор ролика, ID файла с Диска или пустая строка для локальных копий и общего таймера.'
        ),
        position: playbackTime,
        duration: playbackTime,
      },
      ['op', 'kind', 'source', 'position']
    ),
    obj(
      {
        op: opts('start'),
        kind: opts('stream'),
        source: opts(''),
        size: filmSize,
        mime: opts(...filmTypes),
        position: { ...num, const: 0 },
        duration: playbackTime,
      },
      ['op', 'kind', 'source', 'size', 'mime', 'position']
    ),
    obj({ op: opts('next'), id: str }),
    obj(
      {
        op: opts('sync'),
        id: str,
        revision: { ...int, minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 },
        position: playbackTime,
        playing: bool,
        duration: playbackTime,
      },
      ['op', 'id', 'revision', 'position', 'playing']
    ),
    obj({ op: opts('stop'), id: str }),
  ],
});
const signal = obj(
  {
    action: opts(
      'join',
      'poll',
      'media',
      'signal',
      'leave',
      'contacts',
      'choice',
      'watch',
      'keepalive',
      'ring',
      'hand',
      'decline',
      'dismiss',
      'link',
      'admit',
      'revoke',
      'transfer',
      'route'
    ),
    invite: str,
    user: id,
    raised: bool,
    switchRoute: bool,
    preferRelay: bool,
    device: text(80),
    platform: str,
    minutes: int,
    approval: bool,
    peer: str,
    key: str,
    to: str,
    data: type('object'),
    after: int,
    version: int,
    iceRevision: int,
    mediaRevision: int,
    mic: bool,
    camera: bool,
    screen: bool,
    splitVideo: bool,
    screenDetail: bool,
    cameraDetail: bool,
  },
  ['action']
);
signal.allOf = [
  ['choice', choiceAction],
  ['watch', watchAction],
].map(([action, data]) => ({
  if: { properties: { action: { const: action } } },
  then: obj({ data }),
}));
const together = {
  choiceEnabled: bool,
  choice: choiceState,
  watchEnabled: bool,
  watchStream: bool,
  watchTimer: bool,
  watch: videoState,
};
const callReply = {
  oneOf: [
    obj({ ticket: str, room: id, host: type('object') }),
    ok,
    obj({ members: array(obj({ id, name: str, handle: str, joined: time })) }),
    filePage,
    obj({ idle: { ...bool, const: true } }),
    obj({ offset: partOffset, limit: { ...id, maximum: 524288 } }),
    obj({ image: { ...str, pattern: '^data:image/jpeg;base64,' } }),
    { ...obj({ version: int, choice: choiceState }), additionalProperties: false },
    { ...obj({ version: int, watch: videoState }), additionalProperties: false },
    {
      ...obj({
        ...together,
        id: str,
        ringEnabled: bool,
        keepalive: bool,
        mediaRevision: int,
        iceRevision: int,
        outgoing: str,
        relayOnly: bool,
        peer: str,
        key: str,
        version: int,
        since: time,
        peers: array(peer),
        iceServers: array(type('object')),
      }),
      allOf: [
        obj({ videoRelay: obj({ port: { ...id, maximum: 65535 }, user: text(80), ticket: text(43) }) }, []),
      ],
    },
    obj(
      {
        ...together,
        choiceRemoved: str,
        version: int,
        peers: array(peer),
        outgoing: str,
        signals: array(obj({ seq: int, from: str, data: type('object') })),
        iceRevision: int,
        iceServers: array(type('object')),
      },
      ['version', 'peers', 'outgoing', 'signals', ...Object.keys(together)]
    ),
  ],
};
post(
  '/call-guest',
  'callGuest',
  'Join a single call as a guest',
  'Гостевой вход в один звонок',
  'Use the link ticket and a private random claim. Knock with a name, then join after admission. The claim is bound to this call only.',
  'Передайте ticket из ссылки и случайный claim. Сначала отправьте knock с именем, после допуска — join. Доступ ограничен звонком.',
  'guest_call.go',
  type('object'),
  body(
    obj(
      {
        ...signal.properties,
        action: opts('knock', 'join', 'poll', 'signal', 'media', 'hand', 'leave', 'keepalive'),
        room: id,
        name: str,
        claim: str,
        ticket: str,
      },
      ['action', 'room', 'ticket', 'claim']
    ),
    undefined,
    { security: publicAccess, errors: [403, 409, 410, 429] }
  )
);
post(
  room + '/call',
  'call',
  'Exchange call signals',
  'Сигнализация звонка',
  'Join with a device ID. Set splitVideo on join to negotiate separate camera and screen tracks with compatible peers. Send the returned peer and key on later calls. Poll from the last processed sequence. When join provides mediaRevision, increment it for each media state change and keep the same number on retries.',
  'При входе передайте device. Укажите splitVideo: true, если клиент поддерживает отдельные потоки камеры и экрана. В следующих запросах передавайте полученные peer и key. В after укажите номер последнего обработанного сигнала. Если join вернул mediaRevision, увеличивайте его при смене состояния медиа и сохраняйте при повторной отправке.',
  calls,
  callReply,
  body(
    signal,
    { action: 'join', device: 'browser-demo', mic: true, camera: false, screen: false, splitVideo: true },
    { errors: [409, 410, 429] }
  )
);
const playback = room + '/call/playback/{view}';
get(
  playback,
  'watchPlayback',
  'Read a shared video',
  'Посмотреть видео ведущего',
  'Request a single byte range from the current host. The viewing ID alone grants no access. The signed-in session must be in this call.',
  'Получите диапазон байтов видео ведущего. Требуется сеанс участника группы в этом звонке. Одного идентификатора просмотра недостаточно.',
  'playback.go',
  binary,
  {
    out: 'video/mp4',
    params: [header('Range', 'bytes=0-524287', false)],
    errors: [409, 410, 416, 429, 503, 504],
  }
);
const videoReplies = spec.paths[playback].get.responses;
videoReplies[200].content = Object.fromEntries(filmTypes.map((mime) => [mime, { schema: binary }]));
videoReplies[206] = {
  description: 'Requested range',
  content: videoReplies[200].content,
  headers: { 'Content-Range': { schema: str }, 'Accept-Ranges': { schema: str } },
};
post(
  playback + '/{offset}',
  'providePlayback',
  'Supply one requested video part',
  'Передать запрошенный фрагмент видео',
  'Only the current source can supply a part. Use the exact offset and limit returned by the next operation. The last part can be shorter than 512 KiB.',
  'Только ведущий может передать фрагмент. Передайте ровно столько байтов, сколько запросила операция next, с указанной позиции. Последняя часть может быть короче 512 КиБ.',
  'playback.go',
  ok,
  { kind: bytes, body: binary, errors: [409, 410, 413, 416, 429] }
);
category('Notifications', 'Уведомления');
get(
  '/notifications',
  'notificationOptions',
  'Check push support',
  'Проверить поддержку уведомлений',
  'Available providers and public application server key. Empty values mean foreground delivery only.',
  'Доступные службы и открытый ключ сервера. Без них оповещения работают в открытом приложении.',
  'notifications.go',
  obj({ web: str, apns: bool, fcm: bool })
);
const registration = obj(
  {
    device: text(100),
    platform: opts('apns', 'voip', 'web', 'fcm'),
    token: str,
    fid: str,
    subscription: obj({ endpoint: str, keys: obj({ p256dh: str, auth: str }) }),
    language: opts('en', 'ru'),
    calls: bool,
    messages: bool,
  },
  ['device', 'platform', 'language', 'calls', 'messages']
);
post(
  '/notifications',
  'registerNotifications',
  'Enable push notifications',
  'Включить уведомления',
  'Register this installation for the current session. Send subscription for web, fid for Android or token for Apple.',
  'Привяжите устройство к текущему сеансу. Передайте subscription для браузера, fid для Android или token для iOS.',
  'notifications.go',
  ok,
  body(registration, undefined, { errors: [409, 429] })
);
del(
  '/notifications',
  'removeNotifications',
  'Remove a notification device',
  'Отключить уведомления',
  'Remove subscriptions for this device and session. Signing out also removes them.',
  'Удалите подписки этого устройства в текущем сеансе. При выходе они удаляются автоматически.',
  'notifications.go',
  ok,
  body(obj({ device: text(100) }))
);
category('Integrations', 'Интеграции');
const integration = opts('calendar', 'github', 'mcp');
get(
  s + '/integrations',
  'integrations',
  'List integrations',
  'Список подключений',
  'Only the owner can list active connections. Credentials appear only at creation.',
  'Список доступен только владельцу. Данные для доступа показываются один раз при создании.',
  links,
  obj({
    integrations: array(
      obj({ id, kind: integration, label: str, created: time, expires: time, room: nullable(id) })
    ),
  }),
  { sample: { integrations: [] } }
);
post(
  s + '/integrations',
  'newIntegration',
  'Create an integration',
  'Создать подключение',
  'Owners can create up to 24 active connections. For GitHub, supply the channel ID and owner/repository as the label.',
  'Владелец может создать до 24 подключений. Для GitHub укажите канал и owner/repository в поле label.',
  links,
  obj({ id, kind: integration, expires: time, token: str, path: str, secret: str }, [
    'id',
    'kind',
    'expires',
  ]),
  body(
    obj({ kind: integration, label: text(144), room: id }, ['kind']),
    { kind: 'calendar', label: 'Sailing club' },
    { errors: [409] }
  )
);
del(
  s + '/integrations/{link}',
  'removeIntegration',
  'Revoke an integration',
  'Отключить интеграцию',
  'Invalidate the selected connection immediately.',
  'Сразу прекращает доступ по выбранному подключению.',
  links
);
get(
  '/feed/{token}.ics',
  'feed',
  'Read a calendar feed',
  'Подписка на календарь',
  'A private subscription URL grants read access until expiry or revocation. Keep the path out of logs.',
  'Закрытая ссылка даёт доступ до истечения срока или отзыва. Исключите путь из журналов.',
  links,
  str,
  { security: publicAccess, out: ical, errors: [404] }
);
post(
  '/github/{hook}',
  'githubHook',
  'Receive a GitHub event',
  'Событие из GitHub',
  'GitHub signs the original JSON body. Delivery IDs are deduplicated for 30 days. The body limit is 2 MiB.',
  'GitHub подписывает исходный JSON. Повторы проверяются по ID доставки в течение 30 дней. Лимит 2 МиБ.',
  links,
  ok,
  body(
    type('object'),
    { repository: { full_name: 'owner/repository' } },
    {
      params: [header('X-GitHub-Event', 'ping'), header('X-GitHub-Delivery', 'example-delivery')],
      security: [{ Delivery: [] }],
      errors: [403, 404, 413],
    }
  )
);
post(
  '/connector',
  'connector',
  'Call a read-only tool',
  'Вызвать инструмент MCP',
  'The stdio bridge uses a scoped token to read one space. Pass the tool name and its arguments.',
  'Коннектор stdio использует токен одной группы. Передайте имя инструмента и его аргументы.',
  'mcp.go',
  { oneOf: [obj({ items: array(type('object')) }), result] },
  body(
    obj({
      name: opts('corona_channels', 'corona_messages', 'corona_files', 'corona_events', 'corona_search'),
      arguments: type('object'),
    }),
    { name: 'corona_channels', arguments: {} },
    { security: [{ Connector: [] }], errors: [401], sample: { items: [{ id: 2, name: 'general' }] } }
  )
);
category('Local & demo', 'Локальный режим');
get(
  '/pair',
  'pair',
  'Get a pairing code',
  'Код подключения',
  'Available only with Nearby enabled. A pairing code without an invitation still requires sign-in.',
  'Доступно при включённом доступе по Wi-Fi. Код без приглашения требует входа.',
  'nearby.go',
  obj({ code: str, image: str }),
  { errors: [404] }
);
const local = { params: [header('X-Corona-Local', '1')], security: publicAccess, errors: [403, 404] };
post(
  '/local/sharing',
  'sharing',
  'Manage Wi-Fi sharing',
  'Доступ по Wi-Fi',
  'Loopback only. The first owner or the local launcher controls the network interface.',
  'Только на самом компьютере. Сетевой интерфейс выбирает первый владелец или приложение для Mac.',
  'desk.go',
  obj({ choices: array(type('object')), active: str, fixed: bool }),
  body(
    obj({ action: opts('status', 'start', 'stop'), ip: str }, ['action']),
    { action: 'status' },
    { ...local, security: spec.security, errors: [403, 409] }
  )
);
post(
  '/local/connect',
  'connect',
  'Connect to a host',
  'Подключиться к серверу',
  'On this computer, open a guest window using a pairing code or a saved host ID.',
  'Открывает локальное гостевое окно по коду или ID сохранённого сервера.',
  'desk.go',
  obj({ url: str }),
  body(obj({ code: str, id: str }, []), { id: 'HOST_ID' }, local)
);
post(
  '/local/recents',
  'recents',
  'List saved hosts',
  'Сохранённые серверы',
  'Read the host bookmarks saved by the local launcher.',
  'Показывает сохранённые на компьютере серверы.',
  'desk.go',
  obj({ recent: array(obj({ id: str, name: str, address: str })) }),
  body(obj({}), {}, local)
);
post(
  '/local/forget',
  'forget',
  'Forget a host',
  'Забыть сервер',
  'Remove the saved address and close its local window.',
  'Удаляет сохранённый адрес и закрывает гостевое окно.',
  'desk.go',
  ok,
  body(obj({ id: str }), { id: 'HOST_ID' }, local)
);
post(
  '/demo',
  'demo',
  'Enter the demo',
  'Войти в демо',
  'Only available on the disposable local demo server.',
  'Только на временном локальном сервере в режиме демо.',
  'demo.go',
  session,
  { security: publicAccess, params: [native] }
);

// Compare to the method and path in the router. The feed handler verifies its suffix.
const registered = [...main.matchAll(/route\("(\w+)", (base)?(?:\+?"([^"]*)")?, (?:true|false),/g)].map(
  ([, method, base, path]) => method + ' ' + (base ? s : '') + (path || '')
);
for (const [, suffix] of main.matchAll(/mux\.HandleFunc\("POST "\+prefix\+"(\/local\/[^"]+)"/g))
  registered.push('POST ' + suffix);
const entries = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.keys(methods).map(
    (method) => method.toUpperCase() + ' ' + path.replace('/feed/{token}.ics', '/feed/{token}')
  )
);
const missing = registered.filter((x) => !entries.includes(x)),
  extra = entries.filter((x) => !registered.includes(x));
if (missing.length || extra.length)
  throw Error('Missing ' + missing.join(', ') + ' · unregistered ' + extra.join(', '));
const specFile = new URL('manual/openapi.json', root);
const output = JSON.stringify(spec, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (readFileSync(specFile, 'utf8') !== output)
    throw Error('Refresh the specification with node scripts/api.mjs');
} else writeFileSync(specFile, output);
console.log(entries.length + ' API operations checked against main.go');
