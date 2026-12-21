'use strict';

// Frames come from the system picker in the native mobile client. The only
// outbound path is the room's existing WebRTC presentation track.
function createDisplaySource() {
  let nextToken = 0;
  let current = null;
  function end(token, failed = false) {
    const source = current;
    if (!source || token !== source.token) return;
    current = null;
    clearTimeout(source.timeout);
    source.canvas.width = source.canvas.height = 0;
    if (source.track) {
      source.track.stop();
      source.track.dispatchEvent(new Event('ended'));
    } else if (failed) source.reject(Error(tr('Screen sharing is unavailable.')));
    else source.resolve(null);
  }

  window.screenEnded = end;
  window.screenFrame = async (token, jpeg) => {
    const source = current;
    if (!source || token !== source.token) return false;
    const image = new Image();
    image.src = 'data:image/jpeg;base64,' + jpeg;
    await image.decode();
    if (source !== current) return false;
    const canvas = source.canvas;
    if (image.width !== canvas.width || image.height !== canvas.height) {
      canvas.width = image.width;
      canvas.height = image.height;
    }
    const context = canvas.getContext('2d', { alpha: false });
    context.drawImage(image, 0, 0);
    if (!source.track) {
      clearTimeout(source.timeout);
      const [track] = canvas.captureStream(12).getVideoTracks();
      if (!track) return false;
      source.track = track;
      context.drawImage(image, 0, 0);
      source.resolve(track);
    }
    source.track.requestFrame?.();
    return true;
  };

  return {
    start() {
      if (current) return Promise.resolve(null);
      const token = ++nextToken;
      return new Promise((resolve, reject) => {
        // Some system pickers disappear without firing their dismissal callback.
        // Settle pending UI and stop native work even if no frame ever arrives.
        const timeout = setTimeout(() => {
          if (current?.token !== token || current.track) return;
          end(token);
          bridge({ action: 'screenStop', token }).catch(() => {});
        }, 15000);
        current = { token, resolve, reject, timeout, canvas: document.createElement('canvas') };
        bridge({ action: 'screenStart', token })
          .then((accepted) => {
            if (!accepted) end(token, true);
          })
          .catch(() => end(token, true));
      });
    },
    stop() {
      if (!current) return;
      const { token } = current;
      end(token);
      bridge({ action: 'screenStop', token }).catch(() => {});
    },
  };
}

const nativeDisplay =
  (window.webkit?.messageHandlers?.corona || window.CoronaAndroid) &&
  HTMLCanvasElement.prototype.captureStream
    ? createDisplaySource()
    : null;
