# Live Interpreter

A Chrome extension that captions and translates meetings, calls and videos as people speak, in **19 languages**. It can also turn your English into Japanese as you type. It uses your own Gemini API key.

[![Watch the overview video](docs/promo.jpg)](docs/promo.mp4)

*Click to open the video (1 min 11 s, with sound). The meeting, chat and translations in it are staged demo content.*

## What it does

- **19 languages, detected automatically.** Japanese, English, Hindi, Marathi, Chinese (Simplified, Traditional and Cantonese), Korean, Vietnamese, Thai, Indonesian, Arabic, Spanish, French, German, Italian, Portuguese, Russian and Turkish. Choose which one you read in.
- **Live captions and translation.** Use your **mic** for in-person meetings, **the tab's audio** for online ones, or **both together**. Read along in the side panel, or as floating captions on the page.
- **Reply in Japanese.** This part works from English to Japanese only. Type English in Slack, Gmail or most other text boxes in Chrome. Pause for 2 seconds and a Japanese version appears, with a back-translation to check. Pick the tone, press Replace, then send it yourself.
- **Meeting notes.** After you press Stop, you get a transcript by speaker, a summary, decisions and action items. They can be sent to you on Slack. Summaries can be in English, Japanese or both, and so can the extension's own interface.

## Install

1. Click **Code → Download ZIP** above and unzip it somewhere permanent.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.
4. Get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and paste it into the extension's **Settings**.

**[Step-by-step guide with screenshots and troubleshooting →](docs/INSTALL.md)**

## Quick start

1. Open the tab you want captioned and click the Live Interpreter icon.
2. Pick your languages and press **Start**.
3. To get Japanese suggestions on a site, click in a text box and press **Alt+Shift+J**.

<img src="docs/panel.png" width="300" alt="The Live Interpreter side panel">

## Guides

| | |
|---|---|
| [Install](docs/INSTALL.md) | Setup, updating and troubleshooting |
| [Usage](docs/USAGE.md) | Every feature, shortcuts, Slack setup and limits |
| [Privacy](docs/PRIVACY.md) | What is sent where, and what stays on your computer |
| [Changelog](CHANGELOG.md) | What's new |
| [Contributing](CONTRIBUTING.md) | Reporting bugs and changing the code |

> **Before you use it in a meeting:** audio is sent to Google Gemini, and on the free tier Google may use it to improve its products. Don't use the free tier for confidential meetings, and tell people before you record them.

## How it works

```
Tab / mic audio ─► AudioWorklet (16 kHz, 16-bit PCM, 100 ms chunks)
               ─► Gemini Live API · gemini-3.5-transcribe-live (WebSocket)
               ─► live captions (grey = interim, black = final)
               ─► translation: Chrome on-device Translator  or  Gemini Flash-Lite
```

- **Transcription:** `gemini-3.5-transcribe-live`, auto language detection or a fixed language hint, optional custom vocabulary and "Smart" mode (removes fillers).
- **10-minute session cap:** the extension opens a fresh session every 9 minutes and hands audio over seamlessly, so you can run it for hours.
- **Translation:** default is Chrome's built-in on-device Translator (free, unlimited, private). Switch to Gemini in Settings for context-aware translation (batched to stay inside free-tier limits).
- You still hear the tab normally while it's captioned.

## Project files

| File | Purpose |
|---|---|
| `manifest.json` | MV3 manifest |
| `background.js` | Service worker: icon/shortcuts, starts the engine, routes floating captions |
| `offscreen.html`, `engine.js` | Background engine: audio capture, Gemini Live / Whisper sessions, translation |
| `whisper-worker.js` | Offline Whisper speech recognition (transformers.js + ONNX Runtime) |
| `voice-worker.js` | Local speaker voiceprints for recognising named people (WavLM via transformers.js) |
| `vendor/` | Bundled third-party runtime (see vendor/README.md) |
| `overlay.js` | Floating captions drawn on the page |
| `sidepanel.html/.css/.js` | Transcript panel and settings |
| `common.js` | Shared settings and language list |
| `calendar.js` | iCal (.ics) reader: time zones, recurring events, current-meeting matching |
| `type-assist.js`, `skip-sites.js` | Japanese suggestions in text boxes, and the list of sites where they're on |
| `slack-format.js` | Formats meeting notes for Slack |
| `simplify.js`, `theme.css`, `i18n.js` | Minimal panel layout, dark theme, English/Japanese interface |
| `pcm-worklet.js` | Downmix + resample to 16 kHz PCM16 |
| `mic.html/.js` | One-time microphone permission page |

## License

[MIT](LICENSE) © 2026 Akshay Kargaonkar. Files in `vendor/` keep their own licenses (see [vendor/README.md](vendor/README.md)).

This is an independent project, not affiliated with Google or Slack.
