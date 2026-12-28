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
module.exports = { parseServer, allowedDestination, partitionFor, safeNotice };
