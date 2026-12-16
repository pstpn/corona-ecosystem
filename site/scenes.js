'use strict';

// Keep the tour entirely in this tab, including queries and edits. The hosted
// page loads the static search module only as the reader reaches this section.
function groupFinder() {
  const root = one('#find');
  const input = one('#find-input');
  const results = one('#find-results');
  const status = one('#find-status');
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
    input.scrollIntoView({ block: 'center', behavior: reduce.matches ? 'instant' : 'smooth' });
  });
  document.addEventListener('site-language', () => refresh(true));
  document.addEventListener('tour-content', (e) => refresh(e.detail === 'reset'));
  refresh();
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.at(-1).isIntersecting) return;
      observer.disconnect();
      one('.night', root).hidden = false;
      prepare();
    },
    { rootMargin: '580px' }
  );
  observer.observe(root);
}

// Interpolate the media path while switching between direct and relayed calls.
function callRoutes() {
  const node = one('.signal'),
    dock = one('#path-tabs');
  let draw;
  let amount = 0,
    kind = 'direct',
    began = 0,
    startValue = 0;
  function plot(ctx, view, now, frozen) {
    const t = frozen ? 1 : waveClamp((now - began) / 300);
    amount = waveMix(startValue, Number(kind === 'relay'), t * t * (3 - 2 * t));
    draw ??= ribbon();
    draw(ctx, view, amount);
  }
  const refresh = kineticSurface(
    node,
    plot,
    ['Hold to send a pulse through the call', 'Удерживайте, чтобы отправить импульс'],
    {
      follow: 21,
      attack: 16,
      release: 9,
      pixelLimit: 1160000,
      advance(view, dt, pulse) {
        view.time += dt * 1.95 * (1 + 0.4 * view.pressure + 0.14 * view.approach);
        view.trail = Math.min(1, view.trail + dt * 1.4);
        view.echo = pulse * (1 - view.trail) ** 2;
      },
    }
  );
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
    const ways = [
      '<path d="M5 10h14"/><circle cx="3" cy="10" r="2"/><circle cx="21" cy="10" r="2"/>',
      '<path d="m4 14 6-7m4 0 6 7"/><circle cx="3" cy="15" r="2"/><circle cx="21" cy="15" r="2"/><circle cx="12" cy="5" r="2"/>',
    ];
    all('button', dock).forEach((el, i) =>
      el.insertAdjacentHTML('afterbegin', '<svg aria-hidden="true" viewBox="0 0 24 20">' + ways[i] + '</svg>')
    );
    dock.setAttribute('aria-label', say('Media path', 'Передача звука и видео'));
    const tryCalls = one('#try-calls');
    tryCalls.href = '#tour/' + lang + '/calls';
    tryCalls.onclick = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (location.hash !== tryCalls.hash) history.pushState(null, '', tryCalls.hash);
      selectView('calls', false, false);
      document.dispatchEvent(new CustomEvent('follow-call', { detail: event.detail === 0 }));
    };
    if (focus) one('#call-path-' + id).focus({ preventScroll: true });
    dock.dataset.route = id;
    began = performance.now();
    startValue = amount;
    refresh();
  }
  document.addEventListener('site-language', () => show(kind));
  show(kind);
}
groupFinder();
callRoutes();
