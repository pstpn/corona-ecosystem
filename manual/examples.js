// Local examples never use the live origin, its cookies or the reader's spaces.
function sampleSpace() {
  const when = 1801900800000;
  const me = { id: 1, name: 'Sender', handle: 'sender' };
  const members = [
    { ...me, joined: when },
    { id: 3, name: 'Recipient', handle: 'recipient', joined: when },
  ];
  const rooms = [{ id: 2, name: 'general', created: when, unread: 0, lastRead: 41, latest: 41 }];
  const space = {
    id: 1,
    name: 'Harbor',
    about: 'Weekend sailing',
    color: 1,
    owner: 1,
    created: when,
    peer: 0,
    paused: 0,
    pausedByMe: 0,
    count: 2,
    unread: 0,
  };
  const events = [
    {
      id: 7,
      user: 1,
      title: 'Sunset sail',
      location: 'North pier',
      details: 'Collect keys at the marina',
      start: 1802005200000,
      end: 1802008800000,
      room: 2,
      created: when,
      updated: when,
    },
  ];
  const responses = [{ user: 1, event: 7, status: 'going' }];
  const files = [{ id: 8, user: 3, name: 'route.txt', mime: 'text/plain', size: 84, created: when }];
  const channel = { space, members, rooms, files, events, responses };
  function row(id, text, author = me, room = 2) {
    return {
      id,
      user: author.id,
      room,
      name: author.name,
      handle: author.handle,
      text,
      created: when + id * 60000,
      edited: 0,
      file: null,
      event: null,
      reply: null,
      source: null,
      replyText: null,
      replyName: null,
      reactions: [],
    };
  }
  const messages = [
    row(36, 'Check the wind forecast before we head out.', members[1]),
    row(37, 'I can bring lunch and water.'),
    row(38, 'Встречаемся у маяка. Возьмите карту.', members[1]),
    row(39, 'Прогноз погоды на субботу уже в чате.'),
    row(40, 'The boat is at the north pier.', members[1]),
    row(41, 'See you at the marina!'),
  ];
  let next = 42,
    nextEvent = 8,
    nextRoom = 3;
  const attempts = new Map();
  let catalog;
  const snapshot = () => structuredClone(channel);
  function message(data, room = 2) {
    const text = data.text?.trim();
    if (
      !text ||
      [...text].length > 8000 ||
      /\0/.test(text) ||
      new TextEncoder().encode(data.client || '').length > 80
    )
      return fail(400, 'Write a message up to 8,000 characters.');
    const reply = messages.find((m) => m.id === data.reply && m.room === room);
    if (data.reply && !reply) return fail(400, 'That reply is no longer available.');
    if (data.client && attempts.has(data.client)) {
      const stored = attempts.get(data.client);
      if (stored.room !== room) return fail(404, 'That item no longer exists.');
      return { ...success(stored), retry: true };
    }
    const value = row(next++, text, me, room);
    if (reply) Object.assign(value, { reply: reply.id, replyName: reply.name, replyText: reply.text });
    if (data.client) {
      value.client = data.client;
      attempts.set(data.client, value);
    }
    messages.push(value);
    rooms.find((r) => r.id === room).latest = value.id;
    catalog = undefined;
    return success(value);
  }
  function success(body) {
    return { status: 200, body: structuredClone(body) };
  }
  function fail(status, error) {
    return { status, body: { error } };
  }
  function search(q) {
    const started = performance.now();
    const kinds = ['all', 'message', 'file', 'event', 'person', 'channel'];
    const kind = kinds.indexOf(q.kind || 'all');
    if (kind < 0) return fail(400, 'Unknown result type.');
    if (!q.query?.trim() || [...q.query].length > 180) return fail(400, 'Enter up to 180 characters.');
    const cached = !!catalog;
    if (!catalog) {
      const records = [];
      const index = (kind, id, room, title, detail, date) =>
        records.push({ kind, id, room, title, detail, date });
      messages
        .filter((m) => m.text)
        .forEach((m) => index('message', m.id, m.room, m.name, m.text, m.created));
      events.forEach((e) => index('event', e.id, 0, e.title, (e.location + ' ' + e.details).trim(), e.start));
      rooms.forEach((r) => index('channel', r.id, r.id, r.name, '', r.created));
      members.forEach((u) => index('person', u.id, 0, u.name, '@' + u.handle, u.joined));
      files.forEach((f) => index('file', f.id, 0, f.name, 'Recipient', f.created));
      records.sort((a, b) => b.date - a.date || b.id - a.id || a.kind.localeCompare(b.kind));
      try {
        const find = buildIndex(
          records.map(
            (r) => kinds.indexOf(r.kind) + '\t' + (r.title + ' ' + r.detail).trim().replace(/\s+/g, ' ')
          )
        );
        catalog = { find, records };
      } catch {
        return fail(503, 'WebAssembly is unavailable.');
      }
    }
    const { find, records } = catalog;
    const { hits, total, coverage } = find(q.query.trim(), kind, !!q.related);
    const results = hits.map(({ row, ...score }) => ({ ...records[row], ...score }));
    return success({
      documents: records.length,
      total,
      results,
      coverage: { ...coverage, cached },
      elapsedMicros: Math.round((performance.now() - started) * 1000),
    });
  }
  function run(op, args, data) {
    const bad = () => fail(400, 'Check the fields and try again.');
    const missing = () => fail(404, 'That item no longer exists.');
    const denied = () => fail(403, 'You do not have access to this item.');
    const ok = () => success({ ok: true });
    const key = op.operationId;
    if (!op['x-interactive']) return bad();
    if (args.space !== undefined && args.space !== 1) return denied();
    if (args.room !== undefined && !rooms.some((v) => v.id === args.room)) return missing();
    const m = messages.find((v) => v.id === args.message);
    if (args.message !== undefined && !m) return missing();
    const event = events.find((v) => v.id === args.event);
    if (args.event !== undefined && !event) return missing();
    const req = op.requestBody?.content['application/json']?.schema;
    if (req) {
      if (
        !data ||
        Array.isArray(data) ||
        typeof data !== 'object' ||
        new TextEncoder().encode(JSON.stringify(data)).length > 65536
      )
        return bad();
      for (const [field, t] of Object.entries(req.properties)) {
        const val = data[field];
        if (val === undefined && !req.required?.includes(field)) continue;
        if (t.type === 'integer' ? !Number.isSafeInteger(val) : typeof val !== t.type) return bad();
        if (
          t.type === 'string' &&
          key !== 'sendMessage' &&
          key !== 'search' &&
          (val.includes('\0') ||
            (t.minLength && !val.trim()) ||
            (t.maxLength && [...val.trim()].length > t.maxLength))
        )
          return bad();
        if ((t.minimum !== undefined && val < t.minimum) || (t.maximum !== undefined && val > t.maximum))
          return bad();
        if (t.enum && !t.enum.includes(val))
          return fail(
            400,
            { emoji: 'Pick a reaction.', status: 'Choose a response.', kind: 'Unknown result type.' }[
              field
            ] || 'Check the fields and try again.'
          );
      }
    }
    switch (key) {
      case 'sendMessage':
        return message(data, args.room);
      case 'listMessages': {
        if (new TextEncoder().encode(args.q || '').length > 512)
          return fail(400, 'Search for a shorter phrase.');
        const rows = messages.filter(
          (m) =>
            m.room === args.room &&
            (!args.after || m.id > args.after) &&
            (!args.before || m.id < args.before) &&
            m.text.toLowerCase().includes((args.q || '').toLowerCase())
        );
        return success({
          messages: args.after ? rows.slice(0, 60) : rows.slice(-60),
          more: rows.length > 60,
        });
      }
      case 'editMessage':
        if (m.user !== me.id) return denied();
        if (data.previousEdit != null && data.previousEdit !== (m.edited || 0))
          return fail(409, 'Message changed. Reopen it to edit.');
        m.text = data.text.trim();
        m.edited = Math.max(Date.now(), (m.edited || 0) + 1);
        messages.filter((item) => item.reply === m.id).forEach((item) => (item.replyText = m.text));
        catalog = undefined;
        return success({ ok: true, edited: m.edited });
      case 'deleteMessage':
        messages.splice(messages.indexOf(m), 1);
        attempts.forEach((v, k) => {
          if (v === m) attempts.delete(k);
        });
        messages
          .filter((item) => item.reply === m.id)
          .forEach((item) => Object.assign(item, { reply: null, replyName: null, replyText: null }));
        rooms.find((r) => r.id === m.room).latest =
          messages.filter((other) => other.room === m.room).at(-1)?.id || 0;
        catalog = undefined;
        return ok();
      case 'react': {
        const i = m.reactions.findIndex((r) => r.emoji === data.emoji && r.user === 1);
        const selected = data.selected ?? i < 0;
        if (selected && i < 0) m.reactions.push({ emoji: data.emoji, user: 1 });
        else if (!selected && i >= 0) m.reactions.splice(i, 1);
        return data.selected == null ? ok() : success({ ok: true, selected });
      }
      case 'markRead': {
        const room = rooms.find((r) => r.id === args.room);
        room.lastRead = Math.max(
          room.lastRead,
          messages.filter((m) => m.room === args.room && m.id <= data.last).at(-1)?.id || 0
        );
        return ok();
      }
      case 'search':
        return search(data);
      case 'status':
        return success({
          name: 'Corona',
          version: spec.info.version,
          publicURL: '',
          signedIn: true,
          localTest: '',
          demo: true,
          localDesktop: false,
          privateTunnel: false,
          wifi: false,
          needsSetup: false,
          setupCodeRequired: false,
          maxUpload: 67108864,
        });
      case 'me':
        return success({ user: me, spaces: [space], nearby: '' });
      case 'profile':
        me.name = members[0].name = data.name.trim();
        messages.filter((m) => m.user === me.id).forEach((m) => (m.name = me.name));
        catalog = undefined;
        return ok();
      case 'snapshot':
        return success(snapshot());
      case 'updateSpace':
        Object.assign(space, {
          name: data.name.trim(),
          about: data.about?.trim() || '',
          color: data.color || 0,
        });
        return ok();
      case 'createRoom': {
        if (rooms.some((r) => r.name.toLowerCase() === data.name.trim().toLowerCase()))
          return fail(409, 'This channel already exists.');
        const id = nextRoom++;
        rooms.push({ id, name: data.name.trim(), created: Date.now(), unread: 0, lastRead: 0, latest: 0 });
        catalog = undefined;
        return success({ id });
      }
      case 'liveCalls':
      case 'spaceCalls':
        return success({ calls: [], limit: 6, ringEnabled: true, missed: [], now: Date.now() });
      case 'createEvent':
      case 'updateEvent': {
        if (data.start <= 0 || data.end <= data.start || data.end > 253402300799000)
          return fail(400, 'Choose an end after the start.');
        const room = event?.room || data.room || 2;
        if (!rooms.some((r) => r.id === room)) return missing();
        const entry = event || { id: nextEvent++, user: 1, room, created: Date.now() };
        Object.assign(entry, {
          title: data.title.trim(),
          details: data.details?.trim() || '',
          location: data.location?.trim() || '',
          start: data.start,
          end: data.end,
          updated: Date.now(),
        });
        if (!event) {
          events.push(entry);
          responses.push({ user: 1, event: entry.id, status: 'going' });
          const msg = row(next++, '', me, room);
          msg.event = entry.id;
          messages.push(msg);
          rooms.find((r) => r.id === room).latest = msg.id;
        }
        catalog = undefined;
        return success({ id: entry.id });
      }
      case 'rsvp': {
        const r = responses.find((r) => r.event === event.id && r.user === 1);
        if (r) r.status = data.status;
        else responses.push({ event: event.id, user: 1, status: data.status });
        return ok();
      }
      case 'deleteEvent': {
        events.splice(events.indexOf(event), 1);
        for (const list of [responses, messages])
          for (let n = list.length - 1; n >= 0; n--) if (list[n].event === event.id) list.splice(n, 1);
        catalog = undefined;
        return ok();
      }
      default:
        return bad();
    }
  }
  return { run, message, search, snapshot };
}
let exampleSpace = sampleSpace();
