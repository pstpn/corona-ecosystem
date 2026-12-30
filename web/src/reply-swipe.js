'use strict';

// Match the native clients: a horizontal pull commits on release. The OS
// keeps the screen edge, vertical scrolling, text selection and pinch zoom.
function bindReplySwipe(log, signal) {
  const threshold = 46;
  const direction = getComputedStyle(log).direction === 'rtl' ? -1 : 1;
  let drag, settling;
  const on = (type, handler) => log.addEventListener(type, handler, { signal });
  const amount = (distance) => Math.min(1, distance / threshold);
  const pose = (distance) =>
    'translateX(' +
    distance * direction +
    'px)' +
    (reducedChatMotion.matches ? '' : ' rotate(' + direction * amount(distance) * 3 + 'deg)');

  function cancelHold() {
    if (!drag) return;
    clearTimeout(drag.press);
    clearTimeout(drag.menu);
    drag.row.removeAttribute('data-press');
  }
  // The press opened the menu while the finger was still down. The matching
  // synthesized click can land on the backdrop or on a destructive action.
  // A new press always belongs to the user, even without a pause.
  function consumeHoldClick() {
    const cleanup = () => {
      window.removeEventListener('pointerdown', cleanup, true);
      window.removeEventListener('click', consume, true);
      window.removeEventListener('pointercancel', cleanup, true);
      signal.removeEventListener('abort', cleanup);
    };
    const consume = (event) => {
      if (event.detail && !event.target.closest('input,textarea')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      cleanup();
    };
    window.addEventListener('pointerdown', cleanup, true);
    window.addEventListener('pointercancel', cleanup, true);
    window.addEventListener('click', consume, true);
    signal.addEventListener('abort', cleanup, { once: true });
  }
  function stop() {
    cancelHold();
    settling?.cancel();
    settling = null;
    const hint = $('.swipe-reply', log);
    if (hint) {
      hint.parentElement.style.removeProperty('transform');
      hint.remove();
    }
    drag = null;
  }
  signal.addEventListener('abort', stop, { once: true });
  document.addEventListener('visibilitychange', stop, { signal });
  reducedChatMotion.addEventListener('change', stop, { signal });
  window.addEventListener('blur', stop, { signal });
  on('scroll', cancelHold);
  on('pointerdown', (event) => {
    if (!event.isPrimary) {
      stop();
      return;
    }
    const row = event.target.closest('.message[data-msg]');
    if (
      !row ||
      event.pointerType !== 'touch' ||
      pendingNavigation?.panel ||
      event.clientX < 24 ||
      event.clientX > innerWidth - 24 ||
      event.target.closest('button:not(.voice-play),a,input,textarea,.voice-seek,.attachment-film') ||
      !getSelection()?.isCollapsed
    )
      return;
    const previous = $('.swipe-reply', row);
    const shown = previous ? Math.abs(new DOMMatrixReadOnly(getComputedStyle(row).transform).m41) : 0;
    // Undo resistance before a second finger-down takes over the return.
    const origin =
      shown <= threshold ? shown : threshold + 20 * Math.atanh(Math.min(0.999, (shown - threshold) / 13));
    stop();
    drag = {
      row,
      x: event.clientX,
      y: event.clientY,
      id: event.pointerId,
      distance: origin,
      origin,
      at: event.timeStamp,
      last: event.clientX,
      speed: 0,
    };
    if (origin) return track(origin);
    drag.press = setTimeout(() => row.setAttribute('data-press', ''), 140);
    drag.menu = setTimeout(() => {
      stop();
      if (
        !row.isConnected ||
        !row.dataset.msg ||
        pendingNavigation ||
        modal.open ||
        liveWindow?.open ||
        document.hidden ||
        !getSelection()?.isCollapsed
      )
        return;
      consumeHoldClick();
      options(Number(row.dataset.msg), $('[data-action=message-options]', row));
    }, 420);
  });

  function track(distance) {
    if (!drag.hint) {
      const hint = document.createElement('span');
      hint.className = 'swipe-reply';
      hint.setAttribute('aria-hidden', 'true');
      hint.innerHTML = icon('reply', 19);
      drag.row.append(hint);
      drag.hint = hint;
    }
    const excess = Math.max(0, distance - threshold);
    drag.distance = Math.min(threshold, distance) + 13 * Math.tanh(excess / 20);
    drag.row.style.transform = pose(drag.distance);
    drag.hint.style.opacity = String(amount(drag.distance));
    drag.hint.style.scale = String(reducedChatMotion.matches ? 1 : 0.75 + 0.25 * amount(drag.distance));
    drag.hint.classList.toggle('ready', drag.distance >= threshold);
  }

  on('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const dx = (event.clientX - drag.x) * direction;
    if (!drag.hint) {
      const dy = Math.abs(event.clientY - drag.y);
      if (Math.hypot(dx, dy) < 8) return;
      cancelHold();
      if (S.space.paused || dx <= dy * 1.6 || !getSelection()?.isCollapsed) return stop();
      try {
        log.setPointerCapture(event.pointerId);
      } catch {
        return stop();
      }
    }
    const elapsed = event.timeStamp - drag.at;
    if (elapsed > 0) drag.speed = (direction * (event.clientX - drag.last)) / elapsed;
    drag.at = event.timeStamp;
    drag.last = event.clientX;
    track(Math.max(0, drag.origin + dx));
  });
  function release(event) {
    if (
      !drag ||
      drag.id !== event.pointerId ||
      (event.type === 'lostpointercapture' && drag.hint && event.target !== log)
    )
      return;
    cancelHold();
    const { row, distance, hint } = drag;
    const speed = event.timeStamp - drag.at < 50 ? drag.speed : 0;
    drag = null;
    if (!hint || !row.isConnected || !row.dataset.msg) return;
    const answer =
      event.type === 'pointerup' &&
      !modal.open &&
      !pendingNavigation?.panel &&
      !S.space.paused &&
      speed > -0.72 &&
      distance >= threshold;
    if (sheetMotion.moves() && distance > 0) {
      settling = row.animate([{ transform: pose(distance) }, { transform: 'none' }], {
        duration: 212,
        easing: sheetMotion.ease,
      });
      hint.animate([{ opacity: hint.style.opacity }, { opacity: 0 }], {
        duration: sheetMotion.time('response'),
        fill: 'forwards',
      });
      const current = settling;
      current.onfinish = () => {
        if (current === settling) stop();
      };
    } else stop();
    if (answer) chatActions.reply(Number(row.dataset.msg));
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(type, release);
}
