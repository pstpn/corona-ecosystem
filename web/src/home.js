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
  root.innerHTML = `<main class="landing welcome">
    <div class="orbit" aria-hidden="true"></div>
    <header class="frontbar">${brand()}
      <nav>${S.info.demo ? '<span class="demo-label">Local demo</span>' : ''}${tool('guide', 'Help', 'info')}</nav>
    </header>
    <div class="front-copy">
      <h1>A space of<br>your own.</h1>
      <div class="inline">${mainCTA()}${S.info.demo ? '' : button('join', 'Join with invite', 'link', 'secondary')}</div>
    </div>
    <div class="front-apps">${Object.entries(products)
      .map(
        ([k, v]) =>
          `<button data-action="learn" data-id="${k}"><span class="app-glyph">${icon(k, 30)}</span><span><b>${v}</b></span>${icon('external', 16)}</button>`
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
  spaces: ['Bring everyone in', 'Invite people to a private group.'],
  chat: ['Talk in channels', 'Start a conversation or send a direct message.'],
  drive: ['Find what people shared', 'Files shared in Chat appear here.'],
  calls: ['Call the room', 'Talk with up to six people.'],
  events: ['Make a plan', 'Make plans and see who’s coming.'],
};
function learn(k = 'spaces') {
  if (S.user) {
    go(k).catch(report);
    return;
  }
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
      ${button('guide', 'Help', 'info', 'bare')}`
  );
}
function guide() {
  show(
    'Corona',
    `<div class="guide quick-help">
 <h3>Invite a friend</h3><p>Open Spaces → Invite. Copy the invitation to their Mac.</p>
 <h3>Have an invite?</h3><p>Paste it here on the same Wi-Fi.</p>
 <details><summary>Privacy</summary><p>New members see shared history. The host can access stored messages and files.</p></details>
 </div>${button('join', 'Join a space', 'link', 'primary')}`,
    'entry-dialog'
  );
}
const passField = (creating = false) =>
  field('Password', 'password', {
    type: 'password',
    max: 512,
    hint: creating ? 'At least 10 characters' : '',
    auto: creating ? 'new-password' : 'current-password',
    extra: creating ? 'minlength="10"' : '',
  });
const handleField = () =>
  field('Username', 'handle', {
    max: 32,
    hint: 'alex.park',
    auto: 'username',
    extra:
      'autocapitalize="off" spellcheck="false" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{2,31}" title="3 to 32 letters, numbers, underscores, dots or hyphens"',
  });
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
    `<div class="account-id">${avatar(S.user, 54)}<div><b>${esc(S.user.name)}</b><small>@${esc(S.user.handle)}${here() ? '' : ' · ' + esc(location.host)}</small></div></div>
    <div class="picker">
      ${button('rename', 'Edit display name', 'edit', 'bare')}
      ${button('password', 'Change password', 'lock', 'bare')}
      ${S.info.localDesktop && S.user.id === 1 ? button('wifi-settings', 'Local network', 'wifi', 'bare') : ''}
      ${canAlert() ? button('alerts', alertOn() ? 'Turn off alerts' : 'Turn on browser alerts', 'bell', 'bare') : ''}
      ${S.nearby ? button('show-pair', 'Connect another device', 'globe', 'bare') : ''}
      ${button('guide', 'Help', 'info', 'bare')}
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
    <p>Just you two. The host can access stored content.</p>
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
          ${isOwner() ? button('invite', 'Invite', 'invite', 'primary') : ''}
          ${S.info.localDesktop && S.user.id === 1 ? '<div id="lan-control">' + networkButton() + '</div>' : ''}
        </div>
      </div>
      ${tool('motion', 'Pause animation', 'pause', '', 'motion')}
    </section>
    <div class="space-grid">
      <section>${rowTitle(sp.peer ? 'Direct conversation' : 'Channels', sp.peer ? '' : tool('new-room', 'Create channel', 'plus'))}
        <div class="picker">${S.rooms.map((r) => channelLink(r)).join('')}</div>
      </section>
      <section>${rowTitle('Coming up', tool('new-event', 'Plan an event', 'plus'))}
        ${upcoming.length ? upcoming.map(eventRow).join('') : button('new-event', 'Plan an event', 'events', 'bare empty-row')}
      </section>
    </div>
    <section class="recent">${rowTitle('Recent files', button('all-files', 'Open Drive', 'arrow', 'bare'))}
      ${S.files.length ? `<div class="file-grid">${S.files.slice(0, 4).map(tile).join('')}</div>` : button('upload', 'Share a file', 'upload', 'bare empty-row')}
    </section>
  </div>`;
}
function channelLink(r) {
  return `<button data-action="room" data-id="${r.id}" class="channel ${S.rid === r.id && S.app === 'chat' ? 'selected' : ''}">${icon(S.space.peer ? 'lock' : 'hash', 19)}<span class="grow trim">${esc(S.space.peer ? S.space.name : r.name)}</span>${statusBadge(r.unread)}${S.app === 'chat' ? '' : icon('right', 17)}</button>`;
}
