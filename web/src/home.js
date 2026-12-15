'use strict';
let orbit;
function mountRing(options = {}) {
  orbit?.destroy();
  orbit = null;
  const host = $('.orbit');
  if (!host) return;
  orbit = sculpture(host, options);
  if (saved.get('pause') === '1') orbit.pause(true);
  updatePause();
}
function updatePause() {
  const el = $('[data-action="motion"]');
  if (el && orbit) {
    el.title = orbit.paused ? 'Play animation' : 'Pause animation';
    el.setAttribute('aria-label', el.title);
    el.innerHTML = icon(orbit.paused ? 'play' : 'pause', 18);
  }
}
function mainCTA() {
  if (S.user) return button('open', 'Open my spaces', 'arrow', 'primary');
  if (S.info.demo) return button('demo', 'Explore the demo', 'arrow', 'primary');
  if (S.info.needsSetup) return button('setup', 'Create a space', 'arrow', 'primary');
  return button('login', 'Sign in', 'arrow', 'primary');
}
function landing() {
  document.documentElement.dataset.app = 'home';
  document.title = 'Corona · Your group, together';
  root.innerHTML = `<main class="landing">
    <div class="orbit" aria-hidden="true"></div>
    <header class="frontbar">${brand()}
      <nav>${button('guide', 'How it works', '', 'bare')}${S.info.demo ? '<span class="demo-label">Local demo</span>' : S.user ? button('open', 'Open Corona', 'external') : button('join', 'Join a space', 'plus')}</nav>
    </header>
    <div class="front-copy">
      <h1>A space of<br>your own.</h1>
      <p>Messages, calls, files and events.<br>All on a server you control.</p>
      <div class="inline">${mainCTA()}${S.info.demo ? '' : button('guide', 'Explore Corona', '', 'bare')}</div>
    </div>
    <div class="front-apps">${Object.entries(products)
      .map(
        ([k, v]) =>
          `<button data-action="learn" data-id="${k}"><span class="app-glyph">${icon(k, 30)}</span><span><b>${v}</b><small>${describe[k]}</small></span>${icon('external', 16)}</button>`
      )
      .join('')}</div>
    ${tool('motion', 'Pause animation', 'pause', '', 'motion')}
  </main>`;
  mountRing({ scale: 0.72 });
  const hues = { spaces: 0, chat: 181, drive: 120, events: 307, calls: 243 };
  for (const entry of $$('.front-apps button')) {
    const preview = () => $('.orbit')?.style.setProperty('--shift', hues[entry.dataset.id] + 'deg');
    const reset = () => $('.orbit')?.style.removeProperty('--shift');
    entry.onmouseenter = entry.onfocus = preview;
    entry.onmouseleave = entry.onblur = reset;
  }
}
const explanations = {
  spaces: [
    'Bring everyone in',
    'Create a private group and share a single-use invitation. Switch groups without signing out. Each space keeps its own members, conversations, files and calendar.',
  ],
  chat: [
    'Talk in channels',
    'Keep the main conversation in general or start a channel for a specific topic. Share a file, reply to a message, or turn a suggestion into an event.',
  ],
  drive: [
    'Find what people shared',
    'When you attach a file in Chat, it lands in Drive. Browse photos and documents, preview a picture, or download the original file. Each file can be up to 64 MB.',
  ],
  calls: [
    'Call the room',
    'Join with audio or video, listen in, or share your screen from a desktop browser. Calls are for up to six people in a channel.',
  ],
  events: [
    'Make a plan',
    'Choose a time and place, announce it in Chat and see who can make it. Everyone can save a standard calendar file or download all events at once.',
  ],
};
function learn(k = 'spaces') {
  const [title, copy] = explanations[k];
  show(
    'Corona ' + products[k],
    `<nav class="selector">${Object.keys(products)
      .map(
        (a) =>
          `<button class="${a === k ? 'selected' : ''}" data-action="learn" data-id="${a}">${icon(a, 26)}${products[a]}</button>`
      )
      .join('')}</nav>
  <h3>${title}</h3><p>${copy}</p>${button('open-product', 'Open ' + products[k], 'arrow', 'primary', k)}${S.nearby ? button('show-pair', 'Connect another device', 'globe', 'bare') : ''}
      ${button('guide', 'Server guide', 'info', 'bare')}`
  );
}
function guide() {
  show(
    'How Corona works',
    `<div class="guide"><h3>One server for your group</h3>
    <p>Run Corona on your own computer. Open its address in a browser or enter the same address in the mobile app. The computer needs to be on and reachable for people to connect.</p>
    <h3>Joining someone else?</h3>
    <p>Open the invitation they sent you. Choose a handle and passphrase. You can use the same sign-in on every device connected to that server.</p>
    <h3>Where your data lives</h3>
    <p>Members can read the entire history of a space. The server operator can access stored content. Space owners can download an archive of conversations, files and events.</p>
    <h3>Keep a shortcut</h3><p>Open Spaces, Chat, Drive, Events or Calls and use your browser’s install or Add to Home Screen command if available.</p>
    ${S.info.demo ? '<p class="hint">This local sample group resets when you stop the demo. Use a separate server for real conversations.</p>' : ''}</div>
    ${mainCTA()}`
  );
}
const passField = (creating = false) =>
  field('Passphrase', 'password', {
    type: 'password',
    max: 512,
    hint: creating ? 'At least 10 characters' : '',
    auto: creating ? 'new-password' : 'current-password',
    extra: creating ? 'minlength="10"' : '',
  });
const handleField = () =>
  field('Handle', 'handle', {
    max: 32,
    hint: 'alex.park',
    auto: 'username',
    extra:
      'autocapitalize="off" spellcheck="false" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{2,31}" title="3 to 32 letters, numbers, underscores, dots or hyphens"',
  });
function account(mode, invite = '') {
  const setup = mode === 'setup',
    create = setup || mode === 'register';
  const ep = setup ? 'Start your space' : create ? 'Create your account' : 'Welcome back';
  const fields =
    (setup
      ? (S.info.setupCodeRequired ? field('Server setup code', 'setup') : '') +
        field('Space name', 'space', { max: 64, hint: 'Northside friends' })
      : '') +
    (create ? field('Your name', 'name', { max: 48, auto: 'name' }) : '') +
    handleField() +
    passField(create) +
    `<input type="hidden" name="invite" value="${esc(invite)}">`;
  show(
    ep,
    `${setup ? '<p>You’ll be the first member and owner. You can invite others after setup.</p>' : ''}
   ${form(create ? 'register' : 'login', fields, setup ? 'Create space' : create ? 'Join space' : invite ? 'Sign in and join' : 'Sign in')}
   ${!setup ? `<div class="auth-switch">${create ? button('invite-login', 'I already have an account', '', 'bare', invite) : invite ? button('invite-register', 'Create a new account', '', 'bare', invite) : button('join', 'I have an invitation', '', 'bare')}</div>` : ''}`
  );
}
async function previewInvite(invite) {
  const sp = await post('/preview', { invite });
  S.invite = invite;
  if (S.user && S.spaces.some((item) => item.id === sp.id)) {
    S.invite = '';
    go('spaces', sp.id);
    return;
  }
  show(
    'You’re invited',
    `<div class="invite-preview">${tag(sp.color, sp.name)}<h3>${esc(sp.name)}</h3><p>${esc(sp.about || 'Join the group to see its messages, files and calendar.')}</p></div>
    <div class="vertical">${S.user ? button('accept', 'Join as ' + S.user.name, 'arrow', 'primary') : button('invite-register', 'Create an account', 'arrow', 'primary', invite) + button('invite-login', 'Sign in to join', '', 'secondary', invite)}</div>`
  );
}
function join() {
  show(
    'Join a space',
    `<p>Paste a single-use link or code from a space owner.</p>${form('preview', field('Invitation', 'invite', { hint: 'Link or code', max: 2000 }), 'View invitation')}`
  );
}
function shell() {
  const sp = activeSpace();
  return `<div class="workspace">
    <header class="top">${brand()}
      <nav class="tabs" aria-label="Products">${Object.entries(products)
        .map(
          ([key, title]) =>
            `<a href="/${key}" data-nav="${key}" ${S.app === key ? 'aria-current="page"' : ''}>${icon(key, 20)}<span>${title}</span>${key === 'chat' ? statusBadge(sp?.unread) : ''}</a>`
        )
        .join('')}</nav>
      <div class="top-actions">
        ${sp ? `<button class="lens-button" aria-label="Search this space" title="Search this space" data-action="lens">${icon('search', 17)}<kbd>${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd></button>` : ''}
        ${S.info.demo ? '<span class="demo-label">Demo</span>' : ''}
        ${sp ? `<button class="switch" data-action="switch">${tag(sp.color, sp.name)}<span>${esc(sp.name)}</span>${icon('down', 15)}</button>` : button('switch', 'Spaces', 'spaces', 'bare')}
        <button data-action="settings" class="user" aria-label="Account settings">${avatar(S.user, 38)}</button>
      </div>
    </header>
    <div id="network" role="status" hidden></div><div id="callbar" hidden role="status"></div>
    <main id="panel" tabindex="-1"></main>
  </div>`;
}
function noSpace() {
  return blank(
    'spaces',
    'No spaces yet',
    'Create a space or join one with an invitation.',
    `<div class="inline">${button('new-space', 'Create space', 'plus', 'primary')}${button('join', 'Join a space')}</div>`
  );
}
function switcher() {
  show(
    'Your spaces',
    `<div class="picker">${S.spaces.map((sp) => `<button data-action="switch-to" data-id="${sp.id}">${tag(sp.color, sp.name)}<span class="grow"><b>${esc(sp.name)}</b><small>${sp.peer ? 'Direct conversation' : number(sp.count, 'member')}</small></span>${statusBadge(sp.unread)}${sp.id === S.sid ? icon('check') : ''}</button>`).join('')}</div>
  <div class="inline">${button('new-space', 'Create space', 'plus', 'primary')}${button('join', 'Join a space', 'link')}</div>`
  );
}
function groupForm(edit = false) {
  const current = edit ? S.space : { color: S.spaces.length % 6 };
  const swatches = ['Apricot', 'Jade', 'Sky', 'Lilac', 'Rose', 'Sand'];
  show(
    edit ? 'Space settings' : 'Create a space',
    form(
      edit ? 'edit-space' : 'new-space',
      field('Name', 'name', { max: 64, hint: 'Northside friends', value: current.name }) +
        area('Description (optional)', 'about', current.about) +
        `<fieldset><legend>Space color</legend><div class="colors">${swatches.map((name, i) => `<label class="tint-${i}" title="${name}"><input type="radio" name="color" value="${i}" aria-label="${name}" ${i === current.color ? 'checked' : ''}>${icon('check', 16)}</label>`).join('')}</div></fieldset>`,
      edit ? 'Save changes' : 'Create space'
    )
  );
}
function settings() {
  show(
    'Account',
    `<div class="account-id">${avatar(S.user, 54)}<div><b>${esc(S.user.name)}</b><small>@${esc(S.user.handle)} · ${esc(location.host)}</small></div></div>
    <div class="picker">
      ${button('rename', 'Edit display name', 'edit', 'bare')}
      ${button('password', 'Change passphrase', 'lock', 'bare')}
      ${canAlert() ? button('alerts', alertOn() ? 'Turn off browser alerts' : 'Get alerts while Corona is open', 'bell', 'bare') : ''}
      ${S.nearby ? button('show-pair', 'Connect another device', 'globe', 'bare') : ''}
      ${button('guide', 'Server guide', 'info', 'bare')}
      ${button('logout', 'Sign out', 'logout', 'bare')}
    </div>
    <p class="muted">Corona ${esc(S.info.version)}${S.info.demo ? ' · Your demo data resets on server restart.' : ''}</p>`
  );
}
function manage() {
  if (S.space.peer) {
    const peer = person(S.space.peer);
    show(
      'Direct conversation',
      `<div class="person">${avatar(peer)}<div><b>${esc(peer.name)}</b><small>@${esc(peer.handle)}</small></div></div>
    <p>Only the two of you are members. Files and events here are separate from the group. The server operator can access stored content.</p>
    <p>Either person can pause new messages and uploads. Your history stays available.</p>
    <div class="picker">${button('pause-direct', S.space.pausedByMe ? 'Resume conversation' : 'Pause conversation', S.space.pausedByMe ? 'play' : 'pause', 'bare')}
    <a href="${base()}/export" download>${icon('download', 18)} Export conversation</a></div>`
    );
    return;
  }
  show(
    'Space members',
    `<div class="people-list">${S.members.map((p) => `<div class="person">${avatar(p)}<div class="grow"><b>${esc(p.name)}</b><small>@${esc(p.handle)}${p.id === S.space.owner ? ' · Owner' : ''}</small></div>${p.id !== S.user.id ? tool('direct', 'Message ' + p.name, 'chat', p.id) : ''}${isOwner() && p.id !== S.user.id ? tool('remove', 'Remove member', 'close', p.id) : ''}</div>`).join('')}</div>
    ${
      isOwner()
        ? `<div class="inline">${button('invite', 'Invite someone', 'invite', 'primary')}${button('edit-space', 'Edit space', 'edit')}</div>
    <div class="picker">${button('revoke', 'Revoke outstanding invitations', 'link', 'bare')}<a href="${base()}/export" download>${icon('download', 18)} Export space as ZIP</a></div>`
        : button('leave', 'Leave space', 'logout', 'danger')
    }`
  );
}
function invite() {
  show(
    'Invite someone',
    `<p>Create a single-use invitation to <b>${esc(S.space.name)}</b>. New members can see the full history, including shared files.</p><p class="hint">${localInviteText()}</p>
   ${button('create-link', 'Create invitation link', 'link', 'primary')}`
  );
}
async function createLink() {
  const sid = S.sid;
  const { invite, image } = await post(base() + '/invites');
  if (sid !== S.sid || !modal.open) return;
  const link = location.origin + '/join#' + invite;
  S.outgoing = link;
  if (S.nearby && image) {
    show(
      'Share a Nearby invite',
      pairingCard(
        image,
        'On the same Wi-Fi, scan this on a phone or paste the Nearby invitation in Join on another Mac. It works once within seven days.'
      ) +
        '<div class="vertical">' +
        button('copy-nearby-invite', 'Copy Nearby invitation', 'copy', 'primary') +
        button('copy-code', 'Copy invitation code only', 'link', 'bare') +
        '</div>'
    );
    return;
  }
  show(
    'Invitation ready',
    `<p>Use this link once within seven days.</p><label class="field"><span>Invitation link</span><input readonly value="${esc(link)}" id="invite-link"></label>
   <div class="inline">${button('copy-link', 'Copy link', 'copy', 'primary')}${navigator.share ? button('share-link', 'Share', 'external') : ''}${button('copy-code', 'Copy code', '', 'bare')}</div>${S.nearby ? '<p class="hint">On your Wi-Fi, use the full code with Join on Mac or in the mobile app.</p>' + button('copy-nearby-invite', 'Copy Nearby invitation', 'globe') : ''}<p class="hint">${localInviteText()}</p>`
  );
  $('#invite-link')?.select();
}
function pairingCard(image, description) {
  return (
    '<p>' + esc(description) + '</p><img class="qr" src="' + esc(image) + '" alt="Nearby connection code">'
  );
}
async function showPair() {
  const { image } = await api('/pair');
  show(
    'Connect another device',
    pairingCard(
      image,
      'Scan this on a phone or paste the full code in Join on your Mac. Then sign in with your existing handle.'
    ) +
      '<div class="vertical">' +
      button('copy-pair', 'Copy pairing code', 'copy', 'primary') +
      '</div>'
  );
}
function spaceScreen() {
  const sp = S.space;
  const upcoming = S.events.filter((e) => e.end > Date.now()).slice(0, 2);
  return `<div class="page space-page">
    <section class="space-cover">
      <div class="orbit" aria-hidden="true"></div>
      <div class="space-info">
        <h1>${esc(sp.name)}</h1>
        ${sp.about ? `<p>${esc(sp.about)}</p>` : ''}
        <div class="inline">
          <button class="members" data-action="members">${stack(S.members)}${number(S.members.length, 'member')}</button>
          ${isOwner() ? button('invite', 'Invite', 'invite', 'quiet') : ''}
        </div>
      </div>
      ${tool('motion', 'Pause animation', 'pause', '', 'motion')}
    </section>
    <div class="space-grid">
      <section>${rowTitle(sp.peer ? 'Direct conversation' : 'Channels', sp.peer ? '' : tool('new-room', 'Create channel', 'plus'))}
        <div class="picker">${S.rooms.map((r) => channelLink(r)).join('')}</div>
      </section>
      <section>${rowTitle('Coming up', tool('new-event', 'Plan an event', 'plus'))}
        ${upcoming.length ? upcoming.map(eventRow).join('') : blank('events', 'No upcoming events', 'Pick a time to get together.', button('new-event', 'Plan an event'))}
      </section>
    </div>
    <section class="recent">${rowTitle('Recent files', button('all-files', 'Open Drive', 'arrow', 'bare'))}
      ${S.files.length ? `<div class="file-grid">${S.files.slice(0, 4).map(tile).join('')}</div>` : blank('drive', 'Share your first file', 'Everyone in this space will see it.', button('upload', 'Upload files', 'upload'))}
    </section>
    <div class="bottom-tools">${button('switch', 'Switch or add a space', 'spaces', 'bare')}${button('members', 'Manage members', 'people', 'bare')}</div>
  </div>`;
}
function channelLink(r) {
  return `<button data-action="room" data-id="${r.id}" class="channel ${S.rid === r.id && S.app === 'chat' ? 'selected' : ''}">${icon(S.space.peer ? 'lock' : 'hash', 19)}<span class="grow trim">${esc(S.space.peer ? S.space.name : r.name)}</span>${statusBadge(r.unread)}${S.app === 'chat' ? '' : icon('right', 17)}</button>`;
}
