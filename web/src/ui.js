'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) =>
  String(value ?? '').replace(
    /[<>&"']/g,
    (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[ch]
  );
const paths = {
  headset: '<path d="M3 16v-4a9 9 0 0 1 18 0v4M3 14h4v7H5a2 2 0 0 1-2-2Zm18 0h-4v7h2a2 2 0 0 0 2-2Z"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>',
  usage: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.8 2.8 0 0 1 5.5.7c0 2-2.8 2.2-2.8 4.1M12 17v.2"/>',
  connect: '<path d="M7 3v5m5-5v5M5 8h9v2a4.5 4.5 0 0 1-9 0zm4.5 6.5V17a4 4 0 0 0 8 0v-3m-2-2h4v2h-4z"/>',
  spaces:
    '<ellipse cx="9.5" cy="12" rx="6.8" ry="9" transform="rotate(32 9.5 12)"/><ellipse cx="14.5" cy="12" rx="6.8" ry="9" transform="rotate(32 14.5 12)"/>',
  chat: '<path d="M21 11a9 8.5 0 0 1-9 8.5 10 10 0 0 1-3.7-.7L3 21l1.5-5A8 8 0 0 1 3 11a9 8.5 0 0 1 18 0Z"/><path d="M8 10h8m-8 4h5"/>',
  drive: '<path d="M4 5h6l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM2 10h20"/>',
  events: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7.5 3v4m9-4v4M3 10h18m-13 5h2m4 0h2"/>',
  arrow: '<path d="M3 12h17m-7-7 7 7-7 7"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  back: '<path d="M21 12H4m7 7-7-7 7-7"/>',
  external: '<path d="M5 19 19 5M6 5h13v13"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="M6 6 18 18M6 18 18 6"/>',
  plus: '<path d="M4 12h16M12 4v16"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  people:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-1a6.5 5 0 0 1 13 0v1M16 5a3 3 0 1 1 0 6m2 3a5 5 0 0 1 3.5 5v1"/>',
  user: '<circle cx="12" cy="7.5" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/>',
  invite: '<circle cx="9" cy="7" r="4"/><path d="M2 21a7 7 0 0 1 14 0m3-14v6m-3-3h6"/>',
  search: '<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  hash: '<path d="M10 3 6 21M18 3l-4 18M4 9h17M3 15h17"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  dots: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></g>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M4 16H3V5a2 2 0 0 1 2-2h10v1"/>',
  send: '<path d="M12 21V4m-7 7 7-7 7 7"/>',
  play: '<path d="M7 4v16l13-8Z"/>',
  pause: '<path d="M9 5v14m6-14v14" stroke-width="2.4"/>',
  pin: '<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  edit: '<path d="M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14 6l4 4"/>',
  trash: '<path d="M3 6h18M9 3h6M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14m-9 4v7m4-7v7"/>',
  reply: '<path d="M10 5 3 12l7 7v-4c5-1 8 0 11 4 0-7-3-10-11-10Z"/>',
  attach: '<path d="m9 13 7-7a2 2 0 0 1 3 3L9 19a4 4 0 1 1-6-6L14 2m4 11-7 7a6.5 6.5 0 0 1-9-9l7-7"/>',
  file: '<path d="M5 3h9l5 5v13H5Zm8 0v6h6M8 13h8m-8 4h6"/>',
  photo:
    '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9" r="1.6"/><path d="m4 18 5-5 3 3 4-5 5 5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  menu: '<path d="M3 8h18M3 16h18"/>',
  logout: '<path d="M10 3H4v18h6M9 12h12m-5-5 5 5-5 5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 14v3"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-5m0-4v.5"/>',
  sound: '<path d="M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4"/>',
  link: '<path d="M10 8l3-3a4.25 4.25 0 0 1 6 6l-3 3m-6-4-5 5a4.25 4.25 0 0 0 6 6l4-4M9 15l6-6"/>',
};
const icon = (key, size = 20) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[key] || ''}</svg>`;
paths.bell = '<path d="M5 10a7 7 0 0 1 14 0v5l2 2H3l2-2Zm5 10a2 2 0 0 0 4 0M12 2V1"/>';
paths.calls = '<path d="M5 3h4l2 5-3 2c1 3 3 5 6 6l2-3 5 2v4a2 2 0 0 1-2 2C10 20 4 14 3 5a2 2 0 0 1 2-2Z"/>';
paths.video = '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4Z"/>';
paths.wifi =
  '<path d="M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.8 15.6a5.4 5.4 0 0 1 6.4 0"/><circle cx="12" cy="19" r="1" fill="currentColor"/>';
paths.computer = '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M2 20h20"/>';
paths.qr = '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h2v3h-2zM20 14v4m-6 3h4m3 0h.1"/>';
paths.retry = '<path d="M4 10a8.4 8.4 0 1 1 1.6 7M4 4v6h6"/>';
const products = {
  spaces: tr('Spaces'),
  chat: tr('Chat'),
  drive: tr('Drive'),
  events: tr('Events'),
  calls: tr('Calls'),
};
const brand = () => `<a href="/" data-nav="home" class="brand"><img src="/assets/mark.svg" alt="">Corona</a>`;
const button = (action, label, glyph = '', kind = 'secondary', id = '') =>
  `<button type="button" class="btn ${kind}" data-action="${action}" data-id="${id}">${glyph ? icon(glyph, 18) : ''}${esc(label)}</button>`;
const tool = (action, title, glyph, id = '', extra = '') =>
  `<button type="button" class="tool ${extra}" data-action="${action}" data-id="${id}" title="${esc(title)}" aria-label="${esc(title)}">${icon(glyph)}</button>`;
const field = (label, name, opts = {}) =>
  `<label class="field"><span>${esc(label)}</span><input name="${name}" type="${opts.type || 'text'}" ${opts.optional ? '' : 'required'} value="${esc(opts.value)}" placeholder="${esc(opts.hint)}" maxlength="${opts.max || 200}" autocomplete="${opts.auto || 'off'}" ${opts.extra || ''}></label>`;
const area = (label, name, value = '', limit = 300, extra = '') =>
  `<label class="field"><span>${esc(label)}</span><textarea rows="3" maxlength="${limit}" name="${name}" ${extra}>${esc(value)}</textarea></label>`;
const form = (name, body, save, extra = '') =>
  `<form data-form="${name}" ${extra}>${body}<div class="feedback" role="alert"></div><button class="btn primary submit">${esc(save)} ${icon('arrow', 18)}</button></form>`;
const blank = (glyph, heading, detail = '', actions = '') =>
  `<div class="empty">${icon(glyph, 32)}<h3>${esc(heading)}</h3><p>${esc(detail)}</p>${actions}</div>`;
const tag = (color, name) =>
  `<span class="space-tag tint-${color}">${esc([...name][0]?.toUpperCase())}</span>`;
const initials = (name) =>
  [...name.trim().split(/\s+/).slice(0, 2)]
    .map((s) => [...s][0])
    .join('')
    .toUpperCase();
const avatar = (member, n = 36) =>
  `<span class="face tint-${(member.id + 3) % 6}" style="--diameter:${n}px" title="${esc(member.name)}">${esc(initials(member.name))}</span>`;
const stack = (people, n = 4) =>
  `<span class="stack">${people
    .slice(0, n)
    .map((p) => avatar(p, 32))
    .join('')}${people.length > n ? `<span class="face tint-4">+${people.length - n}</span>` : ''}</span>`;
const shortDate = (date, params = { month: 'short', day: 'numeric' }) =>
  new Date(date).toLocaleDateString(lang === 'ru' ? 'ru-RU' : 'en', params);
const clock = (date) =>
  new Date(date).toLocaleTimeString(lang === 'ru' ? 'ru-RU' : [], { hour: '2-digit', minute: '2-digit' });
const day = (date) => shortDate(date, { weekday: 'short', day: 'numeric', month: 'short' });
const bytes = (n) =>
  n < 1024
    ? n + (lang === 'ru' ? ' Б' : ' B')
    : n < 1048576
      ? Math.ceil(n / 1024) + (lang === 'ru' ? ' КБ' : ' KB')
      : (n / 1048576).toFixed(1) + (lang === 'ru' ? ' МБ' : ' MB');
const datetime = (date) =>
  new Date(Number(date) - new Date(Number(date)).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const plural = (n) =>
  n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 1 : 2;
function number(count, single, many = single + 's') {
  if (lang === 'ru') {
    const forms = {
      member: ['участник', 'участника', 'участников'],
      file: ['файл', 'файла', 'файлов'],
      match: ['результат', 'результата', 'результатов'],
    };
    const form = forms[single];
    if (form) return count + ' ' + form[plural(count)];
  }
  return count + ' ' + (count === 1 ? single : many);
}
const rowTitle = (title, extra = '') => `<div class="section-title"><h2>${esc(title)}</h2>${extra}</div>`;
const maxText = (s, len) => ([...s].length > len ? [...s].slice(0, len).join('') + '…' : s);
const person = (id) => S.members.find((m) => m.id === id) || { id, name: tr('Former member') };
const fileURL = (id, preview = false) => base() + '/files/' + id + (preview ? '?preview=1' : '');
const isPicture = (f) => /^image\/(webp|png|gif|jpeg)$/.test(f.mime);
const activeSpace = () => S.space || S.spaces.find((s) => s.id === S.sid);
const isOwner = () => activeSpace()?.owner === S.user?.id;
const allows = (item) => item && (isOwner() || item.user === S.user.id);
const statusBadge = (count) => (count ? `<span class="unread">${count > 99 ? '99+' : count}</span>` : '');
const root = $('#root'),
  modal = $('#modal');
let noticeTimer;
function notify(msg) {
  clearTimeout(noticeTimer);
  const el = $('#toast');
  if (modal.open) modal.append(el);
  else document.body.append(el);
  el.textContent = msg;
  el.classList.add('show');
  noticeTimer = setTimeout(() => el.classList.remove('show'), 3600);
}
let popoverOwner;
function clearPlacement() {
  if (!popoverOwner) return;
  popoverOwner.removeAttribute('aria-expanded');
  modal.style.removeProperty('--action-x');
  modal.style.removeProperty('--action-y');
  popoverOwner = null;
}
function helpLink(chapter, position = 'modal') {
  const title = tr('Help') + (Object.hasOwn(products, chapter) ? ' · ' + products[chapter] : '');
  const rail = position === 'rail';
  return `<a class="${rail ? 'rail-help' : 'tool topic-link'}" href="/docs#${lang}/${chapter}" target="_blank" rel="noopener noreferrer" aria-label="${esc(title)}" title="${esc(title)}">${icon('help', 19)}${rail ? '<span class="rail-text">' + tr('Help') + '</span><kbd>?</kbd>' : ''}</a>`;
}
let disposeDialog;
function show(title, html, style = '', chapter = '') {
  disposeDialog?.();
  disposeDialog = null;
  clearPlacement();
  modal.className = style;
  const incoming = $('#incoming-call');
  if ($('#toast', modal)) document.body.append($('#toast', modal));
  modal.innerHTML = `<header><h2 id="modal-heading">${esc(title)}</h2>${chapter ? helpLink(chapter) : ''}${tool('close', tr('Close'), 'close')}</header><div class="modal-body">${html}</div>`;
  if (!modal.open) modal.showModal();
  if (incoming) modal.append(incoming);
  modal.scrollTop = 0;
  if (!matchMedia('(pointer:coarse)').matches) $('input:not([type=hidden]),textarea', modal)?.focus();
}
function closeModal() {
  disposeDialog?.();
  disposeDialog = null;
  const owner = popoverOwner;
  clearPlacement();
  if ($('#toast', modal)) document.body.append($('#toast', modal));
  const incoming = $('#incoming-call', modal);
  if (incoming) document.body.append(incoming);
  if (modal.open) modal.close();
  modal.replaceChildren();
  if (owner?.isConnected) owner.focus({ preventScroll: true });
}
modal.addEventListener('cancel', (e) => {
  e.preventDefault();
  closeModal();
});
modal.addEventListener('click', (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeModal();
  }
});
// Keep transient feedback attached to the control that changed.
function announce(message) {
  const status = $('#announcement');
  if (status) status.replaceChildren(document.createTextNode(message));
}
const confirmations = new WeakMap();
function copiedAt(button) {
  const text = tr('Copied');
  if (!button?.isConnected) {
    notify(text);
    return;
  }
  const old = confirmations.get(button);
  if (old) old();
  const glyph = $('svg', button);
  const stamp = document.createElement('span');
  stamp.className = 'copy-stamp';
  stamp.setAttribute('role', 'status');
  stamp.textContent = text;
  const check = document.createElement('span');
  check.className = 'copy-result';
  check.innerHTML = icon('check', 18);
  if (glyph) glyph.replaceWith(check);
  button.append(stamp);
  button.classList.add('just-copied');
  if (stamp.getBoundingClientRect().left < 6) stamp.classList.add('align-right');
  const reset = () => {
    clearTimeout(timer);
    button.classList.remove('just-copied');
    if (glyph) check.replaceWith(glyph);
    stamp.remove();
    confirmations.delete(button);
  };
  const timer = setTimeout(reset, 1450);
  confirmations.set(button, reset);
}
function indicateWait(el) {
  if (!el) return () => {};
  const timer = setTimeout(() => {
    if (el.isConnected) el.dataset.waiting = '';
  }, 210);
  return () => {
    clearTimeout(timer);
    delete el.dataset.waiting;
  };
}
const copy = async (value, source) => {
  try {
    await navigator.clipboard.writeText(value);
    copiedAt(source);
  } catch {
    show(tr('Copy this text'), area(tr('Select and copy'), 'value', value, 8192, 'readonly'));
    $('textarea', modal).select();
  }
};
function confirmAction(title, text, label, action, id = '') {
  show(
    title,
    `<p>${esc(text)}</p><div class="inline end">${button('close', tr('Cancel'))}${button(action, label, '', 'danger', id)}</div>`
  );
}
const saved = {
  get(key, fallback = '') {
    try {
      return localStorage.getItem('corona:' + key) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, v) {
    try {
      if (v === null) localStorage.removeItem('corona:' + key);
      else localStorage.setItem('corona:' + key, v);
    } catch {}
  },
};
const apiRoot = '/api/v1';
const shareOrigin = () =>
  S.info.publicURL || (location.protocol === 'https:' && !loopback(location.hostname) ? location.origin : '');
function copyMemberLink(path, source) {
  const origin = shareOrigin();
  if (!origin) {
    notify(tr('Use a public HTTPS address to share links.'));
    return;
  }
  return copy(origin + path, source);
}
const base = () => apiRoot + '/spaces/' + S.sid;
async function api(path, method = 'GET', body, { signal, keepalive = false } = {}) {
  const init = {
    method,
    signal,
    keepalive,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    const raw = body instanceof Blob;
    init.body = raw ? body : JSON.stringify(body);
    init.headers['Content-Type'] = raw ? 'application/octet-stream' : 'application/json';
  }
  if (path.startsWith('/local/')) init.headers['X-Corona-Local'] = '1';
  let res;
  try {
    res = await fetch(path.startsWith(apiRoot) ? path : apiRoot + path, init);
  } catch {
    throw Error(tr('Connection interrupted. Check your server and try again.'));
  }
  const data = await res.json().catch(() => ({ error: tr('The server returned an unexpected response.') }));
  if (path === '/status' && res.headers.get('X-Corona-Guest') === '1' && here()) {
    data.localGuest = true;
    data.localDesktop = false;
  }
  if (!res.ok || data.error) {
    if (res.status === 401 && S.user && path !== '/login') {
      disconnect();
      location.assign('/login');
    }
    const err = Error(tr(data.error) || tr('Please try again.'));
    err.code = res.status;
    throw err;
  }
  return data;
}
const post = (path, value = {}) => api(path, 'POST', value);

function languageButton() {
  return `<button type="button" class="language" data-action="language" aria-label="${lang === 'ru' ? 'EN · English' : 'RU · Русский'}">${icon('globe', 16)}${lang === 'ru' ? 'EN' : 'RU'}</button>`;
}
function changeLanguage() {
  if (typeof liveRoom !== 'undefined' && liveRoom) {
    notify(tr('Finish the call to change language.'));
    return;
  }
  const next = lang === 'ru' ? 'en' : 'ru';
  try {
    localStorage.setItem('corona:language', next);
  } catch {
    notify(tr('Enable site storage to save language.'));
    return;
  }
  if (S.invite && /^[-_a-zA-Z0-9]{32}$/.test(S.invite)) history.replaceState(null, '', '/join#' + S.invite);
  else if (!S.user && $('.account-entry'))
    history.replaceState(null, '', S.info.needsSetup ? '/start' : '/login');
  else if (!S.user && $('.join-entry')) history.replaceState(null, '', '/join');
  location.reload();
}
