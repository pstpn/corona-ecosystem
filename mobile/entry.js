'use strict';
// Credentials stay with the native transport. The room can only signal its own channel.
const callbacks = new Map();
let instance,
  nonce = 0;
// Called from WKWebView and Android WebView after the native request returns.
window.complete = function complete(id, envelope) {
  const pair = callbacks.get(id);
  if (!pair) return;
  callbacks.delete(id);
  pair.dispose();
  if (envelope.error) {
    const problem = Error(envelope.error);
    problem.code = envelope.code;
    pair.reject(problem);
  } else pair.resolve(envelope.data);
};
function bridge(body, signal) {
  const id = ++nonce;
  return new Promise((resolve, reject) => {
    const expire = () => {
      callbacks.delete(id);
      reject(new DOMException('Call request stopped', 'AbortError'));
    };
    if (signal?.aborted) return expire();
    signal?.addEventListener('abort', expire, { once: true });
    callbacks.set(id, { resolve, reject, dispose: () => signal?.removeEventListener('abort', expire) });
    const payload = JSON.stringify({ id, body });
    if (window.webkit?.messageHandlers?.corona) window.webkit.messageHandlers.corona.postMessage(payload);
    else if (window.CoronaAndroid) window.CoronaAndroid.request(payload);
    else {
      callbacks.get(id)?.dispose();
      callbacks.delete(id);
      reject(Error('Missing native session'));
    }
  });
}
let requested = false,
  roomTitle = '',
  serverOrigin = '',
  useCamera = false;
function ready(name, mode = '', invite = '', canShare = false, origin = '', cameraSupport = false) {
  useCamera = cameraSupport;
  roomTitle = name;
  serverOrigin = origin;
  if (instance) {
    const display = document.querySelector('[data-rtc="display"]');
    if (display) display.hidden = !canShare;
    const label = document.querySelector('.rtc-top strong');
    if (label) label.textContent = name;
    if (!requested && mode === 'check') {
      requested = true;
      document.querySelector('[data-rtc="preview"]').click();
    } else if (!requested && ['audio', 'video', 'listen'].includes(mode)) {
      requested = true;
      instance.join(mode, invite);
    }
    return;
  }
  instance = coronaRoom(document.querySelector('.rtc'), {
    name,
    native: true,
    systemEcho: !!window.webkit?.messageHandlers?.corona,
    activateAudio: window.webkit?.messageHandlers?.corona ? () => bridge({ action: 'activateAudio' }) : null,
    minimize: () => bridge({ action: 'minimize' }).catch(() => {}),
    request: bridge,
    screenSource: nativeDisplay(),
    movieBridge: bridge,
    watchPick: window.CoronaAndroid ? () => bridge({ action: 'watchPick' }) : null,
    releaseMovie: (url) => bridge({ action: 'watchRelease', url }).catch(() => {}),
    cameraSource: () => (useCamera ? nativeCamera : null),
    title: () => roomTitle,
    origin: () => serverOrigin,
    copy: (link) => bridge({ action: 'copyLink', link }),
    androidPip: window.CoronaAndroid ? (picture) => bridge({ action: 'picture', ...picture }) : null,
    audioDevices: (selected, gain, output) => bridge({ action: 'audioDevices', selected, gain, output }),
    onClose: () => bridge({ action: 'close' }).catch(() => {}),
  });
}
window.pictureMode = (active) => {
  document.querySelector('.rtc')?.classList.toggle('rtc-system-pip', active);
  if (!active) instance?.endPip();
};
window.callBack = () => instance?.back() || false;
window.endCall = () => instance?.leave();
// Audio route changes and foregrounding can also occur while the room is minimized.
window.resumeCall = () => instance?.resume();
window.collapseCall = (value = true) => instance?.collapse(value);
// Android transfers a single private message port to this top document.
// Embedded players cannot request app actions, including camera access.
function attachCoronaPort(event) {
  if (
    instance ||
    window !== window.top ||
    event.source != null ||
    event.data !== 'corona:bridge' ||
    event.ports?.length !== 1
  )
    return;
  const port = event.ports[0];
  window.removeEventListener('message', attachCoronaPort);
  window.CoronaAndroid = Object.freeze({
    request: (raw) => port.postMessage(raw),
    displayResult: (token, ok) =>
      port.postMessage(JSON.stringify({ body: { action: 'displayResult', token, ok } })),
  });
  port.postMessage('corona:ready');
  ready('Corona Calls');
}
if (window.webkit?.messageHandlers?.corona || window.CoronaAndroid) ready('Corona Calls');
else window.addEventListener('message', attachCoronaPort);
