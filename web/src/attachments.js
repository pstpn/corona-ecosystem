'use strict';

// Each native chooser owns a single destination. A late selection from an
// earlier picker must never inherit the destination of a newer conversation.
function chooseUpload(_, trigger) {
  if (pendingNavigation || liveWindow?.open || !S.space || uploading) return;
  if (S.space.paused) return notify(tr('This conversation is paused.'));
  const destination = uploadDestination();
  const camera = matchMedia('(any-pointer: coarse)').matches && 'capture' in $('#upload');
  show(
    tr('Attach'),
    `<div class="upload-sources">
      <button type="button" class="btn" data-source="media">${icon('photo')}${tr('Photos and videos')}</button>
      <button type="button" class="btn" data-source="files">${icon('drive')}${tr('Files')}</button>
      ${S.app === 'chat' ? `<button type="button" class="btn" data-source="voice">${icon('mic')}${tr('Voice message')}</button>` : ''}
      ${camera ? `<button type="button" class="btn" data-source="camera">${icon('camera')}${tr('Camera')}</button>` : ''}
    </div>`,
    'attachment-menu'
  );
  if (trigger?.isConnected) {
    popoverOwner = trigger;
    trigger.setAttribute('aria-expanded', 'true');
  }
  if (!document.documentElement.hasAttribute('data-pointer'))
    $('.upload-sources button', modal).focus({ preventScroll: true });
  for (const option of $$('.upload-sources button', modal))
    option.onclick = () => {
      closeModal();
      if (destination !== uploadDestination())
        return notify(tr('The destination changed. Choose the file again.'));
      const source = option.dataset.source;
      if (source === 'voice') return openVoiceRecorder(destination);
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.id = 'upload';
      picker.hidden = true;
      picker.multiple = source !== 'camera';
      if (source === 'media') picker.accept = 'image/*,video/*';
      if (source === 'camera') {
        picker.accept = 'image/*';
        picker.setAttribute('capture', 'environment');
      }
      picker.dataset.destination = destination;
      $('#upload').replaceWith(picker);
      picker.click();
    };
}

function previewAttachments(files, resume) {
  if (!files.length || !S.space || pendingNavigation || modal.open || liveWindow?.open) return;
  if (uploading) return notify(tr('Uploading'));
  if (S.space.paused) return notify(tr('This conversation is paused.'));
  const destination = uploadDestination();
  const target = S.app === 'chat' ? room() : S.rooms[0];
  if (!target) return notify(tr('The destination changed. Choose the file again.'));
  const title = S.space.peer ? S.space.name : S.space.name + ' · #' + target.name;
  show(
    title,
    `<div class="upload-stage"></div>
     <div class="upload-meta">
      <div role="status"><bdi class="trim"></bdi><span></span></div>
      ${tool('remove-upload', tr('Remove attachment'), 'trash')}
     </div>
     <div class="upload-actions">
       <div class="inline">${tool('previous-upload', tr('Previous file'), 'left')}<span></span>${tool('next-upload', tr('Next file'), 'right')}</div>
       <button type="button" class="btn primary" data-accept-upload>${icon('send', 19)}<span></span></button>
     </div>`,
    'attachment-preview'
  );
  const stage = $('.upload-stage', modal);
  const titleNode = $('.upload-meta bdi', modal);
  const info = $('.upload-meta span', modal);
  const remove = $('[data-action=remove-upload]', modal);
  const pager = $('.upload-actions .inline', modal);
  const previous = $('[data-action=previous-upload]', modal);
  const next = $('[data-action=next-upload]', modal);
  const send = $('[data-accept-upload]', modal);
  let index = 0,
    url,
    releaseMedia;
  // Decode a single, visible attachment. Pausing and releasing its local URL
  // on every change also covers Escape, drag dismissal and modal replacement.
  function release() {
    releaseMedia?.();
    releaseMedia = null;
    const media = stage.firstElementChild;
    if (media) {
      media.onerror = null;
      if (media instanceof HTMLMediaElement) {
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
    }
    if (url) URL.revokeObjectURL(url);
    url = null;
  }
  const tooLarge = (file) => file.size > S.info.maxUpload;
  function paint() {
    release();
    const file = files[index];
    const over = tooLarge(file);
    titleNode.textContent = file.name;
    titleNode.title = file.name;
    info.textContent = over ? tr('More than 64 MB') : bytes(file.size);
    info.classList.toggle('red', over);
    pager.hidden = files.length === 1;
    $('span', pager).textContent = index + 1 + ' / ' + files.length;
    previous.disabled = !index;
    next.disabled = index === files.length - 1;
    send.disabled = files.some(tooLarge);
    $('span', send).textContent = tr('Send') + (files.length > 1 ? ' · ' + files.length : '');
    const image = /^image\/(?:avif|gif|heic|heif|jpe?g|png|webp)$/i.test(file.type);
    const video = attachmentVideoType(file);
    const audio = !image && isVoiceFile(file);
    titleNode.hidden = audio && !over;
    stage.hidden = !over && !image && !video && !audio;
    stage.replaceChildren();
    if (over) {
      stage.textContent = tr('The limit is 64 MB per file.');
      return;
    }
    if (stage.hidden) return;
    if (audio) {
      releaseMedia = mountRecordingPreview(stage, file, true);
      return;
    }
    if (video) {
      const selection = files.slice(),
        selected = index;
      stage.innerHTML = videoRow(file);
      releaseMedia = mountAttachmentVideo($('.video-note', stage), file, {
        local: true,
        resume,
        reopen: (state) => {
          if (destination === uploadDestination())
            previewAttachments(selection, { ...state, index: selected });
        },
      }).release;
      resume = null;
      return;
    }
    const media = document.createElement('img');
    media.alt = file.name;
    media.onerror = () => {
      if (media.parentElement !== stage) return;
      release();
      stage.textContent = tr('Preview unavailable');
    };
    stage.append(media);
    url = URL.createObjectURL(file);
    media.src = url;
  }
  const step = (delta) => {
    if (index + delta < 0 || index + delta >= files.length) return;
    index += delta;
    paint();
    if (document.activeElement?.disabled || document.activeElement === document.body)
      (delta > 0 ? previous : next).focus({ preventScroll: true });
  };
  previous.onclick = () => step(-1);
  next.onclick = () => step(1);
  remove.onclick = () => {
    files.splice(index, 1);
    if (!files.length) return closeModal();
    index = Math.min(index, files.length - 1);
    paint();
  };
  send.onclick = () => {
    if (!modal.open || send.disabled || !files.length) return;
    send.disabled = true;
    const batch = files.slice();
    closeModal();
    if (destination !== uploadDestination() || pendingNavigation || liveWindow?.open)
      return notify(tr('The destination changed. Choose the file again.'));
    if (S.space?.paused) return notify(tr('This conversation is paused.'));
    uploadFiles(batch).catch(report);
  };
  disposeDialog = () => {
    release();
    files.length = 0;
    send.onclick = remove.onclick = previous.onclick = next.onclick = null;
  };
  index = resume?.index ?? Math.max(0, files.findIndex(tooLarge));
  paint();
}

// Use the content of this paste event only. Ordinary text (including a rich
// clipboard's plain-text alternative) keeps the platform's editing behavior.
document.addEventListener('paste', (event) => {
  if (
    event.defaultPrevented ||
    !event.target.matches?.('.composer textarea') ||
    modal.open ||
    liveWindow?.open
  )
    return;
  const data = event.clipboardData;
  if (!data?.files.length || data.getData('text/plain')) return;
  event.preventDefault();
  previewAttachments([...data.files]);
});
