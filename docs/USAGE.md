# Using Live Interpreter

Not installed yet? Start with [INSTALL.md](INSTALL.md).

- [Caption a meeting or video](#caption-a-meeting-or-video)
- [Japanese suggestions while you type](#japanese-suggestions-while-you-type)
- [Meeting notes](#meeting-notes-speakers-calendar-and-summary)
- [Slack app for meeting notes](#slack-app-for-meeting-notes)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Multiple API keys](#multiple-api-keys)
- [Hidden settings](#hidden-settings)
- [Offline mode](#offline-mode-whisper)
- [Cost and limits](#cost--limits)

## Caption a meeting or video

1. Go to the tab you want captioned and click the extension icon **on that tab** (or press **Alt+Shift+L**). The side panel opens. Nothing starts yet.
2. In **Settings**, choose the audio source:

   | Audio source | Use it for |
   |---|---|
   | **Microphone** | In-person meetings |
   | **This tab** | Online meetings and videos playing in Chrome |
   | **Tab + microphone (calls)** | Calls where you want both sides |

   The first time you use the microphone, a small page asks for permission. Allow it, close it and press Start again.
3. Pick *From* (or Auto-detect) and *To*, then press **Start**.

Grey text is still being recognised, and it settles once the sentence is finished. To caption a different tab, click the icon on the new tab, then Stop and Start.

**Tip:** add names, product names and jargon to *Custom vocabulary* so they're recognised correctly.

### Background mode

Captioning runs in a hidden background page, so the side panel is optional:
- **Panel open** → transcript in the panel, no captions on the page.
- **Panel closed while captioning** → floating captions on the page (the red **ON** badge shows it's running).

### Floating captions

Captions also appear as a subtitle bar on the page itself (works in fullscreen video too).
Hover the bar to **drag** it, change text size (**A− / A+**), or **■ Stop** captioning.
Settings → *Floating captions show* switches between translation + original, translation only, or original only.
Turn on *Show floating captions on whichever tab I'm viewing* to have them follow you between tabs.

## Japanese suggestions while you type

Works in text boxes on any site, such as Slack in Chrome (**app.slack.com**) or Gmail. It can't run inside the Slack desktop app.

1. Click in a text box and press **Alt+Shift+J** to turn suggestions on for that site. It is off everywhere until you do.
2. Type in English and pause for **2 seconds**. A **日本語訳** card appears next to the box with the Japanese and a back-translation (↩), so you can check the meaning. Keep typing and it updates.
3. Pick the tone with the slider (**Casual · Friendly · です・ます · Business · Formal 敬語**) and the length (**Short · As typed · Fuller**).
4. Click **Replace** or press **Alt+J**, check the text, then send it yourself. Nothing is ever sent automatically.

**Esc** or ✕ closes the card. **Off here**, or Alt+Shift+J again, turns the site off. The sites you've turned on are listed under *Suggesting on* in Settings.

On sites where it's on, what you type in ordinary text boxes is sent to Gemini after each pause. Password, email, phone, card and similar fields are never read. @mentions become plain text after Replace.

## Meeting notes: speakers, calendar and summary

Made for in-person meetings recorded on one PC microphone.

- **Google Calendar:** paste your calendar's *secret address in iCal format* in Settings (Google Calendar → ⚙ Settings → your calendar → Integrate calendar). No sign-in. The 📅 picker under the language bar shows today's events; on **Start** the meeting is tied to the event happening now (or the one you pick), which gives it a title and gives the summary the agenda as context. Recurring meetings, moved occurrences and time zones are handled.
- **Speakers (Speaker 1, 2, 3 …):** while captioning, the meeting audio is kept in memory on your PC. After **Stop** it is uploaded to Gemini's batch model (`gemini-3.5-transcribe`, diarization on), which returns the transcript labelled by speaker. The uploaded file is deleted right after. Limits: up to 8 speakers (3+ is less reliable), 30 min per request — longer meetings are split into parts and speaker numbers restart in each part. No names.
- **Recognising people by voice:** in Notes → Speakers, click a speaker's label (e.g. *Speaker 2*) and type their name. The name replaces the label everywhere (transcript, summary owners, Slack), and that person's audio is turned into a *voiceprint* on your PC (WavLM speaker-verification model, ~95 MB one-time download from Hugging Face). After later meetings are labelled, each speaker is compared with your saved voiceprints and close matches are named automatically, marked **?** until you confirm (click → Enter) or correct them — each confirmation adds to that person's voiceprint. Voiceprints never leave the PC; manage them under *Known voices* (✕ forgets one). Only meetings whose audio is still kept (last 5, up to 3 days) can teach a voice. Turn off in Settings → *Recognise people I've named by their voice*.
- **Summary:** overview, key points, decisions, action items (owner = Speaker N) and open questions, in English, 日本語 or both. **Copy (Markdown)** pastes nicely into Slack; **Save .md** includes the speaker-labelled transcript.
- **Automatic:** with *"When I press Stop, label speakers and write the summary automatically"* on (default), both run after Stop. In offline (Whisper) mode they only run when you press the buttons, because they send audio/text to Gemini.
- **History:** the last 50 meetings (transcript, speakers, summary) are kept locally in the browser.

## Slack app for meeting notes

Summaries can arrive in Slack as a DM from your own **Live Interpreter** app (summary first, speaker transcript in the thread):
1. Settings → **1 · Copy app setup**, then **2 · Create app in Slack** → *Create New App → From a manifest* → pick your workspace → paste → Create.
2. *Install to Workspace* (your admin may need to approve), then copy the **Bot User OAuth Token** (`xoxb-…`) into Settings.
3. Paste your **member ID** (Slack → your profile → ⋯ → *Copy member ID*) — or a channel ID to post in a channel (invite the app there first).
4. Press **Send test**. With *Send to Slack automatically* on, notes are sent as soon as the summary is ready; the **Send to Slack** button in Notes sends them on demand.
Without the app, **Send to Slack** pastes into Slack open in Chrome (you press Enter) or copies the notes. An incoming webhook also works.

## Keyboard shortcuts

| Shortcut | What it does |
|---|---|
| **Alt+Shift+L** | Open Live Interpreter for this tab |
| **Alt+Shift+P** | Show the transcript panel |
| **Alt+Shift+S** | Stop captions |
| **Alt+Shift+J** | Turn Japanese suggestions on or off for this site |
| **Alt+J** | Replace your text with the suggestion |
| **Esc** | Close the suggestion card |

Change the first three at `chrome://extensions/shortcuts`.

## Multiple API keys

Settings accepts up to **3 Gemini API keys**. Each key has its own free-tier quota; when one runs out (or is rejected),
captions and translations switch to the next key automatically, and the panel tells you which key is in use.

## Hidden settings

`simplify.js` hides some controls to keep the panel small: Google Calendar, offline Whisper mode, translation engine, transcript style, floating-caption options, the meeting checkboxes and *Save*. Where this guide mentions one of these, remove its id from the `HIDE` list in that file to bring the control back (for Whisper, also remove `stt` from `FIXED`).

## Offline mode (Whisper)

Settings → **Speech recognition → Whisper (offline)** runs OpenAI's Whisper model on your own PC
(GPU via WebGPU, or CPU as a fallback) and translates with Chrome's built-in on-device translator.
No audio or text leaves your computer and no API key is needed.

- The model downloads once from Hugging Face (Base ~100 MB, Small ~250–450 MB, Large v3 Turbo ~1.3 GB),
  then works without internet. Use **download now** in Settings to fetch it ahead of time.
- **Small** is the recommended starting point for Japanese. **Large v3 Turbo** is the most accurate but needs a decent GPU.
- Whisper isn't a streaming model: captions appear phrase by phrase (after short pauses), with a preview of the
  phrase in progress when running on the GPU.
- Not available in offline mode: Gemini translation, custom vocabulary, Smart transcript style.

## Cost / limits

Everything here runs on the Gemini API **free tier** (no billing needed). Free-tier caveats:
- Google may use free-tier content to improve its products — don't use it for confidential meetings. Enabling billing on the key turns that off (Live transcription is roughly $0.01/min on paid tier).
- Free-tier limits are per model per day (e.g. 500 requests/day for gemini-3.5-flash-lite). In Gemini mode each line is translated instantly on-device, then upgraded by Gemini in batches every ~8 s (≈450 requests per hour of continuous speech at most, usually far fewer).
- When a model's daily quota runs out on every key, the extension switches to the next free model (3.1-flash-lite → 3.5-flash → 2.5-flash → 3.6-flash) and remembers when each one resets. The footer shows the model in use and today's request count.
