'use strict';
const $ = (q) => document.querySelector(q);
let ru = (localStorage.language || navigator.language).startsWith('ru');
const copy = (en, russian) => (ru ? russian : en);
const notice = $('#error');
function setLanguage() {
  document.documentElement.lang = ru ? 'ru' : 'en';
  for (const item of document.querySelectorAll('[data-ru]')) {
    item.dataset.en ??= item.textContent;
    item.textContent = copy(item.dataset.en, item.dataset.ru);
  }
  $('#lang').textContent = ru ? 'EN' : 'RU';
  $('#submit').ariaLabel = copy('Connect', 'Подключиться');
}
function message(text) {
  notice.textContent = text;
  notice.hidden = !text;
}
async function load() {
  const items = await window.launcher.list();
  $('#recent').hidden = !items.length;
  $('#list').replaceChildren();
  for (const entry of items) {
    const line = document.createElement('div'),
      open = document.createElement('button'),
      remove = document.createElement('button');
    open.textContent = new URL(entry).host;
    open.title = entry;
    open.onclick = () => connect('remote', entry);
    remove.className = 'forget';
    remove.title = remove.ariaLabel = copy('Forget server', 'Забыть сервер');
    remove.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M6 18 18 6"/></svg>';
    remove.onclick = async () => {
      if (await window.launcher.forget(entry)) load();
    };
    line.append(open, remove);
    $('#list').append(line);
  }
}
let busy = false;
async function connect(mode, address = '') {
  if (busy) return;
  busy = true;
  for (const el of document.querySelectorAll('button')) el.disabled = true;
  message(copy('Connecting…', 'Подключаемся…'));
  try {
    const result = await window.launcher.open(mode, address);
    if (result.error) {
      const errors = {
        address: copy(
          'Enter a server address or a complete invitation.',
          'Введите адрес сервера или полное приглашение.'
        ),
        https: copy('Use HTTPS for a remote server.', 'Для подключения через интернет нужен HTTPS.'),
        nearby: copy('Check the invitation and local Wi-Fi.', 'Проверьте приглашение и подключение к Wi-Fi.'),
        host: copy('The local server could not start.', 'Не удалось запустить локальный сервер.'),
      };
      message(
        errors[result.error] ||
          copy(
            'Could not reach Corona. Check the address and certificate.',
            'Не удалось подключиться. Проверьте адрес и сертификат.'
          )
      );
    } else {
      $('#host').value = '';
      message('');
      await load();
    }
  } finally {
    busy = false;
    for (const el of document.querySelectorAll('button')) el.disabled = false;
  }
}
$('#lang').onclick = () => {
  ru = !ru;
  localStorage.language = ru ? 'ru' : 'en';
  message('');
  setLanguage();
  load();
};
$('form').onsubmit = (e) => {
  e.preventDefault();
  connect('remote', $('#host').value);
};
for (const item of document.querySelectorAll('[data-mode]')) item.onclick = () => connect(item.dataset.mode);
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
