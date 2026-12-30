/* global $, $$, icon, paths, modal, notify, photoWipe, voiceSilk, watchPosition, watchTime, movieTimer, translations, playbackDisc, setPlaybackGlyph */
'use strict';

// This catalog shares the production glyphs, photo divider, playback clock
// and voice renderer. Its sample conversation exists only in this page.
(() => {
  document.documentElement.lang = 'ru';
  const token = (name) =>
    getComputedStyle(document.documentElement)
      .getPropertyValue('--ui-' + name)
      .trim();
  const accents = { spaces: 'pearl', chat: 'sky', drive: 'jade', events: 'rose', calls: 'iris' };
  const names = { spaces: 'Группы', chat: 'Чат', drive: 'Диск', events: 'События', calls: 'Звонки' };
  const accent = (name) => document.documentElement.style.setProperty('--accent-color', token(name));
  const photos = [
    { label: 'Луна над горами', src: '../samples/moonrise.jpg', file: 'moonrise.jpg', kind: 'photo' },
    { label: 'Северное сияние', src: '../samples/north-light.jpg', file: 'north-light.jpg', kind: 'photo' },
  ];
  paths.pair = '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M12 2v20M6 12h2m8 0h2"/>';
  paths.palette =
    '<circle cx="8" cy="8" r="5"/><circle cx="16" cy="8" r="5"/><circle cx="12" cy="15" r="5"/>';
  paths.localFilm = '<rect x="4" y="2" width="16" height="20" rx="3"/><path d="M10 9l5 3-5 3z"/>';
  for (const i of $$('i[data-icon]')) i.innerHTML = icon(i.dataset.icon);
  const make = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const portrait = (name, cls = '') => make('span', name[0], 'person ' + cls);
  const image = (photo) => {
    const img = new Image();
    img.src = photo.src;
    img.alt = photo.label;
    return img;
  };
  function choose(container, current) {
    for (const b of $$('button', container)) b.setAttribute('aria-pressed', String(b === current));
  }
  function toggles(query, change) {
    const group = $(query);
    for (const b of $$('button', group)) {
      if (!b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', 'false');
      b.onclick = () => {
        choose(group, b);
        change(b);
      };
    }
  }
  const sections = $$('main>section');
  const topics = $$('nav a');
  for (const a of topics) {
    const key = a.hash.slice(1);
    if (accents[key]) a.style.setProperty('--tint', token(accents[key]));
  }

  const rooms = [
    {
      name: 'общий',
      rows: [
        ['Мира', 'Собираю подборку для выставки. Какой снимок поставим первым?', 0],
        ['Лев', 'Мне нравится тёплый свет на склоне.'],
      ],
    },
    { name: 'план-съёмки', rows: [['Ника', 'Предлагаю встретиться за полчаса до заката.']] },
    { name: 'проявка', rows: [['Лев', 'Добавил северное сияние на Диск.', 1]] },
  ];
  let roomIndex = 0;
  function chat() {
    const channel = rooms[roomIndex];
    $('#channel').textContent = '#' + channel.name;
    const messages = $('#messages');
    messages.replaceChildren();
    for (const [author, copy, picture] of channel.rows) {
      const row = make('article');
      const text = make('div', null, 'text');
      text.append(make('b', author), make('span', copy));
      if (picture != null) text.append(image(photos[picture]));
      row.append(portrait(author, author === 'Мира' ? 'warm' : author === 'Вы' ? 'alt' : ''), text);
      messages.append(row);
    }
    messages.scrollTop = messages.scrollHeight;
  }
  $('#faces').append(portrait('Ника'), portrait('Лев', 'alt'), portrait('Мира', 'warm'));
  function channels() {
    $('#channels').replaceChildren();
    $('#resume').innerHTML = icon('chat') + 'В чат · #' + rooms[roomIndex].name;
    rooms.forEach(({ name, rows }, index) => {
      const b = make('button');
      b.innerHTML = icon('hash') + name;
      b.append(
        make(
          'small',
          rows.length + ' ' + (['сообщений', 'сообщение', 'сообщения'][rows.length] || 'сообщений')
        )
      );
      b.onclick = () => {
        roomIndex = index;
        location.hash = 'chat';
      };
      $('#channels').append(b);
    });
  }
  const editor = $('#compose input');
  editor.oninput = () => {
    rooms[roomIndex].draft = editor.value;
    $('#compose button').disabled = !editor.value.trim();
  };
  $('#compose').onsubmit = (event) => {
    event.preventDefault();
    if (!editor.value.trim()) return;
    rooms[roomIndex].rows.push(['Вы', editor.value.trim()]);
    editor.value = '';
    editor.oninput();
    chat();
    editor.focus();
  };

  const divider = photoWipe(photos, (el, file) => el.append(image(file)), 'Сравнить фото');
  $('#wipe').append(divider);
  let pick = null,
    finished = false;
  toggles('.vote', (b) => {
    if (finished) return;
    pick = Number(b.dataset.pick);
    $('#feedback').textContent = 'Ваш выбор можно изменить';
    $('#reveal').disabled = false;
  });
  function reset() {
    $('#feedback').textContent = 'Ваш голос виден только вам';
    $('#reveal').textContent = 'Показать итоги';
    $('#reveal').disabled = true;
    pick = null;
    finished = false;
    for (const b of $$('.vote button')) {
      b.disabled = false;
      b.setAttribute('aria-pressed', 'false');
    }
    const slider = $('input', divider);
    slider.value = '62';
    slider.oninput();
  }
  $('#replay').onclick = reset;
  reset();
  $('#reveal').onclick = () => {
    if (pick === null) return;
    const option = photos[pick].label;
    if (!finished) {
      finished = true;
      for (const b of $$('.vote button')) b.disabled = true;
      $('#feedback').textContent = option + ' · 1 голос из 1';
      $('#reveal').textContent = 'В пример чата';
      return;
    }
    roomIndex = 0;
    rooms[0].rows.push(['Вы', 'Итоги выбора · ' + option + ' · 1 голос из 1', pick]);
    reset();
    location.hash = 'chat';
  };
  $('#modal button').onclick = () => modal.close();
  modal.addEventListener('click', (event) => {
    if (event.target === modal) modal.close();
  });
  function files(target, items) {
    target.replaceChildren();
    for (const file of items) {
      const b = make('button');
      if (file.kind === 'photo') {
        b.append(image(file));
        b.onclick = () => {
          const close = make('button', null, 'tool');
          close.innerHTML = icon('close');
          close.setAttribute('aria-label', 'Закрыть');
          close.onclick = () => modal.close();
          modal.replaceChildren(close, image(file));
          modal.showModal();
        };
      } else {
        const art = make('span', null, 'play-art');
        art.innerHTML = icon('play');
        b.append(art);
        b.onclick = () => {
          location.hash = 'watch';
        };
      }
      b.append(make('span', file.file));
      target.append(b);
    }
  }
  let kind = 'all';
  function library() {
    const needle = $('#query').value.toLocaleLowerCase().trim();
    const matches = [...photos, { kind: 'video', file: 'Световые волны' }].filter(
      (f) =>
        (kind === 'all' || kind === f.kind) &&
        (f.file + ' ' + (f.label || '')).toLocaleLowerCase().includes(needle)
    );
    $('#matches').textContent = 'Найдено · ' + matches.length;
    $('#no-match').hidden = !!matches.length;
    files($('#library'), matches);
  }
  files($('#recent'), photos);
  toggles('#filters', (b) => {
    kind = b.dataset.kind;
    library();
  });
  $('#query').oninput = library;
  $('#clear').onclick = () => {
    $('#query').value = '';
    $('[data-kind=all]').click();
    $('#query').focus();
  };

  let time = 0,
    playing = false,
    localPause = false,
    filmLength = 24,
    pausedAt = 0,
    lastPaint = -1,
    origin = 0;
  let filmURL, filmMode;
  const playButton = $('#play');
  playButton.innerHTML = playbackDisc('movie-disc');
  let animatePlayback = false;
  function reflectMovie(on) {
    playButton.removeAttribute('aria-busy');
    setPlaybackGlyph(playButton, on, animatePlayback && !reduced.matches);
  }
  const timers = [];
  const watchText = $('#film-description').textContent;
  const movieViews = ['#leader', '#viewer'].map((selector, i) => {
    const canvas = make('canvas');
    canvas.width = 960;
    canvas.height = 600;
    const ctx = canvas.getContext('2d', { alpha: false });
    const tint = ctx.createLinearGradient(0, 0, 960, 0);
    ['#549eff', '#e7eaff', '#af9cff'].forEach((value, i) => tint.addColorStop(i / 2, value));
    const box = $(selector);
    box.append(canvas);
    let player;
    return {
      display(at) {
        if (player) return;
        ctx.fillStyle = '#0a0c15';
        ctx.fillRect(0, 0, 960, 600);
        ctx.strokeStyle = tint;
        const phase = (at * Math.PI) / 6;
        for (let line = 0; line < 28; line++) {
          ctx.globalAlpha = 0.16 + 0.58 * Math.pow(Math.sin(line * 0.29 + phase), 8);
          ctx.lineWidth = line % 8 === 0 ? 2.2 : 1.35;
          ctx.beginPath();
          for (let x = 0; x <= 960; x += 4) {
            const t = x / 960,
              k = line / 27;
            const y =
              300 +
              Math.sin(Math.PI * t) *
                (125 * Math.sin(6.7 * t + phase + 3 * k) +
                  78 * Math.cos(12 * t - 2 * phase - k) +
                  42 * Math.sin(18 * t - 7 * k + phase));
            ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      },
      reconfigure(url) {
        if (player) {
          player.pause();
          player.removeAttribute('src');
          player.load();
        }
        player = null;
        box.replaceChildren(canvas);
        if (!url) return;
        const v = make('video');
        v.muted = true;
        v.playsInline = true;
        v.onplaying = () => {
          if (!i && v === player && playing && !v.paused) reflectMovie(true);
        };
        v.onloadedmetadata = () => {
          if (v !== player) return;
          if (!playing && !time) v.currentTime = Math.min(0.08, v.duration / 2);
          if (!i && Number.isFinite(v.duration) && v.duration > 0) {
            filmLength = v.duration;
            $('#seek').max = filmLength;
            paint();
          }
        };
        v.onerror = () => {
          if (v === player) {
            changeFilm('waves');
            $('#film-note').textContent =
              'Этот браузер не открыл видео. Можно проверить синхронизацию на волнах.';
          }
        };
        v.src = url;
        player = v;
        box.replaceChildren(v);
      },
      move(at, run) {
        if (!player) return;
        if (player.readyState > 0 && Math.abs(player.currentTime - at) > 0.1) player.currentTime = at;
        if (!run) return player.pause();
        const current = player;
        current.play().catch((error) => {
          if (!i && player === current && playing && error.name !== 'AbortError') play(false);
        });
      },
    };
  });
  function position() {
    return watchPosition({ position: time, playing, duration: filmLength }, performance.now() - origin);
  }
  function paint() {
    const at = position();
    if (at >= filmLength && playing) {
      play(false);
      return;
    }
    $('#seek').value = at;
    const other = localPause ? pausedAt : at;
    $('#host-time').value = watchTime(at);
    $('#guest-time').value = watchTime(other);
    movieViews[0].display(at);
    movieViews[1].display(other);
  }
  function play(on, at = position()) {
    time = on && at >= filmLength ? 0 : at;
    origin = performance.now();
    playing = on;
    playButton.setAttribute('aria-label', on ? 'Пауза' : 'Смотреть');
    if (on && filmURL && !playButton.hasAttribute('data-playing'))
      playButton.setAttribute('aria-busy', 'true');
    else reflectMovie(on);
    movieViews[0].move(time, on);
    movieViews[1].move(localPause ? pausedAt : time, on && !localPause);
    paint();
    schedule();
  }
  playButton.onclick = (event) => {
    animatePlayback = event.detail !== 0;
    play(!playing);
  };
  $('#seek').oninput = (e) => play(playing, Number(e.target.value));
  $('#catch').onclick = () => {
    localPause = !localPause;
    pausedAt = position();
    $('#catch').textContent = localPause ? 'Догнать' : 'Пауза у зрителя';
    $('#catch').setAttribute('aria-pressed', String(localPause));
    movieViews[1].move(pausedAt, !localPause && playing);
    paint();
  };
  function tryTimer() {
    let position = 0,
      playing = false,
      since = performance.now();
    function set(active, at) {
      position = at;
      playing = active;
      since = performance.now();
      for (const timer of timers) timer.render();
      return true;
    }
    for (const [i, box] of $$('#watch .screen').entries()) {
      const read = () => ({
        snapshot: { own: i === 0, playing, position, countdown: playing ? 3 : 0 },
        elapsed: performance.now() - since,
      });
      timers.push(movieTimer(box, read, set, (key) => translations[key] || key));
    }
  }
  function changeFilm(mode, file) {
    play(false, 0);
    if (localPause) $('#catch').click();
    for (const timer of timers.splice(0)) timer.destroy();
    if (filmURL?.startsWith('blob:')) URL.revokeObjectURL(filmURL);
    filmMode = mode;
    const timer = mode === 'timer';
    const clip = mode === 'eclipse';
    $('#watch').classList.toggle('trying-timer', timer);
    $('#watch .transport').hidden = timer;
    for (const t of $$('#watch output')) t.hidden = timer;
    $('#film-description').textContent = timer
      ? 'Для телевизора и других плееров. Выставьте время у ведущего и запустите отсчёт. Когда увидите «Пуск», включите фильм у себя.'
      : watchText;
    for (const b of $$('#film-modes button')) b.setAttribute('aria-pressed', String(b.dataset.film === mode));
    filmURL = file ? URL.createObjectURL(file) : clip ? 'eclipse.mp4' : null;
    filmLength = clip ? 14 : 24;
    $('#seek').max = filmLength;
    $('#film-note').textContent = file
      ? 'Только на этом устройстве · ' + file.name
      : timer
        ? 'Общий сигнал старта без передачи видео'
        : (clip ? '«Затмение» · 14 с' : 'Световые волны · 24 с') + ' · Без звука и отправки файлов';
    for (const v of movieViews) v.reconfigure(filmURL);
    if (timer) tryTimer();
    paint();
  }
  for (const button of $$('#film-modes button')) button.onclick = () => changeFilm(button.dataset.film);
  $('#pick-movie').onclick = () => $('#movie').click();
  $('#movie').onchange = (e) => {
    if (e.target.files[0]) changeFilm('local', e.target.files[0]);
    e.target.value = '';
  };
  window.addEventListener('pagehide', () => {
    if (filmURL?.startsWith('blob:')) URL.revokeObjectURL(filmURL);
  });

  for (const key of Object.keys(names)) {
    const b = make('button', names[key]);
    b.style.setProperty('--sample', token(accents[key]));
    b.dataset.tone = accents[key];
    b.setAttribute('aria-pressed', String(key === 'calls'));
    $('#themes').append(b);
  }
  toggles('#themes', (b) => accent(b.dataset.tone));
  toggles('#sizes', (b) => ($('.mock-row').style.fontSize = b.dataset.size + 'px'));
  $('#save').onclick = () => {
    const b = $('#save');
    b.disabled = true;
    b.setAttribute('aria-busy', 'true');
    b.textContent = 'Сохраняем…';
    setTimeout(() => {
      b.removeAttribute('aria-busy');
      b.textContent = 'Сохранено';
      $('#undo').disabled = false;
    }, 480);
  };
  $('#undo').onclick = () => {
    $('#save').disabled = false;
    $('#save').textContent = 'Сохранить';
    $('#undo').disabled = true;
  };
  $('#show-detail').onclick = () => {
    $('#detail').hidden = !$('#detail').hidden;
    $('#show-detail').setAttribute('aria-expanded', String(!$('#detail').hidden));
  };
  const toggle = (b) => {
    const state = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(state));
    return state;
  };
  $('#star').onclick = (e) => toggle(e.currentTarget);
  async function copyValue(value) {
    try {
      await navigator.clipboard.writeText(value);
      notify('Скопировано · ' + value);
    } catch {
      notify(value);
    }
  }
  for (const key of [
    'chat',
    'drive',
    'events',
    'calls',
    'search',
    'upload',
    'download',
    'copy',
    'reply',
    'send',
    'photo',
    'mic',
    'video',
    'link',
    'people',
    'check',
  ]) {
    const item = make('button', null, 'square');
    item.title = key;
    item.setAttribute('aria-label', 'Скопировать SVG · ' + key);
    item.innerHTML = icon(key);
    item.onclick = () => copyValue(icon(key)).catch(() => {});
    $('#icons').append(item);
  }
  function luminance(value) {
    const channels = value
      .slice(1)
      .match(/../g)
      .map((h) => parseInt(h, 16) / 255);
    return channels.reduce(
      (sum, c, i) =>
        sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4),
      0
    );
  }
  const against = luminance(token('ink'));
  for (const key of [
    'pearl',
    'sky',
    'jade',
    'rose',
    'iris',
    'mint',
    'alert',
    'end-call',
    'ink',
    'ground',
    'canvas',
    'panel',
    'control',
    'line',
    'snow',
    'quiet',
    'slate',
  ]) {
    const value = token(key);
    const ratio = (luminance(value) + 0.05) / (against + 0.05);
    const b = make('button'),
      text = make('span');
    text.append(make('b', key), make('small', ratio.toFixed(2) + '∶1'));
    b.style.setProperty('--sample', value);
    b.append(make('i'), text, make('code', value.toUpperCase()));
    b.onclick = () => copyValue(value);
    $('#palette').append(b);
  }
  for (const [role, title] of [
    ['display', 'Северное сияние'],
    ['heading', 'События группы'],
    ['body', 'Возьмите с собой штатив.'],
    ['label', 'Поделиться итогами'],
  ]) {
    const row = make('div'),
      word = make('span', title);
    word.style.font = token(role);
    word.style.letterSpacing = token(role + '-tracking');
    row.append(word, make('code', role + ' · ' + token(role).split(' ')[1]));
    $('#type').append(row);
  }
  for (const key of [
    'compact',
    'gap',
    'inset',
    'section',
    'radius-small',
    'radius-regular',
    'radius-large',
    'target',
  ]) {
    const row = make('div'),
      bar = make('i');
    bar.style.width = token(key);
    row.append(bar, make('span', key), make('code', token(key)));
    $('#distances').append(row);
  }

  const silk = voiceSilk($('#motion'));
  silk.add($('#portrait'));
  let voice = 'remote',
    view = '',
    frame = 0,
    lastLevel = -1;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function meter(now) {
    const level = 0.2 + 0.67 * Math.abs(Math.sin(now / 310) * Math.cos(now / 860));
    silk.level($('#speaker'), voice === 'remote' ? level : 0);
    const mic = $('#microphone');
    mic.style.setProperty(
      '--level',
      String(voice === 'self' && mic.getAttribute('aria-pressed') === 'true' ? level : 0)
    );
  }
  function schedule() {
    if (frame || document.hidden) return;
    if (
      (view === 'watch' && playing) ||
      (view === 'motion' &&
        voice !== 'quiet' &&
        !reduced.matches &&
        $('#reduce').getAttribute('aria-pressed') !== 'true')
    )
      frame = requestAnimationFrame(step);
  }
  function step(now) {
    frame = 0;
    if (view === 'watch' && now - lastPaint > 32) {
      lastPaint = now;
      paint();
    }
    if (view === 'motion' && now - lastLevel > 64) {
      lastLevel = now;
      meter(now);
    }
    schedule();
  }
  function motion() {
    const still = reduced.matches || $('#reduce').getAttribute('aria-pressed') === 'true';
    silk.collapse(still || view !== 'motion');
    if (still) {
      silk.reset($('#speaker'));
      $('#microphone').style.setProperty('--level', '0');
    } else meter(performance.now());
    $('#speed').textContent = still
      ? 'Движение отключено'
      : 'Касание · ' + token('response') + '   Возврат · ' + token('settle');
    schedule();
  }
  toggles('#speakers', (b) => {
    voice = b.dataset.voice;
    motion();
  });
  $('#microphone').onclick = (e) => {
    toggle(e.currentTarget);
    motion();
  };
  $('#reduce').onclick = (e) => {
    toggle(e.currentTarget);
    motion();
  };
  reduced.addEventListener('change', motion);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) play(false);
    else schedule();
  });

  function navigate() {
    const section = sections.find((el) => el.id === location.hash.slice(1)) || sections[0];
    if (playing) play(false);
    view = section.id;
    for (const item of sections) item.hidden = item !== section;
    for (const a of topics) {
      if (a.hash === '#' + view) {
        a.setAttribute('aria-current', 'page');
        a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else a.removeAttribute('aria-current');
    }
    accent(accents[view] || 'iris');
    if (view === 'spaces') channels();
    if (view === 'chat') {
      editor.value = rooms[roomIndex].draft || '';
      editor.oninput();
      chat();
    }
    if (view === 'drive') library();
    if (view === 'watch') {
      if (!filmMode) changeFilm('eclipse');
      else play(false);
    } else if (filmMode === 'timer') {
      for (const timer of timers.splice(0)) timer.destroy();
      filmMode = undefined;
    }
    if (view === 'controls') accent($('#themes [aria-pressed=true]').dataset.tone);
    motion();
    document.title = section.querySelector('h1').textContent + ' · Pearl';
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', navigate);
  navigate();
})();
