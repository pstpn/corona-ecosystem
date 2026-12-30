'use strict';

const voiceRate = 16000;
const voiceLimit = 10 * 60;

function voiceWave(chunks, samples) {
  const header = new DataView(new ArrayBuffer(44));
  const size = samples * 2;
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, size + 36, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true);
  header.setUint32(24, voiceRate, true);
  header.setUint32(28, voiceRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, size, true);
  return new File([header, ...chunks], 'voice.wav', { type: 'audio/wav' });
}

// Keep only the encoded PCM and a 10 ms envelope for immediate preview.
// A ten-minute recording never needs a second decode at the device rate.
function appendVoicePacket(job, { buffer, length }) {
  const view = new DataView(buffer, 0, length);
  if (length) job.chunks.push(view);
  job.samples += length / 2;
  const stride = (voiceRate / 100) * 2;
  for (let i = 0; i < length; i += stride) {
    const end = Math.min(i + stride, length);
    let sum = 0;
    for (let j = i; j < end; j += 2) {
      const sample = view.getInt16(j, true);
      sum += sample * sample;
    }
    const level = ((sum * 2) / (end - i)) ** 0.35;
    job.peaks.push(level);
    job.peak = Math.max(job.peak, level);
  }
}

function openVoiceRecorder(destination) {
  const inCall = () => liveRoom || liveWindow?.open || activeInvite;
  const here = () =>
    S.app === 'chat' &&
    !pendingNavigation &&
    !S.space?.paused &&
    room() &&
    uploadDestination() === destination;
  if (!here() || uploading) return;
  if (inCall()) return notify(tr('Finish the call before recording.'));
  const recipient = S.space.peer ? S.space.name : S.space.name + ' · #' + room().name;
  show(
    tr('Record voice message'),
    `<bdi class="record-recipient trim">${esc(recipient)}</bdi>
     <div class="record-clock" role="timer"><span>0:00</span> / ${voiceTime(voiceLimit)}</div>
     <div class="recording-stage" hidden></div>
     <div role="status" class="record-status"></div>
     <div class="record-actions">
       <button type="button" class="btn bare" data-record="cancel">${tr('Cancel')}</button>
       <button type="button" class="btn primary" data-record="start">${icon('mic', 19)}${tr('Start recording')}</button>
       <button type="button" class="btn danger" data-record="stop" hidden>${tr('Stop recording')}</button>
       <button type="button" class="btn bare" data-record="again" hidden>${icon('retry', 17)}${tr('Record again')}</button>
       <button type="button" class="btn primary" data-record="send" hidden>${icon('send', 18)}${tr('Send')}</button>
     </div>`,
    'voice-recorder'
  );
  const events = new AbortController();
  const options = { signal: events.signal };
  const clock = $('.record-clock', modal);
  const elapsed = $('span', clock);
  const status = $('.record-status', modal);
  const stage = $('.recording-stage', modal);
  const action = (name) => $(`[data-record="${name}"]`, modal);
  const start = action('start');
  const stop = action('stop');
  const send = action('send');
  const again = action('again');
  const cancel = action('cancel');
  let active, file, recording, release, transfer, enableSend;

  function display(state, message = '') {
    const review = state === 'review' || state === 'uploading';
    clock.hidden = review;
    stage.hidden = !review;
    cancel.hidden = review;
    start.hidden = review || state === 'recording';
    start.disabled = state === 'pending';
    stop.hidden = state !== 'recording';
    stop.disabled = false;
    send.hidden = again.hidden = !review;
    send.disabled = again.disabled = stage.inert = state === 'uploading';
    status.textContent = message;
  }

  function stopTracks(stream) {
    for (const track of stream?.getTracks() || []) track.stop();
  }

  function releaseMic() {
    const job = active;
    if (!job) return;
    active = null;
    clearTimeout(job.timer);
    stopTracks(job.stream);
    if (job.node) {
      job.node.port.onmessage = null;
      job.node.port.close();
      job.node.disconnect();
    }
    job.source?.disconnect();
    job.context?.close().catch(() => {});
  }

  function resetCapture(message = '') {
    clearTimeout(enableSend);
    releaseMic();
    release?.();
    release = file = recording = null;
    stage.replaceChildren();
    elapsed.textContent = '0:00';
    display('idle', message);
    start.focus({ preventScroll: true });
  }

  function finish(job) {
    if (active !== job) return;
    releaseMic();
    if (!here() || document.hidden || inCall()) return closeModal();
    if (!job.samples || !job.peak) return resetCapture(tr('No sound recorded. Try again.'));
    file = voiceWave(job.chunks, job.samples);
    job.chunks.length = 0;
    display('review');
    recording = {
      duration: job.samples / voiceRate,
      peaks: Float32Array.from(job.peaks, (level) => level / job.peak),
    };
    release = mountRecordingPreview(stage, file, true, recording);
    // A second tap on Stop must not send a new clip as the sheet resizes.
    send.disabled = true;
    enableSend = setTimeout(() => {
      send.disabled = false;
    }, 380);
    $('.voice-play', stage).focus({ preventScroll: true });
  }

  function stopRecording() {
    if (!active?.node || stop.disabled) return;
    const job = active;
    stop.disabled = true;
    clearTimeout(job.timer);
    job.node.port.postMessage('stop');
    stopTracks(job.stream);
    // A suspended audio device may never acknowledge the final partial packet.
    job.timer = setTimeout(() => finish(job), 500);
  }

  async function begin() {
    if (events.signal.aborted || active || transfer || file) return;
    if (!here() || document.hidden) return closeModal();
    if (inCall()) return resetCapture(tr('Finish the call before recording.'));
    display('pending');
    pauseAttachmentVideo();
    stopVoicePlayback();
    const unavailable = tr('Microphone unavailable. Check access and try again.');
    const failed = tr('Recording failed. Try again.');
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode)
      return resetCapture(unavailable);
    const job = { chunks: [], peaks: [], samples: 0, peak: 0 };
    active = job;
    const fail = () => {
      if (active === job) resetCapture(failed);
    };
    try {
      const context = (job.context = new AudioContext());
      // Ask only from the user's button press. A permission prompt can outlive
      // the dialog, or even a subsequent attempt in a different conversation.
      await Promise.all([
        context.resume(),
        context.audioWorklet.addModule('/speech/voice-pcm.js'),
        navigator.mediaDevices
          .getUserMedia({ audio: { channelCount: { ideal: 1 } }, video: false })
          .then((stream) => {
            if (active !== job) return stopTracks(stream);
            job.stream = stream;
            job.timer = setTimeout(fail, 10000);
            stream.getAudioTracks()[0]?.addEventListener('ended', fail, { once: true });
          }),
      ]);
      if (active !== job) return;
      if (!here() || document.hidden || inCall()) return closeModal();
      if (job.stream.getAudioTracks()[0]?.readyState !== 'live') return resetCapture(unavailable);
      job.source = context.createMediaStreamSource(job.stream);
      job.node = new AudioWorkletNode(context, 'voice-pcm', {
        channelCount: 1,
        channelCountMode: 'explicit',
        outputChannelCount: [1],
        processorOptions: { rate: voiceRate, limit: voiceRate * voiceLimit },
      });
      job.node.onprocessorerror = fail;
      job.node.port.onmessage = ({ data }) => {
        if (active !== job) return;
        if (!here() || document.hidden || inCall()) return closeModal();
        appendVoicePacket(job, data);
        elapsed.textContent = voiceTime(job.samples / voiceRate);
        if (data.done) finish(job);
      };
      job.source.connect(job.node).connect(context.destination);
      clearTimeout(job.timer);
      job.timer = setTimeout(stopRecording, voiceLimit * 1000);
      display('recording', tr('Recording…'));
      stop.focus({ preventScroll: true });
    } catch {
      if (active === job) resetCapture(job.stream ? failed : unavailable);
    }
  }

  async function submit() {
    if (!file || send.disabled || uploading || events.signal.aborted) return;
    if (!here() || inCall() || document.hidden) return closeModal();
    if (file.size > S.info.maxUpload) return display('review', tr('More than 64 MB'));
    stopVoicePlayback();
    display('uploading', tr('Uploading'));
    const controller = new AbortController();
    transfer = uploading = controller;
    try {
      const query = new URLSearchParams({ name: file.name, room: S.rid, voice: '1' });
      const { id } = await api(base() + '/files?' + query, 'POST', file, { signal: controller.signal });
      if (!controller.signal.aborted && here()) {
        transfer = null;
        if (Number.isSafeInteger(id)) rememberVoicePeaks(id, recording);
        closeModal();
        refreshSpace().catch(report);
      }
    } catch (error) {
      if (!controller.signal.aborted && here()) display('review', error.message);
    } finally {
      if (uploading === controller) uploading = null;
      transfer = null;
    }
  }

  start.onclick = begin;
  again.onclick = () => {
    if (file && !transfer && !events.signal.aborted) resetCapture();
  };
  stop.onclick = stopRecording;
  send.onclick = submit;
  cancel.onclick = closeModal;
  document.addEventListener('corona-call-audio', closeModal, options);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) return;
      if (active) closeModal();
      else if (file) stopVoicePlayback();
    },
    options
  );
  window.addEventListener('pagehide', closeModal, options);
  disposeDialog = () => {
    events.abort();
    clearTimeout(enableSend);
    releaseMic();
    release?.();
    file = release = recording = null;
    transfer?.abort();
  };
}
