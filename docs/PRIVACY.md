# Privacy

Live Interpreter has no server of its own, no analytics and no accounts. It talks directly from your browser to the services below, using your own keys.

## What leaves your computer

| Data | Goes to | When |
|---|---|---|
| Live audio from the tab or microphone | Google Gemini API | While captioning is running |
| Transcript lines | Google Gemini API | Only if Gemini is the translation engine. The default is Chrome's on-device translator. |
| Meeting recording | Google Gemini API | When speakers are labelled. This runs **automatically when you press Stop**. The extension then asks Google to delete the uploaded file. |
| Transcript and meeting title or agenda | Google Gemini API | When a summary is written. This also runs automatically after Stop. |
| English you type in a text box | Google Gemini API | Only on sites you've turned on with Alt+Shift+J, after a 2-second pause |
| Meeting notes | Slack | Only if you've set up the Slack app or a webhook. Can be automatic. |
| Your calendar address request | Google Calendar | Only if you've added a calendar link |
| Model downloads | Hugging Face | First use of voice recognition or offline Whisper. This is a download; your audio isn't sent. |

On Gemini's free tier, Google may use what you send to improve its products. **Don't use the free tier for confidential meetings.** Google's terms for paid use are different, so check the current [Gemini API terms](https://ai.google.dev/gemini-api/terms).

## What stays on your computer

- API keys, Slack token and settings, in Chrome's extension storage. They are not encrypted by the extension, so anyone using your Chrome profile could read them.
- The last 50 meetings: transcript, speakers and summary
- Meeting audio for the last 5 meetings, for up to 3 days
- Voiceprints of people you've named. They never leave your computer. Delete them under *Known voices*.

Removing the extension from Chrome deletes all of this.

## Text boxes it never reads

Password, email, phone, card, username, address and one-time-code fields are skipped. The check relies on how each site labels its fields, so avoid turning suggestions on for banking or other sensitive sites.

## Before you record

Captioning keeps the meeting audio, and naming a speaker creates a voiceprint. Tell people and get their agreement first. The law on recording and voice data differs by country, and your company may have its own rules.

## Why Chrome shows a broad permission warning

Chrome says the extension can "read and change all your data on all websites". It needs that to draw floating captions on any page and to offer suggestions in text boxes.
