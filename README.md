<div align="center">

<img src="docs/assets/readme/cover.webp" alt="PoPo: type with your voice. Dictate and edit across Windows. Hold Ctrl + Shift + Space." width="100%">

<br>

<a href="https://apps.microsoft.com/detail/9MVFK1RFMD2X"><img src="docs/assets/readme/button-store.png" alt="Get it from Microsoft Store" height="44"></a>&nbsp;
<a href="https://github.com/Cryptobitsbee/PoPo/releases/latest"><img src="docs/assets/readme/button-download.png" alt="Download for Windows 10" height="44"></a>&nbsp;
<a href="docs/USER_GUIDE.md"><img src="docs/assets/readme/button-guide.png" alt="User guide" height="44"></a>&nbsp;
<a href="PRIVACY.md"><img src="docs/assets/readme/button-privacy.png" alt="Privacy" height="44"></a>

<br>

Hold a hotkey, talk, and let go. Your words appear at the cursor.<br>
Free and open source, with no account and no subscription.

[![Latest release](https://img.shields.io/github/v/release/Cryptobitsbee/PoPo?include_prereleases&label=release&style=flat-square&color=141413)](https://github.com/Cryptobitsbee/PoPo/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Cryptobitsbee/PoPo/ci.yml?branch=main&label=ci&style=flat-square)](https://github.com/Cryptobitsbee/PoPo/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-141413?style=flat-square)](#install)
[![License](https://img.shields.io/badge/license-Apache%202.0-141413?style=flat-square)](LICENSE)

[Dictate](#talk-instead-of-typing) · [Edit by voice](#edit-by-voice) · [Modes](#a-tone-for-every-app) · [Install](#install) · [Privacy](#private-by-design) · [How it works](#how-it-works)

</div>

<br>

## Talk instead of typing

Click into any text field, hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>, speak, and let go. It works in email, chat, documents and code editors, anywhere you can paste. With **Auto-format** on, filler words drop out and spoken corrections are applied.

<p align="center">
  <img src="docs/assets/readme/anywhere.webp" alt="One shortcut, any app: PoPo types into Chrome, Word, Notion, VS Code, Slack, Outlook, Teams, WhatsApp and Gmail" width="49%">
  <img src="docs/assets/readme/cleanup.webp" alt="Think out loud: 'Um, let's meet on Thursday, sorry, Friday at four' is typed as 'Let's meet on Friday at four.'" width="49%">
</p>

## Edit by voice

Already typed it? Select the text, hold the same shortcut, and say what to change. The result replaces your selection.

<p align="center">
  <img src="docs/assets/readme/edit.webp" alt="Edit by voice: a selected sentence becomes a numbered list after saying 'Make it a numbered list'" width="100%">
</p>

> Try "make this a numbered list", "fix the grammar", "make it more polite" or "translate this to Hindi".

<kbd>Ctrl</kbd> + <kbd>Z</kbd> brings the old text back, and edits aren't saved to History. If an edit fails, your text stays as it was. Editing uses your Google key, is on by default, and can be turned off in **Settings → Dictation**. In Windows Terminal, PowerShell and Command Prompt the shortcut only dictates.

## A tone for every app

The same thought can come out as a quick chat message, a proper email or a code comment.

<p align="center">
  <img src="docs/assets/readme/modes.webp" alt="Same thought, different tone: one message written as Casual in Slack, Email in Outlook and Code in VS Code" width="100%">
</p>

| Mode | What you get |
|---|---|
| **Auto** | Clean text, as you said it. The fastest option. |
| **Casual** | A relaxed message, the way you'd type it in a chat. |
| **Professional** | Clear, polite writing you can send to a manager or client. |
| **Email** | An email body in short paragraphs and lists. |
| **Code** | Code, commands, comments and technical notes. |
| **Your own** | Any prompt you write, including translation. |

Turn on **Auto-format** to use modes. Tie a mode to an app and PoPo switches by itself, or pick one for your next dictation with <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>M</kbd>.

## Made for everyday use

<p align="center">
  <img src="docs/assets/readme/languages.webp" alt="86 language options, detected as you speak, including switches mid-sentence" width="49%">
  <img src="docs/assets/readme/snippets.webp" alt="Two words, one address: saying 'my address' types the full office address" width="49%">
</p>

<p align="center">
  <img src="docs/assets/readme/history.webp" alt="Find that one line: searching History for 'review' shows the two dictations that mention it" width="100%">
</p>

- **86 language options.** Auto-detect follows you when you switch mid-sentence. Google rates 29 of them Supported and 57 Experimental.
- **Long dictations.** Up to two hours in one go, with the text ready about a second after you let go.
- **Snippets and dictionary.** Say a short phrase to paste long text, and keep names and terms spelled your way.
- **Nothing gets lost.** History can recover a dictation that was interrupted by a crash or a dropped connection.
- **Out of your way.** A small pill at the bottom of the screen shows what PoPo is doing. On Windows 11 it's frosted glass.

| Shortcut | Does |
|---|---|
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> | Dictate, or edit the selected text. Hold to talk, or switch to press-to-start in Settings. |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>M</kbd> | Pick a mode for the next dictation. |
| <kbd>Esc</kbd> | Cancel. |

## Install

<table>
<tr>
<td width="50%" valign="top">

**Windows 11**

[Get PoPo from the Microsoft Store](https://apps.microsoft.com/detail/9MVFK1RFMD2X). Microsoft signs it, so Windows shows no warning, and the Store keeps it up to date.

</td>
<td width="50%" valign="top">

**Windows 10, or without the Store**

Download `PoPo_<version>_x64-setup.exe` from the [latest release](https://github.com/Cryptobitsbee/PoPo/releases/latest). It installs for your user account, with no administrator rights.

</td>
</tr>
</table>

The installer isn't code-signed yet, so SmartScreen may show "Windows protected your PC". Check the file's SHA-256 against the release notes, then choose **More info → Run anyway**. Install only one of the two versions.

**You need** a microphone, a Google Cloud project with billing enabled, and Windows 11 (Store) or Windows 10 21H2 or later (installer).

**First run:**

1. **Connect Google Cloud.** Choose your service-account key file. The assistant links each console step if you don't have one yet.
2. **Try it.** Hold the shortcut, say a sentence, and let go.
3. **Finish.** Choose whether PoPo starts with Windows.

The [user guide](docs/USER_GUIDE.md) covers every setting, recovery and troubleshooting.

## Private by design

<p align="center">
  <img src="docs/assets/readme/free.webp" alt="Free and open source: no PoPo account, subscription or analytics" width="100%">
</p>

PoPo has no account, no sync, no analytics and no server of its own. Google bills your own project at about **$0.009 per minute** of speech.

| What leaves your PC | Where it goes | When |
|---|---|---|
| Your voice | Your Google Cloud project | While you dictate |
| The transcript and the mode's prompt | Vertex AI or Google AI Studio | With Auto-format on |
| The selected text and what you said | Vertex AI or Google AI Studio | When you edit by voice |

History, recordings, modes, snippets and settings stay on your PC. Recordings are kept only if you turn on **Store audio**, and **Settings → Privacy → Delete all my data on this PC** removes everything. The full policy is in [`PRIVACY.md`](PRIVACY.md).

## How it works

```mermaid
%%{init: {"theme":"base","themeVariables":{"primaryColor":"#141413","primaryTextColor":"#edebe6","primaryBorderColor":"#6b6860","lineColor":"#8b887f","edgeLabelBackground":"#e4e1da","tertiaryTextColor":"#141413"}}}%%
flowchart LR
    A["Hold the shortcut<br/>and talk"] --> B["Gemini 3.5<br/>Transcribe Live"]
    B --> C{"Text<br/>selected?"}
    C -- Yes --> D["Flash-Lite edits<br/>the selection"]
    C -- No --> E{"Mode with<br/>a prompt?"}
    E -- Yes --> F["Flash-Lite<br/>rewrites"]
    E -- No --> G["Text appears<br/>at your cursor"]
    D --> G
    F --> G
```

Your voice is streamed while you speak, so most of the work is done before you let go. The app is built with [Tauri 2](https://tauri.app/): Rust handles audio, the speech connection and pasting, and the interface is React and TypeScript.

<details>
<summary><b>How dictations longer than a few minutes work</b></summary>

<br>

Google's live model ends a single turn after about 3 minutes 40 seconds. PoPo carries longer dictations across a chain of connections, cutting only at pauses and keeping each segment's audio until its text is confirmed. The measurements are in [`docs/GEMINI_TRANSCRIBE_LIVE.md`](docs/GEMINI_TRANSCRIBE_LIVE.md).

</details>

<details>
<summary><b>Build from source</b></summary>

<br>

You need [Node.js](https://nodejs.org/) 20+, [pnpm](https://pnpm.io/) 9, [Rust](https://rustup.rs/) 1.90+, and Visual Studio Build Tools 2022 with the C++ workload.

```sh
git clone https://github.com/Cryptobitsbee/PoPo.git
cd PoPo
pnpm install
pnpm dev      # run with hot reload
pnpm build    # build the installer
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for tests and conventions, and [`docs/OPEN_SOURCE_CONFIGURATION.md`](docs/OPEN_SOURCE_CONFIGURATION.md) for what a source build needs.

</details>

## Contributing

Bug reports, fixes and ideas are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md), and report security issues privately as described in [`SECURITY.md`](SECURITY.md).

## License

[Apache License 2.0](LICENSE). The installer also contains open-source components under their own licenses, listed in [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt). The license does not grant use of the PoPo name or logo (section 6), so please give a modified version you distribute a different name.

App names and logos in the images belong to their owners and show the apps PoPo types into.
