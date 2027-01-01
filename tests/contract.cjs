// Check the offline examples against a disposable server using only local addresses.
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

const binary = path.resolve(process.env.CORONA_BINARY || 'build/corona');
const spec = JSON.parse(execFileSync(binary, ['openapi']));
const operations = new Map();
for (const [url, methods] of Object.entries(spec.paths)) {
  for (const [method, op] of Object.entries(methods)) {
    assert(!operations.has(op.operationId), 'Duplicate operation');
    assert(fs.existsSync(op['x-source']), op['x-source']);
    for (const item of Object.values(op.responses)) {
      if (item.$ref) {
        assert(item.$ref.startsWith('#/components/responses/'));
        const definition = spec.components.responses[item.$ref.split('/').pop()];
        assert(definition?.description && definition.content['application/json'].schema);
      }
    }
    operations.set(op.operationId, { ...op, url, method: method.toUpperCase() });
  }
}
// Cover the JSON types and required fields that these examples use.
function check(value, schema, key) {
  if (schema.$ref) return check(value, spec.components.schemas[schema.$ref.split('/').pop()], key);
  if (schema.oneOf) {
    const valid = schema.oneOf.filter((item) => {
      try {
        check(value, item, key);
        return true;
      } catch {
        return false;
      }
    });
    assert.equal(valid.length, 1, key + ' response variant');
    return;
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  assert(
    types.includes(kind) || (types.includes('integer') && Number.isSafeInteger(value)),
    key + ' type ' + kind
  );
  if (schema.const !== undefined) assert.equal(value, schema.const, key);
  if (schema.enum) assert(schema.enum.includes(value), key + ' enum');
  if (kind === 'array') value.forEach((item) => check(item, schema.items, key + '[]'));
  if (kind !== 'object') return;
  if (schema.additionalProperties === false)
    for (const name of Object.keys(value))
      assert(Object.hasOwn(schema.properties, name), key + ' unexpected ' + name);
  for (const name of schema.required || []) assert(Object.hasOwn(value, name), key + ' missing ' + name);
  for (const [name, field] of Object.entries(schema.properties || {}))
    if (Object.hasOwn(value, name)) check(value[name], field, key + '.' + name);
}
function example(op) {
  return op.requestBody?.content['application/json']?.example;
}
function paramsFor(op) {
  return Object.fromEntries(op.parameters.filter((p) => p.in !== 'header').map((p) => [p.name, p.example]));
}
function checkLocalExamples() {
  const file = spec.components.schemas.File;
  for (const [name, field] of [
    ['X-Corona-Audio-Duration-Ms', 'durationMs'],
    ['X-Corona-Audio-Waveform', 'waveform'],
  ]) {
    const param = operations.get('upload').parameters.find((p) => p.name === name);
    assert.equal(param.in, 'header');
    assert.equal(param.required, false);
    assert(!file.required.includes(field));
    assert.deepEqual(param.schema, file.properties[field]);
  }
  assert.deepEqual(file.dependentRequired.waveform, ['durationMs']);
  const wave = new RegExp(file.properties.waveform.pattern);
  assert.match(Buffer.alloc(64, 255).toString('base64'), wave);
  assert.doesNotMatch(Buffer.alloc(65, 255).toString('base64'), wave);
  assert.doesNotMatch('A'.repeat(85) + 'B==', wave);
  const data = fs.readFileSync('search/index.wasm');
  const context = vm.createContext({
    spec,
    structuredClone,
    TextEncoder,
    performance,
    engine: new WebAssembly.Module(data),
  });
  const explorer = fs.readFileSync('manual/explorer.js', 'utf8');
  const sample = vm.runInContext(explorer + '\nsampleCode', context);
  const op = operations.get('upload');
  for (const kind of ['curl', 'js', 'go']) {
    const snippet = sample({ ...op, path: op.url }, kind, '/api/v1/spaces/1/files?name=route.txt', '');
    assert.match(snippet, /application\/octet-stream/);
    assert.doesNotMatch(snippet, /X-Corona-Audio-/);
  }
  const helpers = ['manual/indexer.js', 'manual/tools.js']
    .map((file) => fs.readFileSync(file, 'utf8'))
    .join('\n');
  const examples = fs.readFileSync('manual/examples.js', 'utf8');
  const create = vm.runInContext(helpers + '\n' + examples + '\nsampleSpace', context);
  let count = 0;
  for (const op of operations.values()) {
    const input = example(op);
    if (input) check(input, op.requestBody.content['application/json'].schema, op.operationId + ' body');
    if (!op['x-interactive']) continue;
    const result = create().run(op, paramsFor(op), input);
    assert.equal(result.status, 200, 'Offline example ' + op.operationId);
    check(result.body, op.responses['200'].content['application/json'].schema, op.operationId);
    count++;
  }
  return count;
}
(async () => {
  const n = checkLocalExamples();
  const server = spawn(binary, ['-demo', '-listen', '127.0.0.1:0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [msg] = await once(server.stdout, 'data');
    const origin = String(msg).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    assert.deepEqual(await (await fetch(origin + '/openapi.json')).json(), spec);
    const completed = new Set();
    let session = '';
    async function run(key, values = {}, body, expected = 200) {
      const op = operations.get(key);
      const params = { ...paramsFor(op), ...values };
      const route = op.url.replace(/{(\w+)}/g, (_, name) => encodeURIComponent(params[name]));
      const url = new URL('/api/v1' + route, origin);
      for (const field of op.parameters)
        if (field.in === 'query' && params[field.name] !== undefined)
          url.searchParams.set(field.name, params[field.name]);
      const headers = { 'X-Corona-Client': 'native', 'Content-Type': 'application/json' };
      if (session) headers.Authorization = 'Bearer ' + session;
      const res = await fetch(url, { headers, method: op.method, body: JSON.stringify(body ?? example(op)) });
      assert.equal(res.status, expected, key);
      const data = await res.json();
      const response = op.responses[String(expected)];
      const resolved = response.$ref ? spec.components.responses[response.$ref.split('/').pop()] : response;
      check(data, resolved.content['application/json'].schema, key);
      if (expected === 200) completed.add(key);
      return data;
    }
    await run('status');
    await run('me', {}, undefined, 401);
    session = (await run('demo')).token;
    assert(session);
    await run('me');
    const options = await run('notificationOptions');
    assert.deepEqual(options, { web: '', apns: false, fcm: false });
    await run(
      'registerNotifications',
      {},
      { device: 'fixture-device', platform: 'web', language: 'en', calls: true, messages: true },
      409
    );
    await run('removeNotifications', {}, { device: 'fixture-device' });
    await run('snapshot');
    await run('profile');
    await run('liveCalls');
    await run('spaceCalls');
    const saved = await run('sendMessage');
    assert.deepEqual(await run('sendMessage'), saved);
    await run('sendMessage', {}, { text: '' }, 400);
    const message = saved.id;
    const rows = await run('listMessages', { after: message - 1 });
    assert.equal(rows.messages[0].id, message);
    await run('editMessage', { message });
    await run('react', { message });
    await run('markRead', {}, { last: message });
    const results = await run('search');
    assert(results.results.some((v) => v.id === message && v.kind === 'message'));
    await run('search', {}, { query: ' ' }, 400);
    await run('deleteMessage', { message });
    await run('updateSpace');
    await run('createRoom');
    await run('createRoom', {}, undefined, 409);
    const { id: event } = await run('createEvent');
    await run('updateEvent', { event });
    await run('rsvp', { event });
    await run('deleteEvent', { event });
    await run('integrations');
    const { id: link } = await run('newIntegration');
    await run('integrations');
    await run('removeIntegration', { link });
    const call = await run('call');
    assert(call.watchStream && call.watchTimer && call.choiceEnabled);
    const watch = (data, version = call.version) =>
      run('call', {}, { action: 'watch', peer: call.peer, key: call.key, version, data });
    const movie = await watch({
      op: 'start',
      kind: 'stream',
      source: '',
      mime: 'video/mp4',
      position: 0,
      size: 6351218,
    });
    assert.equal(movie.watch.size, 6351218);
    const stopped = await watch({ op: 'stop', id: movie.watch.id }, movie.version);
    const timer = await watch({ op: 'start', kind: 'timer', source: '', position: 270 }, stopped.version);
    const started = await watch(
      { op: 'sync', id: timer.watch.id, revision: 1, playing: true, position: 270 },
      timer.version
    );
    assert.equal(started.watch.countdown, 3);
    await watch({ op: 'stop', id: timer.watch.id }, started.version);
    await run('spaceCalls');
    await run('call', {}, { action: 'leave', peer: call.peer, key: call.key });
    await run('logout');
    for (const op of operations.values())
      if (op['x-interactive'])
        assert(completed.has(op.operationId), 'Missing server check ' + op.operationId);
    console.log(
      operations.size,
      'operations,',
      n,
      'interactive examples and',
      completed.size,
      'live JSON responses passed'
    );
  } finally {
    if (server.exitCode === null) {
      const done = once(server, 'exit');
      server.kill('SIGTERM');
      await done;
    }
  }
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
