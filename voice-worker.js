// Speaker voiceprints, computed locally (WavLM speaker-verification model via transformers.js).
// Input: a short clip of one person speaking (16 kHz mono). Output: a 512-number voiceprint.
// Clips of the same person give voiceprints that point in a similar direction (high cosine
// similarity). The model downloads once from Hugging Face and is cached; audio never leaves the PC.
import { AutoProcessor, AutoModelForXVector, env } from './vendor/transformers.min.js';

const VENDOR = new URL('./vendor/', import.meta.url).href;
env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = false;   // would load the runtime from a blob: URL, which extension CSP forbids
env.backends.onnx.wasm.wasmPaths = {
  mjs: VENDOR + 'ort-wasm-simd-threaded.asyncify.mjs',
  wasm: VENDOR + 'ort-wasm-simd-threaded.asyncify.wasm',
};
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.proxy = false;

const MODEL = 'Xenova/wavlm-base-plus-sv';
let processor = null;
let model = null;
let loading = null;
const post = (m) => self.postMessage(m);

async function load() {
  if (model) return;
  if (loading) return loading;
  loading = (async () => {
    const progress_callback = (e) => {
      if (e.status === 'progress' && e.total) post({ type: 'progress', file: e.file, loaded: e.loaded, total: e.total });
    };
    try { processor = await AutoProcessor.from_pretrained(MODEL, { progress_callback }); }
    catch (err) {
      if (/failed to fetch|networkerror|network error|load failed/i.test(String(err && err.message || err))) {
        throw new Error("Couldn't download the voice model from huggingface.co (needed once).");
      }
      throw err;
    }
    let lastErr = null;
    for (const dtype of ['q8', 'fp32']) {   // small quantized model first
      try {
        model = await AutoModelForXVector.from_pretrained(MODEL, { dtype, device: 'wasm', progress_callback });
        return;
      } catch (err) {
        const msg = String(err && err.message || err);
        if (/failed to fetch|networkerror|network error|load failed/i.test(msg)) {
          throw new Error("Couldn't download the voice model from huggingface.co (needed once).");
        }
        lastErr = err;
      }
    }
    throw lastErr || new Error('Could not load the voice model');
  })();
  try { await loading; } finally { loading = null; }
}

function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'load') {
    try { await load(); post({ type: 'loaded' }); }
    catch (err) { post({ type: 'loadError', message: String(err && err.message || err) }); }
  } else if (m.type === 'embed') {
    try {
      await load();
      const inputs = await processor(m.audio);
      const out = await model(inputs);
      const emb = out.embeddings || out.last_hidden_state || Object.values(out)[0];
      post({ type: 'embedding', id: m.id, embedding: normalize(emb.data) });
    } catch (err) {
      post({ type: 'embedError', id: m.id, message: String(err && err.message || err) });
    }
  }
};
