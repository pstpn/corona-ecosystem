'use strict';
function fileArt(f) {
  if (isPicture(f)) return `<img src="${fileURL(f.id, true)}" alt="" loading="lazy">`;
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
function fileDetail(id) {
  const f = S.files.find((item) => item.id === id);
  if (!f) {
    closeModal();
    notify('File no longer available');
    return;
  }
  let media = '';
  if (isPicture(f)) media = `<img class="large-photo" src="${fileURL(id, true)}" alt="${esc(f.name)}">`;
  else if (['video/mp4', 'video/webm'].includes(f.mime))
    media = `<video class="large-photo" controls src="${fileURL(id, true)}"></video>`;
  else if (['audio/wave', 'audio/mpeg'].includes(f.mime))
    media = `<audio controls src="${fileURL(id, true)}"></audio>`;
  else media = `<div class="file-art">${fileArt(f)}</div>`;
  show(
    f.name,
    `${media}<p>${esc(person(f.user).name)} · ${day(f.created)} · ${bytes(f.size)}</p>
 <div class="inline"><a class="btn primary" download="${esc(f.name)}" href="${fileURL(id)}">${icon('download', 18)} Download</a>
 ${button('file-link', 'Copy link', 'link', 'secondary', id)}${allows(f) ? tool('delete-file', 'Delete file', 'trash', id, 'red') : ''}</div>`,
    'media-dialog'
  );
}
function driveScreen() {
  return `<div class="page collection">
   <div class="page-title"><div><h1>Drive</h1><p class="muted" id="file-count"></p></div>${button('upload', 'Upload files', 'upload', 'primary')}</div>
   <div class="library-tools">
     <label class="find">${icon('search', 18)}<input type="search" placeholder="Find a file" aria-label="Find a file" id="file-search" value="${esc(S.filter)}"></label>
     <div class="inline">
     <select id="sort" aria-label="Sort files">${[
       ['latest', 'Newest first'],
       ['name', 'Name'],
       ['size', 'Largest first'],
     ]
       .map(([key, label]) => `<option value="${key}" ${S.order === key ? 'selected' : ''}>${label}</option>`)
       .join('')}</select>
     ${tool('view-grid', 'Grid view', 'grid', '', 'view-button')}${tool('view-list', 'List view', 'list', '', 'view-button')}
     </div>
   </div>
   <div id="files"></div>
   <p class="hint drop-hint">Drop files anywhere in Drive to share. Up to 64 MB each.</p>
 </div>`;
}
function renderFiles() {
  const region = $('#files');
  if (!region) return;
  const list = S.files.filter((f) => f.name.toLowerCase().includes(S.filter.toLowerCase()));
  if (S.order === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  if (S.order === 'size') list.sort((a, b) => b.size - a.size);
  $('#file-count').textContent =
    number(S.files.length, 'file') + ' · ' + bytes(S.files.reduce((n, f) => n + f.size, 0));
  for (const el of $$('.view-button'))
    el.setAttribute('aria-pressed', el.dataset.action === 'view-' + S.view);
  region.innerHTML = list.length
    ? `<div class="file-${S.view}">${list.map(S.view === 'list' ? fileRow : tile).join('')}</div>`
    : S.filter
      ? blank('search', 'No matching files', 'Try a different name.')
      : blank(
          'drive',
          'Share a file',
          'Your group will see it here and in the general channel.',
          button('upload', 'Choose files', 'plus')
        );
}
let uploading = false;
async function uploadFiles(list) {
  if (!list.length || !S.space || uploading) return;
  const sid = S.sid,
    rid = S.app === 'chat' ? S.rid : S.rooms[0].id,
    channel = S.rooms.find((r) => r.id === rid)?.name;
  const endpoint = base();
  uploading = true;
  try {
    let complete = 0;
    const failures = [];
    for (const file of list) {
      try {
        if (file.size > S.info.maxUpload) throw Error('More than 64 MB');
        notify('Uploading ' + (complete + failures.length + 1) + ' of ' + list.length + ' — ' + file.name);
        await post(endpoint + '/files?' + new URLSearchParams({ name: file.name, room: rid }), file);
        complete++;
      } catch (e) {
        failures.push(file.name + ' — ' + e.message);
      }
    }
    if (S.sid === sid) {
      await refreshSpace();
      if (S.app === 'chat') await loadMessages('sent');
    }
    if (failures.length)
      show('Upload report', `<p>${complete} shared.</p>${failures.map((v) => `<p>${esc(v)}</p>`).join('')}`);
    else notify(number(complete, 'file') + ' shared in Drive and #' + channel);
  } finally {
    uploading = false;
  }
}
const going = (e) =>
  S.responses.filter((r) => r.event === e.id && r.status === 'going').map((r) => person(r.user));
const response = (e) => S.responses.find((r) => r.user === S.user.id && r.event === e.id)?.status;
function voteButtons(e, compact = false) {
  const current = response(e);
  if (e.end < Date.now()) return '<small>Ended</small>';
  return `<div class="votes ${compact ? 'compact' : ''}">${[
    ['going', 'Going'],
    ['maybe', 'Maybe'],
    ['declined', 'Can’t go'],
  ]
    .map(
      ([key, text]) =>
        `<button type="button" data-action="vote" data-id="${e.id}" data-vote="${key}" aria-pressed="${current === key}">${current === key ? icon('check', 15) : ''}${text}</button>`
    )
    .join('')}</div>`;
}
function eventRow(e) {
  return `<button class="event-row" data-action="event" data-id="${e.id}">
 <span class="cal-stamp"><span>${shortDate(e.start, { month: 'short' })}</span>${new Date(e.start).getDate()}</span>
 <span class="grow trim"><b class="trim">${esc(e.title)}</b><small class="trim">${shortDate(e.start, { weekday: 'short' })} · ${esc(clock(e.start))}${e.location ? ' · ' + esc(e.location) : ''}</small></span>${icon('right', 16)}</button>`;
}
function eventDetail(id) {
  const e = S.events.find((item) => item.id === id);
  if (!e) {
    closeModal();
    notify('Event no longer available');
    return;
  }
  const group = going(e);
  show(
    e.title,
    `<div data-event="${e.id}" class="event-detail">
  <div class="detail-line">${icon('events')}<span>${day(e.start)} · ${clock(e.start)} – ${day(e.start) !== day(e.end) ? day(e.end) + ' · ' : ''}${clock(e.end)}</span></div>
  ${e.location ? `<div class="detail-line">${icon('pin')}<span>${esc(e.location)}</span></div>` : ''}
  <p class="words">${formatText(e.details)}</p>
  <div class="detail-line">${stack(group, 5)}${group.length} going</div>
  ${voteButtons(e)}
  <div class="picker">
  <a href="${base()}/events/${e.id}/calendar.ics" download>${icon('download', 18)} Add to calendar (.ics)</a>
  ${button('event-call', 'Open channel call', 'video', 'bare', e.room || S.rooms[0].id)}
  ${button('event-link', 'Copy event link', 'link', 'bare', e.id)}
  ${allows(e) ? button('edit-event', 'Edit event', 'edit', 'bare', e.id) + button('delete-event', 'Cancel event', 'trash', 'bare red', e.id) : ''}
  </div></div>`
  );
}
function eventForm(e, idea = '') {
  const next = new Date(S.selectedDate || Date.now());
  next.setHours(18, 0, 0, 0);
  if (!S.selectedDate && next < Date.now()) next.setDate(next.getDate() + 1);
  const start = e?.start || next.getTime(),
    end = e?.end || start + 3600000;
  const longIdea = [...idea].length > 120;
  const fields =
    field('Title', 'title', {
      max: 120,
      hint: 'Dinner in the garden',
      value: e?.title || (longIdea ? '' : idea),
    }) +
    field('Starts', 'start', { type: 'datetime-local', value: datetime(start) }) +
    field('Ends', 'end', { type: 'datetime-local', value: datetime(end) }) +
    field('Location (optional)', 'location', {
      optional: true,
      max: 280,
      hint: 'Address or meeting link',
      value: e?.location,
    }) +
    area('Details (optional)', 'details', e?.details || (longIdea ? idea.slice(0, 3000) : ''), 3000) +
    (e
      ? ''
      : `<label class="field"><span>Announce in</span><select name="room">${S.rooms.map((r) => `<option value="${r.id}" ${S.app === 'chat' && r.id === S.rid ? 'selected' : ''}>#${esc(r.name)}</option>`).join('')}</select></label>`);
  show(
    e ? 'Edit event' : 'New event',
    form('event', fields, e ? 'Save changes' : 'Create event', `data-id="${e?.id || 0}"`)
  );
}
function eventsScreen() {
  return `<div class="page collection">
  <div class="page-title"><div><h1>Events</h1><p class="muted">Times in ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</p></div>
  ${button('new-event', 'New event', 'plus', 'primary')}</div>
  <div class="events-layout">
   <section class="event-list"><div class="event-filter">
    ${button('upcoming', 'Upcoming', '', 'bare')}${button('past', 'Past', '', 'bare')}
    <a class="tool" aria-label="Export all events as iCalendar" title="Export calendar" download href="${base()}/calendar.ics">${icon('download')}</a>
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
  $('#month').innerHTML =
    `<div class="month-top"><h2>${monthTitle}</h2>${tool('prev-month', 'Previous month', 'left')}${tool('next-month', 'Next month', 'right')}</div>
 <div class="month-grid">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((n) => `<span>${n}</span>`).join('')}
 ${days.map((d) => `<button data-action="day" data-id="${+d}" class="${d.getMonth() === m ? '' : 'out'} ${sameDate(d, Date.now()) ? 'today' : ''} ${S.events.some((e) => sameDate(e.start, d)) ? 'has-event' : ''}" aria-label="${day(d)}" aria-pressed="${!!S.selectedDate && sameDate(d, S.selectedDate)}">${d.getDate()}</button>`).join('')}</div>
 ${button('today', 'Today', '', 'quiet')}`;
  const filtered = S.events.filter((e) =>
    S.selectedDate ? sameDate(e.start, S.selectedDate) : S.past ? e.end < Date.now() : e.end >= Date.now()
  );
  if (S.past && !S.selectedDate) filtered.reverse();
  $('[data-action="upcoming"]').setAttribute('aria-pressed', !S.selectedDate && !S.past);
  $('[data-action="past"]').setAttribute('aria-pressed', !S.selectedDate && S.past);
  $('#agenda').innerHTML =
    (S.selectedDate
      ? `<div class="day-filter">${day(S.selectedDate)}${tool('upcoming', 'Show all', 'close')}</div>`
      : '') +
    (filtered.length
      ? filtered
          .map(
            (e) =>
              `<article class="event-entry">${eventRow(e)}<div class="event-bottom">${voteButtons(e)}<small>${going(e).length} going</small></div></article>`
          )
          .join('')
      : blank(
          'events',
          S.selectedDate ? 'No plans for this date' : S.past ? 'No past events' : 'Nothing scheduled yet',
          '',
          S.past && !S.selectedDate ? '' : button('new-event', 'Plan an event', 'plus')
        ));
}
const libraryActions = {
  'all-files': () => go('drive'),
  'view-list': () => {
    S.view = 'list';
    renderFiles();
  },
  'view-grid': () => {
    S.view = 'grid';
    renderFiles();
  },
  file: fileDetail,
  'file-link': (id) => copy(location.origin + '/drive?space=' + S.sid + '&file=' + id),
  upload: () => $('#upload').click(),
  'delete-file': (id) =>
    confirmAction(
      'Delete file?',
      'It will disappear from Drive and Chat for all members.',
      'Delete',
      'remove-file',
      id
    ),
  'remove-file': async (id) => {
    await api(base() + '/files/' + id, 'DELETE');
    closeModal();
    await refreshSpace();
    notify('File deleted');
  },
  'new-event': () => eventForm(),
  'edit-event': (id) => eventForm(S.events.find((e) => e.id === id)),
  'delete-event': (id) =>
    confirmAction(
      'Cancel event?',
      'The event and its announcement will be removed for everyone.',
      'Cancel event',
      'remove-event',
      id
    ),
  'remove-event': async (id) => {
    await api(base() + '/events/' + id, 'DELETE');
    closeModal();
    await refreshSpace();
    notify('Event cancelled');
  },
  'event-link': (id) => copy(location.origin + '/events?space=' + S.sid + '&event=' + id),
  event: eventDetail,
  vote: async (id, el) => {
    await post(base() + '/events/' + id + '/rsvp', { status: el.dataset.vote });
    await refreshSpace();
    if ($('.event-detail', modal)) eventDetail(id);
    notify('Response saved');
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
    S.selectedDate = +S.month;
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
