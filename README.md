<div align="center">

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/readme/hero-narrow.svg">
  <img src="docs/assets/readme/hero.svg" alt="PoPo, voice typing for Windows. Hold, talk, let go: 'Um, let's meet on Thursday, sorry, Friday at four' is typed as 'Let's meet on Friday at four.'" width="100%">
</picture>

<p>
<a href="https://apps.microsoft.com/detail/9MVFK1RFMD2X"><img src="docs/assets/readme/button-store.svg" alt="Get it from Microsoft Store" height="44"></a>&nbsp;
<a href="https://github.com/Cryptobitsbee/PoPo/releases/latest"><img src="docs/assets/readme/button-download.svg" alt="Download for Windows 10" height="44"></a>
</p>

Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, talk, and let go. Your words appear at the cursor, in any app.

[Features](#features) · [Install](#install) · [Privacy](#privacy) · [How it works](#how-it-works) · [Contribute](#contributing) · [Docs](#documentation)

</div>

<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/readme/edit-narrow.svg">
  <img src="docs/assets/readme/edit.svg" alt="Edit by voice: select a sentence, hold the shortcut, say 'Make it a numbered list', and the selection becomes a list." width="100%">
</picture>

## Features

- **Dictate anywhere.** Email, chat, documents and code editors, anywhere you can paste.
- **Edit by voice.** Select text, hold the same shortcut and say what to change. <kbd>Ctrl</kbd> + <kbd>Z</kbd> undoes it. It stays off in terminals and JetBrains IDEs.
- **Clean text.** With Auto-format on, filler words drop out and spoken corrections are applied.
- **A tone for every app.** Auto, Casual, Professional, Email, Code or your own prompt, switched by app or with <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>M</kbd>.
- **Your words, your way.** Snippets for text you repeat, a dictionary for names, and 86 language options.
- **Long dictations.** Up to two hours in one go, and History recovers an interrupted one.
- **Out of the way.** A small pill at the bottom of the screen, frosted glass on Windows 11 with transparency effects on.

## Install

| | Windows 11 | Windows 10 |
|---|---|---|
| **Get it** | [Microsoft Store](https://apps.microsoft.com/detail/9MVFK1RFMD2X) | `x64-setup.exe` from the [latest release](https://github.com/Cryptobitsbee/PoPo/releases/latest) |
| **Updates** | Automatic | Run the newer installer |
| **Signing** | Signed by Microsoft | Not yet signed. Choose **More info → Run anyway** |

You need a microphone and a Google Cloud project with billing enabled. The setup assistant walks you through connecting it, and the [user guide](docs/USER_GUIDE.md) covers everything else.

## Privacy

PoPo has no account, no sync, no analytics and no server of its own.

| Data | Where it goes |
|---|---|
| Your voice, while you dictate | Your own Google Cloud project, about **$0.009 a minute** |
| Text, when formatting or editing is used | Vertex AI (your service account) or Google AI Studio (your API key) |
| History, recordings, modes, snippets, settings | Nowhere. They stay on your PC |

Full details are in the [privacy policy](PRIVACY.md).

## How it works

1. **Hold the shortcut.** A Rust core records the microphone and streams it to Gemini 3.5 Transcribe Live on Vertex AI while you speak.
2. **Let go.** The transcript is ready almost at once. A prompted mode, or an edit of selected text, takes one pass through Gemini 3.5 Flash-Lite.
3. **Done.** The text is pasted into the window you started in.

Google's live model ends a turn after about 3 minutes 40 seconds, so longer dictations are carried across several connections, cut only at pauses. The measurements are in [`docs/GEMINI_TRANSCRIBE_LIVE.md`](docs/GEMINI_TRANSCRIBE_LIVE.md).

## Development

Built with [Tauri 2](https://tauri.app/): Rust for audio, speech and pasting, React and TypeScript for the interface.

```text
apps/desktop/src/          interface: pages, the pill, settings
apps/desktop/src-tauri/    Rust core: audio/, gcp/, hotkey/, focus/, commands/
apps/setup/                PoPo Setup, the installer window
packages/shared-types/     types shared across the app
scripts/                   icons, notices, MSIX and marketing builds
docs/                      guides and design notes
```

You need Node.js 20+, pnpm 9, Rust 1.90+ and Visual Studio Build Tools 2022 with the C++ workload.

```sh
git clone https://github.com/Cryptobitsbee/PoPo.git
cd PoPo
pnpm install
pnpm dev      # run with hot reload
pnpm build    # build the installer
```

## Contributing

Bug reports, fixes, documentation and ideas are welcome.

1. For a new feature, [open an issue](https://github.com/Cryptobitsbee/PoPo/issues) first so we can agree on the approach.
2. Branch from `main` and keep the change focused.
3. Run `pnpm --filter desktop typecheck`, and `cargo test --lib` in `apps/desktop/src-tauri`, then open a pull request.

[`CONTRIBUTING.md`](CONTRIBUTING.md) has the conventions, and everyone follows the [code of conduct](CODE_OF_CONDUCT.md). Report security issues privately, as described in [`SECURITY.md`](SECURITY.md).

## Documentation

| Read | For |
|---|---|
| [User guide](docs/USER_GUIDE.md) | Every setting, recovery and troubleshooting |
| [Technical spec](docs/TECHNICAL_SPEC.md) | Architecture |
| [Speech engine](docs/GEMINI_TRANSCRIBE_LIVE.md) | The Gemini connection and its limits |
| [Paste mechanics](docs/PASTE_MECHANICS.md) | Getting text into other apps |
| [Design system](docs/DESIGN_SYSTEM.md) | Colours, type and motion |
| [Source builds](docs/OPEN_SOURCE_CONFIGURATION.md) | What a build from source needs |
| [Roadmap](docs/ROADMAP.md) | Planned work |

## License

[Apache License 2.0](LICENSE). The installer includes open-source components listed in [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt). The license does not cover the PoPo name or logo, so give a modified version a different name.
