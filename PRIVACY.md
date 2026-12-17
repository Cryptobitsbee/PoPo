# PoPo privacy notice notice

_Last updated: December 7, 2026_

This notice describes the current PoPo desktop application's technical behavior. It is intended to provide a clear global privacy baseline; it is not legal advice and does not claim that PoPo or a distributor complies with every law in every jurisdiction.

## Who publishes PoPo

The official PoPo builds, from the GitHub releases page and the Microsoft Store, are published by **Tiwari Naga Ganesh Prasad**, an individual developer based in India, under the publisher name **Cryptobitsbee** (the name shown on the Microsoft Store). For these builds the publisher operates the Firebase project used for optional sign-in and sync. Speech is transcribed in the Google Cloud project that you configure, not one run by the publisher.

Privacy contact: **ganeshprasadrock.tiwari@gmail.com**. Send questions and requests to access, correct, export, or delete your data to this address. Do not post privacy requests in public GitHub issues.

A person or organization that builds PoPo from source with its own Firebase/GCP configuration is the operator of that build and must publish its own accurate notice.

## At a glance

- PoPo has no advertising SDK, product analytics, third-party crash reporter, or PoPo-operated transcription proxy.
- The microphone is used for an active dictation or test recording, not while idle.
- Speech audio goes directly from the app to the Google Cloud project configured by the user.
- Firebase sign-in and cloud sync are optional. Source builds should use the builder's own Firebase project.
- Keeping recordings (**Store audio**) is off by default. If enabled, audio is stored locally and, while signed in, uploaded to the configured Firebase Storage bucket.
- Separately, the dictation in progress is copied to disk so it survives a crash or a failed transcription. That copy is local only and is deleted when the dictation completes, or within 7 days.
- Google AI Studio or Vertex AI receives transcript text and the selected formatting prompt only when AI formatting is enabled and configured.
- PoPo does not sell personal information or use it for targeted advertising.

## Data stored on the device

PoPo may keep:

- WebView local storage: preferences, modes and their prompts, snippets, dictionary phrases, app-icon images, GCP project/path metadata, and onboarding counters. The Gemini API key is expressly excluded from local storage.
- Also in local storage, when sign-in is configured: changes to modes, snippets, the dictionary and settings that the cloud has not confirmed yet (made offline or while signed out), each with the Firebase UID of the account it belongs to (for settings, with the changed values), and the UID whose data this PC currently shows. A change made before any account has signed in on this PC carries no UID; the first account to sign in takes it. A change is sent only to that account, kept while another account is signed in, and removed once Firestore confirms it.
- Also in local storage: words you corrected when editing a transcript in History, with the misheard spellings and the ids of the sessions where you corrected them, used only to suggest Dictionary entries. Never synced. Cleared by Delete all my data.
- `%APPDATA%\ai.popo.desktop\gcp.json`: the selected service-account JSON **path**, GCP project ID, and language. PoPo does not copy the selected service-account JSON; the original remains where the user placed it.
- `%APPDATA%\ai.popo.desktop\local-sessions\`: one JSON file per dictation kept on this PC, with the session fields listed under Firebase below (transcript, timestamps, duration, language, mode, app name and icon, cost estimate), the local path of its saved recording when **Store audio** is on, and the account it belongs to. Every dictation is saved here first. A dictation made with sync allowed is uploaded, and its file is removed once Firestore confirms it: at once when signed in, or at the next sign-in of the account whose data this PC shows when it was made (the first account to sign in, if none had). A dictation made with **Keep sessions local** on stays on this PC and is not uploaded later, and so does one made signed out by version 0.2.0 or earlier.
- `%APPDATA%\ai.popo.desktop\engine-settings.json`: the dictation settings last applied (shortcut, recording mode, microphone choice, silence timeout, clipboard and sound options, snippets, dictionary phrases, mode prompts and their app bindings, paste shortcuts, AI provider and location), so the first dictation after Windows starts uses them. It holds no keys, credentials or transcripts.
- `%APPDATA%\ai.popo.desktop\gemini-api-key.dpapi`: the Gemini AI Studio key encrypted for the current Windows user with DPAPI. The key exists in process/WebView memory while needed for settings and requests.
- `%APPDATA%\ai.popo.desktop\audio\`: recordings only when **Store audio** is enabled. Current versions save compressed Ogg Opus files (`.opus`, 16 kHz mono); earlier versions saved uncompressed WAV files (`.wav`), which remain readable. The files carry no metadata beyond an encoder name.
- `%APPDATA%\ai.popo.desktop\recovery\`: a temporary copy of the dictation in progress (16 kHz audio plus a small file with its start time, app name, mode, and language), written **regardless of the Store audio setting** so a dictation is not lost if PoPo closes or transcription fails. It is deleted as soon as the dictation is transcribed, cancelled, or found to be silent. It remains only after a failure, until the user transcribes or discards it from History, and is deleted automatically after 7 days. It is never uploaded or synced.
- `%APPDATA%\popo\popo.log` and one rotated predecessor: bounded local operational diagnostics. Logs are designed not to include transcript/prompt text, access tokens, API keys, or service-account contents, but can include timing, error classes, app/mode identifiers, and feature state. Review and redact a log before sharing it.
- Clipboard contents needed to paste dictated text. Optional clipboard restoration can restore the previous clipboard after paste.
- History is shown from the local session files above and, when signed in, from Firestore.

Local app-icon discovery can inspect running/installed application names, window metadata, and executable paths to render pickers. Full executable paths are not written to release logs or synced to Firebase; selected app names and small icon images can be synced as described below.

## Data sent to service providers

### Google Cloud Vertex AI (transcription)

During a dictation, a test recording, or the transcription of a saved unfinished recording, PoPo sends audio, language settings, the formatting tier, and dictionary phrases (as custom vocabulary) directly to Gemini 3.5 Transcribe Live on the Vertex AI Live API, using the service account selected by the user. Mode prompts are not sent to the transcription model. Google returns transcript text. Billing and provider-side retention are controlled by that user's GCP project and Google's terms/settings. PoPo does not enable the Live API's session resumption, which would cache audio and transcript server-side between connections.

### Gemini (optional)

When AI formatting is enabled:

- **Google AI Studio** receives the raw transcript and selected system/mode prompt using the DPAPI-protected API key; or
- **Vertex AI** receives the same content using the configured GCP service account and project.

If Gemini is disabled, unconfigured, or fails, PoPo uses the transcription result without that Gemini request.

### Firebase Authentication and sync (optional)

Signing in sends normal Google/Firebase authentication data to Google. PoPo's Firestore profile contains the Firebase UID and may contain Google account email, display name, profile-photo URL, and first/last-seen timestamps.

While signed in, the configured Firebase project can store:

- sessions: timestamps, duration, language, word count, raw/formatted transcript, estimated GCP cost, selected mode/app name, snippet-expansion records, and an owner-scoped cloud-audio object path;
- modes and prompts, snippets and their replacement text, dictionary phrases, preferences, and app names/icons;
- a short-lived diagnostic ping when the user explicitly tests Firestore;
- recordings at `audio/{uid}/{sessionId}.opus` (or `.wav` for recordings made by earlier versions) only when **Store audio** is enabled. Each upload carries the session id, duration, and language as object metadata.

PoPo does not put the GCP service-account JSON/path, Gemini API key, or new long-lived Firebase Storage download URLs in Firestore. **Keep sessions local** (privacy mode) prevents new session sync and the upload of new recordings; settings and modes can still sync. Data synced before it was turned on remains until deleted.

Firebase Security Rules restrict these records to the authenticated UID and validate bounded schemas. Rules reduce accidental/cross-user access but are not a substitute for publisher-side quotas, monitoring, API restrictions, or credential security.

## Purposes

Data is processed only to provide dictation, formatting, paste, history/playback, preferences, optional cross-device sync, authentication, security, and user-requested diagnostics. PoPo does not use the data for ads, profiling, model training by PoPo, or sale. Google services process data under the terms and settings applicable to the configured Google/Firebase projects.

## Retention and deletion

- In-memory records last until replaced or the app exits unless synced.
- Local settings and optional recordings remain until the user resets/deletes them or removes app data during uninstall.
- Sessions kept on this PC remain until they are uploaded (only those made with sync allowed), deleted in History, removed by **Delete all my data**, or removed with app data during uninstall.
- Unfinished-recording copies are deleted when their dictation completes, when the user transcribes or discards them, or after 7 days, whichever comes first.
- Local diagnostics rotate at approximately 5 MiB and retain at most the active file plus one predecessor.
- Firebase records remain until individually deleted, **Delete all my data** succeeds, or the relevant Firebase operator removes them.
- Provider-side logs, billing records, backups, and abuse/security records are governed by Google and the project owner's retention configuration; PoPo cannot erase those directly.

**Delete all my data** first removes all known user Firestore collections and the profile, recursively deletes `audio/{uid}/`, clears local recordings/unfinished-recording copies/sessions kept on this PC/saved dictation settings/config metadata/the DPAPI key/browser records, deletes the Firebase Auth user, and schedules local diagnostic logs for guaranteed removal before the next launch. The external service-account JSON selected by the user is not owned by PoPo and is not deleted.

Deletion can be partially complete if the network fails or Firebase requires recent authentication. The operation is idempotent: sign in/re-authenticate if required and retry. Uninstalling alone does not delete Firebase or Google Cloud data.

Users can edit settings, modes, snippets, and dictionary entries in the app, delete sessions individually, export history to a user-approved `.json` or `.txt` path, or delete the account. A publisher that receives a privacy request must verify identity privately and handle any operator-controlled data that the app cannot expose.

## Security

PoPo uses TLS through Google SDKs/APIs; owner-scoped Firebase rules; OAuth authorization-code flow with PKCE, random state, and a loopback callback; Windows current-user DPAPI for the Gemini key; scoped Tauri capabilities/commands; and a restrictive Content Security Policy. No system can be guaranteed perfectly secure. Report vulnerabilities using [SECURITY.md](SECURITY.md), never a public issue.

## International processing and legal rights

Google may process data in multiple countries. The Firestore database ID/location and Google Cloud regions are chosen by the operator/project owner; source builders control their own deployment. Depending on location, people may have rights to access, correct, export, delete, restrict, or object to processing, and to complain to a regulator. For an official build, email the privacy contact above; the publisher verifies each request privately and responds under the laws that apply to the publisher.

## Children

PoPo is a general productivity tool and is not directed to children. A distributor must assess applicable age/consent requirements before offering it to minors or schools.

## Changes

Material behavior changes must update this notice, the data inventory, Firebase Rules, and deletion code together. The date above indicates the latest notice revision.
