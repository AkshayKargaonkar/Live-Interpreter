// Shared constants for background, offscreen engine and side panel.
'use strict';

// [short code for translation, display name, BCP-47 code for transcription hint]
const LANGS = [
  ['ja', 'Japanese', 'ja-JP'],
  ['en', 'English', 'en-US'],
  ['hi', 'Hindi', 'hi-IN'],
  ['mr', 'Marathi', 'mr-IN'],
  ['zh', 'Chinese — Mandarin, Simplified (Mainland China)', 'cmn-Hans-CN'],
  ['zh-Hant', 'Chinese — Mandarin, Traditional (Taiwan)', 'cmn-Hant-TW'],
  ['yue', 'Chinese — Cantonese (Hong Kong)', 'yue-Hant-HK'],
  ['ko', 'Korean', 'ko-KR'],
  ['vi', 'Vietnamese', 'vi-VN'],
  ['th', 'Thai', 'th-TH'],
  ['id', 'Indonesian', 'id-ID'],
  ['ar', 'Arabic', 'ar-EG'],
  ['es', 'Spanish', 'es-419'],
  ['fr', 'French', 'fr-FR'],
  ['de', 'German', 'de-DE'],
  ['it', 'Italian', 'it-IT'],
  ['pt', 'Portuguese', 'pt-BR'],
  ['ru', 'Russian', 'ru-RU'],
  ['tr', 'Turkish', 'tr-TR'],
];
const langName = (code) => (LANGS.find((l) => l[0] === code) || [code, code])[1];
const langBcp = (code) => (LANGS.find((l) => l[0] === code) || [])[2];

// Calendar titles that say nothing about the meeting (free/busy-only feeds, private events).
const genericTitle = (t) => !t || /^\s*(busy|free|tentative|private( event)?|out of office|予定あり|取り込み中|非公開|空き時間|\(no title\)|\(タイトルなし\)|no title|untitled|\(untitled\))\s*$/i.test(t);

// All configured Gemini API keys, in order, without blanks or duplicates.
const apiKeys = (s) => [...new Set([s.apiKey, s.apiKey2, s.apiKey3].map((k) => (k || '').trim()).filter(Boolean))];

const DEFAULT_TRANSLATE_MODEL = 'gemini-3.5-flash-lite';

const DEFAULTS = {
  apiKey: '',
  apiKey2: '',
  apiKey3: '',
  source: 'auto',
  target: 'en',
  translateOn: true,
  audioSource: 'tab',
  mode: 'VERBATIM',
  engine: 'chrome',
  translateModel: DEFAULT_TRANSLATE_MODEL,
  vocab: '',
  fontSize: 16,
  showOriginal: true,
  fastMode: true,
  overlayOn: true,
  overlayShow: 'both',
  overlayFollow: false,
  openPanel: true,
  stt: 'gemini',
  whisperModel: 'onnx-community/whisper-small',
  calendarIcs: '',
  keepAudio: true,
  autoNotes: true,
  voiceId: true,               // recognise speakers I've named (voiceprints stay on this PC)
  summaryLang: 'en',
  slackWebhook: '',
  slackBotToken: '',
  slackTarget: '',
  slackAutoSend: true,
  slackAssist: true,
  slackTone: 'polite',
};
