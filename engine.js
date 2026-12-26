// Live Interpreter – background engine (runs in an offscreen document, so it
// keeps going when the side panel is closed).
// Pipeline: tab/mic audio -> AudioWorklet (16 kHz PCM16) -> Gemini Live API
// (gemini-3.5-transcribe-live) -> captions -> translation (Chrome on-device and/or Gemini).
// Offscreen documents can only use chrome.runtime, so storage, tabs and
// overlay injection are delegated to background.js.
'use strict';

const LIVE_MODEL = 'gemini-3.5-transcribe-live';
const WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=';
const GEN_URL = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
const ROTATE_MS = 9 * 60 * 1000;   // Live transcription sessions are capped at 10 min; rotate before that.

let settings = { ...DEFAULTS };

// ---------- state ----------
let running = false;
let audio = null;            // { ctx, node, streams }
let current = null;          // active Live session
let draining = [];
let liveKeyIdx = 0;          // which API key the Live session uses
const liveFailedKeys = new Set();
let startedAt = 0;
let capturedTabId = null;
let capturedTitle = '';
let status = { text: 'Idle', state: '' };
let seq = 0;
const items = [];            // transcript feed: { id, kind:'line'|'sys', time, src, tr, draft, preview, err }
let interim = null;          // { src, tr }

// ---------- messaging ----------
function toPanel(ev, data) {
  chrome.runtime.sendMessage({ to: 'panel', ev, ...data }).catch(() => {});   // panel may be closed
}
function toBg(cmd, data) {
  chrome.runtime.sendMessage({ to: 'bg', cmd, ...data }).catch(() => {});
}

function setStatus(text, state) {
  status = { text, state: state || '' };
  toPanel('status', { status, running, startedAt, info: infoExtra() });
}

function sysMsg(text, isErr) {
  const it = { id: ++seq, kind: 'sys', time: Date.now(), src: text, err: !!isErr };
  items.push(it);
  trimItems();
  toPanel('item', { item: it });
}

function trimItems() {
  if (items.length > 3000) items.splice(0, items.length - 3000);
}

const lines = () => items.filter((i) => i.kind === 'line');

// ---------- audio capture ----------
async function getTabStream(streamId) {
  return navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
}

async function getMicStream() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    toBg('openMicPage');
    throw new Error('Microphone permission needed — allow it in the tab that just opened, then start again.');
  }
}

async function startAudio(streamId) {
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule('pcm-worklet.js');
  const node = new AudioWorkletNode(ctx, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2 });
  const mute = ctx.createGain();
  mute.gain.value = 0;
  node.connect(mute).connect(ctx.destination);   // keeps the worklet pulled

  const streams = [];
  const src = settings.audioSource;
  try {
    if (src === 'tab' || src === 'both') {
      if (!streamId) throw new Error('Click the Live Interpreter icon on the tab you want captioned.');
      const s = await getTabStream(streamId);
      streams.push(s);
      const n = ctx.createMediaStreamSource(s);
      n.connect(node);
      n.connect(ctx.destination);   // tab capture mutes the tab; play it back so you still hear it
      s.getAudioTracks()[0].addEventListener('ended', () => {
        if (running) { sysMsg('Tab audio ended (tab closed or navigated away).'); stop(); }
      });
    }
    if (src === 'mic' || src === 'both') {
      const s = await getMicStream();
      streams.push(s);
      ctx.createMediaStreamSource(s).connect(node);   // not played back (avoids echo)
    }
  } catch (err) {
    streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    ctx.close().catch(() => {});
    throw err;
  }

  let lastLevel = 0;
  node.port.onmessage = (e) => {
    const { pcm, rms } = e.data;
    if (current) current.sendAudio(pcm);
    if (rec && running) recordChunk(pcm);
    vadUpdate(rms);
    const now = Date.now();
    if (now - lastLevel > 150) { lastLevel = now; toPanel('level', { v: rms }); }
  };
  audio = { ctx, node, streams };
}

function stopAudio() {
  if (!audio) return;
  audio.node.port.onmessage = null;
  audio.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  audio.ctx.close().catch(() => {});
  audio = null;
  toPanel('level', { v: 0 });
}

// ---------- Gemini Live transcription session ----------
function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function buildSetup() {
  const iat = { mode: settings.mode };
  iat.languageCodes = settings.source === 'auto' ? [] : [langBcp(settings.source)].filter(Boolean);
  const vocab = (settings.vocab || '').split(/[,、\n]/).map((v) => v.trim()).filter(Boolean).slice(0, 1000);
  if (vocab.length) iat.customVocabulary = vocab;
  return {
    setup: {
      model: `models/${LIVE_MODEL}`,
      generationConfig: { responseModalities: ['TEXT'] },
      inputAudioTranscription: iat,
    },
  };
}

class LiveSession {
  constructor() {
    this.ready = false;
    this.closed = false;
    this.pending = [];
    this.onReady = null;
    this.interimText = '';
    this.interimTr = '';
    const keys = apiKeys(settings);
    this.key = keys[liveKeyIdx % Math.max(1, keys.length)] || '';
    this.ws = new WebSocket(WS_URL + encodeURIComponent(this.key));
    this.ws.onopen = () => this.ws.send(JSON.stringify(buildSetup()));
    this.ws.onmessage = (ev) => this.handle(ev);
    this.ws.onerror = () => {};
    this.ws.onclose = (ev) => this.handleClose(ev);
    this.rotateTimer = setTimeout(() => { if (current === this) rotateSession(); }, ROTATE_MS);
  }

  sendAudio(pcm) {
    if (this.closed) return;
    if (!this.ready) {
      this.pending.push(pcm);
      if (this.pending.length > 30) this.pending.shift();   // keep last ~3 s
      return;
    }
    this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64(pcm), mimeType: 'audio/pcm;rate=16000' } } }));
  }

  async handle(ev) {
    const raw = typeof ev.data === 'string' ? ev.data : await ev.data.text();
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.setupComplete) {
      this.ready = true;
      const buf = this.pending;
      this.pending = [];
      buf.forEach((p) => this.sendAudio(p));
      if (this.onReady) this.onReady();
      return;
    }
    if (msg.goAway) {
      if (current === this) rotateSession();
      return;
    }
    const sc = msg.serverContent;
    if (!sc) return;
    if (sc.interimInputTranscription) this.setInterim(sc.interimInputTranscription.text || '');
    if (sc.inputTranscription) {
      const preview = this.interimTr;
      this.interimTr = '';
      this.setInterim('');
      const text = (sc.inputTranscription.text || '').trim();
      if (text) addFinalLine(text, preview);
    }
  }

  setInterim(text) {
    this.interimText = text;
    if (current !== this) return;
    if (!text) {
      interim = null;
    } else {
      interim = { src: text, tr: this.interimTr || '' };
      scheduleInterimTranslation(this);
    }
    toPanel('interim', { interim });
    pushOverlay();
  }

  endOfSpeech() {
    if (!this.ready || this.closed) return;
    try { this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch {}
  }

  finish() {
    if (this.closed) return;
    clearTimeout(this.rotateTimer);
    try { if (this.ready) this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch {}
    setTimeout(() => this.close(), 4000);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.rotateTimer);
    try { this.ws.close(1000); } catch {}
  }

  handleClose(ev) {
    const wasClosed = this.closed;
    this.closed = true;
    clearTimeout(this.rotateTimer);
    draining = draining.filter((s) => s !== this);
    if (wasClosed || current !== this || !running) return;

    const reason = ev.reason || `code ${ev.code}`;
    if (/key|auth|permission|invalid|quota|billing|exhausted|limit/i.test(reason)) {
      const keys = apiKeys(settings);
      liveFailedKeys.add(this.key);
      const next = keys.find((k) => !liveFailedKeys.has(k));
      if (next) {
        liveKeyIdx = keys.indexOf(next);
        sysMsg(`Live transcription refused on ${keyLabel(this.key)} (${reason}). Switching to ${keyLabel(next)}…`, true);
        current = null;
        setTimeout(() => { if (running && !current) openNewSession(); }, 300);
        return;
      }
      if (!this.ready) {
        sysMsg('Gemini refused the connection on every API key: ' + reason, true);
        stop();
        setStatus('Error — check API keys', 'error');
        return;
      }
    }
    sysMsg('Connection dropped (' + reason + '). Reconnecting…', true);
    current = null;
    setTimeout(() => { if (running && !current) openNewSession(); }, 1000);
  }
}

function openNewSession() {
  const s = makeSession();
  setStatus('Connecting…', 'connecting');
  s.onReady = () => { if (current === s) setStatus(liveLabel(), 'live'); };
  current = s;
}

function rotateSession() {
  if (!running) return;
  const old = current;
  const next = makeSession();
  next.onReady = () => {
    if (!running) return next.close();
    current = next;
    setStatus(liveLabel(), 'live');
    if (old && !old.closed) { draining.push(old); old.finish(); }
  };
  if (!old || old.closed) { current = next; setStatus('Connecting…', 'connecting'); }
}

// ---------- offline speech recognition (Whisper in a worker) ----------
const SR = 16000;
const WHISPER_MAX_SEG = 12 * SR;      // force a cut after 12 s of continuous speech
const WHISPER_MIN_SEG = 0.4 * SR;     // ignore blips shorter than this
// Phrases Whisper tends to invent on silence/music.
const HALLUCINATIONS = [
  /^ご視聴ありがとうございました。?$/, /チャンネル登録/, /^ありがとうございました。?$/,
  /^thank you( for watching)?[.!]?$/i, /^thanks for watching[.!]?$/i, /^(please )?subscribe/i,
  /^字幕/, /^[\s.。、…・♪]*$/, /^[\[(（【].*[\])）】]$/,
];

let whisperWorker = null;
let whisperModel = '';
let whisperInfo = null;            // { device, dtype } once loaded
let whisperLoad = null;            // { model, promise, resolve, reject }
const whisperJobs = new Map();
let whisperJobSeq = 0;
const whisperFiles = new Map();    // download progress per file

function onWhisperMessage(m) {
  if (m.type === 'progress') {
    whisperFiles.set(m.file, { loaded: m.loaded, total: m.total });
    let l = 0, t = 0;
    whisperFiles.forEach((f) => { l += f.loaded; t += f.total; });
    if (t > 0) setStatus(`Downloading Whisper model ${Math.floor((l / t) * 100)}% (${Math.round(t / 1048576)} MB, one time only)`, 'connecting');
  } else if (m.type === 'status') {
    setStatus(m.text, 'connecting');
  } else if (m.type === 'loaded') {
    whisperModel = m.model;
    whisperInfo = { device: m.device, dtype: m.dtype };
    whisperFiles.clear();
    if (whisperLoad && whisperLoad.model === m.model) { whisperLoad.resolve(whisperInfo); whisperLoad = null; }
  } else if (m.type === 'loadError') {
    whisperFiles.clear();
    if (whisperLoad && whisperLoad.model === m.model) { whisperLoad.reject(new Error(m.message)); whisperLoad = null; }
  } else if (m.type === 'result' || m.type === 'runError') {
    const job = whisperJobs.get(m.id);
    whisperJobs.delete(m.id);
    if (!job) return;
    if (m.type === 'result') job.resolve(m.text); else job.reject(new Error(m.message));
  }
}

function getWhisperWorker() {
  if (!whisperWorker) {
    whisperWorker = new Worker('whisper-worker.js', { type: 'module' });
    whisperWorker.onmessage = (e) => onWhisperMessage(e.data);
    whisperWorker.onerror = (e) => {
      const err = new Error('Whisper worker crashed: ' + (e.message || 'unknown error'));
      whisperJobs.forEach((j) => j.reject(err));
      whisperJobs.clear();
      if (whisperLoad) { whisperLoad.reject(err); whisperLoad = null; }
      whisperWorker = null;
      whisperModel = '';
      whisperInfo = null;
    };
  }
  return whisperWorker;
}

function loadWhisper(model) {
  if (whisperModel === model && whisperInfo) return Promise.resolve(whisperInfo);
  if (whisperLoad && whisperLoad.model === model) return whisperLoad.promise;
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  if (whisperLoad) whisperLoad.reject(new Error('Switched to another Whisper model'));
  whisperLoad = { model, promise, resolve, reject };
  whisperModel = '';
  whisperInfo = null;
  getWhisperWorker().postMessage({ type: 'load', model });
  return promise;
}

function runWhisper(audio, language) {
  const id = ++whisperJobSeq;
  return new Promise((resolve, reject) => {
    whisperJobs.set(id, { resolve, reject });
    getWhisperWorker().postMessage({ type: 'run', id, audio, language }, [audio.buffer]);
  });
}

function concatChunks(chunks, len) {
  const out = new Float32Array(len);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function cleanWhisperText(text) {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t || HALLUCINATIONS.some((re) => re.test(t))) return '';
  return t;
}

// Same interface as LiveSession: sendAudio / endOfSpeech / finish / close / onReady.
// Splits the audio into phrases at pauses; each finished phrase becomes a caption line,
// and the phrase in progress is re-transcribed about once a second for the grey preview.
class WhisperSession {
  constructor() {
    this.ready = false;
    this.closed = false;
    this.finishing = false;
    this.onReady = null;
    this.interimText = '';
    this.interimTr = '';
    this.language = settings.source === 'auto' ? null : whisperLang(settings.source);
    this.preroll = [];
    this.seg = [];
    this.segLen = 0;
    this.segId = 0;
    this.speaking = false;
    this.speechRun = 0;
    this.silenceRun = 0;
    this.noise = 0.01;
    this.busy = false;
    this.queue = [];
    this.lastInterimAt = 0;

    loadWhisper(settings.whisperModel)
      .then(() => {
        if (this.closed) return;
        this.ready = true;
        if (this.onReady) this.onReady();
        this.pump();
      })
      .catch((err) => {
        if (this.closed) return;
        sysMsg('Whisper could not start: ' + err.message, true);
        if (current === this) { stop(); setStatus('Whisper error — see message', 'error'); }
      });
  }

  sendAudio(pcm) {
    if (this.closed || this.finishing) return;
    const i16 = new Int16Array(pcm);
    const f = new Float32Array(i16.length);
    let sum = 0;
    for (let i = 0; i < i16.length; i++) { const v = i16[i] / 32768; f[i] = v; sum += v * v; }
    const rms = Math.sqrt(sum / f.length);
    this.noise = rms < this.noise ? this.noise * 0.7 + rms * 0.3 : this.noise * 1.003 + 0.00001;
    const loud = rms > Math.max(0.012, this.noise * 2.5);

    if (!this.speaking) {
      this.preroll.push(f);
      if (this.preroll.length > 4) this.preroll.shift();       // keep 400 ms before speech starts
      this.speechRun = loud ? this.speechRun + 1 : 0;
      if (this.speechRun >= 2) {
        this.speaking = true;
        this.segId++;
        this.seg = this.preroll;
        this.segLen = this.seg.reduce((a, c) => a + c.length, 0);
        this.preroll = [];
        this.silenceRun = 0;
      }
      return;
    }

    this.seg.push(f);
    this.segLen += f.length;
    this.silenceRun = loud ? 0 : this.silenceRun + 1;
    const pauseChunks = settings.fastMode ? 6 : 9;              // 600 / 900 ms pause ends a phrase
    if (this.silenceRun >= pauseChunks) this.cut(true);
    else if (this.segLen >= WHISPER_MAX_SEG) this.cut(false);
    else this.maybeInterim();
  }

  cut(ended) {
    let chunks = this.seg;
    if (ended && this.silenceRun > 3) chunks = chunks.slice(0, chunks.length - (this.silenceRun - 3));   // keep 300 ms tail
    const len = chunks.reduce((a, c) => a + c.length, 0);
    const id = this.segId;
    if (len >= WHISPER_MIN_SEG) {
      this.queue.push({ audio: concatChunks(chunks, len), segId: id });
      if (!this.ready && this.queue.length > 6) this.queue.shift();   // model still downloading
    }
    this.seg = [];
    this.segLen = 0;
    this.silenceRun = 0;
    if (ended) { this.speaking = false; this.speechRun = 0; }
    else this.segId++;   // long monologue: keep going in a new segment
    this.pump();
  }

  maybeInterim() {
    if (!this.ready || this.busy || this.queue.length || !whisperInfo || whisperInfo.device !== 'webgpu') return;
    const now = Date.now();
    if (now - this.lastInterimAt < 1000 || this.segLen < SR) return;
    this.lastInterimAt = now;
    const id = this.segId;
    this.busy = true;
    runWhisper(concatChunks(this.seg, this.segLen), this.language)
      .then((text) => {
        const t = cleanWhisperText(text);
        if (!this.closed && this.speaking && this.segId === id && t) this.setInterim(t);
      })
      .catch(() => {})
      .finally(() => { this.busy = false; this.pump(); });
  }

  pump() {
    if (!this.ready || this.busy || !this.queue.length) {
      if (this.finishing && !this.busy && !this.queue.length) this.close();
      return;
    }
    const job = this.queue.shift();
    this.busy = true;
    runWhisper(job.audio, this.language)
      .then((text) => {
        const t = cleanWhisperText(text);
        const preview = this.interimTr;
        this.interimTr = '';
        if (!this.speaking || this.segId !== job.segId) this.setInterim('');
        if (t) addFinalLine(t, preview);
      })
      .catch((err) => sysMsg('Whisper error: ' + err.message, true))
      .finally(() => { this.busy = false; this.pump(); });
  }

  endOfSpeech() { /* phrase detection is handled in sendAudio */ }

  finish() {
    if (this.closed) return;
    if (this.speaking && this.segLen >= WHISPER_MIN_SEG) this.cut(true);
    this.finishing = true;
    this.pump();
  }

  close() {
    this.closed = true;
    this.queue = [];
  }
}
WhisperSession.prototype.setInterim = LiveSession.prototype.setInterim;

// Whisper knows one "zh"; Traditional / Cantonese input still transcribes as Chinese.
function whisperLang(code) {
  if (code === 'zh-Hant' || code === 'yue') return 'zh';
  return code.split('-')[0];
}

function makeSession() {
  return settings.stt === 'whisper' ? new WhisperSession() : new LiveSession();
}

// ---------- transcript lines ----------
function addFinalLine(text, preview) {
  const line = { id: ++seq, kind: 'line', time: Date.now(), src: text, tr: null, draft: preview || '', preview: preview || '' };
  items.push(line);
  trimItems();
  toPanel('item', { item: line });
  pushOverlay();
  if (settings.translateOn) translateLine(line);
}

// pending=true -> a draft (on-device / preview) that may be replaced later.
function setTranslation(line, text, pending) {
  line.draft = text === '…' ? '' : text;
  if (!pending) line.tr = text;
  line.pending = !!pending;
  toPanel('update', { item: line });
  pushOverlay();
}

function dropTranslation(line) {
  line.draft = '';
  line.tr = null;
  line.pending = false;
  line.noTr = true;
  toPanel('update', { item: line });
}

// ---------- on-device translation (Chrome Translator API) ----------
let detector = null;
const translators = new Map();
let chromeWarned = false;

function chromeTranslationAvailable() {
  return 'Translator' in self;
}

async function detectLang(text) {
  if (!('LanguageDetector' in self)) return null;
  if (!detector) detector = await LanguageDetector.create();
  const [best] = await detector.detect(text);
  return best && best.confidence > 0.3 ? best.detectedLanguage : null;
}

async function getTranslator(src, tgt) {
  const key = src + '>' + tgt;
  if (!translators.has(key)) {
    const p = Translator.create({ sourceLanguage: src, targetLanguage: tgt });
    translators.set(key, p);
    p.catch(() => translators.delete(key));
  }
  return translators.get(key);
}

async function translateWithChrome(line) {
  let src = settings.source;
  if (src === 'auto') src = await detectLang(line.src);
  const tgt = settings.target;
  if (!src) return setTranslation(line, '(couldn\'t detect language)', false);
  if (src.split('-')[0] === tgt) return dropTranslation(line);   // already in the target language
  const t = await getTranslator(src.split('-')[0], tgt);
  setTranslation(line, await t.translate(line.src), useGemini());
}

let onDeviceWarned = false;

async function translateLine(line) {
  const chromeOk = chromeTranslationAvailable();
  const gemini = useGemini();
  if (!chromeOk && !gemini) {
    if (!chromeWarned) {
      chromeWarned = true;
      sysMsg(settings.stt === 'whisper'
        ? 'Offline translation needs Chrome\'s built-in translator (Chrome 138+). Showing original text only.'
        : 'Chrome\'s built-in translator isn\'t available here — switch Translation engine to Gemini.', true);
    }
    return;
  }

  // Step 1: instant on-device translation whenever possible.
  if (chromeOk) {
    try {
      setTranslation(line, line.preview || '…', true);
      await translateWithChrome(line);
    } catch (err) {
      if (!onDeviceWarned) {
        onDeviceWarned = true;
        sysMsg('On-device translator not ready (' + err.message + '). Open the panel and press Start once to download the language model.', true);
      }
      if (!gemini && !line.tr) setTranslation(line, '⚠ ' + err.message, false);
    }
    if (!gemini || line.noTr) return;
  } else {
    setTranslation(line, line.preview || '…', true);
  }

  // Step 2 (Gemini engine): upgrade with a context-aware Gemini translation.
  if (!allGeminiExhausted()) {
    geminiQueue.push(line);
    scheduleGemini(chromeOk && line.draft ? GEMINI_UPGRADE_WAIT : 1500);
  } else if (!line.draft) {
    setTranslation(line, '⚠ All free Gemini translation quota used for today', false);
  }
}

// ---------- Gemini translation with free-tier model rotation ----------
const FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-3.6-flash'];
const GEMINI_UPGRADE_WAIT = 8000;
const GEMINI_BATCH_MAX = 10;
const geminiQueue = [];
let geminiTimer = null;
let geminiBusy = false;
let modelBlockedUntil = {};
let geminiUsage = { day: '', count: 0 };
let activeModel = '';
let activeKey = '';
let quotaNoticeShown = false;
let lastGeminiError = '';

function modelChain() {
  const pref = (settings.translateModel || DEFAULT_TRANSLATE_MODEL).trim();
  return [pref, ...FALLBACK_MODELS.filter((m) => m !== pref)];
}
const keyId = (key) => key.slice(-6);
const keyLabel = (key) => 'key ' + (apiKeys(settings).indexOf(key) + 1);
// Every (model, key) pair has its own free-tier quota. Prefer the best model on any key
// before falling back to a weaker model.
function availableCombos(models) {
  const now = Date.now();
  const keys = apiKeys(settings);
  const out = [];
  for (const model of models || modelChain()) {
    for (const key of keys) {
      if (!(modelBlockedUntil[keyId(key) + '|' + model] > now)) out.push({ model, key });
    }
  }
  return out;
}
function allGeminiExhausted() {
  return useGemini() && availableCombos().length === 0;
}
function blockCombo({ model, key }, ms, reason) {
  modelBlockedUntil[keyId(key) + '|' + model] = Date.now() + ms;
  toBg('persist', { data: { modelBlockedUntil } });
  const next = availableCombos()[0];
  if (ms > 5 * 60 * 1000) {
    const hrs = Math.max(1, Math.round(ms / 3600000));
    sysMsg(`${model} (${keyLabel(key)}): ${reason} — paused ~${hrs}h. ` +
      (next ? `Switching to ${next.model} (${keyLabel(next.key)}).` : 'No free quota left on any key today; using on-device translation only.'), !next);
  }
}
function countRequest() {
  const day = new Date().toDateString();
  if (geminiUsage.day !== day) geminiUsage = { day, count: 0 };
  geminiUsage.count++;
  toBg('persist', { data: { geminiUsage } });
}
function parseRetryMs(msg) {
  const m = /retry in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:([\d.]+)s)?/i.exec(msg || '');
  if (!m) return 0;
  return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000;
}
function liveLabel() {
  if (settings.stt !== 'whisper') return 'Live';
  return 'Live · offline' + (whisperInfo ? (whisperInfo.device === 'webgpu' ? ' (GPU)' : ' (CPU)') : '');
}
function useGemini() {
  return settings.engine === 'gemini' && settings.stt !== 'whisper';   // offline mode never calls Gemini
}
function infoExtra() {
  if (settings.stt === 'whisper') return 'Whisper ' + (settings.whisperModel || '').split('/').pop().replace('whisper-', '');
  return settings.translateOn && useGemini() && activeModel
    ? `${activeModel.replace('gemini-', '')}${apiKeys(settings).length > 1 ? ' · ' + keyLabel(activeKey) : ''} · ${geminiUsage.count} req today` : '';
}

function scheduleGemini(ms) {
  if (geminiBusy) return;
  if (geminiQueue.length >= GEMINI_BATCH_MAX) ms = 0;
  if (geminiTimer && ms > 0) return;
  clearTimeout(geminiTimer);
  geminiTimer = setTimeout(flushGemini, ms);
}

async function flushGemini() {
  geminiTimer = null;
  if (!geminiQueue.length) return;
  if (!availableCombos().length) {
    const left = geminiQueue.splice(0);
    left.forEach((l) => { if (!l.tr && !l.draft) setTranslation(l, '⚠ Gemini quota used up for today', false); });
    if (!quotaNoticeShown) { quotaNoticeShown = true; sysMsg('All free Gemini models hit today\'s limit — on-device translation only until they reset.', true); }
    return;
  }
  geminiBusy = true;
  const batch = geminiQueue.splice(0, GEMINI_BATCH_MAX);
  const context = lines().filter((l) => l.id < batch[0].id).slice(-4).map((l) => l.src);
  const target = langName(settings.target);
  const prompt =
    `You are a live interpreter. Translate each numbered caption into natural ${target}. ` +
    `Captions come from speech recognition, so fix obvious recognition slips silently. ` +
    `Use the earlier context to resolve omitted subjects and pronouns. ` +
    `If a caption is already in ${target}, return it unchanged. ` +
    `Return a JSON array of exactly ${batch.length} strings in the same order, nothing else.\n\n` +
    (context.length ? `Earlier context (do not translate):\n${context.join('\n')}\n\n` : '') +
    `Captions:\n` + batch.map((l, i) => `${i + 1}. ${l.src}`).join('\n');

  const r = await geminiRequest(prompt, { type: 'ARRAY', items: { type: 'STRING' } });
  const done = r.ok && Array.isArray(r.data) && r.data.length > 0;
  if (done) batch.forEach((l, i) => { if (r.data[i]) setTranslation(l, r.data[i], false); });
  if (!r.ok && r.transient) {
    geminiQueue.unshift(...batch);
    geminiBusy = false;
    if (r.msg !== lastGeminiError) { lastGeminiError = r.msg; sysMsg('Translation problem — ' + r.msg, true); }
    scheduleGemini(5000);
    setStatus(status.text, status.state);
    return;
  }
  if (!done) {
    batch.forEach((l) => { if (!l.tr && !l.draft) setTranslation(l, '⚠ Gemini quota used up for today', false); });
  }
  geminiBusy = false;
  setStatus(status.text, status.state);   // refresh footer info
  if (geminiQueue.length) scheduleGemini(chromeTranslationAvailable() ? GEMINI_UPGRADE_WAIT : 1500);
}

// Runs one JSON request, rotating through (model, key) pairs on quota/availability errors.
// Returns { ok:true, data, model, key } or { ok:false, transient, msg }.
// Models Google reported as overloaded (503 etc.): skipped briefly on every key.
const overloadedUntil = {};
const isOverload = (status) => status === 500 || status === 502 || status === 503 || status === 504;

async function geminiRequest(prompt, schema, temperature = 0.2, models = null, timeoutMs = 20000) {
  let lastMsg = '';
  let sawOverload = false;
  for (let pass = 0; pass < 2; pass++) {
    const combos = availableCombos(models).filter((c) => !(overloadedUntil[c.model] > Date.now()));
    if (!combos.length && !sawOverload) return { ok: false, transient: false, msg: lastMsg || 'No Gemini quota left on any key today' };
    for (const c of combos) {
      activeModel = c.model;
      activeKey = c.key;
      const r = await callGemini(c.key, c.model, prompt, schema, temperature, timeoutMs);
      if (r.ok) return { ok: true, data: r.data, model: c.model, key: c.key };
      lastMsg = r.msg;
      if (r.status === 429) {
        const wait = parseRetryMs(r.msg) || 60000;
        blockCombo(c, wait, /per day|daily|free_tier_requests/i.test(r.msg) || wait > 600000 ? 'daily free quota used' : 'rate limited');
        continue;
      }
      if (isOverload(r.status)) {           // busy on Google's side: try the next model right away
        overloadedUntil[c.model] = Date.now() + 2 * 60000;
        sawOverload = true;
        continue;
      }
      if (r.status === 400 && /api key|API_KEY/i.test(r.msg) || r.status === 401 || r.status === 403) {
        blockCombo(c, 24 * 3600 * 1000, 'key rejected (' + r.msg.slice(0, 80) + ')');
        continue;
      }
      if (r.status === 404 || r.status === 400) {
        blockCombo(c, 24 * 3600 * 1000, 'not available on this key');
        continue;
      }
      return { ok: false, transient: true, msg: r.msg };
    }
    if (!sawOverload) break;
    // Every model was busy: wait a little and give them one more try.
    await sleep(8000);
    Object.keys(overloadedUntil).forEach((k) => delete overloadedUntil[k]);
  }
  return { ok: false, transient: sawOverload, msg: sawOverload ? 'Gemini is overloaded right now (all models busy). Please try again in a few minutes.' : (lastMsg || 'No Gemini quota left on any key today') };
}

async function callGemini(key, model, prompt, schema, temperature, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    countRequest();
    const res = await fetch(GEN_URL(model), {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature, responseMimeType: 'application/json', responseSchema: schema },
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, status: res.status, msg: `Gemini ${res.status}: ` + (body?.error?.message || res.statusText) };
    }
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('');
    let parsed = null;
    try { parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch {}
    if (parsed == null) return { ok: false, status: 0, msg: 'Gemini returned no usable answer' };
    return { ok: true, data: parsed };
  } catch (err) {
    return { ok: false, status: 0, msg: err.name === 'AbortError' ? 'Gemini request timed out' : 'Network error: ' + err.message };
  } finally {
    clearTimeout(timeout);
  }
}

// ---------- meetings: recording, speaker labels, summary ----------
// While captioning, the meeting audio is written to the browser's own database on this PC
// in 10-second pieces (so nothing large sits in memory, and it survives a crash).
// After Stop it can be uploaded to Gemini's batch transcription model, which labels who
// spoke when (Speaker 1, 2, 3 … — no names). The summary is then written from that
// transcript plus the matching Google Calendar event.
const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
const SUMMARY_MODELS = ['gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
const PART_SEC = 25 * 60;              // diarization is limited to 30 min per request
const MAX_REC_SEC = 3 * 3600;          // stop keeping audio after 3 h
const PIECE_SEC = 10;                  // audio is stored in 10 s pieces
const KEEP_AUDIO_MEETINGS = 5;         // keep audio of the last 5 meetings (and at most 3 days)
const API_ROOT = 'https://generativelanguage.googleapis.com';
let meeting = null;                    // current / last meeting
let rec = null;                        // { meetingId, buf: Int16Array[], bufSamples, samples, full, chain }
let notesBusy = '';                    // '' | 'speakers' | 'summary'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---- audio store (IndexedDB, extension origin, on disk) ----
let audioDbP = null;
const memPieces = new Map();           // fallback if IndexedDB is unavailable: meetingId -> [{idx, samples, blob}]
function audioDb() {
  if (!audioDbP) {
    audioDbP = new Promise((resolve, reject) => {
      const r = indexedDB.open('li-audio', 1);
      r.onupgradeneeded = () => {
        const st = r.result.createObjectStore('pieces', { autoIncrement: true });
        st.createIndex('meeting', 'meetingId');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    }).catch((err) => { console.warn('audio DB unavailable', err); return null; });
  }
  return audioDbP;
}
const idbDone = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });

async function putPiece(piece) {
  const db = await audioDb();
  if (!db) {
    if (!memPieces.has(piece.meetingId)) memPieces.set(piece.meetingId, []);
    memPieces.get(piece.meetingId).push(piece);
    return;
  }
  const tx = db.transaction('pieces', 'readwrite');
  tx.objectStore('pieces').add(piece);
  await idbDone(tx);
}

async function getPieces(meetingId) {
  const db = await audioDb();
  let list = memPieces.get(meetingId) || [];
  if (db) {
    list = await new Promise((res, rej) => {
      const q = db.transaction('pieces').objectStore('pieces').index('meeting').getAll(meetingId);
      q.onsuccess = () => res(q.result || []);
      q.onerror = () => rej(q.error);
    });
  }
  return list.sort((a, b) => a.idx - b.idx);
}

// Drop audio of older meetings (keeps the newest few, none older than 3 days).
async function pruneAudio(keepId) {
  const db = await audioDb();
  if (!db) return;
  const metas = await new Promise((res) => {
    const out = new Map();
    const c = db.transaction('pieces').objectStore('pieces').openCursor();
    c.onsuccess = () => {
      const cur = c.result;
      if (!cur) return res(out);
      const v = cur.value;
      if (!out.has(v.meetingId)) out.set(v.meetingId, { t: v.t || 0, keys: [] });
      out.get(v.meetingId).keys.push(cur.primaryKey);
      cur.continue();
    };
    c.onerror = () => res(out);
  });
  const ids = [...metas.entries()].sort((a, b) => b[1].t - a[1].t);
  const tooOld = Date.now() - 3 * 86400000;
  const drop = ids.filter(([id, m], i) => id !== keepId && (i >= KEEP_AUDIO_MEETINGS || m.t < tooOld));
  if (!drop.length) return;
  const tx = db.transaction('pieces', 'readwrite');
  drop.forEach(([, m]) => m.keys.forEach((k) => tx.objectStore('pieces').delete(k)));
  await idbDone(tx).catch(() => {});
}

const fallbackTitle = () => 'Meeting ' + new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function newMeeting(event) {
  // Title: a real calendar title; else the captioned tab's title (tab audio only); else a
  // placeholder that the summary replaces with a title made from what was discussed.
  const calTitle = event && !genericTitle(event.title) ? event.title : '';
  const tabTitle = capturedTabId != null && settings.audioSource !== 'mic' ? capturedTitle : '';
  meeting = {
    id: Date.now().toString(36),
    title: calTitle || tabTitle || fallbackTitle(),
    autoTitle: !calTitle,
    event: event ? { title: event.title, start: event.start, end: event.end, location: event.location || '', description: (event.description || '').slice(0, 3000) } : null,
    startedAt: Date.now(),
    endedAt: null,
    firstItemId: seq + 1,
    speakers: null,
    summary: null,
  };
  rec = settings.keepAudio ? { meetingId: meeting.id, buf: [], bufSamples: 0, samples: 0, idx: 0, full: false, chain: Promise.resolve() } : null;
  pruneAudio(meeting.id).catch(() => {});
  emitMeeting();
}

function recordChunk(pcm) {
  if (!rec || rec.full) return;
  const a = new Int16Array(pcm);
  rec.buf.push(a);
  rec.bufSamples += a.length;
  rec.samples += a.length;
  if (rec.bufSamples >= PIECE_SEC * SR) flushRec();
  if (rec.samples >= MAX_REC_SEC * SR) {
    rec.full = true;
    flushRec();
    sysMsg('Meeting audio reached 3 hours — later audio won\'t be used for speaker labels (captions continue).');
  }
}

// Move the buffered audio into a Blob piece on disk. Returns a promise for all writes so far.
function flushRec() {
  if (!rec || !rec.bufSamples) return rec ? rec.chain : Promise.resolve();
  const piece = { meetingId: rec.meetingId, idx: rec.idx++, samples: rec.bufSamples, t: Date.now(), blob: new Blob(rec.buf) };
  rec.buf = [];
  rec.bufSamples = 0;
  rec.chain = rec.chain.then(() => putPiece(piece)).catch((err) => {
    console.warn('saving audio piece failed', err);
    if (!memPieces.has(piece.meetingId)) memPieces.set(piece.meetingId, []);
    memPieces.get(piece.meetingId).push(piece);
  });
  return rec.chain;
}

const meetingLines = () => {
  if (!meeting) return [];
  if (meeting.savedLines) return meeting.savedLines.map((l) => ({ time: l.t, src: l.src, tr: l.tr }));
  return lines().filter((l) => l.id >= meeting.firstItemId);
};

function meetingInfo() {
  if (!meeting) return null;
  return {
    id: meeting.id, title: meeting.title, autoTitle: !!meeting.autoTitle, event: meeting.event, startedAt: meeting.startedAt, endedAt: meeting.endedAt,
    speakers: meeting.speakers, summary: meeting.summary, busy: notesBusy, busyText: meeting.busyText || '',
    voiceText: meeting.voiceText || '', voiceErr: !!meeting.voiceErr,
    audioSec: rec && rec.meetingId === meeting.id ? Math.round(rec.samples / SR) : (meeting.audioSec || 0),
    lineCount: meetingLines().length, running,
  };
}

function emitMeeting() {
  toPanel('meeting', { meeting: meetingInfo() });
}

function saveMeeting() {
  if (!meeting) return;
  const rec2 = meetingInfo();
  rec2.lines = meetingLines().map((l) => ({ t: l.time, src: l.src, tr: l.tr || l.draft || '' }));
  delete rec2.busy; delete rec2.busyText; delete rec2.running; delete rec2.voiceText; delete rec2.voiceErr;
  toBg('saveMeeting', { meeting: rec2 });
}

// Re-open a meeting saved in History (after a restart, or to redo its notes).
async function restoreMeeting(record) {
  const pieces = await getPieces(record.id).catch(() => []);
  const samples = pieces.reduce((a, p) => a + p.samples, 0);
  meeting = {
    id: record.id, title: record.title, event: record.event || null, autoTitle: record.autoTitle ?? genericTitle(record.event && record.event.title) ?? true,
    startedAt: record.startedAt, endedAt: record.endedAt || record.startedAt,
    firstItemId: Infinity, savedLines: record.lines || [],
    speakers: record.speakers || null, summary: record.summary || null,
    audioSec: Math.round(samples / SR),
  };
  if (meeting.speakers && meeting.speakers.segments && !meeting.speakers.names) meeting.speakers.names = {};
  rec = samples ? { meetingId: record.id, buf: [], bufSamples: 0, samples, idx: pieces.length, full: true, chain: Promise.resolve() } : null;
}

function notesProblem(what, auto) {
  if (!meeting) return 'No meeting yet — press Start first.';
  if (notesBusy) return 'Already working on it…';
  if (!apiKeys(settings).length) return 'Speaker labels and summaries need a Gemini API key (Settings).';
  if (auto && settings.stt === 'whisper') return 'Offline mode: notes are only made when you ask.';
  return '';
}

async function runNotes(what, auto) {
  const problem = notesProblem(what, auto);
  if (problem) return { ok: false, msg: problem };
  const m = meeting;
  notesBusy = what === 'summary' ? 'summary' : 'speakers';
  m.busyText = 'Preparing…';
  emitMeeting();
  try {
    if (what !== 'summary') {
      notesBusy = 'speakers';
      try {
        if (rec) await flushRec();
        if (rec && rec.meetingId === m.id && rec.samples >= 5 * SR) await labelSpeakers();
        else if (what === 'speakers') m.speakers = { segments: [], error: settings.keepAudio ? 'No audio was saved for this meeting. Meetings recorded before v1.6.1, or older than the last 5, have no audio — Summarize still works from the captions.' : 'Meeting audio wasn\'t kept (turn on "Keep meeting audio" in Settings).' };
      } catch (err) {
        m.speakers = { segments: [], error: 'Speaker labelling failed: ' + err.message };
      }
    }
    if (what !== 'speakers') {
      notesBusy = 'summary';
      m.busyText = 'Writing summary…';
      emitMeeting();
      try { await summarize(); } catch (err) { m.summary = { error: 'Summary failed: ' + err.message }; }
    }
  } finally {
    notesBusy = '';
    m.busyText = '';
    emitMeeting();
    saveMeeting();
    if (what !== 'speakers' && m.summary && m.summary.data && meeting === m) toBg('notesReady', { id: m.id });
  }
  return { ok: true };
}

// ---- speaker labels (Gemini batch transcription with diarization) ----
// A WAV file built from stored audio pieces (Blobs are joined without copying into memory).
function wavFromPieces(pieces, rate) {
  const dataBytes = pieces.reduce((a, p) => a + p.samples * 2, 0);
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, dataBytes, true);
  return new Blob([header, ...pieces.map((p) => p.blob)], { type: 'audio/wav' });
}

async function errText(res) {
  const body = await res.json().catch(() => ({}));
  return `${res.status} ${body?.error?.message || res.statusText || ''}`.trim();
}

async function uploadAudio(key, blob, name) {
  const r1 = await fetch(API_ROOT + '/upload/v1beta/files', {
    method: 'POST',
    headers: {
      'x-goog-api-key': key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(blob.size),
      'X-Goog-Upload-Header-Content-Type': blob.type,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: name } }),
  });
  if (!r1.ok) return { ok: false, status: r1.status, msg: 'Upload failed: ' + (await errText(r1)) };
  const url = r1.headers.get('x-goog-upload-url');
  if (!url) return { ok: false, status: 0, msg: 'Upload failed: no upload address returned' };
  const r2 = await fetch(url, { method: 'POST', headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }, body: blob });
  if (!r2.ok) return { ok: false, status: r2.status, msg: 'Upload failed: ' + (await errText(r2)) };
  let file = (await r2.json().catch(() => ({}))).file;
  for (let i = 0; i < 60 && file && file.state === 'PROCESSING'; i++) {
    await sleep(2000);
    const r = await fetch(`${API_ROOT}/v1beta/${file.name}`, { headers: { 'x-goog-api-key': key } });
    if (r.ok) file = await r.json();
  }
  if (!file || !file.uri) return { ok: false, status: 0, msg: 'Upload failed: no file returned' };
  if (file.state === 'FAILED') return { ok: false, status: 0, msg: 'Gemini could not process the audio file', file };
  return { ok: true, file };
}

function deleteFile(key, name) {
  fetch(`${API_ROOT}/v1beta/${name}`, { method: 'DELETE', headers: { 'x-goog-api-key': key } }).catch(() => {});
}

const secs = (v) => (v == null ? null : typeof v === 'number' ? v : parseFloat(String(v)));
const isCJK = (ch) => /[　-鿿가-힯＀-￯]/.test(ch || '');
function joinWords(words) {
  let out = '';
  for (const w of words) {
    const t = (w.word ?? w.text ?? '').trim();
    if (!t) continue;
    if (out && !(isCJK(out.slice(-1)) && isCJK(t[0])) && !/^[,.!?;:、。！？]/.test(t)) out += ' ';
    out += t;
  }
  return out;
}

// Turns a transcription response into [{ spk, text, start }] runs of one speaker each.
// Accepts per-part speaker labels or per-word labels.
function parseDiarized(data) {
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const segs = [];
  const push = (spk, text, start) => {
    text = (text || '').trim();
    if (!text) return;
    const last = segs[segs.length - 1];
    if (last && last.spk === spk) last.text += (isCJK(last.text.slice(-1)) && isCJK(text[0]) ? '' : ' ') + text;
    else segs.push({ spk: spk || '', text, start });
  };
  for (const p of parts) {
    if (p.thought) continue;
    const at = p.audioTranscription || p.audio_transcription;
    if (!at) { if (p.text) push('', p.text, null); continue; }
    const words = at.words || [];
    const label = at.speakerLabel || at.speaker_label || at.speaker || '';
    if (words.some((w) => w.speakerLabel || w.speaker)) {
      let run = [], spk = null;
      const flush = () => { if (run.length) push(spk, joinWords(run), secs(run[0].startOffset ?? run[0].start_offset)); run = []; };
      for (const w of words) {
        const s = w.speakerLabel || w.speaker || label;
        if (s !== spk) { flush(); spk = s; }
        run.push(w);
      }
      flush();
    } else {
      push(label, p.text || at.text || joinWords(words), words.length ? secs(words[0].startOffset ?? words[0].start_offset) : secs(at.startOffset));
    }
  }
  return segs;
}

async function transcribeFile(key, file) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6 * 60 * 1000);
  try {
    countRequest();
    const res = await fetch(GEN_URL(TRANSCRIBE_MODEL), {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ fileData: { fileUri: file.uri, mimeType: file.mimeType || 'audio/wav' } }] }],
        generationConfig: {
          audioTranscriptionConfig: {
            diarization: true,
            languageCodes: settings.source === 'auto' ? [] : [langBcp(settings.source)].filter(Boolean),
          },
        },
      }),
    });
    if (!res.ok) return { ok: false, status: res.status, msg: 'Gemini ' + (await errText(res)) };
    const segs = parseDiarized(await res.json());
    if (!segs.length) return { ok: false, status: 0, msg: 'No speech found in the recording' };
    return { ok: true, segments: segs };
  } catch (err) {
    return { ok: false, status: 0, msg: err.name === 'AbortError' ? 'Speaker labelling timed out' : 'Network error: ' + err.message };
  } finally {
    clearTimeout(timer);
  }
}

// Upload + transcribe, moving to the next API key on quota or key errors.
// (An uploaded file belongs to the key that uploaded it, so each key re-uploads.)
async function diarizeWithRotation(wav, name) {
  let last = 'No API key has speaker-labelling quota left right now';
  for (const key of apiKeys(settings)) {
    const bid = keyId(key) + '|' + TRANSCRIBE_MODEL;
    if (modelBlockedUntil[bid] > Date.now()) continue;
    let file = null;
    try {
      let up;
      try { up = await uploadAudio(key, wav, name); }
      catch (err) { return { ok: false, msg: 'Network error while uploading the audio: ' + err.message }; }
      file = up.file || null;
      let r = up.ok ? await transcribeFile(key, up.file) : up;
      for (const wait of [10, 30, 60]) {          // Google busy (503 etc.): wait and retry
        if (r.ok || !isOverload(r.status)) break;
        meeting.busyText = `Gemini is busy — retrying speaker labels in ${wait} s…`;
        emitMeeting();
        await sleep(wait * 1000);
        r = up.ok ? await transcribeFile(key, up.file) : await uploadAudio(key, wav, name);
      }
      if (!r.ok && isOverload(r.status)) r = { ...r, msg: 'Gemini is overloaded right now. Press Label speakers again in a few minutes. (' + r.msg + ')' };
      if (r.ok) return r;
      last = r.msg;
      const keyProblem = r.status === 401 || r.status === 403 || (r.status === 400 && /api key/i.test(r.msg));
      if (r.status === 429 || keyProblem) {
        const wait = keyProblem ? 24 * 3600000 : (parseRetryMs(r.msg) || 60000);
        modelBlockedUntil[bid] = Date.now() + wait;
        toBg('persist', { data: { modelBlockedUntil } });
        if (apiKeys(settings).length > 1) sysMsg(`Speaker labels: ${keyLabel(key)} ${keyProblem ? 'was rejected' : 'is out of quota'} — trying the next key.`, true);
        continue;
      }
      return r;
    } finally {
      if (file && file.name) deleteFile(key, file.name);   // don't leave meeting audio on Google's side
    }
  }
  return { ok: false, msg: last };
}

async function labelSpeakers() {
  const m = meeting;
  const pieces = await getPieces(m.id);
  if (!pieces.length) { m.speakers = { segments: [], error: 'No audio is kept for this meeting.' }; return; }
  // Group the 10 s pieces into ≤25 min parts.
  const parts = [];
  let cur = [], curSamples = 0;
  for (const p of pieces) {
    if (curSamples + p.samples > PART_SEC * SR && cur.length) { parts.push(cur); cur = []; curSamples = 0; }
    cur.push(p);
    curSamples += p.samples;
  }
  if (cur.length) parts.push(cur);

  const segments = [];
  let maxN = 0, offsetSec = 0;
  for (let p = 0; p < parts.length; p++) {
    const partSec = parts[p].reduce((a, x) => a + x.samples, 0) / SR;
    m.busyText = `Labelling speakers${parts.length > 1 ? ` (part ${p + 1} of ${parts.length})` : ''} — uploading ${Math.max(1, Math.round(partSec / 60))} min of audio, this can take a few minutes…`;
    emitMeeting();
    const r = await diarizeWithRotation(wavFromPieces(parts[p], SR), `meeting-${m.id}-${p + 1}`);
    if (!r.ok) {
      m.speakers = { segments, parts: parts.length, count: maxN, error: r.msg, at: Date.now() };
      return;
    }
    const map = new Map();
    for (const sg of r.segments) {
      let n = 0;
      if (sg.spk) { if (!map.has(sg.spk)) map.set(sg.spk, map.size + 1); n = map.get(sg.spk); }
      maxN = Math.max(maxN, n);
      segments.push({
        n, speaker: n ? 'Speaker ' + n : '', text: sg.text,
        t: sg.start != null ? m.startedAt + (offsetSec + sg.start) * 1000 : null,
        a: sg.start != null ? offsetSec + sg.start : null,     // seconds into the recording
        part: p + 1,
      });
    }
    offsetSec += partSec;
  }
  m.speakers = { segments, parts: parts.length, count: maxN, at: Date.now(), labelled: maxN > 0, names: {} };
  if (maxN > 0 && settings.voiceId !== false) {
    try { await identifySpeakers(m); } catch (err) { console.warn('voice recognition failed', err); setVoiceText(m, 'Voice recognition failed: ' + err.message, true); }
  }
}

// ---- voice recognition: learn named speakers, find them in later meetings ----
// When the user names "Speaker 2", that speaker's audio is turned into a voiceprint on this PC
// (WavLM speaker-verification model) and saved under the name. After the next labelling,
// each speaker's voiceprint is compared with the saved ones; close matches get the name
// (shown as "likely" until confirmed). Voiceprints never leave the PC.
const VOICE_MATCH = 0.82;      // cosine similarity needed to suggest a name
const VOICE_MARGIN = 0.03;     // … and this much better than the next-best name
const CLIP_MIN = 1.5, CLIP_MAX = 10, VOICE_SEC = 60;
let voiceWorker = null, voiceReady = false, voiceSeq = 0;
const voiceJobs = new Map();
let voiceDbP = null;

function setVoiceText(m, text, isErr) {
  if (!m) return;
  m.voiceText = text || '';
  m.voiceErr = !!isErr;
  if (meeting === m) emitMeeting();
}

function voiceEmbed(audio, onProgress) {
  if (!voiceWorker) {
    voiceWorker = new Worker('voice-worker.js', { type: 'module' });
    voiceWorker.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') { for (const j of voiceJobs.values()) j.onProgress && j.onProgress(d); }
      else if (d.type === 'embedding' || d.type === 'embedError') {
        const j = voiceJobs.get(d.id);
        if (!j) return;
        voiceJobs.delete(d.id);
        if (d.type === 'embedding') { voiceReady = true; j.resolve(d.embedding); } else j.reject(new Error(d.message));
      }
    };
    voiceWorker.onerror = (e) => {
      for (const j of voiceJobs.values()) j.reject(new Error(e.message || 'Voice model crashed'));
      voiceJobs.clear();
      voiceWorker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++voiceSeq;
    voiceJobs.set(id, { resolve, reject, onProgress });
    voiceWorker.postMessage({ type: 'embed', id, audio }, [audio.buffer]);
  });
}

function unit(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}
const cosine = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// Profiles live in IndexedDB on this PC: { id, name, emb: number[512], count, seconds, updatedAt }
function voiceDb() {
  if (!voiceDbP) {
    voiceDbP = new Promise((resolve, reject) => {
      const r = indexedDB.open('li-voices', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('profiles', { keyPath: 'id' });
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return voiceDbP;
}
async function voiceProfiles() {
  const db = await voiceDb();
  return new Promise((res, rej) => {
    const q = db.transaction('profiles').objectStore('profiles').getAll();
    q.onsuccess = () => res(q.result || []);
    q.onerror = () => rej(q.error);
  });
}
async function putProfile(p) {
  const db = await voiceDb();
  const tx = db.transaction('profiles', 'readwrite');
  tx.objectStore('profiles').put(p);
  await idbDone(tx);
}
async function deleteProfile(id) {
  const db = await voiceDb();
  const tx = db.transaction('profiles', 'readwrite');
  tx.objectStore('profiles').delete(id);
  await idbDone(tx);
}

// Same ≤25 min grouping as labelSpeakers, as [{ start, sec }] in seconds.
function partSpans(pieces) {
  const spans = [];
  let start = 0, cur = 0, n = 0;
  for (const p of pieces) {
    if (cur + p.samples > PART_SEC * SR && n) { spans.push({ start, sec: cur / SR }); start += cur / SR; cur = 0; n = 0; }
    cur += p.samples; n++;
  }
  if (n) spans.push({ start, sec: cur / SR });
  return spans;
}

// Where each segment sits in the recording: [{ seg, from, to }] (seconds).
// Uses word timings when the transcript has them; otherwise spreads each part's length over
// its segments by text length and keeps only the middle of each guess.
function segmentTimes(m, spans) {
  const segs = m.speakers.segments;
  const at = (s) => (s.a != null ? s.a : s.t != null ? (s.t - m.startedAt) / 1000 : null);
  const out = [];
  const byPart = new Map();
  segs.forEach((s) => { if (!byPart.has(s.part)) byPart.set(s.part, []); byPart.get(s.part).push(s); });
  for (const [part, list] of byPart) {
    const span = spans[part - 1] || { start: 0, sec: 0 };
    const timed = list.every((s) => at(s) != null);
    if (timed) {
      list.forEach((s, i) => {
        const from = at(s);
        const next = i + 1 < list.length ? at(list[i + 1]) : span.start + span.sec;
        const to = Math.min(next, from + 15, span.start + span.sec);
        out.push({ seg: s, from: from + 0.15, to: to - 0.15 });
      });
    } else {
      const total = list.reduce((a, s) => a + Math.max(1, s.text.length), 0);
      let pos = span.start;
      list.forEach((s) => {
        const len = (span.sec * Math.max(1, s.text.length)) / total;
        out.push({ seg: s, from: pos + len * 0.2, to: pos + len * 0.8, guessed: true });
        pos += len;
      });
    }
  }
  return out;
}

// Read [from, to) seconds of the recording as Float32 samples.
async function readAudio(pieces, from, to) {
  const s0 = Math.max(0, Math.floor(from * SR)), s1 = Math.floor(to * SR);
  const out = new Float32Array(Math.max(0, s1 - s0));
  let pos = 0;
  for (const p of pieces) {
    const a = pos, b = pos + p.samples;
    pos = b;
    if (b <= s0) continue;
    if (a >= s1) break;
    const lo = Math.max(a, s0), hi = Math.min(b, s1);
    const buf = await p.blob.slice((lo - a) * 2, (hi - a) * 2).arrayBuffer();
    const i16 = new Int16Array(buf);
    for (let i = 0; i < i16.length; i++) out[lo - s0 + i] = i16[i] / 32768;
  }
  return out;
}

// One voiceprint per speaker: the average of up to ~60 s of their longest turns.
// Returns Map(key "part:n" -> { emb, seconds }).
async function speakerPrints(m, keys, label) {
  const pieces = await getPieces(m.id);
  if (!pieces.length) return { prints: new Map(), noAudio: true };
  const spans = partSpans(pieces);
  const times = segmentTimes(m, spans);
  const prints = new Map();
  for (const key of keys) {
    const clips = times
      .filter((x) => x.seg.part + ':' + x.seg.n === key && x.to - x.from >= CLIP_MIN)
      .sort((a, b) => (b.to - b.from) - (a.to - a.from));
    let used = 0;
    const embs = [];
    for (const c of clips) {
      if (used >= VOICE_SEC) break;
      const len = Math.min(CLIP_MAX, c.to - c.from);
      const mid = (c.from + c.to) / 2;
      const audio = await readAudio(pieces, mid - len / 2, mid + len / 2);
      if (audio.length < CLIP_MIN * SR) continue;
      setVoiceText(m, `${label} — listening to ${m.speakers.names?.[key]?.name || 'Speaker ' + key.split(':')[1]}…${voiceReady ? '' : ' (first time: downloading the voice model, ~95 MB)'}`);
      const emb = await voiceEmbed(audio, (d) => {
        if (d.total > 5e6) setVoiceText(m, `Downloading the voice model (one time) — ${Math.round((d.loaded / d.total) * 100)}%`);
      });
      embs.push(emb);
      used += len;
    }
    if (!embs.length) continue;
    const sum = new Float32Array(embs[0].length);
    embs.forEach((e) => e.forEach((v, i) => (sum[i] += v)));
    prints.set(key, { emb: unit(sum), seconds: Math.round(used) });
  }
  return { prints, noAudio: false };
}

// Put a name on every segment of one speaker (also updates the summary's "Speaker N" mentions
// when the meeting had a single part, so speaker numbers are unambiguous).
function applyName(m, key, entry) {
  const sp = m.speakers;
  sp.names = sp.names || {};
  const [part, n] = key.split(':').map(Number);
  const prev = sp.names[key] && sp.names[key].name;
  if (entry && entry.name) sp.names[key] = entry; else delete sp.names[key];
  const label = entry && entry.name ? entry.name : 'Speaker ' + n;
  sp.segments.forEach((s) => { if (s.part === part && s.n === n) s.speaker = label; });
  if (m.summary && m.summary.data && (sp.parts || 1) === 1) {
    const from = new RegExp('\\b' + (prev ? prev.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : 'Speaker ' + n) + '\\b', 'g');
    const fix = (v) => (typeof v === 'string' ? v.replace(from, label) : Array.isArray(v) ? v.map(fix) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)])) : v);
    m.summary.data = fix(m.summary.data);
  }
}

// After labelling: suggest names for speakers whose voice matches a saved voiceprint.
async function identifySpeakers(m) {
  const profiles = await voiceProfiles().catch(() => []);
  if (!profiles.length) return;
  const keys = [...new Set(m.speakers.segments.filter((s) => s.n).map((s) => s.part + ':' + s.n))];
  m.busyText = 'Recognising voices…';
  emitMeeting();
  const { prints } = await speakerPrints(m, keys, 'Recognising voices');
  const pairs = [];
  for (const [key, pr] of prints) {
    const scores = profiles.map((p) => ({ p, s: cosine(pr.emb, p.emb) })).sort((a, b) => b.s - a.s);
    const best = scores[0], second = scores[1] ? scores[1].s : -1;
    if (best.s >= VOICE_MATCH && best.s - second >= VOICE_MARGIN) pairs.push({ key, p: best.p, s: best.s });
  }
  pairs.sort((a, b) => b.s - a.s);
  const usedKey = new Set(), usedName = new Set();
  let found = 0;
  for (const x of pairs) {
    const part = x.key.split(':')[0];
    if (usedKey.has(x.key) || usedName.has(part + ':' + x.p.id)) continue;   // one name per speaker per part
    usedKey.add(x.key); usedName.add(part + ':' + x.p.id);
    applyName(m, x.key, { name: x.p.name, likely: true, score: Math.round(x.s * 100) / 100, profile: x.p.id });
    found++;
  }
  setVoiceText(m, found
    ? `Recognised ${found} voice${found === 1 ? '' : 's'} — names marked “?” are guesses; click a name to confirm or correct it.`
    : `No saved voice matched (${profiles.length} known). Click a speaker to name them.`);
}

// The user named a speaker: rename it, then learn the voice under that name.
async function nameSpeaker(m, key, name) {
  name = (name || '').trim().slice(0, 40);
  const sp = m.speakers;
  const was = sp.names[key];
  applyName(m, key, name ? { name, likely: false } : null);
  emitMeeting();
  saveMeeting();
  if (!name) { setVoiceText(m, ''); return; }
  if (settings.voiceId === false) return;
  if (was && !was.likely && was.name === name) return;   // nothing new
  const { prints, noAudio } = await speakerPrints(m, [key], 'Learning the voice');
  const pr = prints.get(key);
  if (!pr) {
    setVoiceText(m, noAudio
      ? `Named “${name}”, but this meeting has no saved audio, so the voice can't be learned. Name speakers in a recent meeting (audio of the last 5 is kept for 3 days).`
      : `Named “${name}”, but they spoke too little to learn the voice.`, true);
    return;
  }
  const profiles = await voiceProfiles();
  const p = profiles.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (p) {
    const w = Math.min(p.count, 9);   // recent meetings keep counting, so the voice can drift
    const old = Float32Array.from(p.emb);
    const merged = new Float32Array(old.length);
    for (let i = 0; i < old.length; i++) merged[i] = old[i] * w + pr.emb[i];
    p.emb = Array.from(unit(merged));
    p.count += 1;
    p.seconds += pr.seconds;
    p.updatedAt = Date.now();
    await putProfile(p);
  } else {
    await putProfile({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, emb: Array.from(pr.emb), count: 1, seconds: pr.seconds, updatedAt: Date.now() });
  }
  if (sp.names[key]) sp.names[key].learned = true;
  setVoiceText(m, `Learned ${name}'s voice from ${pr.seconds} s of audio${p ? ` (now from ${p.count} meetings)` : ''}. ${name} will be recognised in future meetings.`);
  saveMeeting();
}

// ---- summary ----
const NOTES_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    overview: { type: 'STRING' },
    key_points: { type: 'ARRAY', items: { type: 'STRING' } },
    decisions: { type: 'ARRAY', items: { type: 'STRING' } },
    action_items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { task: { type: 'STRING' }, owner: { type: 'STRING' }, due: { type: 'STRING' } }, required: ['task'] } },
    open_questions: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['title', 'overview', 'key_points', 'decisions', 'action_items', 'open_questions'],
};

function meetingTranscript() {
  const sp = meeting.speakers;
  if (sp && sp.segments && sp.segments.length) {
    let part = 1;
    return sp.segments.map((s) => {
      const head = s.part !== part ? `\n[Part ${(part = s.part)} — speaker numbers restart]\n` : '';
      return `${head}${s.speaker || 'Speaker ?'}${s.t ? ' [' + hhmm(s.t) + ']' : ''}: ${s.text}`;
    }).join('\n');
  }
  return meetingLines().map((l) => `[${hhmm(l.time)}] ${l.src}`).join('\n');
}

// After the meeting, ask the background for the calendar event that best overlaps the
// whole meeting (it may have started ±10 min off schedule).
async function refreshMeetingEvent(m) {
  let r = null;
  try { r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'matchEvent', start: m.startedAt, end: m.endedAt || Date.now() }); } catch { r = null; }
  if (!r || r.keep) return;
  const ev = r.event;
  m.event = ev ? { title: ev.title, start: ev.start, end: ev.end, location: ev.location || '', description: (ev.description || '').slice(0, 3000) } : null;
  if (ev && !genericTitle(ev.title)) { m.title = ev.title; m.autoTitle = false; }
}

async function summarize() {
  await refreshMeetingEvent(meeting);
  const transcript = meetingTranscript().trim();
  if (!transcript) { meeting.summary = { error: 'Nothing to summarize yet — no speech was captured.' }; return; }
  const lang = settings.summaryLang || 'en';
  const langText = lang === 'ja' ? 'Japanese' : lang === 'both' ? 'both English (field "en") and Japanese (field "ja")' : 'English';
  const ev = meeting.event;
  const ctx = [
    meeting.autoTitle ? '' : `Meeting: ${meeting.title}`,
    ev && genericTitle(ev.title) ? `Calendar: a "${ev.title}" block from ${hhmm(ev.start)} to ${hhmm(ev.end)} (no details shared)` : '',
    `When: ${new Date(meeting.startedAt).toLocaleString()} (${Math.max(1, Math.round(((meeting.endedAt || Date.now()) - meeting.startedAt) / 60000))} min)`,
    ev && ev.location ? `Location: ${ev.location}` : '',
    ev && ev.description ? `Calendar agenda / description:\n${ev.description}` : '',
  ].filter(Boolean).join('\n');
  const prompt =
    `Write concise, factual meeting notes in ${langText}.\n` +
    `The transcript comes from automatic speech recognition of an in-person meeting, so expect recognition errors; infer the intended meaning, ignore small talk, and never invent facts.\n` +
    (meeting.speakers && meeting.speakers.labelled && Object.keys(meeting.speakers.names || {}).length
      ? `Some speakers are identified by name and the rest are labelled "Speaker 1", "Speaker 2" …; use exactly those names and labels (do not guess other names). For action items, set owner to that name or label if clear, otherwise "".\n`
      : meeting.speakers && meeting.speakers.labelled
      ? `Speakers are anonymous and labelled "Speaker 1", "Speaker 2" …; keep exactly those labels (do not guess names). For action items, set owner to the speaker label if clear, otherwise "".\n`
      : `Speakers are not identified; leave action-item owners "" unless someone is clearly named.\n`) +
    `Use the calendar information as context for terminology and goals. Keep product names, part numbers and figures exactly as said. "due" is "" unless a date or deadline was mentioned.\n` +
    (meeting.autoTitle
      ? `"title": a short, specific meeting title (3–8 words) naming what was actually discussed, e.g. "EMF glove jig tolerance review" — not generic words like "Meeting" or "Discussion".\n\n`
      : `"title": use the meeting title above.\n\n`) +
    `${ctx}\n\nTranscript:\n${transcript.slice(0, 400000)}`;
  const schema = lang === 'both' ? { type: 'OBJECT', properties: { en: NOTES_SCHEMA, ja: NOTES_SCHEMA }, required: ['en', 'ja'] } : NOTES_SCHEMA;
  const r = await geminiRequest(prompt, schema, 0.2, SUMMARY_MODELS, 120000);
  meeting.summary = r.ok
    ? { lang, data: r.data, model: r.model, at: Date.now(), fromSpeakers: !!(meeting.speakers && meeting.speakers.labelled) }
    : { error: r.msg || 'Summary failed' };
  if (r.ok && meeting.autoTitle) {
    const t = (lang === 'both' ? (r.data.en && r.data.en.title) || (r.data.ja && r.data.ja.title) : r.data.title) || '';
    if (t.trim()) meeting.title = t.trim();
  }
}

// ---------- floating captions (drawn by overlay.js, routed by background.js) ----------
let overlayTimer = null;

function overlaySnapshot() {
  const tr = (l) => (settings.translateOn ? (l.tr || l.draft || l.preview || '') : '');
  return {
    type: 'li-overlay',
    show: settings.translateOn ? settings.overlayShow : 'original',
    items: lines().slice(-2).map((l) => ({ src: l.src, tr: tr(l) })),
    interim: interim && { src: interim.src, tr: settings.translateOn ? interim.tr : '' },
    running,
  };
}

function pushOverlay() {
  if (!settings.overlayOn || overlayTimer) return;
  overlayTimer = setTimeout(() => {
    overlayTimer = null;
    if (settings.overlayOn) toBg('overlay', { msg: overlaySnapshot(), tabId: capturedTabId, follow: settings.overlayFollow });
  }, 100);
}

// ---------- speed-ups ----------
function scheduleInterimTranslation(sess) {
  if (!settings.translateOn || !chromeTranslationAvailable()) return;
  if (sess.itBusy) { sess.itAgain = true; return; }
  clearTimeout(sess.itTimer);
  sess.itTimer = setTimeout(() => runInterimTranslation(sess), 250);
}

async function runInterimTranslation(sess) {
  const text = sess.interimText;
  if (!text) return;
  sess.itBusy = true;
  try {
    let src = settings.source;
    if (src === 'auto') src = await detectLang(text);
    if (src && src.split('-')[0] !== settings.target) {
      const t = await getTranslator(src.split('-')[0], settings.target);
      const out = await t.translate(text);
      if (sess.interimText) {
        sess.interimTr = out;
        if (current === sess && interim) {
          interim.tr = out;
          toPanel('interim', { interim });
          pushOverlay();
        }
      }
    }
  } catch (e) { /* model not ready — skip previews */ }
  sess.itBusy = false;
  if (sess.itAgain) { sess.itAgain = false; scheduleInterimTranslation(sess); }
}

const vad = { noise: 0.01, speaking: false, speechChunks: 0, silentChunks: 0 };
function vadUpdate(rms) {
  vad.noise = rms < vad.noise ? vad.noise * 0.7 + rms * 0.3 : vad.noise * 1.003 + 0.00001;
  if (!settings.fastMode || !current || !current.ready) return;
  const threshold = Math.max(0.012, vad.noise * 2.5);
  if (rms > threshold) {
    vad.speechChunks++;
    vad.silentChunks = 0;
    if (vad.speechChunks >= 2) vad.speaking = true;
  } else {
    vad.silentChunks++;
    if (vad.silentChunks >= 2) vad.speechChunks = 0;
    if (vad.speaking && vad.silentChunks >= 5) {
      vad.speaking = false;
      current.endOfSpeech();
    }
  }
}

// ---------- start / stop ----------
async function start({ streamId, tabId, title, meeting: event }) {
  if (running) stop(true);
  if (!apiKeys(settings).length && settings.stt !== 'whisper') {
    setStatus('Add your Gemini API key first', 'error');
    return;
  }
  quotaNoticeShown = false;
  onDeviceWarned = false;
  liveFailedKeys.clear();
  liveKeyIdx = 0;
  setStatus('Starting…', 'connecting');
  try {
    if (settings.translateOn && chromeTranslationAvailable() && settings.source !== 'auto' && settings.source !== settings.target) {
      getTranslator(settings.source, settings.target).catch(() => {});
    }
    await startAudio(streamId);
    capturedTabId = tabId ?? null;
    capturedTitle = title || '';
    running = true;
    startedAt = Date.now();
    newMeeting(event);
    if (meeting.event) sysMsg('📅 ' + meeting.event.title);
    if (capturedTitle && settings.audioSource !== 'mic') sysMsg('Captioning: ' + capturedTitle);
    openNewSession();
    toBg('running', { running: true, tabId: capturedTabId });
  } catch (err) {
    stopAudio();
    running = false;
    setStatus('Could not start', 'error');
    sysMsg(err.message, true);
    toBg('running', { running: false });
  }
}

function stop(silent) {
  running = false;
  if (current) { current.finish(); current = null; }
  draining.forEach((s) => s.finish());
  stopAudio();
  interim = null;
  toPanel('interim', { interim });
  if (meeting && !meeting.endedAt) {
    meeting.endedAt = Date.now();
    if (rec) flushRec();
    saveMeeting();
    if (!silent && settings.autoNotes && settings.stt !== 'whisper' && apiKeys(settings).length) {
      const m = meeting;
      setTimeout(() => { if (meeting === m && !running) runNotes('both', true); }, 4500);   // let the last captions arrive
    }
    emitMeeting();
  }
  if (!silent) {
    setStatus('Stopped', '');
    toBg('running', { running: false });
    if (settings.overlayOn) toBg('overlay', { msg: { type: 'li-hide' }, tabId: capturedTabId, follow: settings.overlayFollow });
  }
}

function applySettings(next) {
  const prev = settings;
  settings = { ...DEFAULTS, ...next };
  if (!running) return;
  if (['source', 'mode', 'vocab', 'apiKey', 'apiKey2', 'apiKey3', 'stt', 'whisperModel'].some((k) => prev[k] !== settings[k])) {
    sysMsg('Applying new setting…');
    rotateSession();
  }
  if (prev.overlayOn && !settings.overlayOn) {
    toBg('overlay', { msg: { type: 'li-hide' }, tabId: capturedTabId, follow: settings.overlayFollow });
  } else if (settings.overlayOn && (prev.overlayShow !== settings.overlayShow || prev.overlayFollow !== settings.overlayFollow || !prev.overlayOn)) {
    pushOverlay();
  }
}

// ---------- Write panel: translate what the user types ----------
const TONES = {
  casual: 'casual and friendly, like a quick message to a close coworker',
  friendly: 'friendly but polite, between casual and です・ます: soft polite endings mixed with natural casual phrasing (e.g. 〜です！, 〜ですね, 〜しますね, ありがとうございます!), like a message to a teammate you get along with',
  polite: 'polite everyday workplace style (in Japanese: です・ます調), friendly but respectful',
  business: 'formal business style (in Japanese: proper keigo — 尊敬語/謙譲語), suitable for a manager, client or another company',
};

// Typing assist (the card next to text boxes): stay close to exactly what was typed.
const ASSIST_TONES = {
  casual: 'plain/casual form (だ・る endings)',
  friendly: 'light polite form (です・ます, relaxed)',
  polite: 'polite です・ます form',
};

// Typing-assist card: one request returns all five politeness levels, so the tone slider is instant.
const ASSIST_LEVELS = [
  ['casual', 'plain casual form (だ/る endings, タメ口) — for close friends'],
  ['friendly', 'relaxed light-polite: です・ます with a soft, friendly feel (e.g. 〜です！, 〜ますね) — for teammates'],
  ['polite', 'standard polite です・ます form — for coworkers'],
  ['business', 'business polite: です・ます plus light keigo (e.g. いただけますか, 承知しました, ご確認ください) — for a manager or other teams'],
  ['formal', 'formal keigo: full 尊敬語/謙譲語, with a cushion word before requests (e.g. 恐れ入りますが, 〜いただけますでしょうか) — for clients or other companies'],
];
const ASSIST_LENGTHS = {
  short: 'Make it as short and direct as natural Japanese allows, like a quick chat reply. Drop words that add nothing, but keep the meaning.',
  normal: 'Translate only what is written. Do not add, remove, guess or complete anything — no extra greetings, closings, exclamations or emoji. If it is a fragment, keyword list, phrase or title, keep it a fragment (do not turn it into a sentence). Add 。！？ only where the original has . ! ?',
  long: 'Write it as a complete, considerate message: you may add the cushion phrases that fit each level (e.g. お疲れ様です / お手数ですが / よろしくお願いします at the formal end, light ones like ありがとう！ at the casual end). Never add new facts, requests or details.',
};

async function composeAllTones({ text, from, toLang, length }) {
  const src = langName(from), tgt = langName(toLang);
  const len = ASSIST_LENGTHS[length] ? length : 'normal';
  const prompt =
    `Translate the ${src} text below into ${tgt} at five politeness levels, from most casual to most formal.\n` +
    ASSIST_LEVELS.map(([k, d], i) => `${i + 1}. ${k}: ${d}`).join('\n') + '\n' +
    `Length: ${ASSIST_LENGTHS[len]}\n` +
    `Rules for all levels:\n` +
    `- The levels differ only in politeness (verb endings, keigo, word choice). The meaning must be identical in all five.\n` +
    `- If there is no verb (a fragment or keyword), the levels may be almost identical — that is fine.\n` +
    `- Keep names, numbers, URLs, code, @mentions and emoji unchanged. Keep line breaks.\n` +
    `For each level also give back_translation: a literal ${src} rendering of that version.\n\n` +
    `Text:\n${text}`;
  const one = { type: 'OBJECT', properties: { translation: { type: 'STRING' }, back_translation: { type: 'STRING' } }, required: ['translation', 'back_translation'] };
  const schema = { type: 'OBJECT', properties: Object.fromEntries(ASSIST_LEVELS.map(([k]) => [k, one])), required: ASSIST_LEVELS.map(([k]) => k) };
  const r = await geminiRequest(prompt, schema, 0.2);
  if (!r.ok || !r.data) return { ok: false, msg: r.msg || 'No translation returned' };
  const variants = {};
  for (const [k] of ASSIST_LEVELS) {
    const v = r.data[k];
    if (v && v.translation) variants[k] = { translation: v.translation, back: v.back_translation || '' };
  }
  if (!Object.keys(variants).length) return { ok: false, msg: 'No translation returned' };
  return { ok: true, variants, model: r.model };
}

async function composeTranslate({ text, from, toLang, tone, mode, all, length }) {
  if (all) return composeAllTones({ text, from, toLang, length });
  const src = langName(from), tgt = langName(toLang);
  const prompt = mode === 'assist'
    ? `Translate the ${src} text below into ${tgt} as literally and faithfully as natural ${tgt} allows.\n` +
      `Rules:\n` +
      `- Translate only what is written. Do not add, remove, guess or complete anything — no extra words, greetings, sentence endings, exclamations or emoji.\n` +
      `- If it is a fragment, keyword list, phrase, title or unfinished sentence, keep it exactly that kind of fragment (e.g. "wechat emulator online" → "WeChat エミュレーター オンライン"). Do not turn it into a sentence.\n` +
      `- Keep the same punctuation: add 。！？ only where the original has . ! ?.\n` +
      `- Only if a full sentence with a verb is written, use ${ASSIST_TONES[tone] || ASSIST_TONES.polite} for its ending.\n` +
      `- Keep names, numbers, URLs, code, @mentions and emoji unchanged. Keep line breaks.\n` +
      `Also give back_translation: a literal ${src} rendering of your translation.\n\n` +
      `Text:\n${text}`
    : `Translate this chat message from ${src} to ${tgt} for a workplace chat app such as Slack.\n` +
    `Tone: ${TONES[tone] || TONES.polite}.\n` +
    `Write it the way a native ${tgt} speaker would naturally write it — not word-for-word. ` +
    `Keep names, numbers, URLs, code, @mentions and emoji unchanged. Keep line breaks.\n` +
    `Also give back_translation: a literal ${src} rendering of your translation, so the writer can check the meaning.\n\n` +
    `Message:\n${text}`;
  const r = await geminiRequest(prompt, {
    type: 'OBJECT',
    properties: { translation: { type: 'STRING' }, back_translation: { type: 'STRING' } },
    required: ['translation', 'back_translation'],
  }, mode === 'assist' ? 0.1 : 0.3);
  if (!r.ok || !r.data || !r.data.translation) return { ok: false, msg: r.msg || 'No translation returned' };
  return { ok: true, translation: r.data.translation, back: r.data.back_translation || '', model: r.model, key: apiKeys(settings).length > 1 ? keyLabel(r.key) : '' };
}

// ---------- commands ----------
chrome.runtime.onMessage.addListener((m, _sender, sendResponse) => {
  if (!m || m.to !== 'offscreen') return false;
  switch (m.cmd) {
    case 'start':
      applySettings(m.settings || settings);
      if (m.persisted) {
        modelBlockedUntil = m.persisted.modelBlockedUntil || {};
        geminiUsage = m.persisted.geminiUsage || { day: '', count: 0 };
      }
      start(m);
      sendResponse({ ok: true });
      break;
    case 'stop':
      stop();
      sendResponse({ ok: true });
      break;
    case 'settings':
      applySettings(m.settings);
      sendResponse({ ok: true });
      break;
    case 'clear':
      items.length = 0;
      toPanel('clear', {});
      sendResponse({ ok: true });
      break;
    case 'compose':
      applySettings(m.settings || settings);
      composeTranslate(m).then(sendResponse, (err) => sendResponse({ ok: false, msg: err.message }));
      return true;   // async response
    case 'preloadWhisper':
      applySettings(m.settings || settings);
      if (!running) setStatus('Preparing Whisper…', 'connecting');
      loadWhisper(settings.whisperModel)
        .then((i) => { if (!running) setStatus(`Whisper ready (${i.device === 'webgpu' ? 'GPU' : 'CPU'}) — works offline now`, ''); })
        .catch((err) => { if (!running) setStatus('Whisper failed', 'error'); sysMsg('Whisper could not load: ' + err.message, true); });
      sendResponse({ ok: true });
      break;
    case 'notes': {
      applySettings(m.settings || settings);
      (async () => {
        if (running && m.record && (!meeting || m.record.id !== meeting.id)) return { ok: false, msg: 'Stop captions first, then make notes for a past meeting.' };
        if (m.record && (!meeting || meeting.id !== m.record.id)) {
          if (notesBusy) return { ok: false, msg: 'Already working on another meeting…' };
          await restoreMeeting(m.record);
          emitMeeting();
        }
        const problem = notesProblem(m.what || 'both', false);
        if (problem) return { ok: false, msg: problem };
        runNotes(m.what || 'both', false);   // runs on; progress arrives as 'meeting' events
        return { ok: true, started: true };
      })().then(sendResponse, (err) => sendResponse({ ok: false, msg: err.message }));
      return true;
    }
    case 'voice': {
      applySettings(m.settings || settings);
      (async () => {
        if (m.op === 'list') return { ok: true, profiles: (await voiceProfiles()).map((p) => ({ id: p.id, name: p.name, count: p.count, seconds: p.seconds })) };
        if (m.op === 'forget') { await deleteProfile(m.profile); return { ok: true }; }
        if (m.op !== 'name') return { ok: false, msg: 'Unknown voice command' };
        if (m.record && (!meeting || meeting.id !== m.record.id)) {
          if (running) return { ok: false, msg: 'Stop captions first, then name speakers in a past meeting.' };
          if (notesBusy) return { ok: false, msg: 'Busy with another meeting — try again in a moment.' };
          await restoreMeeting(m.record);
        }
        if (!meeting || !meeting.speakers || !meeting.speakers.segments) return { ok: false, msg: 'Label speakers first.' };
        if (notesBusy) return { ok: false, msg: 'Still labelling — name speakers when it finishes.' };
        const mm = meeting;
        nameSpeaker(mm, m.key, m.name).catch((err) => setVoiceText(mm, 'Could not learn the voice: ' + err.message, true));
        return { ok: true };
      })().then(sendResponse, (err) => sendResponse({ ok: false, msg: err.message }));
      return true;
    }
    case 'snapshot':
      sendResponse(overlaySnapshot());
      break;
    case 'getState':
      sendResponse({ items, interim, status, running, startedAt, info: infoExtra(), tabId: capturedTabId, meeting: meetingInfo() });
      break;
    default:
      return false;
  }
  return false;
});
