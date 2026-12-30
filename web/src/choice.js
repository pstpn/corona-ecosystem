'use strict';

// Both layers use one coordinate system. The native range supports touch,
// mouse and keyboard input without redrawing or resampling the images.
function photoWipe(pair, loadImage, label) {
  const frame = document.createElement('div');
  frame.className = 'ballot-wipe';
  const ratios = [];
  for (const file of pair) {
    const layer = document.createElement('div');
    layer.className = 'ballot-layer';
    frame.append(layer);
    loadImage(layer, file, (image) => {
      if (!image.naturalWidth || !image.naturalHeight) return;
      ratios.push(image.naturalWidth / image.naturalHeight);
      if (ratios.length === 2) {
        // Keep both originals visible and avoid square bars around two
        // landscape pictures. Tall photos still respect the sheet height.
        const ratio = Math.max(0.5, Math.min(...ratios, 3));
        frame.style.setProperty('--photo-ratio', String(ratio));
      }
    });
  }
  const handle = document.createElement('span');
  handle.className = 'ballot-handle';
  handle.innerHTML =
    '<svg width="26" height="22" viewBox="0 0 26 22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 6-5 5 5 5m10-10 5 5-5 5"/></svg>';
  frame.append(handle);
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = 0;
  slider.max = 100;
  slider.value = 50;
  slider.setAttribute('aria-label', label);
  slider.oninput = () => {
    frame.style.setProperty('--split', slider.value + '%');
    slider.setAttribute('aria-valuetext', pair[0].label + ' · ' + slider.value + '%');
  };
  slider.oninput();
  frame.append(slider);
  return frame;
}

// The menu and player setup share a single dialog, grip and backdrop.
// Each feature keeps its own body so a late vote or picker completion
// cannot change the controls, focus or busy state of the other page.
function togetherSheet(host, setSheet, reshape) {
  const panel = host.querySelector('.rtc-ballot');
  const trigger = host.querySelector('[data-ballot=open]');
  const back = panel.querySelector('[data-ballot=back]');
  const close = panel.querySelector('[data-ballot=dismiss]');
  const title = panel.querySelector('header b');
  let owner = 'ballot';
  return (key) => {
    const body = document.createElement('div');
    body.className = 'ballot-body';
    const note = document.createElement('p');
    note.className = 'rtc-feedback';
    note.setAttribute('role', 'alert');
    note.hidden = true;
    const showing = () => !panel.hidden && owner === key;
    function open(render, focus) {
      const first = panel.hidden;
      if (!first) reshape(panel);
      if (owner !== key) {
        delete back.dataset[owner];
        delete close.dataset[owner];
        back.dataset[key] = 'back';
        close.dataset[key] = 'dismiss';
        owner = key;
      }
      panel.classList.toggle('rtc-watch', owner === 'watch');
      panel.classList.remove('comparing');
      panel.querySelector('.ballot-body')?.remove();
      panel.querySelector('.rtc-feedback')?.remove();
      panel.append(body, note);
      render();
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      if (first) setSheet(panel);
      (focus?.() || (back.hidden ? close : back)).focus({ preventScroll: true });
    }
    function hide(focus = true, resume, release) {
      if (!showing()) return;
      function restore() {
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        setSheet(panel);
        resume?.();
        (back.hidden ? close : back).focus({ preventScroll: true });
      }
      panel.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      setSheet(null, focus ? restore : null);
      if (focus) trigger.focus({ preventScroll: true });
      // Keep the closing frame painted until the animation finishes or
      // is caught. Then drop decoded content and any private form values.
      const animations = panel.getAnimations?.() || [];
      Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        if (showing()) return;
        body.replaceChildren();
        release?.();
      });
    }
    return { panel, trigger, title, back, close, body, note, open, hide, showing };
  };
}

// Only an authenticated room member gets this control. Opening the sheet
// is local. Neither a draft nor its images are sent to the other members.
function callChoice(host, { request, sheet, tell, glyph, events, reshape, movie }) {
  const { panel, trigger, body, note, title, back, close, showing } = sheet;
  const prompt = host.querySelector('[data-ballot=prompt]');
  let version = -1;
  let current = null;
  let seen = '';
  let page = 'main';
  let draft;
  let searchTimer;
  let query = 0;
  let saving = false;
  let disposed = false;
  const images = new Map();
  const positions = new Map();
  function node(tag, name, text) {
    const item = document.createElement(tag);
    if (name) item.className = name;
    if (text != null) item.textContent = text;
    return item;
  }
  function button(key, label, name = '') {
    const item = node('button', name, label);
    item.type = 'button';
    item.dataset.ballot = key;
    return item;
  }
  function field(key, label, value, limit) {
    const el = node('input');
    el.type = 'text';
    el.placeholder = label;
    el.setAttribute('aria-label', label);
    el.autocomplete = 'off';
    el.maxLength = limit;
    el.value = value;
    el.dataset.field = key;
    el.oninput = () => {
      draft[key] = el.value;
      validate();
    };
    return el;
  }
  function message(text = '') {
    note.textContent = text;
    note.hidden = !text;
  }
  const problem = (e) => (e?.name === 'AbortError' ? tr('Try again') : tr(e?.message || 'Try again'));
  function header() {
    const tag = current ? current.id + (current.closed ? '-done' : '') : '';
    const label = tr('Together');
    trigger.title = label;
    trigger.setAttribute('aria-label', label);
    trigger.querySelector('span').textContent = label;
    trigger.classList.toggle('has-vote', !!current || movie.active());
    prompt.hidden = !current || seen === tag || current.own || (!current.closed && !!current.voted);
    if (!prompt.hidden) {
      prompt.querySelector('b').textContent = current.question;
      prompt.querySelector('span').textContent = current.closed ? tr('Results') : tr('Vote');
    }
  }
  function open(menu = false, focus) {
    if (trigger.hidden || disposed) return;
    if (current && !menu) seen = current.id + (current.closed ? '-done' : '');
    header();
    sheet.open(() => render(menu && movie.enabled() ? 'menu' : 'main', false), focus);
  }
  function hide() {
    if (!showing()) return;
    cancelSearch();
    images.clear();
    sheet.hide(!disposed, () => {
      if (page === 'pick' || body.querySelector('.ballot-loading')) render(page, false);
    });
  }
  function previous() {
    if (!showing()) return false;
    if (page === 'menu' || (page === 'main' && !movie.enabled())) hide();
    else if (page === 'main') render('menu', true, '[data-watch=decide]');
    else {
      const id = page === 'publish' || page === 'clear' ? page + '-view' : page;
      render('main', true, '[data-ballot=' + id + ']');
    }
    return true;
  }
  function sync(result) {
    if (disposed || !Number.isSafeInteger(result.version) || result.version < version) return;
    version = result.version;
    if (result.choiceEnabled === true) trigger.hidden = false;
    if (trigger.hidden || !Object.hasOwn(result, 'choice')) return;
    const old = current;
    current = result.choice;
    if (!current && !old) return;
    if (page === 'menu' && showing()) {
      if (old?.id !== current?.id) {
        draft = null;
        images.clear();
      }
      refresh();
      return;
    }
    if (old?.id !== current?.id) {
      draft = null;
      seen = '';
      images.clear();
      cancelSearch();
      if (!current) {
        hide();
        if (result.choiceRemoved === old?.id) tell(tr('A photo was removed. Voting stopped.'));
      } else if (showing()) render('main');
    } else if (showing()) {
      if (page === 'main' && (old.closed !== current.closed || old.published !== current.published)) {
        render('main');
      } else if (page === 'main') updateVotes();
      else if (page === 'publish' && current.published) render('main');
    }
    if (current && showing() && page !== 'menu') seen = current.id + (current.closed ? '-done' : '');
    header();
  }
  // One write at a time. A late reply cannot overwrite a newer poll, and
  // finishing a request never opens a sheet that the caller has dismissed.
  async function write(op, data = {}) {
    if (saving || disposed) return;
    const id = current?.id;
    saving = true;
    message();
    lock();
    try {
      const result = await request({ op, id, ...data }, version);
      if (!disposed) sync(result);
    } catch (error) {
      if (!disposed && showing() && current?.id === id) message(problem(error));
    } finally {
      saving = false;
      if (!disposed) lock();
    }
  }
  function lock() {
    body.setAttribute('aria-busy', String(saving));
    const loading = !!body.querySelector('.ballot-loading');
    for (const control of body.querySelectorAll('button[data-write],input[data-field]')) {
      control.disabled = saving || (loading && control.dataset.ballot === 'vote');
    }
    if (draft && !current) validate();
    if (current) updateVotes();
  }
  function commit(op, label, style = 'ballot-primary') {
    const btn = button(op, label, style);
    btn.dataset.write = '';
    btn.disabled = saving;
    return btn;
  }
  function validate() {
    const start = body.querySelector('[data-ballot=start]');
    if (!draft || !start) return;
    const complete = draft.files
      ? draft.selected.length === 2 && !body.querySelector('.ballot-loading')
      : draft.first.trim() &&
        draft.second.trim() &&
        draft.first.trim().toLowerCase() !== draft.second.trim().toLowerCase();
    start.disabled = saving || !complete || !draft.question.trim();
  }
  function loadImage(container, file, measured) {
    const wait = node('span', 'ballot-loading', tr('Loading…'));
    container.append(wait);
    const show = () => {
      wait.textContent = tr('Loading…');
      const key = file.file;
      if (!images.has(key)) {
        const job = request({ op: 'preview', file: key }).then(({ image }) => {
          if (typeof image !== 'string' || !image.startsWith('data:image/jpeg;base64,'))
            throw Error(tr('Try again'));
          return image;
        });
        images.set(key, job);
      }
      const job = images.get(key);
      job
        .then(async (src) => {
          if (!panel.contains(wait) || !showing()) return;
          const image = new Image();
          image.alt = file.label;
          image.src = src;
          await image.decode();
          if (!panel.contains(wait) || !showing()) return;
          wait.replaceWith(image);
          measured?.(image);
          lock();
        })
        .catch(() => {
          if (job === images.get(key)) images.delete(key);
          if (!panel.contains(wait) || !showing()) return;
          // Thumbnails sit inside vote buttons. Keep one retry outside
          // both options and above the comparison slider's hit area.
          wait.textContent = tr('Photo unavailable');
          if (!body.querySelector('[data-ballot=retry]')) {
            const retry = button('retry', tr('Try again'), 'ballot-secondary');
            retry.onclick = () => render(page, false);
            const target = body.querySelector('.ballot-wipe, .ballot-pair');
            if (target) target.after(retry);
            else body.append(retry);
          }
        });
    };
    show();
  }
  function setup() {
    draft ??= { question: tr('Which would you choose?'), first: '', second: '', files: true, selected: [] };
    title.textContent = tr('Choose together');
    const question = field('question', tr('Question'), draft.question, 160);
    const label = node('label', 'ballot-label', tr('Question'));
    label.append(question);
    const tabs = node('div', 'pearl-segments');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', tr('Options'));
    const photos = button('photos', tr('From Drive'));
    const words = button('words', tr('Text'));
    photos.setAttribute('aria-pressed', String(draft.files));
    words.setAttribute('aria-pressed', String(!draft.files));
    tabs.append(photos, words);
    body.append(label, tabs);
    if (draft.files) {
      const choose = button('pick', '', 'ballot-pick');
      choose.setAttribute('aria-label', tr('Choose two photos'));
      for (let i = 0; i < 2; i++) {
        const slot = node('span', 'ballot-slot');
        const file = draft.selected[i];
        if (file) {
          slot.append(node('b', '', file.label));
        } else {
          slot.innerHTML = glyph('plus');
          slot.append(node('span', '', i ? tr('Second photo') : tr('First photo')));
        }
        choose.append(slot);
      }
      body.append(choose);
      if (draft.selected.length === 2) {
        const preview = node('div', 'ballot-pair');
        for (const file of draft.selected) {
          const item = node('div', 'ballot-thumb');
          loadImage(item, file);
          preview.append(item);
        }
        choose.before(preview);
        choose.classList.add('ballot-change');
        choose.textContent = tr('Change photos');
        choose.setAttribute('aria-label', choose.textContent);
      }
    } else {
      body.append(
        field('first', tr('First option'), draft.first, 80),
        field('second', tr('Second option'), draft.second, 80)
      );
    }
    body.append(
      node(
        'p',
        'ballot-note',
        tr('Only space members in this call can vote. Results stay hidden until you close voting.')
      ),
      commit('start', tr('Start voting'))
    );
    validate();
  }
  function cancelSearch() {
    clearTimeout(searchTimer);
    query++;
  }
  function picker() {
    title.textContent = tr('Choose two photos');
    const search = node('input');
    search.type = 'search';
    search.maxLength = 200;
    search.placeholder = tr('Find a file');
    search.setAttribute('aria-label', search.placeholder);
    const list = node('div', 'ballot-files');
    const done = button('chosen', tr('Done'), 'ballot-primary');
    body.append(search, node('p', 'ballot-note', tr('JPEG or PNG · Up to 8 MB and 16 MP each')), list, done);
    function update() {
      done.disabled = draft.selected.length !== 2;
      done.textContent = tr('Done') + ' · ' + draft.selected.length + '/2';
      for (const row of list.querySelectorAll('[data-file]')) {
        const index = draft.selected.findIndex((item) => item.file === Number(row.dataset.file));
        row.setAttribute('aria-pressed', String(index >= 0));
        row.disabled = index < 0 && draft.selected.length === 2;
        row.lastElementChild.textContent = index < 0 ? '' : String(index + 1);
      }
    }
    async function files(before) {
      const requestId = ++query;
      const loading = node('p', 'ballot-note', tr('Loading…'));
      list.append(loading);
      try {
        const result = await request({ op: 'files', filter: search.value.trim(), before });
        if (query !== requestId) return;
        if (showing()) reshape(panel);
        loading.remove();
        for (const file of result.files) {
          const row = button('select', '', 'ballot-file');
          row.dataset.file = file.id;
          const info = node('span', '');
          info.append(
            node('b', '', file.name),
            node(
              'small',
              '',
              file.mime.split('/')[1].toUpperCase() +
                ' · ' +
                new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(file.size / 1048576) +
                ' ' +
                tr('MB')
            )
          );
          row.append(info, node('span', ''));
          row.onclick = () => {
            const index = draft.selected.findIndex((item) => item.file === file.id);
            if (index >= 0) draft.selected.splice(index, 1);
            else if (draft.selected.length < 2) draft.selected.push({ file: file.id, label: file.name });
            update();
          };
          list.append(row);
        }
        if (!list.childElementCount)
          list.append(node('p', 'ballot-note', search.value ? tr('No matches') : tr('No photos yet')));
        if (result.more && result.files.length) {
          const more = button('more', tr('Load more'), 'ballot-secondary');
          more.onclick = () => {
            more.remove();
            files(result.files.at(-1).id);
          };
          list.append(more);
        }
        update();
      } catch (error) {
        if (query !== requestId) return;
        const retry = button('retry', tr('Try again'), 'ballot-secondary');
        retry.onclick = () => {
          retry.remove();
          loading.remove();
          files(before);
        };
        loading.textContent = problem(error);
        list.append(retry);
      }
    }
    search.oninput = () => {
      cancelSearch();
      list.replaceChildren();
      searchTimer = setTimeout(() => files(), 200);
    };
    update();
    files();
  }
  function comparison() {
    title.textContent = tr('Compare photos');
    body.append(photoWipe(current.options, loadImage, tr('Compare photos')));
    const captions = node('div', 'ballot-pair');
    for (const item of current.options) captions.append(node('b', '', item.label));
    const next = current.closed ? tr('Results') : current.voted ? tr('Back to options') : tr('Vote');
    body.append(captions, button('back', next, 'ballot-primary'));
  }
  function ballot() {
    title.textContent = current.closed ? tr('Results') : tr('Choose together');
    body.append(node('h3', '', current.question));
    const photos = !!current.options[0].file;
    const list = node('div', photos ? 'ballot-pair' : 'ballot-list');
    for (const [i, item] of current.options.entries()) {
      const row = current.closed ? node('div', 'ballot-option') : commit('vote', '', 'ballot-option');
      row.dataset.option = String(i + 1);
      if (photos) {
        const thumb = node('div', 'ballot-thumb');
        row.append(thumb);
        loadImage(thumb, item);
      }
      row.append(node('b', '', item.label));
      const tick = node('span', 'ballot-tick');
      tick.innerHTML = glyph('check');
      tick.setAttribute('aria-hidden', 'true');
      row.append(tick);
      if (current.closed) {
        const votes = current.counts[i];
        const amount = current.votes ? Math.round((100 * votes) / current.votes) : 0;
        const bar = node('span', 'ballot-meter');
        const fill = node('i');
        fill.style.width = amount + '%';
        bar.append(fill);
        row.append(node('span', 'ballot-totals', votes + ' · ' + amount + '%'), bar);
      }
      list.append(row);
    }
    body.append(list);
    if (photos) body.append(button('compare', tr('Compare photos'), 'ballot-secondary'));
    const progress = node('p', 'ballot-progress');
    progress.setAttribute('role', 'status');
    body.append(progress);
    if (current.own) {
      if (!current.closed) body.append(commit('close', tr('End voting')));
      else {
        if (current.published) body.append(node('p', 'ballot-sent', tr('Shared in chat')));
        else body.append(button('publish-view', tr('Share result in chat'), 'ballot-primary'));
        body.append(button('clear-view', tr('Dismiss result'), 'ballot-secondary'));
      }
    }
    updateVotes();
  }
  function updateVotes() {
    const status = body.querySelector('.ballot-progress');
    if (!status || !current) return;
    const count = current.votes + ' / ' + current.eligible;
    const text = current.closed
      ? tr('Voting has ended.')
      : current.voted
        ? tr('You can change your vote.')
        : tr('Tap an option to vote.');
    status.textContent = text + ' · ' + count;
    for (const option of body.querySelectorAll('[data-option]')) {
      const voted = current.voted === Number(option.dataset.option);
      if (!current.closed) option.setAttribute('aria-pressed', String(voted));
      option.querySelector('.ballot-tick').hidden = !voted;
    }
  }
  function confirm() {
    const publish = page === 'publish';
    title.textContent = publish ? tr('Share result in chat') : tr('Dismiss result');
    body.append(node('h3', '', current.question));
    if (publish) {
      for (const [i, item] of current.options.entries())
        body.append(node('p', '', item.label + ' · ' + current.counts[i]));
      body.append(
        node(
          'p',
          'ballot-note',
          tr('Everyone in this channel will see the question, both options and the totals.')
        )
      );
    } else
      body.append(node('p', 'ballot-note', tr('This will remove the result from the call for everyone.')));
    body.append(
      commit(publish ? 'publish' : 'clear', publish ? tr('Send to chat') : tr('Dismiss result')),
      button('back', tr('Cancel'), 'ballot-secondary')
    );
  }
  function menu() {
    title.textContent = tr('Together');
    const video = movie.menuItem(
      'movie',
      movie.visible() ? tr('Return to video') : tr('Watch together'),
      movie.active() ? movie.label() : tr('Video link, Drive or your own file'),
      'movie'
    );
    const vote = movie.menuItem(
      'decide',
      current?.closed ? tr('Results') : tr('Choose together'),
      current?.question || tr('Compare two photos or vote on an idea'),
      'ballot'
    );
    body.append(video, vote);
  }
  function refresh() {
    header();
    if (showing() && page === 'menu') {
      const focused = document.activeElement?.dataset.watch;
      body.replaceChildren();
      menu();
      if (focused && ['movie', 'decide'].includes(focused))
        body.querySelector('[data-watch=' + focused + ']')?.focus({ preventScroll: true });
    }
  }
  function render(next, animate = true, focus) {
    cancelSearch();
    if (animate) {
      positions.set(page, panel.scrollTop);
      reshape(panel);
    }
    page = next;
    back.hidden = next === 'menu' || (next === 'main' && !movie.enabled());
    panel.classList.toggle('comparing', next === 'compare');
    body.replaceChildren();
    panel.scrollTop = 0;
    message();
    if (next === 'menu') menu();
    else if (next === 'pick') picker();
    else if (next === 'compare') comparison();
    else if (next !== 'main') confirm();
    else if (current) ballot();
    else setup();
    lock();
    if (focus) panel.scrollTop = positions.get(next) || 0;
    if (animate)
      ((focus && body.querySelector(focus)) || (back.hidden ? close : back)).focus({ preventScroll: true });
  }
  trigger.onclick = () => open(true);
  prompt.onclick = () => open();
  body.addEventListener(
    'click',
    (event) => {
      const key = event.target.closest('button[data-watch]')?.dataset.watch;
      if (page !== 'menu' || !showing()) return;
      if (key === 'movie') {
        if (movie.visible()) return hide();
        const top = panel.scrollTop;
        movie.open(() =>
          open(true, () => {
            panel.scrollTop = top;
            return body.querySelector('[data-watch=movie]');
          })
        );
      }
      if (key === 'decide') {
        if (current) seen = current.id + (current.closed ? '-done' : '');
        render('main');
        header();
      }
    },
    events
  );
  panel.addEventListener(
    'click',
    (event) => {
      const el = event.target.closest('button[data-ballot]');
      if (!el || el.disabled || !showing()) return;
      const key = el.dataset.ballot;
      if (key === 'dismiss') return hide();
      if (key === 'back') return previous();
      if (saving) return;
      if (key === 'words' || key === 'photos') {
        draft.files = key === 'photos';
        render('main', true, '[aria-pressed=true]');
      } else if (key === 'pick') render('pick');
      else if (key === 'chosen') {
        images.clear();
        render('main', true, '[data-ballot=pick]');
      } else if (key === 'start') {
        const options = draft.files
          ? draft.selected.map(({ file }) => ({ file }))
          : [draft.first, draft.second].map((value) => ({ label: value.trim() }));
        write('start', { question: draft.question.trim(), options });
      } else if (key === 'compare') render('compare');
      else if (key === 'vote') write('vote', { option: Number(el.dataset.option) });
      else if (key === 'close') write('close');
      else if (key === 'publish-view') render('publish');
      else if (key === 'clear-view') render('clear');
      else if (key === 'publish') write('publish', { language: lang });
      else if (key === 'clear') write('clear');
    },
    events
  );
  events.signal.addEventListener(
    'abort',
    () => {
      disposed = true;
      cancelSearch();
      images.clear();
      draft = current = null;
      body.replaceChildren();
    },
    { once: true }
  );
  return { showing, sync, hide, previous, refresh };
}
