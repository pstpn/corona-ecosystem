'use strict';
// A separate entry point keeps the account client and session cookies out of the call.
(() => {
  const token = location.hash.slice(1).match(/^(\d+)\.([A-Za-z0-9_-]{43})$/);
  history.replaceState(null, '', location.pathname);
  const host = document.querySelector('main'),
    form = host.querySelector('form'),
    note = form.querySelector('p'),
    input = form.querySelector('input'),
    submit = form.querySelector('button');
  const claim = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  const title = tr('Guest call');
  form.querySelector('h2').textContent = title;
  note.textContent = tr('Only this call. No chat or files.');
  input.placeholder = tr('Your name');
  input.setAttribute('aria-label', input.placeholder);
  submit.textContent = tr('Join');
  const finish = (reason) => {
    const end = document.createElement('p');
    end.className = 'rtc-lobby';
    end.textContent = reason || tr('Call ended.');
    host.replaceChildren(end);
  };
  if (!token) {
    finish(tr('Call ended.'));
    return;
  }
  async function request(body, signal) {
    const res = await fetch('/api/v1/call-guest', {
      method: 'POST',
      credentials: 'omit',
      signal,
      cache: 'no-store',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, room: Number(token[1]), ticket: token[2], claim }),
      keepalive: body.action === 'leave',
    });
    if (!res.ok)
      throw Object.assign(
        Error(res.status === 409 ? tr('This call already has six connected devices.') : tr('Call ended.')),
        { code: res.status }
      );
    return res.json();
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!input.value.trim() || submit.disabled) return;
    input.disabled = submit.disabled = true;
    try {
      while (true) {
        const status = await request({ action: 'knock', name: input.value.trim() });
        if (status.admitted) break;
        note.textContent = tr('Waiting for the host');
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      coronaRoom(host, { name: title, request, onClose: finish }).join('audio');
    } catch (error) {
      if ([403, 410].includes(error.code)) finish(error.message);
      else {
        note.textContent = tr('Retry');
        submit.disabled = false;
      }
    }
  };
})();
