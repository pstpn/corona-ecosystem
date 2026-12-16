'use strict';
const one = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
const html = document.documentElement;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let lang = 'en';
function say(en, ru) {
  return lang === 'ru' ? ru : en;
}
function remember(key, value) {
  try {
    localStorage.setItem('corona-site:' + key, value);
  } catch {}
}
function preference(key, otherwise) {
  try {
    return localStorage.getItem('corona-site:' + key) || otherwise;
  } catch {
    return otherwise;
  }
}
const releaseURL = 'https://github.com/pstpn/corona-ecosystem/releases';
// The portable download uses one document. On the web each language also
// has its own static entry point and can be shared without a fragment.
const editions = one('#editions') ? JSON.parse(one('#editions').textContent) : null;
function guideURL(path, locale = lang) {
  const prefix = editions ? editions[locale].path + 'docs/' : 'docs/index.html';
  return prefix + '#' + locale + '/' + path;
}
function setEdition() {
  const target = editions[lang];
  const other = editions[say('ru', 'en')];
  const link = one('#lang');
  link.href = other.path;
  link.lang = link.hreflang = other.lang;
  html.dataset.edition = lang;
  if (location.protocol !== 'file:' && location.pathname !== target.path) {
    const hash = location.hash.replace(/^#tour\/(en|ru)\//, '#tour/' + lang + '/');
    history.replaceState(history.state, '', target.path + location.search + hash);
  }
  if (document.title === target.title && one('link[rel=canonical]').href === target.url) return;
  document.title = target.title;
  one('link[rel=canonical]').href = target.url;
  one('meta[name=description]').content = target.description;
  for (const name of ['title', 'description', 'url', 'locale', 'image:alt', 'locale:alternate']) {
    one('meta[property="og:' + name + '"]').content =
      name === 'image:alt' ? target.alt : name === 'locale:alternate' ? other.locale : target[name];
  }
  for (const key of ['title', 'description', 'image:alt'])
    one('meta[name="twitter:' + key + '"]').content = key === 'image:alt' ? target.alt : target[key];
  const schema = one('#page-graph');
  const data = JSON.parse(schema.textContent);
  const page = data['@graph'].find((item) => item['@type'] === 'WebPage');
  Object.assign(page, {
    '@id': target.url + '#page',
    url: target.url,
    name: target.title,
    description: target.description,
    inLanguage: lang,
  });
  schema.textContent = JSON.stringify(data);
}
function switchLanguage(choice) {
  lang = choice === 'ru' ? 'ru' : 'en';
  html.lang = lang;
  for (const n of all('[data-ru]')) {
    n.dataset.en ??= n.textContent;
    n.textContent = say(n.dataset.en, n.dataset.ru);
  }
  for (const n of all('[data-doc]')) n.href = guideURL(n.dataset.doc);
  one('#lang span').textContent = say('RU', 'EN');
  one('#lang').setAttribute('aria-label', say('RU · Русский', 'EN · English'));
  one('.menu').setAttribute('aria-label', say('Menu', 'Меню'));
  one('#nav').setAttribute('aria-label', say('Navigation', 'Навигация'));
  if (editions) setEdition();
  else
    document.title = say(
      'Corona · Self-hosted chat for small groups',
      'Corona · Чат для группы на вашем сервере'
    );
  document.dispatchEvent(new Event('site-language'));
}
if (editions)
  window.addEventListener('popstate', () => {
    const desired = location.pathname.startsWith('/ru/') ? 'ru' : 'en';
    if (lang !== desired) switchLanguage(desired);
  });
one('#lang').onclick = (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  switchLanguage(say('ru', 'en'));
  remember('lang', lang);
};
// Sample the rounded perimeter once, then displace its normal at the contact point.
// The two waves travel in opposite directions and die away on release.
function edgeMotion(button) {
  const edge = one('.edge', button),
    guide = one('rect', edge),
    strands = all('path', edge);
  let points = [],
    origin = 0,
    frame = 0,
    start = 0,
    last = 0,
    pressed = false,
    strength = 0;
  function shape() {
    const w = button.offsetWidth,
      h = button.offsetHeight;
    edge.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    guide.setAttribute('width', w);
    guide.setAttribute('height', h);
    const length = guide.getTotalLength(),
      n = Math.ceil(length / 2.5);
    points = Array.from({ length: n }, (_, i) => {
      const p = guide.getPointAtLength((length * i) / n);
      const a = guide.getPointAtLength((length * ((i + n - 1) % n)) / n);
      const b = guide.getPointAtLength((length * ((i + 1) % n)) / n);
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return [p.x, p.y, (b.y - a.y) / d, (a.x - b.x) / d, i / n];
    });
  }
  function paint(now) {
    frame = 0;
    const t = Math.max(0, now - start) / 1000,
      dt = Math.min(0.07, (now - last) / 1000);
    last = now;
    strength += ((pressed ? 1 : 0) - strength) * (1 - Math.exp(-dt * (pressed ? 11 : 8)));
    if (!pressed && strength < 0.01) {
      strength = 0;
      button.removeAttribute('data-ripple');
      return;
    }
    if (reduce.matches) strength = 0;
    for (let j = 0; j < 2; j++) {
      const side = j ? 1 : -1;
      const path =
        points
          .map(([x, y, nx, ny, a], i) => {
            const s = (a - origin) * Math.PI * 2;
            const leading = Math.pow((1 + Math.cos(s - side * t * 2.7)) * 0.5, 4);
            const trailing = Math.pow((1 + Math.cos(s + side * t * 2.15 + 0.62)) * 0.5, 3);
            const wave =
              (2.65 * leading + 0.98 * trailing + 0.28) * Math.sin(7 * s - side * t * 8.6 + j * 1.6) +
              0.52 * Math.sin(4 * s + side * t * 4.4);
            const r = strength * (0.65 + wave);
            return (i ? 'L' : 'M') + (x + nx * r).toFixed(2) + ' ' + (y + ny * r).toFixed(2);
          })
          .join('') + 'Z';
      strands[j].setAttribute('d', path);
    }
    if (!reduce.matches) frame = requestAnimationFrame(paint);
  }
  function kick() {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(paint);
  }
  new ResizeObserver(() => {
    if (pressed) shape();
  }).observe(button);
  return (down, event) => {
    pressed = down;
    if (down) {
      shape();
      const bounds = button.getBoundingClientRect();
      const direct = button.contains(event.target);
      const x = direct ? event.clientX - bounds.left : bounds.width * 0.15;
      const y = direct ? event.clientY - bounds.top : bounds.height;
      let distance = Infinity;
      for (const [px, py, , , u] of points) {
        const d = (px - x) ** 2 + (py - y) ** 2;
        if (d < distance) {
          distance = d;
          origin = u;
        }
      }
      start = performance.now();
      button.setAttribute('data-ripple', '');
    }
    kick();
  };
}
// Redraw the same 16 segments as the visible logo. Keep the tab icon still
// between interactions and limit browser chrome updates to six per second.
function tabMark() {
  const link = one('#tab-mark');
  if (!link || typeof Path2D === 'undefined') return () => {};
  const pearl = link.href;
  const segments = all('.site-head .brand svg path').map((path) => new Path2D(path.getAttribute('d')));
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  if (!context || segments.length !== 16) return () => {};
  context.scale(0.64, 0.64);
  let next = 0;
  return (tint, beam) => {
    if (!tint) {
      next = 0;
      if (link.href !== pearl) link.href = pearl;
      return;
    }
    const now = performance.now();
    if (now < next) return;
    next = now + 166;
    context.clearRect(0, 0, 100, 100);
    segments.forEach((shape, i) => {
      context.fillStyle = i < 8 ? tint : beam;
      context.fill(shape);
    });
    link.href = canvas.toDataURL('image/png');
  };
}
// Ignore the strip hidden behind the fixed navigation.
const ringViewport = { rootMargin: '-72px 0px 0px' };
function lightMotion() {
  const paintTab = tabMark();
  const tourFrame = one('.tour-frame');
  const contour = edgeMotion(one('.hero [data-download]'));
  const host = one('.field-art'),
    canvas = one('canvas', host);
  let draw,
    elapsed = 0.48,
    prev = 0,
    frame = 0,
    onscreen = false,
    initialized = false;
  let paused = reduce.matches;
  let x = 0,
    y = 0,
    px = 0,
    py = 0,
    charge = 0,
    held = false,
    pulse = 0,
    started = 0;
  const lightColor = ringPalette();
  const miniature = document.createElement('canvas');
  let tourDraw,
    inTour = false;
  const inks = [
    [128, 205, 255, 52, 142, 255],
    [118, 228, 190, 37, 189, 151],
    [191, 158, 255, 141, 82, 255],
    [255, 159, 191, 240, 87, 155],
  ];
  const colorTargets = [one('.site-head .brand svg'), one('.hero [data-download]')];
  const stillImage = one('.fallback', host);
  function holdColors(now) {
    // A frame timestamp can precede the event that initiated a hold.
    const u = paused ? 0 : Math.max(0, now - started) / 2350;
    const i = Math.floor(u) % inks.length,
      q = u - Math.floor(u),
      p = q * q * (3 - 2 * q);
    const v = inks[i].map((n, k) => Math.round(n + (inks[(i + 1) % inks.length][k] - n) * p));
    const ink = 'rgb(' + v.slice(0, 3).join(' ') + ')',
      edge = 'rgb(' + v.slice(3).join(' ') + ')';
    for (const node of colorTargets) {
      node.style.setProperty('--held-ink', ink);
      node.style.setProperty('--held-edge', edge);
    }
    if (!draw) stillImage.style.setProperty('--held-ink', ink);
    if (tourFrame) {
      tourFrame.style.setProperty('--held-ink', ink);
      tourFrame.style.setProperty('--held-edge', edge);
    }
    paintTab(ink, edge);
  }
  function kick() {
    if (
      !frame &&
      ((draw && onscreen) || (tourDraw && inTour) || held) &&
      !document.hidden &&
      !document.querySelector('dialog[open]')
    )
      frame = requestAnimationFrame(tick);
  }
  function tick(now) {
    frame = 0;
    if (document.hidden || document.querySelector('dialog[open]')) return;
    if (!(draw && onscreen) && !(tourDraw && inTour)) {
      if (held && !paused) {
        if (now - prev > 1000 / 26) {
          holdColors(now);
          prev = now;
        }
        kick();
      }
      return;
    }
    if (!paused && now - prev < 1000 / 30 - 1) {
      kick();
      return;
    }
    const dt = Math.min(0.06, Math.max(0, (now - prev) / 1000));
    prev = now;
    if (!paused) {
      elapsed += dt * (0.27 + charge * 0.46);
      const blend = 1 - Math.exp(-dt * 3.2);
      x += (px - x) * blend;
      y += (py - y) * blend;
      charge += ((held ? 1 : 0) - charge) * blend;
      pulse *= Math.exp(-dt * 3.05);
    }
    if (held) holdColors(now);
    const palette = lightColor(now, started, dt, held, paused);
    if (onscreen && draw) {
      draw(elapsed, x, y, charge, pulse, palette);
      host.classList.add('ready');
    }
    if (inTour && tourDraw) {
      tourDraw(elapsed, x, y, charge, pulse, palette);
      // Keep the poster visible until the first frame has actually been drawn.
      if (miniature.clientWidth && miniature.clientHeight) miniature.toggleAttribute('data-lit', true);
    }
    if (!paused) kick();
  }
  function attach() {
    initialized = true;
    try {
      draw = makeLight(canvas, host, { poster: true });
    } catch {
      draw = null;
    }
    kick();
  }
  host.onpointermove = (e) => {
    const box = host.getBoundingClientRect();
    px = ((e.clientX - box.left) / box.width) * 2 - 1;
    py = ((e.clientY - box.top) / box.height) * 2 - 1;
  };
  let owner = null,
    pointer = null;
  function end(e) {
    if (!held || (e?.pointerId !== undefined && pointer !== e.pointerId)) return;
    if (e?.type === 'lostpointercapture' && e.target !== owner) return;
    if (pointer === null)
      host.dispatchEvent(new CustomEvent('ring-key', { detail: e?.type === 'keyup' ? 'up' : 'cancel' }));
    if (pointer !== null && owner !== host && performance.now() - started > 360)
      owner.suppressClickUntil = performance.now() + 800;
    pulse = charge;
    if (!tourFrame?.contains(owner)) contour(false);
    paintTab();
    held = false;
    host.classList.remove('holding');
    html.removeAttribute('data-holding');
    owner = null;
    pointer = null;
    px = py = 0;
    kick();
  }
  function begin(el, e) {
    const keyboard = e.type === 'keydown';
    if (held || (!keyboard && (e.button !== 0 || !e.isPrimary))) return;
    if (el === host && e.cancelable) e.preventDefault();
    el.suppressClickUntil = 0;
    started = performance.now();
    held = true;
    owner = el;
    pointer = keyboard ? null : e.pointerId;
    if (!tourFrame?.contains(el)) contour(true, keyboard ? { target: host } : e);
    host.classList.add('holding');
    holdColors(started);
    html.setAttribute('data-holding', '');
    if (keyboard) host.dispatchEvent(new CustomEvent('ring-key', { detail: 'down' }));
    else el.setPointerCapture(e.pointerId);
    kick();
  }
  document.addEventListener('selectstart', (e) => {
    if (held && pointer !== null) e.preventDefault();
  });
  function bindRing(el) {
    if (!el) return;
    el.addEventListener('pointerdown', (e) => begin(el, e));
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('dragstart', (e) => e.preventDefault());
    el.addEventListener('contextmenu', (e) => {
      if (el === host || (held && owner === el) || e.pointerType === 'touch') e.preventDefault();
    });
    if (el !== host) {
      el.setAttribute('aria-keyshortcuts', 'Space');
      el.addEventListener('keydown', (e) => {
        if (e.key === ' ' && !e.altKey && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          if (!e.repeat) begin(el, e);
        }
      });
      const finish = (e) => {
        if (owner === el && pointer === null) end(e);
      };
      el.addEventListener('keyup', (e) => {
        if (e.key === ' ') finish(e);
      });
      el.addEventListener('blur', finish);
    }
    if (el !== host)
      el.addEventListener(
        'click',
        (e) => {
          if (e.detail && el.suppressClickUntil > performance.now()) {
            e.preventDefault();
            e.stopImmediatePropagation();
            el.suppressClickUntil = 0;
          }
        },
        true
      );
  }
  for (const el of [host, one('.site-head .brand'), one('.hero [data-download]'), one('.demo-group')])
    bindRing(el);
  const tourView = new IntersectionObserver((entries) => {
    const entry = entries.at(-1);
    if (entry.target !== miniature) return;
    inTour = entry.isIntersecting;
    if (inTour && !tourDraw && !paused) {
      try {
        tourDraw = makeLight(miniature, miniature, { scale: 0.87, poster: true });
      } catch {
        tourDraw = null;
      }
    }
    miniature.hidden = false;
    if (!tourDraw) miniature.removeAttribute('data-lit');
    kick();
  });
  miniature.onwebglcontextlost = (event) => {
    event.preventDefault();
    tourDraw = null;
    miniature.removeAttribute('data-lit');
  };
  miniature.onwebglcontextrestored = () => {
    tourView.disconnect();
    if (miniature.isConnected) tourView.observe(miniature);
  };
  document.addEventListener('tour-ring', (e) => {
    if (owner && !owner.isConnected) end();
    tourView.disconnect();
    inTour = false;
    miniature.remove();
    miniature.removeAttribute('data-lit');
    if (!e.detail) return;
    bindRing(e.detail);
    e.detail.append(miniature);
    tourView.observe(miniature);
  });
  window.addEventListener('blur', end);
  window.addEventListener('pagehide', end);
  host.onpointerleave = () => {
    px = py = 0;
  };
  canvas.onwebglcontextlost = (e) => {
    e.preventDefault();
    draw = null;
    host.classList.remove('ready');
  };
  canvas.onwebglcontextrestored = attach;
  new IntersectionObserver((entries) => {
    onscreen = entries[entries.length - 1].isIntersecting;
    if (onscreen && !initialized && !paused) attach();
    else kick();
  }, ringViewport).observe(host);
  new ResizeObserver(kick).observe(host);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) end();
    else kick();
  });
  document.addEventListener('site-color', kick);
  document.addEventListener('layer-change', kick);
  reduce.onchange = () => {
    paused = reduce.matches;
    if (onscreen && !paused && !initialized) attach();
    if (miniature.isConnected && !paused && !tourDraw) {
      tourView.disconnect();
      tourView.observe(miniature);
    }
    kick();
  };
}
all('.site-head .brand svg path').forEach((path, index) => path.style.setProperty('--n', index));
lightMotion();
ringSound(one('.ambience'), one('.field-art'), say, ringViewport);
