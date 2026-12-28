'use strict';
let pendingLeave;
let liveRoom = null,
  liveWindow = null,
  callStrip = null,
  openChannel = 0,
  liveSpace = 0,
  activeCalls = [],
  missedCalls = [],
  ignoreCalls = new Set(),
  callsVersion = 0;
function roomName(r) {
  return S.space.peer ? S.space.name : '#' + r.name;
}
function callsScreen() {
  const target = S.rooms.find((r) => r.id === S.rid) || S.rooms[0];
  return `<div class="page calls-page">
   <div class="calls-cover">
    <div class="voice-art" aria-hidden="true"><canvas></canvas></div>
    <div class="call-copy"><div class="call-heading"><h1>${tr('Calls')}</h1>
     <button id="target-room" type="button" class="call-picker" value="${target.id}" ${S.space.peer || S.rooms.length < 2 ? 'disabled' : 'data-action="call-rooms" aria-haspopup="dialog"'}>${icon(S.space.peer ? 'lock' : 'hash', 18)}<span>${esc(S.space.peer ? S.space.name : target.name)}</span>${S.space.peer || S.rooms.length < 2 ? '' : icon('down', 16)}</button></div>
     <p id="call-hint" class="call-hint">${S.space.peer ? tr('Only your contact will ring.') : tr('Join quietly or invite someone to ring them.')}</p>
     <button type="button" class="btn primary call-primary" data-action="audio">${icon('calls', 19)}<span>${S.space.peer ? tr('Call') : tr('Start call')}</span></button>
     <div class="call-options">
       <button type="button" data-action="listen" class="call-check">${icon('headset', 18)}<span>${S.space.peer ? tr('Call with mic off') : tr('Listen only')}</span></button>
       <button type="button" data-action="call-check" class="call-check">${icon('sound', 18)}<span>${tr('Test audio and video')}</span></button>
     </div>
    </div>
   </div>
   <div class="calls-body">
    <section class="calls-present"><div class="section-title"><h2>${tr('Live now')}</h2></div><div id="call-list"></div><div id="missed-list"></div></section>
    <section><div class="section-title"><h2>${tr('Upcoming')}</h2>${tool('new-event', tr('Plan an event'), 'plus')}</div>
      ${
        S.events
          .filter((e) => e.end > Date.now())
          .slice(0, 4)
          .map(eventRow)
          .join('') ||
        blank('events', tr('No plans yet'), '', button('new-event', tr('Plan an event'), 'plus'))
      }
    </section>
   </div></div>`;
}
let waveMotion;
function drawWaves() {
  waveMotion?.stop();
  const canvas = $('.voice-art canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const cols = new Float32Array(153 * 5);
  let fill,
    frozen = reduced.matches,
    frame,
    previous = 0,
    visible = true,
    time = 0.1;
  function paint(now) {
    if (!visible || !canvas.isConnected || document.hidden || liveWindow?.open) return;
    if (!frozen && now - previous < 32) {
      frame = requestAnimationFrame(paint);
      return;
    }
    if (!frozen) time += Math.min(0.066, (now - previous) / 1000) * 0.75;
    previous = now;
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      d = Math.min(devicePixelRatio, 1.65);
    if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(h * d)) {
      canvas.width = Math.round(w * d);
      canvas.height = Math.round(h * d);
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    const tau = Math.PI * 2;
    const length = w;
    const steps = Math.max(56, Math.min(152, Math.ceil(length / 5)));
    const peak = Math.min(h * 0.395, length * 0.36);
    if (!fill || fill.width !== w || fill.scale !== d) {
      const gradient = ctx.createLinearGradient(0, 0, w, 0);
      ['#79c3ff', '#81b2fe', '#e2edff', '#b5adff', '#ad99f6'].forEach((color, index) =>
        gradient.addColorStop(index / 4, color)
      );
      fill = { gradient, width: w, scale: d };
    }
    ctx.strokeStyle = fill.gradient;
    // Resolve the changing cross-section once per column, not per thread.
    for (let i = 0; i <= steps; i++) {
      const u = i / steps,
        flow = tau * u - time * 0.84,
        spread = Math.sin(Math.PI * u) ** 0.73 * peak;
      const theta =
        tau * u * 1.55 +
        1.13 * Math.sin(flow * 0.88 + time * 0.38) +
        time * 0.63 +
        0.52 * Math.sin(10.2 * u - time * 0.64);
      const bend = 2.5 * theta - time * 0.35;
      const amp =
        spread * (0.67 + 0.16 * Math.cos(17 * u - time * 0.78) + 0.09 * Math.sin(u * 9 + time * 0.58));
      const k = i * 5;
      cols[k] = h * 0.5 + spread * 0.134 * Math.sin(flow * 1.6);
      cols[k + 1] = amp * 0.8 * Math.sin(theta);
      cols[k + 2] = amp * (0.8 * Math.cos(theta) + 0.114 * Math.sin(bend));
      cols[k + 3] = amp * (0.133 * Math.sin(2.6 * theta + time * 0.28) + 0.114 * Math.cos(bend));
      cols[k + 4] = amp * 0.165 * Math.cos(u * 11.4 + time * 0.81);
    }
    const count = w < 520 ? 29 : 41;
    for (let j = 0; j < count; j++) {
      const n = j / (count - 1),
        phase = n * tau + 0.3 * Math.sin(n * tau * 2 - time * 0.32) + time * 0.29;
      const a = Math.cos(phase),
        b = Math.sin(phase),
        c = Math.sin(phase * 3.1),
        k = 2 * n - 1;
      const at = (i) =>
        cols[i * 5] + cols[i * 5 + 1] * a + cols[i * 5 + 2] * b + cols[i * 5 + 3] * c + cols[i * 5 + 4] * k;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) ctx.lineTo((length * i) / steps, at(i));
      ctx.lineWidth = 0.92;
      ctx.globalAlpha = 0.16 + 0.3 * (0.5 + 0.5 * Math.cos(n * 4 * Math.PI + time * 0.55)) ** 3;
      ctx.stroke();
      if (j % 8 === 2) {
        const position = ((time * 0.095 + j * 0.47) % 1) * steps,
          i = Math.floor(position);
        const x = (length * position) / steps,
          y = at(i) + (at(i + 1) - at(i)) * (position - i);
        const glint = ctx.createRadialGradient(x, y, 0, x, y, 9);
        glint.addColorStop(0, '#fff');
        glint.addColorStop(0.21, '#badaffb5');
        glint.addColorStop(1, '#80aaff00');
        ctx.fillStyle = glint;
        ctx.globalAlpha = 0.68 * Math.sin((position / steps) * Math.PI);
        ctx.fillRect(x - 9, y - 9, 18, 18);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (!frozen) frame = requestAnimationFrame(paint);
  }
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  });
  resize.observe(canvas);
  const resume = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  };
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    resume();
  });
  visibility.observe(canvas);
  document.addEventListener('corona-resume', resume);
  document.addEventListener('visibilitychange', resume);
  const onMotion = () => {
    frozen = reduced.matches;
    resume();
  };
  reduced.addEventListener('change', onMotion);
  waveMotion = {
    stop() {
      reduced.removeEventListener('change', onMotion);
      document.removeEventListener('corona-resume', resume);
      document.removeEventListener('visibilitychange', resume);
      resize.disconnect();
      visibility.disconnect();
      cancelAnimationFrame(frame);
    },
  };
  resume();
}
async function refreshCalls() {
  const seq = ++callsVersion;
  if (!S.space || !S.user || S.app === 'home') return;
  const space = S.sid;
  const result = await api('/calls');
  if (space !== S.sid || seq !== callsVersion) return;
  activeCalls = result.calls;
  missedCalls = result.missed || [];
  presentIncoming(activeCalls, result.now || Date.now());
  displayCalls();
}

// Camera, microphone and hand changes all refresh the roster. Replacing an
// unchanged button between pointerdown and pointerup loses the join gesture.
const callMarkup = new WeakMap();
function renderCallRows(element, html) {
  if (callMarkup.get(element) === html) return;
  element.innerHTML = html;
  callMarkup.set(element, html);
}

function currentCall(item) {
  return !!liveRoom && item.space === liveSpace && item.room === openChannel;
}
function callRow(item, missedIndex) {
  const missed = missedIndex !== undefined,
    current = currentCall(item),
    blocked = liveRoom && !current;
  const title = missed ? item.name : item.label;
  const detail = missed ? item.label + ' · ' + clock(item.at) : item.peers.map((p) => p.name).join(', ');
  const action = current ? tr('Return') : missed ? tr('Call back') : tr('Join');
  const row = `<button type="button" class="live-row" data-action="${missed ? 'call-back' : 'call-join'}" data-id="${missed ? missedIndex : item.room}" ${blocked ? 'disabled aria-describedby="call-hint"' : ''}>
    ${missed ? icon('calls', 18) : `<span class="call-mark">${icon('calls', 19)}</span>`}
    <span class="grow trim"><b>${esc(title)}</b><small class="trim">${esc(detail)}</small></span>
    <strong>${action}</strong>
  </button>`;
  return missed
    ? `<div class="missed-row">${row}${tool('missed-dismiss', tr('Dismiss call'), 'close', missedIndex)}</div>`
    : row;
}
function updateCallPrimary() {
  const picker = $('#target-room'),
    label = $('.call-primary span');
  if (!picker || !label) return;
  const room = Number(picker.value),
    current = activeCalls.find((call) => call.space === S.sid && call.room === room);
  picker.hidden = !!liveRoom;
  const text = liveRoom
    ? tr('Return to call')
    : current
      ? tr('Join call')
      : S.space.peer
        ? tr('Call')
        : tr('Start call');
  if (label.textContent !== text) label.textContent = text;
  const listen = $('[data-action=listen] span');
  if (listen) listen.textContent = S.space.peer && !current ? tr('Call with mic off') : tr('Listen only');
  const hint = $('.call-hint');
  if (hint) {
    if (liveRoom)
      hint.textContent = [...activeCalls, ...missedCalls].some((item) => !currentCall(item))
        ? tr('End this call before joining another.')
        : liveWindow.querySelector('.rtc-top strong').textContent || text;
    else
      hint.textContent = current
        ? current.peers.map((p) => p.name).join(', ')
        : S.space.peer
          ? tr('Only your contact will ring.')
          : tr('Join quietly or invite someone to ring them.');
  }
  for (const choice of document.querySelectorAll('.calls-cover .call-check')) choice.hidden = !!liveRoom;
}
function displayCalls() {
  updateCallPrimary();
  const list = $('#call-list'),
    bar = $('#callbar');
  const show = activeCalls;
  if (list) list.closest('section')?.classList.toggle('no-live', show.length === 0);
  const missed = $('#missed-list');
  if (missed) {
    renderCallRows(
      missed,
      missedCalls.length ? `<h3>${tr('Missed calls')}</h3>` + missedCalls.map(callRow).join('') : ''
    );
  }
  if (list) {
    renderCallRows(
      list,
      show.length
        ? show.map((call) => callRow(call)).join('')
        : `<div class="quiet-call">${tr('No active calls')}</div>`
    );
  }
  const badge = $('[data-nav="calls"]');
  if (badge) badge.classList.toggle('on-air', show.length > 0);
  if (!bar) return;
  const call = show.find(
    (a) => !a.incoming && !ignoreCalls.has(a.id) && !a.peers.some((p) => p.user === S.user.id)
  );
  if (!call || liveRoom || S.app === 'calls') {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  if (bar.dataset.call !== call.id) {
    bar.dataset.call = call.id;
    bar.innerHTML = `${icon('calls', 17)}<span class="trim"></span>${button('call-join', tr('Join'), '', 'quiet', call.room)}${tool('call-ignore', tr('Dismiss call'), 'close', call.room)}`;
  }
  const label = bar.querySelector('.trim');
  const summary = (call.peers[0]?.name || '') + ' · ' + call.label;
  if (label.textContent !== summary) label.textContent = summary;
}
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
  // Only watch replacement of the workspace itself. The call stays reachable
  // during a space switch, even if its first roster request never returns.
  function place() {
    const anchor = $('#panel') || root;
    if (anchor.previousElementSibling !== back) anchor.before(back);
  }
  const shells = new MutationObserver(() => {
    back.classList.add('retained');
    place();
  });
  return {
    update({ title, mic, camera, screen }) {
      const status = mic ? tr('Microphone is on') : tr('Microphone is off');
      const label = [tr('Return to call'), title || name, status];
      if (camera) label.push(tr('Camera is on'));
      if (screen) label.push(tr('You are sharing your screen'));
      const description = label.join(' · ');
      if (back.title === description) return;
      back.title = description;
      back.setAttribute('aria-label', description);
      $('b', back).textContent = title || name;
      $('.return-media .trim', back).textContent = status;
      back.toggleAttribute('data-muted', !mic);
      $('.return-camera', back).hidden = !camera;
      $('.return-screen', back).hidden = !screen;
    },
    show() {
      back.classList.remove('retained');
      place();
      shells.observe(root, { childList: true });
      back.focus({ preventScroll: true });
    },
    hide() {
      shells.disconnect();
      back.remove();
    },
  };
}
function restoreCall() {
  if (!liveWindow || liveWindow.open) return;
  if (modal.open) closeModal();
  liveWindow.showModal();
  callStrip.hide();
  liveRoom.collapse(false);
  liveRoom.resume();
  $('.rtc', liveWindow).focus({ preventScroll: true });
}
async function joinListedCall(item) {
  if (!item) return;
  if (liveRoom) {
    if (currentCall(item)) restoreCall();
    else notify(tr('End this call before joining another.'));
    return;
  }
  if (item.space !== S.sid) {
    await loadIdentity();
    if (liveRoom) return;
    await go('calls', item.space, item.room);
  }
  if (!liveRoom && S.sid === item.space) openCall(item.room, 'audio', item.incoming?.id);
}
function openCall(id, mode, invite = '') {
  if (liveWindow) {
    if (id && (id !== openChannel || S.sid !== liveSpace))
      notify(tr('End this call before joining another.'));
    else restoreCall();
    return;
  }
  if (!S.space || S.space.paused) {
    notify(tr('Resume this conversation first.'));
    return;
  }
  const r = S.rooms.find((v) => v.id === (id || Number($('#target-room')?.value) || S.rid));
  if (!r) return;
  clearCallAlerts();
  closeModal();
  openChannel = r.id;
  liveSpace = S.sid;
  const spacePath = base();
  const path = spacePath + '/rooms/' + r.id + '/call';
  liveWindow = document.createElement('dialog');
  liveWindow.id = 'rtc-window';
  liveWindow.setAttribute('aria-label', tr('Call in') + ' ' + roomName(r));
  liveWindow.innerHTML = '<div class="rtc"></div>';
  document.body.append(liveWindow);
  liveWindow.showModal();
  callStrip = createCallStrip(roomName(r));
  const minimize = () => {
    if (!liveWindow?.open) return;
    liveRoom.collapse(true);
    liveWindow.close();
    callStrip.show();
    document.dispatchEvent(new Event('corona-resume'));
  };
  liveWindow.oncancel = (e) => {
    e.preventDefault();
    if (liveRoom.back()) return;
    if (liveRoom.active) minimize();
    else liveRoom.leave();
  };
  const polling = new AbortController();
  const request = async (body, signal) => {
    if (body.action === 'leave') {
      const sent = api(path, 'POST', body, { keepalive: true });
      pendingLeave = sent;
      try {
        return await sent;
      } finally {
        if (pendingLeave === sent) pendingLeave = null;
      }
    }
    // A fast switch between rooms must not overtake the previous hangup.
    if (body.action === 'join' && pendingLeave) {
      let timer;
      try {
        await Promise.race([
          pendingLeave.catch(() => {}),
          new Promise((resolve) => {
            timer = setTimeout(resolve, 2200);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (polling.signal.aborted) throw new DOMException('Call closed', 'AbortError');
    }
    return api(path, 'POST', body, { signal });
  };
  liveRoom = coronaRoom($('.rtc', liveWindow), {
    name: roomName(r),
    driveURL: (file) => spacePath + '/files/' + encodeURIComponent(file) + '?preview=1',
    streamURL: (id) => path + '/playback/' + encodeURIComponent(id),
    uploadPart: (id, offset, part, signal) =>
      api(path + '/playback/' + encodeURIComponent(id) + '/' + offset, 'POST', part, { signal }),
    invite: invite || activeCalls.find((call) => call.space === S.sid && call.room === r.id)?.incoming?.id,
    request,
    minimize,
    onCompactState: callStrip.update,
    onLeave: (body) => {
      const payload = new Blob([JSON.stringify(body)], { type: 'application/json' });
      if (!navigator.sendBeacon?.(path, payload)) request(body).catch(() => {});
    },
    onClose: (reason) => {
      polling.abort();
      callStrip.hide();
      callStrip = null;
      liveWindow?.close();
      liveWindow?.remove();
      liveWindow = null;
      document.dispatchEvent(new Event('corona-resume'));
      liveRoom = null;
      liveSpace = 0;
      openChannel = 0;
      if (S.space && S.app !== 'home') displayCalls();
      if (reason) notify(reason);
      refreshCalls().catch(() => {});
    },
  });
  displayCalls();
  if (mode === 'check') liveWindow.querySelector('[data-rtc=preview]').click();
  else if (mode) liveRoom.join(mode);
}
const callActions = {
  'call-rooms': () => {
    const selected = Number($('#target-room')?.value);
    show(
      tr('Call channel'),
      '<div class="call-rooms">' +
        S.rooms
          .map(
            (room) =>
              `<button type="button" data-action="call-room" data-id="${room.id}" aria-pressed="${selected === room.id}">${icon('hash', 18)}<span>${esc(room.name)}</span>${selected === room.id ? icon('check', 19) : ''}</button>`
          )
          .join('') +
        '</div>'
    );
    modal.querySelector('[aria-pressed=true]')?.focus();
  },
  'call-room': (id) => {
    const channel = S.rooms.find((r) => r.id === id),
      picker = $('#target-room');
    if (channel && picker) {
      picker.value = String(id);
      picker.querySelector('span').textContent = channel.name;
      updateCallPrimary();
    }
    closeModal();
    picker?.focus({ preventScroll: true });
  },
  'call-check': () => openCall(0, 'check'),
  'missed-dismiss': async (index) => {
    const item = missedCalls[index];
    if (!item) return;
    await post('/spaces/' + item.space + '/rooms/' + item.room + '/call', {
      action: 'dismiss',
      invite: item.id,
    });
    await refreshCalls();
  },
  'call-back': (index) => joinListedCall(missedCalls[index]),
  'event-call': (id) => openCall(id),
  audio: () => openCall(S.app === 'calls' ? 0 : S.rid, 'audio'),
  listen: () => openCall(0, 'listen'),
  'call-join': (id) => joinListedCall(activeCalls.find((a) => a.room === id)),
  'call-ignore': (id) => {
    const found = activeCalls.find((a) => a.room === id);
    if (found) ignoreCalls.add(found.id);
    displayCalls();
  },
};
