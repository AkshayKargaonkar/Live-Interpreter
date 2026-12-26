// Live Interpreter – "type in English, get Japanese" assist (content script on every site).
// While you type English in any text box (Slack, Gmail, forms, chat apps…), waits for a
// 2-second pause, asks Gemini (through the extension's Write-panel translator) for a Japanese
// version and shows it in a small card next to the box. Click "Replace" (or Alt+J) to swap
// the English for the Japanese. Nothing is ever sent automatically.
// Off by default. Press Alt+Shift+J in any text box to turn suggestions on (or off) for
// that site; the sites are listed in the panel's Settings ("Suggesting on").
// Password, email, number, card and other personal fields are never read.
'use strict';

(() => {
  if (window.__liTypeAssist) return;
  window.__liTypeAssist = true;
  if (location.protocol === 'chrome-extension:') return;
  const log = (...a) => console.debug('[LiveInterp assist]', ...a);
  const SITE = location.hostname;

  const WAIT_MS = 2000;          // pause before translating
  const MIN_LETTERS = 3;         // ignore tiny inputs like "ok"
  const TONES = ['casual', 'friendly', 'polite', 'business', 'formal'];   // slider stops, left → right
  const LENGTHS = ['short', 'normal', 'long'];
  const STR = {
    en: { replace: 'Replace', hint: 'Alt+J', typing: 'typing', translating: 'translating', close: 'Close (Esc)', tone: 'Tone',
      levels: ['Casual', 'Friendly', 'です・ます', 'Business', 'Formal 敬語'], endL: 'Casual', endR: '敬語',
      lens: ['Short', 'As typed', 'Fuller'], lenTitle: ['Shorter and more direct', 'Only what you typed', 'Adds the usual polite phrases (お疲れ様です…)'],
      skip: 'Off here', skipTitle: 'Stop suggesting on this site (Alt+Shift+J turns it back on)', on: 'Suggesting on', off: 'Suggestions off', reloaded: 'Live Interpreter was reloaded — refresh this tab.', nokey: 'Add your Gemini API key in Live Interpreter → Settings first.' },
    ja: { replace: '置き換え', hint: 'Alt+J', typing: '入力中', translating: '翻訳中', close: '閉じる（Esc）', tone: 'トーン',
      levels: ['カジュアル', 'フレンドリー', 'です・ます', 'ビジネス', '敬語'], endL: 'カジュアル', endR: '敬語',
      lens: ['短く', 'そのまま', '長め'], lenTitle: ['短く簡潔に', '入力した内容だけ', 'お疲れ様です等の定型句を添える'],
      skip: 'ここでオフ', skipTitle: 'このサイトでの提案をオフにします（Alt+Shift+Jで再びオン）', on: '提案オン', off: '提案オフ', reloaded: 'Live Interpreterが再読み込みされました — このタブを更新してください。', nokey: '先に Live Interpreter → 設定 でGemini APIキーを追加してください。' },
  };
  let ui_lang = 'en';
  const S = (k) => (STR[ui_lang] || STR.en)[k];

  let enabled = true;
  let skipped = true;            // true until this site is turned on (Alt+Shift+J)
  let tone = 'polite';
  let length = 'normal';
  let editor = null;             // the text box currently being watched
  let lastSeen = '';
  let timer = null;
  let seq = 0;
  let shownFor = '';             // source text the visible translation belongs to
  let result = null;             // { text, variants: { casual: {translation, back}, … } }
  let dismissedFor = null;       // text the user closed the card on
  const cache = new Map();       // length + text -> variants for all five tones

  // ---------- settings ----------
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  try {
    chrome.storage.local.get({ slackTone: 'polite', assistLength: 'normal', uiLang: '', assistSites: [] }).then((s) => {
      skipped = !(s.assistSites || []).includes(SITE);
      setUiLang(s.uiLang || ((navigator.language || '').startsWith('ja') ? 'ja' : 'en'));
      tone = TONES.includes(s.slackTone) ? s.slackTone : 'polite';
      length = LENGTHS.includes(s.assistLength) ? s.assistLength : 'normal';
      syncControls();
    });
    chrome.storage.onChanged.addListener((c, area) => {
      if (area !== 'local') return;
      if (c.uiLang) setUiLang(c.uiLang.newValue);
      if (c.assistSites) { skipped = !(c.assistSites.newValue || []).includes(SITE); if (skipped) hide(); }
      if (c.slackTone && TONES.includes(c.slackTone.newValue) && c.slackTone.newValue !== tone) { tone = c.slackTone.newValue; syncControls(); if (result) showResult(result.text, result.variants); }
      if (c.assistLength && LENGTHS.includes(c.assistLength.newValue) && c.assistLength.newValue !== length) { length = c.assistLength.newValue; syncControls(); }
    });
  } catch {}

  // ---------- finding and reading the text box ----------
  // Personal / non-prose fields are never read or sent anywhere.
  const PRIVATE_AC = /(^|\s)(username|email|tel|password|current-password|new-password|one-time-code|cc-|name|given-name|family-name|address|street|postal|country|bday|organization)/i;
  const PRIVATE_NAME = /pass|pwd|otp|code|card|cvc|cvv|ssn|iban|account|email|e-mail|phone|tel|zip|postal|user(name)?|login/i;

  // Search boxes (Google, site search…) are skipped: you want to search in what you typed.
  const isSearch = (el) => el.getAttribute('role') === 'combobox' || el.getAttribute('type') === 'search'
    || /^(q|query|search|search_query|s|k|keyword)$/i.test(el.name || '')
    || /search|検索/i.test((el.getAttribute('aria-label') || '') + ' ' + (el.placeholder || '') + ' ' + (el.id || ''))
    || !!el.closest('form[role="search"], [role="search"]');

  const isField = (el) => {
    if (isSearch(el)) return false;
    if (el.tagName === 'TEXTAREA') return !el.readOnly && !el.disabled;
    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type !== 'text') return false;
      if (el.readOnly || el.disabled) return false;
      if (PRIVATE_AC.test(el.autocomplete || '')) return false;
      if (PRIVATE_NAME.test((el.name || '') + ' ' + (el.id || ''))) return false;
      return true;
    }
    return false;
  };

  function findEditor(node) {
    const el = node && node.nodeType === 1 ? node : node?.parentElement;
    if (!el || host.contains(el)) return null;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return isField(el) ? el : null;
    const ce = el.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]');
    if (!ce) return null;
    // Use the outermost editable element (the whole editor, not an inner paragraph).
    let top = ce;
    while (top.parentElement && top.parentElement.isContentEditable) top = top.parentElement;
    return top;
  }
  const isPlain = (ed) => ed.tagName === 'TEXTAREA' || ed.tagName === 'INPUT';

  // Text of one node, keeping emoji (:smile:) and line breaks the way Slack would send them.
  function nodeText(n) {
    if (n.nodeType === 3) return n.data;
    if (n.nodeType !== 1) return '';
    const tag = n.tagName;
    if (tag === 'BR') return '\n';
    if (tag === 'IMG') return n.getAttribute('data-stringify-text') || n.getAttribute('alt') || '';
    let s = '';
    for (const c of n.childNodes) s += nodeText(c);
    return s;
  }

  function readText(ed) {
    if (isPlain(ed)) return ed.value.trim();
    const blocks = [...ed.children].filter((c) => /^(P|DIV|LI|PRE|BLOCKQUOTE)$/.test(c.tagName));
    const raw = blocks.length ? blocks.map(nodeText).join('\n') : nodeText(ed);
    return raw.replace(/[​﻿]/g, '').replace(/\n+$/, '').trim();
  }

  // Mostly English? (ignores URLs, @mentions, :emoji: and code)
  function looksEnglish(text) {
    const t = text.replace(/https?:\/\/\S+|@\S+|:[a-z0-9_+-]+:|`[^`]*`/gi, '');
    const latin = (t.match(/[A-Za-z]/g) || []).length;
    const ja = (t.match(/[぀-ヿ㐀-鿿ｦ-ﾟ]/g) || []).length;
    return latin >= MIN_LETTERS && ja / (latin + ja) < 0.2;
  }

  const norm = (s) => s.replace(/\s+/g, '');

  // ---------- card UI (shadow DOM so Slack's CSS can't touch it) ----------
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;z-index:2147483646;left:0;top:0;display:none;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      .card { box-sizing: border-box; font: 13px/1.45 "Segoe UI", system-ui, "Yu Gothic UI", "Meiryo", sans-serif;
        background: #2d2d2d; color: #fff; border: 1px solid #555; border-radius: 6px;
        box-shadow: 0 8px 24px rgba(0,0,0,.35); padding: 8px 10px; max-height: 45vh; display: flex; flex-direction: column; gap: 6px; }
      .top { display: flex; align-items: center; gap: 8px; }
      .label { font-weight: 600; font-size: 11px; letter-spacing: .04em; color: #aaa; white-space: nowrap; }
      .state { font-size: 11px; color: #888; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      select { font: inherit; font-size: 11px; padding: 2px 4px; border: 1px solid #555; border-radius: 4px; background: #3c3c3c; color: #fff; outline: none; }
      select:focus { border-color: #0078d4; }
      .x { border: 0; background: none; color: #888; font-size: 14px; cursor: pointer; padding: 0 2px; line-height: 1; }
      .x:hover { color: #fff; }
      .body { overflow: auto; display: flex; flex-direction: column; gap: 3px; }
      .ja { font-size: 14px; white-space: pre-wrap; word-break: break-word; transition: opacity .15s; }
      .back { font-size: 11px; color: #aaa; white-space: pre-wrap; word-break: break-word; }
      .stale .ja, .stale .back { opacity: .45; }
      .err { color: #ff5555; font-size: 12px; }
      .row { display: flex; align-items: center; gap: 8px; }
      .hint { font-size: 11px; color: #888; flex: 1; text-align: right; }
      .skip { font: inherit; font-size: 11px; color: #888; background: none; border: 1px solid transparent; border-radius: 4px; padding: 2px 6px; cursor: pointer; }
      .skip:hover { color: #fff; border-color: #555; }
      .replace { font: inherit; font-weight: 600; font-size: 12px; background: #0078d4; color: #fff; border: 0; border-radius: 4px; padding: 5px 14px; cursor: pointer; }
      .replace:hover { background: #1a8ae6; }
      .replace:disabled { background: #505050; color: #aaa; cursor: default; }
      .skip.small { padding: 1px 5px; }
      .ctrl { display: flex; align-items: center; gap: 8px; padding-top: 2px; border-top: 1px solid #3c3c3c; }
      .slider { flex: 1; min-width: 120px; display: flex; flex-direction: column; gap: 1px; padding-top: 6px; position: relative; }
      .ticks { position: absolute; left: 7px; right: 7px; top: 13px; height: 4px; display: flex; justify-content: space-between; pointer-events: none; }
      .ticks i { width: 4px; height: 4px; border-radius: 50%; background: #888; margin-left: -2px; margin-right: -2px; }
      .ends { display: flex; justify-content: space-between; font-size: 10px; color: #888; }
      input[type=range] { -webkit-appearance: none; appearance: none; width: 100%; height: 18px; margin: 0; background: transparent; cursor: pointer; position: relative; z-index: 1; }
      input[type=range]::-webkit-slider-runnable-track { height: 4px; border-radius: 2px;
        background: rgba(255,255,255,.12); }
      input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; margin-top: -5px; border-radius: 50%; background: #0078d4; border: 2px solid #fff; box-shadow: 0 1px 3px rgba(0,0,0,.4); }
      input[type=range]:focus { outline: none; }
      input[type=range]:focus::-webkit-slider-thumb { box-shadow: 0 0 0 3px rgba(0,120,212,.45); }
      .lvl { min-width: 76px; text-align: center; font-size: 11px; font-weight: 600; color: #fff; background: #3c3c3c; border-radius: 10px; padding: 2px 8px; white-space: nowrap; }
      .seg { display: inline-flex; border: 1px solid #555; border-radius: 4px; overflow: hidden; flex: none; }
      .seg button { font: inherit; font-size: 11px; background: none; color: #bbb; border: 0; padding: 3px 8px; cursor: pointer; }
      .seg button + button { border-left: 1px solid #555; }
      .seg button:hover { color: #fff; background: #3a3a3a; }
      .seg button.on { background: #0078d4; color: #fff; }
      .dots::after { content: ''; animation: d 1.2s steps(4) infinite; }
      @keyframes d { 0% { content: ''; } 25% { content: '.'; } 50% { content: '..'; } 75% { content: '...'; } }
    </style>
    <div class="card" part="card">
      <div class="top">
        <span class="label">日本語訳</span>
        <span class="state"></span>
        <button class="skip small"></button>
        <button class="x" title="Close (Esc)">✕</button>
      </div>
      <div class="body"><div class="ja"></div><div class="back"></div></div>
      <div class="ctrl">
        <div class="slider">
          <div class="ticks"><i></i><i></i><i></i><i></i><i></i></div>
          <input type="range" class="tone" min="0" max="4" step="1" value="2" title="Tone">
          <div class="ends"><span class="endL">Casual</span><span class="endR">敬語</span></div>
        </div>
        <span class="lvl">です・ます</span>
      </div>
      <div class="row">
        <div class="seg"><button data-len="short">Short</button><button data-len="normal">As typed</button><button data-len="long">Fuller</button></div>
        <span class="hint">Alt+J</span><button class="replace" disabled>Replace</button>
      </div>
    </div>`;
  const ui = {
    card: root.querySelector('.card'), state: root.querySelector('.state'), tone: root.querySelector('.tone'),
    x: root.querySelector('.x'), ja: root.querySelector('.ja'), back: root.querySelector('.back'),
    replace: root.querySelector('.replace'), body: root.querySelector('.body'), skip: root.querySelector('.skip'),
    lvl: root.querySelector('.lvl'), endL: root.querySelector('.endL'), endR: root.querySelector('.endR'),
    lens: [...root.querySelectorAll('.seg button')],
  };
  (document.body || document.documentElement).appendChild(host);

  // Keep focus (and the caret) in Slack's box when clicking the card.
  ui.card.addEventListener('mousedown', (e) => { if (e.target !== ui.tone) e.preventDefault(); });

  // Slider: switching between the five tones is instant (all five come back in one request).
  function syncControls() {
    const i = Math.max(0, TONES.indexOf(tone));
    ui.tone.value = String(i);
    ui.lvl.textContent = S('levels')[i];
    ui.lens.forEach((b, k) => b.classList.toggle('on', b.dataset.len === length));
  }
  ui.tone.addEventListener('input', () => {
    tone = TONES[+ui.tone.value] || 'polite';
    syncControls();
    if (result) showResult(result.text, result.variants);
  });
  ui.tone.addEventListener('change', () => {
    try { chrome.storage.local.set({ slackTone: tone }); } catch {}
    editor?.focus();
  });
  ui.lens.forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.len === length) return;
    length = b.dataset.len;
    syncControls();
    try { chrome.storage.local.set({ assistLength: length }); } catch {}
    editor?.focus();
    translateNow();
  }));
  ui.x.addEventListener('click', () => { dismissedFor = editor ? readText(editor) : ''; hide(); editor?.focus(); });
  ui.replace.addEventListener('click', doReplace);
  ui.skip.addEventListener('click', () => { setSite(false); editor?.focus(); });

  // Turn this site on/off and remember it.
  async function setSite(on) {
    skipped = !on;
    if (!on) hide();
    toast(on ? S('on') + ' · ' + SITE : S('off') + ' · ' + SITE);
    try {
      const { assistSites = [] } = await chrome.storage.local.get({ assistSites: [] });
      const next = on ? [...new Set([...assistSites, SITE])] : assistSites.filter((x) => x !== SITE);
      chrome.storage.local.set({ assistSites: next });
    } catch {}
    if (on && editor && editor.isConnected && looksEnglish(readText(editor))) translateNow();
  }

  // Small confirmation pill near the text box.
  const tip = document.createElement('div');
  tip.style.cssText = 'position:fixed;z-index:2147483647;display:none;pointer-events:none;font:12px/1.4 "Segoe UI",system-ui,sans-serif;background:#2d2d2d;color:#fff;border:1px solid #555;border-radius:4px;padding:5px 10px;box-shadow:0 4px 14px rgba(0,0,0,.35);';
  (document.body || document.documentElement).appendChild(tip);
  let tipTimer = null;
  function toast(text) {
    tip.textContent = text;
    tip.style.display = 'block';
    const r = editor && editor.isConnected ? editor.getBoundingClientRect() : { left: window.innerWidth / 2 - 80, top: 60 };
    tip.style.left = Math.max(8, Math.min(r.left, window.innerWidth - tip.offsetWidth - 8)) + 'px';
    const below = (r.bottom || r.top) + 6;   // below the box, so it never covers the card
    tip.style.top = (below + tip.offsetHeight < window.innerHeight - 8 ? below : Math.max(8, r.top - tip.offsetHeight - 6)) + 'px';
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => { tip.style.display = 'none'; }, 1600);
  }
  function setUiLang(l) {
    ui_lang = l === 'ja' ? 'ja' : 'en';
    ui.replace.textContent = S('replace');
    root.querySelector('.hint').textContent = S('hint');
    ui.skip.textContent = S('skip');
    ui.skip.title = S('skipTitle');
    ui.x.title = S('close');
    ui.tone.title = S('tone');
    ui.endL.textContent = S('endL');
    ui.endR.textContent = S('endR');
    ui.lens.forEach((b, k) => { b.textContent = S('lens')[k]; b.title = S('lenTitle')[k]; });
    syncControls();
  }

  const visible = () => host.style.display !== 'none';

  function anchorRect() {
    if (!editor) return null;
    // Slack: use the whole message box frame, not just the text line.
    const box = editor.closest('.c-wysiwyg_container, [data-qa="message_input"]') || editor;
    return box.getBoundingClientRect();
  }

  // Sit right above the box, same left edge; else below it; for very tall editors,
  // tuck it inside the bottom of the visible part of the box.
  function place() {
    const r = anchorRect();
    if (!r || !r.width) return;
    const w = Math.min(Math.max(r.width, 320), 620, window.innerWidth - 16);
    host.style.width = w + 'px';
    host.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
    const h = host.offsetHeight || 120;
    let top;
    if (r.top - h - 6 >= 8) top = r.top - h - 6;
    else if (r.bottom + 6 + h <= window.innerHeight - 8) top = r.bottom + 6;
    else top = Math.min(r.bottom, window.innerHeight) - h - 8;
    host.style.top = Math.max(8, top) + 'px';
  }

  function show() {
    if (!visible()) host.style.display = 'block';
    place();
  }

  function hide() {
    host.style.display = 'none';
    clearTimeout(timer);
    seq++;
    result = null;
    shownFor = '';
  }

  function render({ state = '', ja, back, err, stale = false, canReplace = false }) {
    ui.state.innerHTML = state;
    if (err !== undefined) { ui.ja.innerHTML = ''; ui.ja.append(Object.assign(document.createElement('div'), { className: 'err', textContent: err })); ui.back.textContent = ''; }
    if (ja !== undefined) { ui.ja.textContent = ja; ui.back.textContent = back ? '↩ ' + back : ''; }
    ui.body.classList.toggle('stale', stale);
    ui.replace.disabled = !canReplace;
    syncControls();
    show();
  }

  // ---------- translating ----------
  function onInput(e) {
    if (!enabled || skipped) return;
    const ed = findEditor(e.target);
    if (!ed) return;
    if (ed !== editor) { lastSeen = ''; log('watching', ed.tagName, ed.className || ''); }
    editor = ed;
    const text = readText(ed);
    if (text === lastSeen) return;   // keyup without a change
    lastSeen = text;
    if (!text || !looksEnglish(text)) { if (visible()) hide(); return; }
    if (dismissedFor !== null && text === dismissedFor) return;
    dismissedFor = null;
    clearTimeout(timer);
    timer = setTimeout(translateNow, WAIT_MS);
    // Card already open: keep showing the last translation, dimmed, until the pause.
    if (visible() && text !== shownFor) {
      render({ state: S('typing') + '<span class="dots"></span>', stale: true, canReplace: !!result });
    }
  }

  async function translateNow() {
    clearTimeout(timer);
    if (!editor || !editor.isConnected) return hide();
    const text = readText(editor);
    if (!text || !looksEnglish(text)) return hide();
    const key = 'a3\u0000' + length + '\u0000' + text;
    const mine = ++seq;
    const hit = cache.get(key);
    if (hit) return showResult(text, hit);
    if (!alive()) return render({ err: S('reloaded') });
    render({ state: S('translating') + '<span class="dots"></span>', stale: !!result, canReplace: false,
      ...(result ? {} : { ja: '', back: '' }) });
    let r;
    try {
      r = await chrome.runtime.sendMessage({ to: 'bg', cmd: 'compose', text, from: 'en', toLang: 'ja', mode: 'assist', all: true, length });
    } catch (err) {
      r = { ok: false, msg: /invalidated/i.test(err.message) ? S('reloaded') : err.message };
    }
    if (mine !== seq) return;   // newer request or card closed
    if (!r || !r.ok) {
      let msg = (r && r.msg) || 'No response';
      try {
        const s = await chrome.storage.local.get({ apiKey: '', apiKey2: '', apiKey3: '' });
        if (![s.apiKey, s.apiKey2, s.apiKey3].some((k) => (k || '').trim())) msg = S('nokey');
      } catch {}
      if (mine !== seq) return;
      return render({ err: msg });
    }
    const val = r.variants || { [tone]: { translation: r.translation, back: r.back || '' } };
    cache.set(key, val);
    if (cache.size > 100) cache.delete(cache.keys().next().value);
    showResult(text, val);
  }

  // The version for the current slider position (nearest available tone as a fallback).
  function pick(variants) {
    if (variants[tone]) return variants[tone];
    const i = TONES.indexOf(tone);
    for (let d = 1; d < TONES.length; d++) {
      const v = variants[TONES[i - d]] || variants[TONES[i + d]];
      if (v) return v;
    }
    return { translation: '', back: '' };
  }

  function showResult(text, variants) {
    result = { text, variants };
    shownFor = text;
    const v = pick(variants);
    const current = editor && editor.isConnected ? readText(editor) : text;
    const stale = current !== text;
    render({ state: stale ? S('typing') + '<span class="dots"></span>' : '', ja: v.translation, back: v.back, stale, canReplace: true });
  }

  // ---------- replacing ----------
  function selectAll(ed) {
    ed.focus();
    const range = document.createRange();
    range.selectNodeContents(ed);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function selectAllAny(ed) {
    if (isPlain(ed)) { ed.focus(); ed.select(); } else selectAll(ed);
  }

  // Plain <textarea>/<input>: set the value the way frameworks (React etc.) notice.
  function setPlain(ed, text) {
    const proto = ed.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(ed, text);
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function viaInsert(ed, text) {
    if (isPlain(ed)) { ed.focus(); ed.select(); document.execCommand('insertText', false, text); return; }
    selectAll(ed);
    document.execCommand('insertText', false, text);
  }

  function viaPaste(ed, text) {
    selectAll(ed);
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }

  function doReplace() {
    if (!result || !editor || !editor.isConnected) return;
    const ja = pick(result.variants).translation;
    if (!ja) return;
    const ed = editor;
    if (isPlain(ed)) {
      hide();
      dismissedFor = ja;
      viaInsert(ed, ja);   // keeps Ctrl+Z working
      if (norm(ed.value) !== norm(ja)) setPlain(ed, ja);
      ed.setSelectionRange(ed.value.length, ed.value.length);
      return;
    }
    const multi = ja.includes('\n');
    const methods = multi ? [viaPaste, viaInsert] : [viaInsert, viaPaste];
    hide();
    dismissedFor = ja;
    methods[0](ed, ja);
    setTimeout(() => {
      if (norm(readText(ed)) !== norm(ja)) methods[1](ed, ja);
      // Caret to the end so Enter sends it.
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(ed);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }, 60);
  }

  // ---------- events ----------
  document.addEventListener('input', onInput, true);
  document.addEventListener('keyup', onInput, true);   // backup for editors that swallow input events
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyJ') {
      const ed = findEditor(e.composedPath ? e.composedPath()[0] : e.target) || (host.contains(document.activeElement) ? editor : null);
      if (!ed && !visible()) return;
      e.preventDefault(); e.stopPropagation();
      if (ed) editor = ed;
      setSite(skipped);
      return;
    }
    if (!visible()) return;
    if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyJ')) {
      if (!ui.replace.disabled) { e.preventDefault(); e.stopPropagation(); doReplace(); }
    } else if (e.key === 'Escape') {
      dismissedFor = editor ? readText(editor) : '';
      hide();
    }
  }, true);
  // Moving to another box (or away from the box) closes the card.
  document.addEventListener('focusin', (e) => {
    if (!visible() || host.contains(e.target) || e.target === host) return;
    if (findEditor(e.target) !== editor) hide();
  }, true);

  // Follow the box as it grows/moves; close when the message is sent (box emptied) or gone.
  setInterval(() => {
    if (!visible()) return;
    if (!editor || !editor.isConnected || !readText(editor) || skipped) return hide();
    const r = editor.getBoundingClientRect();
    if (!r.width && !r.height) return hide();   // box hidden (e.g. dialog closed)
    place();
  }, 250);
  window.addEventListener('resize', () => visible() && place());
})();
