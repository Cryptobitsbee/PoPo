<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.png">
  <img src="docs/assets/logo-light.png" alt="PoPo" width="220">
</picture>

<h3>Voice dictation for Windows</h3>

<p>Hold a hotkey, speak, and your words appear at the cursor, in any app.</p>

[![Latest release](https://img.shields.io/github/v/release/Cryptobitsbee/PoPo?include_prereleases&label=release&color=0d0d0d)](https://github.com/Cryptobitsbee/PoPo/releases)
[![CI](https://github.com/Cryptobitsbee/PoPo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Cryptobitsbee/PoPo/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0d0d0d)](#installation)

<a href="https://apps.microsoft.com/detail/9MVFK1RFMD2X">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://get.microsoft.com/images/en-us%20light.svg">
    <img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get it from Microsoft" width="200">
  </picture>
</a>

[Microsoft Store](https://apps.microsoft.com/detail/9MVFK1RFMD2X) · [Download for Windows 10](https://github.com/Cryptobitsbee/PoPo/releases/latest) · [User guide](docs/USER_GUIDE.md) · [Privacy](PRIVACY.md) · [Contributing](CONTRIBUTING.md)

</div>

<br>

<p align="center">
  <img src="docs/assets/hero.png" alt="The PoPo History page, listing recent dictations in Slack, Outlook, VS Code and Notion" width="880">
</p>

## Highlights

- **Works in every app.** Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, speak, release. The text is pasted where your cursor is, whether that's an email, a code editor or a chat.
- **86 languages**, detected automatically, including switching mid-sentence.
- **Long dictations.** Up to two hours in one go, with the text ready about a second after you let go.
- **Modes.** *Auto* removes filler words and fixes punctuation as it transcribes. *Email*, *Code*, *Professional* and your own prompts reformat the text, and each mode can be tied to an app.
- **Dictionary and snippets** for names, jargon and text you type often. PoPo suggests words you keep correcting.
- **Nothing is lost.** A crash-safe copy of every dictation means a closed app or a dropped connection can be recovered from History.
- **Private.** Audio goes from your machine to your own Google Cloud project. No analytics, no PoPo servers, and the microphone is only on while you dictate.

<p align="center">
  <img src="docs/assets/pill.png" alt="The PoPo pill at the bottom of the screen, showing a live waveform while listening" width="560">
  <br>
  <sub>While you speak, a small pill at the bottom of the screen shows that PoPo is listening.</sub>
</p>

## Installation

**Windows 11: [get PoPo from the Microsoft Store](https://apps.microsoft.com/detail/9MVFK1RFMD2X).** Microsoft signs it, so Windows shows no warning, and the Store keeps PoPo up to date.

**Windows 10, or without the Store:** download the installer from the [latest release](https://github.com/Cryptobitsbee/PoPo/releases/latest) and run it. Setup installs PoPo for the current user, with no administrator rights needed, then starts it. The installer isn't code-signed yet, so Windows SmartScreen may show "Windows protected your PC". Choose **More info → Run anyway**, after checking the file's SHA-256 against the one in the release notes.

Install one or the other. Both share PoPo's single-instance lock, so only one copy runs at a time.

**Requirements:** Windows 11 for the Store version, or Windows 10 21H2 or later for the installer; a microphone; and a Google Cloud project with billing enabled.

## Getting started

When PoPo first opens, a short setup assistant walks you through it:

1. **Connect Google Cloud.** Choose your service-account key file; PoPo fills in the project ID from it and checks the key with Google. The assistant links each console step if you don't have a key yet. Transcription is billed to you by Google at about **$0.009 per minute** of speech.
2. **Try it.** Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, say a sentence, and let go. The text appears in a box on the page, the same way it does in any other app.
3. **Finish.** Choose whether PoPo starts with Windows, and optionally sign in with Google to sync across machines.

Everything in the assistant is also in **Settings**, so you can skip it and come back later.

The [user guide](docs/USER_GUIDE.md) covers every setting, the Quick Switcher, recovery and troubleshooting.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/assets/screenshots/modes.png" alt="Modes page"></td>
    <td width="50%"><img src="docs/assets/screenshots/dictionary.png" alt="Dictionary page with a suggested word"></td>
  </tr>
  <tr>
    <td align="center"><sub>Modes</sub></td>
    <td align="center"><sub>Dictionary, with a word suggested from your corrections</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/screenshots/snippets.png" alt="Snippets page"></td>
    <td width="50%"><img src="docs/assets/screenshots/stats.png" alt="Stats page"></td>
  </tr>
  <tr>
    <td align="center"><sub>Snippets</sub></td>
    <td align="center"><sub>Stats</sub></td>
  </tr>
</table>

## How it works

PoPo streams your voice to [Gemini 3.5 Transcribe Live](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-transcribe) on Vertex AI while you speak, so most of the work is done before you release the hotkey. Prompted modes then pass the text through Gemini 3.5 Flash-Lite. The result is pasted through the clipboard into the window that had focus when you started. By default the text stays on the clipboard afterwards, so you can paste it again; a setting restores whatever was there before instead.

Google's live model ends a single turn after about 3 minutes 40 seconds. For longer dictations, PoPo carries the audio across a chain of connections, cutting only at pauses in speech and keeping each segment's audio until its text is confirmed. The measurements behind this are in [`docs/GEMINI_TRANSCRIBE_LIVE.md`](docs/GEMINI_TRANSCRIBE_LIVE.md).

PoPo is built with [Tauri 2](https://tauri.app/): a Rust core handles audio capture, the speech connection and pasting, and the interface is React and TypeScript.

## Building from source

You need [Node.js](https://nodejs.org/) 20+, [pnpm](https://pnpm.io/) 9, [Rust](https://rustup.rs/) 1.90+, and Visual Studio Build Tools 2022 with the C++ workload.

```sh
git clone https://github.com/Cryptobitsbee/PoPo.git
cd PoPo
pnpm install
pnpm dev      # run with hot reload
pnpm build    # build the installer
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for tests and conventions, and [`docs/OPEN_SOURCE_CONFIGURATION.md`](docs/OPEN_SOURCE_CONFIGURATION.md) to use your own Firebase project for sync.

## Privacy

PoPo has no analytics, advertising or crash-reporting SDKs, and no server of its own. Audio is sent only to your Google Cloud project, and only while you dictate. Sign-in and sync are optional, and recordings are kept only if you turn on **Store audio**. **Settings → Account → Delete all my data** removes everything. Details are in [`PRIVACY.md`](PRIVACY.md).

## Contributing

Bug reports, fixes and ideas are welcome. Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Report security issues privately, as described in [`SECURITY.md`](SECURITY.md).

## License

PoPo is licensed under the [Apache License 2.0](LICENSE). The installer also contains open-source components under their own licenses, listed in [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt).

The license does not grant use of the PoPo name or logo (section 6), so please give a modified version you distribute a different name.
