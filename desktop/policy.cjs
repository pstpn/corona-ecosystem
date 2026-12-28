'use strict';
const { createHash } = require('node:crypto');

function parseServer(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) throw Error('address');
  const text = raw.trim();
  if (/^[A-Za-z0-9_-]{88}$/.test(text)) return { type: 'nearby', code: 'corona://join/' + text };
  if (!text || /[\s\\]/.test(text)) throw Error('address');
  if (/^corona:\/\//.test(text)) {
    if (!/^corona:\/\/[\w.:-]+\/[\w-]+(?:#[\w-]+)?$/.test(text)) throw Error('address');
    return { type: 'nearby', code: text };
  }
  let url;
  try {
    url = new URL(text.includes('://') ? text : 'https://' + text);
  } catch {
    throw Error('address');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) throw Error('https');
  if (
    url.username ||
    url.password ||
    url.search ||
    !['/', '/join', '/join/'].includes(url.pathname) ||
    (url.hash && !/^#[-_A-Za-z0-9]{32}$/.test(url.hash))
  )
    throw Error('address');
  return { type: 'remote', origin: url.origin, url: url.origin + (url.hash ? '/join' + url.hash : '/') };
}

function allowedDestination(value, origin) {
  try {
    const url = new URL(value);
    return (
      !!origin &&
      url.origin === origin &&
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function partitionFor(origin) {
  const hash = createHash('sha256').update(origin).digest('hex');
  return 'persist:corona-' + hash;
}

function safeNotice(data) {
  if (!data || !['ring', 'message', 'files', 'events'].includes(data.kind)) return null;
  if (![data.space, data.room].every((id) => Number.isSafeInteger(id) && id > 0)) return null;
  return { kind: data.kind, space: data.space, room: data.room };
}

// Keep proxy configuration in the trusted process. A workspace can supply
// its own short-lived ticket, never proxy code or another server address.
function movieProxy(origin, grant) {
  const server = new URL(origin);
  if (
    server.protocol !== 'https:' ||
    !/^[a-z0-9.-]+$/.test(server.hostname) ||
    !Number.isInteger(grant?.port) ||
    grant.port < 1 ||
    grant.port > 65535 ||
    typeof grant.ticket !== 'string' ||
    !/^[\w-]{43}$/.test(grant.ticket) ||
    typeof grant.user !== 'string' ||
    !/^\d{1,19}\.[\w-]{1,48}$/.test(grant.user)
  )
    return null;
  const sites = [
    'youtube-nocookie.com',
    'youtube.com',
    'googlevideo.com',
    'ytimg.com',
    'youtubei.googleapis.com',
    'vimeo.com',
    'vimeocdn.com',
    'rutube.ru',
    'rutubelist.ru',
    'vkvideo.ru',
    'vk.com',
    'vk.ru',
    'vkuser.net',
    'vk-cdn.net',
  ];
  const match = sites
    .map((name) => '(host === "' + name + '" || dnsDomainIs(host, ".' + name + '"))')
    .join(' || ');
  const proxy = 'HTTPS ' + server.hostname + ':' + grant.port;
  const code =
    'function FindProxyForURL(url,host){return url.indexOf("https:")==0 && (' +
    match +
    ') ? "' +
    proxy +
    '" : "DIRECT";}';
  return {
    host: server.hostname,
    port: grant.port,
    user: grant.user,
    ticket: grant.ticket,
    pacScript: 'data:application/x-ns-proxy-autoconfig;base64,' + Buffer.from(code).toString('base64'),
  };
}
module.exports = { parseServer, allowedDestination, partitionFor, safeNotice, movieProxy };
