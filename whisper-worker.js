// Offline speech recognition: Whisper running locally via transformers.js +
// ONNX Runtime Web (WebGPU when available, otherwise WebAssembly on the CPU).
// Model files are downloaded once from Hugging Face and cached by the browser;
// after that no network is needed. Audio never leaves this machine.
import { pipeline, env } from './vendor/transformers.min.js';

const VENDOR = new URL('./vendor/', import.meta.url).href;
env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = false;   // it would load the runtime from a blob: URL, which extension CSP forbids
env.backends.onnx.wasm.wasmPaths = {
  mjs: VENDOR + 'ort-wasm-simd-threaded.asyncify.mjs',
  wasm: VENDOR + 'ort-wasm-simd-threaded.asyncify.wasm',
};
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;

let asr = null;
let loadedModel = '';
let info = null;            // { device, dtype }
let loading = null;         // Promise while a model is loading

const post = (m) => self.postMessage(m);

async function gpuInfo() {
  try {
    if (!navigator.gpu) return null;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    return { f16: adapter.features.has('shader-f16') };
  } catch {
    return null;
  }
}

// Candidate (device, dtype) combinations, best first. If a combination fails
// (unsupported op, missing file, out of memory) we try the next one.
function candidates(model, gpu) {
  const big = /large|medium/.test(model);
  const list = [];
  if (gpu) {
    if (gpu.f16) list.push({ device: 'webgpu', dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' } });
    if (!big || !gpu.f16) list.push({ device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' } });
  }
  if (!big) {
    list.push({ device: 'wasm', dtype: 'q8' });
    list.push({ device: 'wasm', dtype: 'fp32' });
  }
  return list;
}

async function load(model) {
  if (asr && loadedModel === model) return info;
  if (asr) { try { await asr.dispose(); } catch {} asr = null; loadedModel = ''; }

  const gpu = await gpuInfo();
  const tries = candidates(model, gpu);
  if (!tries.length) {
    throw new Error('This model needs a GPU with WebGPU support. Pick "Small" or "Base" instead.');
  }
  let lastErr = null;
  for (const c of tries) {
    try {
      post({ type: 'status', text: `Loading Whisper (${c.device === 'webgpu' ? 'GPU' : 'CPU'})…` });
      const p = await pipeline('automatic-speech-recognition', model, {
        device: c.device,
        dtype: c.dtype,
        progress_callback: (e) => {
          if (e.status === 'progress' && e.total) post({ type: 'progress', file: e.file, loaded: e.loaded, total: e.total });
        },
      });
      post({ type: 'status', text: c.device === 'webgpu' ? 'Preparing GPU (first time can take a minute)…' : 'Preparing…' });
      // Warm-up run compiles GPU shaders so the first real sentence isn't slow.
      await p(new Float32Array(16000), { max_new_tokens: 4 });
      asr = p;
      loadedModel = model;
      info = { device: c.device, dtype: typeof c.dtype === 'string' ? c.dtype : `${c.dtype.encoder_model}/${c.dtype.decoder_model_merged}` };
      return info;
    } catch (err) {
      const msg = String(err && err.message || err);
      if (/failed to fetch|networkerror|network error|err_internet|load failed/i.test(msg)) {
        throw new Error("Couldn't download the model from huggingface.co. An internet connection is needed for the first download only.");
      }
      lastErr = err;
      post({ type: 'status', text: `Whisper ${c.device === 'webgpu' ? 'GPU' : 'CPU'} setup failed, trying another option…` });
    }
  }
  throw lastErr || new Error('Could not load Whisper');
}

async function transcribe(audio, language) {
  const opts = { task: 'transcribe', return_timestamps: false, max_new_tokens: 220 };
  if (language) opts.language = language;
  if (audio.length > 30 * 16000) { opts.chunk_length_s = 30; opts.stride_length_s = 5; }
  const out = await asr(audio, opts);
  const r = Array.isArray(out) ? out[0] : out;
  return (r && r.text ? r.text : '').trim();
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'load') {
    loading = load(m.model);
    try {
      const i = await loading;
      post({ type: 'loaded', model: m.model, ...i });
    } catch (err) {
      post({ type: 'loadError', model: m.model, message: String(err && err.message || err) });
    } finally {
      loading = null;
    }
  } else if (m.type === 'run') {
    try {
      if (loading) await loading;
      if (!asr) throw new Error('Whisper model not loaded');
      const t0 = performance.now();
      const text = await transcribe(m.audio, m.language);
      post({ type: 'result', id: m.id, text, ms: Math.round(performance.now() - t0) });
    } catch (err) {
      post({ type: 'runError', id: m.id, message: String(err && err.message || err) });
    }
  }
};
