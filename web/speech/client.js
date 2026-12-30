'use strict';

// One recognizer at a time. Decode on the browser's audio thread and transfer
// the mono buffer to a worker, never through an HTTP endpoint.
class SpeechSession {
  constructor(createWorker = () => ({ worker: new Worker('/speech/worker.js') })) {
    this.createWorker = createWorker;
  }

  close() {
    clearTimeout(this.idle);
    this.job?.abort();
    this.job = null;
    this.worker?.terminate();
    this.worker = null;
  }

  async run({ read, language = 'auto', operation = 'transcribe', progress = () => {}, onSamples }) {
    if (this.job) this.close();
    clearTimeout(this.idle);
    const job = new AbortController();
    this.job = job;
    const { signal } = job;
    try {
      let wasm;
      if (!this.worker) {
        const created = this.createWorker();
        this.worker = created.worker;
        wasm = created.wasm;
      }
      const exchange = (message, transfer = []) => this.exchange(message, transfer, progress, signal);
      if (operation === 'status' || operation === 'forget') return await exchange({ type: operation });
      progress({ type: 'preparing' });
      if (operation === 'install') return await exchange({ type: 'install', wasm }, wasm ? [wasm] : []);
      if (operation !== 'transcribe' || !read) throw { code: 'engine' };
      await exchange({ type: 'prepare', wasm }, wasm ? [wasm] : []);
      signal.throwIfAborted();
      progress({ type: 'reading' });
      const sample = await read(signal);
      signal.throwIfAborted();
      const pcm = await decodeSpeech(sample.blob || sample, signal, sample.duration);
      signal.throwIfAborted();
      onSamples?.(pcm);
      progress({ type: 'recognizing', percent: 0 });
      return await exchange({ type: 'recognize', language, pcm }, [pcm.buffer]);
    } catch (error) {
      signal.throwIfAborted();
      if (error.name === 'AbortError') throw error;
      // The bundled runtime is transferred, not copied. Recreate it after
      // a first-use prompt or an engine failure before another request.
      if (['setup', 'engine', 'memory', 'storage', 'unsupported'].includes(error.code)) this.close();
      return { type: 'error', code: typeof error.code === 'string' ? error.code : 'engine' };
    } finally {
      if (job === this.job) {
        this.job = null;
        if (operation === 'forget' || operation === 'status') this.close();
        else this.idle = setTimeout(() => this.close(), 45000);
      }
    }
  }

  exchange(message, transfer, progress, signal) {
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      let timer;
      function settle(value, failed = false) {
        clearTimeout(timer);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        signal.removeEventListener('abort', cancel);
        if (failed) reject(value);
        else resolve(value);
      }
      const cancel = () => settle(new DOMException('Cancelled', 'AbortError'), true);
      const fail = () => {
        if (this.worker === worker) this.worker = null;
        worker.terminate();
        settle({ code: 'engine' }, true);
      };
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(fail, 90000);
      };
      signal.addEventListener('abort', cancel, { once: true });
      worker.onmessage = ({ data }) => {
        reset();
        if (data.type === 'download' || data.type === 'recognizing') {
          progress(data);
          return;
        }
        settle(data, data.type === 'error');
      };
      worker.onerror = worker.onmessageerror = fail;
      reset();
      try {
        worker.postMessage(message, transfer);
      } catch {
        fail();
      }
    });
  }
}

async function recordingDuration(blob, signal) {
  const source = URL.createObjectURL(blob);
  try {
    const audio = new Audio();
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(NaN), 1200);
      const cancel = () => finish(NaN, true);
      function finish(seconds, aborted = false) {
        audio.onloadedmetadata = audio.onerror = null;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        audio.removeAttribute('src');
        audio.load();
        if (aborted) reject(new DOMException('Cancelled', 'AbortError'));
        else resolve(seconds);
      }
      signal.addEventListener('abort', cancel, { once: true });
      audio.preload = 'metadata';
      audio.onloadedmetadata = () => finish(audio.duration);
      audio.onerror = () => finish(NaN);
      audio.src = source;
    });
  } finally {
    URL.revokeObjectURL(source);
  }
}

async function decodeSpeech(blob, signal, seconds) {
  if (!(blob instanceof Blob) || !blob.size || blob.size > 64 * 1024 * 1024) throw { code: 'format' };
  if (!globalThis.OfflineAudioContext) throw { code: 'unsupported' };
  // Check duration before expanding compressed audio. Streamed WebM may
  // have no duration, so the decoded buffer is always checked again.
  const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : await recordingDuration(blob, signal);
  if (Number.isFinite(duration) && duration > 600) throw { code: 'long' };
  signal.throwIfAborted();
  try {
    const bytes = await blob.arrayBuffer();
    signal.throwIfAborted();
    const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
    signal.throwIfAborted();
    if (decoded.duration > 600) throw { code: 'long' };
    if (!decoded.length) throw { code: 'format' };
    if (decoded.numberOfChannels === 1 && decoded.sampleRate === 16000) return decoded.getChannelData(0);
    // Let Web Audio downmix stereo and handle native sample-rate differences.
    const mono = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const input = mono.createBufferSource();
    input.buffer = decoded;
    input.connect(mono.destination);
    input.start();
    const result = await mono.startRendering();
    return result.getChannelData(0);
  } catch (error) {
    if (error.name === 'AbortError' || error.code === 'long') throw error;
    throw { code: 'format' };
  }
}
