'use strict';
let pendingLeave;
let liveRoom = null,
  liveWindow = null,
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
    <div class="call-copy"><h1>${tr('Calls')}</h1>
     <label class="call-picker">${icon(S.space.peer ? 'lock' : 'hash', 18)}<select id="target-room" aria-label="${tr('Call channel')}">
      ${S.rooms.map((r) => `<option value="${r.id}" ${target.id === r.id ? 'selected' : ''}>${esc(S.space.peer ? S.space.name : r.name)}</option>`).join('')}
     </select></label>
     <p class="call-hint">${S.space.peer ? tr('Only your contact will ring.') : tr('Anyone in the channel can join. Invite someone to ring them.')}</p>
     <div class="inline">${button('audio', tr('Call'), 'calls', 'primary call-primary')}</div>
     <div class="call-options">
       <button type="button" data-action="listen" class="call-check">${tr('Listen only')}</button>
       <button type="button" data-action="call-check" class="call-check">${tr('Check camera and mic')}</button>
     </div>
    </div>
   </div>
   <div class="calls-body">
    <section><div class="section-title"><h2>${tr('Live now')}</h2></div><div id="call-list"></div><div id="missed-list"></div></section>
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
  let frozen = reduced.matches,
    frame,
    previous = 0,
    time = 0.1;
  function paint(now) {
    if (!canvas.isConnected || document.hidden || liveWindow?.open) return;
    if (!frozen && now - previous < 40) {
      frame = requestAnimationFrame(paint);
      return;
    }
    time += Math.min(0.066, (now - previous) / 1000);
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
    const strands = w < 520 ? 56 : 101;
    const steps = Math.max(80, Math.min(190, Math.ceil(w / 4)));
    for (let j = 0; j < strands; j++) {
      const f = j / (strands - 1);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const x = i / steps,
          k = x * 9.8 + time * 0.72,
          v = f * 2.7;
        const env = Math.pow(Math.sin(Math.PI * x), 1.25);
        const y =
          0.5 +
          env *
            (0.26 * Math.sin(k + v) +
              0.15 * Math.cos(k * 1.6 - v * 0.84 - time * 0.28) +
              0.09 * (f - 0.5) +
              0.043 * Math.sin(9 * v + k * 3 - time));
        ctx.lineTo(x * w, y * h);
      }
      ctx.lineWidth = 0.85;
      ctx.strokeStyle = `rgba(${110 + f * 124},${92 + Math.round(65 * Math.cos(f * 5.7))},255,${16 / strands})`;
      ctx.stroke();
    }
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

function displayCalls() {
  const list = $('#call-list'),
    bar = $('#callbar');
  const show = activeCalls;
  const missed = $('#missed-list');
  if (missed) {
    renderCallRows(
      missed,
      missedCalls.length
        ? `<h3>${tr('Missed calls')}</h3>` +
            missedCalls
              .map(
                (item, i) => `
      <div class="missed-row">
        <button type="button" class="live-row" data-action="call-back" data-id="${i}">
          ${icon('calls', 18)}
          <span class="grow trim"><b>${esc(item.name)}</b><small class="trim">${esc(item.label)} · ${clock(item.at)}</small></span>
          <strong>${tr('Call back')}</strong>
        </button>${tool('missed-dismiss', tr('Dismiss call'), 'close', i)}
      </div>`
              )
              .join('')
        : ''
    );
  }
  if (list) {
    renderCallRows(
      list,
      show.length
        ? show
            .map((call) => {
              const names = call.peers.map((p) => p.name);
              const label = call.label;
              return `<button data-action="call-join" data-id="${call.room}" class="live-row"><span class="call-mark">${icon('calls', 19)}</span><span class="grow trim"><b>${esc(label)}</b><small class="trim">${esc(names.join(', '))}</small></span><strong>${liveRoom && call.room === openChannel ? tr('Return') : tr('Join')}</strong></button>`;
            })
            .join('')
        : `<div class="quiet-call">${icon('calls', 26)}<div><b>${tr('No active calls')}</b><small></small></div></div>`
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
function openCall(id, mode, invite = '') {
  if (liveWindow) {
    liveWindow.showModal();
    liveRoom.collapse(false);
    liveRoom.resume();
    $('#return-call')?.remove();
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
  const path = base() + '/rooms/' + r.id + '/call';
  liveWindow = document.createElement('dialog');
  liveWindow.id = 'rtc-window';
  liveWindow.setAttribute('aria-label', tr('Call in') + ' ' + roomName(r));
  liveWindow.innerHTML = '<div class="rtc"></div>';
  document.body.append(liveWindow);
  liveWindow.showModal();
  const minimize = () => {
    liveRoom.collapse(true);
    liveWindow.close();
    document.dispatchEvent(new Event('corona-resume'));
    const back = document.createElement('button');
    back.id = 'return-call';
    back.innerHTML = icon('calls') + tr('Return to call');
    back.onclick = () => openCall(openChannel);
    document.body.append(back);
  };
  liveWindow.oncancel = (e) => {
    e.preventDefault();
    if (liveRoom.active) minimize();
    else liveRoom.leave();
  };
  const polling = new AbortController();
  const request = async (body) => {
    if (body.action === 'poll') return api(path, 'POST', body, { signal: polling.signal });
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
    return post(path, body);
  };
  liveRoom = coronaRoom($('.rtc', liveWindow), {
    name: roomName(r),
    invite,
    request,
    minimize,
    onLeave: (body) => {
      const payload = new Blob([JSON.stringify(body)], { type: 'application/json' });
      if (!navigator.sendBeacon?.(path, payload)) request(body).catch(() => {});
    },
    onClose: (reason) => {
      polling.abort();
      $('#return-call')?.remove();
      liveWindow?.close();
      liveWindow?.remove();
      liveWindow = null;
      document.dispatchEvent(new Event('corona-resume'));
      liveRoom = null;
      liveSpace = 0;
      openChannel = 0;
      if (reason) notify(reason);
      refreshCalls().catch(() => {});
    },
  });
  displayCalls();
  if (mode === 'check') liveWindow.querySelector('[data-rtc=preview]').click();
  else if (mode) liveRoom.join(mode);
}
const callActions = {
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
  'call-back': async (index) => {
    const item = missedCalls[index];
    if (!item) return;
    if (S.sid !== item.space) await go('calls', item.space, item.room);
    if (S.sid === item.space) openCall(item.room, 'audio');
  },
  'event-call': (id) => openCall(id),
  audio: () => openCall(0, 'audio'),
  listen: () => openCall(0, 'listen'),
  'call-join': async (id) => {
    const active = activeCalls.find((a) => a.room === id);
    if (active && active.space !== S.sid && !liveRoom) {
      await loadIdentity();
      await go('calls', active.space, id);
    }
    if (active && S.sid === active.space) openCall(id, 'audio');
  },
  'call-ignore': (id) => {
    const found = activeCalls.find((a) => a.room === id);
    if (found) ignoreCalls.add(found.id);
    displayCalls();
  },
};
