'use strict';

// For a TV or a service without an embedded player. Nobody needs to
// disclose a link, an account, or even the title. The timer never starts
// another application. Each person presses play on the shared cue.
function movieTimer(surface, read, publish, translate = tr) {
  // One fixed set of paths per surface. Only the cue changes opacity,
  // so a long movie needs neither a canvas nor a continuous render loop.
  const ribbon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ribbon.setAttribute('class', 'timer-ribbon');
  ribbon.setAttribute('aria-hidden', 'true');
  ribbon.setAttribute('viewBox', '0 0 800 260');
  ribbon.setAttribute('preserveAspectRatio', 'none');
  for (let i = 0; i < 15; i++) {
    const path = document.createElementNS(ribbon.namespaceURI, 'path');
    const phase = (i * Math.PI) / 14;
    const u = Math.round(Math.cos(phase) * 82);
    const v = Math.round(Math.sin(phase * 1.6) * 58);
    path.setAttribute(
      'd',
      `M-12 ${130 + v} C75 ${130 + u * 1.6} 118 ${130 - v * 2} 245 ${130 + u / 3} S430 130 552 ${130 - v} S735 ${130 + u * 2} 812 ${130 - v / 2}`
    );
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    path.setAttribute('stroke', i < 7 ? 'var(--ui-sky)' : 'var(--ui-iris)');
    path.setAttribute('opacity', i === 0 || i === 14 ? '0.85' : '0.4');
    ribbon.append(path);
  }
  const face = document.createElement('div');
  face.className = 'movie-timer';
  face.innerHTML = `
    <p class="timer-cue" role="status" aria-atomic="true"></p>
    <div class="timer-digits" role="timer"></div>
    <div class="timer-edit" hidden></div>
    <div class="timer-controls">
      <button type="button" data-watch="count"></button>
      <button type="button" data-watch="edit-time"></button>
    </div>`;
  surface.replaceChildren(ribbon, face);
  const digits = face.querySelector('.timer-digits');
  const cue = face.querySelector('.timer-cue');
  const editor = face.querySelector('.timer-edit');
  const controls = face.querySelector('.timer-controls');
  const [toggle, edit] = controls.children;
  const pad = (n) => String(n).padStart(2, '0');
  const fields = [translate('Hours'), translate('Minutes'), translate('Seconds')].map((name, i) => {
    const field = document.createElement('input');
    field.type = 'text';
    field.inputMode = 'numeric';
    field.maxLength = i === 0 ? 3 : 2;
    field.autocomplete = 'off';
    field.setAttribute('aria-label', name);
    field.onfocus = () => field.select();
    field.oninput = () => {
      field.value = field.value.replace(/\D/g, '');
      render();
    };
    field.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.isComposing) toggle.click();
      if (event.key === 'Escape') {
        event.stopPropagation();
        edit.click();
      }
    };
    if (i) editor.append('∶');
    editor.append(field);
    return field;
  });
  let editing = false,
    tick,
    destroyed = false,
    holding = false;
  const write = (node, text) => {
    if (node.textContent !== text) node.textContent = text;
  };
  function render() {
    clearTimeout(tick);
    if (destroyed || document.hidden) return;
    const { snapshot, elapsed } = read();
    if (!snapshot) return;
    const at = watchPosition(snapshot, elapsed);
    const left = (snapshot.countdown || 0) - elapsed / 1000;
    const counting = snapshot.playing && left > 0;
    const start = snapshot.playing && !counting && snapshot.countdown && left > -1;
    const active = snapshot.playing && at < 604800;
    if (active || !snapshot.own) editing = false;
    digits.hidden = editing;
    editor.hidden = !editing;
    controls.hidden = !snapshot.own;
    edit.hidden = !!active;
    toggle.disabled =
      holding || (editing && fields.some((f, i) => !f.value || Number(f.value) > (i === 0 ? 167 : 59)));
    write(
      toggle,
      editing
        ? translate('Done')
        : counting
          ? translate('Cancel')
          : active
            ? translate('Pause timer')
            : translate('Start countdown')
    );
    write(edit, editing ? translate('Cancel') : translate('Set time'));
    write(
      cue,
      editing
        ? translate('Hours, minutes, seconds')
        : counting
          ? translate('Get ready to press play')
          : active
            ? translate('Shared timer')
            : translate('Pause your player here')
    );
    const value = counting ? String(Math.ceil(left)) : start ? translate('Play now') : watchTime(at);
    const animate = counting || !!start;
    face.classList.toggle('on-cue', animate);
    if (value !== digits.textContent) {
      digits.textContent = value;
      if (animate) {
        cue.setAttribute('aria-label', counting ? translate('Get ready to press play') + ' ' + value : value);
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
          digits.animate?.(
            [
              { transform: 'scale(0.92)', opacity: 0.5 },
              { transform: 'scale(1)', opacity: 1 },
            ],
            { duration: 185, easing: 'cubic-bezier(.2,.8,.2,1)' }
          );
      } else cue.removeAttribute('aria-label');
    }
    if (active) {
      const step = counting ? left - Math.ceil(left) + 1 : start ? left + 1 : 1 - (at % 1);
      tick = setTimeout(render, Math.max(16, step * 1000 + 2));
    }
  }
  edit.onclick = () => {
    const { snapshot } = read();
    if (!snapshot?.own || snapshot.playing) return;
    editing = !editing;
    if (editing) {
      const s = Math.min(604799, Math.floor(snapshot.position));
      fields[0].value = pad(Math.floor(s / 3600));
      fields[1].value = pad(Math.floor(s / 60) % 60);
      fields[2].value = pad(s % 60);
    }
    render();
    (editing ? fields[0] : edit).focus({ preventScroll: true });
  };
  toggle.onclick = async () => {
    const { snapshot, elapsed } = read();
    if (!snapshot?.own || toggle.disabled) return;
    const position = editing
      ? Number(fields[0].value) * 3600 + Number(fields[1].value) * 60 + Number(fields[2].value)
      : watchPosition(snapshot, elapsed);
    const playing = !editing && !snapshot.playing;
    holding = true;
    edit.disabled = true;
    render();
    try {
      if (await publish(playing, position)) editing = false;
    } finally {
      holding = false;
      edit.disabled = false;
      render();
    }
  };
  document.addEventListener('visibilitychange', render);
  render();
  return {
    render,
    destroy() {
      destroyed = true;
      clearTimeout(tick);
      document.removeEventListener('visibilitychange', render);
      ribbon.remove();
      face.remove();
    },
  };
}
