'use strict';

// The native chat owns authentication and chooses the post. This page only
// sees a short-lived request number, language choice and the audio bytes.
(() => {
  const post = (id, message) => {
    const host = window.webkit?.messageHandlers?.speech || window.CoronaSpeechHost;
    host.postMessage(JSON.stringify({ id, ...message }));
  };
  const decode = (encoded) => {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded);
    const raw = atob(encoded);
    const array = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) array[i] = raw.charCodeAt(i);
    return array;
  };
  const source = new Blob([document.getElementById('worker').textContent], { type: 'text/javascript' });
  const url = URL.createObjectURL(source);
  function encode(block) {
    const bytes = new Uint8Array(block);
    if (bytes.toBase64) return bytes.toBase64();
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }
  const session = new SpeechSession(() => {
    const worker = new Worker(url);
    const storage = window.webkit?.messageHandlers?.speechPack;
    if (storage) {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = async ({ data }) => {
        const { method, index, offset, size, block } = data;
        try {
          const value = await storage.postMessage({
            id: active?.id,
            method,
            index,
            offset,
            size,
            chunk: block ? encode(block) : '',
          });
          if (method === 'get' && typeof value === 'string') {
            const result = decode(value).buffer;
            port1.postMessage(result, [result]);
          } else port1.postMessage(value);
        } catch {
          port1.postMessage(null);
        }
      };
      worker.postMessage({ type: 'cache', port: port2 }, [port2]);
    }
    return { worker, wasm: decode(document.getElementById('runtime').textContent.trim()).buffer };
  });
  let active;
  function cancel() {
    active = null;
    session.close();
  }
  function read(job, signal) {
    return new Promise((resolve, reject) => {
      const blocks = [];
      let size = 0,
        timer;
      const fail = () => {
        clearTimeout(timer);
        blocks.length = 0;
        reject({ code: 'file' });
      };
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(fail, 60000);
      };
      signal.addEventListener('abort', fail, { once: true });
      job.feed = (chunk, duration) => {
        if (typeof chunk !== 'string' || chunk.length > 262144) return fail();
        if (chunk === '') {
          clearTimeout(timer);
          signal.removeEventListener('abort', fail);
          job.feed = null;
          if (!size) return fail();
          resolve({ blob: new Blob(blocks), duration });
          blocks.length = 0;
        } else {
          const bytes = decode(chunk);
          size += bytes.length;
          if (size > 64 * 1024 * 1024) return fail();
          blocks.push(bytes);
          reset();
        }
        return true;
      };
      reset();
      post(job.id, { type: 'read' });
    });
  }
  window.coronaSpeech = {
    begin(id, language, operation) {
      if (active) cancel();
      const job = { id };
      active = job;
      const progress = (data) => {
        if (active === job) post(id, data);
      };
      const done = (result) => {
        if (active !== job) return;
        active = null;
        post(id, result);
      };
      session
        .run({
          read: operation === 'transcribe' ? (signal) => read(job, signal) : null,
          language,
          operation,
          progress,
        })
        .then(done, () => done({ type: 'error', code: 'engine' }));
    },
    feed(id, chunk, duration) {
      return active?.id === id && active.feed?.(chunk, duration) === true;
    },
    cancel(id) {
      if (active?.id === id) cancel();
    },
  };
  window.addEventListener('pagehide', () => {
    cancel();
    URL.revokeObjectURL(url);
  });
  post(0, { type: 'ready' });
})();
