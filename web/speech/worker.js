'use strict';

// This worker only requests public, versioned artifacts. It never receives a
// file URL, a session token, a room identifier or any server credentials.
const revision = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';
const originURL = 'https://raw.githubusercontent.com/dkaraush/tinyasr/' + revision + '/models/';
const engineDigest = 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7';
const models = [
  {
    name: 'silero_vad.onnx.gz',
    size: 1936861,
    unpacked: 2204103,
    sha: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  },
  {
    name: 'en-ru-uk.tzf.gz',
    size: 33400935,
    unpacked: 38257705,
    sha: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
  },
  {
    name: 'tinylid.bin.gz',
    size: 3878012,
    unpacked: 4443098,
    sha: '3c5a84e8ef21c8245f07a9fe1f3ea2c0bf1366b2a2db7ecc26668d491ecf8e79',
  },
];
const languages = ['ru', 'en', 'uk'];
const sampleRate = 16000;
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
let runtime, recognizer, detector, db;
const problem = (code) => Object.assign(new Error(code), { code });
const send = (type, extra = {}) => self.postMessage({ type, ...extra });

async function valid(buffer, sha) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return [...digest].map((v) => v.toString(16).padStart(2, '0')).join('') === sha;
}

// The only persisted data is a set of publicly available compressed weights.
// A file is usable only after its size and digest are rechecked on load.
// An interrupted write, full disk or private window cannot block inference.
let cachePort;
async function openModels() {
  if (cachePort || db) return;
  try {
    db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('corona-speech-pack', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('weights');
      r.onsuccess = () => resolve(r.result);
      r.onblocked = r.onerror = () => reject(problem('storage'));
    });
    db.onversionchange = () => {
      db.close();
      db = null;
    };
  } catch {}
}

// A detached Apple WebView can leave a large IndexedDB write pending.
// Send only model blocks on a private port, with one outstanding request.
async function bundledStorage(method, index, value) {
  const size = models[index]?.size || 0;
  const ask = (offset, block) =>
    new Promise((resolve) => {
      cachePort.onmessage = ({ data }) => resolve(data);
      cachePort.postMessage({ method, index, size, offset, block }, block ? [block] : []);
    });
  if (method !== 'get' && method !== 'put') return ask(0);
  const bytes = method === 'get' ? new Uint8Array(size) : null;
  const step = 384 * 1024;
  for (let offset = 0; offset < size; offset += step) {
    const reply = await ask(offset, bytes ? undefined : value.slice(offset, offset + step));
    if (!reply) return;
    if (bytes) {
      if (reply.byteLength !== Math.min(step, size - offset)) return;
      bytes.set(new Uint8Array(reply), offset);
    }
  }
  return bytes?.buffer;
}

async function stored(method, key, value) {
  try {
    if (cachePort)
      return await bundledStorage(
        method,
        models.findIndex((m) => m.sha === key),
        value
      );
    if (!db) return;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('weights', method === 'put' || method === 'clear' ? 'readwrite' : 'readonly');
      const store = tx.objectStore('weights');
      const request =
        method === 'put'
          ? store.put(value, key)
          : method === 'clear' || method === 'count'
            ? store[method]()
            : store[method](key);
      const timer = setTimeout(() => {
        try {
          tx.abort();
        } catch {}
        reject(problem('storage'));
      }, 3000);
      tx.oncomplete = () => {
        clearTimeout(timer);
        resolve(request.result);
      };
      tx.onabort = tx.onerror = () => {
        clearTimeout(timer);
        reject(problem('storage'));
      };
    });
  } catch {}
}

async function download(model, prior) {
  const controller = new AbortController();
  const total = models.reduce((sum, m) => sum + m.size, 0);
  let progress = -1,
    offset = 0;
  let timer;
  const reset = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 30000);
  };
  reset();
  try {
    const response = await fetch(originURL + model.name, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw problem('network');
    const reader = response.body.getReader();
    const bytes = new Uint8Array(model.size);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > bytes.length - offset) throw problem('checksum');
      reset();
      bytes.set(value, offset);
      offset += value.length;
      const percent = Math.floor((100 * (prior + offset)) / total);
      if (percent !== progress) {
        send('download', { percent });
        progress = percent;
      }
    }
    if (offset !== model.size || !(await valid(bytes.buffer, model.sha))) throw problem('checksum');
    await stored('put', model.sha, bytes.buffer);
    return bytes.buffer;
  } catch (error) {
    controller.abort();
    if (error.code === 'checksum') throw error;
    throw problem('network');
  } finally {
    clearTimeout(timer);
  }
}
function reserve(size) {
  const address = runtime.tinyasr_alloc(size);
  if (!address) throw problem('memory');
  return { address, size, free: () => runtime.tinyasr_dealloc(address, size) };
}
function putString(text) {
  const bytes = encoder.encode(text + '\0');
  const temp = reserve(bytes.length);
  new Uint8Array(runtime.memory.buffer, temp.address, bytes.length).set(bytes);
  return temp;
}
function readString(pointer) {
  const bytes = new Uint8Array(runtime.memory.buffer);
  const end = bytes.indexOf(0, pointer);
  if (!pointer || end < 0) throw problem('engine');
  return decoder.decode(bytes.subarray(pointer, end));
}
async function unpack(index, allowDownload) {
  const spec = models[index];
  let data = await stored('get', spec.sha, spec.size);
  if (!(data instanceof ArrayBuffer) || data.byteLength !== spec.size || !(await valid(data, spec.sha))) {
    if (!allowDownload) throw problem('setup');
    const prior = models.slice(0, index).reduce((sum, m) => sum + m.size, 0);
    data = await download(spec, prior);
  }
  // Inflate straight into WASM memory, avoiding a second unpacked model.
  const space = reserve(spec.unpacked);
  try {
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > space.size - offset) throw problem('checksum');
      new Uint8Array(runtime.memory.buffer, space.address + offset, value.length).set(value);
      offset += value.length;
    }
    if (offset !== space.size) throw problem('checksum');
    return space;
  } catch (error) {
    space.free();
    throw error;
  }
}
async function available() {
  if (
    !self.isSecureContext ||
    !crypto.subtle ||
    typeof DecompressionStream === 'undefined' ||
    typeof WebAssembly === 'undefined'
  )
    throw problem('unsupported');
  await openModels();
  for (const model of models) if (!(await stored('getKey', model.sha))) return false;
  return true;
}

async function prepare(allowDownload, wasm) {
  if (!(await available()) && !allowDownload) throw problem('setup');
  if (recognizer && detector && !allowDownload) return;
  if (!runtime) {
    const code =
      wasm || (await (await fetch('tinyasr.wasm', { credentials: 'omit', redirect: 'error' })).arrayBuffer());
    if (!(await valid(code, engineDigest))) throw problem('checksum');
    const result = await WebAssembly.instantiate(code, { env: { now: () => performance.now() / 1000 } });
    runtime = result.instance.exports;
    if (runtime.tinyasr_version() !== 10) throw problem('engine');
  }
  const vad = await unpack(0, allowDownload);
  try {
    if (!recognizer) {
      const model = await unpack(1, allowDownload);
      const error = reserve(256);
      try {
        recognizer = runtime.tinyasr_load(
          model.address,
          model.size,
          vad.address,
          vad.size,
          error.address,
          error.size
        );
        if (!recognizer) throw problem('engine');
      } finally {
        model.free();
        error.free();
      }
    }
    const lid = await unpack(2, allowDownload);
    try {
      const handle = runtime.tinylid_load(lid.address, lid.size);
      if (!handle || runtime.tinylid_set_vad(handle, vad.address, vad.size) !== 0) throw problem('engine');
      detector = handle;
    } finally {
      lid.free();
    }
  } finally {
    vad.free();
  }
}

// A language hint avoids detection. Otherwise examine short windows of
// speech, skipping silence, and reuse the result for the entire recording.
function detect(pcm) {
  const pool = putString(languages.join(','));
  const name = reserve(32);
  const buffer = reserve(Math.min(pcm.length, 12 * sampleRate) * 4);
  try {
    for (let i = 0; i < pcm.length; i += buffer.size / 4) {
      const samples = pcm.subarray(i, i + buffer.size / 4);
      new Float32Array(runtime.memory.buffer, buffer.address, samples.length).set(samples);
      const rc = runtime.tinylid_detect(
        detector,
        buffer.address,
        samples.length,
        pool.address,
        name.address,
        name.size,
        0
      );
      if (rc === 1) return readString(name.address);
      if (rc < 0) throw problem('engine');
    }
    throw problem('silent');
  } finally {
    buffer.free();
    name.free();
    pool.free();
  }
}

function transcribe(pcm, hint) {
  if (!(pcm instanceof Float32Array) || !pcm.length || pcm.length > sampleRate * 600) throw problem('format');
  const language = languages.includes(hint) ? hint : detect(pcm);
  if (!languages.includes(language)) throw problem('format');
  const lang = putString(language),
    error = reserve(256);
  const file = runtime.tinyasr_file_new(recognizer, lang.address, 4, error.address, error.size);
  lang.free();
  error.free();
  if (!file) throw problem('engine');
  const step = sampleRate * 4;
  const buffer = reserve(Math.min(pcm.length, step) * 4);
  const words = [];
  const drain = () => {
    for (let cursor; (cursor = runtime.tinyasr_file_next(file));) {
      const part = JSON.parse(readString(cursor));
      for (const word of part) {
        if (!word.text) continue;
        if (words.length && !word.join) words.push(' ');
        words.push(word.text);
      }
    }
  };
  try {
    for (let i = 0; i < pcm.length; i += step) {
      const chunk = pcm.subarray(i, i + step);
      new Float32Array(runtime.memory.buffer, buffer.address, chunk.length).set(chunk);
      runtime.tinyasr_file_push(file, buffer.address, chunk.length);
      drain();
      if (pcm.length > step)
        send('recognizing', {
          percent: Math.min(
            99,
            Math.floor((runtime.tinyasr_file_position(file) * sampleRate * 100) / pcm.length)
          ),
        });
    }
    runtime.tinyasr_file_finish(file);
    drain();
    const text = words.join('').trim();
    if (!text) throw problem('silent');
    return { language, text };
  } finally {
    new Uint8Array(runtime.memory.buffer, buffer.address, buffer.size).fill(0);
    pcm.fill(0);
    buffer.free();
    runtime.tinyasr_file_free(file);
  }
}

let busy = false;
self.onmessage = async ({ data }) => {
  if (busy) return;
  if (data.type === 'cache' && !cachePort && !db) {
    cachePort = data.port;
    return;
  }
  busy = true;
  try {
    if (data.type === 'status') {
      send((await available()) ? 'installed' : 'missing');
    } else if (data.type === 'install') {
      await prepare(true, data.wasm);
      if (!(await available())) throw problem('storage');
      send('installed');
    } else if (data.type === 'prepare') {
      await prepare(false, data.wasm);
      send('ready');
    } else if (data.type === 'recognize' && recognizer && detector) {
      send('result', transcribe(data.pcm, data.language));
    } else if (data.type === 'forget') {
      await openModels();
      await stored('clear');
      if ((await stored('count')) !== 0) throw problem('storage');
      send('cleared');
    } else throw problem('engine');
  } catch (error) {
    const code = [
      'network',
      'unsupported',
      'checksum',
      'memory',
      'engine',
      'format',
      'silent',
      'setup',
      'storage',
    ].includes(error?.code)
      ? error.code
      : 'engine';
    send('error', { code });
  } finally {
    busy = false;
  }
};
