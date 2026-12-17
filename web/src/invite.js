'use strict';

// All network handoff stays in the local copy. A remote server must never
// receive another host's private invitation or a remembered connection.
const loopback = (hostname) => hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname);
const here = () => loopback(location.hostname) && location.protocol === 'http:';
const canBridge = () => here() && (S.info.localDesktop || S.info.localGuest);
const localAPI = (action, body = {}) => {
  if (!canBridge()) throw Error(tr('Paste this invitation in a local Corona client.'));
  return post('/local/' + action, body);
};
const invitePath = /^[-_a-zA-Z0-9]{32}$/;
const cleanInvite = (text) => {
  let value = String(text || '')
    .trim()
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\\([:_#./-])/g, '$1');
  const start = value.search(/corona:\/\//i);
  if (start >= 0) {
    if (start > 0) value = value.slice(start).split(/\r?\n/)[0];
    return value
      .replace(/\\+$/, '')
      .replace(/^corona:/i, 'corona:')
      .replace(/\s/g, '')
      .replace(/[.,!?)>"'»`]+$/, '');
  }
  if (/^[A-Za-z0-9_-]{88}$/.test(value)) return 'corona://join/' + value;
  return value.replace(/^#/, '');
};
const originalLinkError = tr('That link opens only on the host. Ask for a Wi-Fi invite.');
const noAddress = tr('That code has no address. Ask the host for the full invite.');
const incomplete = tr('Copy the whole invitation and try again.');

function entry(title, content, kind = '') {
  if (S.user || !$('.landing')) {
    show(title, content, 'entry-dialog ' + kind);
    return modal;
  }
  closeModal();
  const front = $('.front-copy');
  $('.landing').classList.add('auth-page');
  front.innerHTML = `<section class="entry ${kind}"><button type="button" class="entry-back" data-action="welcome">${icon('left', 16)}${tr('Back')}</button><h1>${esc(title)}</h1>${content}</section>`;
  document.title = title + ' · Corona';
  if (!matchMedia('(pointer:coarse)').matches) $('input:not([type=hidden])', front)?.focus();
  return front;
}
function welcome() {
  S.invite = '';
  S.inviteName = '';
  S.target = null;
  history.replaceState({}, '', '/');
  landing();
}
function handleSuggestion(value) {
  const ru = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'.split('');
  const en = 'a b v g d e yo zh z i y k l m n o p r s t u f kh ts ch sh shch - y - e yu ya'.split(' ');
  const simple = Array.from(value.toLowerCase(), (c) => (ru.includes(c) ? en[ru.indexOf(c)] : c))
    .join('')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '')
    .slice(0, 28);
  return !simple ? '' : simple.padEnd(3, '0');
}
function account(mode, invite = '', spaceName = '') {
  const setup = mode === 'setup',
    create = setup || mode === 'register';
  if (spaceName) S.inviteName = spaceName;
  const group = invite && S.inviteName;
  const top = setup
    ? tr('Create a space')
    : create
      ? group
        ? tr('Join') + ' ' + group
        : tr('Join a space')
      : tr('Sign in');
  const fields =
    (setup
      ? (S.info.setupCodeRequired ? field(tr('Setup code'), 'setup') : '') +
        field(tr('Space name'), 'space', { max: 64, hint: tr('Friends') })
      : '') +
    (create
      ? `<div class="name-field">${field(tr('Your name'), 'name', { max: 48, auto: 'name' })}
     <button hidden type="button" class="auto-name" aria-label="${tr('Edit username')}"></button></div><div class="choose-handle" hidden>${handleField()}</div>`
      : handleField()) +
    passField(create) +
    `<input type="hidden" name="invite" value="${esc(invite)}">`;
  const subtitle =
    setup && S.info.setupCodeRequired
      ? `<p class="entry-sub"><a class="setup-help" href="/docs#${lang}/host/first" target="_blank" rel="noopener noreferrer">${tr('Where is the setup code?')} ${icon('external', 15)}</a></p>`
      : !setup && invite && !create
        ? `<p class="entry-sub">${esc(group || tr('Your group'))}</p>`
        : '';
  const ui = entry(
    top,
    subtitle +
      form(
        create ? 'register' : 'login',
        fields,
        setup
          ? tr('Create space')
          : create
            ? tr('Join space')
            : invite
              ? tr('Sign in and join')
              : tr('Sign in')
      ) +
      `<div class="auth-switch">${invite ? (create ? button('invite-login', tr('I already have an account'), '', 'bare', invite) : button('invite-register', tr('Create an account'), '', 'bare', invite)) : button('join', tr('Join with an invite'), 'link', 'bare')}</div>`,
    'account-entry'
  );
  if (!create) return;
  const name = $('input[name=name]', ui),
    handle = $('input[name=handle]', ui),
    suggestion = $('.auto-name', ui),
    editor = $('.choose-handle', ui);
  const reveal = () => {
    editor.hidden = false;
    suggestion.hidden = true;
    handle.required = true;
    handle.focus();
    handle.select();
  };
  suggestion.onclick = reveal;
  handle.required = false;
  handle.removeAttribute('pattern');
  name.oninput = () => {
    if (!editor.hidden) return;
    const candidate = handleSuggestion(name.value);
    handle.value = candidate;
    suggestion.textContent = candidate ? '@' + candidate : tr('Set username');
    suggestion.setAttribute('aria-label', candidate ? tr('Edit username @') + candidate : tr('Set username'));
    suggestion.hidden = !name.value.trim();
  };
  $('form', ui).showHandle = reveal;
  name.oninput();
}
function invitationFailed(message, allowLogin = false) {
  const ui = entry(
    tr('Check the invite'),
    `<p class="entry-sub" role="alert">${esc(message)}</p><div class="compact-buttons">${button('join', tr('Try another invite'), 'link', 'primary')}${allowLogin ? button('login', tr('Sign in instead'), '', 'bare') : ''}</div>`,
    'retry-entry'
  );
  $('button[data-action=join]', ui)?.focus();
}
async function previewInvite(invite) {
  if (!invitePath.test(invite)) throw Error(incomplete);
  const sp = await post('/preview', { invite });
  S.invite = invite;
  S.inviteName = sp.name;
  if (S.user && S.spaces.some((item) => item.id === sp.id)) {
    S.invite = '';
    await go('spaces', sp.id, 0, true);
    return;
  }
  if (!S.user) {
    S.target = null;
    account('register', invite, sp.name);
    return;
  }
  show(
    tr('Join') + ' ' + sp.name + '?',
    `<div class="invite-preview">${tag(sp.color, sp.name)}<span>${esc(sp.name)}</span></div>${button('accept', tr('Join as') + ' ' + S.user.name, 'arrow', 'primary')}`,
    'entry-dialog accept-invite'
  );
}
async function openRemote(data, active = () => true) {
  const reply = await localAPI('connect', data);
  if (!active()) return;
  const target = new URL(reply.url);
  if (
    target.protocol !== 'http:' ||
    target.hostname !== '127.0.0.1' ||
    !target.port ||
    target.username ||
    target.password ||
    !['/', '/join'].includes(target.pathname)
  )
    throw Error(tr('Could not open this invitation.'));
  location.assign(target.href);
}
async function routeInvite(data, f) {
  if (f.dataset.replace) {
    $('.clear-code', f).click();
    return;
  }
  const code = cleanInvite(data.invite);
  const active = () => f.isConnected && cleanInvite(f.elements.invite.value) === code;
  const submit = $('.submit', f);
  const progress = (label) => {
    if (submit) submit.textContent = label;
  };
  progress(tr('Connecting…'));
  try {
    if (code.startsWith('corona://')) {
      if (S.nearby && code.startsWith(S.nearby + '#')) {
        await previewInvite(code.slice(S.nearby.length + 1));
        return;
      }
      if (!canBridge()) {
        throw Error(tr('Paste this invitation in a local Corona client.'));
      }
      return await openRemote({ code }, active);
    }
    if (code.includes('://')) {
      let u;
      try {
        u = new URL(code);
      } catch {
        throw Error(incomplete);
      }
      if (
        u.username ||
        u.password ||
        !['http:', 'https:'].includes(u.protocol) ||
        u.pathname !== '/join' ||
        !invitePath.test(u.hash.slice(1))
      )
        throw Error(incomplete);
      if (loopback(u.hostname)) {
        if (u.origin !== location.origin || S.info.needsSetup) throw Error(originalLinkError);
        try {
          await previewInvite(u.hash.slice(1));
          return;
        } catch (e) {
          if (e.code === 404) throw Error(originalLinkError, { cause: e });
          throw e;
        }
      }
      if (u.origin !== location.origin) {
        if (u.protocol !== 'https:') throw Error(tr('Ask for a secure invitation.'));
        location.assign(u.href);
        return;
      }
      return await previewInvite(u.hash.slice(1));
    }
    if (!invitePath.test(code)) throw Error(incomplete);
    if (S.info.needsSetup) throw Error(noAddress);
    try {
      await previewInvite(code);
    } catch (err) {
      if (err.code === 404 && here() && !S.info.localGuest) throw Error(noAddress, { cause: err });
      throw err;
    }
  } catch (e) {
    if (!active()) return;
    const replace =
      [incomplete, originalLinkError, noAddress].includes(e.message) ||
      /incomplete|new invite|no address|expired/i.test(e.message);
    if (replace) f.dataset.replace = '1';
    progress(replace ? tr('Change invite') : tr('Try again'));
    throw e;
  }
}
function join() {
  const ui = entry(
    tr('Join a space'),
    `<form data-form="preview" class="join-form">
  <div class="invite-field">
  <span class="invite-symbol">${icon('link', 20)}</span>
  <input aria-label="${tr('Invitation')}" placeholder="${tr('Invitation link')}" autocomplete="off" spellcheck="false" autocapitalize="off" name="invite" maxlength="8192" required>
  <span class="short-invite" hidden></span>
  <button type="button" class="paste-code">${tr('Paste')}</button>
  <button type="button" class="clear-code" aria-label="${tr('Clear invitation')}" hidden>${icon('close', 17)}</button>
  </div>
  <div class="feedback" role="alert"></div>
  <button class="btn primary submit" disabled>${tr('Continue')} ${icon('arrow', 18)}</button>
 </form><div class="recents"></div>`,
    'join-entry'
  );
  const formNode = $('form.join-form', ui),
    input = formNode.elements.invite;
  const caption = $('.short-invite', ui),
    paste = $('.paste-code', ui),
    clear = $('.clear-code', ui),
    submit = $('.submit', formNode);
  const ready = (event) => {
    delete formNode.dataset.replace;
    const str = cleanInvite(input.value);
    const nearby = str.startsWith('corona://');
    const hide =
      !event || event.inputType === 'insertFromPaste' || event.data?.length > 8
        ? str.length >= 28 || nearby
        : invitePath.test(str) ||
          /#[-_a-zA-Z0-9]{32}$/.test(str) ||
          (str.startsWith('corona://join/') && str.length === 102);
    input.hidden = hide;
    input.required = !hide;
    caption.hidden = !hide;
    caption.textContent = nearby
      ? tr('Wi-Fi invitation')
      : str.includes('://')
        ? tr('Invitation link')
        : tr('Invitation code');
    if (hide && /^https:\/\//.test(str)) {
      try {
        caption.textContent = new URL(str).hostname;
      } catch {}
    }
    paste.hidden = !!str;
    clear.hidden = !str;
    $('.feedback', formNode).textContent = '';
    submit.disabled = !str;
    submit.innerHTML = tr('Continue') + ' ' + icon('arrow', 18);
    if (hide) submit.focus({ preventScroll: true });
  };
  input.oninput = ready;
  clear.onclick = () => {
    input.value = '';
    ready();
    input.focus();
  };
  paste.onclick = async () => {
    try {
      input.value = await navigator.clipboard.readText();
      ready();
    } catch {
      input.focus();
      $('.feedback', formNode).textContent = /Mac/.test(navigator.platform)
        ? tr('Press ⌘V to paste.')
        : tr('Paste into the field.');
    }
  };
  input.addEventListener('paste', (event) => {
    if (!event.clipboardData) return;
    const content = event.clipboardData.getData('text/plain');
    if (!content) return;
    event.preventDefault();
    input.value = cleanInvite(content).slice(0, 8192);
    ready();
  });
  if (canBridge() && !S.info.localGuest) displayRecent($('.recents', ui));
  formNode.receiveCode = (text) => {
    input.value = cleanInvite(text).slice(0, 8192);
    ready();
  };
}
// Respond only to an explicit paste, and never during normal text editing.
// The user still chooses Continue before a connection is made.
document.addEventListener('paste', (event) => {
  if (event.defaultPrevented || !event.clipboardData || liveWindow?.open) return;
  const field = event.target;
  if (field instanceof Element && field.closest('input,textarea,[contenteditable=true]')) return;
  if (modal.open && !$('.join-form', modal)) return;
  if (!$('.join-form') && !$('.landing:not(.auth-page)') && S.app !== 'spaces') return;
  const code = cleanInvite(event.clipboardData.getData('text/plain').slice(0, 8192));
  if (!code.startsWith('corona://') && !/^https?:\/\/[^/]+\/join#[-_A-Za-z0-9]{32}$/.test(code)) return;
  event.preventDefault();
  if (!$('.join-form')) join();
  $('.join-form')?.receiveCode?.(code);
});
async function displayRecent(root) {
  try {
    const { recent } = await localAPI('recents');
    if (!root?.isConnected || !recent.length) return;
    root.innerHTML = `<h3>${tr('Recent spaces')}</h3>`;
    for (const item of recent) {
      const row = document.createElement('div');
      row.innerHTML = `<button type="button" class="recent-open">${icon('computer', 20)}<span>${esc(item.name)}</span>${icon('right', 16)}</button><button type="button" class="recent-forget" aria-label="Forget connection for ${esc(item.name)}">${icon('close', 16)}</button>`;
      row.querySelector('.recent-open').onclick = async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await openRemote({ id: item.id }, () => root.isConnected);
        } catch (err) {
          $('.feedback', root.parentElement).textContent = err.message;
          btn.disabled = false;
        }
      };
      row.querySelector('.recent-forget').onclick = async () => {
        try {
          await localAPI('forget', { id: item.id });
        } catch (error) {
          $('.feedback', root.parentElement).textContent = error.message;
          return;
        }
        row.remove();
        if (!root.querySelector('div')) root.replaceChildren();
      };
      root.append(row);
    }
  } catch {}
}
function pairingCard(image, description = '') {
  return `<img class="qr" src="${esc(image)}" alt="${tr('Scan in the Corona app')}">${description ? '<p>' + esc(description) + '</p>' : ''}`;
}
async function showPair() {
  const { image, code } = await api('/pair');
  show(
    tr('Connect a device'),
    pairingCard(image, tr('Scan with Corona on the same Wi-Fi.')) +
      button('copy-pair', tr('Copy connection'), 'copy', 'secondary'),
    'entry-dialog device-sheet'
  );
  S.nearby = code;
}
function choicePicker(choices) {
  if (!choices || choices.length < 2) return '';
  return `<label class="field"><span>${tr('Network')}</span><select id="wifi-choice">${choices.map((c) => `<option value="${esc(c.ip)}">${esc(c.label)} · ${esc(c.ip)}</option>`).join('')}</select></label>`;
}
function networkButton() {
  return S.nearby || S.info.wifi
    ? button('wifi-settings', tr('Local network on'), 'wifi', 'secondary lan-on')
    : button('start-lan', tr('Start local network'), 'wifi', 'secondary lan-off');
}
function redrawNetwork() {
  const control = $('#lan-control');
  if (control) control.innerHTML = networkButton();
}
async function startLocalNetwork() {
  if (!S.info.localDesktop || S.user?.id !== 1) return;
  const id = S.sid;
  try {
    const network = await localAPI('sharing', { action: 'start' });
    S.info.wifi = !!network.active;
    await loadIdentity();
    redrawNetwork();
    if (S.sid === id && isOwner() && !S.space?.peer && !modal.open) await invite();
    else notify(tr('Local network on'));
  } catch (error) {
    show(
      tr('Local network'),
      `<div class="delivery"><p role="alert">${esc(error.message)}</p>${button('wifi-settings', tr('Check Wi-Fi'), 'wifi', 'primary')}</div>`,
      'entry-dialog'
    );
  }
}
function shareSettings() {
  show(
    tr('Local network'),
    `<div class="delivery" role="status">${tr('Checking Wi-Fi…')}</div>`,
    'entry-dialog share-settings'
  );
  const view = $('.delivery', modal);
  localAPI('sharing', { action: 'status' })
    .then((data) => {
      if (!view.isConnected) return;
      view.innerHTML = data.active
        ? `<p>${tr('Local network on ·')} ${esc(data.active)}</p>${data.fixed ? '' : button('wifi-stop', tr('Stop local network'), 'close', 'secondary')}`
        : `<p>${tr('Only this computer can connect.')}</p>${choicePicker(data.choices)}${button('wifi-enable', tr('Start local network'), 'wifi', 'primary')}`;
    })
    .catch((err) => {
      view.textContent = err.message;
    });
}
async function setSharing(on, inviting = false) {
  const target = $('.delivery', modal);
  const ip = $('#wifi-choice', target)?.value || '';
  try {
    const reply = await localAPI('sharing', { action: on ? 'start' : 'stop', ip });
    S.info.wifi = !!reply.active;
    await loadIdentity();
    redrawNetwork();
    if (!target.isConnected) return;
    if (inviting) await invite();
    else shareSettings();
  } catch (e) {
    if (!target.isConnected) return;
    target.innerHTML = `<p role="alert">${esc(e.message)}</p>${button(inviting ? 'invite' : 'wifi-settings', tr('Try again'), 'retry', 'secondary')}`;
  }
}

// Compare the URL the phone will open with the one the browser copies.
// URL parsing handles host case, IDNs, IPv6 and a redundant HTTPS port.
function matchingInviteQR(result, link) {
  if (!result.qrOrigin || !result.image) return false;
  try {
    const encoded = new URL(result.qrOrigin + '/join#' + result.invite);
    return encoded.protocol === 'https:' && encoded.href === link;
  } catch {
    // A bad QR origin must not prevent sharing a valid text link.
    return false;
  }
}

function invitationLinks(result, origin, tunnel) {
  if (origin) {
    const link = new URL('/join#' + result.invite, origin).href;
    const phoneLink = !tunnel && matchingInviteQR(result, link) ? link : '';
    return { link, phoneLink };
  }
  // Older LAN hosts supply the pairing prefix separately from the ticket.
  const fallback = result.image && S.nearby ? S.nearby + '#' + result.invite : '';
  const nearby = result.nearby || fallback;
  const link = result.mac || nearby;
  if (!link.startsWith('corona://')) throw Error(tr('Wi-Fi sharing stopped. Reopen Invite.'));
  return { link, phoneLink: result.image ? nearby : '' };
}

function invitationText({ local, tunnel, phone }) {
  if (phone) {
    return {
      title: local ? tr('Scan in Corona') : tr('Scan to join'),
      hint: local ? tr('Use the same Wi-Fi.') : tr('Scan with Corona or your phone camera. One use only.'),
      swap: tr('Show link'),
    };
  }
  return {
    title: local ? tr('Another computer on this Wi-Fi') : tr('Share an invite link'),
    hint: tunnel
      ? tr('Open this link through the same SSH tunnel. The new member can read group history.')
      : tr('One use · Shares group history'),
    swap: local ? tr('Invite a phone') : tr('Show QR code'),
  };
}

async function invite() {
  const sid = S.sid;
  show(
    tr('Invite to') + ' ' + S.space.name,
    `<div class="delivery"><div class="invite-state" role="status">${tr('Preparing invitation…')}</div></div>`,
    'entry-dialog delivery-dialog',
    'data/invite'
  );
  const view = $('.delivery', modal);
  const alive = () => view.isConnected && S.sid === sid;
  const tunnel = S.info.privateTunnel && loopback(location.hostname);
  const origin = tunnel ? location.origin : shareOrigin();
  const local = !origin;
  try {
    if (S.info.demo) {
      view.innerHTML = `<p>${tr('Invites work in your own space.')}</p>${button('close', tr('Got it'), 'check', 'primary')}`;
      return;
    }
    if (local && S.info.localDesktop && here()) {
      if (S.user.id === 1) {
        const env = await localAPI('sharing', { action: 'status' });
        if (!alive()) return;
        if (!env.active) {
          if (!env.choices.length) {
            view.innerHTML = `<div class="share-art">${icon('wifi', 36)}</div><p>${tr('Join a Wi-Fi network to invite someone.')}</p>${button('invite', tr('Check again'), 'retry', 'primary')}`;
            return;
          }
          view.innerHTML = `<div class="share-art">${icon('wifi', 36)}</div>
          <p>${tr('Let people join on this Wi-Fi by invitation.')}</p>
          ${choicePicker(env.choices)}
          ${button('wifi-invite', tr('Start local network'), 'wifi', 'primary')}`;
          return;
        }
      } else if (!S.nearby) {
        view.innerHTML = `<p>${tr('Ask the host to turn on Wi-Fi sharing.')}</p>`;
        return;
      }
    }
    if (local && !S.info.localDesktop && !S.info.localGuest && !S.nearby) {
      view.innerHTML = `<p>${tr('Use the local Corona app or a reachable HTTPS address to invite others.')}</p>`;
      return;
    }
    const result = await post(base() + '/invites');
    if (!alive()) return;
    const { link, phoneLink } = invitationLinks(result, origin, tunnel);
    const previousMembers = new Set(S.members.map((m) => m.id));
    let verifying = false;
    view.checkAcceptance = async () => {
      if (verifying || !alive()) return;
      const member = S.members.find((m) => !previousMembers.has(m.id));
      if (!member) return;
      verifying = true;
      try {
        await post('/preview', { invite: result.invite });
      } catch (error) {
        if (!alive() || error.code !== 404) return;
        view.checkAcceptance = null;
        view.innerHTML = `<div class="share-art accepted">${icon('check', 36)}</div>
          <strong role="status">${esc(member.name)} ${tr('joined')}</strong>
          <div class="compact-buttons">${button('room', tr('Open chat'), 'chat', 'primary', S.rooms[0]?.id || 0)}
          ${button('invite', tr('Invite someone else'), '', 'bare')}</div>`;
      } finally {
        verifying = false;
      }
    };
    const render = (phone = false) => {
      const target = phone ? phoneLink : link;
      const { title, hint, swap: swapLabel } = invitationText({ local, tunnel, phone });
      view.innerHTML = `
       ${phone ? pairingCard(result.image) : `<div class="share-art">${icon(local ? 'computer' : 'link', 35)}</div>`}
       <strong>${title}</strong>
       <p>${hint}</p>
       <div class="invite-commands">
        <button type="button" class="btn primary copy-invitation">${icon('copy', 18)}${tr('Copy invite')}</button>
        ${!phone && local ? `<button type="button" class="save-invite" title="${tr('Save invite file')}" aria-label="${tr('Save invite file')}">${icon('download', 20)}</button>` : ''}
       </div>
       ${phoneLink ? `<button type="button" class="target-swap">${icon(phone ? 'link' : 'qr', 18)}${swapLabel}</button>` : ''}`;
      const copyBtn = $('.copy-invitation', view);
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(target);
          copiedAt(copyBtn);
        } catch {
          const field = document.createElement('input');
          field.value = target;
          field.readOnly = true;
          field.setAttribute('aria-label', tr('Select and copy the invitation'));
          copyBtn.replaceWith(field);
          field.focus();
          field.select();
        }
      };
      const save = $('.save-invite', view);
      if (save)
        save.onclick = () => {
          const url = URL.createObjectURL(new Blob([link + '\n'], { type: 'application/octet-stream' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = 'Invitation.corona';
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        };
      const swap = $('.target-swap', view);
      if (swap) swap.onclick = () => render(!phone);
    };
    render();
  } catch (err) {
    if (alive())
      view.innerHTML = `<p role="alert">${esc(err.message)}</p>${button('invite', tr('Try again'), 'retry', 'secondary')}`;
  }
}
