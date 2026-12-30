'use strict';

// Playing the built-in example never reads the selected message. The only
// operation that can contact the model host is the explicit install action.
function speechExample(control) {
  const language = lang === 'ru' ? 'ru' : 'en';
  const audio = new Audio();
  audio.preload = 'none';
  audio.src = '/speech/sample-' + language + '.mp3';
  const cover = speechArt($('.speech-wave canvas', modal), audio);
  let live = true;
  const reflect = (event) => {
    if (!live) return;
    const active = reflectPlayback(control, audio, event);
    const label = active ? tr('Pause example') : tr('Play example');
    control.setAttribute('aria-label', label + ' · ' + tr('Meet me at seven?'));
    control.setAttribute('aria-pressed', String(active));
  };
  reflect();
  audio.onplay = audio.onplaying = audio.onpause = audio.onended = audio.onerror = reflect;
  const interrupt = () => {
    audio.pause();
    reflect();
  };
  control.onclick = () => {
    if (audio.paused || audio.ended) {
      stopVoicePlayback();
      if (audio.ended) audio.currentTime = 0;
      audio.play().catch((error) => {
        reflect();
        if (live && error.name !== 'AbortError') notify(tr('Couldn’t load the recording.'));
      });
    } else interrupt();
  };
  const pause = () => {
    if (document.hidden) interrupt();
  };
  document.addEventListener('corona-call-audio', interrupt);
  document.addEventListener('visibilitychange', pause);
  return {
    conceal(hidden) {
      cover.pause(hidden);
      if (hidden) interrupt();
    },
    destroy() {
      interrupt();
      live = false;
      cover.destroy();
      document.removeEventListener('visibilitychange', pause);
      document.removeEventListener('corona-call-audio', interrupt);
      audio.onplay = audio.onplaying = audio.onpause = audio.onended = audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
    },
  };
}

function speechSettings(id, trigger, returnToVideo) {
  const note = trigger?.closest('.voice-note');
  const fromMedia = note || returnToVideo;
  const scope = note && draftKey();
  const valid = () =>
    note?.isConnected && S.user && draftKey() === scope && S.files.some((file) => file.id === id);
  if (activeSpeech) cancelSpeech();
  stopVoicePlayback();
  pauseAttachmentVideo();
  show(
    tr('Voice to text'),
    `<div class="speech-scene">
       <div class="speech-wave"><canvas aria-hidden="true"></canvas></div>
       <button type="button" class="speech-example">
         ${playbackDisc('example-icon')}<span>${tr('Meet me at seven?')}</span>
       </button>
       <section class="speech-info" id="speech-info" hidden>
         <p>${tr('Recognition runs on this device.')}</p>
         <p>${tr('Russian, English and Ukrainian.')}</p>
         <p>${tr('Speech pack')} · ${tr('39 MB')}</p>
         <p>${tr('Only the language pack downloads from GitHub.')}</p>
         <button type="button" data-pack="forget" hidden>${icon('trash', 19)}${tr('Remove speech pack')}</button>
       </section>
       <div class="speech-footer">
         <p class="pack-state" role="status" hidden></p>
         <div class="pack-actions"></div>
       </div>
    </div>`,
    'speech-preferences'
  );

  const scene = $('.speech-scene', modal),
    title = $('#modal-heading', modal),
    header = $('header', modal);
  title.setAttribute('aria-label', tr('Voice to text'));
  title.innerHTML = `<span>${tr('Voice')}</span> <em>${tr('to text')}</em>`;
  scene.prepend(title);
  header.innerHTML = `<button type="button" data-action="${fromMedia ? 'close' : 'settings'}">${icon('left', 22)}${returnToVideo ? tr('Back') : note ? tr('Open chat') : tr('Account')}</button>
    <button type="button" data-speech-info aria-label="${tr('About transcription')}" aria-expanded="false" aria-controls="speech-info" title="${tr('About transcription')}">${icon('info', 24)}</button>`;
  title.focus({ preventScroll: true });
  const status = $('.pack-state', scene),
    controls = $('.pack-actions', scene);
  const info = $('.speech-info', scene),
    details = $('[data-speech-info]', header);
  const forget = $('[data-pack=forget]', info);
  const example = $('.speech-example', scene);
  const player = speechExample(example);
  let current = null,
    open = true,
    hasPack = false;
  const setStatus = (message) => {
    status.hidden = !message;
    status.textContent = message;
  };
  function explain(visible) {
    player.conceal(visible);
    example.hidden = visible;
    info.hidden = !visible;
    scene.toggleAttribute('data-info', visible);
    details.setAttribute('aria-expanded', String(visible));
    const label = visible ? tr('Close') : tr('About transcription');
    details.title = label;
    details.setAttribute('aria-label', label);
    details.innerHTML = icon(visible ? 'close' : 'info', 24);
    if (sheetMotion.moves())
      (visible ? info : example).animate(
        [
          { opacity: 0.3, transform: 'translateY(4px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: sheetMotion.time('response'), easing: sheetMotion.ease }
      );
  }
  details.onclick = () => explain(info.hidden);
  function choose(action, label, glyph, handler) {
    const item = document.createElement('button');
    item.type = 'button';
    item.dataset.pack = action;
    item.innerHTML = (glyph ? icon(glyph, 21) : '') + '<span>' + esc(label) + '</span>';
    item.onclick = handler;
    controls.append(item);
    return item;
  }
  const cancel = () => {
    if (!current) return;
    current = null;
    speechReader.close();
  };
  function rest(message = '') {
    const keyboard = controls.contains(document.activeElement);
    controls.replaceChildren();
    forget.hidden = !hasPack;
    setStatus(message);
    const primary = hasPack
      ? choose('done', tr('Done'), 'check', () => (fromMedia ? closeModal() : settings()))
      : choose('install', tr('Download pack · 39 MB'), 'download', () => run('install'));
    if (keyboard) primary.focus({ preventScroll: true });
  }
  forget.onclick = () => {
    if (current || !hasPack) return;
    forget.hidden = true;
    setStatus(tr('Remove the speech pack from this device?'));
    controls.replaceChildren();
    const no = choose('keep', tr('Cancel'), '', () => {
      rest();
      forget.focus({ preventScroll: true });
    });
    choose('remove', tr('Remove'), '', () => run('forget'));
    no.focus({ preventScroll: true });
  };
  async function run(operation) {
    if (!open || current) return;
    const job = {};
    current = job;
    const keyboard = controls.contains(document.activeElement);
    controls.replaceChildren();
    setStatus('');
    let meter;
    if (operation === 'install') {
      if (!info.hidden) explain(false);
      meter = choose('cancel', tr('Cancel') + ' · 0%', 'close', () => {
        cancel();
        rest();
      });
      meter.setAttribute('aria-label', tr('Cancel download'));
      if (keyboard) meter.focus({ preventScroll: true });
    } else {
      const busy = choose('busy', tr('Preparing speech recognition…'), 'clock', null);
      busy.disabled = true;
    }
    const result = await speechReader
      .run({
        operation,
        progress: ({ type, percent }) => {
          if (current !== job || !meter || type !== 'download') return;
          meter.style.setProperty('--completed', String(percent / 100));
          $('span', meter).textContent = tr('Cancel') + ' · ' + percent + '%';
          meter.setAttribute('aria-label', tr('Cancel download') + ' · ' + percent + '%');
        },
      })
      .catch(() => ({ code: 'engine' }));
    if (!open || current !== job) return;
    current = null;
    if (result.type === 'installed') {
      hasPack = true;
      if (operation === 'install' && returnToVideo) closeModal();
      else if (operation === 'install' && valid()) {
        closeModal();
        readTranscript(note, id);
      } else rest(tr('The pack is on this device.'));
    } else if (result.type === 'cleared' || result.type === 'missing') {
      hasPack = false;
      rest(result.type === 'cleared' ? tr('Speech pack removed') : '');
    } else if (operation === 'forget') {
      rest(tr('Couldn’t remove the speech pack.'));
    } else if (result.code === 'unsupported') {
      setStatus(speechProblem(result.code));
      controls.replaceChildren();
      choose('done', tr('Done'), 'check', closeModal);
    } else rest(speechProblem(result.code));
  }
  disposeDialog = (closing) => {
    open = false;
    cancel();
    player.destroy();
    if (closing && returnToVideo) {
      const revision = dialogRevision;
      queueMicrotask(() => {
        if (revision === dialogRevision && !modal.open && !pendingNavigation && !liveWindow?.open)
          returnToVideo(hasPack);
      });
    }
  };
  if (fromMedia) rest();
  else run('status');
}
