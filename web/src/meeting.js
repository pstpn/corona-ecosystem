'use strict';

// Controls shared by browsers and mobile WebViews. All state belongs to one room.
function meetingControls(host, room) {
  const find = (selector) => host.querySelector(selector);
  const { button, send, tell, events } = room;
  const people = find('.rtc-people'),
    list = find('.rtc-contacts'),
    preview = find('.rtc-preview'),
    orb = find('.rtc-orb');
  const route = find('[data-meeting="route"]');
  let previewStream,
    levelTimer,
    context,
    previewGeneration = 0;
  let contactsGeneration = 0;
  function endPreview() {
    previewGeneration++;
    clearInterval(levelTimer);
    context?.close().catch(() => {});
    context = null;
    previewStream?.getTracks().forEach((track) => track.stop());
    previewStream = null;
    preview.querySelector('video').srcObject = null;
    preview.hidden = true;
    orb.hidden = false;
    if (button('preview')) button('preview').textContent = tr('Check camera and mic');
  }
  async function check() {
    if (previewStream) {
      endPreview();
      room.restore();
      find('.rtc-lobby p').textContent = tr('Change your microphone or camera at any time.');
      return;
    }
    const current = ++previewGeneration;
    try {
      const stream = await room.checkMedia();
      if (current !== previewGeneration || events.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      previewStream = stream;
      room.startPreview(stream.getVideoTracks()[0]);
      preview.hidden = false;
      orb.hidden = true;
      const video = preview.querySelector('video');
      video.srcObject = stream;
      await video.play();
      if (current !== previewGeneration) return;
      button('preview').textContent = tr('Stop preview');
      find('.rtc-lobby p').textContent = tr('Private preview · Speak to check the level.');
      if (!window.AudioContext) return;
      context = new AudioContext();
      const input = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      input.connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      const meter = preview.querySelector('meter');
      const sample = () => {
        analyser.getFloatTimeDomainData(data);
        meter.value = coronaMeterScale(coronaVolume(data));
      };
      context.resume().catch(() => {});
      levelTimer = setInterval(sample, 80);
    } catch (error) {
      if (current !== previewGeneration) return;
      endPreview();
      find('.rtc-lobby p').textContent = room.explain(error);
      room.restore();
    }
  }
  function hideContacts() {
    contactsGeneration++;
    if (!people.hidden) room.setSheet(null);
    people.hidden = true;
    button('invite')?.setAttribute('aria-expanded', 'false');
  }
  function done() {
    hideContacts();
    button('invite')?.focus({ preventScroll: true });
  }
  find('[data-meeting=done]').onclick = done;
  route.onclick = async () => {
    try {
      await room.relay();
      room.openDetails(false, true);
    } catch {
      tell(tr('Unable to switch routes. Try again.'));
    }
  };
  async function contacts() {
    if (!people.hidden) {
      done();
      return;
    }
    const request = ++contactsGeneration;
    room.openDetails(false);
    button('invite').setAttribute('aria-expanded', 'true');
    people.hidden = false;
    room.setSheet(people);
    people.scrollTop = 0;
    people.querySelector('.rtc-feedback').hidden = true;
    people.querySelector('.rtc-search')?.remove();
    list.hidden = false;
    if (guestBox.querySelector('.rtc-duration')) {
      lastHost = undefined;
      guestControls(room.hostState());
    }
    find('[data-meeting=done]').focus();
    list.dataset.pending = '';
    list.textContent = tr('Loading…');
    try {
      const { members } = await send('contacts');
      if (!room.active() || request !== contactsGeneration) return;
      room.resizeSheet(people);
      delete list.dataset.pending;
      list.replaceChildren();
      const present = new Set(room.roster().map((p) => p.user));
      for (const member of members) {
        if (present.has(member.id)) continue;
        const row = document.createElement('button');
        row.type = 'button';
        const title = document.createElement('span'),
          text = document.createElement('b');
        title.textContent = member.name;
        text.textContent = tr('Ring');
        const avatar = document.createElement('i');
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = Array.from(member.name.trim())[0]?.toLocaleUpperCase() || '';
        avatar.style.setProperty('--tone', String([218, 256, 166, 320, 198][member.id % 5]));
        row.append(avatar, title, text);
        row.onclick = async () => {
          row.disabled = true;
          try {
            await send('ring', { user: member.id });
            text.textContent = tr('Invited');
          } catch (e) {
            text.textContent = tr('Retry');
            row.disabled = false;
            tell(e.message);
          }
        };
        list.append(row);
      }
      if (!list.childElementCount) list.textContent = tr('Everyone is already here.');
      if (list.childElementCount > 5) {
        const search = document.createElement('input');
        search.className = 'rtc-search';
        search.type = 'search';
        search.placeholder = tr('Find a person');
        search.setAttribute('aria-label', search.placeholder);
        const empty = people.querySelector('.rtc-feedback');
        search.oninput = () => {
          let found = false;
          const query = search.value.trim().toLocaleLowerCase();
          for (const row of list.children) {
            row.hidden = !row.querySelector('span').textContent.toLocaleLowerCase().includes(query);
            if (!row.hidden) found = true;
          }
          empty.hidden = found;
          empty.textContent = found ? '' : tr('No matches');
        };
        search.hidden = !!guestBox.querySelector('.rtc-duration');
        people.insertBefore(search, list);
      }
    } catch (error) {
      if (request === contactsGeneration) {
        delete list.dataset.pending;
        list.textContent = error.message;
      }
    }
  }
  const guestBox = find('.rtc-guests'),
    transfer = find('.rtc-transfer');
  let currentLink,
    lastHost,
    lastDevices,
    creating = false;
  function actionButton(label, run) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.onclick = async () => {
      el.disabled = true;
      try {
        await run();
      } catch (error) {
        tell(error.message);
      } finally {
        el.disabled = false;
      }
    };
    return el;
  }
  function guestControls(state) {
    const origin = room.origin();
    const signature = JSON.stringify(state);
    if (signature === lastHost) return;
    lastHost = signature;
    guestBox.hidden = !state || !/^https?:\/\//.test(origin);
    guestBox.replaceChildren();
    button('invite').classList.toggle('rtc-waiting', !!state?.waiting);
    if (guestBox.hidden) {
      currentLink = null;
      return;
    }
    const title = document.createElement('b');
    title.textContent = tr('Guest link');
    guestBox.append(title);
    if (!state.id) {
      currentLink = null;
      let minutes = 15;
      const duration = document.createElement('div');
      duration.className = 'rtc-duration';
      duration.setAttribute('role', 'group');
      duration.setAttribute('aria-label', tr('Duration'));
      for (const value of [15, 30, 60]) {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.textContent = value + ' ' + tr('min');
        choice.setAttribute('aria-pressed', String(value === minutes));
        choice.onclick = () => {
          minutes = value;
          for (const item of duration.children) item.setAttribute('aria-pressed', String(item === choice));
        };
        duration.append(choice);
      }
      const approval = document.createElement('input');
      approval.type = 'checkbox';
      approval.checked = true;
      const label = document.createElement('label');
      label.className = 'rtc-row';
      label.append(tr('Ask me before joining'), approval);
      const create = actionButton(tr('Create link'), async () => {
        creating = true;
        try {
          const reply = await send('link', { minutes, approval: approval.checked });
          if (!room.active()) return;
          currentLink = origin + '/guest.html#' + reply.room + '.' + reply.ticket;
          lastHost = undefined;
          guestControls(reply.host);
        } finally {
          creating = false;
        }
      });
      const open = actionButton(tr('Guest link'), () => {
        const actions = document.createElement('div');
        actions.className = 'rtc-guest-actions';
        actions.append(actionButton(tr('Back'), previous), create);
        guestBox.replaceChildren(title, duration, label, actions);
        list.hidden = true;
        const search = people.querySelector('.rtc-search');
        if (search) search.hidden = true;
        if (host.dataset.modality === 'keyboard')
          duration.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
        room.resizeSheet(people);
      });
      open.className = 'rtc-guest-link';
      open.insertAdjacentHTML(
        'afterbegin',
        '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M10 14l4-4M7 11 5 13a4.25 4.25 0 0 0 6 6l3-3M10 8l3-3a4.25 4.25 0 0 1 6 6l-2 2"/></svg>'
      );
      guestBox.replaceChildren(open);
      return;
    }
    list.hidden = false;
    const search = people.querySelector('.rtc-search');
    if (search) search.hidden = false;
    const note = document.createElement('span');
    note.textContent =
      (state.name ? state.name + ' · ' : '') +
      tr('Until') +
      ' ' +
      new Date(state.expires).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
    guestBox.append(note);
    if (state.waiting) {
      if (!creating) tell(tr('Guest waiting') + ' · ' + state.name);
      guestBox.append(
        actionButton(tr('Admit'), async () => {
          await send('admit', { to: state.id });
        })
      );
    } else if (!state.name && currentLink) {
      const input = document.createElement('input');
      input.readOnly = true;
      input.value = currentLink;
      input.setAttribute('aria-label', tr('Guest link'));
      input.onclick = () => input.select();
      guestBox.append(
        input,
        actionButton(tr('Copy link'), async () => {
          try {
            if (room.copy) await room.copy(input.value);
            else await navigator.clipboard.writeText(input.value);
            tell(tr('Copied'));
          } catch {
            input.focus();
            input.select();
          }
        })
      );
    }
    guestBox.append(
      actionButton(tr('Revoke link'), async () => {
        await send('revoke', { to: state.id });
      })
    );
  }
  function previous() {
    if (!guestBox.querySelector('.rtc-duration')) return false;
    list.hidden = false;
    const search = people.querySelector('.rtc-search');
    if (search) search.hidden = false;
    lastHost = undefined;
    guestControls(room.hostState());
    guestBox.querySelector('button')?.focus();
    return true;
  }
  function otherDevices(peer) {
    const devices = room.roster().filter((p) => p.id !== peer && p.user > 0 && p.user === room.local()?.user);
    const signature = devices.map((p) => p.id).join(',');
    if (signature === lastDevices) return;
    lastDevices = signature;
    transfer.replaceChildren();
    transfer.hidden = !devices.length;
    for (const [index, other] of devices.entries()) {
      const label =
        tr('Move call here') +
        (devices.length > 1 ? ' · ' + (other.platform || tr('Device')) + ' ' + (index + 1) : '');
      transfer.append(
        actionButton(label, async () => {
          await room.move(other.id);
          tell(tr('Call moved'));
        })
      );
    }
    if (devices.length)
      transfer.append(
        actionButton(tr('Keep both'), () => {
          transfer.hidden = true;
        })
      );
  }
  function sync(state, peer) {
    guestControls(state);
    otherDevices(peer);
    const raised = !!room.local()?.raised;
    const label = raised ? tr('Lower hand') : tr('Raise hand');
    button('hand').setAttribute('aria-pressed', String(raised));
    button('hand').setAttribute('aria-label', label);
    button('hand').title = label;
    route.hidden = !room.canRelay();
    route.textContent = room.local()?.preferRelay ? tr('Use automatic routing') : tr('Retry via TURN');
  }
  async function hand() {
    await send('hand', { raised: !room.local()?.raised });
  }
  let pressing = false,
    release,
    pendingHold,
    downAt,
    startedMuted,
    pressID = 0;
  const holdDelay = 230;
  const available = () =>
    room.active() && !room.modal() && !document.hidden && !button('mic').disabled && !button('mic').hidden;
  function stopTalking() {
    clearTimeout(pendingHold);
    pressing = false;
    pressID++;
    release?.();
    release = null;
  }
  async function talk(id) {
    if (!pressing || id !== pressID || !startedMuted || !available() || !room.canTalk()) return;
    try {
      const stop = await room.holdMic(() => pressing && pressID === id && available());
      if (!pressing || id !== pressID) stop?.();
      else release = stop;
    } catch {
      if (id === pressID) tell(tr('Check the input device.'));
    }
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        !host.getClientRects().length ||
        (!host.contains(e.target) && e.target !== document.body && !e.target.contains(host))
      )
        return;
      if (e.key === 'Escape' && !people.hidden) {
        e.preventDefault();
        e.stopImmediatePropagation();
        done();
        return;
      }
      if (
        room.modal() ||
        !room.active() ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        e.isComposing ||
        e.target.closest('select,input,textarea,[contenteditable]')
      )
        return;
      if (
        e.code === 'Space' &&
        (!e.target.closest('button,a[href],summary,[role="button"],[role="slider"]') ||
          e.target === button('mic')) &&
        (pressing || available())
      ) {
        e.preventDefault();
        if (!pressing && !e.repeat) {
          pressing = true;
          startedMuted = room.canTalk();
          downAt = e.timeStamp;
          const id = ++pressID;
          pendingHold = setTimeout(() => talk(id), holdDelay);
        }
        return;
      }
      if (e.repeat) return;
      const target = { KeyM: 'mic', KeyV: 'camera', KeyH: 'hand' }[e.code];
      if (target && !button(target).hidden && !pressing) {
        e.preventDefault();
        button(target).click();
      }
    },
    { ...events, capture: true }
  );
  document.addEventListener(
    'keyup',
    (e) => {
      if (e.code === 'Space' && pressing) {
        e.preventDefault();
        const tap =
          e.timeStamp - downAt < holdDelay &&
          !release &&
          available() &&
          room.canTalk() === startedMuted &&
          !e.target.closest('select,input,textarea,[contenteditable]');
        stopTalking();
        if (tap) button('mic').click();
      }
    },
    events
  );
  window.addEventListener('blur', stopTalking, events);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) return;
      stopTalking();
      if (!room.active()) {
        endPreview();
        room.restore();
      }
    },
    events
  );
  document.addEventListener(
    'pointerdown',
    () => {
      if (pressing) stopTalking();
    },
    events
  );
  return {
    stopTalking,
    hideContacts,
    contacts,
    dismiss: done,
    previous,
    sync,
    hand,
    preview: check,
    endPreview,
    destroy() {
      stopTalking();
      endPreview();
      hideContacts();
    },
  };
}
