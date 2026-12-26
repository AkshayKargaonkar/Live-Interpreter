// Live Interpreter – side panel (viewer + settings).
// The actual captioning runs in the background engine (offscreen.html / engine.js),
// so this panel can be closed and reopened at any time without stopping anything.
'use strict';

const $ = (id) => document.getElementById(id);
const els = {
  toggle: $('toggle'), dot: $('dot'), statusText: $('statusText'), level: $('level'),
  source: $('source'), target: $('target'), translateOn: $('translateOn'),
  apiKey: $('apiKey'), apiKey2: $('apiKey2'), apiKey3: $('apiKey3'), audioSource: $('audioSource'), mode: $('mode'), engine: $('engine'),
  translateModel: $('translateModel'), vocab: $('vocab'), fontSize: $('fontSize'),
  showOriginal: $('showOriginal'), fastMode: $('fastMode'), overlayOn: $('overlayOn'),
  overlayShow: $('overlayShow'), overlayFollow: $('overlayFollow'),
  slackAssist: $('slackAssist'), slackTone: $('slackTone'),
  stt: $('stt'), whisperModel: $('whisperModel'), whisperPreload: $('whisperPreload'),
  slackWebhook: $('slackWebhook'), slackBotToken: $('slackBotToken'), slackTarget: $('slackTarget'), slackAutoSend: $('slackAutoSend'), calendarIcs: $('calendarIcs'), keepAudio: $('keepAudio'), autoNotes: $('autoNotes'), voiceId: $('voiceId'), summaryLang: $('summaryLang'),
  settings: $('settings'), micHint: $('micHint'), grantMic: $('grantMic'),
  transcript: $('transcript'), empty: $('empty'), bgHint: $('bgHint'),
  copy: $('copy'), export: $('export'), clear: $('clear'), sessionInfo: $('sessionInfo'),
};

let settings = { ...DEFAULTS };
let running = false;
let startedAt = 0;
let infoExtra = '';
let autoScroll = true;
const items = new Map();   // id -> { item, el }
let interimEl = null;

// ---------- settings ----------
function fillLangSelects() {
  els.source.innerHTML = '<option value="auto">Auto-detect</option>' +
    LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  els.target.innerHTML = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
}

function showSettings() {
  for (const k of Object.keys(DEFAULTS)) {
    const el = els[k];
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!settings[k];
    else el.value = settings[k];
  }
  applyView();
}

async function loadSettings() {
  settings = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  showSettings();
  if (!apiKeys(settings).length && settings.stt !== 'whisper') els.settings.open = true;
}

function saveSetting(k) {
  const el = els[k];
  settings[k] = el.type === 'checkbox' ? el.checked : (el.type === 'range' ? Number(el.value) : el.value.trim());
  chrome.storage.local.set({ [k]: settings[k] });   // background forwards it to the engine
  applyView();
}

function applyView() {
  document.documentElement.style.setProperty('--fs', settings.fontSize + 'px');
  document.body.classList.toggle('hide-original', !settings.showOriginal && settings.translateOn);
  els.micHint.hidden = settings.audioSource === 'tab';
  document.body.classList.toggle('offline', settings.stt === 'whisper');
}

for (const k of Object.keys(DEFAULTS)) {
  const el = els[k];
  if (!el) continue;
  const evt = el.tagName === 'TEXTAREA' || el.type === 'text' || el.type === 'password' ? 'change' : 'input';
  el.addEventListener(evt, () => {
    saveSetting(k);
    if (k === 'source' || k === 'target' || k === 'translateOn') prewarmTranslator();
  });
}

// Keep in sync with changes made elsewhere (e.g. the ✕ on the floating bar).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  let touched = false;
  for (const [k, v] of Object.entries(changes)) {
    if (k in DEFAULTS && settings[k] !== v.newValue) { settings[k] = v.newValue; touched = true; }
  }
  if (touched) showSettings();
});

els.whisperPreload.addEventListener('click', (e) => {
  e.preventDefault();
  setStatusView('Preparing Whisper…', 'connecting');
  chrome.runtime.sendMessage({ to: 'bg', cmd: 'preloadWhisper' }).catch(() => {});
});

els.grantMic.addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: chrome.runtime.getURL('mic.html') });
});

// Chrome only downloads on-device translation models after a click in a visible page,
// so trigger the download from here; the background engine then reuses the model.
function prewarmTranslator() {
  if (!settings.translateOn || !('Translator' in self)) return;
  const src = settings.source;
  if (src === 'auto' || src === settings.target) return;
  Translator.create({
    sourceLanguage: src,
    targetLanguage: settings.target,
    monitor(m) {
      m.addEventListener('downloadprogress', (e) => {
        if (e.loaded < 1) setStatusView(`Downloading ${langName(src)}→${langName(settings.target)} model ${Math.round(e.loaded * 100)}%`, 'connecting');
      });
    },
  }).then((t) => t.destroy && t.destroy()).catch(() => {});
}

// ---------- rendering ----------
function setStatusView(text, state) {
  els.statusText.textContent = text;
  els.dot.className = 'dot' + (state ? ' ' + state : '');
}

function setRunning(r) {
  running = r;
  els.toggle.textContent = r ? 'Stop' : 'Start';
  els.toggle.classList.toggle('stop', r);
  els.bgHint.hidden = !r;
  if (!r) els.level.style.width = '0';
}

function fmtTime(t) {
  return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function scrollDown() {
  if (autoScroll) els.transcript.scrollTop = els.transcript.scrollHeight;
}
els.transcript.addEventListener('scroll', () => {
  const t = els.transcript;
  autoScroll = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
});

function insertBeforeInterim(node) {
  els.empty.hidden = true;
  els.transcript.insertBefore(node, interimEl && interimEl.parentNode ? interimEl : null);
}

function renderItem(item) {
  let rec = items.get(item.id);
  if (!rec) {
    const el = document.createElement('div');
    if (item.kind === 'sys') {
      el.className = 'sysmsg' + (item.err ? ' err' : '');
      el.textContent = item.src;
    } else {
      el.className = 'line';
      el.innerHTML = '<span class="time"></span><div class="src"></div>';
      el.querySelector('.time').textContent = fmtTime(item.time);
      el.querySelector('.src').textContent = item.src;
    }
    rec = { item, el };
    items.set(item.id, rec);
    insertBeforeInterim(el);
  }
  rec.item = item;
  if (item.kind === 'line') {
    const text = item.tr || item.draft || (item.pending ? '…' : '');
    let tr = rec.el.querySelector('.tr');
    if (!text || item.noTr) { if (tr) tr.remove(); }
    else {
      if (!tr) { tr = document.createElement('div'); tr.className = 'tr'; rec.el.appendChild(tr); }
      tr.textContent = text;
      tr.classList.toggle('pending', !!item.pending && !item.tr);
    }
  }
  scrollDown();
}

function renderInterim(it) {
  if (!it || !it.src) {
    if (interimEl) { interimEl.remove(); interimEl = null; }
    return;
  }
  if (!interimEl) {
    interimEl = document.createElement('div');
    interimEl.className = 'interim';
    interimEl.innerHTML = '<div class="isrc"></div><div class="itr"></div>';
  }
  if (!interimEl.parentNode) { els.empty.hidden = true; els.transcript.appendChild(interimEl); }
  interimEl.querySelector('.isrc').textContent = it.src;
  interimEl.querySelector('.itr').textContent = it.tr || '';
  scrollDown();
}

function localNotice(text, isErr) {
  renderItem({ id: 'n' + Date.now() + Math.random(), kind: 'sys', src: text, err: isErr });
}

function clearView() {
  items.forEach((r) => r.el.remove());
  items.clear();
  renderInterim(null);
  els.empty.hidden = running;
  updateInfo();
}

function updateInfo() {
  const n = [...items.values()].filter((r) => r.item.kind === 'line').length;
  const t = running && startedAt ? Math.floor((Date.now() - startedAt) / 1000) : null;
  const time = t == null ? '' : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} · `;
  els.sessionInfo.textContent = `${time}${n} lines${infoExtra ? ' · ' + infoExtra : ''}`;
}
setInterval(updateInfo, 1000);

// ---------- engine events ----------
chrome.runtime.onMessage.addListener((m) => {
  if (!m || m.to !== 'panel') return false;
  switch (m.ev) {
    case 'item':
    case 'update':
      renderItem(m.item);
      break;
    case 'interim':
      renderInterim(m.interim);
      break;
    case 'status':
      setStatusView(m.status.text, m.status.state);
      setRunning(m.running);
      startedAt = m.startedAt;
      infoExtra = m.info || '';
      break;
    case 'level':
      els.level.style.width = Math.min(100, Math.round(m.v * 400)) + '%';
      break;
    case 'clear':
      clearView();
      break;
    case 'meeting':
      onMeeting(m.meeting);
      break;
    case 'notice':
      setStatusView('Not started', 'error');
      localNotice(m.text, m.err);
      if (/API key/.test(m.text)) els.settings.open = true;
      break;
  }
  return false;
});

async function loadState() {
  let st;
  try { st = await chrome.runtime.sendMessage({ to: 'offscreen', cmd: 'getState' }); } catch { st = null; }
  if (!st) { setRunning(false); setStatusView('Idle', ''); return; }
  st.items.forEach(renderItem);
  renderInterim(st.interim);
  setStatusView(st.status.text, st.status.state);
  setRunning(st.running);
  startedAt = st.startedAt;
  infoExtra = st.info || '';
  updateInfo();
  onMeeting(st.meeting);
}

// ---------- controls ----------
els.toggle.addEventListener('click', () => {
  if (running) {
    chrome.runtime.sendMessage({ to: 'bg', cmd: 'stop' }).catch(() => {});
    return;
  }
  if (!apiKeys(settings).length && settings.stt !== 'whisper') {
    els.settings.open = true;
    els.apiKey.focus();
    setStatusView('Add your Gemini API key first', 'error');
    return;
  }
  prewarmTranslator();
  setStatusView('Starting…', 'connecting');
  chrome.runtime.sendMessage({ to: 'bg', cmd: 'start' }).catch(() => {});
});

function transcriptText() {
  return [...items.values()]
    .filter((r) => r.item.kind === 'line')
    .map(({ item: l }) => `[${fmtTime(l.time)}] ${l.src}` + ((l.tr || l.draft) ? `\n    → ${l.tr || l.draft}` : ''))
    .join('\n');
}

els.copy.addEventListener('click', async () => {
  await navigator.clipboard.writeText(transcriptText());
  els.copy.textContent = 'Copied ✓';
  setTimeout(() => (els.copy.textContent = 'Copy all'), 1200);
});

els.export.addEventListener('click', () => {
  const blob = new Blob([transcriptText()], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName(curMeeting ? curMeeting.title : 'transcript', curMeeting ? curMeeting.startedAt : Date.now(), 'txt');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

els.clear.addEventListener('click', () => {
  clearView();
  chrome.runtime.sendMessage({ to: 'bg', cmd: 'clear' }).catch(() => {});
});

// Let the background know this panel is open (it hides the floating captions
// while the panel is showing). Reconnect if the service worker restarts.
function connectPanelPort() {
  const port = chrome.runtime.connect({ name: 'panel' });
  port.onDisconnect.addListener(() => setTimeout(connectPanelPort, 500));
}
connectPanelPort();

// ---------- Write panel: type a message, get it translated ----------
const C = {
  box: $('compose'), toggle: $('composeToggle'), from: $('cFrom'), to: $('cTo'), swap: $('cSwap'),
  input: $('cInput'), tone: $('cTone'), go: $('cGo'), copy: $('cCopy'), out: $('cOut'), back: $('cBack'), status: $('cStatus'),
};
const store = {
  get(k, d) { try { const v = localStorage.getItem('li.' + k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('li.' + k, v); } catch {} },
};
const panelTranslators = new Map();
let previewTimer = null;
let composeSeq = 0;

function setupCompose() {
  const opts = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  C.from.innerHTML = opts;
  C.to.innerHTML = opts;
  C.from.value = store.get('cFrom', 'en');
  C.to.value = store.get('cTo', 'ja');
  C.tone.value = store.get('cTone', 'polite');
  C.input.value = store.get('cDraft', '');
  showCompose(store.get('cOpen', '0') === '1', false);
  if (C.input.value) schedulePreview();
}

function showCompose(open, focus = true) {
  C.box.hidden = !open;
  C.toggle.classList.toggle('on', open);
  C.toggle.textContent = open ? '✍ Write ▾' : '✍ Write ▴';
  store.set('cOpen', open ? '1' : '0');
  if (open && focus) C.input.focus();
}

function composeStatus(text, isErr) {
  C.status.textContent = text || '';
  C.status.classList.toggle('err', !!isErr);
}

async function deviceTranslate(text, from, to) {
  if (!('Translator' in self)) throw new Error("Chrome's on-device translator isn't available (needs Chrome 138+)");
  const key = from + '>' + to;
  if (!panelTranslators.has(key)) {
    const p = Translator.create({ sourceLanguage: from, targetLanguage: to });
    panelTranslators.set(key, p);
    p.catch(() => panelTranslators.delete(key));
  }
  return (await panelTranslators.get(key)).translate(text);
}

// Free, instant on-device draft while typing.
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const text = C.input.value.trim();
    const seq = ++composeSeq;
    if (!text) { C.out.textContent = ''; C.back.textContent = ''; composeStatus(''); return; }
    if (C.from.value === C.to.value || !('Translator' in self)) return;
    try {
      const out = await deviceTranslate(text, C.from.value, C.to.value);
      if (seq !== composeSeq) return;
      C.out.textContent = out;
      C.out.classList.add('draft');
      C.back.textContent = '';
      composeStatus(geminiComposeAvailable() ? 'On-device draft — press Translate for a natural, tone-aware version.' : 'On-device translation.');
    } catch (e) {
      if (seq === composeSeq) composeStatus('On-device draft unavailable: ' + e.message, true);
    }
  }, 350);
}

function geminiComposeAvailable() {
  return apiKeys(settings).length > 0 && settings.stt !== 'whisper';   // offline mode keeps text on this PC
}

async function composeTranslate() {
  const text = C.input.value.trim();
  if (!text) { C.input.focus(); return; }
  if (C.from.value === C.to.value) { composeStatus('Pick two different languages.', true); return; }
  const seq = ++composeSeq;
  clearTimeout(previewTimer);
  if (!geminiComposeAvailable()) {
    try {
      C.out.textContent = await deviceTranslate(text, C.from.value, C.to.value);
      C.out.classList.remove('draft');
      composeStatus(settings.stt === 'whisper' ? 'On-device translation (offline mode).' : 'On-device translation — add a Gemini API key for tone-aware translation.');
    } catch (e) { composeStatus(e.message, true); }
    return;
  }
  C.go.disabled = true;
  composeStatus('Translating with Gemini…');
  let r;
  try {
    r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'compose', text, from: C.from.value, toLang: C.to.value, tone: C.tone.value });
  } catch (e) { r = { ok: false, msg: e.message }; }
  C.go.disabled = false;
  if (seq !== composeSeq) return;
  if (r && r.ok) {
    C.out.textContent = r.translation;
    C.out.classList.remove('draft');
    C.back.textContent = r.back ? '↩ ' + r.back : '';
    composeStatus(`Gemini · ${String(r.model || '').replace('gemini-', '')}${r.key ? ' · ' + r.key : ''}`);
    C.copy.focus();
  } else {
    composeStatus('Gemini failed (' + ((r && r.msg) || 'no response') + ').' + ('Translator' in self ? ' Showing on-device version.' : ''), true);
    schedulePreview();
  }
}

C.toggle.addEventListener('click', () => showCompose(C.box.hidden));
C.input.addEventListener('input', () => { store.set('cDraft', C.input.value); schedulePreview(); });
C.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); composeTranslate(); }
});
C.go.addEventListener('click', composeTranslate);
[C.from, C.to].forEach((el) => el.addEventListener('change', () => {
  store.set('cFrom', C.from.value); store.set('cTo', C.to.value); schedulePreview();
}));
C.tone.addEventListener('change', () => store.set('cTone', C.tone.value));
C.swap.addEventListener('click', () => {
  const f = C.from.value;
  C.from.value = C.to.value;
  C.to.value = f;
  store.set('cFrom', C.from.value); store.set('cTo', C.to.value);
  const out = C.out.textContent.trim();
  if (out) { C.input.value = out; store.set('cDraft', out); }
  schedulePreview();
});
C.copy.addEventListener('click', async () => {
  const text = C.out.innerText.trim();
  if (!text) return;
  await navigator.clipboard.writeText(text);
  C.copy.textContent = 'Copied ✓';
  setTimeout(() => (C.copy.textContent = 'Copy'), 1200);
});

// ---------- calendar picker ----------
const M = {
  sel: $('meetingSel'), refresh: $('calRefresh'), connect: $('calConnect'),
  tabs: $('tabs'), past: $('pastBanner'), back: $('backCurrent'),
  spView: $('speakersView'), spTitle: $('spTitle'), spRun: $('spRun'), spStatus: $('spStatus'), spList: $('spList'), spVoice: $('spVoice'), spKnown: $('spKnown'), voiceNames: $('voiceNames'),
  suView: $('summaryView'), suTitle: $('suTitle'), suRun: $('suRun'), suStatus: $('suStatus'), suBody: $('suBody'), suActions: $('suActions'), suCopy: $('suCopy'), suSave: $('suSave'), suSlack: $('suSlack'),
  hView: $('historyView'), hList: $('histList'),
};
const hm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayStr = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', weekday: 'short' });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function fileName(title, t, ext) {
  const d = new Date(t);
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  return `${stamp} ${String(title || 'meeting').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60)}.${ext}`;
}

async function loadCalendar(force) {
  let r;
  try { r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'calendar', force: !!force }); } catch { r = null; }
  const configured = r && r.configured;
  M.sel.hidden = M.refresh.hidden = !configured;
  M.connect.hidden = !!configured;
  if (!configured) return;
  const { override } = await chrome.storage.session.get({ override: 'auto' });
  const cur = r.current;
  const opts = [`<option value="auto">Auto — ${cur ? esc(`${cur.title} (${hm(cur.start)}–${hm(cur.end)})`) : (r.error ? 'calendar error' : 'no event right now')}</option>`];
  const now = Date.now();
  r.events.filter((e) => e.end > now - 3 * 3600000).forEach((e) => {
    const tomorrow = new Date(e.start).getDate() !== new Date().getDate() ? 'Tomorrow ' : '';
    opts.push(`<option value="${esc(e.key)}">${tomorrow}${hm(e.start)}–${hm(e.end)}  ${esc(e.title)}</option>`);
  });
  opts.push('<option value="none">No calendar event</option>');
  M.sel.innerHTML = opts.join('');
  M.sel.value = [...M.sel.options].some((o) => o.value === override) ? override : 'auto';
  M.sel.title = r.error || 'Which calendar event this meeting belongs to';
}
M.sel.addEventListener('change', () => chrome.storage.session.set({ override: M.sel.value }));
M.refresh.addEventListener('click', () => loadCalendar(true));
M.connect.addEventListener('click', (e) => { e.preventDefault(); els.settings.open = true; els.calendarIcs.focus(); });
els.calendarIcs.addEventListener('change', () => setTimeout(() => loadCalendar(true), 300));
setInterval(() => loadCalendar(false), 5 * 60000);

// ---------- meeting notes: Speakers / Summary / History ----------
let curMeeting = null;     // from the engine
let viewing = null;        // a saved meeting opened from History (null = current)
let view = 'live';
const segTr = new Map();   // text -> translation (on-device)

function showView(v) {
  view = v;
  M.tabs.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('on', b.dataset.view === v);
    if (b.dataset.view === v) b.classList.remove('new');
  });
  els.transcript.hidden = v !== 'live';
  M.spView.hidden = v !== 'speakers';
  M.suView.hidden = v !== 'summary';
  M.hView.hidden = v !== 'history';
  M.past.hidden = !(viewing && (v === 'speakers' || v === 'summary'));
  if (v === 'history') renderHistory();
  else renderNotes();
  if (v === 'speakers' || v === 'summary') loadVoices();
}
M.tabs.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showView(b.dataset.view); });
M.back.addEventListener('click', (e) => { e.preventDefault(); viewing = null; showView(view); });

function onMeeting(m) {
  const prev = curMeeting;
  curMeeting = m || null;
  if (m && prev && prev.id === m.id && view !== 'summary' && m.summary && m.summary.data && !(prev.summary && prev.summary.data && prev.summary.at === m.summary.at)) {
    M.tabs.querySelector('[data-view="summary"]').classList.add('new');
  }
  if (m && prev && prev.id === m.id && view !== 'speakers' && m.speakers && m.speakers.segments && m.speakers.segments.length && !(prev.speakers && prev.speakers.at === m.speakers.at)) {
    M.tabs.querySelector('[data-view="speakers"]').classList.add('new');
  }
  if (view === 'speakers' || view === 'summary') renderNotes();
  if (view === 'history') renderHistory();
}

const shown = () => viewing || curMeeting;
const canRun = () => apiKeys(settings).length > 0 && !(curMeeting && curMeeting.busy) && (viewing ? !running : !!curMeeting);

// Older meetings may carry a placeholder title ("Busy", a tab title): prefer the summary's title.
function displayTitle(m) {
  if (!m) return '';
  const su = m.summary && m.summary.data;
  const st = su && (su.title || (su.en && su.en.title) || (su.ja && su.ja.title));
  const weak = m.autoTitle || genericTitle(m.title) || (m.event && genericTitle(m.event.title) && m.title === m.event.title);
  return weak && st ? st : m.title;
}

function meetingHeading(m) {
  return m ? `${displayTitle(m)} · ${dayStr(m.startedAt)} ${hm(m.startedAt)}` : '';
}

function setVStatus(el, text, kind) {
  el.textContent = text || '';
  el.className = 'vstatus' + (kind ? ' ' + kind : '');
}

function renderNotes() {
  const m = shown();
  // Speakers
  M.spTitle.textContent = meetingHeading(m);
  M.spRun.disabled = !canRun();
  M.spRun.textContent = m && m.speakers && m.speakers.segments && m.speakers.segments.length ? '↻ Re-label' : '👥 Label speakers';
  const sp = m && m.speakers;
  if (m && m.busy === 'speakers') setVStatus(M.spStatus, m.busyText || 'Labelling speakers…', 'busy');
  else if (sp && sp.error) setVStatus(M.spStatus, sp.error, 'err');
  else if (!apiKeys(settings).length && !viewing) setVStatus(M.spStatus, 'Speaker labels need a Gemini API key (Settings).', 'err');
  else if (sp && sp.segments && sp.segments.length) setVStatus(M.spStatus, `${sp.count || 0} speaker${sp.count === 1 ? '' : 's'} detected${sp.parts > 1 ? ` · long meeting split into ${sp.parts} parts — speaker numbers restart in each part` : ''}${sp.count >= 3 ? ' · 3+ speakers is less reliable' : ''}`);
  else if (m && !viewing && !m.audioSec && m.running === false) setVStatus(M.spStatus, settings.keepAudio ? 'No meeting audio was kept for this meeting.' : 'Turn on "Keep meeting audio" in Settings to label speakers.');
  else setVStatus(M.spStatus, settings.stt === 'whisper' && !viewing ? 'Offline mode: labelling speakers uploads the meeting audio to Gemini.' : '');
  if (voiceErr) setVoiceLine(voiceErr, true);
  else if (m && !viewing && m.voiceText) setVoiceLine(m.voiceText, m.voiceErr);
  else setVoiceLine(sp && sp.count ? 'Tip: click a speaker’s label to name them — their voice is learned and recognised in later meetings.' : '');
  if (!editingKey) renderSegments(sp);

  // Summary
  M.suTitle.textContent = meetingHeading(m);
  M.suRun.disabled = !canRun();
  const su = m && m.summary;
  M.suRun.textContent = su && su.data ? '↻ Redo' : '📝 Summarize';
  if (m && m.busy === 'summary') setVStatus(M.suStatus, m.busyText || 'Writing summary…', 'busy');
  else if (m && m.busy === 'speakers') setVStatus(M.suStatus, 'Labelling speakers first…', 'busy');
  else if (su && su.error) setVStatus(M.suStatus, su.error, 'err');
  else if (su && su.data) setVStatus(M.suStatus, `${String(su.model || '').replace('gemini-', 'Gemini ')} · ${su.fromSpeakers ? 'from speaker-labelled transcript' : 'from live captions'}${m.event ? ' · with calendar context' : ''}`);
  else if (!apiKeys(settings).length && !viewing) setVStatus(M.suStatus, 'Summaries need a Gemini API key (Settings).', 'err');
  else setVStatus(M.suStatus, '');
  renderSummary(su);
}

function renderSegments(sp) {
  M.spList.textContent = '';
  if (!sp || !sp.segments || !sp.segments.length) {
    M.spList.innerHTML = `<div class="emptyview">${shown() ? 'After the meeting, press <b>Label speakers</b>.<br>The recording is sent to Gemini, which returns the transcript as Speaker 1, 2, 3…' : 'Start a meeting first.'}</div>`;
    return;
  }
  let part = 1;
  for (const s of sp.segments) {
    if (s.part !== part) {
      part = s.part;
      const d = document.createElement('div');
      d.className = 'partdiv';
      d.textContent = `— Part ${part} (speaker numbers restart) —`;
      M.spList.appendChild(d);
    }
    const el = document.createElement('div');
    el.className = 'seg';
    const key = s.part + ':' + s.n;
    const nm = s.n && sp.names && sp.names[key];
    const tip = !s.n ? '' : nm && nm.likely
      ? `Recognised by voice (match ${Math.round((nm.score || 0) * 100)}%) — click to confirm or correct`
      : nm ? 'Click to rename' : 'Click to name this speaker — their voice is learned so they are recognised next time';
    el.innerHTML = `<span class="who s${Math.min(8, s.n || 0)}${s.n ? ' nameable' : ''}${nm && nm.likely ? ' likely' : ''}" data-key="${key}" title="${esc(tip)}">${esc(s.speaker || 'Speaker ?')}${nm && nm.likely ? ' ?' : ''}</span><span class="when">${s.t ? hm(s.t) : ''}</span><div class="src">${esc(s.text)}</div>`;
    M.spList.appendChild(el);
    if (settings.translateOn) addSegTranslation(el, s.text);
  }
}

// ---------- naming speakers (voice recognition) ----------
let editingKey = null;
let knownVoices = [];
let voiceErr = '';

M.spList.addEventListener('click', (e) => {
  const chip = e.target.closest('.who.nameable');
  if (!chip || editingKey) return;
  const m = shown();
  if (!m || (m.busy && !viewing)) return;
  const key = chip.dataset.key;
  const nm = m.speakers.names && m.speakers.names[key];
  editingKey = key;
  const inp = document.createElement('input');
  inp.className = 'namebox';
  inp.setAttribute('list', 'voiceNames');
  inp.placeholder = 'Name (empty = Speaker ' + key.split(':')[1] + ')';
  inp.value = nm ? nm.name : '';
  chip.replaceWith(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    editingKey = null;
    const name = inp.value.trim();
    if (save && (name !== (nm ? nm.name : '') || (nm && nm.likely && name))) nameSpeaker(key, name);
    else renderNotes();
  };
  inp.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    else if (ev.key === 'Escape') finish(false);
  });
  inp.addEventListener('blur', () => finish(true));
});

async function nameSpeaker(key, name) {
  const record = viewing ? (await chrome.storage.local.get({ meetings: [] })).meetings.find((x) => x.id === viewing.id) || viewing : null;
  voiceErr = '';
  setVoiceLine(name ? `Saving “${name}”…` : 'Removing the name…');
  let r;
  try { r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'voice', op: 'name', key, name, record }); } catch (e) { r = { ok: false, msg: e.message }; }
  if (r && r.ok && viewing) { viewing = null; M.past.hidden = true; }   // the engine now holds this meeting
  if (!r || !r.ok) voiceErr = (r && r.msg) || 'No response — try again.';
  renderNotes();
  setTimeout(loadVoices, 4000);
}

function setVoiceLine(text, isErr) {
  M.spVoice.hidden = !text;
  setVStatus(M.spVoice, text, isErr ? 'err' : '');
}

async function loadVoices() {
  let r;
  try { r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'voice', op: 'list' }); } catch { r = null; }
  knownVoices = (r && r.ok && r.profiles) || [];
  renderKnown();
}

function renderKnown() {
  M.voiceNames.innerHTML = knownVoices.map((p) => `<option value="${esc(p.name)}">`).join('');
  M.spKnown.hidden = !knownVoices.length;
  M.spKnown.innerHTML = knownVoices.length
    ? `<span class="klabel">Known voices</span> ` + knownVoices.map((p) => `<span class="kv" title="Learned from ${p.count} meeting${p.count === 1 ? '' : 's'}, ${p.seconds} s of audio">${esc(p.name)} <button class="forget" data-id="${esc(p.id)}" title="Forget this voice">✕</button></span>`).join('')
    : '';
}
M.spKnown.addEventListener('click', async (e) => {
  const b = e.target.closest('.forget');
  if (!b) return;
  const p = knownVoices.find((x) => x.id === b.dataset.id);
  if (!p || !confirm(`Forget ${p.name}'s voice? Past meetings keep the name.`)) return;
  await chrome.runtime.sendMessage({ to: 'bg', cmd: 'voice', op: 'forget', profile: p.id }).catch(() => {});
  loadVoices();
});

async function addSegTranslation(el, text) {
  try {
    let tr = segTr.get(text);
    if (tr === undefined) {
      let src = settings.source;
      if (src === 'auto') {
        if (!('LanguageDetector' in self)) return;
        const det = await (window.__det || (window.__det = LanguageDetector.create()));
        const [best] = await det.detect(text);
        src = best && best.confidence > 0.3 ? best.detectedLanguage : null;
      }
      if (!src || src.split('-')[0] === settings.target.split('-')[0]) { segTr.set(text, ''); return; }
      tr = await deviceTranslate(text, src.split('-')[0], settings.target);
      segTr.set(text, tr);
    }
    if (tr) { const d = document.createElement('div'); d.className = 'tr'; d.textContent = tr; el.appendChild(d); }
  } catch { /* on-device translator unavailable */ }
}

function notesSections(n) {
  const list = (arr) => (arr || []).filter(Boolean);
  return [
    ['Overview', n.overview ? [n.overview] : [], 'p'],
    ['Key points', list(n.key_points)],
    ['Decisions', list(n.decisions)],
    ['Action items', list(n.action_items).map((a) => (typeof a === 'string' ? { task: a } : a)), 'actions'],
    ['Open questions', list(n.open_questions)],
  ];
}

function renderSummary(su) {
  M.suBody.textContent = '';
  M.suActions.hidden = !(su && su.data);
  if (!su || !su.data) {
    if (!(su && su.error)) M.suBody.innerHTML = `<div class="emptyview">${shown() ? 'Press <b>Summarize</b> for an overview, key points, decisions, action items and open questions.' : 'Start a meeting first.'}</div>`;
    return;
  }
  const blocks = su.lang === 'both' ? [su.data.en, su.data.ja].filter(Boolean) : [su.data];
  blocks.forEach((n, i) => {
    if (i) M.suBody.insertAdjacentHTML('beforeend', '<hr class="langsep">');
    let html = n.title ? `<h2>${esc(n.title)}</h2>` : '';
    for (const [name, items, kind] of notesSections(n)) {
      if (!items.length) continue;
      html += `<h3>${name}</h3>`;
      if (kind === 'p') html += `<p>${esc(items[0])}</p>`;
      else if (kind === 'actions') html += '<ul>' + items.map((a) => `<li>☐ ${esc(a.task)}${a.owner || a.due ? ` <span class="owner">— ${esc([a.owner, a.due].filter(Boolean).join(' · '))}</span>` : ''}</li>`).join('') + '</ul>';
      else html += '<ul>' + items.map((t) => `<li>${esc(t)}</li>`).join('') + '</ul>';
    }
    M.suBody.insertAdjacentHTML('beforeend', html);
  });
}

function summaryMarkdown(m) {
  const su = m.summary;
  const blocks = su.lang === 'both' ? [su.data.en, su.data.ja].filter(Boolean) : [su.data];
  const out = [];
  blocks.forEach((n, i) => {
    if (i) out.push('', '---', '');
    out.push(`*${n.title || m.title}* — ${dayStr(m.startedAt)} ${hm(m.startedAt)}`);
    for (const [name, items, kind] of notesSections(n)) {
      if (!items.length) continue;
      out.push('', `*${name}*`);
      if (kind === 'p') out.push(items[0]);
      else if (kind === 'actions') items.forEach((a) => out.push(`• ☐ ${a.task}${a.owner || a.due ? ` — ${[a.owner, a.due].filter(Boolean).join(' · ')}` : ''}`));
      else items.forEach((t) => out.push(`• ${t}`));
    }
  });
  return out.join('\n');
}

M.spRun.addEventListener('click', () => runNotes('speakers'));
M.suRun.addEventListener('click', () => runNotes('summary'));
async function runNotes(what) {
  if (!canRun()) return;
  const statusEl = what === 'speakers' ? M.spStatus : M.suStatus;
  setVStatus(statusEl, what === 'speakers' ? 'Preparing audio…' : 'Writing summary…', 'busy');
  M.spRun.disabled = M.suRun.disabled = true;
  const record = viewing ? (await chrome.storage.local.get({ meetings: [] })).meetings.find((x) => x.id === viewing.id) || viewing : null;
  let r;
  try { r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'notes', what, record }); } catch (e) { r = { ok: false, msg: e.message }; }
  if (r && r.ok && viewing) { viewing = null; M.past.hidden = true; }   // the engine now holds this meeting
  if (!r || !r.ok) { setVStatus(statusEl, (r && r.msg) || 'No response — try again.', 'err'); M.spRun.disabled = M.suRun.disabled = !canRun(); }
  else renderNotes();
}

M.suCopy.addEventListener('click', async () => {
  const m = shown();
  if (!m || !m.summary || !m.summary.data) return;
  await navigator.clipboard.writeText(summaryMarkdown(m));
  M.suCopy.textContent = 'Copied ✓';
  setTimeout(() => (M.suCopy.textContent = 'Copy (Markdown)'), 1200);
});
M.suSave.addEventListener('click', () => {
  const m = shown();
  if (!m || !m.summary || !m.summary.data) return;
  let md = summaryMarkdown(m).replace(/^\*(.+?)\*/gm, '## $1').replace(/^• /gm, '- ');
  const sp = m.speakers && m.speakers.segments && m.speakers.segments.length ? m.speakers.segments : null;
  md += '\n\n## Transcript\n\n' + (sp
    ? sp.map((s) => `**${s.speaker || 'Speaker ?'}**${s.t ? ' (' + hm(s.t) + ')' : ''}: ${s.text}`).join('\n\n')
    : (m.lines || []).map((l) => `[${hm(l.t)}] ${l.src}`).join('\n\n') || '(see the Live tab)');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
  a.download = fileName(m.title, m.startedAt, 'md');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

// ---------- Send to Slack ----------
// Runs inside the Slack tab: put text into the message box (doesn't send).
function pasteIntoSlackBox(text) {
  const box = document.querySelector('[data-qa="message_input"] .ql-editor') ||
    document.querySelector('.ql-editor[contenteditable="true"]') ||
    document.querySelector('[contenteditable="true"][role="textbox"]');
  if (!box) return { ok: false, reason: 'Open a channel or DM in Slack first.' };
  box.focus();
  const before = box.innerText.trim().length;
  try {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  } catch (e) { /* fall through */ }
  if (box.innerText.trim().length <= before) document.execCommand('insertText', false, text);
  return { ok: box.innerText.trim().length > before };
}

async function sendToSlack() {
  const m = shown();
  if (!m || !m.summary || !m.summary.data) return;
  const btn = M.suSlack;
  const done = (text, isErr) => {
    btn.disabled = false;
    btn.textContent = isErr ? 'Send to Slack' : text;
    if (isErr) setVStatus(M.suStatus, text, 'err');
    else setTimeout(() => (btn.textContent = 'Send to Slack'), 2500);
  };
  btn.disabled = true;
  btn.textContent = 'Sending…';

  // 1) Your Slack app (or a webhook): sent by the background.
  if ((settings.slackBotToken && settings.slackTarget) || settings.slackWebhook) {
    let r;
    try { r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'slackSend', id: m.id }); } catch (e) { r = { ok: false, msg: e.message }; }
    if (r && r.ok) { if (r.msg) setVStatus(M.suStatus, r.msg, 'err'); return done(r.where === 'app' ? 'Sent to your Slack ✓' : 'Posted ✓'); }
    return done((r && r.msg) || 'Couldn\'t send to Slack.', true);
  }

  // 2) No app: drop the notes into Slack open in Chrome (you press Enter), else copy.
  const { meetings = [] } = await chrome.storage.local.get({ meetings: [] });
  const rec = meetings.find((x) => x.id === m.id) || m;
  const tr = LISlack.transcript(m, rec.lines);
  const full = LISlack.summaryText(m) + '\n\n' + LISlack.chunk(tr.title, tr.lines, 12000, 1).join('');
  try {
    const [tab] = await chrome.tabs.query({ url: 'https://app.slack.com/*' });
    if (tab) {
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pasteIntoSlackBox, args: [full] });
      if (res && res.result && res.result.ok) return done('Pasted in Slack — press Enter ✓');
      await navigator.clipboard.writeText(full).catch(() => {});
      return done(((res && res.result && res.result.reason) || 'Couldn\'t reach the Slack message box.') + ' The notes are copied — press Ctrl+V in Slack.', true);
    }
  } catch (e) { /* fall back to the clipboard */ }
  await navigator.clipboard.writeText(full);
  done('Copied — paste into Slack ✓');
}

// Slack app setup helpers (Settings)
const slackStatus = (text, kind) => { const el = $('slackStatus'); el.textContent = text || ''; el.className = 'note' + (kind ? ' ' + kind : ''); };
$('slackSetup').addEventListener('click', async () => {
  await navigator.clipboard.writeText(JSON.stringify(LISlack.appManifest, null, 2));
  slackStatus('App setup copied. Now open "Create app in Slack", choose "From a manifest", and paste it.', 'ok');
});
$('slackTest').addEventListener('click', async () => {
  slackStatus('Sending a test message…');
  let r;
  try { r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'slackTest' }); } catch (e) { r = { ok: false, msg: e.message }; }
  slackStatus(r && r.ok ? 'Sent ✓ — check Slack for a message from Live Interpreter.' : (r && r.msg) || 'No response.', r && r.ok ? 'ok' : 'err');
});
M.suSlack.addEventListener('click', sendToSlack);

async function renderHistory() {
  const { meetings = [] } = await chrome.storage.local.get({ meetings: [] });
  M.hList.textContent = '';
  if (!meetings.length) { M.hList.innerHTML = '<div class="emptyview">Past meetings appear here after you press Stop.</div>'; return; }
  for (const h of meetings) {
    const mins = h.endedAt ? Math.max(1, Math.round((h.endedAt - h.startedAt) / 60000)) : null;
    const badges = [
      mins ? `${mins} min` : 'in progress',
      h.speakers && h.speakers.count ? `👥 ${h.speakers.count}` : '',
      h.summary && h.summary.data ? '📝 summary' : '',
      h.event ? '📅' : '',
    ].filter(Boolean).join(' · ');
    const el = document.createElement('div');
    el.className = 'hitem';
    el.innerHTML = `<div class="hmain"><div class="htitle">${esc(displayTitle(h))}</div><div class="hmeta">${dayStr(h.startedAt)} ${hm(h.startedAt)} · ${badges}</div></div><button class="hdel" title="Delete">✕</button>`;
    el.addEventListener('click', (e) => {
      if (e.target.closest('.hdel')) return;
      viewing = curMeeting && curMeeting.id === h.id ? null : h;
      showView(h.summary && h.summary.data ? 'summary' : 'speakers');
    });
    el.querySelector('.hdel').addEventListener('click', async () => {
      if (!confirm(`Delete "${h.title}" from history?`)) return;
      const cur = (await chrome.storage.local.get({ meetings: [] })).meetings.filter((x) => x.id !== h.id);
      await chrome.storage.local.set({ meetings: cur });
      if (viewing && viewing.id === h.id) viewing = null;
      renderHistory();
    });
    M.hList.appendChild(el);
  }
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.meetings && view === 'history') renderHistory();
});

// If a notes job dies (background page restarted), stop showing a spinner forever.
setInterval(async () => {
  if (!curMeeting || !curMeeting.busy) return;
  let st = null;
  try { st = await chrome.runtime.sendMessage({ to: 'offscreen', cmd: 'getState' }); } catch { st = null; }
  if (st && st.meeting && st.meeting.id === curMeeting.id) { if (!st.meeting.busy) onMeeting(st.meeting); return; }
  const lost = { ...curMeeting, busy: '', busyText: '' };
  if (curMeeting.busy === 'speakers') lost.speakers = { segments: [], error: 'Interrupted — the background page restarted. Open this meeting in History and press Label speakers again.' };
  else lost.summary = { error: 'Interrupted — the background page restarted. Open this meeting in History and press Summarize again.' };
  onMeeting(lost);
}, 15000);

// ---------- init ----------
loadCalendar(false);
setupCompose();
fillLangSelects();
loadSettings().then(loadState);
