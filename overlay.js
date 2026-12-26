// Floating captions injected into the page. Receives caption snapshots from the
// side panel and draws a draggable subtitle bar (Shadow DOM, so page CSS can't
// interfere). Safe to inject more than once.
(() => {
  if (window.__liOverlay) return;
  window.__liOverlay = true;

  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
<style>
  .box {
    position: fixed; left: 50%; bottom: 8%; transform: translateX(-50%);
    width: min(960px, 86vw); box-sizing: border-box;
    background: rgba(12, 12, 14, .80); color: #fff;
    border-radius: 12px; padding: 6px 18px 12px;
    font: 500 var(--fs, 24px)/1.35 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif;
    text-align: center; box-shadow: 0 6px 28px rgba(0,0,0,.35);
    transition: opacity .5s; pointer-events: auto;
  }
  .box.hidden { display: none; }
  .box.idle { opacity: 0; pointer-events: none; }
  .bar {
    display: flex; justify-content: space-between; align-items: center;
    height: 0; opacity: 0; overflow: hidden; transition: height .15s, opacity .15s, margin .15s;
    font: 12px/1 system-ui, sans-serif; color: rgba(255,255,255,.6);
    cursor: move; user-select: none; touch-action: none;
  }
  .box:hover .bar, .box.dragging .bar { height: 24px; opacity: 1; margin-bottom: 4px; }
  button {
    all: unset; cursor: pointer; padding: 3px 7px; border-radius: 5px;
    color: #fff; font: 12px/1 system-ui, sans-serif;
  }
  button:hover { background: rgba(255,255,255,.18); }
  .lines { display: flex; flex-direction: column; gap: 4px; max-height: 45vh; overflow: hidden; justify-content: flex-end; }
  .item.old { opacity: .55; }
  .tr { text-shadow: 0 1px 2px #000; }
  .src { color: rgba(255,255,255,.72); font-size: .7em; }
  .item.interim .tr, .item.interim .src { font-style: italic; }
  .item.interim .tr { color: #cfe1ff; }
</style>
<div class="box hidden">
  <div class="bar">
    <span>⠿ drag · Alt+Shift+P transcript</span>
    <span>
      <button data-a="smaller" title="Smaller text">A−</button>
      <button data-a="bigger" title="Bigger text">A+</button>
      <button data-a="stop" title="Stop captions (Alt+Shift+S)">■ Stop</button>
    </span>
  </div>
  <div class="lines"></div>
</div>`;

  const box = root.querySelector('.box');
  const bar = root.querySelector('.bar');
  const linesEl = root.querySelector('.lines');

  let pos = { fx: 0.5, fb: 0.08 };   // centre-x and bottom as viewport fractions
  let fontPx = 24;
  let idleTimer = null;

  const applyPos = () => {
    box.style.left = (pos.fx * 100) + 'vw';
    box.style.bottom = (pos.fb * 100) + 'vh';
  };
  const applyFont = () => box.style.setProperty('--fs', fontPx + 'px');

  chrome.storage.local.get({ overlayPos: null, overlayFont: 24 }).then((s) => {
    if (s.overlayPos) pos = s.overlayPos;
    fontPx = s.overlayFont;
    applyPos();
    applyFont();
  });

  // Keep the overlay visible when the page (e.g. a video player) goes fullscreen.
  const place = () => {
    const fs = document.fullscreenElement;
    const parent = fs && !/^(VIDEO|IFRAME|IMG|CANVAS)$/.test(fs.tagName) ? fs : document.documentElement;
    if (host.parentNode !== parent) parent.appendChild(host);
  };
  document.addEventListener('fullscreenchange', place, true);
  place();

  // Dragging
  bar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    box.classList.add('dragging');
    const start = { x: e.clientX, y: e.clientY, fx: pos.fx, fb: pos.fb };
    const move = (ev) => {
      pos.fx = Math.min(0.95, Math.max(0.05, start.fx + (ev.clientX - start.x) / innerWidth));
      pos.fb = Math.min(0.9, Math.max(0, start.fb - (ev.clientY - start.y) / innerHeight));
      applyPos();
    };
    const up = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
      box.classList.remove('dragging');
      chrome.storage.local.set({ overlayPos: pos });
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  });

  root.addEventListener('click', (e) => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'smaller' || a === 'bigger') {
      fontPx = Math.min(56, Math.max(14, fontPx + (a === 'bigger' ? 2 : -2)));
      applyFont();
      chrome.storage.local.set({ overlayFont: fontPx });
    } else if (a === 'stop') {
      box.classList.add('hidden');
      chrome.runtime.sendMessage({ type: 'li-stop' }).catch(() => {});
    }
  });

  function render(m) {
    const show = m.show || 'both';
    const items = (m.items || []).map((it) => ({ ...it, interim: false }));
    if (m.interim && m.interim.src) items.push({ ...m.interim, interim: true });
    linesEl.textContent = '';
    items.forEach((it, i) => {
      const d = document.createElement('div');
      d.className = 'item' + (it.interim ? ' interim' : '') + (i < items.length - 1 && !it.interim ? ' old' : '');
      const hasTr = show !== 'original' && it.tr;
      if (hasTr) {
        const t = document.createElement('div');
        t.className = 'tr';
        t.textContent = it.tr;
        d.appendChild(t);
      }
      if (show !== 'translation' || !hasTr) {
        const s = document.createElement('div');
        s.className = hasTr ? 'src' : 'tr';
        s.textContent = it.src;
        d.appendChild(s);
      }
      linesEl.appendChild(d);
    });
    if (!items.length) return;
    box.classList.remove('hidden', 'idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => box.classList.add('idle'), m.interim ? 15000 : 8000);
  }

  chrome.runtime.onMessage.addListener((m, _sender, sendResponse) => {
    if (m && m.type === 'li-overlay') { place(); render(m); sendResponse({ ok: true }); }
    else if (m && m.type === 'li-hide') { box.classList.add('hidden'); sendResponse({ ok: true }); }
  });
})();
