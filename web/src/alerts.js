'use strict';
// Read the authenticated roster before presenting an invitation. Neither a
// notification click nor a server event can turn on local media.
const alertKey = () => 'alerts:' + S.user?.id;
const ringKey = () => 'ring:' + S.user?.id;
const ringingOn = () => saved.get(ringKey()) !== 'off';
let activeInvite,
  chime,
  releaseSound,
  chimeRequest,
  ringDeadline,
  ringRefresh,
  pushActive = false;

function canAlert() {
  return (
    !!window.coronaDesktop ||
    (window.isSecureContext && 'Notification' in window && 'serviceWorker' in navigator)
  );
}
function alertOn() {
  return (
    canAlert() &&
    (window.coronaDesktop || Notification.permission === 'granted') &&
    saved.get(alertKey()) === 'on'
  );
}
function alertDelivery() {
  if (!alertOn()) return '';
  if (window.coronaDesktop)
    return tr('Desktop alerts work while Corona runs, including with a hidden window.');
  if (pushActive) return tr('Push notifications enabled');
  if (S.info.demo) return tr('Notifications while open');
  if (!window.PushManager) return tr('Only while open. This browser has no Web Push support.');
  return tr('Only while open. Check Web Push on this server.');
}
function deviceKey() {
  const key = 'notification-device';
  const id = saved.get(key) || crypto.randomUUID();
  saved.set(key, id);
  return id;
}
async function syncPush(registration) {
  if (!S.user || !alertOn() || window.coronaDesktop || !registration?.pushManager || S.info.demo) return;
  const uid = S.user.id;
  pushActive = false;
  const { web } = await api('/notifications');
  if (!web || S.user?.id !== uid || !alertOn()) return;
  const encoded = web.replaceAll('-', '+').replaceAll('_', '/');
  const key = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
  const options = { userVisibleOnly: true, applicationServerKey: key };
  const manager = registration.pushManager;
  let subscription = await manager.getSubscription();
  const existing = subscription?.options?.applicationServerKey;
  if (
    existing &&
    (existing.byteLength !== key.byteLength || new Uint8Array(existing).some((value, i) => value !== key[i]))
  ) {
    if (S.user?.id !== uid || !alertOn()) return;
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ||= await manager.subscribe(options);
  if (S.user?.id !== uid || !alertOn()) return;
  const device = deviceKey();
  await post('/notifications', {
    platform: 'web',
    device,
    language: lang,
    calls: ringingOn(),
    messages: true,
    subscription: subscription.toJSON(),
  });
  pushActive = S.user?.id === uid && alertOn();
}
function forgetPush() {
  pushActive = false;
  if (!window.coronaDesktop)
    return navigator.serviceWorker
      ?.getRegistration()
      .then(async (r) => {
        const subscription = await r?.pushManager?.getSubscription();
        await subscription?.unsubscribe();
        for (const n of (await r?.getNotifications()) || []) n.close();
      })
      .catch(() => {});
}
async function toggleAlerts() {
  if (alertOn()) {
    if (window.coronaDesktop) await window.coronaDesktop.alerts(false);
    if (!window.coronaDesktop && saved.get('notification-device')) {
      await api('/notifications', 'DELETE', { device: deviceKey() }).catch((err) => {
        if (err.code !== 404) throw err;
      });
    }
    saved.set(alertKey(), null);
    await forgetPush();
    updateAccountToggles();
    return;
  }
  if (!canAlert()) return notify(tr('This browser does not support alerts.'));
  if (window.coronaDesktop && !(await window.coronaDesktop.alerts(true))) return;
  if (!window.coronaDesktop && (await Notification.requestPermission()) !== 'granted') {
    notify(tr('Allow notifications in your browser settings first.'));
    return;
  }
  saved.set(alertKey(), 'on');
  updateAccountToggles();
  if (!window.coronaDesktop) {
    try {
      await syncPush(await navigator.serviceWorker.getRegistration());
    } catch {
      pushActive = false;
    }
  }
  updateAccountToggles();
  notify(pushActive ? tr('Push notifications enabled') : tr('Alerts enabled while Corona is open.'));
}
async function toggleRinging() {
  saved.set(ringKey(), ringingOn() ? 'off' : 'on');
  if (!ringingOn()) silenceChime();
  updateAccountToggles();
  if (pushActive) await syncPush(await navigator.serviceWorker.getRegistration());
}

async function signal(update) {
  if (
    (!document.hidden && document.hasFocus()) ||
    !alertOn() ||
    !update.room ||
    !update.actor ||
    update.actor === S.user?.id
  )
    return;
  const text = {
    message: tr('You have a new message.'),
    events: tr('Someone planned an event.'),
    files: tr('Someone shared a file.'),
    ring: tr('Incoming call'),
  }[update.kind];
  if (!text) return;
  const { space, room, kind } = update;
  if (window.coronaDesktop) {
    window.coronaDesktop.notify({ space, room, kind });
    return;
  }
  if (pushActive) return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.active || !S.user || !alertOn()) return;
  if (kind === 'ring' && activeInvite?.id !== update.id) return;
  await registration.showNotification('Corona', {
    body: text,
    icon: '/assets/app-192.png',
    tag: kind === 'ring' ? 'corona-ring-' + update.id : 'corona-' + space + '-' + room,
    data: { space, room, kind },
  });
}

function silenceChime() {
  releaseSound?.();
  releaseSound = null;
  chimeRequest?.abort();
  chimeRequest = null;
  const previous = chime;
  chime = null;
  previous?.close().catch(() => {});
}
function soundChime(id) {
  if (!navigator.locks) return playChime();
  // Keep the visual alert in every tab but play one chime per browser profile.
  navigator.locks
    .request('corona-ring-' + id, { ifAvailable: true }, async (lock) => {
      if (!lock || id !== activeInvite?.id || !ringingOn()) return;
      await new Promise((resolve) => {
        releaseSound = resolve;
        playChime();
      });
    })
    .catch(() => {
      if (id === activeInvite?.id) playChime();
    });
}
async function playChime() {
  if (!ringingOn() || !window.AudioContext || chime) return;
  let context;
  try {
    context = new AudioContext();
    chime = context;
    chimeRequest = new AbortController();
    const resuming = context.resume().catch(() => {});
    const response = await fetch('/assets/tones/dialogue.wav', { signal: chimeRequest.signal });
    if (!response.ok) throw Error('Audio unavailable');
    const buffer = await context.decodeAudioData(await response.arrayBuffer());
    await resuming;
    // Answering or declining during fetch/decode must never play a late ring.
    if (chime !== context || !ringingOn()) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const level = context.createGain();
    level.gain.setValueAtTime(0, context.currentTime);
    level.gain.linearRampToValueAtTime(1, context.currentTime + 0.09);
    source.connect(level);
    level.connect(context.destination);
    source.start();
  } catch {
    if (!context || chime === context) silenceChime();
  }
}
function clearCallAlerts() {
  clearTimeout(ringDeadline);
  clearTimeout(ringRefresh);
  silenceChime();
  $('#incoming-call')?.remove();
  const id = activeInvite?.id;
  activeInvite = null;
  if (!id) return;
  window.coronaDesktop?.dismissCall();
  navigator.serviceWorker
    ?.getRegistration()
    .then(async (registration) => {
      const notices = await registration?.getNotifications({ tag: 'corona-ring-' + id });
      notices?.forEach((n) => n.close());
    })
    .catch(() => {});
}
function presentIncoming(calls, now) {
  const call = calls.find((c) => c.incoming && c.incoming.expires > now);
  if (!call || liveRoom || S.app === 'home') {
    clearCallAlerts();
    return;
  }
  const invitation = call.incoming;
  if (activeInvite?.id === invitation.id && $('#incoming-call')) return;
  clearCallAlerts();
  activeInvite = invitation;
  document.dispatchEvent(new Event('corona-call-audio'));
  const bar = document.createElement('aside');
  bar.id = 'incoming-call';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', tr('Incoming call'));
  bar.innerHTML = `<div class="incoming-who" role="status">${avatar({ id: invitation.from, name: invitation.name }, 48)}
  <div><strong>${esc(invitation.name)}</strong><span>${tr('Incoming call')} · ${esc(call.label)}</span></div></div>
  <div class="incoming-actions">
  <button class="decline">${icon('calls', 19)}${tr('Decline')}</button>
  <button class="answer">${icon('calls', 19)}${tr('Answer')}</button></div>`;
  // Content outside an open native dialog is inert. Keep both actions reachable
  // without throwing away an unfinished message or form.
  (modal.open ? modal : document.body).append(bar);
  const answer = async () => {
    if (activeInvite?.id !== invitation.id || liveRoom) return;
    const actor = S.user.id;
    if (call.space !== S.sid) {
      await loadIdentity();
      await go('calls', call.space, call.room);
    }
    if (S.user?.id !== actor || S.sid !== call.space || liveRoom || activeInvite?.id !== invitation.id)
      return;
    clearCallAlerts();
    openCall(call.room, 'audio', invitation.id);
  };
  $('.answer', bar).onclick = () => answer().catch(report);
  $('.decline', bar).onclick = async () => {
    clearCallAlerts();
    try {
      await post('/spaces/' + call.space + '/rooms/' + call.room + '/call', {
        action: 'decline',
        invite: invitation.id,
      });
    } catch (error) {
      if (error.code !== 410) report(error);
    }
    refreshCalls().catch(report);
  };
  if (ringingOn()) {
    soundChime(invitation.id);
    signal({
      space: call.space,
      room: call.room,
      actor: invitation.from,
      kind: 'ring',
      id: invitation.id,
    }).catch(() => {});
  }
  const verify = async () => {
    if (activeInvite?.id !== invitation.id) return;
    try {
      await refreshCalls();
    } catch {}
    if (activeInvite?.id === invitation.id) ringRefresh = setTimeout(verify, 1500);
  };
  ringRefresh = setTimeout(verify, 1500);
  ringDeadline = setTimeout(
    () => {
      clearCallAlerts();
      refreshCalls().catch(() => {});
    },
    Math.max(1, Math.min(35000, invitation.expires - now))
  );
}

function openNotice({ kind, space, room }) {
  if (!S.user || !Number.isSafeInteger(space) || !Number.isSafeInteger(room)) return;
  const app = kind === 'ring' ? 'calls' : kind === 'events' ? 'events' : kind === 'files' ? 'drive' : 'chat';
  go(app, space, room)
    .then(() => refreshCalls())
    .catch(report);
}
navigator.serviceWorker?.addEventListener('message', (event) => {
  if (event.data?.type === 'open-alert') openNotice(event.data);
});
window.coronaDesktop?.onNotice(openNotice);
window.addEventListener('pagehide', clearCallAlerts);
