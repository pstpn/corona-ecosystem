// Animate a disclosure's actual height, including quick reversals. Keep the
// native summary and details semantics as the no-script fallback.
function moveAnswer(item, opened, animate = true) {
  const summary = one('summary', item);
  if ((!animate || reduce.matches) && !item.motion) {
    item.open = opened;
    item.dataset.expanded = String(opened);
    summary.setAttribute('aria-expanded', String(opened));
    return;
  }
  const old = item.getBoundingClientRect().height;
  item.motion?.cancel();
  item.dataset.expanded = String(opened);
  summary.setAttribute('aria-expanded', String(opened));
  item.open = true;
  const natural = item.getBoundingClientRect().height;
  const target = opened ? natural : summary.offsetHeight;
  const box = one('.answer-text', item);
  const finish = () => {
    item.open = opened;
    item.motion = null;
    item.classList.remove('moving');
    box.getAnimations().forEach((a) => a.cancel());
  };
  if (!animate || reduce.matches || !item.animate || Math.abs(old - target) < 1) return finish();
  item.classList.add('moving');
  const duration = opened ? 355 : 272;
  const easing = 'cubic-bezier(.18,.84,.27,1)';
  item.motion = item.animate([{ height: old + 'px' }, { height: target + 'px' }], { duration, easing });
  item.motion.onfinish = finish;
  box.getAnimations().forEach((a) => a.cancel());
  box.animate(
    opened
      ? [
          { opacity: 0, translate: '0 -8px' },
          { opacity: 1, translate: '0 0' },
        ]
      : [{ opacity: 1 }, { opacity: 0, translate: '0 -6px' }],
    { duration: opened ? 270 : 132, easing, fill: 'forwards' }
  );
}
function questions() {
  const area = one('.answers'),
    container = one('.source-row');
  const rows = all('details', area);
  const wide = matchMedia('(min-width:800px)');
  const topics = {
    cost: ['Cost', 'Стоимость'],
    privacy: ['Privacy', 'Приватность'],
    network: ['Network', 'Сеть'],
    mobile: ['Mobile', 'Телефон'],
    integrations: ['Integrations', 'Интеграции'],
  };
  const marks = {
    cost: '<path d="M3 4h9l9 9-8 8-10-10z"/><circle cx="8" cy="8" r="1.25"/>',
    privacy: '<path d="M12 2.8 4 6v5.1c0 4.7 3.8 8 8 10.1 4.2-2.1 8-5.4 8-10.1V6zM9 12l2 2 4-4"/>',
    network: '<path d="M2 8q10-9 20 0M5.5 12q6.5-6 13 0M9 16q3-3 6 0"/><circle cx="12" cy="19.3" r=".75"/>',
    mobile: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18.5h2"/>',
    integrations:
      '<path d="m9 15 6-6m-2.5-3 2-2a4 4 0 0 1 5.6 5.6l-3.8 3.8M11.5 18l-2 2a4 4 0 0 1-5.6-5.6l3.8-3.8"/>',
  };
  const art = (topic) =>
    '<svg class="topic-art" viewBox="0 0 24 24" aria-hidden="true">' + marks[topic] + '</svg>';
  // Keep the text, links and language data in one place. Move the answer
  // between its disclosure and the adjacent panel when the layout changes.
  const content = el('div', { class: 'faq-switch', hidden: '' });
  const index = el('div', {
    class: 'faq-index',
    role: 'tablist',
    'aria-orientation': 'vertical',
    'aria-labelledby': 'questions-title',
  });
  const panels = el('div', { class: 'faq-panels' });
  content.append(index, panels);
  container.append(content);
  let selected = 0;
  const entries = rows.map((item, i) => {
    const topic = item.dataset.topic;
    const [en, ru] = topics[topic];
    const summary = one('summary', item);
    const question = el(
      'h3',
      { 'data-en': summary.dataset.en, 'data-ru': summary.dataset.ru },
      summary.textContent
    );
    delete summary.dataset.en;
    delete summary.dataset.ru;
    const label = el('span', { 'data-en': en, 'data-ru': ru }, say(en, ru));
    const box = el('div', { class: 'answer-text', id: 'answer-' + topic });
    box.append(question);
    while (summary.nextSibling) box.append(summary.nextSibling);
    item.append(box);
    summary.replaceChildren(label);
    summary.setAttribute('aria-controls', box.id);
    // Keep an explicit arrow on the selected row even without color.
    summary.insertAdjacentHTML('afterbegin', art(topic));
    summary.insertAdjacentHTML('beforeend', svg('arrow'));
    for (const link of all('a', box)) {
      const text = el('span', {}, link.textContent);
      if (link.dataset.ru) {
        text.dataset.ru = link.dataset.ru;
        text.dataset.en = link.dataset.en;
        delete link.dataset.ru;
        delete link.dataset.en;
      }
      link.replaceChildren(text);
      link.insertAdjacentHTML('beforeend', svg('external'));
    }
    const button = el('button', {
      type: 'button',
      id: 'topic-' + topic,
      'data-topic': topic,
      role: 'tab',
      'aria-controls': 'panel-' + topic,
    });
    button.innerHTML = art(topic);
    button.append(label.cloneNode(true));
    button.insertAdjacentHTML('beforeend', svg('arrow'));
    const panel = el('section', {
      role: 'tabpanel',
      id: 'panel-' + topic,
      'data-topic': topic,
      'aria-labelledby': button.id,
      tabindex: '0',
    });
    panel.innerHTML = art(topic);
    index.append(button);
    panels.append(panel);
    button.addEventListener('click', () => show(i));
    button.addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const last = rows.length - 1;
      const to =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? last
            : (i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      show(to);
      entries[to].button.focus({ preventScroll: true });
    });
    summary.addEventListener('click', (e) => {
      e.preventDefault();
      const open = item.dataset.expanded !== 'true';
      if (open) {
        const previous = rows[selected];
        if (selected !== i && previous.dataset.expanded === 'true') moveAnswer(previous, false);
        selected = i;
      }
      moveAnswer(item, open);
    });
    return { item, button, panel, box, summary };
  });
  function show(next, animate = true) {
    const changed = selected !== next;
    selected = next;
    entries.forEach(({ button, panel }, i) => {
      button.tabIndex = i === next ? 0 : -1;
      button.setAttribute('aria-selected', String(i === next));
      panel.hidden = i !== next;
    });
    if (changed && animate && !reduce.matches) {
      const { panel, box } = entries[next];
      const parts = [one('.topic-art', panel), ...box.children];
      parts.forEach((part, i) => {
        part
          .getAnimations()
          .filter((a) => a.id === 'topic-in')
          .forEach((a) => a.cancel());
        part.animate(
          [
            { opacity: 0, translate: '0 7px' },
            { opacity: 1, translate: 'none' },
          ],
          {
            id: 'topic-in',
            duration: 290,
            easing: 'cubic-bezier(.16,1,.3,1)',
            delay: i * 21,
            fill: 'backwards',
          }
        );
      });
    }
  }
  function layout() {
    const focused = entries.findIndex(({ button, summary }) =>
      [button, summary].includes(document.activeElement)
    );
    const split = wide.matches;
    area.hidden = split;
    content.hidden = !split;
    entries.forEach(({ item, panel, box }, i) => {
      if (split) {
        moveAnswer(item, false, false);
        panel.append(box);
      } else {
        item.append(box);
        moveAnswer(item, i === selected, false);
      }
    });
    if (split) show(selected, false);
    if (focused !== -1) entries[focused][split ? 'button' : 'summary'].focus({ preventScroll: true });
  }
  wide.addEventListener('change', layout);
  layout();
}
questions();

function dismissLayer(dialog, after) {
  if (!dialog.open || dialog.closing) return;
  const complete = () => {
    dialog.closing = false;
    dialog.close();
    if (after) after();
  };
  if (reduce.matches || !dialog.animate) return complete();
  dialog.closing = true;
  dialog
    .animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'translateY(8px)' },
      ],
      { duration: 145, easing: 'ease-in' }
    )
    .finished.then(complete, complete);
}
function menus() {
  const header = one('.site-head'),
    bar = one('#nav'),
    menu = one('#contents'),
    trigger = one('.menu');
  const trace = el('i', { class: 'nav-trace', 'aria-hidden': 'true' });
  const pages = all('#nav > a');
  const scenes = ['top', 'tour', 'find', 'calls', 'host', 'faq', 'closing'].map((id) =>
    document.getElementById(id)
  );
  bar.append(trace);
  let current = 'top',
    frame = 0,
    destination = null;
  function highlight(item) {
    if (!item || !item.offsetWidth) {
      trace.style.opacity = 0;
      trace.style.transform = 'translate3d(0,0,0) scaleX(0)';
      return;
    }
    trace.style.opacity = 1;
    trace.style.setProperty('--bar-width', item.offsetWidth + 'px');
    trace.style.transform = 'translate3d(' + item.offsetLeft + 'px,0,0)';
  }
  function mark() {
    for (const a of [...pages, ...all('#chapters a')]) {
      if (a.getAttribute('href') === '#' + current) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    }
    highlight(one('a:hover', bar) || one('a:focus-visible', bar) || one('[aria-current]', bar));
  }
  function activeSection(force = false) {
    frame = 0;
    const top = scrollY < 12;
    header.classList.toggle('docked', !top);
    let at = 'top';
    if (!top) {
      for (const section of scenes)
        if (section.getBoundingClientRect().top <= Math.min(260, innerHeight * 0.35)) at = section.id;
      if (Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 4) at = 'closing';
    }
    if (at !== current || force) {
      current = at;
      mark();
    }
  }
  const track = () => {
    if (!frame) frame = requestAnimationFrame(() => activeSection());
  };
  window.addEventListener('scroll', track, { passive: true });
  window.addEventListener('resize', () => activeSection(true), { passive: true });
  document.fonts.ready.then(() => activeSection(true));
  for (const a of pages) {
    a.addEventListener('pointerenter', () => highlight(a));
    a.addEventListener('focus', () => highlight(a));
  }
  bar.addEventListener('focusout', () => requestAnimationFrame(mark));
  bar.addEventListener('pointerleave', () => highlight(one('[aria-current]', bar)));
  function sections() {
    one('#chapters').innerHTML = pages
      .map(
        (
          a
        ) => `<a href="${a.getAttribute('href')}" ${a.dataset.doc ? 'data-doc="' + a.dataset.doc + '"' : ''}>
      <span>${a.textContent.trim()}</span>${svg(a.dataset.doc ? 'external' : 'arrow')}</a>`
      )
      .join('');
    menu.setAttribute('aria-label', say('Navigation', 'Навигация'));
    one('#chapters').setAttribute('aria-label', say('Sections', 'Разделы'));
    mark();
  }
  sections();
  document.addEventListener('site-language', sections);
  function openMenu() {
    if (menu.open) return;
    sections();
    trigger.setAttribute('aria-expanded', 'true');
    menu.showModal();
    menu.scrollTop = 0;
    if (!reduce.matches)
      all('#chapters a').forEach((link, i) => {
        link.animate(
          [
            { opacity: 0, translate: '0 7px' },
            { opacity: 1, translate: '0 0' },
          ],
          { duration: 275, delay: i * 25, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' }
        );
      });
  }
  trigger.onclick = openMenu;
  menu.addEventListener('close', () => trigger.setAttribute('aria-expanded', 'false'));
  one('[data-choose]', menu).onclick = () => dismissLayer(menu, () => choosePackage());
  for (const dialog of all('dialog')) {
    const signal = () => document.dispatchEvent(new Event('layer-change'));
    new MutationObserver(signal).observe(dialog, { attributes: true, attributeFilter: ['open'] });
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      dismissLayer(dialog);
    });
    dialog.addEventListener('close', signal);
  }
  const stop = () => {
    if (destination) {
      cancelAnimationFrame(destination);
      destination = null;
    }
  };
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    window.addEventListener(type, stop, { passive: true, capture: true });
  function travel(section, focus, push = true) {
    if (!section) return;
    stop();
    // Closing a modal restores the document scroll position during layout.
    // Read the target before scrollY so both describe the same viewport.
    const top = section.getBoundingClientRect().top;
    const start = scrollY;
    const height = parseFloat(getComputedStyle(html).getPropertyValue('--header-h'));
    const choose = section.id === 'top' ? 0 : top + start - height;
    const finish = Math.max(0, Math.min(document.documentElement.scrollHeight - innerHeight, choose));
    if (push && location.hash !== '#' + section.id) history.pushState(null, '', '#' + section.id);
    const done = () => {
      window.scrollTo({ top: finish, behavior: 'instant' });
      activeSection(true);
      destination = null;
      if (focus) {
        const heading = one('h1,h2', section) || section;
        heading.setAttribute('tabindex', '-1');
        heading.focus({ preventScroll: true });
      }
    };
    if (reduce.matches || Math.abs(finish - start) < 24) return done();
    const duration = Math.min(860, 310 + Math.sqrt(Math.abs(finish - start)) * 6.2),
      begin = performance.now();
    function glide(now) {
      const u = waveClamp((now - begin) / duration);
      const ease = u * u * (3 - 2 * u);
      if (u === 1) return done();
      window.scrollTo({ top: waveMix(start, finish, ease), behavior: 'instant' });
      destination = requestAnimationFrame(glide);
    }
    destination = requestAnimationFrame(glide);
  }
  document.addEventListener('click', (event) => {
    const a = event.target.closest('a[href^="#"]');
    if (!a || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    const item = document.getElementById(a.getAttribute('href').slice(1));
    if (!scenes.includes(item)) return;
    event.preventDefault();
    const go = () => travel(item, event.detail === 0);
    if (menu.contains(a)) dismissLayer(menu, go);
    else go();
  });
  document.addEventListener('follow-call', (e) => travel(one('#tour'), e.detail, false));
  activeSection(true);
}
menus();
