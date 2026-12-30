'use strict';

// Only an explicitly shared file may answer a read request. In the local
// copies mode the source never reaches this code, even when playback starts.
const moviePartSize = 512 * 1024;
const movieFormats = Object.freeze({ 'video/mp4': 'MP4', 'video/webm': 'WebM', 'video/quicktime': 'MOV' });

function filmSource(file) {
  const size = file?.size;
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  let mime = file.type || file.mime;
  if (!mime || mime === 'application/octet-stream' || mime === 'video/x-m4v') {
    const ext = file.name?.split('.').pop().toLowerCase();
    mime = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }[ext];
  }
  if (!Object.hasOwn(movieFormats, mime)) return null;
  return { kind: 'stream', source: '', size, mime };
}

function nativeMovieURL(value, remote) {
  const invalid = () => Error(tr('Could not read the video.'));
  if (typeof value !== 'string') throw invalid();
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.port) throw invalid();
  if (url.protocol === 'corona-movie:' && url.host === 'room' && /^\/[a-f0-9]{32,128}$/.test(url.pathname))
    return url.href;
  const path = remote ? /^\/__watch\/[a-f0-9]{32,128}$/ : /^\/__movie\/[a-f0-9]{32,128}$/;
  if (url.protocol !== 'https:' || url.origin !== location.origin || !path.test(url.pathname))
    throw invalid();
  return url.href;
}

function movieRange({ offset, limit }, size) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= size ||
    offset % moviePartSize !== 0 ||
    !Number.isSafeInteger(limit) ||
    limit !== Math.min(size - offset, moviePartSize)
  )
    throw Error(tr('Invalid video range.'));
  return { offset, limit };
}

// Hold at most one slice at a time. Never read ahead of the viewers.
// The server coalesces requests for the same part across the call.
function serveMovie({ session, file, next, upload, bridge, interrupted }) {
  if (
    !session.own ||
    session.kind !== 'stream' ||
    !/^[a-zA-Z0-9_-]{16}$/.test(session.id) ||
    !Number.isSafeInteger(session.size) ||
    session.size <= 0 ||
    !Object.hasOwn(movieFormats, session.mime)
  )
    throw Error(tr('Could not read the video.'));
  if (typeof file === 'string') {
    nativeMovieURL(file, false);
    if (!bridge) throw Error(tr('Could not read the video.'));
  } else if (
    !(file instanceof Blob) ||
    file.size !== session.size ||
    filmSource(file)?.mime !== session.mime
  ) {
    throw Error(tr('Could not read the video.'));
  }
  const controller = new AbortController();
  const { signal } = controller;
  let timer, pending;
  // Ask for the next range while sending the current one. The native
  // publisher consumes its permit before this next request is dispatched.
  // Never read a second slice until the first upload has completed.
  function demand() {
    return Promise.resolve(next(session.id, signal)).then(
      (value) => ({ value }),
      (error) => ({ error })
    );
  }
  async function pump(failures = 0) {
    if (signal.aborted) return;
    let writing = false;
    try {
      const result = await (pending || demand());
      pending = null;
      if (signal.aborted) return;
      if (result.error) throw result.error;
      const request = result.value;
      if (request.idle !== true) {
        const { offset, limit } = movieRange(request, session.size);
        writing = true;
        const sent =
          typeof file === 'string'
            ? bridge({ action: 'watchFeed', id: session.id, offset, limit }, signal)
            : upload(session.id, offset, file.slice(offset, offset + limit), signal);
        pending = demand();
        await sent;
      }
      if (!signal.aborted) timer = setTimeout(pump, request.idle ? 80 : 0);
    } catch (error) {
      if (signal.aborted) return;
      // A seek can retire a request while the previous bytes are in flight.
      if (writing && error.code === 409) {
        timer = setTimeout(pump, 90);
        return;
      }
      if ([401, 403, 404, 409, 410].includes(error.code) || failures >= 3) {
        controller.abort();
        interrupted();
        return;
      }
      timer = setTimeout(() => pump(failures + 1), 300 * 2 ** failures);
    }
  }
  pump();
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

// Selecting a file only opens a muted preview. The confirmation below is
// the sole entry point to sharing bytes. Replacing a preview revokes it.
function sharedMoviePicker({ body, bridge, release, node, action, hint, start, pickNow, resize }) {
  const input = node('input');
  input.type = 'file';
  input.accept = 'video/mp4,video/webm,video/quicktime,.mov,.mp4,.m4v,.webm';
  input.hidden = true;
  const preview = node('video', 'movie-preview');
  preview.muted = true;
  preview.playsInline = true;
  preview.controls = true;
  preview.preload = 'metadata';
  preview.disablePictureInPicture = true;
  preview.hidden = true;
  const summary = node('p', 'ballot-note', tr('Choose an MP4, MOV or WebM video.'));
  summary.setAttribute('role', 'status');
  const choose = action('pick-stream', tr('Choose a video'));
  const share = action('share-stream', tr('Share with participants'));
  share.hidden = true;
  share.disabled = true;
  let closed = false,
    file,
    source;
  function clear(keep = false) {
    preview.onloadedmetadata = preview.onerror = null;
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    preview.hidden = true;
    share.disabled = share.hidden = true;
    choose.className = 'ballot-primary';
    choose.textContent = tr('Choose a video');
    if (typeof file === 'string') {
      if (!keep) release?.();
    } else if (file) URL.revokeObjectURL(file.url);
    file = source = null;
    input.value = '';
  }
  function show(selected) {
    if (!selected || selected.cancelled) return;
    if (closed) {
      if (bridge) release?.(selected.url);
      return;
    }
    resize();
    hint();
    clear();
    const meta = filmSource(selected);
    if (!meta) {
      if (bridge) release?.();
      hint(tr('Choose an MP4, MOV or WebM video.'));
      return;
    }
    source = meta;
    file = bridge
      ? nativeMovieURL(selected.url, false)
      : { local: selected, url: URL.createObjectURL(selected) };
    const failed = () => {
      resize();
      clear();
      summary.textContent = tr('Choose an MP4, MOV or WebM video.');
      hint(tr('This video cannot play here. Try another source.'));
    };
    preview.onerror = failed;
    preview.onloadedmetadata = () => {
      if (
        !Number.isFinite(preview.duration) ||
        preview.duration <= 0 ||
        preview.duration > 604800 ||
        !preview.videoWidth
      )
        return failed();
      resize();
      source.duration = preview.duration;
      // WebKit can leave the poster black until the first decoded frame.
      // This is a muted local preview. The shared clock still starts at zero.
      if (preview.paused && preview.currentTime === 0)
        preview.currentTime = Math.min(0.1, preview.duration / 2);
      summary.textContent = movieFormats[source.mime] + ' · ' + watchTime(source.duration);
      share.disabled = false;
    };
    summary.textContent = tr('Loading…');
    preview.hidden = share.hidden = false;
    choose.className = 'ballot-secondary';
    choose.textContent = tr('Choose another video');
    preview.src = typeof file === 'string' ? file : file.url;
  }
  input.onchange = () => show(input.files?.[0]);
  choose.onclick = async () => {
    if (!bridge) {
      input.value = '';
      input.click();
      return;
    }
    choose.disabled = true;
    // A native picker holds one file descriptor at a time.
    resize();
    clear();
    summary.textContent = tr('Preparing video…');
    try {
      const selected = await bridge({ action: 'watchPick', share: true });
      if (!closed) summary.textContent = tr('Choose an MP4, MOV or WebM video.');
      show(selected);
    } catch {
      if (!closed) {
        summary.textContent = tr('Choose an MP4, MOV or WebM video.');
        hint(tr('Could not read the video.'));
      }
    } finally {
      choose.disabled = false;
    }
  };
  share.onclick = () => {
    if (!source || share.disabled || closed) return;
    preview.pause();
    start({ ...source, position: 0 }, typeof file === 'string' ? file : file.local);
  };
  body.append(
    input,
    preview,
    summary,
    node(
      'p',
      'ballot-note',
      tr(
        'The call server relays the video while you are here. It stays off Drive. Participants can save a copy.'
      )
    ),
    share,
    choose
  );
  // Only an explicit tap on the source row can open the system picker.
  // Restoring an interrupted dismissal must never present it a second time.
  if (bridge && pickNow) choose.click();
  return (keep) => {
    closed = true;
    clear(keep);
  };
}
