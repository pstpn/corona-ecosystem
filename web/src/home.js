'use strict';
let orbit;
let disconnectSound = () => {};
function mountRing(options = {}) {
  orbit?.destroy();
  orbit = null;
  const host = $('.orbit');
  if (!host) return;
  orbit = sculpture(host, options);
  disconnectSound();
  disconnectSound = ringSound($('.ambience', root), host, (en, ru) => (lang === 'ru' ? ru : en));
}
function mainCTA() {
  if (S.user) return button('open', tr('Open my spaces'), 'arrow', 'primary');
  if (S.info.demo) return button('demo', tr('Explore the demo'), 'arrow', 'primary');
  if (S.info.needsSetup) return button('setup', tr('Create a space'), 'arrow', 'primary');
  return button('login', tr('Sign in'), 'arrow', 'primary');
}
function landing() {
  document.documentElement.dataset.app = 'home';
  document.title = 'Corona · ' + tr('Your group, together');
  root.innerHTML = `<main class="landing welcome">
    <div class="orbit" aria-hidden="true"></div>
    <header class="frontbar">${brand()}
      <nav>${languageButton()}${S.info.demo ? `<span class="demo-label">${tr('Local demo')}</span>` : ''}${tool('guide', tr('Help'), 'info')}</nav>
    </header>
    <div class="front-copy">
      <h1>${lang === 'ru' ? 'Свои люди<br>Своя группа' : 'Your people,<br>in one place'}</h1>
      <div class="inline">${mainCTA()}${S.info.demo ? '' : button('join', tr('Join with invite'), 'link', 'secondary')}</div>
    </div>
    <div class="front-apps">${Object.entries(products)
      .map(
        ([k, v]) =>
          `<button data-action="open-product" data-id="${k}"><span class="app-glyph">${icon(k, 30)}</span><span><b>${v}</b></span>${icon('external', 16)}</button>`
      )
      .join('')}</div>
    <button class="ambience" type="button" aria-pressed="false"></button>
  </main>`;
  mountRing({ scale: 0.68 });
  const hues = { spaces: 0, chat: -26, drive: -67, events: 128, calls: 16 };
  const hostColor = (angle) => {
    const ring = $('.orbit');
    ring?.style.setProperty('--shift', angle + 'deg');
    ring?.style.setProperty('--saturation', angle ? '2.8' : '1');
  };
  for (const entry of $$('.front-apps button')) {
    const preview = () => {
      hostColor(hues[entry.dataset.id]);
      document.dispatchEvent(new Event('corona-pulse'));
    };
    const reset = () => hostColor(0);
    entry.onmouseenter = entry.onfocus = preview;
    entry.onmouseleave = entry.onblur = reset;
  }
}
function guide() {
  show(
    'Corona',
    `<div class="guide quick-help">
 <h3>${tr('Invite a friend')}</h3><p>${tr('Choose Invite in Spaces and send the link privately.')}</p>
 <h3>${tr('Have an invite?')}</h3><p>${tr('Open a web link directly, or paste your invitation here.')}</p>
 <details><summary>${tr('Privacy')}</summary><p>${tr('New members see shared history. The host can access stored messages and files.')}</p></details>
 <a class="doc-link" href="/docs#${lang}/start" target="_blank" rel="noopener">${lang === 'ru' ? 'Руководство' : 'Open guide'} ${icon('external', 16)}</a>
 </div>${button('join', tr('Join a space'), 'link', 'primary')}`,
    'entry-dialog'
  );
}
const passField = (creating = false) =>
  field(tr('Password'), 'password', {
    type: 'password',
    max: 512,
    hint: creating ? tr('At least 10 characters') : '',
    auto: creating ? 'new-password' : 'current-password',
    extra: creating ? 'minlength="10"' : '',
  });
const handleField = () =>
  field(tr('Username'), 'handle', {
    max: 32,
    hint: 'alex.park',
    auto: 'username',
    extra:
      'autocapitalize="off" spellcheck="false" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{2,31}" title="3 to 32 letters, numbers, underscores, dots or hyphens"',
  });
const spaceCaption = (space) =>
  tag(space.color, space.name) + '<span>' + esc(space.name) + '</span>' + icon('down', 15);
function shell() {
  const sp = activeSpace();
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';
  return `<div class="workspace">
    <header class="top">${brand()}
      <nav class="tabs" aria-label="${tr('Products')}">${Object.entries(products)
        .map(
          ([key, title]) =>
            `<a href="/${key}" data-nav="${key}" ${S.app === key ? 'aria-current="page"' : ''}>${S.app === key ? '<i class="selection-cue" aria-hidden="true"></i>' : ''}${icon(key, 21)}<span>${title}</span>${key === 'chat' ? statusBadge(sp?.unread) : ''}</a>`
        )
        .join('')}</nav>
      <div class="top-actions">
        ${window.coronaDesktop ? tool('switch-server', tr('Switch server'), 'computer', '', 'switch-server') : ''}
        ${sp ? `<button class="lens-button" aria-keyshortcuts="Control+k Meta+k" aria-label="${tr('Search')} ${shortcut} · ${tr('Search this space')}" title="${tr('Search this space')}" data-action="lens">${icon('search', 18)}<span class="rail-text">${tr('Search')}</span><kbd>${shortcut}</kbd></button>` : ''}
        ${S.info.demo ? `<span class="demo-label">${tr('Demo')}</span>` : ''}
        ${sp ? `<button class="switch" data-action="switch" aria-haspopup="dialog" aria-keyshortcuts="Control+Shift+k Meta+Shift+k" title="${tr('Switch space')}">${spaceCaption(sp)}</button>` : button('switch', tr('Spaces'), 'spaces', 'bare')}
        ${helpLink(S.app, 'rail')}
        <button data-action="settings" class="user" title="${tr('Account settings')}">${avatar(S.user, 34)} <span class="rail-text trim">${esc(S.user.name)}</span><span class="account-purpose"> ${tr('Account settings')}</span>${icon('dots', 18)}</button>
      </div>
    </header>
    <div id="network" role="status" hidden></div><div id="callbar" hidden role="status"></div>
    <div id="navigation-status" hidden></div>
    <main id="panel" tabindex="-1"></main>
  </div>`;
}
function noSpace() {
  return blank(
    'spaces',
    tr('No spaces yet'),
    tr('Create a space or join one with an invitation.'),
    `<div class="inline">${button('new-space', tr('Create space'), 'plus', 'primary')}${button('join', tr('Join a space'))}</div>`
  );
}
function switchTo(id) {
  const space = S.spaces.find((space) => space.id === id);
  if (!space) {
    cancelNavigation();
    notify(tr('This space is no longer available.'));
    return;
  }
  if (id === S.sid && S.space) {
    cancelNavigation();
    closeModal();
    return;
  }
  return go(space.peer ? 'chat' : S.app, id);
}
function switcher(channelsFirst = false) {
  cancelNavigation();
  const current = S.sid;
  const previous = Number(saved.get('previous:' + S.user.id));
  const rank = (sp) => (sp.id === current ? 3 : sp.id === previous ? 2 : Number(!!sp.unread));
  show(
    tr('Switch space'),
    `
    <label class="space-filter">${icon('search', 18)}<input type="search" name="destination" aria-label="${tr('Find a channel, space or person')}" placeholder="${S.space?.peer ? tr('Space or person') : tr('Space, channel or person')}" autocomplete="off" /></label>
    <div id="switch-options"></div>
    <div class="switch-status" hidden></div>
    <div id="space-tools" hidden>
      <div class="picker" role="group" aria-label="${tr('More actions')}">
        ${S.space && !S.space.peer ? button('new-room', tr('Create channel'), 'hash', 'bare') : ''}
        ${S.space ? button('members', tr('Members'), 'people', 'bare') : ''}
        ${S.app === 'chat' && !S.space?.paused ? button('new-event', tr('Plan an event'), 'events', 'bare') : ''}
        ${S.space?.peer && S.app === 'chat' ? button('settings', tr('Account settings'), 'user', 'bare') : ''}
        ${button('new-space', tr('Create space'), 'plus', 'bare')}
        ${button('join', tr('Join a space'), 'link', 'bare')}
      </div>
    </div>`,
    'space-chooser'
  );
  const input = $('.space-filter input'),
    options = $('#switch-options');
  const menu = $('#space-tools');
  $('header [data-action=close]', modal).insertAdjacentHTML(
    'beforebegin',
    tool('space-more', tr('More actions'), 'dots')
  );
  const more = $('[data-action=space-more]', modal);
  more.setAttribute('aria-controls', menu.id);
  more.setAttribute('aria-expanded', 'false');
  more.onclick = () => {
    const opening = menu.hidden;
    if (opening && pendingNavigation) return;
    menu.hidden = !opening;
    more.setAttribute('aria-expanded', String(opening));
    options.inert = input.closest('label').inert = opening;
    (opening ? $('button', menu) : more).focus({ preventScroll: true });
  };
  menu.onclick = (event) => {
    if (event.target === menu) more.click();
  };
  function filter() {
    const spaces = [...S.spaces].sort((a, b) => rank(b) - rank(a));
    const q = input.value.trim().toLocaleLowerCase();
    const found = spaces.filter((sp) => sp.name.toLocaleLowerCase().includes(q));
    const channels =
      S.space && !S.space.peer
        ? S.rooms.filter((r) => r.name.toLocaleLowerCase().includes(q.replace(/^#/, '').trim()))
        : [];
    const matches = [false, true]
      .map((direct) => {
        const list = found.filter((sp) => !!sp.peer === direct);
        if (!list.length) return '';
        return `<h3>${direct ? tr('Direct messages') : tr('Spaces')}</h3><div class="picker${direct ? '' : ' space-row'}">${list
          .map((sp) => {
            const active = sp.id === current;
            return `<button data-action="switch-to" data-id="${sp.id}" title="${esc(sp.name)}" ${active ? 'aria-current="true"' : ''}>
          ${direct ? avatar({ id: sp.peer, name: sp.name }, 35) : ''}
          <span class="trim grow"><b class="trim">${esc(sp.name)}</b>${!active && sp.id === previous ? '<small>' + (direct ? tr('Previous conversation') : tr('Previous space')) + '</small>' : ''}</span>
          ${statusBadge(sp.unread)}${active ? icon('check') : ''}</button>`;
          })
          .join('')}</div>`;
      })
      .join('');
    const local = channels.length
      ? `<div class="channel-heading"><h3>${tr('Channels')} · ${esc(S.space.name)}</h3></div><div class="picker">${channels.map(channelLink).join('')}</div>`
      : '';
    const people =
      q && !S.space?.peer
        ? S.members.filter(
            (member) =>
              member.id !== S.user.id &&
              !spaces.some((sp) => sp.peer === member.id) &&
              [member.name, member.handle].some((value) =>
                value?.toLocaleLowerCase().includes(q.replace(/^@/, ''))
              )
          )
        : [];
    const contacts = people.length
      ? `<h3>${tr('Members')}</h3><div class="picker">${people
          .map(
            (member) =>
              `<button data-action="direct" data-id="${member.id}">${avatar(member, 35)}<span class="trim grow">${esc(member.name)}</span>${icon('chat', 18)}</button>`
          )
          .join('')}</div>`
      : '';
    options.innerHTML =
      (q.startsWith('#') || (!q && channelsFirst) ? local + matches : matches + local) + contacts ||
      '<p class="quiet">' + tr('No matches') + '</p>';
  }
  filter();
  const row = $('.space-row', options);
  if (row && sheetMotion.moves()) revealSpaces(row);
  // Fit the unfiltered list once. Keep the field under the finger when
  // search results shrink and reserve enough height for the overflow menu.
  const overhead = modal.offsetHeight - options.offsetHeight;
  const last = options.lastElementChild;
  const height = last ? last.offsetTop + last.offsetHeight : 0;
  modal.style.setProperty('--chooser-height', Math.max(374, overhead + height + 5) + 'px');
  input.oninput = () => {
    if (!pendingNavigation) $('.switch-status', modal).hidden = true;
    filter();
    options.scrollTop = 0;
  };
  // Watch events can add a channel, remove a membership or update unread
  // totals while the chooser is open. Leave its field and focus in place.
  options.refresh = () => {
    if (pendingNavigation || current !== S.sid || !modal.open || $('[aria-busy=true]', options)) return;
    const button = options.contains(document.activeElement) && document.activeElement;
    const top = options.scrollTop;
    const left = $('.space-row', options)?.scrollLeft || 0;
    filter();
    const strip = $('.space-row', options);
    if (strip) strip.scrollLeft = left;
    if (button) {
      const { action, id } = button.dataset;
      const replacement = $$('button', options).find(
        (row) => row.dataset.action === action && row.dataset.id === id
      );
      (replacement || input).focus({ preventScroll: true });
    }
    options.scrollTop = top;
  };
  const keys = (e) => {
    const strip = e.target.closest('.space-row');
    if (strip && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const buttons = $$('button:not(:disabled)', strip);
      const start = buttons.indexOf(e.target);
      const step = e.key === 'ArrowLeft' ? -1 : 1;
      const index =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? buttons.length - 1
            : (start + step + buttons.length) % buttons.length;
      buttons[index]?.focus();
      return;
    }
    const list = $$('.picker button:not(:disabled)', menu.hidden ? options : menu),
      i = list.indexOf(document.activeElement);
    if (e.key === 'Enter' && e.target === input) {
      e.preventDefault();
      list[0]?.click();
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = i + (e.key === 'ArrowDown' ? 1 : -1);
      (list[next] || (i === -1 ? list.at(-1) : menu.hidden ? input : more))?.focus();
    }
  };
  modal.addEventListener('keydown', keys);
  disposeDialog = () => {
    modal.removeEventListener('keydown', keys);
  };
}
function groupForm(edit = false) {
  const current = edit ? S.space : { color: S.spaces.length % 6 };
  const swatches = [tr('Pearl'), tr('Jade'), tr('Sky'), tr('Lilac'), tr('Rose'), tr('Sand')];
  show(
    edit ? tr('Space settings') : tr('Create a space'),
    form(
      edit ? 'edit-space' : 'new-space',
      field(tr('Name'), 'name', { max: 64, hint: tr('Northside friends'), value: current.name }) +
        area(tr('Description (optional)'), 'about', current.about) +
        `<fieldset><legend>${tr('Space color')}</legend><div class="colors">${swatches.map((name, i) => `<label class="tint-${i}" title="${name}"><input type="radio" name="color" value="${i}" aria-label="${name}" ${i === current.color ? 'checked' : ''}>${icon('check', 16)}</label>`).join('')}</div></fieldset>`,
      edit ? tr('Save changes') : tr('Create space')
    )
  );
}
function accountToggle(action, label, glyph, enabled) {
  return `<button type="button" class="account-toggle" data-action="${action}" role="switch" aria-checked="${enabled}">${icon(glyph, 18)}<span class="grow">${esc(label)}</span><i aria-hidden="true"></i></button>`;
}
function updateAccountToggles() {
  if (!modal.matches('.settings-dialog[open]')) return;
  $('[data-action=ring-sound]', modal)?.setAttribute('aria-checked', String(ringingOn()));
  $('[data-action=alerts]', modal)?.setAttribute('aria-checked', String(alertOn()));
  const hint = $('#alert-delivery', modal);
  if (hint) {
    hint.hidden = !alertOn();
    hint.textContent = alertDelivery();
  }
}
function settings() {
  const language = (code, label) =>
    `<button type="button" ${lang !== code ? 'data-action="language"' : ''} aria-pressed="${lang === code}" lang="${code}">${label}</button>`;
  show(
    tr('Account'),
    `<div class="account-id">${avatar(S.user, 54)}<div><b>${esc(S.user.name)}</b><small>@${esc(S.user.handle)}${here() ? '' : ' · ' + esc(location.host)}</small></div></div>
    <div class="picker account-profile">
      ${button('rename', tr('Edit display name'), 'edit', 'bare')}
      ${button('password', tr('Change password'), 'lock', 'bare')}
      <div class="account-language">${icon('globe', 18)}<span>${tr('Language')}</span>
        <div role="group" aria-label="${tr('Language')}">${language('ru', 'Русский')}${language('en', 'English')}</div>
      </div>
    </div>
    <div class="picker">
      ${accountToggle('ring-sound', tr('Incoming ringtone'), 'calls', ringingOn())}
      ${button('speech-settings', tr('Transcription'), 'transcript', 'bare')}
      ${canAlert() ? accountToggle('alerts', tr('Notifications'), 'bell', alertOn()) : ''}
      <small id="alert-delivery" role="status" ${alertOn() ? '' : 'hidden'}>${esc(alertDelivery())}</small>
    </div>
    <div class="picker">
      ${S.canViewUsage ? button('server-usage', tr('Server usage'), 'usage', 'bare') : ''}
      ${isOwner() && S.space ? button('integrations', tr('Integrations'), 'connect', 'bare') : ''}
      ${S.info.localDesktop && S.user.id === 1 ? button('wifi-settings', tr('Local network'), 'wifi', 'bare') : ''}
      ${S.nearby ? button('show-pair', tr('Connect another device'), 'globe', 'bare') : ''}
      <a class="current-help" href="/docs#${lang}/${S.app}" target="_blank" rel="noopener noreferrer">${icon('book', 18)} ${esc(tr('Help for {product}').replace('{product}', products[S.app]))}</a>
    </div>
    <div class="picker account-exit">
      ${button('logout', tr('Sign out'), 'logout', 'bare')}
    </div>
    <p class="muted">Corona ${esc(S.info.version)}${S.info.demo ? ' ' + tr('· Your demo data resets on server restart.') : ''}</p>`,
    'settings-dialog',
    'account'
  );
}
function manage() {
  if (S.space.peer) {
    const peer = person(S.space.peer);
    show(
      tr('Direct conversation'),
      `<div class="person">${avatar(peer)}<div><b>${esc(peer.name)}</b><small>@${esc(peer.handle)}</small></div></div>
    <p>${tr('Just you two. The host can access stored content.')}</p>
    <div class="picker">${button('pause-direct', S.space.pausedByMe ? tr('Resume conversation') : tr('Pause conversation'), S.space.pausedByMe ? 'play' : 'pause', 'bare')}
    <a href="${base()}/export" download>${icon('download', 18)} ${tr('Export conversation')}</a></div>`
    );
    return;
  }
  show(
    tr('Space members'),
    `<div class="people-list">${S.members.map((p) => `<div class="person">${avatar(p)}<div class="grow"><b>${esc(p.name)}</b><small>@${esc(p.handle)}${p.id === S.space.owner ? ' ' + tr('· Owner') : ''}</small></div>${p.id !== S.user.id ? tool('direct', tr('Message') + ' ' + p.name, 'chat', p.id) : ''}${isOwner() && p.id !== S.user.id ? tool('remove', tr('Remove member'), 'close', p.id) : ''}</div>`).join('')}</div>
    ${
      isOwner()
        ? `<div class="inline">${button('invite', tr('Invite someone'), 'invite', 'primary')}${button('edit-space', tr('Edit space'), 'edit')}</div>
    <div class="picker">${button('integrations', tr('Integrations'), 'connect', 'bare')}${button('revoke', tr('Revoke outstanding invitations'), 'link', 'bare')}<a href="${base()}/export" download>${icon('download', 18)} ${tr('Export space as ZIP')}</a></div>`
        : button('leave', tr('Leave space'), 'logout', 'danger')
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
        ${sp.peer ? `<p>${tr('Direct conversation')}</p>` : sp.about ? `<p>${esc(sp.about)}</p>` : ''}
        <div class="inline group-actions">
          <button type="button" class="btn primary resume-chat" data-action="room" data-id="${S.rid}">
            ${icon('chat', 18)}<span>${tr('Open chat')}</span>
            ${!sp.peer && room() ? `<b class="trim">#${esc(room().name)}</b>` : ''}
          </button>
          ${isOwner() ? button('invite', tr('Invite'), 'invite') : button('audio', tr('Call'), 'calls')}
          ${S.info.localDesktop && S.user.id === 1 ? '<div id="lan-control">' + networkButton() + '</div>' : ''}
        </div>
        <div class="roster"><button class="members" data-action="members">${stack(S.members)}${number(S.members.length, 'member')}${icon('right', 16)}</button></div>
      </div>
    </section>
    <div class="space-grid">
      <section>${rowTitle(sp.peer ? tr('Direct conversation') : tr('Channels'), sp.peer ? '' : tool('new-room', tr('Create channel'), 'plus'))}
        <div class="picker">${S.rooms.map((r) => channelLink(r)).join('')}</div>
      </section>
      <section>${rowTitle(tr('Coming up'), tool('new-event', tr('Plan an event'), 'plus'))}
        ${upcoming.length ? upcoming.map((event) => eventRow(event)).join('') : button('new-event', tr('Plan an event'), 'events', 'bare empty-row')}
      </section>
    </div>
    <section class="recent">${rowTitle(tr('Recent files'), '<div class="inline">' + tool('upload', tr('Share a file'), 'upload') + button('all-files', tr('Open Drive'), 'arrow', 'bare') + '</div>')}
      ${S.files.length ? `<div class="file-grid">${S.files.slice(0, 4).map(tile).join('')}</div>` : button('upload', tr('Share a file'), 'upload', 'bare empty-row')}
    </section>
    ${isOwner() ? '<div class="space-integrations">' + button('integrations', tr('Integrations'), 'connect', 'bare') + '</div>' : ''}
  </div>`;
}
function channelLink(r) {
  const selected = S.rid === r.id;
  return `<button data-action="room" data-id="${r.id}" class="channel ${selected ? 'selected' : ''}"${selected ? ' aria-current="true"' : ''}>${icon(S.space.peer ? 'lock' : 'hash', 19)}<span class="grow trim">${esc(S.space.peer ? S.space.name : r.name)}</span>${statusBadge(r.unread)}${selected ? icon('check', 17) : ''}</button>`;
}
