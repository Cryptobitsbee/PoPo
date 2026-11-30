<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.png">
  <img src="docs/assets/logo-light.png" alt="PoPo" width="260">
</picture>

### Speak. It types. In any app.

Voice dictation for Windows. Hold a hotkey, talk, let go,<br>
and your words appear at the cursor, in whatever app you were using.

[![CI](https://github.com/Cryptobitsbee/PoPo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Cryptobitsbee/PoPo/actions/workflows/ci.yml)
[![Security audit](https://github.com/Cryptobitsbee/PoPo/actions/workflows/audit.yml/badge.svg?branch=main)](https://github.com/Cryptobitsbee/PoPo/actions/workflows/audit.yml)
![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0d0d0d?logo=windows&logoColor=edebe6)
![Tauri 2](https://img.shields.io/badge/Tauri-2-0d0d0d?logo=tauri&logoColor=edebe6)
![Rust](https://img.shields.io/badge/Rust-1.85%2B-0d0d0d?logo=rust&logoColor=edebe6)
![Status: pre-release](https://img.shields.io/badge/status-pre--release-9a978c)

[Features](#features) · [How it works](#how-it-works) · [Get started](#get-started) · [Privacy](#privacy) · [Development](#development) · [Contributing](#contributing)

<br>

<img src="docs/assets/hero.png" alt="The PoPo main window, showing the Modes page" width="900">

</div>

<br>

## Why PoPo

Typing is the slow part of most writing. PoPo lets you talk instead, anywhere
in Windows: an email, a code comment, a chat, a document. There is no window
to switch to and nothing to copy. A small pill at the bottom of the screen
shows that it is listening, and the text lands where your cursor already is.

It runs on **Gemini 3.5 Transcribe Live** in your own Google Cloud project,
so you pay Google directly (about **$0.009 per minute** of speech), your
audio never passes through a PoPo server, and nothing is tied to a
subscription.

## Features

|  |  |
|---|---|
| ⌨️ **Works in any app** | Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, speak, release. Push-to-talk or toggle, with per-app paste shortcuts for editors that need <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>. |
| 🌍 **86 languages** | Automatic detection that follows you when you switch language mid-sentence. 29 are rated Supported by Google, 57 Experimental. |
| ⏱️ **Long dictations** | Up to two hours in one go, with the text pasted about a second after you let go. See [how](#long-dictations). |
| ✨ **Modes** | *Auto* cleans up filler words, self-corrections, punctuation and lists while it transcribes. *Casual*, *Professional*, *Email*, *Code* and your own prompts reformat with Gemini 3.5 Flash-Lite. Bind a mode to an app or give it its own hotkey. |
| 📖 **Dictionary that learns** | Teach it names and jargon (up to 1,000 terms). Correct the same word in three different sessions and PoPo offers to add it for you. |
| 🔁 **Snippets** | Say a trigger phrase, get your saved text: an address, a sign-off, a code block. |
| 🗂️ **History** | Search, edit and copy past dictations. Optionally keep the recordings (compact Ogg Opus) and play them back. |
| 🛟 **Nothing gets lost** | If PoPo closes or transcription fails mid-dictation, the recording is saved and can be transcribed later from History. If a paste fails, the text is still in History and on the clipboard. |
| ☁️ **Optional sync** | Sign in with Google to sync history, modes, snippets and settings across machines. Everything works signed out. |
| 🔒 **Private by design** | No analytics, ads or crash reporters. The microphone is open only while you dictate. Keeping recordings is off by default. |

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshots/welcome.png" alt="First-run welcome screen"></td>
    <td width="50%"><img src="docs/assets/screenshots/settings.png" alt="Settings page"></td>
  </tr>
  <tr>
    <td align="center"><sub>First run</sub></td>
    <td align="center"><sub>Settings</sub></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
    A["Hold the hotkey"] --> B["Microphone<br>16 kHz audio"]
    B --> C["Segment relay"]
    C -->|"WebSocket, live"| D["Gemini 3.5 Transcribe Live<br>Vertex AI, your project"]
    D --> E{"Mode"}
    E -->|"Auto"| G["Paste at the cursor"]
    E -->|"Prompted mode"| F["Gemini 3.5 Flash-Lite"]
    F --> G
    B -.->|"crash-safe copy"| H["Recovery journal"]
```

Audio streams to Google while you speak, so most of the work is done by the
time you let go. Releasing the hotkey sends one last signal, the final text
comes back, and PoPo pastes it through the clipboard into the window that
had focus when you started.

### Long dictations

Google's live model ends a single turn on its own about 3 minutes 42 seconds
in, which isn't documented anywhere. PoPo measured that against the real
service and works around it with a **segment relay**: the dictation is split
into segments of about 2½ to 3 minutes, each on its own connection, with
every cut placed in a natural pause. The next connection is opened a few
seconds early, and each segment's audio is kept until its text is confirmed,
so a dropped connection costs nothing. Only silence is ever shared between
two segments, so no word is lost or doubled.

On a real 10-minute dictation: 5 segments, all cut at pauses of 340 to
520 ms, and the full transcript pasted **0.84 s** after release. The
measurements are in [`docs/GEMINI_TRANSCRIBE_LIVE.md`](docs/GEMINI_TRANSCRIBE_LIVE.md#45-measured-behaviour-of-long-turns-and-the-segment-relay-session-66).

## Get started

> [!NOTE]
> PoPo is **pre-release**. There is no signed installer yet, so for now you
> build it from source (below). When a release is published it will appear
> only on the [Releases page](https://github.com/Cryptobitsbee/PoPo/releases)
> or a verified Microsoft Store listing.

**You need:** Windows 10 21H2+ or Windows 11, a microphone, and a Google
Cloud account with billing enabled.

### 1. Build and run

```sh
git clone https://github.com/Cryptobitsbee/PoPo.git
cd PoPo
pnpm install
pnpm dev
```

The first build compiles the Rust side and takes a few minutes. See
[Development](#development) for the toolchain.

### 2. Connect Google Cloud

PoPo uses your own Google Cloud project. Costs are billed to you, and audio
goes straight from your machine to Google.

1. In PoPo, open **Settings → GCP Setup → Run setup wizard**. Each step links
   to the right page of the Google Cloud console.
2. Create a project, or pick an existing one.
3. Enable the **Vertex AI API** (`aiplatform.googleapis.com`). It covers both
   transcription and formatting.
4. Create a service account, grant it **Vertex AI User**
   (`roles/aiplatform.user`), and download a JSON key.
5. Point PoPo at the key file and enter your project ID. PoPo stores only the
   file's *path*; keep the key where it is.

Until this is done, the hotkey pastes a short reminder of where to set it up
instead of failing silently.

### 3. Dictate

Click into any text field, hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> +
<kbd>Space</kbd>, say a sentence, and let go.

<details>
<summary><b>Using PoPo</b>: hotkeys, the pill, and the main window</summary>

<br>

**Hotkey.** <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> by default;
change it in **Settings → Recording**. <kbd>Esc</kbd> cancels a dictation in
progress.

**Recording modes.** *Push to talk* records while you hold the hotkey.
*Toggle* starts on one press and stops on the next, or after a stretch of
silence you choose.

**The pill** sits at the bottom of the screen on the monitor you're working
on, and you can drag it.

| State | What you see | When |
|---|---|---|
| Sleep | A faint bar, click-through | Idle |
| Ready | The pill opens | Hotkey pressed |
| Active | The waveform follows your voice | You're speaking |
| Processing | A dot-matrix loader | Hotkey released |
| Success | A check, briefly | Text pasted |
| Error | A message above the pill | Something failed, with what to do next |

**Main window** (click the tray icon): History, Modes, Snippets, Dictionary,
Test (try a microphone), Stats (words, time and estimated cost), Settings and
Account.

**Limits.** A single dictation stops at 2 hours, with a warning a minute
before. Paste can't reach windows running as administrator (Windows blocks
it) or fullscreen DirectX games.

</details>

<details>
<summary><b>Troubleshooting</b></summary>

<br>

**The text didn't land at my cursor.** It is still on the clipboard and in
History; press <kbd>Ctrl</kbd>+<kbd>V</kbd>. Windows Terminal needs "Paste
with Ctrl+V" enabled in its own settings. Some editors want
<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd>: add them under **Settings →
Paste → App-specific shortcuts**.

**Wrong language or nonsense.** Pick your language in **Settings →
Transcription** instead of Auto-detect. Experimental languages are less
accurate than Supported ones. Check the microphone on the **Test** page.

**A permissions error.** The service account needs the Vertex AI API enabled
and the `roles/aiplatform.user` role. Keys created for older PoPo versions
may only have `roles/speech.client`.

**Vertex AI returns HTTP 404.** Gemini 3.5 Flash-Lite is served from
`global`, `us` and `eu`. Choose `global` in **Settings → Transcription**.

**Recordings never appear on another device.** Deploy the Storage Rules in
this repository (`firebase deploy --only storage`); uploads the rules reject
fail quietly and the local copy stays.

**Logs.** `%APPDATA%\popo\popo.log`. They are designed to contain no
transcripts or credentials, but review them before sharing.

</details>

## Privacy

PoPo has no analytics, advertising SDK, third-party crash reporter or
PoPo-operated server.

- **On your machine:** preferences, modes, snippets, dictionary, the path to
  your service-account key, an optional AI Studio key (encrypted with
  Windows DPAPI), optional recordings, and bounded logs.
- **To your Google Cloud project:** audio while you dictate, and the
  transcript plus the mode's prompt when a prompted mode is used.
- **To Firebase, only if you sign in:** your history, modes, snippets,
  dictionary and settings, and recordings only if you turn on Store audio.
  Privacy mode keeps new sessions and their recordings off Firebase.
- **Never:** idle microphone use, screen capture, or your credentials in
  Firestore.

**Settings → Account → Delete all my data** removes everything in Firebase
and on the machine. Full details: [`PRIVACY.md`](PRIVACY.md) and
[`docs/OPEN_SOURCE_CONFIGURATION.md`](docs/OPEN_SOURCE_CONFIGURATION.md).

## Development

| Layer | Stack |
|---|---|
| Desktop shell | [Tauri 2](https://tauri.app/) |
| Core | Rust: `cpal` audio capture, WebSocket client for the Live API, Win32 focus and paste, pure-Rust Opus encoding |
| Interface | React 18, TypeScript, Vite, Zustand, Framer Motion |
| Speech to text | Gemini 3.5 Transcribe Live on the Vertex AI Live API |
| Formatting | Gemini 3.5 Flash-Lite (Vertex AI or AI Studio) |
| Sync | Firebase Auth, Firestore, Storage, with security rules in this repo |

**Toolchain:** [Node.js](https://nodejs.org/) 20+, [pnpm](https://pnpm.io/)
9, [Rust](https://rustup.rs/) 1.85+, Visual Studio Build Tools 2022 with the
C++ workload, and the WebView2 runtime.

```sh
pnpm dev                                   # run the app with hot reload
pnpm --filter desktop typecheck            # TypeScript
pnpm --filter desktop build                # frontend production build
pnpm build                                 # installers (NSIS + MSI)

cd apps/desktop/src-tauri
cargo test --lib                           # Rust tests
cargo fmt -- --check
```

<details>
<summary><b>Project layout</b></summary>

```
PoPo/
├── apps/desktop/
│   ├── src/                 React UI: pages, components, hooks, stores
│   └── src-tauri/src/
│       ├── hotkey/          the dictation state machine, press to paste
│       ├── audio/           capture, resampling, Opus, recovery journal
│       ├── gcp/             Live API client, segment relay, Gemini, cost
│       ├── focus/           Win32 focus, clipboard, paste
│       └── commands/        Tauri commands called by the UI
├── packages/shared-types/   types shared by the UI and Rust payloads
├── docs/                    specifications and measurements
├── firestore.rules          Firebase security rules
├── storage.rules
└── memory-bank/             running design notes
```

</details>

**Documentation:** [technical spec](docs/TECHNICAL_SPEC.md) ·
[speech engine](docs/GEMINI_TRANSCRIBE_LIVE.md) ·
[design system](docs/DESIGN_SYSTEM.md) ·
[paste mechanics](docs/PASTE_MECHANICS.md) ·
[roadmap](docs/ROADMAP.md) ·
[configuring your own Firebase](docs/OPEN_SOURCE_CONFIGURATION.md) ·
[release checklist](docs/RELEASE_SECURITY_CHECKLIST.md)

## Contributing

Bug reports and pull requests are welcome. Please read
[`CONTRIBUTING.md`](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md) first. Commits follow
[Conventional Commits](https://www.conventionalcommits.org/) (`feat`, `fix`,
`docs`, `deps`, `chore`).

When reporting a bug, include your Windows version (`winver`), the PoPo
version (bottom of the sidebar), the target app, and the last lines of
`%APPDATA%\popo\popo.log` after removing anything private.

**Security issues:** please don't open a public issue. See
[`SECURITY.md`](SECURITY.md).

## License

A license has not been chosen yet. Until a `LICENSE` file is added, the code
is visible but not licensed for reuse.

## Acknowledgements

Built with [Tauri](https://tauri.app/) and Google's
[Gemini 3.5 Transcribe](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-transcribe).
The interface is set in [Geist Pixel](https://vercel.com/font) by Vercel,
with icons from [Phosphor](https://phosphoricons.com/). Opus encoding uses
[`opus-rs`](https://crates.io/crates/opus-rs).
