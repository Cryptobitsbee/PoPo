# Security and Windows release checklist

This is a release gate, not a claim of certification or legal compliance. Check every applicable item for the exact commit and artifacts being published. Record evidence (command output, hashes, screenshots, Partner Center submission ID) in a private release record.

## 0. Current release blockers

Do not call an official build release-ready until all are resolved:

- [x] Choose and add an OSI-approved `LICENSE`. Apache-2.0 was added after v0.1.0 was tagged; the v0.1.0 release notes say that release is offered under it too.
- [x] Add the production publisher's legal identity, country, and private privacy email to `PRIVACY.md` (December 1, 2026).
- [ ] Obtain qualified privacy/legal review for actual markets and users.
- [x] Enable GitHub private vulnerability reporting, secret scanning/push protection, Dependabot alerts and security-fix PRs, and protected `main` with required CI/security reviews (December 2, 2026: ruleset "Require CI on main" requires a pull request and the CI, CodeQL, dependency review, OSV, RustSec and secret-scan checks).
- [x] Microsoft Store publisher identity validated; PoPo is in the Store since December 4, 2026 (Store ID 9MVFK1RFMD2X). The GitHub installer still needs a code-signing service or trusted Authenticode CA. Options and their eligibility are compared in [`CODE_SIGNING.md`](CODE_SIGNING.md).
- [ ] Deploy the reviewed Firebase Rules and complete disposable-account deletion tests using owner credentials. The Session 66 `storage.rules` and `firestore.rules` must be live **before** this client ships: earlier storage rules failed to evaluate and denied every audio upload, earlier Firestore rules reject an `.opus` cloud path, and their 10 MiB recording and 100,000-character transcript limits are too small for the 2-hour dictations this client allows (now 24 MiB and 200,000).
- [x] `apps/desktop/src-tauri/Cargo.lock` is committed (Session 66; it was gitignored, so `--locked` had nothing to hold to and the scheduled RustSec job failed to load it). Compatible updates cleared all 17 RustSec vulnerabilities, and raising the `undici` and `@grpc/grpc-js` overrides cleared the OSV findings; both audits pass locally. Re-run them for every release.
- [x] Ship third-party license notices with the binary. `node scripts/gen-third-party-notices.mjs` writes `THIRD_PARTY_NOTICES.txt` (Rust crates via `cargo about`, npm production packages via `pnpm licenses`), and the NSIS installer and MSIX install it next to `popo.exe` with `LICENSE.txt` and `NOTICE.txt`. Regenerate and commit it for every release (section 1). BSD-3-Clause crates such as `opus-rs` and `ogg` require their copyright notice in the documentation of a binary distribution.
- [ ] Complete the manual end-to-end matrix below on a clean supported Windows machine.
- [ ] Decide and disclose the launch-stage risk of the core path. Dictation runs on `gemini-3.5-transcribe-live-preview`, a **Preview** model; language auto-detect and custom vocabulary are **Preview**; the `SMART` formatting mode used by the Auto mode is **Experimental**. Google may change or withdraw Preview/Experimental features without the notice given for GA. Release notes and the Store listing must not describe transcription as GA-backed, and there must be a plan for a model ID change (it is one constant, `MODEL_ID` in `gcp/transcribe_live.rs`).

## 1. Source and dependency gate

- [ ] Release from a protected tag/commit with reviewed changes only; do not build from an unexplained dirty tree.
- [ ] Confirm no `.env.local`, service-account/Admin JSON, Gemini/API key, OAuth secret, PFX/P12/PVK/P8/JKS/keystore, password, token, or Store credential is tracked or present in the build context.
- [ ] Review every dependency/lockfile change and any `pnpm.overrides` acceptance.
- [ ] Regenerate the license notices and commit any change before tagging. The generator stops on a license that is not on its accepted list, and warns about a crate with no copyright line; resolve both rather than editing the output by hand:

  ```powershell
  cargo install cargo-about --locked --features cli   # once
  node scripts/gen-third-party-notices.mjs
  git diff --exit-code THIRD_PARTY_NOTICES.txt
  ```

- [ ] Run:

  ```powershell
  pnpm install --frozen-lockfile
  pnpm --filter desktop typecheck
  pnpm --filter desktop build
  pnpm --filter desktop tauri info
  pnpm security:audit:npm
  cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check
  cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
  cargo check --locked --release --manifest-path apps/desktop/src-tauri/Cargo.toml
  cargo audit --file apps/desktop/src-tauri/Cargo.lock
  git diff --check
  ```

- [ ] Review RustSec warnings separately. Current GTK3/unic/memmap warnings are target/transitive maintenance notices, not confirmed reachable Windows vulnerabilities; re-evaluate on every Tauri/plugin update.
- [x] ~~Review the explicit OSV acceptance for React Router.~~ Retired in Session 66: `react-router-dom` 7.18.7 includes the fix for `GHSA-qwww-vcr4-c8h2`, and `scripts/audit-osv.mjs` now accepts nothing. Any new acceptance needs a written reason tied to an exact version.
- [ ] Ensure CI, CodeQL, dependency review, Gitleaks, and RustSec are green. Investigate failures; never bypass them just to ship.

## 2. Firebase, OAuth, and privacy gate

- [ ] Official artifacts contain only the intended production **public** Firebase web config, Firestore database ID, Storage bucket, and desktop OAuth client ID.
- [ ] Fork/PR/dev builds use isolated projects or blank Firebase configuration; they do not consume production.
- [ ] Firebase Google sign-in is enabled and the consent/branding configuration matches the publisher.
- [ ] Deploy `firestore.rules` and `storage.rules` to the exact production project; preserve deployment output.
- [ ] Verify API restrictions, Authentication/Firestore/Storage quotas, billing budgets/alerts, and monitoring. Desktop App Check is not treated as protection unless a real custom attestation backend exists.
- [ ] Verify `PRIVACY.md`, in-app copy, Store privacy URL, and actual network behavior agree. Do not claim “local only” when signed-in sync, audio backup, transcription (Gemini 3.5 Transcribe Live), or Gemini formatting is enabled. Transcription always sends audio to Vertex AI; there is no offline path today.
- [ ] Confirm logs contain no transcript/prompt text, tokens, API keys, service-account contents, or bearer download URLs.
- [ ] On a disposable account, test cross-user denial and complete deletion of profile, sessions (including >200/remote-only), modes, settings, snippets, dictionary, app icons, diagnostics, Storage audio (`.opus` and legacy `.wav`), Auth user, local recordings, unfinished-recording copies, browser stores, GCP metadata, DPAPI key, and next-launch logs.
- [ ] Confirm individual session deletion removes the local recording, Firestore record, and cloud recording (either format) even if privacy mode was enabled after the original sync.

## 3. Manual application smoke matrix

Run against the exact release candidate, with DevTools disabled and production CSP/capabilities:

- [ ] Google system-browser sign-in succeeds with the matched Desktop client ID/issued credential plus PKCE; cancellation, wrong state, spoofed loopback request, timeout, and concurrent sign-in fail safely. Confirm the embedded Desktop credential is treated as extractable metadata, never a confidential security boundary.
- [ ] Sign-out/sign-in persistence and Firebase token refresh work.
- [ ] Gemini 3.5 Transcribe Live dictation works on all three tiers (Auto-format off = VERBATIM, Auto mode = SMART, a prompted mode = VERBATIM + Flash-Lite), with auto-detect and with an explicit language, and with a Dictionary term under auto-detect.
- [ ] A warm socket is reused for back-to-back dictations, and an idle of 11+ minutes forces a `goAway` reconnect without a failed dictation.
- [ ] With Vertex AI API disabled or `roles/aiplatform.user` missing, dictation fails closed with the error naming both, not a silent empty paste.
- [ ] Quick Switcher pick overrides an app binding for exactly one dictation; the next dictation returns to the binding.
- [ ] On a two-monitor setup, the pill appears on the monitor of the app being dictated into, and a dragged pill is not re-centred while it stays on that monitor.
- [ ] AI Studio Gemini works and the key survives restart via DPAPI without appearing in local storage/logs.
- [ ] Vertex Gemini works in `global`, `us`, and/or `eu` as configured.
- [ ] Firestore session/settings/modes/snippets/dictionary/icon sync works across two devices/accounts as expected.
- [ ] Optional audio local save, cloud upload, authenticated playback, legacy playback, and deletion work. With Store audio on, a new dictation saves `{id}.opus`, plays at the right speed with a waveform in History, uploads as `audio/ogg`, and plays from the cloud on a second signed-in device. A `.wav` saved by an earlier build still plays, shows its waveform, and deletes locally and from the cloud.
- [ ] Long dictation (segment relay): a 10-minute and a 30-minute dictation are transcribed in full (check the end of the text against the end of the recording), the log shows one `relay: segment N ends at …` line about every 2.5–3.25 minutes, and release to paste takes about a second. With Store audio on, the saved recording is full length, the pill is back to sleep right after the paste, and the recording appears in History a few seconds later. Unplug the network for ~20 s mid-dictation: the dictation still completes, or fails with "Recording saved. Transcribe it from History." At 1:59:00 the pill shows "1 minute left"; at 2:00:00 the dictation stops and pastes.
- [ ] A paste that fails (focus moved to a window that rejects it) still saves the session to History.
- [ ] With Privacy mode on, Store audio on and signed in, a new recording is saved locally but **not** uploaded to Firebase Storage.
- [ ] Unfinished-recording recovery: end the process mid-dictation (Task Manager), relaunch, and History offers the recording; Transcribe adds it at its original time without pasting, Discard deletes it. A transcription that fails (for example offline) is offered the same way. Copies older than 7 days are gone after a relaunch.
- [ ] Vocabulary suggestions: correcting the same word in History across three different sessions offers it for the Dictionary, both under the edit and on the Dictionary page under "Suggested from your corrections"; **Add** and **Don't suggest** both work by keyboard and with a screen reader.
- [ ] History export permits only the user-approved `.json`/`.txt` save path.
- [ ] Main, pill, and Quick Switcher behavior works under split capabilities; the pill can invoke only the fixed no-argument `cmd_open_mic_settings`, unknown webviews cannot invoke app commands, and OAuth/session/test events reach only their intended webviews.
- [ ] Push-to-talk, toggle, silence stop, clipboard restore, per-app paste overrides, mode hotkeys, tray, autostart, wake/single-instance behavior, uninstall, and the paste-target matrix pass.
- [ ] CSP causes no unexpected blocked Firebase/OAuth/audio/font requests and permits no unexpected remote script/frame/object/form load.
- [ ] Account deletion is retried after simulated network interruption and Firebase recent-login failure.

## 4. Choose the Windows distribution path

### Preferred: Microsoft Store

The Store is the strongest path for reducing download warnings. Microsoft states that Store-distributed apps are Microsoft-signed and are not subject to SmartScreen download warnings. Start with:

- [SmartScreen reputation for Windows app developers](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)
- [Code-signing options for Windows app developers](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options)
- [Publish Windows apps](https://learn.microsoft.com/windows/apps/publish/)

- [ ] Create/verify the Partner Center account under the exact publisher identity users should see.
- [ ] Reserve the product name and create the Store listing, privacy URL, support contact, age rating, territories, pricing, and accurate capability/data disclosures.
- [ ] Decide packaged MSIX versus the Store's supported existing desktop-installer path. Validate the current Tauri/NSIS install, update, repair, and uninstall behavior against the chosen Store requirements.
- [ ] Ensure versioning and publisher identity in the package/installer match Partner Center exactly.
- [ ] Run Windows App Certification Kit/Partner Center preflight as applicable, submit a private flight, install from the Store, and repeat the smoke/deletion matrix.
- [ ] Do not assume Store acceptance validates privacy, backend Rules, or all malware/security behavior; retain the independent gates above.

### Direct download: signing service or trusted Authenticode certificate

For GitHub/direct installers, sign consistently under one validated publisher identity. Microsoft Artifact Signing is Microsoft's preferred managed-key option, but individual developers must be in the USA or Canada. Open to PoPo today are SignPath Foundation (free for qualifying open-source projects; the certificate names SignPath Foundation as publisher) and an OV certificate from a CA. EV gives no SmartScreen advantage over OV since 2024. See [`CODE_SIGNING.md`](CODE_SIGNING.md) for the comparison and the SignPath requirements.

- [Set up integrations for Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/how-to-signing-integrations)
- [Sign an app package with SignTool](https://learn.microsoft.com/windows/msix/package/sign-app-package-using-signtool)

- [ ] Be accepted by SignPath Foundation, or complete a CA's identity validation and acquire an OV certificate under the production publisher (or an Artifact Signing certificate profile, if eligible).
- [ ] Keep keys non-exportable where possible. For Artifact Signing, use short-lived CI identity/OIDC/RBAC; for hardware/CA certificates, use the provider-backed key store. Never put a PFX or password in the repo, artifact, command line, or plaintext CI log.
- [ ] Restrict signing permission to the protected release workflow/environment with required human approval. Contributors and pull requests must never have signing access.
- [ ] Pin and verify signing tools/integrations. Record tool versions and the certificate/profile used.
- [ ] Build unsigned artifacts reproducibly in a clean runner; scan them; then sign the inner `popo.exe` and each distributed installer/package. The download is PoPo Setup, which embeds the NSIS installer: sign `popo.exe` and the NSIS installer during `tauri build`, build Setup with `node scripts/build-setup.mjs --skip-app`, then sign Setup. Ensure bundling does not invalidate an inner signature.
- [ ] Use SHA-256 file digest and an RFC 3161 timestamp with SHA-256 (`/fd SHA256`, `/tr <provider timestamp URL>`, `/td SHA256`) when using SignTool/CA signing. Follow Artifact Signing's current integration command rather than inventing a local certificate export.
- [ ] Verify every final file independently:

  ```powershell
  Get-AuthenticodeSignature .\path\to\popo.exe | Format-List *
  Get-AuthenticodeSignature .\path\to\popo_*_setup.exe | Format-List *
  signtool verify /pa /all /v .\path\to\popo.exe
  signtool verify /pa /all /v .\path\to\popo_*_setup.exe
  Get-FileHash -Algorithm SHA256 .\path\to\popo.exe
  Get-FileHash -Algorithm SHA256 .\path\to\popo_*_setup.exe
  ```

- [ ] Verification must show a valid chain, expected subject/publisher, SHA-256 digest, and valid timestamp. Test on a clean machine with normal network/certificate-revocation checks.
- [ ] Publish SHA-256 hashes and an artifact manifest from a separately protected release record. A hash does not replace a signature.

Authenticode proves publisher/integrity; it does **not** guarantee immediate SmartScreen reputation or safety. Reputation can depend on publisher history, file prevalence, download source, and Microsoft signals. Never promise “no warning” for a direct download. Keep publisher identity/certificate profile and download URL consistent, avoid frequently renaming/repacking identical releases, and prefer Store distribution when warning-free acquisition is required.

## 5. Malware and false-positive review

- [ ] Scan source/build dependencies in CI and scan both unsigned and final signed artifacts with current Microsoft Defender on a clean machine:

  ```powershell
  Update-MpSignature
  Start-MpScan -ScanType CustomScan -ScanPath .\path\to\release-directory
  Get-MpThreatDetection
  ```

  If PowerShell Defender cmdlets are unavailable, use the installed `MpCmdRun.exe` equivalent.

- [ ] Inspect the installer's files, autorun entry, permissions, network destinations, and uninstall behavior. Confirm no unexpected DLLs/scripts/binaries are bundled.
- [ ] Test Windows 10 21H2+ and current Windows 11 using a fresh VM/snapshot and a non-admin account.
- [ ] If Defender/SmartScreen produces a false positive, stop distribution, preserve exact SHA-256/signature/build provenance, investigate first, then submit the **public release binary only** through [Microsoft Security Intelligence file submission](https://www.microsoft.com/wdsi/filesubmission). Do not upload source, private symbols, credentials, user data, or unreleased secrets.
- [ ] Do not ask users to disable Defender/SmartScreen or run an unsigned replacement. Publish a corrected/reviewed signed build under a new version if contents change.

## 6. Publish and rollback

- [ ] Tag/version, in-app version, filename, release notes, Store listing, and Firebase/privacy documentation agree.
- [ ] Release notes disclose security/privacy-impacting changes and known limitations without exposing exploit details before users can update.
- [ ] Upload only verified signed artifacts from the protected release job; download them again and re-verify signature/hash.
- [ ] Test the actual public URL/Store install, first run, update path, and uninstall/data-retention choices.
- [ ] Retain private build provenance, SBOM/dependency locks, hashes, signing evidence, Firebase ruleset version, and test results.
- [ ] Have a rollback/revocation plan: remove compromised downloads, revoke/disable credentials or signing access, rotate API/OAuth resources where appropriate, publish an advisory, and ship a newly signed fixed version. Never overwrite a released binary in place under the same version/hash.

## Residual risks to re-evaluate

- Desktop code and public identifiers can be extracted; client-side checks cannot protect a backend without Rules/quotas/monitoring.
- A static secret cannot provide meaningful desktop App Check attestation.
- Direct-download SmartScreen reputation is not guaranteed by a valid signature.
- User-selected service-account JSON remains a long-lived external private key outside PoPo's deletion boundary.
- Firebase/Google provider retention and legal obligations are controlled partly by project configuration and provider terms.
- CSP/capability/rule correctness still requires runtime/emulator testing; compilation alone is insufficient.
