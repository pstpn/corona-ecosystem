'use strict';
function fileArt(f) {
  if (isPicture(f)) return `<img src="${fileURL(f.id, true)}" alt="" loading="lazy">`;
  if (isVoiceFile(f)) return `<span class="audio-art">${icon('waveform', 42)}</span>`;
  const ext = f.name.includes('.') ? f.name.split('.').at(-1).slice(0, 6).toUpperCase() : 'FILE';
  return `<span class="document">${icon('file', 28)}${esc(ext)}</span>`;
}
function fileRow(f) {
  return `<button data-action="file" data-id="${f.id}" class="file-row"><span class="thumb">${fileArt(f)}</span>
 <span class="grow trim"><b class="trim">${esc(f.name)}</b><small>${bytes(f.size)} · ${shortDate(f.created)}</small></span>${icon('right', 16)}</button>`;
}
function tile(f) {
  return `<button data-action="file" data-id="${f.id}" class="file-tile"><span class="file-art">${fileArt(f)}</span>
 <span class="file-summary">${icon(isPicture(f) ? 'photo' : 'file', 19)}<span class="grow trim"><b class="trim">${esc(f.name)}</b><small>${bytes(f.size)} · ${esc(person(f.user).name)}</small></span>${icon('dots', 17)}</span></button>`;
}
function fileDetail(id, origin, resume) {
  const f = S.files.find((item) => item.id === id);
  if (!f) {
    closeModal();
    notify(tr('File no longer available'));
    return;
  }
  if (isPicture(f)) return showPhoto(f, origin);
  if (isVoiceFile(f)) return recordingDetail(f);
  const video = attachmentVideoType(f);
  const media = video ? videoRow(f) : `<div class="file-art">${fileArt(f)}</div>`;
  show(
    f.name,
    `${media}<p>${esc(person(f.user).name)} · ${day(f.created)} · ${bytes(f.size)}</p>
 <div class="inline"><a class="btn primary" download="${esc(f.name)}" href="${fileURL(id)}">${icon('download', 18)} ${tr('Download')}</a>
 ${button('file-link', tr('Copy link'), 'link', 'secondary', id)}${allows(f) ? tool('delete-file', tr('Delete file'), 'trash', id, 'red') : ''}</div>`,
    video ? 'media-dialog video-dialog' : 'media-dialog'
  );
  if (video)
    disposeDialog = mountAttachmentVideo($('.video-note', modal), f, {
      resume,
      reopen: (state) => fileDetail(id, origin, state),
    }).release;
}
function driveScreen() {
  return `<div class="page collection">
   <div class="page-title"><div><h1>${tr('Drive')}</h1><p class="muted" id="file-count"></p></div>${button('upload', tr('Upload files'), 'upload', 'primary')}</div>
   <div class="drive-filters pearl-segments" role="group" aria-label="${tr('Files')}">
     ${[
       ['all', tr('All')],
       ['photos', tr('Photos')],
       ['videos', tr('Videos')],
     ]
       .map(
         ([key, title]) =>
           `<button type="button" data-action="file-filter" data-filter="${key}" aria-pressed="${S.fileKind === key}">${title}</button>`
       )
       .join('')}
   </div>
   <div class="library-tools">
     <label class="find">${icon('search', 18)}<input type="search" placeholder="${tr('Find a file')}" aria-label="${tr('Find a file')}" id="file-search" value="${esc(S.filter)}"></label>
     <div class="inline">
     <label class="sort-control"><select id="sort" aria-label="${tr('Sort files')}">${[
       ['latest', tr('Newest first')],
       ['name', tr('Name')],
       ['size', tr('Largest first')],
     ]
       .map(([key, label]) => `<option value="${key}" ${S.order === key ? 'selected' : ''}>${label}</option>`)
       .join('')}</select><span aria-hidden="true"></span>${icon('down', 16)}${icon('sort', 18)}</label>
     ${tool('view-grid', tr('Grid view'), 'grid', '', 'view-button')}${tool('view-list', tr('List view'), 'list', '', 'view-button')}
     </div>
   </div>
   <div id="files"></div>
   <p class="hint drop-hint">${tr('Drop files anywhere in Drive to share. Up to 64 MB each.')}</p>
 </div>`;
}
function renderFiles() {
  const region = $('#files');
  if (!region) return;
  const search = S.filter.trim().toLocaleLowerCase();
  const sort = $('#sort');
  sort.title = tr('Sort files') + ' · ' + sort.selectedOptions[0].textContent;
  sort.nextElementSibling.textContent = { latest: tr('Date'), name: tr('Name'), size: tr('Size') }[S.order];
  sort.closest('.sort-control').classList.toggle('sorted', S.order !== 'latest');
  const list = S.files.filter(
    (f) =>
      (S.fileKind === 'all' ||
        (S.fileKind === 'photos'
          ? isPicture(f)
          : attachmentVideoType(f) || (f.mime.startsWith('video/') && !isVoiceFile(f)))) &&
      f.name.toLocaleLowerCase().includes(search)
  );
  if (S.order === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  if (S.order === 'size') list.sort((a, b) => b.size - a.size);
  $('#file-count').textContent =
    number(list.length, 'file') + ' · ' + bytes(list.reduce((n, f) => n + f.size, 0));
  for (const el of $$('[data-action=file-filter]'))
    el.setAttribute('aria-pressed', String(el.dataset.filter === S.fileKind));
  for (const el of $$('.view-button'))
    el.setAttribute('aria-pressed', el.dataset.action === 'view-' + S.view);
  replaceContent(
    region,
    list.length
      ? `<div class="file-${S.view}">${list.map(S.view === 'list' ? fileRow : tile).join('')}</div>`
      : search || S.fileKind !== 'all'
        ? blank(
            'search',
            search
              ? tr('No matching files')
              : S.fileKind === 'photos'
                ? tr('No photos yet')
                : tr('No videos yet'),
            '',
            button('reset-files', tr('Reset filters'), 'retry')
          )
        : blank(
            'drive',
            tr('Share a file'),
            tr('Your group will see it here and in the general channel.'),
            button('upload', tr('Choose files'), 'plus')
          )
  );
}
let uploading;
const uploadDestination = () =>
  S.user && S.space
    ? [S.user.id, S.sid, S.app === 'chat' ? S.rid : S.rooms[0]?.id, turn, navigationRevision].join('.')
    : '';
// A reply without text can be completed with an attachment. A separate
// text draft keeps its own parent even if a file is sent in the meantime.
function attachmentReply() {
  const form = $('.composer');
  if (S.app !== 'chat' || !form || form.elements.text.value || editingMessage(form)) return null;
  return S.reply;
}

function attachmentEndpoint(space, reply) {
  return space + (reply ? '/messages/' + reply.id : '') + '/files';
}

function finishAttachmentReply(reply) {
  if (reply && attachmentReply() === reply) setReply(null);
}

async function uploadFiles(list) {
  if (!list.length || !S.space || uploading || pendingNavigation || modal.open || liveWindow?.open) return;
  const sender = S.user.id,
    rid = S.app === 'chat' ? S.rid : S.rooms[0].id,
    channel = S.rooms.find((r) => r.id === rid)?.name;
  const quote = attachmentReply();
  if (quote?.state) return notify(tr('That reply is no longer available.'));
  const endpoint = attachmentEndpoint(base(), quote);
  const destination = uploadDestination();
  const current = trackView();
  const stillHere = () => current() && destination === uploadDestination();
  const controller = new AbortController();
  const { signal } = controller;
  uploading = controller;
  try {
    let complete = 0;
    const failures = [];
    for (const file of list) {
      try {
        if (file.size > S.info.maxUpload) throw Error(tr('More than 64 MB'));
        if (stillHere())
          notify(
            tr('Uploading') +
              ' ' +
              (complete + failures.length + 1) +
              (lang === 'ru' ? ' из ' : ' of ') +
              list.length +
              ' — ' +
              file.name
          );
        await api(endpoint + '?' + new URLSearchParams({ name: file.name, room: rid }), 'POST', file, {
          signal,
          headers: recordingHeaders(uploadRecordings.get(file)),
        });
        complete++;
        if (stillHere()) finishAttachmentReply(quote);
      } catch (e) {
        if (signal.aborted) return;
        failures.push(file.name + ' — ' + e.message);
      }
      if (sender !== S.user?.id || signal.aborted) return;
    }
    // Only the initiating view may display file names. A watch update can
    // update a different tab, but it should not scroll a different room.
    if (stillHere() && complete) await refreshSpace();
    if (signal.aborted || sender !== S.user?.id) return;
    if (!stillHere()) {
      if (failures.length) notify(tr('Some files could not be uploaded.'));
      return;
    }
    if (failures.length)
      show(
        tr('Upload report'),
        `<p>${tr('Files shared')} · ${complete}</p>${failures.map((v) => `<p>${esc(v)}</p>`).join('')}`
      );
    else notify(number(complete, 'file') + ' ' + tr('shared in Drive and #') + channel);
  } finally {
    if (uploading === controller) uploading = null;
  }
}
const going = (e) =>
  S.responses.filter((r) => r.event === e.id && r.status === 'going').map((r) => person(r.user));
const votesInFlight = new Map();
const votePath = (id) => base() + '/events/' + id + '/rsvp';
const response = (e) =>
  votesInFlight.get(votePath(e.id))?.status ??
  S.responses.find((r) => r.event === e.id && r.user === S.user.id)?.status;

function showVote(id) {
  const selected = response({ id });
  const pending = votesInFlight.has(votePath(id));
  for (const button of $$('[data-action=vote][data-id="' + id + '"]')) {
    button.setAttribute('aria-pressed', String(selected === button.dataset.vote));
    button.toggleAttribute('data-awaiting-vote', pending && selected === button.dataset.vote);
  }
}

// Keep at most one write in flight per event. The last tap wins even if
// acknowledgements are slow, including when moving between Chat and Events.
async function vote(id, el) {
  const path = votePath(id);
  const status = el.dataset.vote;
  const previous = votesInFlight.get(path);
  if (status === response({ id })) return;
  const motion = sheetMotion.moves() ? trackView() : null;
  if (previous) {
    previous.status = status;
    previous.motion = motion;
    showVote(id);
    return;
  }
  const pending = { status, motion, controller: new AbortController() };
  votesInFlight.set(path, pending);
  showVote(id);
  const { signal } = pending.controller;
  try {
    for (;;) {
      const desired = pending.status;
      try {
        await api(path, 'POST', { status: desired }, { signal });
      } catch (error) {
        if (desired === pending.status || signal.aborted) throw error;
      }
      if (desired === pending.status) break;
    }
  } finally {
    if (votesInFlight.get(path) === pending) {
      votesInFlight.delete(path);
      if (S.user && path === votePath(id)) {
        try {
          await refreshSpace();
        } finally {
          if (S.user && path === votePath(id)) showVote(id);
        }
      }
    }
  }
  if (
    signal.aborted ||
    path !== votePath(id) ||
    votesInFlight.has(path) ||
    response({ id }) !== pending.status
  )
    return;
  announce(tr('Response saved'));
  if (pending.motion?.() && sheetMotion.moves()) {
    for (const mark of $$('[data-action=vote][data-id="' + id + '"][aria-pressed=true] path')) {
      mark.animate(
        [
          { strokeDasharray: '22', strokeDashoffset: '22' },
          { strokeDasharray: '22', strokeDashoffset: '0' },
        ],
        { duration: 234, easing: sheetMotion.ease }
      );
    }
  }
}
function voteButtons(e, compact = false) {
  const current = response(e);
  const pending = votesInFlight.has(votePath(e.id));
  if (e.end < Date.now()) return `<small>${tr('Ended')}</small>`;
  return `<div class="votes ${compact ? 'compact' : ''}">${[
    ['going', tr('Going')],
    ['maybe', tr('Maybe')],
    ['declined', tr('Can’t go')],
  ]
    .map(
      ([key, text]) =>
        `<button type="button" data-action="vote" data-id="${e.id}" data-vote="${key}" aria-pressed="${current === key}" ${pending && current === key ? 'data-awaiting-vote' : ''}>${icon('check', 16)}${text}</button>`
    )
    .join('')}</div>`;
}
function eventRow(e, showCount = false) {
  const count = showCount ? going(e).length : 0;
  const attendance = count
    ? count + ' ' + (lang === 'ru' ? (plural(count) === 0 ? 'идёт' : 'идут') : 'going')
    : '';
  return `<button class="event-row" data-action="event" data-id="${e.id}">
 <span class="cal-stamp"><span>${shortDate(e.start, { month: 'short' })}</span>${new Date(e.start).getDate()}</span>
 <span class="grow event-copy"><b>${esc(e.title)}</b><small>${shortDate(e.start, { weekday: 'short' })} · ${esc(clock(e.start))}${attendance ? ` · <span class="attendance">${attendance}</span>` : ''}</small>${e.location ? '<small class="event-place">' + esc(e.location) + '</small>' : ''}</span>${icon('right', 16)}</button>`;
}
function eventDetail(id, refreshing = false) {
  const e = S.events.find((item) => item.id === id);
  if (!e) {
    closeModal();
    notify(tr('Event no longer available'));
    return;
  }
  const group = going(e);
  const html = `<div data-event="${e.id}" class="event-detail">
  <div class="detail-line">${icon('events')}<span>${day(e.start)} · ${clock(e.start)} – ${day(e.start) !== day(e.end) ? day(e.end) + ' · ' : ''}${clock(e.end)}</span></div>
  ${e.location ? `<div class="detail-line">${icon('pin')}<span>${esc(e.location)}</span></div>` : ''}
  <p class="words">${formatText(e.details)}</p>
  <div class="detail-line">${stack(group, 5)}${group.length} ${lang === 'ru' ? (plural(group.length) === 0 ? 'идёт' : 'идут') : 'going'}</div>
  ${voteButtons(e)}
  <div class="picker">
  <a href="${base()}/events/${e.id}/calendar.ics" download>${icon('download', 18)} ${tr('Add to calendar (.ics)')}</a>
  ${button('event-call', tr('Open channel call'), 'video', 'bare', e.room || S.rooms[0].id)}
  ${button('event-link', tr('Copy event link'), 'link', 'bare', e.id)}
  ${allows(e) ? button('edit-event', tr('Edit event'), 'edit', 'bare', e.id) + button('delete-event', tr('Cancel event'), 'trash', 'bare red', e.id) : ''}
  </div></div>`;
  if (!refreshing) return show(e.title, html);
  // An RSVP can arrive between pointerdown and click on the calendar link.
  // Patch only changed detail rows, keeping the action list and focus alive.
  const current = $('.event-detail', modal);
  if (!current || Number(current.dataset.event) !== e.id) return;
  const heading = $('#modal-heading', modal);
  if (heading.textContent !== e.title) heading.textContent = e.title;
  const template = document.createElement('template');
  template.innerHTML = html;
  const updated = template.content.firstElementChild;
  if (updated.isEqualNode(current)) return;
  const controls = $('.picker', current);
  if (!controls.isEqualNode($('.picker', updated))) {
    replaceContent($('.modal-body', modal), html);
    return;
  }
  const prefix = [...updated.children].slice(0, -1);
  const votes = $('.votes', current),
    nextVotes = $('.votes', updated);
  if (votes && nextVotes) {
    for (const option of $$('[data-vote]', votes))
      option.setAttribute('aria-pressed', String(option.dataset.vote === response(e)));
    if (prefix.at(-1) === nextVotes) prefix.pop();
  }
  const end = votes && nextVotes ? votes : controls;
  for (const element of [...current.children]) {
    if (element === end) break;
    element.remove();
  }
  end.before(...prefix);
}
function eventForm(e, idea = '') {
  const selected = S.app === 'events' && S.selectedDate;
  const next = new Date(selected || Date.now());
  next.setHours(18, 0, 0, 0);
  if (!selected && next < Date.now()) next.setDate(next.getDate() + 1);
  const start = e?.start || next.getTime(),
    end = e?.end || start + 3600000;
  const longIdea = [...idea].length > 120;
  const fields =
    field(tr('Title'), 'title', {
      max: 120,
      hint: tr('Dinner in the garden'),
      value: e?.title || (longIdea ? '' : idea),
    }) +
    field(tr('Starts'), 'start', { type: 'datetime-local', value: datetime(start) }) +
    field(tr('Ends'), 'end', { type: 'datetime-local', value: datetime(end) }) +
    field(tr('Location (optional)'), 'location', {
      optional: true,
      max: 280,
      hint: tr('Address or meeting link'),
      value: e?.location,
    }) +
    area(tr('Details (optional)'), 'details', e?.details || (longIdea ? idea.slice(0, 3000) : ''), 3000) +
    (e
      ? ''
      : `<label class="field"><span>${tr('Announce in')}</span><select name="room">${S.rooms.map((r) => `<option value="${r.id}" ${S.app === 'chat' && r.id === S.rid ? 'selected' : ''}>#${esc(r.name)}</option>`).join('')}</select></label>`);
  show(
    e ? tr('Edit event') : tr('New event'),
    form('event', fields, e ? tr('Save changes') : tr('Create event'), `data-id="${e?.id || 0}"`)
  );
}
function eventsScreen() {
  return `<div class="page collection">
  <div class="page-title"><div><h1>${tr('Events')}</h1><p class="muted">${tr('Times in')} ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</p></div>
  ${button('new-event', tr('New event'), 'plus', 'primary')}</div>
  <div class="events-layout">
   <section class="event-list"><div class="event-filter">
    ${button('upcoming', tr('Upcoming'), '', 'bare')}${button('past', tr('Past'), '', 'bare')}
    ${isOwner() ? tool('feed-add', tr('Subscribe to calendar'), 'link') : ''}
    <a class="tool" aria-label="${tr('Export all events as iCalendar')}" title="${tr('Export calendar')}" download href="${base()}/calendar.ics">${icon('download')}</a>
   </div><div id="agenda"></div></section>
   <section id="month"></section>
  </div>
 </div>`;
}
const sameDate = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
function renderEvents() {
  if (!$('#agenda')) return;
  const y = S.month.getFullYear(),
    m = S.month.getMonth();
  const monthTitle = shortDate(S.month, { year: 'numeric', month: 'long' });
  const days = Array.from(
    { length: 42 },
    (_, i) => new Date(y, m, i + 1 - ((new Date(y, m, 1).getDay() + 6) % 7), 12)
  );
  replaceContent(
    $('#month'),
    `<div class="month-top"><h2>${monthTitle}</h2>${tool('prev-month', tr('Previous month'), 'left')}${tool('next-month', tr('Next month'), 'right')}</div>
 <div class="month-grid">${[tr('Mo'), tr('Tu'), tr('We'), tr('Th'), tr('Fr'), tr('Sa'), tr('Su')].map((n) => `<span>${n}</span>`).join('')}
 ${days.map((d) => `<button data-action="day" data-id="${d.getTime()}" class="${d.getMonth() === m ? '' : 'out'} ${sameDate(d, Date.now()) ? 'today' : ''} ${S.events.some((e) => sameDate(e.start, d)) ? 'has-event' : ''}" aria-label="${day(d)}" aria-pressed="${!!S.selectedDate && sameDate(d, S.selectedDate)}">${d.getDate()}</button>`).join('')}</div>
 ${button('today', tr('Today'), '', 'quiet')}`
  );
  const filtered = S.events.filter((e) =>
    S.selectedDate ? sameDate(e.start, S.selectedDate) : S.past ? e.end < Date.now() : e.end >= Date.now()
  );
  if (S.past && !S.selectedDate) filtered.reverse();
  $('[data-action="upcoming"]').setAttribute('aria-pressed', !S.selectedDate && !S.past);
  $('[data-action="past"]').setAttribute('aria-pressed', !S.selectedDate && S.past);
  replaceContent(
    $('#agenda'),
    (S.selectedDate
      ? `<div class="day-filter">${day(S.selectedDate)}${tool('upcoming', tr('Show all'), 'close')}</div>`
      : '') +
      (filtered.length
        ? filtered
            .map(
              (e) =>
                `<article class="event-entry">${eventRow(e, true)}<div class="event-bottom">${voteButtons(e)}</div></article>`
            )
            .join('')
        : blank(
            'events',
            S.selectedDate
              ? tr('No plans for this date')
              : S.past
                ? tr('No past events')
                : tr('Nothing scheduled yet'),
            '',
            S.past && !S.selectedDate ? '' : button('new-event', tr('Plan an event'), 'plus')
          ))
  );
}
const libraryActions = {
  'all-files': () => go('drive'),
  'file-filter': (_, el) => {
    S.fileKind = el.dataset.filter;
    renderFiles();
  },
  'reset-files': () => {
    S.filter = '';
    S.fileKind = 'all';
    const input = $('#file-search');
    input.value = '';
    renderFiles();
    input.focus({ preventScroll: true });
  },
  'view-list': () => {
    S.view = 'list';
    renderFiles();
  },
  'view-grid': () => {
    S.view = 'grid';
    renderFiles();
  },
  file: fileDetail,
  'file-link': (id, el) => copyMemberLink('/drive?space=' + S.sid + '&file=' + id, el),
  upload: chooseUpload,
  'delete-file': (id) =>
    confirmAction(
      tr('Delete file?'),
      tr('It will disappear from Drive and Chat for all members.'),
      tr('Delete'),
      'remove-file',
      id
    ),
  'remove-file': async (id) => {
    const current = trackView();
    await api(base() + '/files/' + id, 'DELETE');
    if (!current()) return;
    closeModal();
    await refreshSpace();
    notify(tr('File deleted'));
  },
  'new-event': () => eventForm(),
  'edit-event': (id) => eventForm(S.events.find((e) => e.id === id)),
  'delete-event': (id) =>
    confirmAction(
      tr('Cancel event?'),
      tr('The event and its announcement will be removed for everyone.'),
      tr('Cancel event'),
      'remove-event',
      id
    ),
  'remove-event': async (id) => {
    const current = trackView();
    await api(base() + '/events/' + id, 'DELETE');
    if (!current()) return;
    closeModal();
    await refreshSpace();
    notify(tr('Event cancelled'));
  },
  'event-link': (id, el) => copyMemberLink('/events?space=' + S.sid + '&event=' + id, el),
  event: (id) => eventDetail(id),
  vote: (id, el) => {
    // Keep every answer available while the request is in flight.
    vote(id, el).catch(report);
  },
  'prev-month': () => {
    S.month.setMonth(S.month.getMonth() - 1);
    renderEvents();
  },
  'next-month': () => {
    S.month.setMonth(S.month.getMonth() + 1);
    renderEvents();
  },
  today: () => {
    S.month = new Date();
    S.selectedDate = S.month.getTime();
    S.month.setDate(1);
    renderEvents();
  },
  day: (id) => {
    S.selectedDate = id;
    renderEvents();
  },
  upcoming: () => {
    S.past = false;
    S.selectedDate = 0;
    renderEvents();
  },
  past: () => {
    S.past = true;
    S.selectedDate = 0;
    renderEvents();
  },
};
