'use strict';

// Keep the tour entirely in this tab, including queries and edits. The hosted
// page loads the static search module only as the reader reaches this section.
function groupFinder() {
  const root = one('#find');
  const input = one('#find-input');
  const results = one('#find-results');
  const status = one('#find-status');
  const night = one('.night', root);
  if (assets.previews) {
    night.sizes = '100vw';
    night.srcset =
      assets.previews['north-light-820'] + ' 820w, ' + assets.previews['north-light-1600'] + ' 1600w';
  }
  night.src = assets.previews?.['north-light-1600'] || assets.north;
  let modulePromise,
    compiledModule,
    lookup,
    items,
    previousOrder = '';
  const lines = () => items.map(({ type, text }) => type + '\t' + text.replace(/[\n\r\t]/g, ' '));

  function entriesForGroup() {
    const files = Object.entries(photos).map(([id, f]) => ({
      type: 2,
      key: 'file-' + id,
      id,
      label: f.name,
      note: describe(id),
      text: [
        ...f.label,
        f.name,
        people[f.author],
        id === 'list' ? say('camera tripod lens battery', 'фотоаппарат штатив объектив аккумулятор') : '',
      ].join(' '),
    }));
    const events = walks.map((walk, i) => ({
      type: 3,
      key: 'event-' + i,
      id: i,
      label: say(...walk.title),
      note: say(...walk.place) + ' · ' + formatDate(walk.start),
      text: [...walk.title, ...walk.place].join(' '),
    }));
    const messages = posts.map((post, i) => ({
      type: 1,
      key: 'post-' + i,
      id: i,
      label: post.text ? say(...post.text) : photos[post.file].name,
      note: people[post.author] + ' · #general',
      author: post.author,
      text: [people[post.author], ...(post.text || []), post.file ? photos[post.file].name : ''].join(' '),
    }));
    return [
      files[1],
      events[0],
      messages[2],
      files[0],
      files[2],
      events[1],
      ...messages.filter((_, i) => i !== 2),
    ];
  }

  async function loadModule() {
    if (!('WebAssembly' in window)) return null;
    const url = assets.index;
    if (url.startsWith('data:')) {
      const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
      return WebAssembly.compile(bytes);
    }
    const response = await fetch(url);
    if (!response.ok) throw Error('Missing search module');
    return WebAssembly.compile(await response.arrayBuffer());
  }
  function prepare() {
    if (modulePromise) return;
    modulePromise = loadModule()
      .then((compiled) => {
        if (!compiled) return;
        compiledModule = compiled;
        lookup = indexRows(compiled, lines());
        render();
      })
      .catch(() => {
        lookup = null;
      });
  }

  function go(item, origin) {
    if (item.type === 2) {
      filePreview(item.id, origin);
      return;
    }
    const event = item.type === 3;
    selectView(event ? 'events' : 'chat');
    const target = all(event ? '.walk' : '.post', panel)[item.id];
    if (!target) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center', behavior: reduce.matches ? 'instant' : 'smooth' });
    if (!reduce.matches) {
      target.animate(
        [
          { backgroundColor: 'transparent' },
          { backgroundColor: 'rgba(150,198,255,.16)', offset: 0.44 },
          { backgroundColor: 'transparent' },
        ],
        { duration: 1600, easing: 'ease-out' }
      );
    }
  }

  function render() {
    const value = input.value.trim().slice(0, 160);
    let list = items;
    if (value) {
      if (lookup) {
        try {
          list = lookup(value, 0, false).hits.map((hit) => items[hit.row]);
        } catch {
          lookup = null;
        }
      }
      if (!lookup) {
        const words = value.toLocaleLowerCase().split(/\s+/);
        list = items.filter((item) => words.every((word) => item.text.toLocaleLowerCase().includes(word)));
      }
    }
    const visible = list.slice(0, value ? 48 : 4);
    const order = visible.map((item) => item.key).join('|');
    const old = new Map(all('button', results).map((b) => [b.dataset.hit, b.offsetTop]));
    const elements = visible.map((item) => {
      const b = el('button', { type: 'button', 'data-hit': item.key });
      const preview = el('span', { class: 'found-icon', 'aria-hidden': 'true' });
      if (item.type === 1) preview.innerHTML = face(item.author);
      if (item.type === 2) preview.innerHTML = item.id === 'list' ? svg('file') : thumb(item.id, 'icon');
      if (item.type === 3) preview.innerHTML = stamp(walks[item.id]);
      const copy = el('span', { class: 'found-copy' });
      copy.append(el('strong', {}, item.label), el('small', {}, item.note));
      b.append(preview, copy);
      b.insertAdjacentHTML('beforeend', svg('right'));
      b.onclick = () => go(item, b);
      return b;
    });
    if (!elements.length)
      elements.push(
        el(
          'p',
          { class: 'no-hits' },
          say(
            'No matches. Try a name or part of a word.',
            'Ничего не найдено. Попробуйте имя или часть слова.'
          )
        )
      );
    results.replaceChildren(...elements);
    results.scrollTop = 0;
    if (!reduce.matches && previousOrder && order !== previousOrder) {
      for (const row of elements) {
        const top = old.get(row.dataset.hit);
        if (top === undefined) continue;
        const dy = top - row.offsetTop;
        if (dy)
          row.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'translateY(0)' }], {
            duration: 190,
            easing: 'cubic-bezier(.15,.7,.25,1)',
          });
      }
    }
    previousOrder = order;
    status.textContent = say('Results shown', 'Результатов на экране') + ' — ' + visible.length;
    for (const word of all('[data-word]', root))
      word.setAttribute('aria-pressed', String(word.textContent === value));
  }
  function refresh(clear = false) {
    if (clear) input.value = '';
    input.placeholder = say('Search Afterglow', 'Поиск в Afterglow');
    items = entriesForGroup();
    lookup = null;
    if (compiledModule) {
      try {
        lookup = indexRows(compiledModule, lines());
      } catch {
        lookup = null;
      }
    }
    render();
  }
  for (const button of all('[data-word]', root))
    button.onclick = () => {
      input.value = button.textContent;
      prepare();
      render();
      if (matchMedia('(pointer:fine)').matches) input.focus({ preventScroll: true });
    };
  input.onfocus = prepare;
  input.oninput = () => {
    prepare();
    render();
  };
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      const first = one('button', results);
      if (e.key === 'Enter') first?.click();
      else first?.focus();
    }
  };
  results.addEventListener('keydown', (e) => {
    if (!['ArrowUp', 'ArrowDown', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    const rows = all('button', results);
    const i = rows.indexOf(e.target);
    if (e.key === 'Escape' || (e.key === 'ArrowUp' && i <= 0)) input.focus();
    else rows[Math.min(rows.length - 1, i + (e.key === 'ArrowUp' ? -1 : 1))]?.focus();
  });
  document.addEventListener('keydown', (e) => {
    if (
      e.key !== '/' ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      one('dialog[open]') ||
      e.target.closest('input,textarea,select,[contenteditable]')
    )
      return;
    e.preventDefault();
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: 'center' });
  });
  document.addEventListener('site-language', () => refresh(true));
  document.addEventListener('tour-content', (e) => refresh(e.detail === 'reset'));
  refresh();
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      prepare();
    },
    { rootMargin: '250px' }
  );
  observer.observe(root);
}

// Two ends of the same bundle. The relay draws both halves through a third
// point. The wave travels once per interaction, then leaves a still trace.
function callRoutes() {
  const node = one('.signal'),
    dock = one('#path-tabs'),
    canvas = one('canvas', node);
  const ctx = canvas.getContext('2d');
  const caption = one('#path-caption');
  let kind = 'direct',
    amount = 0,
    startValue = 0,
    began = 0,
    frame = 0,
    last = 0,
    visible = false;
  const width = () => node.clientWidth;
  function plot(t) {
    if (!ctx) return;
    const w = width(),
      h = node.clientHeight;
    if (!w || !h) return;
    const d = Math.min(devicePixelRatio || 1, 2, Math.sqrt(1500000 / (w * h)));
    const W = Math.round(w * d),
      H = Math.round(h * d);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const margin = one('.left', node).offsetWidth / 2 + 1;
    const span = w - margin * 2;
    const steps = Math.max(120, Math.ceil(span / 4.5));
    const tau = Math.PI * 2;
    const amp = Math.min(h * 0.355, span * 0.206);
    const base = h * 0.52;
    const pulse = t > 0 && t < 1 ? Math.sin(t * Math.PI) : 0;
    ctx.globalCompositeOperation = 'lighter';
    const color = ctx.createLinearGradient(margin, 0, w - margin, 0);
    color.addColorStop(0, '#83cfff');
    color.addColorStop(0.24, '#92b9ef');
    color.addColorStop(0.5, kind === 'direct' ? '#dce4f9' : '#90e3c9');
    color.addColorStop(0.78, '#9bafff');
    color.addColorStop(1, '#c7caff');
    ctx.strokeStyle = color;
    ctx.lineWidth = w < 520 ? 0.72 : 0.89;
    const count = w < 520 ? 58 : 93;
    const field = Array.from({ length: steps + 1 }, (_, j) => {
      const u = j / steps,
        m = Math.sin(u * Math.PI);
      const envelope = m ** 0.68;
      const route = -h * 0.265 * amount * m ** 3;
      const throat = 1 - amount * Math.exp(-600 * (u - 0.5) ** 2);
      const raw = amp * envelope * throat;
      const twist = tau * (u * 1.35 + 0.24 * Math.sin(tau * u * 1.84) + pulse * 0.1 * Math.cos(tau * u));
      const extra = 0.68 + 0.24 * Math.cos(tau * u * 2.7 + 0.3);
      return {
        x: margin + u * span,
        y: base + route,
        main: raw * extra,
        twist,
        shoulder: raw * 0.18 * Math.cos(13 * u + 0.5),
        pulse: Math.exp(-200 * (u - t) ** 2) * pulse,
      };
    });
    for (let i = 0; i < count; i++) {
      const n = i / (count - 1),
        k = 2 * n - 1;
      const phase = tau * (n + 0.095 * Math.cos(9 * n)) + pulse * 0.62;
      ctx.beginPath();
      for (const point of field) {
        const { x, main, twist, shoulder } = point;
        const y =
          point.y +
          main *
            (0.82 * Math.sin(twist + phase) + 0.17 * Math.sin(2.4 * twist - 3 * phase) + 0.075 * k) *
            (1 + 0.3 * point.pulse) +
          shoulder * Math.sin(phase * 3.1);
        ctx.lineTo(x, y);
      }
      ctx.globalAlpha = 0.12 + 0.2 * (0.5 + 0.5 * Math.sin(6 * n + 1));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  function tick(now) {
    frame = 0;
    if (!visible || document.hidden) return;
    const elapsed = now - began;
    if (elapsed < 2200 && now - last < 31) {
      frame = requestAnimationFrame(tick);
      return;
    }
    last = now;
    const target = Number(kind === 'relay');
    amount = target + (startValue - target) * Math.pow(1 - Math.min(1, elapsed / 620), 3);
    plot(Math.min(1, elapsed / 2200));
    if (elapsed < 2200) frame = requestAnimationFrame(tick);
  }
  function play() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    began = performance.now();
    startValue = amount;
    if (reduce.matches || !visible || document.hidden) {
      amount = Number(kind === 'relay');
      if (visible) plot(1);
    } else frame = requestAnimationFrame(tick);
  }
  function show(id, focus = false) {
    kind = id;
    node.dataset.route = id;
    tabs(
      dock,
      [
        ['direct', say('Direct', 'Напрямую')],
        ['relay', say('Via TURN', 'Через TURN')],
      ],
      id,
      'call-path',
      (key) => show(key, true)
    );
    dock.setAttribute('aria-label', say('Media path', 'Передача звука и видео'));
    caption.textContent =
      id === 'relay'
        ? say(
            'When a direct connection fails, a TURN relay can forward the encrypted stream.',
            'Если устройства не могут соединиться напрямую, ретранслятор TURN передаёт зашифрованный поток между ними.'
          )
        : say(
            'The server connects the participants. Audio and video travel directly between devices.',
            'Сервер помогает установить связь. Звук и видео передаются с устройства на устройство.'
          );
    one('#try-calls').href = '#tour/' + lang + '/calls';
    if (focus) one('#call-path-' + id).focus({ preventScroll: true });
    play();
  }
  const visibleState = new IntersectionObserver(
    ([entry]) => {
      visible = entry.isIntersecting;
      play();
    },
    { threshold: 0.12 }
  );
  visibleState.observe(node);
  new ResizeObserver(() => {
    if (visible) plot(1);
  }).observe(node);
  document.addEventListener('visibilitychange', play);
  document.addEventListener('site-language', () => show(kind));
  reduce.addEventListener('change', play);
  show(kind);
}
groupFinder();
callRoutes();
