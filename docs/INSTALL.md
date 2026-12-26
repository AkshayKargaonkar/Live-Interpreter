# Install Live Interpreter

It takes a few minutes. You need:

- **Google Chrome on a computer**, version 138 or newer for the built-in on-device translator. Chrome extensions don't run on phones.
- **A Gemini API key**, which you can create for free with a Google account.

## 1. Download it

1. On the [project page](https://github.com/AkshayKargaonkar/Live-Interpreter), click the green **Code** button, then **Download ZIP**.
2. Unzip it, and move the `Live-Interpreter-main` folder somewhere permanent, such as Documents. Chrome runs the extension from this folder, so **don't delete or move it later**.

## 2. Add it to Chrome

1. Type `chrome://extensions` in the address bar and press Enter.
2. Turn on **Developer mode** in the top right.

   ![Developer mode switched on](install-1-developer-mode.png)
3. Click **Load unpacked** and choose the folder that contains `manifest.json`. You can also drag the folder onto the page.

   ![Live Interpreter in the extensions list](install-2-loaded.png)
4. Click the puzzle icon in the toolbar and pin **Live Interpreter**.

## 3. Add your Gemini key

1. Go to [aistudio.google.com/apikey](https://aistudio.google.com/apikey), sign in and create an API key.
2. Open any web page, click the Live Interpreter icon, and open **Settings**.
3. Paste the key into **Key 1**. Keys 2 and 3 are optional backups for when the first reaches its daily limit.

![Settings in the side panel](panel-settings.png)

Treat the key like a password. It's stored in your own Chrome profile and is not part of this project's files.

## 4. Try it

1. Open a video in another language in a tab and click the Live Interpreter icon on that tab.
2. Leave **Audio source** on *This tab*, set *To* to the language you read and press **Start**.

Captions should appear in the side panel within a few seconds. Next: [how to use everything else](USAGE.md).

## Update

1. Download the new ZIP and replace the files in the same folder.
2. On `chrome://extensions`, click the reload icon ↻ on the Live Interpreter card, then refresh your open tabs.

Your keys, settings and history stay as long as you don't remove the extension.

## Uninstall

On `chrome://extensions`, click **Remove** on the Live Interpreter card, then delete the folder. Removing it also deletes your saved keys, meeting history and voiceprints from Chrome.

## Troubleshooting

| Problem | Try this |
|---|---|
| "Manifest file is missing or unreadable" | You picked the wrong folder. Choose the one with `manifest.json` directly inside it. |
| Nothing happens on Start | Click the extension icon **on the tab you want captioned**, then press Start again. |
| No captions from the microphone | Allow the microphone when the permission page opens, close that page and press Start. Check that the right mic is selected in your system settings. |
| Key rejected | Copy the key again without spaces. Check it's active in Google AI Studio. |
| Quota or limit message | The free tier has daily limits. Add a second key or wait for the reset. |
| No captions on the page | Close the side panel; floating captions only show while it's closed. They can't appear on `chrome://` pages or the Chrome Web Store. |
| No Japanese suggestion while typing | Press **Alt+Shift+J** in the text box to turn the site on, then pause for 2 seconds. |
| "Live Interpreter was reloaded" | Refresh the tab. |
| Doesn't work in the Slack app | Extensions only run in Chrome. Use [app.slack.com](https://app.slack.com). |

Still stuck? [Open an issue](https://github.com/AkshayKargaonkar/Live-Interpreter/issues). Don't include your API key, Slack token or meeting content.
