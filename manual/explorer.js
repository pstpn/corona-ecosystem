function readOperations(schema) {
  return Object.entries(schema.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([m, op]) => ({
      ...op,
      method: m.toUpperCase(),
      path,
      responses: Object.fromEntries(
        Object.entries(op.responses).map(([code, response]) => [
          code,
          response.$ref ? schema.components.responses[response.$ref.split('/').pop()] : response,
        ])
      ),
    }))
  );
}
function localized(op, key) {
  return choose(op[key], op['x-ru']?.[key] || op[key]);
}
function resolveSchema(t) {
  if (t?.$ref) return spec.components.schemas[t.$ref.split('/').pop()];
  return t;
}
function methodLabel(op) {
  return tag('span', 'verb ' + op.method.toLowerCase(), op.method);
}
function specDownload() {
  const link = anchor('OpenAPI 3.1', one('article a[download]').href, 'spec-link');
  link.download = 'corona-openapi.json';
  link.prepend(symbol('download'));
  return link;
}
function endpointPath(op, params) {
  const suffix = new URLSearchParams();
  for (const p of op.parameters)
    if (p.in === 'query' && params[p.name] !== undefined && params[p.name] !== '')
      suffix.set(p.name, params[p.name]);
  // Percent-encode shell-sensitive characters in path substitutions.
  return (
    '/api/v1' +
    op.path.replace(/{(\w+)}/g, (_, n) => encodeURIComponent(params[n] || '').replaceAll("'", '%27')) +
    (suffix.size ? '?' + suffix : '')
  );
}
function sampleCode(op, kind, path, raw) {
  const format = Object.keys(op.requestBody?.content || {})[0];
  const auth = op.security || spec.security;
  const token = auth.some((item) => item.Session)
    ? 'CORONA_TOKEN'
    : auth.some((item) => item.Connector)
      ? 'CORONA_MCP_TOKEN'
      : '';
  const base = op.path.startsWith('/local/') || op.path === '/demo' ? 'http://127.0.0.1:7474' : '';
  // The upload example sends route.txt. Audio measurements only apply to recordings.
  const headers = Object.fromEntries(
    op.parameters
      .filter((p) => p.in === 'header' && (op.operationId !== 'upload' || p.required))
      .map((p) => [p.name, String(p.example)])
  );
  if (auth.some((item) => item.Delivery)) headers['X-Hub-Signature-256'] = 'sha256=SIGNATURE';
  if (format) headers['Content-Type'] = format;
  const binary = format === 'application/octet-stream';
  const out = Object.keys(op.responses['200'].content)[0];
  const download = out === 'application/octet-stream' || out === 'application/zip';
  const q = JSON.stringify;
  const shell = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  if (kind === 'curl') {
    const lines = [
      'curl -sS' +
        (out === 'text/event-stream' ? ' -N' : '') +
        (op.method === 'GET' ? '' : ' -X ' + op.method) +
        ' "' +
        (base || '${CORONA_URL}') +
        path +
        '"',
    ];
    if (token) lines.push('-H "Authorization: Bearer $' + token + '"');
    for (const [name, v] of Object.entries(headers)) lines.push('-H ' + shell(name + ': ' + v));
    if (binary) lines.push('--data-binary @route.txt');
    else if (format) lines.push('--data-raw ' + shell(raw));
    if (download) lines.push('-o ' + (out === 'application/zip' ? 'space.zip' : 'attachment'));
    return lines.join(' \\\n  ');
  }
  if (kind === 'js') {
    const options = ['  method: ' + q(op.method)];
    if (binary) options.push("  body: new Blob(['Example route'])");
    else if (format) options.push('  body: ' + q(raw));
    if (token) headers.Authorization = 'Bearer $' + token;
    if (Object.keys(headers).length)
      options.push(
        '  headers: ' +
          q(headers, null, 2)
            .split('\n')
            .join('\n  ')
            .replace('"Bearer $' + token + '"', '"Bearer " + ' + token)
      );
    const read =
      out === 'text/event-stream'
        ? 'response.body.getReader()'
        : download
          ? 'await response.blob()'
          : out === 'application/json'
            ? 'await response.json()'
            : 'await response.text()';
    return (
      'const response = await fetch(' +
      (base ? q(base + path) : 'CORONA_URL + ' + q(path)) +
      ', {\n' +
      options.join(',\n') +
      '\n});\nif (!response.ok) throw new Error(await response.text());\nconst result = ' +
      read +
      ';\nconsole.log(result);'
    );
  }
  const imports = ['io', 'log', 'net/http', 'os', ...(format ? ['strings'] : [])]
    .map((v) => '  ' + q(v))
    .join('\n');
  const body = format ? 'strings.NewReader(' + q(binary ? 'Example route' : raw) + ')' : 'nil';
  const fields = Object.entries(headers).map(([k, v]) => '  req.Header.Set(' + q(k) + ', ' + q(v) + ')');
  if (token) fields.unshift('  req.Header.Set("Authorization", "Bearer "+os.Getenv(' + q(token) + '))');
  return [
    'package main',
    '',
    'import (',
    imports,
    ')',
    '',
    'func main() {',
    '  url := ' + (base ? q(base + path) : 'os.Getenv("CORONA_URL") + ' + q(path)),
    '  req, err := http.NewRequest(' + q(op.method) + ', url, ' + body + ')',
    '  if err != nil { log.Fatal(err) }',
    ...fields,
    '  res, err := http.DefaultClient.Do(req)',
    '  if err != nil { log.Fatal(err) }',
    '  defer res.Body.Close()',
    '  if res.StatusCode >= 400 { log.Fatal(res.Status) }',
    '  if _, err := io.Copy(os.Stdout, res.Body); err != nil { log.Fatal(err) }',
    '}',
  ].join('\n');
}
function apiDirectory(container, op) {
  const directory = tag('div', 'api-nav');
  const head = tag('div', 'api-nav-head');
  const caption = tag('div', 'api-directory-title');
  caption.append(choose('Endpoints', 'Методы'), tag('span', '', operations.length));
  const filterBox = tag('label', 'api-filter');
  const filter = tag('input');
  filter.type = 'search';
  filter.autocomplete = 'off';
  filter.maxLength = 90;
  filter.placeholder = choose('Filter endpoints', 'Фильтр методов');
  filter.setAttribute('aria-label', filter.placeholder);
  filterBox.append(symbol('search'), filter);
  const links = tag('div', 'endpoint-links');
  const footer = tag('div', 'api-nav-footer');
  footer.append(specDownload(), localLink(choose('Protocol', 'Протокол'), 'protocol'));
  head.append(caption, filterBox);
  directory.append(head, links, footer);
  const list = () => {
    const term = filter.value.trim().toLowerCase();
    links.replaceChildren();
    for (const group of spec.tags) {
      const label = choose(group.name, group['x-ru']);
      const entries = operations.filter(
        (a) =>
          a.tags[0] === group.name &&
          [label, a.summary, a['x-ru'].summary, a.operationId, a.method, a.path]
            .join(' ')
            .toLowerCase()
            .includes(term)
      );
      if (!entries.length) continue;
      const section = tag('div', 'endpoint-set');
      section.append(tag('h3', '', label));
      for (const entry of entries) {
        const a = localLink(localized(entry, 'summary'), 'api/' + entry.operationId);
        a.title = entry.method + ' ' + entry.path;
        a.prepend(methodLabel(entry));
        a.dataset.operation = entry.operationId;
        if (entry === op) a.setAttribute('aria-current', 'page');
        section.append(a);
      }
      links.append(section);
    }
    const count = all('a', links).length;
    one('span', caption).textContent = count;
    if (!count) links.append(tag('p', 'no-match', choose('No endpoints found', 'Ничего не найдено')));
    return count;
  };
  filter.oninput = list;
  filter.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      one('a', links)?.click();
    }
    if (e.key === 'Escape') {
      filter.value = '';
      list();
      directory.classList.remove('open');
      toggle.setAttribute('aria-expanded', 'false');
    }
  };
  const toggle = action(
    choose('All endpoints', 'Все методы'),
    () => {
      const open = directory.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
      if (open) filter.focus({ preventScroll: true });
    },
    'api-select'
  );
  toggle.append(symbol('down'));
  toggle.setAttribute('aria-expanded', 'false');
  list();
  container.append(toggle, directory);
  requestAnimationFrame(() => {
    const a = one('[aria-current]', links);
    if (!a) return;
    const rect = a.getBoundingClientRect(),
      outer = links.getBoundingClientRect();
    if (rect.top < outer.top || rect.bottom > outer.bottom)
      links.scrollTop += rect.top - outer.top - outer.height * 0.34;
  });
}
function renderApi(container, id) {
  const op = operations.find((v) => v.operationId === id);
  const interactive = !!op['x-interactive'],
    request = op.requestBody?.content;
  const body = request?.['application/json'];
  const original = body ? JSON.stringify(body.example, null, 2) : '';
  const inputs = op.parameters.filter((p) => p.in !== 'header');
  const schema = resolveSchema(body?.schema);
  const resultType = Object.keys(op.responses[200].content)[0];
  const outputSchema = op.responses[200].content[resultType].schema;
  const responseExample = op.responses[200].content[resultType].example;
  const page = tag('div', 'workbench');
  container.append(page);
  apiDirectory(page, op);
  const article = tag('div', 'api-article');
  page.append(article);
  const center = tag('div', 'operation-detail');
  const intro = tag('div', 'op-intro'),
    form = tag('div', 'op-inputs');
  center.append(intro);
  const group = spec.tags.find((t) => t.name === op.tags[0]);
  const pathKey = 'api/' + id;
  const crumb = tag('div', 'crumb', choose(group.name, group['x-ru']));
  crumb.append(headingActions(pathKey, language));
  const title = tag('h1', '', localized(op, 'summary'));
  document.title = title.textContent + ' · Corona API';
  const endpoint = tag('div', 'endpoint');
  const pathText = tag('code', '', '/api/v1' + op.path);
  endpoint.append(
    methodLabel(op),
    pathText,
    copyButton(() => pathText.textContent, choose('Copy path', 'Копировать путь'), true)
  );
  intro.append(crumb, title, endpoint, tag('p', 'intro-text', localized(op, 'description')));
  const attrs = tag('div', 'op-notes');
  const requires = op.security || spec.security;
  const auth = requires.some((v) => v.Session)
    ? choose('Session', 'Сеанс')
    : requires.some((v) => v.Connector)
      ? 'MCP'
      : requires.some((v) => v.Delivery)
        ? 'HMAC-SHA256'
        : op.path.startsWith('/local/')
          ? choose('Loopback', 'Локально')
          : op.path.startsWith('/feed/')
            ? choose('Private URL', 'Закрытая ссылка')
            : choose('No session', 'Без входа');
  const access = localLink(
    auth,
    'protocol/' +
      (op.path.startsWith('/local/') ? 'local' : op.tags[0] === 'Integrations' ? 'connections' : 'identity')
  );
  access.prepend(symbol(requires.length ? 'lock' : 'info'));
  attrs.append(access, fileLink(op['x-source']));
  const trace = { Messages: 'message', Search: 'search', Calls: 'call' }[group.name];
  if (trace) attrs.append(localLink(choose('Trace', 'Схема'), 'trace/' + trace, 'to-trace'));
  intro.append(attrs);
  const routeBar = tag('div', 'route-head');
  routeBar.append(crumb, attrs);
  intro.prepend(routeBar);
  const options = tag('details', 'parameters');
  const optionsTitle = tag('summary', '', choose('Edit parameters', 'Параметры'));
  optionsTitle.append(symbol('down'));
  options.append(optionsTitle);
  if (inputs.length) intro.append(options);
  const params = {},
    fields = [];
  const fieldGroup = (caption, parts, mode) => {
    if (!parts.length) return;
    const box = tag('div', 'field-group');
    box.append(tag('h2', '', caption));
    for (const p of parts) {
      const line = tag('div', 'param');
      const label = tag('div', 'param-desc');
      const h = tag('div', 'param-name');
      h.append(
        tag('code', '', p.name),
        tag('span', 'param-kind', p.schema.enum?.join(' | ') || p.schema.type || 'object')
      );
      if (p.required) h.append(tag('span', 'required', choose('Required', 'Обязательно')));
      label.append(h);
      const desc = choose(p.schema.description, p.schema['x-ru'] || p.schema.description);
      if (desc) label.append(tag('p', 'field-text', desc));
      else if (p.schema.maxLength)
        label.append(
          tag(
            'p',
            'field-text',
            choose('Maximum length ', 'До ') + p.schema.maxLength + choose(' characters', ' символов')
          )
        );
      line.append(label);
      if (mode === 'input') {
        const field = tag('input', 'arg-value');
        field.type = 'text';
        field.autocomplete = 'off';
        field.spellcheck = false;
        field.maxLength = 512;
        const numeric = p.schema.type === 'integer';
        if (numeric) field.inputMode = 'numeric';
        field.value = p.example ?? '';
        field.placeholder = p.required ? '1' : '—';
        field.setAttribute('aria-label', p.name);
        const change = () => {
          const val = field.value.trim();
          const valid =
            (!val && !p.required) ||
            (!!val && (!numeric || (/^[1-9]\d*$/.test(val) && Number.isSafeInteger(Number(val)))));
          const validEnum = !p.schema.enum || !val || p.schema.enum.includes(val);
          field.setAttribute('aria-invalid', String(!(valid && validEnum)));
          params[p.name] = numeric && val ? Number(val) : val || undefined;
        };
        field.oninput = () => {
          change();
          changed();
        };
        fields.push({ field, change, initial: field.value });
        line.append(field);
        change();
      } else if (mode === 'header') line.append(tag('code', '', p.example));
      box.append(line);
    }
    if (mode === 'input') options.append(box);
    else form.append(box);
  };
  fieldGroup(
    choose('Path parameters', 'Параметры пути'),
    inputs.filter((p) => p.in === 'path'),
    'input'
  );
  fieldGroup(
    choose('Query parameters', 'Параметры запроса'),
    inputs.filter((p) => p.in === 'query'),
    'input'
  );
  fieldGroup(
    choose('Headers', 'Заголовки'),
    op.parameters.filter((p) => p.in === 'header'),
    'header'
  );
  if (schema?.properties)
    fieldGroup(
      choose('Request body', 'Тело запроса'),
      Object.entries(schema.properties).map(([name, schemaItem]) => ({
        name,
        schema: schemaItem,
        required: schema.required?.includes(name),
      })),
      'info'
    );
  const codes = tag('div', 'codes');
  codes.append(tag('h2', '', choose('Responses', 'Ответы')));
  const errors = {
    200: 'Успешный запрос',
    400: 'Ошибка в запросе',
    401: 'Нужен вход',
    403: 'Доступ запрещён',
    404: 'Объект не найден',
    409: 'Конфликт',
    410: 'Звонок завершён',
    413: 'Слишком большой запрос',
    415: 'Неверный формат',
    429: 'Повторите позже',
  };
  for (const [code, info] of Object.entries(op.responses)) {
    if (code === 'default') continue;
    const b = action(
      choose(info.description, errors[code] || info.description),
      () => showSchema(code),
      'code-status'
    );
    b.prepend(tag('code', '', code));
    b.append(symbol('arrow'));
    codes.append(b);
  }
  form.append(codes);
  const right = tag('div', 'operation-example');
  const panel = tag('div', 'console');
  right.append(panel);
  article.append(center, right, form);
  const top = tag('div', 'code-head');
  const variants = [
    ...(body && interactive ? [['body', 'JSON']] : []),
    ['curl', 'cURL'],
    ['js', 'JavaScript'],
    ['go', 'Go'],
  ];
  let format = variants[0][0];
  const tabs = switcher(
    variants,
    format,
    (v) => {
      format = v;
      renderCode();
    },
    choose('Request format', 'Формат запроса')
  );
  const editor = tag('div', 'json-input');
  const back = tag('pre');
  back.setAttribute('aria-hidden', 'true');
  const edit = tag('textarea');
  edit.setAttribute('aria-label', choose('Edit sample JSON', 'Изменить JSON примера'));
  edit.spellcheck = false;
  edit.autocapitalize = 'off';
  edit.autocomplete = 'off';
  edit.maxLength = 65536;
  edit.value = original;
  editor.append(back, edit);
  const issue = tag('div', 'json-alert');
  issue.id = 'request-problem';
  issue.setAttribute('role', 'alert');
  edit.setAttribute('aria-describedby', issue.id);
  edit.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
  const codePre = tag('pre', 'api-code'),
    snippet = tag('code');
  codePre.append(snippet);
  const copy = copyButton(
    () => (format === 'body' ? edit.value : snippet.textContent),
    choose('Copy request', 'Копировать запрос'),
    true
  );
  top.append(tabs, copy);
  const toolbar = tag('div', 'run-bar');
  const note = tag(
    'div',
    'mode-note',
    interactive
      ? choose('Offline sandbox', 'Локальный пример')
      : choose('Reference only', 'Справочный пример')
  );
  note.prepend(symbol(interactive ? 'flask' : 'info'));
  const send = action(choose('Run example', 'Выполнить'), () => execute(false), 'run');
  send.append(symbol('play'));
  if (body)
    send.title =
      choose('Run example', 'Выполнить') +
      ' · ' +
      (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl') +
      ' Enter';
  const reset = hint(
    action(
      '',
      () => {
        exampleSpace = sampleSpace();
        edit.value = original;
        for (const { field, change, initial } of fields) {
          field.value = initial;
          change();
        }
        changed();
        execute(true);
        notify(choose('Example space reset', 'Учебная группа восстановлена'));
      },
      'restore'
    ),
    choose('Reset sample data', 'Восстановить учебные данные')
  );
  reset.append(symbol('reset'));
  toolbar.append(note);
  if (interactive) toolbar.append(reset, send);
  else toolbar.append(specDownload());
  panel.append(top, editor, issue, codePre, toolbar);
  const response = tag('div', 'response');
  const row = tag('div', 'code-head'),
    status = tag('span', 'http-status');
  status.setAttribute('role', 'status');
  const responseLabel = tag('span', 'response-title');
  const resp = tag('pre', 'api-output'),
    payload = tag('code');
  payload.tabIndex = 0;
  const copyResult = copyButton(() => payload.textContent, choose('Copy response', 'Копировать ответ'), true);
  row.append(responseLabel, status, copyResult);
  resp.append(payload);
  response.append(row, resp);
  const expand = hint(
    action(
      '',
      () => {
        const opened = response.classList.toggle('expanded');
        expand.setAttribute('aria-expanded', String(opened));
        hint(
          expand,
          opened
            ? choose('Collapse response', 'Свернуть ответ')
            : choose('Expand response', 'Развернуть ответ')
        );
      },
      'response-size'
    ),
    choose('Expand response', 'Развернуть ответ')
  );
  expand.setAttribute('aria-expanded', 'false');
  expand.append(symbol('down'));
  row.append(expand);
  panel.append(response);
  const explainer = tag('p', 'example-caption');
  right.append(explainer);
  if (interactive) {
    explainer.textContent = choose(
      'Runs in memory on this page. Refresh to clear the sample data.',
      'Работает в памяти этой страницы. Обновите её, чтобы сбросить данные.'
    );
    const follow = {
      sendMessage: 'listMessages',
      listMessages: 'search',
      search: 'sendMessage',
      createRoom: 'snapshot',
      updateSpace: 'snapshot',
      rsvp: 'snapshot',
      createEvent: 'snapshot',
      updateEvent: 'snapshot',
      profile: 'me',
      editMessage: 'listMessages',
      deleteMessage: 'listMessages',
      react: 'listMessages',
      markRead: 'snapshot',
      deleteEvent: 'snapshot',
    }[id];
    if (follow) {
      const other = operations.find((v) => v.operationId === follow);
      const link = localLink(localized(other, 'summary'), 'api/' + follow, 'follow');
      link.append(symbol('arrow'));
      right.append(link);
    }
  } else {
    explainer.textContent = choose(
      'Example code only. Replace placeholders in your own environment. Keep real credentials out of this page.',
      'Это образец кода. Замените примеры значений в своей среде. Не вводите здесь реальные данные доступа.'
    );
  }
  const env = tag('p', 'example-caption env-help');
  right.append(env);
  function renderCode() {
    const path = endpointPath(op, params);
    pathText.replaceChildren();
    for (const segment of path.split(/(?=[/?&])/)) {
      if (pathText.hasChildNodes()) pathText.append(tag('wbr'));
      pathText.append(segment);
    }
    const editing = format === 'body';
    codePre.hidden = editing;
    issue.hidden = !editing;
    editor.hidden = !editing;
    if (editing) {
      colorCode(back, edit.value + '\n', 'json');
      const lines = edit.value.split('\n').length;
      editor.style.setProperty('--rows', Math.max(4, Math.min(lines, 11)));
      if (back.scrollHeight > 0) back.scrollTo(edit.scrollLeft, edit.scrollTop);
    } else {
      let value = edit.value;
      if (body) {
        try {
          value = JSON.stringify(JSON.parse(value));
        } catch {}
      }
      colorCode(snippet, sampleCode(op, format, path, value), format);
    }
    const vars = [...new Set(snippet.textContent.match(/CORONA_(?:URL|MCP_TOKEN|TOKEN)\b/g) || [])];
    env.hidden = editing || !vars.length;
    env.textContent =
      (format === 'js'
        ? choose('Define constants', 'Определите константы')
        : choose('Environment variables', 'Переменные окружения')) +
      ' · ' +
      vars.join(', ');
  }
  function drawResponse(text, code, label) {
    responseLabel.textContent = label;
    status.textContent = String(code) + (Number(code) === 200 ? ' OK' : '');
    status.classList.toggle('failed', Number(code) >= 400);
    colorCode(payload, typeof text === 'string' ? text : JSON.stringify(text, null, 2), 'json');
    expand.hidden = payload.textContent.split('\n').length < 8;
    payload.scrollTop = 0;
    payload.scrollLeft = 0;
  }
  function showSchema(code) {
    const def = code === '200' ? outputSchema : op.responses[code].content['application/json'].schema;
    drawResponse(resolveSchema(def), code, choose('Response schema', 'Схема ответа'));
    if (response.getBoundingClientRect().bottom > innerHeight || response.getBoundingClientRect().top < 80)
      response.scrollIntoView({ block: 'center' });
  }
  function changed() {
    issue.textContent = '';
    edit.removeAttribute('aria-invalid');
    renderCode();
    if (interactive) {
      responseLabel.textContent = choose('Run to update', 'Обновите ответ');
      response.classList.add('outdated');
    }
  }
  function execute(preview) {
    response.classList.remove('outdated');
    if (!interactive) {
      drawResponse(
        responseExample ?? resolveSchema(outputSchema),
        200,
        responseExample !== undefined
          ? choose('Example', 'Пример')
          : choose('Response schema', 'Схема ответа')
      );
      return;
    }
    const badField = fields.find(({ field }) => field.getAttribute('aria-invalid') === 'true');
    if (badField) {
      options.open = true;
      badField.field.focus();
      drawResponse(
        {
          error:
            choose('Check parameter ', 'Проверьте параметр ') + badField.field.getAttribute('aria-label'),
        },
        400,
        choose('Input error', 'Ошибка ввода')
      );
      return;
    }
    let data;
    if (body) {
      try {
        data = JSON.parse(edit.value);
        edit.removeAttribute('aria-invalid');
        issue.textContent = '';
      } catch (error) {
        const index = Number(error.message?.match(/position (\d+)/i)?.[1] ?? edit.value.length);
        const line = Number(
          error.message?.match(/line (\d+)/i)?.[1] ?? edit.value.slice(0, index).split('\n').length
        );
        const invalid = choose(
          'Check the JSON on line ' + line + '.',
          'Проверьте JSON в строке ' + line + '.'
        );
        if (format !== 'body') one('[data-variant=body]', tabs)?.click();
        edit.setAttribute('aria-invalid', 'true');
        edit.focus({ preventScroll: true });
        edit.setSelectionRange(index, Math.min(edit.value.length, index + 1));
        issue.textContent = invalid;
        drawResponse({ error: invalid }, 400, choose('Invalid JSON', 'Ошибка JSON'));
        return;
      }
    }
    const target = preview && op.method !== 'GET' && id !== 'search' ? sampleSpace() : exampleSpace;
    const result = target.run(op, params, data);
    const name = preview
      ? choose('Example response', 'Пример ответа')
      : result.retry
        ? choose('Retry · same message', 'Повтор · без дубликата')
        : choose('Response', 'Ответ');
    drawResponse(result.body, result.status, name);
    if (!preview) {
      if (response.getBoundingClientRect().top > innerHeight - 115)
        response.scrollIntoView({ block: 'center' });
    }
  }
  edit.oninput = changed;
  edit.onscroll = () => {
    back.scrollTop = edit.scrollTop;
    back.scrollLeft = edit.scrollLeft;
  };
  edit.onkeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      execute(false);
    }
  };
  renderCode();
  execute(true);
}
