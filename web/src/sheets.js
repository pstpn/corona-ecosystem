'use strict';

// The native dialog owns focus and Escape. Its closing frame is inert, so a
// second action can take over immediately, even midway through the dismissal.
const sheetMotion = (() => {
  const shade = $('#modal-shade');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const compact = matchMedia('(max-width: 720px), (pointer: coarse) and (max-height: 540px)');
  const viewport = window.visualViewport;
  const tokens = getComputedStyle(document.documentElement);
  const time = (name) => parseFloat(tokens.getPropertyValue('--ui-' + name));
  const ease = tokens.getPropertyValue('--ui-ease').trim();
  let keyboard = false,
    touch = false,
    opener,
    trigger,
    panelRun,
    shadeRun,
    drag;
  const mobile = () =>
    compact.matches || (modal.classList.contains('message-menu') && matchMedia('(pointer:coarse)').matches);
  const moves = () => modal.animate && !keyboard && !document.hidden && !reduced.matches;

  document.addEventListener(
    'keydown',
    (event) => {
      keyboard = true;
      touch = false;
      if (
        event.key === 'Tab' ||
        (!event.target.closest?.('input,textarea,select') && /^(Arrow| |Enter|Home|End)/.test(event.key))
      )
        delete document.documentElement.dataset.pointer;
      document.activeElement?.removeAttribute('data-tap-return');
    },
    true
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      keyboard = false;
      touch = event.pointerType === 'touch';
      document.documentElement.dataset.pointer = event.pointerType;
      if (!modal.open) trigger = event.target.closest('button,a,input,textarea,select');
    },
    true
  );

  function fit() {
    if (!modal.open) return;
    const visible = viewport?.scale === 1 ? viewport : null;
    const top = visible?.offsetTop || 0;
    const height = visible?.height || innerHeight;
    modal.style.setProperty('--sheet-top', top + 'px');
    modal.style.setProperty(
      '--sheet-bottom',
      Math.max(0, document.documentElement.clientHeight - top - height) + 'px'
    );
    modal.style.setProperty('--sheet-height', height + 'px');
    modal.toggleAttribute('data-short', height < 460);
    if (modal.classList.contains('voice-recorder')) {
      const field = $('.composer')?.getBoundingClientRect();
      if (field) {
        modal.style.setProperty('--record-x', field.x + 'px');
        modal.style.setProperty('--record-width', field.width + 'px');
        modal.style.setProperty(
          '--record-bottom',
          document.documentElement.clientHeight - Math.min(field.bottom, top + height - 4) + 'px'
        );
      }
    }
    if (modal.classList.contains('attachment-menu') && opener?.isConnected) {
      const rect = opener.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const left = Math.max(8, Math.min(rect.left, width - modal.offsetWidth - 8));
      const above = rect.top - modal.offsetHeight - 8;
      const below = Math.min(rect.bottom + 8, top + height - modal.offsetHeight - 8);
      modal.style.setProperty('--action-x', left + 'px');
      modal.style.setProperty('--action-y', Math.max(top + 8, above >= top + 8 ? above : below) + 'px');
    }
  }
  viewport?.addEventListener('resize', fit);
  viewport?.addEventListener('scroll', fit);
  window.addEventListener('resize', fit);

  function stop() {
    panelRun?.cancel();
    shadeRun?.cancel();
    panelRun = shadeRun = null;
    drag = null;
    modal.style.removeProperty('transform');
    modal.style.removeProperty('opacity');
    shade.style.removeProperty('opacity');
  }
  function position() {
    const css = getComputedStyle(modal);
    return { transform: css.transform, opacity: css.opacity, shade: getComputedStyle(shade).opacity };
  }
  function release() {
    stop();
    modal.style.removeProperty('--chooser-height');
    modal.removeAttribute('data-leaving');
    shade.hidden = true;
    modal.replaceChildren();
    clearPlacement();
    opener = null;
  }
  function settle() {
    if (modal.open) stop();
    else if (modal.hasAttribute('data-leaving')) release();
  }
  reduced.addEventListener('change', settle);
  compact.addEventListener('change', settle);
  document.addEventListener('visibilitychange', settle);

  const still = { transform: 'none', opacity: 1, shade: 1 };
  function away() {
    if (modal.classList.contains('voice-recorder'))
      return { transform: 'translateY(4px)', opacity: 0.3, shade: 0 };
    if (modal.classList.contains('attachment-menu'))
      return { transform: 'translateY(9px) scale(.93)', opacity: 0.28, shade: 0 };
    if (modal.classList.contains('message-menu')) return { transform: 'scale(.94)', opacity: 0, shade: 0 };
    if (modal.classList.contains('photo-viewer')) return { transform: 'none', opacity: 0, shade: 0 };
    // A mobile sheet is a solid surface. Sliding its lower edge to the edge
    // of the viewport keeps two layers of text from blending together.
    if (mobile())
      return { transform: 'translateY(' + (modal.offsetHeight + 6) + 'px)', opacity: 1, shade: 0 };
    return { transform: 'scale(0.975)', opacity: 0, shade: 0 };
  }
  function play(start, end, duration, done, spring) {
    stop();
    if (!moves()) {
      done?.();
      return;
    }
    const frame = ({ transform, opacity }) => ({ transform, opacity });
    const easing =
      mobile() && Number(start.opacity) === 1 && Number(end.opacity) === 1
        ? done
          ? 'cubic-bezier(.32,.04,.45,1)'
          : 'cubic-bezier(.2,.72,.24,1)'
        : ease;
    const options = { duration, easing, fill: 'both' };
    if (!done && modal.classList.contains('attachment-menu')) options.easing = 'cubic-bezier(.19,.85,.25,1)';
    const animation = spring
      ? modal.animate(spring, { duration: 256, easing: 'linear' })
      : modal.animate([frame(start), frame(end)], options);
    panelRun = animation;
    shadeRun = shade.animate([{ opacity: start.shade }, { opacity: end.shade }], options);
    animation.onfinish = () => {
      if (panelRun !== animation) return;
      if (done) done();
      else stop();
    };
  }
  function prepare() {
    const previous = modal.open || modal.hasAttribute('data-leaving') ? position() : null;
    if (!modal.open) {
      // In touch WebKit the focused element after a tap can be a scrollable
      // ancestor. Return to the actual button, not the whole workspace.
      opener = !keyboard && trigger?.isConnected ? trigger : document.activeElement;
      trigger = null;
    }
    stop();
    modal.inert = false;
    modal.removeAttribute('data-leaving');
    return previous;
  }
  function open(previous) {
    const menu = modal.classList.contains('message-menu');
    const adjacent = modal.matches('.attachment-menu,.voice-recorder');
    shade.hidden = adjacent || (menu && !mobile());
    fit();
    const origin = previous || away();
    const quick = menu || modal.matches('.space-chooser');
    play(origin, still, adjacent || quick ? time('response') : time(mobile() ? 'transition' : 'response'));
  }
  function close(owner) {
    const pose = position();
    const end = away();
    const target = owner || opener;
    modal.inert = true;
    modal.setAttribute('data-leaving', '');
    modal.close();
    if (target?.isConnected && !target.disabled) {
      target.focus({ preventScroll: true });
      if (touch && target.matches('button:focus-visible')) {
        target.setAttribute('data-tap-return', '');
        target.addEventListener('blur', () => target.removeAttribute('data-tap-return'), { once: true });
      }
    }
    play(pose, end, time('response'), release);
  }
  function press(event) {
    if (
      !mobile() ||
      !modal.open ||
      drag ||
      event.button ||
      !event.isPrimary ||
      !event.target.closest('header') ||
      event.target.closest('button,a,input,select,textarea') ||
      modal.matches('.photo-viewer,.attachment-menu')
    )
      return;
    const pose = position();
    const offset = new DOMMatrixReadOnly(pose.transform === 'none' ? undefined : pose.transform).m42;
    stop();
    drag = {
      id: event.pointerId,
      origin: event.clientY - offset,
      start: offset,
      last: event.clientY,
      y: offset,
      at: event.timeStamp,
      speed: 0,
      height: modal.offsetHeight,
      shade: Number(pose.shade),
    };
    modal.style.transform = 'translateY(' + offset + 'px)';
    modal.style.opacity = pose.opacity;
    shade.style.opacity = pose.shade;
    try {
      modal.setPointerCapture(event.pointerId);
    } catch {
      settle();
    }
  }
  function move(event) {
    if (event.pointerId !== drag?.id) return;
    const dt = event.timeStamp - drag.at;
    if (dt > 0) drag.speed = (event.clientY - drag.last) / dt;
    drag.last = event.clientY;
    drag.at = event.timeStamp;
    const y = event.clientY - drag.origin;
    drag.y = y < 0 ? Math.max(-12, y * 0.15) : y;
    modal.style.transform = 'translateY(' + drag.y + 'px)';
    shade.style.opacity = String(Math.max(0, Math.min(1, drag.shade - (drag.y - drag.start) / drag.height)));
  }
  function end(event) {
    if (event.pointerId !== drag?.id) return;
    const velocity = event.timeStamp - drag.at > 50 || event.type !== 'pointerup' ? 0 : drag.speed;
    if (
      event.type === 'pointerup' &&
      drag.y - drag.start > 10 &&
      velocity > -0.3 &&
      (drag.y > 0.4 * drag.height || velocity > 0.65)
    ) {
      closeModal();
    } else {
      const start = position();
      const spring = drag.y > 0 && sheetSpring(drag.y, velocity);
      if (spring) {
        spring[0].opacity = start.opacity;
        spring.at(-1).opacity = 1;
      }
      play(start, still, time('transition'), null, spring);
    }
  }
  modal.addEventListener('pointerdown', press);
  modal.addEventListener('pointermove', move);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) modal.addEventListener(type, end);
  return { prepare, open, close, moves, time, ease };
})();

// Only the workspace installs this lifecycle. The offline component
// catalog shares basic controls and uses a native dialog for pictures.
let disposeDialog;
// A response that belongs to a dismissed sheet must never cover its replacement.
let dialogRevision = 0;
function retireDialog(closing = false) {
  ++dialogRevision;
  if (pendingNavigation && (!closing || pendingNavigation.dialog)) cancelNavigation();
  disposeDialog?.(closing);
  disposeDialog = null;
}
function show(title, html, style = '', chapter = '') {
  finishTabMotion();
  const origin = sheetMotion.prepare();
  retireDialog();
  clearPlacement();
  modal.style.removeProperty('--chooser-height');
  modal.className = style;
  const incoming = $('#incoming-call');
  if ($('#toast', modal)) document.body.append($('#toast', modal));
  modal.innerHTML = `<header><h2 tabindex="-1" id="modal-heading">${esc(title)}</h2>${chapter ? helpLink(chapter) : ''}${tool('close', tr('Close'), 'close')}</header><div class="modal-body">${html}</div>`;
  if (!modal.open) modal.showModal();
  if (incoming) modal.append(incoming);
  modal.scrollTop = 0;
  sheetMotion.open(origin);
  const searchSheet = modal.matches('.space-chooser,.lens');
  const focusSearch = !searchSheet || !document.documentElement.hasAttribute('data-pointer');
  const entry =
    focusSearch && !matchMedia('(pointer:coarse)').matches && $('input:not([type=hidden]),textarea', modal);
  (entry || $('#modal-heading')).focus({ preventScroll: true });
}
function closeModal() {
  if (!modal.open) return;
  retireDialog(true);
  const owner = popoverOwner;
  owner?.removeAttribute('aria-expanded');
  if ($('#toast', modal)) document.body.append($('#toast', modal));
  const incoming = $('#incoming-call', modal);
  if (incoming) document.body.append(incoming);
  for (const media of $$('video,audio', modal)) media.pause();
  sheetMotion.close(owner);
}
function dismissDialog(e) {
  e.preventDefault();
  e.stopPropagation();
  const filters = $(
    '.lens-toggle[aria-expanded="true"],[data-action=space-more][aria-expanded="true"],[data-speech-info][aria-expanded="true"]',
    modal
  );
  if (filters) {
    filters.click();
    filters.focus({ preventScroll: true });
    return;
  }
  closeModal();
}
modal.addEventListener('cancel', dismissDialog);
modal.addEventListener('keydown', (event) => {
  // Search inputs otherwise consume the first Escape differently across engines.
  if (modal.open && event.key === 'Escape' && !event.isComposing && !event.defaultPrevented)
    dismissDialog(event);
});
modal.addEventListener('click', (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeModal();
  }
});
