# PoPo user guide

How to set up PoPo and get the most out of it. For an overview, see the
[README](../README.md).

- [Connect Google Cloud](#connect-google-cloud)
- [Dictating](#dictating)
- [Modes](#modes)
- [Dictionary and snippets](#dictionary-and-snippets)
- [History, recordings and recovery](#history-recordings-and-recovery)
- [Your data and privacy](#your-data-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall)

## Connect Google Cloud

PoPo transcribes with Gemini 3.5 Transcribe Live in **your own** Google
Cloud project. You pay Google directly, about $0.009 per minute of speech,
and audio goes from your machine straight to Google.

The setup assistant that opens after installing does this in its **Google
Cloud** step, and lists the console pages below. You can also do it later
in **Settings → Google Cloud**, which has a step-by-step wizard.

1. Create a project, or pick an existing one. Billing must be enabled.
2. Enable the **Vertex AI API** (`aiplatform.googleapis.com`). It covers
   both transcription and AI formatting.
3. Create a service account, grant it **Vertex AI User**
   (`roles/aiplatform.user`), and download a JSON key.
4. Choose the key file in PoPo. The project ID is filled in from the key;
   PoPo then checks the key with Google.

PoPo stores only the key file's **path**, in
`%APPDATA%\ai.popo.desktop\gcp.json`. It never copies the key, so keep the
file where it is. Until setup is done, the shortcut pastes a short reminder
instead of failing silently.

## Dictating

1. Click into any text field: a browser, an editor, a chat app, a document.
2. Hold **Ctrl + Shift + Space** and speak.
3. Release. The text is pasted at the cursor.

**Push to talk** (default) records while you hold the shortcut. **Toggle**
starts on one press and stops on the next, or after a stretch of silence
you set in **Settings → Dictation**. Press **Esc** to cancel a dictation.
You can change the shortcut in **Settings → Dictation → Shortcut**, and
choose Push to talk or Toggle under **Recording style**.

**The pill** at the bottom of the screen shows what PoPo is doing:

| State | What you see |
|---|---|
| Sleep | A faint bar. It lets clicks through, and you can drag it. |
| Listening | The pill opens and its bars follow the pitch and volume of your voice. A small label above it names the mode in use. |
| Processing | A dot-matrix loader, usually for under a second. |
| Done | A check, then back to sleep. |
| Error | A message above the pill that says what to do. |

The pill appears on the monitor of the window you're dictating into.

**Long dictations.** A single dictation can run up to **2 hours**. PoPo
splits it into segments of about three minutes behind the scenes, cutting
in natural pauses, so nothing is lost and the text is ready about a second
after you release. You'll see a warning one minute before the limit.

**Languages.** Leave **Settings → Dictation → Main language** on
*Auto-detect*, or pick the language you speak most for better accuracy.
Auto-detect follows you if you switch languages mid-sentence. A picked
language is a hint, not a filter: Google's model still transcribes other
languages it hears. 29 languages are rated Supported by Google and 57
Experimental.

### Editing selected text

Select text in any app, hold the usual shortcut and say what to do with it, for example "turn this into numbered steps", "fix the grammar" or "make it more polite". The result replaces the selection. If you say new wording instead of an instruction, that wording replaces it.

- Editing uses Gemini 3.5 Flash-Lite, so it needs your Google Cloud key or AI Studio key. It works with AI formatting off.
- Turn it off in **Settings → Dictation → Edit by voice**.
- Edits aren't saved to History or counted in Stats. <kbd>Ctrl</kbd> + <kbd>Z</kbd> in the app brings the old text back.
- If the edit fails, or what you said wasn't about the text, your text is left as it was.
- With nothing selected, the shortcut dictates as usual.
- It also dictates as usual in terminals, in JetBrains IDEs (their terminal can't be told apart from the editor) and in apps run as administrator (Windows may block the paste there; press Ctrl+V). In VS Code, Cursor and Zed, only text selected in an editor or input box is edited, never their terminal.
- To find a selection, PoPo presses <kbd>Ctrl</kbd> + <kbd>Insert</kbd> (copy) in the app after you release the shortcut, then puts back the text that was on your clipboard. An image or file on the clipboard is not put back when something was selected.

## Modes

A mode decides how your words are formatted. Pick the default in
**Settings → AI formatting**, or press **Ctrl + Shift + M** to open the
Quick Switcher and pick one for the next dictation.

| Mode | What it does |
|---|---|
| **Auto** | Removes filler words, resolves spoken corrections ("Tuesday, no, Wednesday"), and adds punctuation, lists and number formatting while it transcribes. No extra AI step. |
| **Casual, Professional, Email, Code** | Transcribes word for word, then Gemini 3.5 Flash-Lite rewrites it as the mode's prompt says. |
| **Your own** | Write any prompt on the **Modes** page. |

Formatting only runs when **Auto-format** is on in Settings; with it off,
you get an exact transcript. A mode can be **bound to apps** (for example,
Code mode whenever VS Code is focused) or given **its own shortcut**. A
mode's shortcut can be cleared with Backspace while you set it.

A mode can also set its own **spoken language**, which replaces the main
language while that mode is in use. To translate, pick a language under
**Translate** in the mode editor. That writes a translation prompt, and
Gemini 3.5 Flash-Lite translates while it formats. Pick **None** to get
your earlier prompt back.

Prompted modes need an AI provider in **Settings → AI formatting**: Vertex
AI (uses your service account) or Google AI Studio (uses an API key, stored
encrypted with Windows DPAPI).

## Dictionary and snippets

**Dictionary.** Add names and terms the model should get right:
*Kubernetes*, *Bengaluru*, your colleagues' names. Up to 1,000 entries;
best results under about 100. When you correct the same word in History in
three different dictations, PoPo offers to add it.

**Snippets.** Say a trigger phrase and get saved text instead: "my
address", "sign off", "calendar link". Triggers match whole words,
ignoring case.

## History, recordings and recovery

**History** lists every dictation, newest first. Search it, copy a
transcript, edit it, or delete it. Filter by day or by app.

**Recordings** are kept only if you turn on **Settings → Privacy →
Store audio**. They're saved as compact Ogg Opus files in
`%APPDATA%\ai.popo.desktop\audio\` and play back in History.

**Recovery.** While you dictate, PoPo keeps a crash-safe copy of the audio.
If the app closes or transcription fails, the recording appears at the top
of History with **Transcribe** and **Discard** buttons. Unused copies are
deleted after 7 days. If a paste fails, the text is still in History and on
the clipboard.

## Your data and privacy

PoPo has no account and no sync. Your history, recordings, modes,
snippets, dictionary and settings stay on this PC. To transcribe, PoPo
sends your voice to your own Google Cloud project; with Auto-format on,
the text goes to Vertex AI or Google AI Studio for formatting. Nothing
goes to the people who make PoPo.

**Settings → Privacy → Export history** saves every transcript to a JSON
or text file, for a backup or to move to another PC.

**Settings → Privacy → Delete all my data on this PC** removes your
history, recordings, modes, snippets, dictionary, settings and Google
Cloud setup from this PC. Your key file stays where it is.

PoPo has no analytics, ads or crash reporters, and the microphone is only
open while you dictate. Full details: [`PRIVACY.md`](../PRIVACY.md).

## Troubleshooting

**The text didn't appear at my cursor.** It's on the clipboard and in
History, so press **Ctrl + V**. Windows doesn't allow pasting into windows
running as administrator, and fullscreen DirectX games ignore it. Windows
Terminal needs *Paste with Ctrl+V* enabled in its own settings. Some editors
want **Ctrl + Shift + V**: add them in **Settings → Dictation → Paste**.

**Wrong language or poor accuracy.** Choose your language instead of
Auto-detect, add names to the Dictionary, and check the microphone on the
**Test** page. Experimental languages are less accurate than Supported ones.

**"Permission denied" or a role error.** The Vertex AI API must be enabled
and the service account needs `roles/aiplatform.user`. Keys made for older
PoPo versions may only have `roles/speech.client`.

**Vertex AI returns HTTP 404.** Gemini 3.5 Flash-Lite is served from
`global`, `us` and `eu`. Choose `global` in **Settings → AI formatting →
Location**.

**Windows shows "Windows protected your PC".** Preview builds aren't
code-signed yet. Click **More info → Run anyway**, after checking the
download's SHA-256 against the release notes.

**Logs.** `%APPDATA%\popo\popo.log`. They're designed never to contain
transcripts or keys, but read them before sharing.

## Uninstall

Uninstall from **Settings → Apps → Installed apps** (or right-click PoPo in
the Start menu → **Uninstall**). The uninstaller asks whether to delete
local data too. It never deletes your service-account key.
