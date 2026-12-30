'use strict';
const $ = (q) => document.querySelector(q);
let ru = (localStorage.language || navigator.language).startsWith('ru');
const copy = (en, russian) => (ru ? russian : en);
const notice = $('#error');
let current,
  failed,
  listing = 0;
function setLanguage() {
  document.documentElement.lang = ru ? 'ru' : 'en';
  for (const item of document.querySelectorAll('[data-ru]')) {
    item.dataset.en ??= item.textContent;
    item.textContent = copy(item.dataset.en, item.dataset.ru);
  }
  $('#lang').textContent = ru ? 'EN' : 'RU';
  $('#submit').ariaLabel = copy('Connect', 'Подключиться');
  feedback();
}
function feedback() {
  const progress = $('#progress');
  progress.hidden = !current;
  progress.textContent = !current
    ? ''
    : {
        local: copy('Opening local workspace…', 'Открываем локальную группу…'),
        demo: copy('Opening demo…', 'Открываем демоверсию…'),
        remote: copy('Connecting…', 'Подключаемся…'),
      }[current.mode];
  $('#cancel').hidden = !current;
  notice.hidden = !failed;
  notice.textContent = !failed
    ? ''
    : {
        address: copy(
          'Enter a server address or a complete invitation.',
          'Введите адрес сервера или полное приглашение.'
        ),
        https: copy('Use HTTPS for a remote server.', 'Для подключения через интернет нужен HTTPS.'),
        nearby: copy('Check the invitation and local Wi-Fi.', 'Проверьте приглашение и подключение к Wi-Fi.'),
        host: copy('The local server could not start.', 'Не удалось запустить локальный сервер.'),
        unavailable: copy(
          'Could not reach Corona. Check the address and certificate.',
          'Не удалось подключиться. Проверьте адрес и сертификат.'
        ),
      }[failed.error];
  $('#retry').hidden = !failed || ['address', 'https'].includes(failed.error);
}
async function load() {
  const revision = ++listing;
  const items = await window.launcher.list();
  if (revision !== listing) return;
  $('#recent').hidden = !items.length;
  $('#list').replaceChildren();
  for (const entry of items) {
    const line = document.createElement('div'),
      open = document.createElement('button'),
      remove = document.createElement('button');
    open.textContent = new URL(entry).host;
    open.title = entry;
    open.onclick = () => connect('remote', entry, open);
    if (current?.address === entry && current.source !== $('#submit')) {
      current.source = open;
      open.setAttribute('aria-busy', 'true');
    }
    remove.className = 'forget';
    remove.title = remove.ariaLabel = copy('Forget server', 'Забыть сервер');
    remove.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M6 18 18 6"/></svg>';
    remove.onclick = async () => {
      if (current?.address === entry || failed?.address === entry) cancel();
      if (await window.launcher.forget(entry)) load();
    };
    line.append(open, remove);
    $('#list').append(line);
  }
}
function cancel() {
  if (current) {
    current.source.removeAttribute('aria-busy');
    window.launcher.cancel();
  }
  current = failed = null;
  feedback();
}
function returnFocus(source) {
  const target = source?.isConnected && source !== $('#submit') ? source : $('#host');
  target.focus({ preventScroll: true });
}
async function connect(mode, address, source) {
  if (current?.mode === mode && current.address === address) return;
  // The trusted process aborts the previous request when the new one arrives.
  // Keep the address editable and ignore replies for superseded choices.
  current?.source.removeAttribute('aria-busy');
  const operation = { mode, address, source };
  current = operation;
  failed = null;
  source.setAttribute('aria-busy', 'true');
  feedback();
  let result;
  try {
    result = await window.launcher.open(mode, address);
  } catch {
    result = { error: 'unavailable' };
  }
  if (current !== operation) return;
  current = null;
  operation.source.removeAttribute('aria-busy');
  if (result.error) failed = { ...operation, error: result.error };
  feedback();
  if (result.cancelled && document.hasFocus()) returnFocus(operation.source);
  if (result.ok) {
    $('#host').value = '';
    await load();
  }
}
$('#cancel').onclick = () => {
  const origin = current?.source;
  cancel();
  returnFocus(origin);
};
$('#retry').onclick = () => {
  if (failed) connect(failed.mode, failed.address, failed.source);
};
$('#host').addEventListener('input', cancel);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing && current) $('#cancel').click();
});
$('#lang').onclick = () => {
  ru = !ru;
  localStorage.language = ru ? 'ru' : 'en';
  setLanguage();
  load();
};
$('form').onsubmit = (e) => {
  e.preventDefault();
  connect('remote', $('#host').value, $('#submit'));
};
for (const item of document.querySelectorAll('[data-mode]'))
  item.onclick = () => connect(item.dataset.mode, '', item);
setLanguage();
load();
// Use the original Pearl art until a real frame is visible, including on
// machines with software graphics and when the driver drops its context.
function introRing() {
  const host = $('.ring'),
    canvas = $('.ring canvas'),
    colors = ringPalette();
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let draw,
    frame = 0,
    prev = 0,
    started = 0,
    elapsed = 0.48,
    charge = 0,
    pulse = 0,
    down = false;
  let ax = 0,
    ay = 0,
    x = 0,
    y = 0;
  function request() {
    if (!frame && draw && !document.hidden) frame = requestAnimationFrame(paint);
  }
  function paint(now) {
    frame = 0;
    if (!draw || document.hidden) return;
    if (now - prev < 32 && !still.matches) {
      request();
      return;
    }
    const dt = Math.max(0, Math.min(0.06, (now - prev) / 1000));
    prev = now;
    if (!still.matches) {
      const blend = 1 - Math.exp(-dt * 3.2);
      x += (ax - x) * blend;
      y += (ay - y) * blend;
      charge += ((down ? 1 : 0) - charge) * blend;
      elapsed += dt * (0.27 + charge * 0.46);
      pulse *= Math.exp(-dt * 3.05);
    }
    draw(elapsed, x, y, charge, pulse, colors(now, started, dt, down, still.matches));
    host.classList.add('ready');
    if (!still.matches) request();
  }
  function attach() {
    try {
      draw = makeLight(canvas, host, { poster: true, scale: 0.76 });
    } catch {
      draw = null;
    }
    request();
  }
  function release() {
    down = false;
    pulse = charge;
    ax = ay = 0;
    request();
  }
  host.onpointermove = (e) => {
    const box = host.getBoundingClientRect();
    ax = (2 * (e.clientX - box.left)) / box.width - 1;
    ay = (2 * (e.clientY - box.top)) / box.height - 1;
  };
  host.onpointerdown = (e) => {
    if (e.isPrimary && e.button === 0) {
      host.setPointerCapture(e.pointerId);
      down = true;
      started = performance.now();
      request();
    }
  };
  host.onlostpointercapture = release;
  window.addEventListener('blur', release);
  canvas.onwebglcontextlost = (e) => {
    e.preventDefault();
    draw = null;
    host.classList.remove('ready');
  };
  canvas.onwebglcontextrestored = attach;
  document.addEventListener('visibilitychange', request);
  still.addEventListener('change', request);
  new ResizeObserver(request).observe(host);
  attach();
}
introRing();
$('#host').focus();
