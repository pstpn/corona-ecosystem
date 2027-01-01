'use strict';

// The strip follows the active conversation rather than the current tab.
// Keep the original media window and return button for the whole call.
function createCallStrip(name) {
  const back = document.createElement('button');
  back.type = 'button';
  back.id = 'return-call';
  back.innerHTML = `${icon('calls', 18)}
    <span class="return-info"><b class="trim" dir="auto"></b>
      <span class="return-media"><span class="return-mic">${icon('mic', 15)}</span><span class="trim"></span>
        <span class="return-camera" hidden>${icon('video', 16)}</span>
        <span class="return-screen" hidden>${icon('computer', 16)}</span>
      </span>
    </span>
    <span class="return-action">${tr('Return to call')}</span>`;
  back.onclick = restoreCall;
  bindCallNavigationTap(back);
  const group = S.space.name;
  const direct = !!S.space.peer;
  const heading = $('b', back);
  const state = $('.return-media .trim', back);
  const action = $('.return-action', back);
  let visible = false,
    details = { title: name },
    flight,
    curtain;
  const dialog = liveWindow;

  function render() {
    const { title, mic, camera, screen } = details;
    const here = S.app === 'chat' && S.sid === liveSpace && S.rid === openChannel;
    const person = title && title !== name ? title : '';
    const status = mic ? tr('Microphone is on') : tr('Microphone is off');
    const destination = direct || (S.sid === liveSpace && S.app !== 'home') ? name : group + ' · ' + name;
    const label = [tr('Return to call'), destination, person, status].filter(Boolean);
    if (camera) label.push(tr('Camera is on'));
    if (screen) label.push(tr('You are sharing your screen'));
    const description = label.join(' · ');
    if (back.title === description && here === back.hasAttribute('data-here')) return;
    back.title = description;
    back.toggleAttribute('data-here', here);
    back.toggleAttribute('data-compact', here && !person);
    back.toggleAttribute('data-muted', !mic);
    heading.textContent = here ? person || tr('Return to call') : destination;
    state.textContent = here ? (person ? tr('Return to call') : mic ? tr('Unmuted') : tr('Muted')) : status;
    const visibleLabel = [heading.textContent, state.textContent, here ? '' : tr('Return to call')]
      .filter(Boolean)
      .join(' ');
    const extra = [
      here ? destination : person,
      here && person ? status : '',
      camera ? tr('Camera is on') : '',
      screen ? tr('You are sharing your screen') : '',
    ];
    back.setAttribute('aria-label', [visibleLabel, ...extra].filter(Boolean).join(' · '));
    $('.return-camera', back).hidden = !camera;
    $('.return-screen', back).hidden = !screen;
    action.hidden = here;
  }
  function place() {
    if (!visible) return;
    render();
    const local = back.hasAttribute('data-here') && $('.chat-head .inline');
    const anchor = local || $('#panel') || root;
    if (anchor.previousElementSibling !== back) anchor.before(back);
  }
  const shells = new MutationObserver(place);

  function finish() {
    flight?.cancel();
    flight = null;
    curtain?.remove();
    curtain = null;
    dialog.removeAttribute('data-travel');
  }
  function capture() {
    if (!flight) return null;
    const { transform, clipPath, opacity } = getComputedStyle(dialog);
    const background = getComputedStyle(curtain).opacity;
    finish();
    return { transform, clipPath, opacity, background };
  }
  function travel(opening, anchor, previous) {
    if (!sheetMotion.moves() || !anchor.width || !anchor.height) return;
    dialog.dataset.travel = opening ? 'in' : 'out';
    const bounds = dialog.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return finish();
    const scale = Math.min(1, Math.max(0.25, anchor.width / bounds.width, anchor.height / bounds.height));
    const dx = anchor.x + anchor.width / 2 - bounds.x - bounds.width / 2;
    const dy = anchor.y + anchor.height / 2 - bounds.y - bounds.height / 2;
    const cropX = Math.max(0, (bounds.width - anchor.width / scale) / 2);
    const cropY = Math.max(0, (bounds.height - anchor.height / scale) / 2);
    const mini = {
      transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + scale + ')',
      clipPath: 'inset(' + cropY + 'px ' + cropX + 'px round ' + 14 / scale + 'px)',
      opacity: 0,
    };
    const full = { transform: 'none', clipPath: 'inset(0px 0px round 0px)', opacity: 1 };
    // Both directions use the same stationary header target.
    const duration = 225;
    const from = previous || (opening ? mini : full);
    const to = opening ? full : mini;
    // Clip the surface to its destination without stretching faces. Only the
    // visual layer travels. The chat can already accept input on the way out.
    curtain = document.createElement('div');
    curtain.className = 'call-curtain';
    document.body.append(curtain);
    const options = { duration, easing: 'cubic-bezier(.36,.06,.24,1)', fill: 'both' };
    curtain.animate(
      [{ opacity: previous?.background ?? (opening ? 0 : 1) }, { opacity: opening ? 1 : 0 }],
      options
    );
    // Keep faces opaque through most of the trip. A reversal begins at the
    // last painted alpha and bounds, never at the endpoint of the old trip.
    const fade = [0.1, 0.25, 0.5, 0.75, 0.9].map((offset) => {
      const progress = opening ? 1 - (1 - offset) ** 6 : offset ** 6;
      return { offset, opacity: Number(from.opacity) + (to.opacity - from.opacity) * progress };
    });
    const animation = dialog.animate(
      [
        { transform: from.transform, clipPath: from.clipPath, opacity: from.opacity, offset: 0 },
        ...fade,
        { ...to, offset: 1 },
      ],
      options
    );
    flight = animation;
    animation.onfinish = () => {
      if (flight === animation) finish();
    };
  }
  function show() {
    if (!dialog.open) return;
    const previous = capture();
    const surface = $('.rtc', dialog);
    // A downward release starts at the last position under the finger.
    const dragged =
      !previous && getComputedStyle(surface).translate !== 'none' ? surface.getBoundingClientRect() : null;
    liveRoom.collapse(true);
    dialog.inert = true;
    dialog.close();
    visible = true;
    place();
    shells.observe(root, { childList: true });
    back.focus({ preventScroll: true });
    let pose = previous;
    if (dragged && sheetMotion.moves()) {
      dialog.dataset.travel = 'out';
      const box = dialog.getBoundingClientRect();
      const y = dragged.top + dragged.height / 2 - box.top - box.height / 2;
      if (box.width)
        pose = {
          transform: 'translateY(' + y + 'px) scale(' + dragged.width / box.width + ')',
          clipPath: 'inset(0px 0px round 0px)',
          opacity: 1,
        };
    }
    travel(false, back.getBoundingClientRect(), pose);
    document.dispatchEvent(new Event('corona-resume'));
  }
  function hide() {
    visible = false;
    shells.disconnect();
    back.remove();
  }
  function restore() {
    if (dialog.open || !visible) return;
    if (modal.open) closeModal();
    const previous = capture();
    const target = back.getBoundingClientRect();
    hide();
    dialog.inert = false;
    dialog.dataset.linked = '';
    dialog.showModal();
    liveRoom.collapse(false);
    liveRoom.resume();
    $('.rtc', dialog).focus({ preventScroll: true });
    travel(true, target, previous);
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  reduced.addEventListener('change', finish);
  window.addEventListener('resize', finish);
  document.addEventListener('visibilitychange', finish);
  return {
    show,
    restore,
    place,
    update(value) {
      details = value;
      render();
    },
    dispose() {
      hide();
      finish();
      reduced.removeEventListener('change', finish);
      window.removeEventListener('resize', finish);
      document.removeEventListener('visibilitychange', finish);
    },
  };
}

function restoreCall() {
  callStrip?.restore();
}
