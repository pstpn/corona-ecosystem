'use strict';

// Frames come from the system picker in the native mobile client. The only
// outbound path is the room's existing WebRTC presentation track.
function createDisplaySource(kind = 'screen') {
  let nextToken = 0;
  let current = null;
  function failure(code) {
    if (kind === 'camera') return tr('Device unavailable. Choose another way to join.');
    if (code === 'simulator') return tr('To share your screen, open the call on an iPhone or iPad.');
    if (code === 'requiresUpdate')
      return tr('Screen sharing requires iOS 27 or later and an updated Corona app.');
    if (code === 'restricted')
      return tr('Screen recording is unavailable. Check device restrictions and try again.');
    return tr('Screen sharing is unavailable.');
  }
  function end(token, failed = false, code) {
    const source = current;
    if (!source || token !== source.token) return;
    current = null;
    clearTimeout(source.timeout);
    source.image.removeAttribute('src');
    source.canvas.width = source.canvas.height = 0;
    if (source.track) {
      source.track.stop();
      source.track.dispatchEvent(new Event('ended'));
    }
    if (failed) source.reject(Error(failure(code)));
    else source.resolve(null);
  }

  function stop(token, failed = false) {
    if (current?.token !== token) return;
    end(token, failed);
    bridge({ action: kind + 'Stop', token }).catch(() => {});
  }

  window[kind + 'Ended'] = end;
  window[kind + 'Frame'] = async (token, jpeg, generation, reduction) => {
    const source = current;
    if (!source || token !== source.token) return false;
    // A clear can overtake both native JPEG encoding and an awaited decode.
    // Older bridges omit the generation and still invalidate a pending decode.
    generation ??= source.generation;
    if (generation < source.generation) return true;
    const { image, canvas, context } = source;
    if (!jpeg || generation > source.generation) {
      source.generation = generation;
      source.revision++;
      source.decoding = false;
      image.removeAttribute('src');
    }
    if (source.decoding) return true;
    const revision = source.revision;
    try {
      if (!jpeg) {
        if (source.track) {
          context.fillStyle = '#0b0c11';
          context.fillRect(0, 0, canvas.width, canvas.height);
          source.track.requestFrame?.();
        }
        return true;
      }
      source.decoding = true;
      image.src = 'data:image/jpeg;base64,' + jpeg;
      await image.decode();
      if (source !== current) return false;
      if (revision !== source.revision) return true;
      // The camera can encode smaller JPEGs while sharing. Preserve the
      // capture geometry so existing WebRTC senders never scale twice.
      const factor = kind === 'camera' && reduction === 2 ? 2 : 1;
      const width = image.naturalWidth * factor;
      const height = image.naturalHeight * factor;
      if (width !== canvas.width) canvas.width = width;
      if (height !== canvas.height) canvas.height = height;
      const first = !source.track;
      if (first) {
        source.track = canvas.captureStream(kind === 'camera' ? 24 : 12).getVideoTracks()[0];
        if (!source.track) throw Error('Missing capture track');
      }
      context.drawImage(image, 0, 0, width, height);
      source.track.requestFrame?.();
      if (first) {
        clearTimeout(source.timeout);
        source.resolve(source.track);
      }
      return true;
    } catch {
      if (source !== current) return false;
      if (revision !== source.revision) return true;
      stop(token, true);
      return false;
    } finally {
      if (revision === source.revision) source.decoding = false;
    }
  };

  return {
    setCompact(track, compact) {
      const input = current;
      if (kind !== 'camera' || !input || input.track !== track || input.compact === compact) return;
      input.compact = compact;
      bridge({ action: 'cameraProfile', token: input.token, compact })
        .catch(() => false)
        .then((ok) => {
          if (!ok && input === current && input.compact === compact) input.compact = null;
        });
    },
    start(facing) {
      if (current) return Promise.resolve(null);
      if (!HTMLCanvasElement.prototype.captureStream) return Promise.reject(Error(failure()));
      const token = ++nextToken;
      return new Promise((resolve, reject) => {
        // Some system pickers disappear without firing their dismissal callback.
        // Settle pending UI and stop native work even if no frame ever arrives.
        const timeout = setTimeout(() => {
          if (current?.token !== token || current.track) return;
          stop(token);
        }, 15000);
        const canvas = document.createElement('canvas');
        current = {
          token,
          resolve,
          reject,
          timeout,
          canvas,
          // Both native feeds hand every painted frame to the WebRTC
          // encoder. Prefer readback-friendly storage for these canvases
          // without changing how the UI or the speaking rings are drawn.
          context: canvas.getContext('2d', { alpha: false, willReadFrequently: true }),
          image: new Image(),
          generation: 0,
          revision: 0,
          compact: false,
          decoding: false,
        };
        bridge({ action: kind + 'Start', token, facing })
          .then((accepted) => {
            if (!accepted) end(token, true);
          })
          .catch((error) => end(token, true, error.code));
      });
    },
    stop() {
      if (current) stop(current.token);
    },
  };
}

function nativeDisplay() {
  return window.webkit?.messageHandlers?.corona ||
    (window.CoronaAndroid && HTMLCanvasElement.prototype.captureStream)
    ? createDisplaySource()
    : null;
}
const nativeCamera =
  window.webkit?.messageHandlers?.corona && HTMLCanvasElement.prototype.captureStream
    ? createDisplaySource('camera')
    : null;
