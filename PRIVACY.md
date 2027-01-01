# PoPo privacy notice

_Last updated: January 1, 2027_

This notice describes the current PoPo desktop application's technical behavior. It is intended to provide a clear global privacy baseline; it is not legal advice and does not claim that PoPo or a distributor complies with every law in every jurisdiction.

## Who publishes PoPo

The official PoPo builds, from the GitHub releases page and the Microsoft Store, are published by **Tiwari Naga Ganesh Prasad**, an individual developer based in India, under the publisher name **Cryptobitsbee** (the name shown on the Microsoft Store). The publisher runs no server for PoPo and receives none of your data. Speech is transcribed in the Google Cloud project that you configure, not one run by the publisher.

Privacy contact: **ganeshprasadrock.tiwari@gmail.com**. Send privacy questions to this address. Do not post privacy requests in public GitHub issues.

A person or organization that builds and distributes a modified PoPo is responsible for its own accurate notice.

## At a glance

- PoPo has no account, no sign-in and no cloud sync. Your history, recordings, modes, snippets, dictionary and settings stay on this PC.
- PoPo has no advertising SDK, product analytics, third-party crash reporter, or PoPo-operated transcription proxy.
- The microphone is used for an active dictation or test recording, not while idle.
- Speech audio goes directly from the app to the Google Cloud project you configured, to be transcribed.
- With AI formatting on, transcript text and the mode's prompt go to Vertex AI (your Google Cloud project) or Google AI Studio (your API key).
- If text is selected when you dictate, the selected text and what you said go to the same provider, to edit the selection.
- Keeping recordings (**Store audio**) is off by default. When on, recordings are saved on this PC only.
- The dictation in progress is copied to disk so it survives a crash or a failed transcription. That copy stays on this PC and is deleted when the dictation completes, or within 7 days.
- PoPo does not sell personal information or use it for targeted advertising.

## Data stored on this PC

PoPo may keep:

- WebView local storage: preferences, modes and their prompts, snippets, dictionary phrases, app-icon images, GCP project/path metadata, and onboarding counters. The Gemini API key is expressly excluded from local storage.
- Also in local storage: words you corrected when editing a transcript in History, with the misheard spellings and the ids of the sessions where you corrected them, used only to suggest Dictionary entries.
- `%APPDATA%\ai.popo.desktop\gcp.json`: the selected service-account JSON **path**, GCP project ID, and language. PoPo does not copy the selected service-account JSON; the original remains where the user placed it.
- `%APPDATA%\ai.popo.desktop\local-sessions\`: your history, one JSON file per dictation, with its raw and formatted transcript, timestamps, duration, word count, language, mode, app name and icon, snippet-expansion records, and estimated Google Cloud cost.
- `%APPDATA%\ai.popo.desktop\engine-settings.json`: the dictation settings last applied (shortcut, recording mode, microphone choice, silence timeout, clipboard and sound options, snippets, dictionary phrases, mode prompts and their app bindings, paste shortcuts, AI provider and location), so the first dictation after Windows starts uses them. It holds no keys, credentials or transcripts.
- `%APPDATA%\ai.popo.desktop\gemini-api-key.dpapi`: the Gemini AI Studio key encrypted for the current Windows user with DPAPI. The key exists in process/WebView memory while needed for settings and requests.
- `%APPDATA%\ai.popo.desktop\audio\`: recordings only when **Store audio** is enabled. Current versions save compressed Ogg Opus files (`.opus`, 16 kHz mono); earlier versions saved uncompressed WAV files (`.wav`), which remain readable. The files carry no metadata beyond an encoder name.
- `%APPDATA%\ai.popo.desktop\recovery\`: a temporary copy of the dictation in progress (16 kHz audio plus a small file with its start time, app name, mode, and language), written **regardless of the Store audio setting** so a dictation is not lost if PoPo closes or transcription fails. It is deleted as soon as the dictation is transcribed, cancelled, or found to be silent. It remains only after a failure, until the user transcribes or discards it from History, and is deleted automatically after 7 days.
- `%APPDATA%\popo\popo.log` and one rotated predecessor: bounded local operational diagnostics. Logs are designed not to include transcript/prompt text, access tokens, API keys, or service-account contents, but can include timing, error classes, app/mode identifiers, and feature state. Review and redact a log before sharing it.
- Clipboard contents needed to paste dictated text. Optional clipboard restoration can restore the previous clipboard after paste.

Local app-icon discovery can inspect running/installed application names, window metadata, and executable paths to render pickers. Full executable paths are not written to release logs.

PoPo 0.2.1 and earlier could sign in and sync to a Firebase project. Current versions do not read, write or delete anything there.

## Data sent to service providers

PoPo talks to Google only, and only with the credentials you set up.

### Google Cloud Vertex AI (transcription)

During a dictation, a test recording, or the transcription of a saved unfinished recording, PoPo sends audio, language settings, the formatting tier, and dictionary phrases (as custom vocabulary) directly to Gemini 3.5 Transcribe Live on the Vertex AI Live API, using the service account you selected. To do that, PoPo signs the service account's key on this PC and exchanges it for a short-lived access token at Google's token endpoint. Mode prompts are not sent to the transcription model. Google returns transcript text. Billing and provider-side retention are controlled by your GCP project and Google's terms/settings. PoPo does not enable the Live API's session resumption, which would cache audio and transcript server-side between connections.

### Gemini (optional)

When AI formatting is enabled:

- **Vertex AI** receives the raw transcript and the selected mode's prompt, using your service account and project; or
- **Google AI Studio** receives the same content using your DPAPI-protected API key.

If AI formatting is off, unconfigured, or fails, PoPo uses the transcription result without that request.

## Purposes

Data is processed only to provide dictation, formatting, paste, history/playback, preferences, and diagnostics you choose to share. PoPo does not use the data for ads, profiling, model training by PoPo, or sale. Google processes data under the terms and settings of your Google Cloud project or AI Studio key.

## Retention and deletion

- Settings, modes, snippets, the dictionary and history stay on this PC until you change or delete them, use **Delete all my data on this PC**, or remove app data during uninstall.
- Recordings stay until their session is deleted in History, or you use **Delete all my data on this PC**. Turning **Store audio** off keeps recordings you already have.
- Unfinished-recording copies are deleted when their dictation completes, when you transcribe or discard them, or after 7 days, whichever comes first.
- Local diagnostics rotate at approximately 5 MiB and retain at most the active file plus one predecessor.
- Provider-side logs, billing records and abuse/security records are governed by Google and your project's configuration; PoPo cannot erase those.

**Delete all my data on this PC** (Settings → Privacy) removes your history, recordings, unfinished-recording copies, saved dictation settings, Google Cloud settings, the DPAPI-protected Gemini key and local storage, and schedules the diagnostic logs for removal before the next launch. The service-account JSON you selected is not owned by PoPo and is not deleted.

You can also delete sessions one at a time in History, and export your history to a `.json` or `.txt` file you choose.

## Security

PoPo uses TLS for every request to Google; Windows current-user DPAPI for the Gemini key; scoped Tauri capabilities/commands; and a restrictive Content Security Policy. No system can be guaranteed perfectly secure. Report vulnerabilities using [SECURITY.md](SECURITY.md), never a public issue.

## International processing and legal rights

Google may process data in multiple countries. Transcription uses Vertex AI's global endpoint; the location you pick in Settings applies to AI formatting and editing. Depending on location, people may have rights to access, correct, export, delete, restrict, or object to processing, and to complain to a regulator. The data PoPo keeps is on your PC, where you can export or delete it yourself; for data held by Google, use your Google Cloud or AI Studio account.

## Children

PoPo is a general productivity tool and is not directed to children. A distributor must assess applicable age/consent requirements before offering it to minors or schools.

## Changes

Material behavior changes must update this notice, the data inventory, and the deletion code together. The date above indicates the latest notice revision.
