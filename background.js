// Live Interpreter – service worker.
// - Toolbar icon / Alt+Shift+L: open the panel (captioning starts only from the Start button).
// - Owns the offscreen "engine" document, which keeps running when the panel is closed.
// - Does the things the engine can't: tab capture IDs, storage, overlay injection, badge.
'use strict';
importScripts('common.js', 'calendar.js', 'slack-format.js');

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

// Cache settings so the click handler can decide synchronously whether to open the panel
// (sidePanel.open must be called before any await to keep the user gesture).
let cache = { ...DEFAULTS };
chrome.storage.local.get(DEFAULTS).then((s) => { cache = { ...DEFAULTS, ...s }; });
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  let settingsChanged = false;
  for (const [k, v] of Object.entries(changes)) {
    if (k in DEFAULTS) { cache[k] = v.newValue; settingsChanged = true; }
    if (k === 'calendarIcs') calCache = { url: '', at: 0, events: null, error: '' };
  }
  if (settingsChanged && (await hasEngine())) {
    send({ to: 'offscreen', cmd: 'settings', settings: await getSettings() });
  }
});

async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
}

// ---------- offscreen engine ----------
let creating = null;
async function hasEngine() {
  if (chrome.runtime.getContexts) {
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return ctx.length > 0;
  }
  return chrome.offscreen.hasDocument();
}
async function ensureEngine() {
  if (await hasEngine()) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Capture tab/microphone audio for live captions while the side panel is closed.',
    }).finally(() => { creating = null; });
  }
  await creating;
}
function send(msg) {
  return chrome.runtime.sendMessage(msg).catch(() => undefined);
}
function notifyPanel(text, isErr) {
  send({ to: 'panel', ev: 'notice', text, err: !!isErr });
}

// ---------- Google Calendar (secret iCal address) ----------
let calCache = { url: '', at: 0, events: null, error: '' };

async function calendarEvents(force) {
  const url = (cache.calendarIcs || '').trim();
  if (!url) return { events: [], error: '', configured: false };
  if (!force && calCache.url === url && calCache.events && Date.now() - calCache.at < 10 * 60000) {
    return { events: calCache.events, error: calCache.error, configured: true };
  }
  try {
    const res = await fetch(url.replace(/^webcal:/i, 'https:'), { cache: 'no-store' });
    if (!res.ok) throw new Error('calendar returned ' + res.status);
    const text = await res.text();
    if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('that address is not an iCal (.ics) calendar');
    calCache = { url, at: Date.now(), events: ICal.parse(text), error: '' };
  } catch (err) {
    calCache = { url, at: Date.now(), events: calCache.url === url ? calCache.events || [] : [], error: "Couldn't read the calendar: " + err.message };
  }
  return { events: calCache.events, error: calCache.error, configured: true };
}

// Today's (and early tomorrow's) events plus the one happening now.
async function calendarToday(force) {
  const { events, error, configured } = await calendarEvents(force);
  const d = new Date();
  const from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const list = configured ? ICal.expand(events, from, from + 36 * 3600000).filter((i) => !i.allDay) : [];
  return { configured, error, events: list, current: ICal.match(list, Date.now()) };
}

// The event to attach to a meeting that starts now: the panel's choice, or the current event.
async function meetingEvent() {
  const { override } = await chrome.storage.session.get({ override: 'auto' });
  if (override === 'none') return null;
  const today = await calendarToday(false);
  if (override !== 'auto') {
    const picked = today.events.find((e) => e.key === override);
    if (picked) return picked;
  }
  return today.current;
}

// Event that best fits a meeting from start to end (±10 min slack for late/early starts).
// The panel's manual choice wins; "keep" means: leave the meeting's event as it is.
async function bestEvent(start, end) {
  const { override } = await chrome.storage.session.get({ override: 'auto' });
  if (override === 'none') return { event: null };
  const { events, configured } = await calendarEvents(false);
  if (!configured) return { keep: true };
  const SLACK = 10 * 60000;
  const list = ICal.expand(events, start - 2 * 3600000, end + 2 * 3600000).filter((e) => !e.allDay);
  if (override !== 'auto') {
    const picked = list.find((e) => e.key === override);
    if (picked) return { event: picked };
  }
  const len = Math.max(60000, end - start);
  let best = null, bestScore = 0;
  for (const e of list) {
    const overlap = Math.min(end, e.end + SLACK) - Math.max(start, e.start - SLACK);
    if (overlap <= 0) continue;
    // Share of the meeting inside the (slackened) event, minus a little for distance between starts.
    const score = Math.min(overlap, len) / len - Math.min(1, Math.abs(start - e.start) / (3 * 3600000)) * 0.2 + (genericTitle(e.title) ? 0 : 0.05);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return { event: bestScore >= 0.3 ? best : null };
}

// ---------- saved meetings ----------
// Saves run one after another so a later read (e.g. Slack auto-send) sees the latest record.
let saveQueue = Promise.resolve();
function saveMeeting(m) {
  saveQueue = saveQueue.then(() => writeMeeting(m)).catch(() => {});
  return saveQueue;
}
async function writeMeeting(m) {
  const { meetings = [] } = await chrome.storage.local.get({ meetings: [] });
  const i = meetings.findIndex((x) => x.id === m.id);
  if (i >= 0) meetings[i] = m; else meetings.unshift(m);
  meetings.sort((a, b) => b.startedAt - a.startedAt);
  await chrome.storage.local.set({ meetings: meetings.slice(0, 50) });
}

// ---------- Slack: send meeting notes ----------
// Preferred: your own Slack app (bot token + your member ID) → a DM from "Live Interpreter",
// summary first, speaker transcript in the thread. Alternative: an incoming webhook.
async function slackApi(method, token, body) {
  try {
    const res = await fetch('https://slack.com/api/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    return await res.json().catch(() => ({ ok: false, error: 'http_' + res.status }));
  } catch (err) {
    return { ok: false, error: 'network', detail: err.message };
  }
}
const slackErr = (r) => 'Slack: ' + (LISlack.errors[r.error] || (r.error === 'network' ? 'couldn\'t reach slack.com (' + r.detail + ')' : r.error));

async function slackSend(id) {
  await saveQueue;
  const s = await getSettings();
  const { meetings = [] } = await chrome.storage.local.get({ meetings: [] });
  const rec = meetings.find((x) => x.id === id);
  if (!rec || !rec.summary || !rec.summary.data) return { ok: false, msg: 'Make the summary first.' };
  const token = (s.slackBotToken || '').trim(), target = (s.slackTarget || '').trim(), hook = (s.slackWebhook || '').trim();
  const summary = LISlack.summaryText(rec);
  const { title, lines } = LISlack.transcript(rec, rec.lines);
  const parts = LISlack.chunk(title, lines);
  if (token && target) {
    const first = await slackApi('chat.postMessage', token, { channel: target, text: summary, mrkdwn: true, unfurl_links: false });
    if (!first.ok) return { ok: false, msg: slackErr(first) };
    for (const text of parts) {
      const r = await slackApi('chat.postMessage', token, { channel: first.channel, thread_ts: first.ts, text, mrkdwn: true });
      if (!r.ok) return { ok: true, where: 'app', msg: 'Summary sent, but the transcript failed: ' + slackErr(r) };
    }
    return { ok: true, where: 'app' };
  }
  if (hook) {
    if (!/^https:\/\/hooks\.slack\.com\//.test(hook)) return { ok: false, msg: 'That Slack webhook address should start with https://hooks.slack.com/' };
    try {
      for (const text of [summary, ...parts]) {
        const res = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, mrkdwn: true }) });
        if (!res.ok) return { ok: false, msg: `Slack webhook said ${res.status} ${(await res.text()).slice(0, 80)}` };
      }
      return { ok: true, where: 'webhook' };
    } catch (err) {
      return { ok: false, msg: 'Couldn\'t reach Slack: ' + err.message };
    }
  }
  return { ok: false, msg: 'not-configured' };
}

async function slackTest() {
  const s = await getSettings();
  const token = (s.slackBotToken || '').trim(), target = (s.slackTarget || '').trim();
  if (!token || !target) return { ok: false, msg: 'Add the bot token and your member ID first.' };
  if (!/^xox[bp]-/.test(token)) return { ok: false, msg: 'The token should start with xoxb- (Bot User OAuth Token).' };
  const r = await slackApi('chat.postMessage', token, { channel: target, text: ':wave: Live Interpreter is connected. Meeting summaries will arrive here.' });
  return r.ok ? { ok: true } : { ok: false, msg: slackErr(r) };
}

// ---------- start / stop ----------
async function startCaptioning(tab) {
  const settings = await getSettings();
  if (!apiKeys(settings).length && settings.stt !== 'whisper') {
    notifyPanel('Add your Gemini API key in Settings first.', true);
    return;
  }
  let streamId = null;
  if (settings.audioSource !== 'mic') {
    if (!tab || /^(chrome|edge|about|chrome-extension|devtools):/.test(tab.url || '')) {
      notifyPanel("Chrome doesn't allow capturing its own pages. Switch to a normal website tab, click the toolbar icon there, then press Start.", true);
      return;
    }
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    } catch (err) {
      notifyPanel('This tab hasn\'t been opened with Live Interpreter yet. Click the Live Interpreter toolbar icon once while this tab is showing, then press Start.', true);
      return;
    }
  }
  await ensureEngine();
  const persisted = await chrome.storage.local.get({ modelBlockedUntil: {}, geminiUsage: { day: '', count: 0 } });
  const event = await meetingEvent().catch(() => null);
  await send({
    to: 'offscreen', cmd: 'start', settings, persisted, streamId, meeting: event,
    tabId: settings.audioSource === 'mic' ? null : tab?.id ?? null,
    title: tab?.title || '',
  });
}

async function stopCaptioning() {
  if (await hasEngine()) await send({ to: 'offscreen', cmd: 'stop' });
  setBadge(false);
}

async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return t;
}

// ---------- toolbar icon, menu, shortcuts ----------
// Clicking the icon only opens the panel. It also grants this tab's capture
// permission (activeTab), which the panel's Start button relies on.
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  chrome.storage.session.set({ invokedTabId: tab.id });
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'li-start', title: 'Caption this tab', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'li-stop', title: 'Stop captions', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'li-panel', title: 'Show transcript panel', contexts: ['action'] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'li-panel') chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  else if (info.menuItemId === 'li-stop') stopCaptioning();
  else if (info.menuItemId === 'li-start') startCaptioning(tab);
});

chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd === 'stop-captions') stopCaptioning();
  else if (cmd === 'show-panel' && tab) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
});

// ---------- badge ----------
function setBadge(on) {
  chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  chrome.action.setTitle({ title: on ? 'Live Interpreter — captioning (right-click to stop)' : 'Live Interpreter — click to open' });
}

// ---------- side panel presence ----------
// Panel open  -> transcript lives in the panel, floating captions hidden.
// Panel closed while captioning -> floating captions on the page.
let panelPorts = 0;
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'panel') return;
  panelPorts++;
  hideOverlayNow();
  port.onDisconnect.addListener(() => {
    panelPorts = Math.max(0, panelPorts - 1);
    if (panelPorts === 0) showOverlayNow();
  });
});

async function panelIsOpen() {
  if (panelPorts > 0) return true;
  try {   // service worker may have restarted and lost the count
    const ctx = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] });
    return ctx.length > 0;
  } catch { return false; }
}

async function hideOverlayNow() {
  const tab = lastOverlayTab ?? (await chrome.storage.session.get({ overlayTab: null })).overlayTab;
  if (tab != null) chrome.tabs.sendMessage(tab, { type: 'li-hide' }).catch(() => {});
}

async function showOverlayNow() {
  const st = await chrome.storage.session.get({ running: false });
  if (!st.running || !cache.overlayOn || !(await hasEngine())) return;
  const snap = await send({ to: 'offscreen', cmd: 'snapshot' });
  if (snap && (snap.items.length || snap.interim)) routeOverlay(snap, lastRoute.tabId ?? st.tabId, cache.overlayFollow, true);
}

// ---------- floating captions routing ----------
let lastOverlayTab = null;
let lastSnapshot = null;
let lastRoute = { tabId: null, follow: false };
const injectBlocked = new Map();

async function overlayTarget(tabId, follow) {
  if (!follow && tabId != null) return tabId;
  const t = await activeTab();
  return t ? t.id : null;
}

async function routeOverlay(msg, tabId, follow, force) {
  if (msg.type === 'li-overlay') lastSnapshot = msg;
  lastRoute = { tabId, follow };
  if (msg.type === 'li-overlay' && !force && (await panelIsOpen())) return;
  const target = await overlayTarget(tabId, follow);
  if (msg.type === 'li-hide') {
    if (lastOverlayTab != null) chrome.tabs.sendMessage(lastOverlayTab, msg).catch(() => {});
    if (target != null && target !== lastOverlayTab) chrome.tabs.sendMessage(target, msg).catch(() => {});
    return;
  }
  if (target == null) return;
  if (lastOverlayTab != null && lastOverlayTab !== target) {
    chrome.tabs.sendMessage(lastOverlayTab, { type: 'li-hide' }).catch(() => {});
  }
  lastOverlayTab = target;
  chrome.storage.session.set({ overlayTab: target });
  try {
    await chrome.tabs.sendMessage(target, msg);
  } catch {
    if ((injectBlocked.get(target) || 0) > Date.now()) return;
    try {
      await chrome.scripting.executeScript({ target: { tabId: target }, files: ['overlay.js'] });
      await chrome.tabs.sendMessage(target, msg);
    } catch {
      injectBlocked.set(target, Date.now() + 10000);
    }
  }
}

chrome.tabs.onActivated.addListener(async () => {
  const st = await chrome.storage.session.get({ running: false });
  if (!st.running || !cache.overlayOn) return;
  if (!(lastRoute.follow || lastRoute.tabId == null)) return;
  if (await panelIsOpen()) return;
  const snap = lastSnapshot || (await send({ to: 'offscreen', cmd: 'snapshot' }));
  if (snap) routeOverlay(snap, lastRoute.tabId, lastRoute.follow);
});

// ---------- messages from engine, panel and overlay ----------
chrome.runtime.onMessage.addListener((m, sender, sendResponse) => {
  if (!m) return false;
  if (m.type === 'li-stop') { stopCaptioning(); return false; }   // ■ on the floating bar
  if (m.to !== 'bg') return false;
  switch (m.cmd) {
    case 'overlay':
      routeOverlay(m.msg, m.tabId, m.follow);
      break;
    case 'persist':
      chrome.storage.local.set(m.data);
      break;
    case 'running':
      chrome.storage.session.set({ running: !!m.running, tabId: m.tabId ?? null });
      setBadge(!!m.running);
      break;
    case 'openMicPage':
      chrome.tabs.create({ url: chrome.runtime.getURL('mic.html') });
      break;
    case 'start':   // Start button in the panel
      activeTab().then(startCaptioning);
      break;
    case 'stop':
      stopCaptioning();
      break;
    case 'preloadWhisper':
      ensureEngine().then(async () => send({ to: 'offscreen', cmd: 'preloadWhisper', settings: await getSettings() }));
      break;
    case 'compose':
      ensureEngine()
        .then(async () => chrome.runtime.sendMessage({ to: 'offscreen', cmd: 'compose', text: m.text, from: m.from, toLang: m.toLang, tone: m.tone, mode: m.mode, all: !!m.all, length: m.length, settings: await getSettings() }))
        .then((r) => sendResponse(r || { ok: false, msg: 'No response from engine' }), (err) => sendResponse({ ok: false, msg: err.message }));
      return true;   // async response
    case 'calendar':
      calendarToday(!!m.force).then(sendResponse, (err) => sendResponse({ configured: true, error: err.message, events: [] }));
      return true;
    case 'matchEvent':
      bestEvent(m.start, m.end).then(sendResponse, () => sendResponse({ keep: true }));
      return true;
    case 'saveMeeting':
      saveMeeting(m.meeting);
      break;
    case 'notesReady':   // engine finished a summary → auto-send to Slack if set up
      getSettings().then(async (s) => {
        if (!s.slackAutoSend || !((s.slackBotToken && s.slackTarget) || s.slackWebhook)) return;
        const r = await slackSend(m.id);
        notifyPanel(r.ok ? '📨 Meeting notes sent to Slack' + (r.msg ? ' — ' + r.msg : '') : 'Couldn\'t send notes to Slack: ' + r.msg, !r.ok || !!r.msg);
      });
      break;
    case 'slackSend':
      slackSend(m.id).then(sendResponse, (err) => sendResponse({ ok: false, msg: err.message }));
      return true;
    case 'slackTest':
      slackTest().then(sendResponse, (err) => sendResponse({ ok: false, msg: err.message }));
      return true;
    case 'notes':
      // Answers as soon as the work has started; progress arrives as 'meeting' events.
      ensureEngine().then(async () => {
        sendResponse(await chrome.runtime.sendMessage({ to: 'offscreen', cmd: 'notes', what: m.what, record: m.record || null, settings: await getSettings() }));
      }).catch((err) => sendResponse({ ok: false, msg: err.message }));
      return true;
    case 'voice':
      // Speaker names / saved voiceprints (kept by the engine on this PC).
      ensureEngine().then(async () => {
        sendResponse(await chrome.runtime.sendMessage({ to: 'offscreen', cmd: 'voice', op: m.op, key: m.key, name: m.name, profile: m.profile, record: m.record || null, settings: await getSettings() }));
      }).catch((err) => sendResponse({ ok: false, msg: err.message }));
      return true;
    case 'clear':
      hasEngine().then((ok) => ok && send({ to: 'offscreen', cmd: 'clear' }));
      break;
    default:
      return false;
  }
  return false;
});

// Engine gone (e.g. browser restarted) -> clear the badge.
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.session.set({ running: false, tabId: null });
  setBadge(false);
});
