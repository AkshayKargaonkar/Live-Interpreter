// Live Interpreter – keeps the side panel minimal.
// Hidden (with the values they need fixed below): calendar, advanced
// translation settings, text size, offline Whisper, floating-caption extras, meeting
// checkboxes, Save. Speakers + Summary are merged into one "Notes" tab.
'use strict';

(() => {
  // Settings that no longer have a control: pin them to the sensible value.
  const FIXED = { stt: 'gemini', keepAudio: true, autoNotes: true, overlayFollow: false };
  chrome.storage.local.get(FIXED).then((s) => {
    const diff = {};
    for (const [k, v] of Object.entries(FIXED)) if (s[k] !== v) diff[k] = v;
    if (Object.keys(diff).length) chrome.storage.local.set(diff);
  });

  // Hide whole rows by the control inside them.
  const HIDE = ['calendarIcs', 'engine', 'translateModel', 'mode', 'fastMode',
    'fontSize', 'stt', 'whisperModel', 'overlayShow', 'overlayFollow', 'keepAudio', 'autoNotes'];
  for (const id of HIDE) {
    const el = document.getElementById(id);
    if (!el) continue;
    const row = el.closest('label') || el;
    row.classList.add('li-hidden');
  }
  document.querySelectorAll('.whisper-only, .meetingbar, #export').forEach((el) => el.classList.add('li-hidden'));
  // All three Gemini API key fields stay visible: when one key hits its daily limit the next takes over.

  // One "Notes" tab: summary on top, speaker-labelled transcript under it.
  const tabs = document.getElementById('tabs');
  const spTab = tabs && tabs.querySelector('[data-view="speakers"]');
  const suTab = tabs && tabs.querySelector('[data-view="summary"]');
  const spView = document.getElementById('speakersView');
  const suView = document.getElementById('summaryView');
  if (spTab && suTab && spView && suView) {
    spTab.classList.add('li-hidden');
    suTab.textContent = 'Notes';
    suView.appendChild(spView);
    spView.classList.add('li-merged');
    // A "new" dot on the hidden Speakers tab shows on Notes instead.
    // Note: classList.remove() counts as a change even when the class isn't there, so only
    // touch the tab when the dot is actually present — otherwise this observer re-triggers
    // itself forever and the panel freezes (white screen).
    new MutationObserver(() => {
      if (!spTab.classList.contains('new')) return;
      spTab.classList.remove('new');
      if (!suTab.classList.contains('on')) suTab.classList.add('new');
    }).observe(spTab, { attributes: true, attributeFilter: ['class'] });
    if (typeof window.showView === 'function') {
      const orig = window.showView;
      window.showView = (v) => orig(v === 'speakers' ? 'summary' : v);
    }
  }
})();
