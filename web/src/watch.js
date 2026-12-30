'use strict';

// The server owns the timeline. This device owns a separate, revocable
// decision to load the movie. Only the leading player can publish changes.
function watchTogether(
  host,
  {
    request,
    bridge,
    driveURL,
    streamURL,
    uploadPart,
    pick,
    releaseMovie,
    reshape,
    videoRelay,
    sheet,
    tell,
    events,
    glyph,
    update,
  }
) {
  const find = (selector) => host.querySelector(selector);
  const { panel, body, title: heading, back, close, note: notice, showing } = sheet;
  const history = [];
  let page,
    returnToMenu,
    visit = 0;
  const prompt = find('[data-watch=prompt]');
  const theater = find('.rtc-theater');
  const faces = find('[data-watch=faces]');
  const stopButton = theater.querySelector('[data-watch=stop]');
  const surface = theater.querySelector('.movie-screen');
  const progress = theater.querySelector('.movie-time');
  const status = theater.querySelector('.movie-status');
  // A transient confirmation must not shrink a presentation on return.
  const finished = node('span', 'movie-ended', tr('The host ended the video.'));
  finished.hidden = true;
  finished.setAttribute('role', 'status');
  find('.rtc-summary').append(finished);
  let finishedTimer;
  let routed = false;
  const openButton = find('[data-ballot=open]');
  let version = -1,
    enabled = false,
    canStream = false,
    canTime = false,
    snapshot,
    observedAt = 0,
    revision = 0;
  let chosenFile,
    ownURL,
    remoteURL,
    stopServing,
    closePreview,
    seen,
    pending = false,
    load,
    searchTimer,
    searchId = 0;
  let player,
    timerFace,
    running = false,
    ready = false,
    failed = false,
    following = true,
    buffered = false,
    stalled = false,
    stallTimer,
    blocked = false;
  let actual = 0,
    lastSample = 0,
    duration = 0,
    lastCorrection = 0,
    tickTimer;
  let writing = false,
    queued,
    syncTimer,
    retryTimer,
    lastSent = 0;
  const aborted = () => events.signal.aborted;
  const sourceTitle = (s) =>
    s.displayName ||
    videoServices[s.kind] ||
    (s.kind === 'stream'
      ? tr('Shared video')
      : s.kind === 'timer'
        ? tr('Shared timer')
        : tr('Separate copies'));
  const label = () => (snapshot ? sourceTitle(snapshot) : tr('Watch together'));
  const target = () => (snapshot ? watchPosition(snapshot, performance.now() - observedAt) : 0);
  const validTime = (n) => Number.isFinite(n) && n >= 0 && n <= 604800;
  function node(tag, name, text) {
    const el = document.createElement(tag);
    if (name) el.className = name;
    if (text != null) el.textContent = text;
    return el;
  }
  function action(key, text, cls = 'ballot-primary') {
    const b = node('button', cls, text);
    b.type = 'button';
    b.dataset.watch = key;
    return b;
  }
  function errorText(error) {
    if (error.name === 'AbortError') return tr('Try again');
    return tr(error.message || 'Try again');
  }
  function hint(text = '') {
    notice.hidden = !text;
    notice.textContent = text;
  }
  function cancelSearch() {
    searchId++;
    clearTimeout(searchTimer);
  }
  function clearForm() {
    visit++;
    cancelSearch();
    closePreview?.();
    closePreview = null;
  }
  function hide(focus = true) {
    if (!showing()) return;
    sheet.hide(
      focus,
      () => {
        if (page === 'stream' || page === 'drive' || snapshot) form(page, null, true);
      },
      () => {
        history.length = 0;
        returnToMenu = null;
      }
    );
    clearForm();
  }
  function previous() {
    if (!showing()) return false;
    const prior = history.pop();
    if (prior) form(prior.page, prior);
    else if (returnToMenu) {
      clearForm();
      const resume = returnToMenu;
      returnToMenu = null;
      resume();
    } else hide();
    return true;
  }
  function filePicker(localSession) {
    const input = node('input');
    input.type = 'file';
    input.accept = 'video/*';
    input.hidden = true;
    const choose = action('local', tr('Choose a video'));
    function select(file) {
      if (
        !input.isConnected ||
        !showing() ||
        aborted() ||
        (localSession ? snapshot?.id !== localSession : !!snapshot)
      ) {
        if (typeof file === 'string') releaseMovie?.();
        return;
      }
      if (localSession) {
        chosenFile = file;
        enter();
      } else start({ kind: 'local', source: '', position: 0 }, file);
    }
    choose.onclick = async () => {
      if (pending) return;
      hint();
      try {
        if (pick) {
          // A single short-lived, same-origin stream from the Android
          // picker. Never copy a file URI or this URL into signaling.
          choose.disabled = true;
          const grant = await pick();
          if (!grant) return;
          select(nativeMovieURL(grant.url, false));
          return;
        }
        input.value = '';
        input.click();
      } catch (error) {
        if (input.isConnected && showing()) hint(errorText(error));
      } finally {
        choose.disabled = false;
      }
    };
    input.onchange = () => {
      const file = input.files?.[0];
      if (!input.isConnected || !showing() || !file) return;
      if (
        !file.size ||
        !(file.type.startsWith('video/') || (!file.type && /\.(mp4|mov|webm|m4v)$/i.test(file.name)))
      ) {
        hint(tr('Choose a playable video file.'));
        return;
      }
      select(file);
    };
    body.append(
      node(
        'p',
        'ballot-note',
        tr('Each person opens their own copy. Only playback time and controls are shared.')
      ),
      input,
      choose
    );
  }
  function menuItem(key, title, detail, icon) {
    const el = action(key, '', 'together-item');
    const mark = node('i');
    mark.innerHTML = glyph(icon);
    const copy = node('span');
    copy.append(node('b', '', title), node('small', '', detail));
    el.append(mark, copy);
    return el;
  }
  function listDrive() {
    const input = node('input');
    input.type = 'search';
    input.maxLength = 200;
    input.placeholder = tr('Find a file');
    input.setAttribute('aria-label', input.placeholder);
    const list = node('div', 'ballot-files');
    body.append(input, node('p', 'ballot-note', tr('Videos from this space · MP4 or WebM')), list);
    async function files(before) {
      const id = ++searchId;
      const loading = node('p', 'ballot-note', tr('Loading…'));
      list.append(loading);
      try {
        const reply = await request({ op: 'files', filter: input.value.trim(), before });
        if (id !== searchId) return;
        if (showing()) reshape(panel);
        loading.remove();
        for (const file of reply.files) {
          const item = menuItem('file', file.name, file.mime === 'video/mp4' ? 'MP4' : 'WebM', 'movie');
          item.onclick = () => start({ kind: 'drive', source: String(file.id), position: 0 });
          list.append(item);
        }
        if (!list.childElementCount) list.append(node('p', 'ballot-note', tr('No matching files')));
        if (reply.more && reply.files.length) {
          const more = action('more', tr('Load more'), 'ballot-secondary');
          more.onclick = () => {
            more.remove();
            files(reply.files.at(-1).id);
          };
          list.append(more);
        }
      } catch (error) {
        if (id !== searchId) return;
        loading.textContent = errorText(error);
        const retry = action('retry', tr('Try again'), 'ballot-secondary');
        retry.onclick = () => {
          retry.remove();
          loading.remove();
          files(before);
        };
        list.append(retry);
      }
    }
    input.oninput = () => {
      cancelSearch();
      list.replaceChildren();
      searchTimer = setTimeout(() => files(), 200);
    };
    files();
  }
  function form(key = 'main', restore, opening = false) {
    if (!opening && showing()) reshape(panel);
    clearForm();
    if (snapshot) history.length = 0;
    page = key;
    body.replaceChildren();
    hint();
    panel.scrollTop = 0;
    back.hidden = !history.length && !returnToMenu;
    heading.textContent = tr('Watch together');
    if (snapshot) {
      const local = snapshot.kind === 'local';
      const embed = !!videoServices[snapshot.kind];
      body.append(node('h3', '', sourceTitle(snapshot)));
      const who = snapshot.own ? tr('You control playback') : tr('Playback control') + ' · ' + snapshot.owner;
      body.append(node('p', 'ballot-note', who + ' · ' + watchTime(target())));
      if (local && !chosenFile) filePicker(snapshot.id);
      else {
        if (snapshot.kind === 'timer') body.append(timerHint());
        if (snapshot.kind === 'stream')
          body.append(
            node('p', 'ballot-note', tr('Keep the host’s device connected until the end of the video.'))
          );
        if (embed)
          body.append(
            node(
              'p',
              'ballot-note',
              tr('This loads an external player. Its privacy and playback rules apply.')
            )
          );
        body.append(action('enter', tr('Watch together')));
      }
      if (snapshot.own) body.append(action('stop', tr('End for everyone'), 'ballot-secondary'));
    } else if (key === 'link') {
      heading.textContent = tr('Video link');
      const input = node('input');
      input.type = 'url';
      input.inputMode = 'url';
      input.autocomplete = 'off';
      input.maxLength = 2048;
      input.placeholder = tr('Video link');
      input.setAttribute('aria-label', input.placeholder);
      const go = action('start', tr('Start watching'));
      go.disabled = true;
      input.oninput = () => {
        hint();
        const source = watchSource(input.value);
        go.disabled = !input.value.trim();
        go.textContent = source
          ? tr('Start watching') + ' · ' + videoServices[source.kind]
          : tr('Start watching');
      };
      if (restore?.link) {
        input.value = restore.link;
        input.oninput();
      }
      go.onclick = () => {
        const source = watchSource(input.value);
        if (!source) {
          hint(tr('Paste a public video link from one of the listed services.'));
          input.focus();
          return;
        }
        start(source);
      };
      input.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.isComposing) go.click();
      };
      body.append(
        input,
        node('p', 'ballot-note', Object.values(videoServices).join(' · ')),
        node('p', 'ballot-note', tr('This loads an external player. Its privacy and playback rules apply.')),
        go
      );
      if (canTime) body.append(action('timer', tr('Use a timer with another player'), 'ballot-secondary'));
    } else if (key === 'drive') {
      heading.textContent = tr('From Drive');
      listDrive();
    } else if (key === 'device') {
      heading.textContent = tr('Separate copies');
      filePicker();
    } else if (key === 'stream' && canStream) {
      heading.textContent = tr('From my device');
      closePreview = sharedMoviePicker({
        body,
        bridge,
        release: releaseMovie,
        node,
        action,
        hint,
        start,
        pickNow: !opening && !restore,
        resize: () => reshape(panel),
      });
    } else if (key === 'timer' && canTime) {
      heading.textContent = tr('Shared timer');
      const create = action('begin-timer', tr('Open shared timer'));
      create.onclick = () => start({ kind: 'timer', source: '', position: 0 });
      body.append(timerHint(), create);
    } else {
      if (canStream)
        body.append(
          menuItem(
            'stream',
            tr('From my device'),
            bridge && !pick
              ? tr('Pick a video from Photos or Files')
              : tr('Share a video without uploading it to Drive'),
            'broadcastMovie'
          )
        );
      body.append(
        menuItem('link', tr('Video link'), Object.values(videoServices).join(' · '), 'link'),
        menuItem('drive', tr('From Drive'), tr('Videos already in this space'), 'movie')
      );
      const local = menuItem(
        'device',
        tr('Separate copies'),
        tr('Everyone opens the same file. Only timing is shared.'),
        'localMovie'
      );
      if (canTime) {
        const tools = node('details', 'movie-tools');
        const summary = node('summary', '', tr('More ways to watch'));
        const mark = node('i');
        mark.setAttribute('aria-hidden', 'true');
        mark.innerHTML = glyph('plus');
        summary.append(mark);
        tools.open = !!restore?.expanded;
        summary.onclick = () => reshape(panel);
        tools.append(
          summary,
          local,
          menuItem('timer', tr('Shared timer'), tr('Start your TVs together after a countdown'), 'timerMovie')
        );
        body.append(tools);
      } else body.append(local);
    }
    if (!opening && showing()) {
      if (restore) panel.scrollTop = restore.top;
      const previous = restore && body.querySelector('[data-watch="' + restore.action + '"]');
      (previous || (back.hidden ? close : back)).focus({ preventScroll: true });
    }
  }
  function timerHint() {
    return node(
      'p',
      'ballot-note',
      tr(
        'Open the same movie in your own player. Pause at the time shown here. Each person presses play after the countdown.'
      )
    );
  }
  function open(resume) {
    if (!enabled || aborted()) return;
    if (snapshot) seen = snapshot.id;
    prompt.hidden = true;
    history.length = 0;
    returnToMenu = resume;
    sheet.open(() => form('main', null, true));
  }
  async function start(source, file) {
    if (pending || snapshot || aborted()) return;
    const preview = closePreview;
    const origin = visit;
    pending = true;
    body.inert = true;
    body.setAttribute('aria-busy', 'true');
    hint();
    try {
      const result = await request({ op: 'start', ...source }, version);
      if (aborted()) return;
      sync(result);
      if (result.watch?.id !== snapshot?.id || !snapshot?.own) return;
      if (source.kind === 'stream') {
        if (
          preview !== closePreview ||
          !preview ||
          !showing() ||
          snapshot.kind !== source.kind ||
          snapshot.size !== source.size ||
          snapshot.mime !== source.mime
        ) {
          sync(await request({ op: 'stop', id: snapshot.id }, version));
          return;
        }
        preview(true);
        closePreview = null;
        stopServing = serveMovie({
          session: snapshot,
          file,
          bridge,
          upload: uploadPart,
          next: (id, signal) => request({ op: 'next', id }, version, signal),
          interrupted: () => {
            tell(tr('The video source is not responding.'));
            stop();
          },
        });
      }
      if (file) chosenFile = file;
      if (showing() && visit === origin) enter();
      else if (showing()) form();
    } catch (error) {
      if (showing() && visit === origin) hint(errorText(error));
    } finally {
      if (typeof file === 'string' && chosenFile !== file && !closePreview) releaseMovie?.();
      pending = false;
      body.inert = false;
      body.removeAttribute('aria-busy');
    }
  }
  async function stop() {
    if (!snapshot?.own || pending || aborted()) return;
    pending = true;
    try {
      sync(await request({ op: 'stop', id: snapshot.id }, version));
    } catch (error) {
      if (!aborted()) tell(errorText(error));
    } finally {
      pending = false;
    }
  }
  function resetPlayer() {
    if (routed) {
      routed = false;
      window.coronaDesktop?.videoRoute(null).catch(() => {});
    }
    load?.abort();
    load = null;
    clearInterval(tickTimer);
    timerFace?.destroy();
    timerFace = null;
    surface.classList.remove('timer-screen');
    clearTimeout(stallTimer);
    player?.destroy();
    player = null;
    if (ownURL) URL.revokeObjectURL(ownURL);
    if (remoteURL) releaseMovie?.(remoteURL);
    remoteURL = null;
    ownURL = null;
    ready = running = buffered = blocked = stalled = failed = false;
    actual = duration = lastSample = lastCorrection = 0;
    following = true;
    surface.replaceChildren();
    surface.classList.remove('portrait');
    status.textContent = progress.textContent = '';
    theater.hidden = true;
    host.classList.remove('rtc-watching');
  }
  function forgetFile() {
    stopServing?.();
    stopServing = null;
    if (typeof chosenFile === 'string') releaseMovie?.();
    chosenFile = null;
  }
  function fold() {
    if (theater.hidden) return;
    if (snapshot?.own && ready) publish(false, actual);
    resetPlayer();
    if (snapshot) {
      prompt.hidden = false;
      prompt.querySelector('b').textContent = sourceTitle(snapshot);
      prompt.querySelector('span').textContent =
        snapshot.kind === 'timer' ? tr('Return to timer') : tr('Return to video');
    }
    openButton.focus({ preventScroll: true });
    update();
  }
  function setStatus(text) {
    if (status.textContent !== text) status.textContent = text;
  }
  function clock() {
    if (!snapshot || theater.hidden) return;
    if (timerFace) {
      timerFace.render();
      setStatus(snapshot.own ? tr('You control the timer') : tr('Playback control') + ' · ' + snapshot.owner);
      return;
    }
    const now = target();
    if (ready && player?.position) actual = player.position();
    const text =
      watchTime(ready && (running || !following) ? actual : now) +
      (snapshot.duration ? ' / ' + watchTime(snapshot.duration) : '');
    if (progress.textContent !== text) progress.textContent = text;
    if (!ready) return;
    if (!snapshot.own && player.position) {
      const behind = Math.abs(actual - now) > 0.75;
      find('[data-watch=sync]').hidden = following && !blocked && !behind;
    }
    if (blocked) setStatus(tr('Press play in the player.'));
    else if (!snapshot.own && !following) setStatus(tr('Paused on this device'));
    else if (buffered) setStatus(tr('Loading…'));
    else setStatus(snapshot.own ? tr('You control playback') : tr('Watching with') + ' ' + snapshot.owner);
    if (snapshot.own || !following || blocked || buffered || !running || !snapshot.playing) return;
    const since = performance.now() - lastCorrection;
    if (player.follow) {
      if (player.follow(now, since > 1800)) lastCorrection = performance.now();
    } else if (since > 4000 && Math.abs(actual - now) > 1.5) align();
  }
  function align(force = false) {
    if (!player || !ready || !snapshot) return;
    const at = Math.min(duration || 604800, target());
    if (player.position) actual = player.position();
    const tolerance = player.position ? 0.18 : snapshot.playing ? 0.9 : 0.25;
    player.normalSpeed?.();
    lastCorrection = performance.now();
    if (Math.abs(actual - at) > tolerance || (force && at > 0 && !player.position)) {
      player.seek(at);
      actual = at;
    }
    if (snapshot.playing && (!running || force)) player.play();
    // A viewer may still be buffering the previous play command. Cancel
    // that pending intent even if the player has not reported playing yet.
    if (!snapshot.playing) player.pause();
    clock();
  }
  function catchUp() {
    if (!snapshot) return;
    if (!player || !ready) {
      enter();
      return;
    }
    following = true;
    blocked = false;
    align(true);
  }
  // Coalesce scrubbing into the last intent. A stalled request must not
  // reorder a later pause or keep an old session alive.
  function publish(playing, position, attempt = 0, resample = true) {
    if (!snapshot?.own || aborted() || !validTime(position)) return;
    clearTimeout(retryTimer);
    if (duration > 0) position = Math.min(position, duration);
    queued = {
      attempt,
      resample,
      data: {
        op: 'sync',
        id: snapshot.id,
        revision: ++revision,
        position,
        playing,
        duration: duration || snapshot.duration,
      },
    };
    sendLatest();
  }
  async function sendLatest() {
    if (!queued || writing || aborted()) return;
    const wait = 150 - (performance.now() - lastSent);
    if (wait > 0) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(sendLatest, wait);
      return;
    }
    writing = true;
    const { data, attempt, resample } = queued;
    queued = null;
    lastSent = performance.now();
    const latest = () => !aborted() && snapshot?.own && snapshot.id === data.id && revision === data.revision;
    const advancing = () => latest() && data.playing && player?.position && running && !buffered && !stalled;
    try {
      // The playhead keeps moving while another request is in flight.
      if (advancing()) data.position = player.position();
      const reply = await request(data, version);
      if (!aborted() && snapshot?.id === data.id) sync(reply);
      // The server starts its clock on receipt. After a delayed start or
      // seek, send one fresh sample without creating a feedback loop.
      if (resample && advancing() && performance.now() - lastSent > 350 && snapshot.playing)
        publish(true, player.position(), 0, false);
    } catch (error) {
      if (!latest()) return;
      if (
        attempt < 2 &&
        (error.name === 'AbortError' || !error.code || error.code === 429 || error.code >= 500)
      ) {
        retryTimer = setTimeout(
          () => {
            if (latest())
              publish(data.playing, data.playing && running ? actual : data.position, attempt + 1, resample);
          },
          attempt ? 1500 : 400
        );
      } else tell(tr('Playback was not synced. Try again.'));
    } finally {
      writing = false;
      sendLatest();
    }
  }
  // Either device can finish loading the file first. Check on a metadata
  // event as well as a server update, including after a handoff.
  function wrongCopy() {
    if (
      snapshot?.kind !== 'local' ||
      !duration ||
      !snapshot.duration ||
      Math.abs(duration - snapshot.duration) <= 2
    )
      return false;
    resetPlayer();
    forgetFile();
    open();
    hint(tr('This copy has a different duration. Choose the same movie.'));
    return true;
  }
  // Short waits occur even during normal seeking. Only stop the group
  // clock when the host really has to wait for more data.
  function holdForBuffer() {
    clearTimeout(stallTimer);
    if (running && buffered) {
      stallTimer = setTimeout(() => {
        if (!snapshot?.own || !running || !buffered || !ready || aborted()) return;
        stalled = true;
        publish(false, actual);
      }, 500);
    } else if (stalled) {
      stalled = false;
      if (running) publish(true, actual);
    }
  }
  function playerChange(info) {
    if (!snapshot || theater.hidden || failed || aborted()) return;
    if (info.error) {
      failed = true;
      ready = false;
      clearTimeout(stallTimer);
      setStatus(tr('This video cannot play here. Try another source.'));
      find('[data-watch=sync]').hidden = false;
      find('[data-watch=sync]').textContent = tr('Try again');
      if (snapshot.own && (running || snapshot.playing)) publish(false, actual);
      return;
    }
    if (info.blocked) {
      blocked = true;
      setStatus(tr('Press play in the player.'));
      return;
    }
    const now = performance.now();
    const wasPlaying = running;
    const wasBuffering = buffered;
    const wasReady = ready;
    const oldDuration = duration;
    const priorTime = actual;
    if (validTime(info.duration) && info.duration > 0) duration = info.duration;
    if (validTime(info.time)) actual = info.time;
    if (info.buffering != null) buffered = info.buffering;
    if (info.playing != null) running = info.playing;
    if (info.ended) running = false;
    if (info.ready && !ready) {
      ready = true;
      const video = surface.querySelector('video');
      if (video) surface.classList.toggle('portrait', video.videoHeight > video.videoWidth);
      if (wrongCopy()) return;
      // The host may already have pressed play while metadata was loading.
      // An unconditional pause here rejects that first gesture in WebKit.
      const alreadyStarting = video && snapshot.own && !video.paused && !snapshot.playing;
      if (!alreadyStarting) align(true);
      else if (snapshot.position && !actual) player.seek(target());
      if (video?.paused && !snapshot.playing && snapshot.position === 0 && duration > 0) {
        // Cue the first frame instead of the platform's generic black poster.
        video.currentTime = Math.min(0.001, duration / 2);
      }
    }
    if (!ready) return;
    const jumped =
      validTime(info.time) &&
      lastSample &&
      Math.abs(actual - priorTime - (wasPlaying ? (now - lastSample) / 1000 : 0)) > 1.3;
    if (validTime(info.time)) lastSample = now;
    if (running) blocked = false;
    if (snapshot.own) {
      if (wasBuffering !== buffered || running !== wasPlaying) holdForBuffer();
      if (
        (!wasReady && duration) ||
        oldDuration !== duration ||
        running !== wasPlaying ||
        info.ended ||
        info.seek ||
        jumped
      )
        publish(running && !stalled, actual);
    } else if (!snapshot.playing && info.playing === true) {
      player.pause();
    } else if ((player.position || now - lastCorrection > 900) && wasPlaying !== running) {
      if (!running && snapshot.playing && !info.ended) following = false;
      if (running && snapshot.playing) {
        following = true;
        align();
      }
    }
    if (
      wasPlaying !== running ||
      wasBuffering !== buffered ||
      !wasReady ||
      Math.floor(priorTime) !== Math.floor(actual)
    )
      clock();
  }
  async function setTimer(playing, position) {
    if (!snapshot?.own || snapshot.kind !== 'timer' || aborted() || !validTime(position)) return false;
    const data = { op: 'sync', id: snapshot.id, revision: ++revision, position, playing };
    try {
      const result = await request(data, version);
      if (aborted() || data.id !== snapshot?.id) return false;
      sync(result);
      return true;
    } catch (error) {
      if (!aborted() && snapshot?.id === data.id) tell(errorText(error));
      return false;
    }
  }
  async function enter() {
    if (!snapshot || aborted()) return;
    if (snapshot.kind === 'local' && !chosenFile) {
      open();
      return;
    }
    hide(false);
    finished.hidden = true;
    resetPlayer();
    seen = snapshot.id;
    prompt.hidden = true;
    host.classList.add('rtc-watching');
    theater.hidden = false;
    const controller = new AbortController();
    load = controller;
    const signal = controller.signal;
    const current = snapshot;
    const change = (info) => {
      if (!signal.aborted) playerChange(info);
    };
    stopButton.hidden = !current.own;
    find('[data-watch=sync]').hidden = current.own || current.kind === 'timer';
    find('[data-watch=sync]').textContent = tr('Catch up');
    find('[data-watch=fold]').focus({ preventScroll: true });
    if (current.kind === 'timer') {
      surface.classList.add('timer-screen');
      timerFace = movieTimer(
        surface,
        () => ({ snapshot, elapsed: performance.now() - observedAt }),
        setTimer
      );
      clock();
      return;
    }
    setStatus(tr('Loading…'));
    tickTimer = setInterval(clock, 500);
    clock();
    try {
      if (['local', 'drive', 'stream'].includes(current.kind)) {
        let url;
        if (current.kind === 'local' || (current.kind === 'stream' && current.own)) {
          if (!chosenFile) throw Error(tr('Could not read the video.'));
          url = typeof chosenFile === 'string' ? chosenFile : (ownURL = URL.createObjectURL(chosenFile));
        } else if (bridge) {
          const grant = await bridge({ action: 'watchStream', id: current.id });
          url = nativeMovieURL(grant.url, true);
          if (signal.aborted) {
            releaseMovie?.(url);
            return;
          }
          remoteURL = url;
        } else if (current.kind === 'stream') url = streamURL(current.id);
        else url = driveURL(current.source);
        player = ownedMovie(surface, url, change);
      } else {
        const relay = videoRelay?.();
        if (relay && window.coronaDesktop?.videoRoute) {
          routed = true;
          await window.coronaDesktop.videoRoute(relay);
          if (signal.aborted) return;
        }
        player = embeddedMovie(surface, current, change);
      }
    } catch {
      if (!signal.aborted) change({ error: true });
    }
  }
  function sync(result) {
    if (aborted() || !Number.isSafeInteger(result.version) || result.version < version) return;
    if (result.watchEnabled === true) enabled = true;
    if (result.watchStream === true) canStream = true;
    if (result.watchTimer === true) canTime = true;
    if (!enabled || !Object.hasOwn(result, 'watch')) return;
    const before = snapshot;
    const next = result.watch;
    if (next && before?.id === next.id && next.revision < before.revision) return;
    version = result.version;
    snapshot = next;
    observedAt = performance.now();
    if (!snapshot && !before) return;
    const replaced = before?.id !== snapshot?.id;
    if (replaced) {
      const wasWatching = !theater.hidden;
      host.classList.remove('rtc-movie-focus');
      faces.setAttribute('aria-pressed', 'true');
      faces.title = tr('Hide participants');
      faces.setAttribute('aria-label', faces.title);
      clearTimeout(syncTimer);
      clearTimeout(retryTimer);
      queued = null;
      resetPlayer();
      forgetFile();
      seen = null;
      if (!snapshot) {
        hide();
        prompt.hidden = true;
        if (!before.own && wasWatching) {
          finished.hidden = false;
          clearTimeout(finishedTimer);
          finishedTimer = setTimeout(() => {
            finished.hidden = true;
          }, 2600);
        }
      } else if (showing() && !pending) form();
      revision = snapshot?.revision || 0;
      update();
    }
    if (!snapshot || wrongCopy()) return;
    revision = Math.max(revision, snapshot.revision);
    const tookOver = snapshot.own && before?.own === false && !replaced;
    if (tookOver && showing()) form();
    if (!theater.hidden) {
      clock();
      stopButton.hidden = !snapshot.own;
      if (!ready || !player?.position || snapshot.own)
        find('[data-watch=sync]').hidden = !!timerFace || (snapshot.own && !failed);
      if (
        tookOver ||
        (!snapshot.own && (before?.revision !== snapshot.revision || before.playing !== snapshot.playing))
      ) {
        following = true;
        align(tookOver);
      }
    } else if (!showing() && (tookOver || (seen !== snapshot.id && (!snapshot.own || !pending)))) {
      if (tookOver) seen = null;
      prompt.querySelector('b').textContent =
        (snapshot.own ? tr('You control playback') : snapshot.owner) + ' · ' + sourceTitle(snapshot);
      prompt.querySelector('span').textContent = tr('Watch together');
      prompt.hidden = false;
    }
  }
  panel.addEventListener(
    'click',
    (e) => {
      if (!showing()) return;
      const key = e.target.closest('button[data-watch]')?.dataset.watch;
      if (key === 'dismiss') hide();
      if (key === 'back') {
        // The header can already belong to the parent by the end of this event.
        e.stopImmediatePropagation();
        return previous();
      }
      if (!pending && ['link', 'drive', 'device', 'stream', 'timer'].includes(key)) {
        history.push({
          page,
          action: key,
          top: panel.scrollTop,
          expanded: body.querySelector('.movie-tools')?.open,
          link: body.querySelector('input[type=url]')?.value,
        });
        form(key);
      }
      if (key === 'stop') stop();
      if (key === 'enter') enter();
    },
    events
  );
  // Return in one tap only after this viewer explicitly joined this session.
  prompt.onclick = () => (snapshot && seen === snapshot.id ? enter() : open());
  stopButton.onclick = stop;
  find('[data-watch=fold]').onclick = fold;
  faces.onclick = () => {
    const focus = host.classList.toggle('rtc-movie-focus');
    faces.setAttribute('aria-pressed', String(!focus));
    faces.title = focus ? tr('Show participants') : tr('Hide participants');
    faces.setAttribute('aria-label', faces.title);
  };
  find('[data-watch=sync]').onclick = catchUp;
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden && !theater.hidden && !timerFace) fold();
    },
    events
  );
  events.signal.addEventListener(
    'abort',
    () => {
      cancelSearch();
      closePreview?.();
      closePreview = null;
      clearTimeout(finishedTimer);
      clearTimeout(syncTimer);
      clearTimeout(retryTimer);
      queued = null;
      resetPlayer();
      forgetFile();
      chosenFile = snapshot = null;
    },
    { once: true }
  );
  return {
    showing,
    open,
    hide,
    fold,
    previous,
    sync,
    menuItem,
    label,
    enabled: () => enabled,
    active: () => !!snapshot,
    visible: () => !theater.hidden,
  };
}
