// Live Interpreter – side panel: sites where the typing assist is turned on.
// Suggestions are off everywhere until you press Alt+Shift+J in a text box on a site.
// ✕ next to a site turns it off again.
'use strict';

(() => {
  const anchor = document.getElementById('slackTone')?.closest('label');
  if (!anchor) return;
  const box = document.createElement('div');
  box.className = 'full assistsites';
  box.innerHTML = '<div class="sstop"><span class="sslabel"></span><span class="sshint"></span></div><div class="sslist"></div>';
  anchor.after(box);
  const css = document.createElement('style');
  css.textContent = `.assistsites{grid-column:1/-1;display:flex;flex-direction:column;gap:6px;font-size:11px;color:var(--muted)}
    .assistsites .sstop{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .assistsites .sshint kbd{font:inherit;border:1px solid var(--border);border-radius:3px;padding:0 4px;color:var(--text)}
    .assistsites .sslist{display:flex;flex-wrap:wrap;gap:4px}
    .assistsites .chip{display:inline-flex;align-items:center;gap:2px;background:var(--panel);border:1px solid var(--border);border-radius:4px;padding:2px 2px 2px 8px;color:var(--text);font-size:12px}
    .assistsites .chip button{border:0;background:none;padding:0 5px;font-size:11px;color:var(--muted);cursor:pointer;min-width:0}
    .assistsites .chip button:hover{color:var(--danger)}
    .assistsites .none{font-style:italic}`;
  document.head.appendChild(css);
  const label = box.querySelector('.sslabel');
  const hint = box.querySelector('.sshint');
  const list = box.querySelector('.sslist');

  async function render() {
    const { assistSites = [], uiLang = '' } = await chrome.storage.local.get({ assistSites: [], uiLang: '' });
    const ja = uiLang === 'ja';
    label.textContent = ja ? '提案オンのサイト' : 'Suggesting on';
    hint.innerHTML = ja ? '入力欄で <kbd>Alt+Shift+J</kbd> でオン/オフ' : '<kbd>Alt+Shift+J</kbd> in a text box to turn on/off';
    list.textContent = '';
    if (!assistSites.length) {
      list.innerHTML = `<span class="none">${ja ? 'まだありません' : 'No sites yet'}</span>`;
      return;
    }
    for (const site of assistSites) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = site;
      const x = document.createElement('button');
      x.textContent = '✕';
      x.title = ja ? 'このサイトでオフにする' : 'Turn off for this site';
      x.addEventListener('click', async () => {
        const cur = (await chrome.storage.local.get({ assistSites: [] })).assistSites.filter((s) => s !== site);
        chrome.storage.local.set({ assistSites: cur });
      });
      chip.appendChild(x);
      list.appendChild(chip);
    }
  }
  render();
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && (c.assistSites || c.uiLang)) render(); });
})();
