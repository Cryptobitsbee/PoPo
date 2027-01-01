<div align="center">

<img src="docs/assets/readme/hero.svg" alt="PoPo, voice typing for Windows. Hold, talk, let go: 'Um, let's meet on Thursday, sorry, Friday at four' is typed as 'Let's meet on Friday at four.'" width="100%">

<br><br>

<a href="https://apps.microsoft.com/detail/9MVFK1RFMD2X"><img src="docs/assets/readme/button-store.svg" alt="Get it from Microsoft Store" height="44"></a>&nbsp;
<a href="https://github.com/Cryptobitsbee/PoPo/releases/latest"><img src="docs/assets/readme/button-download.svg" alt="Download for Windows 10" height="44"></a>

Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, talk, and let go. Your words appear at the cursor, in any app.

[User guide](docs/USER_GUIDE.md) · [Privacy](PRIVACY.md) · [Releases](https://github.com/Cryptobitsbee/PoPo/releases) · [Contributing](CONTRIBUTING.md)

</div>

<br>

<img src="docs/assets/readme/edit.svg" alt="Edit by voice: select a sentence, hold the shortcut, say 'Make it a numbered list', and the selection becomes a list." width="100%">

<br>

## What you get

- **Clean text.** Filler words drop out and spoken corrections are applied, with Auto-format on.
- **A tone for every app.** Casual, Professional, Email, Code or your own prompt, switched by app.
- **Your words, your way.** Snippets for text you repeat, a dictionary for names, and 86 language options.
- **Made for long talks.** Up to two hours in one go, and History recovers an interrupted dictation.
- **Stays out of the way.** A small pill at the bottom of the screen, frosted glass on Windows 11.

## Install

- **Windows 11:** get it from the [Microsoft Store](https://apps.microsoft.com/detail/9MVFK1RFMD2X). It's signed and updates itself.
- **Windows 10:** download `x64-setup.exe` from the [latest release](https://github.com/Cryptobitsbee/PoPo/releases/latest). It isn't code-signed yet, so choose **More info → Run anyway** if SmartScreen asks.

You need a microphone and a Google Cloud project with billing enabled. The setup assistant walks you through connecting it.

## Private by design

No account, no sync, no analytics and no PoPo server. Your history and settings stay on your PC. Your voice goes to your own Google Cloud project, at about **$0.009 a minute**, and text goes to Google's AI only when you use formatting or editing. [Full privacy policy](PRIVACY.md).

<details>
<summary><b>How it works</b></summary>

<br>

PoPo streams your voice to Gemini 3.5 Transcribe Live while you speak, so most of the work is done before you let go. Prompted modes and voice editing then use Gemini 3.5 Flash-Lite. Long dictations are carried across several connections, cut only at pauses ([details](docs/GEMINI_TRANSCRIBE_LIVE.md)). Rust handles audio and pasting through [Tauri 2](https://tauri.app/), and the interface is React.

</details>

<details>
<summary><b>Build from source</b></summary>

<br>

You need Node.js 20+, pnpm 9, Rust 1.90+ and Visual Studio Build Tools 2022 with the C++ workload.

```sh
git clone https://github.com/Cryptobitsbee/PoPo.git
cd PoPo
pnpm install
pnpm dev
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`docs/OPEN_SOURCE_CONFIGURATION.md`](docs/OPEN_SOURCE_CONFIGURATION.md).

</details>

<br>

<sub><a href="LICENSE">Apache 2.0</a> · <a href="THIRD_PARTY_NOTICES.txt">Third-party notices</a> · The license does not cover the PoPo name or logo, so give a modified version a different name. Report security issues as described in <a href="SECURITY.md">SECURITY.md</a>.</sub>
