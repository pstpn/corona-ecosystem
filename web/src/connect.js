'use strict';
const services = {
  calendar: {
    label: tr('Calendar'),
    icon: 'events',
    action: 'feed-add',
    hint: tr('Subscribe in Apple Calendar, Google Calendar or Outlook.'),
  },
  github: {
    label: 'GitHub',
    icon: 'link',
    action: 'github-add',
    hint: tr('Send repository updates to one channel.'),
  },
  mcp: {
    label: 'MCP',
    icon: 'connect',
    action: 'mcp-add',
    hint: tr('Give a local tool read-only access to this space.'),
  },
};
async function connectionsPanel() {
  if (!isOwner() || S.space?.peer) return;
  const sid = S.sid;
  show(
    tr('Integrations'),
    `<div id="grant-list" role="status">${tr('Loading…')}</div>`,
    'connections',
    'connect'
  );
  const view = $('#grant-list', modal);
  try {
    const { integrations } = await api(base() + '/integrations');
    if (!view.isConnected || sid !== S.sid) return;
    view.innerHTML = `<div class="picker">${Object.entries(services)
      .map(
        ([k, a]) =>
          `<button type="button" class="provider" data-provider="${k}" data-action="${a.action}"><span class="provider-mark">${icon(a.icon, 21)}</span><span class="grow"><b>${esc(tr(a.label))}</b><small>${esc(tr(a.hint))}</small></span>${icon('plus', 18)}</button>`
      )
      .join('')}</div>
    ${integrations.length ? `<h3>${tr('Connected')}</h3>${integrations.map((item) => `<div class="grant"><span class="grow"><b>${esc(item.label)}</b><small>${tr(services[item.kind].label)} · ${tr('Expires')} ${day(item.expires)}</small></span>${tool('disconnect-link', tr('Revoke access'), 'trash', item.id)}</div>`).join('')}` : ''}`;
  } catch (e) {
    if (view.isConnected) view.textContent = tr(e.message);
  }
}
function grantForm(kind) {
  const service = services[kind];
  if (!isOwner() || !service) return;
  const remote = shareOrigin();
  if (!remote && kind === 'github') {
    show(
      service.label,
      `<p>${tr('GitHub needs a public HTTPS address. Open your hosted space to connect it.')}</p>${button('integrations', tr('Back'), 'left')}`
    );
    return;
  }
  const input =
    kind === 'github'
      ? field(tr('Repository'), 'label', {
          hint: 'owner/repository',
          max: 140,
          extra: 'spellcheck="false" autocapitalize="off"',
        }) +
        `<label class="field"><span>${tr('Channel')}</span><select name="room">${S.rooms.map((r) => `<option value="${r.id}" ${r.id === S.rid ? 'selected' : ''}>#${esc(r.name)}</option>`).join('')}</select></label>`
      : field(tr('Label'), 'label', {
          max: 64,
          hint: kind === 'mcp' ? 'MCP' : tr('Calendar'),
          optional: true,
        });
  const scope = {
    mcp: tr('One space, read only. The token expires in 90 days.'),
    calendar: tr('Anyone with this link can read the group calendar for one year.'),
    github: tr('Signed updates appear in the selected channel for one year.'),
  };
  show(
    tr(service.label),
    `<p>${tr(scope[kind])}${!remote ? ' ' + tr('This address works only on this device.') : ''}</p>` +
      form(
        'grant',
        input,
        kind === 'mcp'
          ? tr('Create token')
          : kind === 'github'
            ? tr('Create webhook')
            : tr('Create subscription'),
        `data-kind="${kind}" data-space="${S.sid}"`
      ),
    'connections'
  );
}
async function createGrant(data, node) {
  const kind = node.dataset.kind;
  if (!node.isConnected || Number(node.dataset.space) !== S.sid) return;
  const sid = S.sid;
  const item = await post(base() + '/integrations', {
    kind,
    label: data.label,
    room: Number(data.room || 0),
  });
  if (!node.isConnected || sid !== S.sid) return;
  const origin = shareOrigin() || location.origin;
  const rows =
    kind === 'github'
      ? [
          [tr('Payload URL'), origin + item.path],
          [tr('Secret'), item.secret],
        ]
      : kind === 'mcp'
        ? [
            ['CORONA_URL', origin],
            ['CORONA_MCP_TOKEN', item.token],
          ]
        : [[tr('Calendar URL'), origin + item.path]];
  const next = {
    calendar: tr('Paste the link into the subscription field in your calendar.'),
    github: tr('In GitHub, add a webhook with these values and application/json.'),
    mcp: tr('Set both variables for the process that runs corona mcp.'),
  };
  show(
    tr(services[kind].label),
    `<p>${tr(next[kind])}</p>
   <div class="credentials">${rows.map(([title], i) => `<button type="button" class="copy-secret" data-key="${i}">${icon('copy', 18)}<span>${esc(tr(title))}</span></button>`).join('')}</div>
   <p class="hint">${tr('Copy now. These values appear only once.')}</p>${button('integrations', tr('Done'), 'check', 'primary')}`,
    'connections'
  );
  for (const el of $$('.copy-secret', modal)) {
    el.onclick = async () => {
      const [label, value] = rows[Number(el.dataset.key)];
      try {
        await navigator.clipboard.writeText(value);
        copiedAt(el);
      } catch {
        const input = document.createElement('input');
        input.value = value;
        input.readOnly = true;
        input.setAttribute('aria-label', tr(label));
        el.replaceWith(input);
        input.focus();
        input.select();
      }
    };
  }
}
const connectionForms = { grant: createGrant };
const connectionActions = {
  integrations: connectionsPanel,
  'mcp-add': () => grantForm('mcp'),
  'github-add': () => grantForm('github'),
  'feed-add': () => grantForm('calendar'),
  'disconnect-link': (id) =>
    confirmAction(
      tr('Revoke access?'),
      tr('This connection will stop working.'),
      tr('Revoke'),
      'disconnect-confirm',
      id
    ),
  'disconnect-confirm': async (id) => {
    const sid = S.sid;
    await api(base() + '/integrations/' + id, 'DELETE');
    if (S.sid === sid && modal.open) await connectionsPanel();
  },
};
