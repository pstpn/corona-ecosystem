'use strict';

// Frames come from the system picker in the native mobile client. The only
// outbound path is the room's existing WebRTC presentation track.
function createDisplaySource(kind = 'screen') {
  let nextToken = 0;
  let current = null;
  function end(token, failed = false) {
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
    if (failed)
      source.reject(
        Error(
          kind === 'camera'
            ? tr('Device unavailable. Choose another way to join.')
            : tr('Screen sharing is unavailable.')
        )
      );
    else source.resolve(null);
  }

  function stop(token, failed = false) {
    if (current?.token !== token) return;
    end(token, failed);
    bridge({ action: kind + 'Stop', token }).catch(() => {});
  }

  window[kind + 'Ended'] = end;
  window[kind + 'Frame'] = async (token, jpeg, generation) => {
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
      if (image.width !== canvas.width) canvas.width = image.width;
      if (image.height !== canvas.height) canvas.height = image.height;
      const first = !source.track;
      if (first) {
        source.track = canvas.captureStream(kind === 'camera' ? 24 : 12).getVideoTracks()[0];
        if (!source.track) throw Error('Missing capture track');
      }
      context.drawImage(image, 0, 0);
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
    start(facing) {
      if (current) return Promise.resolve(null);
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
          context: canvas.getContext('2d', { alpha: false }),
          image: new Image(),
          generation: 0,
          revision: 0,
          decoding: false,
        };
        bridge({ action: kind + 'Start', token, facing })
          .then((accepted) => {
            if (!accepted) end(token, true);
          })
          .catch(() => end(token, true));
      });
    },
    stop() {
      if (current) stop(current.token);
    },
  };
}

const nativeDisplay =
  (window.webkit?.messageHandlers?.corona || window.CoronaAndroid) &&
  HTMLCanvasElement.prototype.captureStream
    ? createDisplaySource()
    : null;
const nativeCamera =
  window.webkit?.messageHandlers?.corona && HTMLCanvasElement.prototype.captureStream
    ? createDisplaySource('camera')
    : null;
