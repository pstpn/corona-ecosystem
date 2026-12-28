const assert = require('node:assert/strict');
const test = require('node:test');
const { parseServer, allowedDestination, partitionFor, safeNotice } = require('../policy.cjs');
test('only the selected media services use the workspace video route', () => {
  const { movieProxy } = require('../policy.cjs');
  const grant = { port: 8443, user: '14.abc', ticket: 'a'.repeat(43) };
  const server = 'https://meeting.example.org';
  assert.equal(movieProxy('http://127.0.0.1', grant), null);
  assert.equal(movieProxy(server, { ...grant, port: '8443;DIRECT' }), null);
  const proxy = movieProxy(server, grant);
  const code = Buffer.from(proxy.pacScript.split(',')[1], 'base64').toString();
  assert(!code.includes(grant.ticket));
  const route = require('node:vm').runInNewContext(code + ';FindProxyForURL', {
    dnsDomainIs: (host, tail) => host.endsWith(tail),
  });
  for (const host of [
    'www.youtube-nocookie.com',
    'rr1.googlevideo.com',
    'player.vimeo.com',
    'vkvideo.ru',
    'rutube.ru',
  ])
    assert.equal(route('https://' + host, host), 'HTTPS meeting.example.org:8443');
  for (const host of ['meeting.example.org', 'notyoutube.com', 'youtube.com.other.example'])
    assert.equal(route('https://' + host, host), 'DIRECT');
});
test('accepts remote HTTPS and private loopback, persists only the origin', () => {
  const nearby = 'm'.repeat(88);
  assert.deepEqual(parseServer(nearby), { type: 'nearby', code: 'corona://join/' + nearby });
  const token = 'x'.repeat(32);
  const link = parseServer('chat.example.org/join#' + token);
  assert.equal(link.url, 'https://chat.example.org/join#' + token);
  assert.equal(link.origin, 'https://chat.example.org');
  assert.equal(parseServer('http://127.0.0.1:7474').origin, 'http://127.0.0.1:7474');
  assert.notEqual(partitionFor(link.origin), partitionFor('https://other.example.org'));
});
test('refuses redirects to another origin, credentials and executable URLs', () => {
  for (const raw of [
    'http://example.org',
    'https://name:pw@example.org',
    'javascript:alert(1)',
    'file:///tmp/test',
    'https://example.org/?token=test',
    'data:text/html,test',
    'https://chat.example.org/other',
  ])
    assert.throws(() => parseServer(raw));
  for (const raw of [
    'https://chat.example.org.evil/',
    'https://chat.example.org:9000',
    'javascript:alert(1)',
    'file:///tmp/test',
    'https://chat.example.org@evil/',
  ])
    assert.equal(allowedDestination(raw, 'https://chat.example.org'), false);
});
test('notifications carry only a known route, space and room', () => {
  assert.equal(safeNotice({ kind: 'ring', space: 1, room: -1 }), null);
  assert.equal(safeNotice({ kind: 'file:', space: 1, room: 1 }), null);
  assert.deepEqual(safeNotice({ kind: 'message', space: 1, room: 3, text: 'private' }), {
    kind: 'message',
    space: 1,
    room: 3,
  });
});
