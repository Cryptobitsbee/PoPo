# Publishing PoPo on the Microsoft Store

People who install PoPo from the Microsoft Store see no SmartScreen warning, because Microsoft signs Store packages. The GitHub download still warns until it is signed ([`docs/CODE_SIGNING.md`](CODE_SIGNING.md)).

This is the whole route, in order. Steps marked **You** need your Microsoft account or a decision only you can make; the rest is already done in the repository or is a command to run. Engineering details (packaging, start at login, local testing) are in [`docs/MICROSOFT_PARTNER_CENTER_TESTING.md`](MICROSOFT_PARTNER_CENTER_TESTING.md).

| # | Step | Who |
| --- | --- | --- |
| 1 | Create the developer account | You |
| 2 | Reserve the name and copy the product identity | You |
| 3 | Make a Google Cloud key for Microsoft's testers | You |
| 4 | Finish the privacy policy | You give the details; it goes in `PRIVACY.md` |
| 5 | Build the Store package | Command |
| 6 | Fill in the submission | You, pasting the text below |
| 7 | Submit and wait for certification | Microsoft |
| 8 | After approval | Both |

## What is already done

- The Store package build: `scripts/build-msix.ps1`, a full-trust MSIX with microphone and internet capabilities.
- Start at login works in the Store version (a `windows.startupTask`; the GitHub version's registry value cannot work there).
- Windows 11 is the minimum for the Store package, because WebView2 is part of Windows 11 and the package does not install it.
- The setup assistant shows the start-at-login choice, which Store policy 10.2.8 asks for.
- Listing assets: screenshots in `docs/assets/screenshots/` (1440 x 900 PNG, above the 1366 x 768 minimum) and a 300 x 300 logo in `docs/assets/store/logo-300.png`.

## 1. Create the developer account (You)

Registration is free for individuals ([Microsoft](https://learn.microsoft.com/windows/apps/publish/partner-center/open-a-developer-account)).

1. Go to [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com/) and choose **Get started for free**.
2. Choose **Individual developer**. An individual account cannot be changed to a company account later; a company needs a new account.
3. Sign in with your Microsoft account, or create one.
4. Verify your identity with a government ID and a selfie, on your phone, with the original document in good light.
5. Check the profile details filled in from your ID, then choose **Go to Partner Center dashboard** and sign in with the same Microsoft account.

## 2. Reserve the name and copy the product identity (You)

1. In Partner Center, open **Apps and games**, choose **New product**, then **MSIX or PWA app**.
2. Enter `PoPo`, choose **Check availability**, then **Reserve product name**. A reservation lasts three months. If PoPo is taken, reserve another name (for example `PoPo Dictation`) and use it as `displayName` below.
3. Open **Product management → Product identity** and copy these three values exactly:
   - `Package/Identity/Name`
   - `Package/Identity/Publisher` (starts with `CN=`)
   - `Package/Properties/PublisherDisplayName`
4. Copy `apps/desktop/src-tauri/msix/partner-center-identity.example.json` to `partner-center-identity.local.json` in the same folder and replace the placeholders. Git ignores the local file. The values are public package metadata, not secrets.

## 3. Make a Google Cloud key for Microsoft's testers (You)

PoPo cannot transcribe until it is connected to a Google Cloud project, and Store policy 10.3 says the testers must be able to try the product, with test credentials when it needs them. Give them a key of their own rather than yours:

1. Create a separate project for this, for example `popo-certification`, with billing on.
2. In **Billing → Budgets & alerts**, add a small budget (for example $5) with email alerts. A test session costs cents: transcription is about $0.009 per minute.
3. Turn on the **Vertex AI API**, create a service account with only the **Vertex AI User** role, and add a JSON key.
4. Put the key file where you can share a download link (OneDrive or Google Drive, "anyone with the link"). The link goes in the certification notes (step 6).
5. After certification, delete the key in the console and remove the shared file. Each later submission needs a new key.

Anyone with the link can use the key until you delete it, which is why it lives in its own project with a budget.

## 4. Finish the privacy policy (You)

Partner Center requires a privacy policy URL for desktop apps. Use:

```
https://github.com/Cryptobitsbee/PoPo/blob/main/PRIVACY.md
```

`PRIVACY.md` names the publisher (Tiwari Naga Ganesh Prasad, India) and a private email for privacy requests, so the URL above is ready. A GitHub page is accepted; PoPo does not need its own website.

## 5. Build the Store package (Command)

From the repository root, after step 2:

```powershell
pnpm install --frozen-lockfile
pnpm --filter desktop tauri:build:msix
```

The package is written to `apps/desktop/src-tauri/target/release/bundle/msix/PoPo_1.0.0.0_x64.msix`. The script checks the identity values, builds the release app and verifies the package before it reports success.

- The first Store version is `1.0.0.0`. Every new submission needs a higher one: set `packageVersion` in the identity file, for example `1.0.1.0`. The last number must stay `0`.
- The script also writes the taskbar icon sizes (`Square44x44Logo.targetsize-*`, with unplated variants for dark and light themes) and indexes them in `resources.pri` with MakePri. Without them Windows shows the icon small, on a square in the accent colour.
- Do not try to install this file yourself. It is unsigned and only installs after the Store signs it. For local testing, see the loose-registration steps in `docs/MICROSOFT_PARTNER_CENTER_TESTING.md`.

## 6. Fill in the submission (You)

In Partner Center, open the PoPo product and choose **Start submission**. Save each page before moving to the next.

### Pricing and availability

| Field | Value |
| --- | --- |
| Markets | All markets (or remove any you do not want) |
| Visibility | Public |
| Base price | Free |
| Free trial | No free trial |
| Schedule | As soon as possible |

### Properties

| Field | Value |
| --- | --- |
| Category | Productivity (no subcategory or secondary category) |
| Accesses, collects, or transmits personal information | Yes (speech goes to Google) |
| Privacy policy URL | `https://github.com/Cryptobitsbee/PoPo/blob/main/PRIVACY.md` |
| Website | `https://github.com/Cryptobitsbee/PoPo` |
| Support contact info | `https://github.com/Cryptobitsbee/PoPo/issues` |
| Display mode | Leave every box unticked |
| Product declarations | Tick **This product incorporates generative AI features**. Leave the removable-storage and OneDrive-backup boxes ticked and the rest unticked. |
| System requirements | Minimum hardware: Microphone and Keyboard (dictation starts from a keyboard shortcut). Nothing else. |

Policy 11.16 (live generative AI) applies because modes rewrite text with Gemini. It requires the generative AI declaration above, a mention in the description, and a way to report AI output to the developer: **Settings → Report a problem** in the app.

### Age ratings

Choose the category **Utility, Productivity, Communication, or Other** and use the publisher email for IARC's certificate. PoPo has no user-to-user chat or sharing, no location sharing, no purchases, no gambling, no web browser and no mature content, so those questions are **No**. Answer **Yes** to sharing personal information with third parties, because speech goes to Google; that only adds a "Shares Info" notice. Answer **Yes** to any question about AI-generated content. Expect the lowest rating in each region.

### Packages

Upload the `.msix` from step 5. The warning "restricted capabilities require approval: runFullTrust" is expected; the justification goes in Submission options. Leave **Windows 10/11 Desktop** ticked; the package's minimum version (10.0.22000.0) limits it to Windows 11. The banner about AArch32 does not apply to an x64 package.

To replace a package in a draft, choose **Show details → Remove** on the old one and upload one with a higher `packageVersion`.

### Store listings → English (United States)

**Description.** The first sentence states the dependency, as policy 10.2.4 requires. Microsoft asks for no links in this field.

```
Requires your own Google Cloud project with billing turned on: PoPo transcribes your speech with Gemini on Vertex AI in that project, and Google bills you directly, about $0.009 per minute of speech.

PoPo is voice dictation for Windows. In any app, hold Ctrl+Shift+Space, speak, and let go. Your words are typed where the cursor is, in email, chat, documents, browsers and code editors, without switching windows.

PoPo understands 86 languages and detects the one you speak. Modes use generative AI (Google Gemini) to clean up or rewrite what you said for the situation: Professional, Email and Code are included, and you can add your own. Check rewritten text before you send it, and report a problem with AI output from Settings in the app. The dictionary keeps names and terms spelled your way, and snippets turn a short phrase into longer text. History keeps every dictation searchable, and a dictation interrupted by a crash or a lost connection can be recovered.

A short setup assistant connects your Google Cloud project and lets you try a dictation before you start. Signing in with Google is optional and syncs history, modes and settings across your PCs.

The microphone is used only while you dictate, and audio goes from your PC to your own Google Cloud project. PoPo has no analytics or advertising. It is open source under the Apache License 2.0.
```

**Product features** (one per line):

```
Hold a shortcut, speak, and your words are typed at the cursor in any app
86 languages with automatic detection
Modes that rewrite your words: Professional, Email, Code, or your own
A dictionary for names and terms, and snippets for text you use often
Searchable history, and recovery of interrupted dictations
Optional sync across PCs with Google sign-in
Setup assistant with a test dictation
Open source under the Apache License 2.0
```

**Screenshots**, in this order, with captions:

| File | Caption |
| --- | --- |
| `docs/assets/screenshots/modes.png` | Modes clean up or rewrite what you say: Professional, Email, Code, or your own instructions. |
| `docs/assets/screenshots/dictionary.png` | The dictionary keeps names and terms spelled your way, and suggests words you keep correcting. |
| `docs/assets/screenshots/snippets.png` | Say a short trigger such as "sign off" and PoPo types the full text. |
| `docs/assets/screenshots/stats.png` | Words, sessions, minutes dictated, and the estimated Google Cloud cost. |

**Store logos:** upload `docs/assets/store/logo-300.png` as the 1:1 (300 x 300) logo.

**Short description** (under Supplemental fields):

```
Hold a shortcut, speak, and PoPo types your words in any Windows app. Generative AI modes can clean up or rewrite what you said. Requires your own Google Cloud project with billing.
```

**Additional system requirements → Minimum hardware:** `A Google Cloud project with billing turned on` and `An internet connection`.

Skip Short title, Sort title, Voice title, trailers, 2:3 poster art and 1:1 box art (the last two are for games).

**Keywords** (if the field is shown): `dictation`, `voice typing`, `speech to text`, `transcription`, `voice keyboard`, `Gemini`, `productivity`.

| Field | Value |
| --- | --- |
| What's new in this version | Leave empty for the first submission |
| Copyright and trademark info | `Copyright 2026 Tiwari Naga Ganesh Prasad and the PoPo contributors` |
| Additional license terms | `PoPo is licensed under the Apache License 2.0.` |
| Developed by | `Tiwari Naga Ganesh Prasad` |

### Submission options

**Publishing hold options:** choose to publish manually ("Don't publish this submission until I select Publish now"), so you can check the listing once it passes.

**Restricted capabilities → runFullTrust.** Every packaged desktop (Win32) app declares it. Paste:

```
PoPo is a Win32 desktop application (Rust, Tauri) packaged as MSIX. runFullTrust is required for packaged desktop apps. PoPo uses it to register a global keyboard shortcut, record from the microphone while the user holds that shortcut, and paste the transcribed text into the app that has focus (SendInput Ctrl+V and the clipboard). It also shows a tray icon and an always-on-top status pill, and starts at login through the declared windows.startupTask only when the user leaves "Start at login" on. It does not install drivers or services and does not need administrator rights.
```

**Notes for certification.** Replace the two placeholders:

```
PoPo is voice dictation for Windows. Dictation needs a Google Cloud service-account key; one is provided for testing.

Test key (JSON file): <DOWNLOAD LINK>

1. Start PoPo. A setup assistant opens (Welcome, Google Cloud, Try it, Finish).
2. Google Cloud step: Browse, choose the downloaded key file, then Connect. The project ID fills in from the key, and "Connected to <PROJECT ID>" appears.
3. Try it step: click in the box, hold Ctrl+Shift+Space, say a sentence, and release. The text appears in the box. A pill at the bottom of the screen shows recording and processing.
4. It works the same way in any app, for example Notepad.

Other shortcuts: Ctrl+Shift+M picks a mode for the next dictation; Esc cancels a dictation.
Google sign-in on the Finish step is optional and not needed for testing.
PoPo stays in the system tray after its window is closed; right-click the tray icon to quit.

Known Windows limits: text cannot be pasted into windows running as administrator, or into fullscreen exclusive games.
```

## 7. Submit and wait (Microsoft)

Choose **Submit for certification**. Partner Center first validates the package, then Microsoft's testers review the app, its listing, and the runFullTrust explanation; reviewing a restricted capability can add time. Partner Center emails you the result.

If it fails, the certification report says why. Fix it, raise `packageVersion`, rebuild (step 5), and create a new submission with the new package.

## 8. After approval

- Choose **Publish now** (with the manual hold above). The listing then appears at an address of the form `https://apps.microsoft.com/detail/<Store ID>`; the Store ID is on **Product identity**. Add that link to the README's Installation section.
- Delete the test key and its shared file (step 3).
- Updates: raise `packageVersion`, rebuild, and submit again. The Store updates installed copies.
- One copy per PC: the Store version and the GitHub version share PoPo's single-instance lock, so only one of them runs at a time. Tell people to install one or the other.
