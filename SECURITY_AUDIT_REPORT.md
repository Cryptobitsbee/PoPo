# PoPo security hardening report

**Date:** July 26, 2026
**Scope:** Tauri/Rust backend, React/Vite frontend, OAuth, Firebase Auth/Firestore/Storage, GCP Speech-to-Text (replaced by the Vertex AI Live API in Session 65; see the addendum), Gemini, local persistence, dependencies, installer, privacy/release documentation
**Status:** Automated hardening complete; owner-operated production deployment, identity, signing, and end-to-end account tests remain release gates.

This is an engineering assessment, not a penetration-test certificate or legal-compliance claim.

## Executive result

No known critical/high reachable vulnerability remains from this review, and the independent final reviewer reported no blocking finding. The application compiles, tests, builds, and starts cleanly after the remediations below.

PoPo must still **not** be presented as a signed production release until the owner completes the manual actions in `docs/RELEASE_SECURITY_CHECKLIST.md`, including Firebase deployment/testing, publisher/privacy identity, licensing, and Microsoft signing/Store work.

## Addendum — Sessions 65 and 66 (November 2026)

The sections below this addendum are the July 26 review as recorded. These
changes came later and alter the attack surface it describes.

### Speech-to-text transport replaced (Session 65)

- Transcription moved from Speech-to-Text v2 gRPC to the Vertex AI Live
  API WebSocket (`wss://aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent`,
  location `global`). TLS is `rustls` with native roots via
  `tokio-tungstenite`; no certificate pinning, consistent with residual
  risk 3 below.
- Same credential and scope as before: the user's external service-account
  key, `https://www.googleapis.com/auth/cloud-platform`. The required role
  changes from `roles/speech.client` to `roles/aiplatform.user`.
- **Session resumption is deliberately disabled.** It would cache audio
  and transcript server-side between connections, which conflicts with
  `PRIVACY.md`. Connections are reopened on `goAway` instead.
- Failure is closed: there is no batch fallback, and an error names the
  missing API or role rather than pasting an empty result.

### New outbound-network command: `cmd_get_cloud_audio_peaks` (Session 66)

Computes waveform peaks for recordings that exist only in Firebase
Storage. It exists because Storage returns no CORS header, so the webview
cannot read the bytes itself. Because Rust fetches a URL supplied by the
frontend, it is treated as a potential SSRF primitive and constrained:

- Callable from the `main` window only (`require_main_window`, plus the
  centralized origin gate).
- URL must be `https://`, host must equal `firebasestorage.googleapis.com`
  exactly (suffix spoofing such as `….googleapis.com.evil.test` is
  rejected), and the path must have the Firebase object shape
  `/v0/b/{bucket}/o/{object}` with an object under `audio/`. The prefix is
  checked on the path only, so it cannot be smuggled in through the query
  string or fragment.
- **Redirects are disabled**, so the allowlist cannot be bypassed by a
  response that points elsewhere.
- 10 s connect and 30 s total timeouts.
- The size cap (12 MiB, raised to 26 MiB later in Session 66 for 2-hour
  recordings) is enforced **while streaming** the body, and on a
  declared `Content-Length`, so an oversized response cannot be fully
  buffered before rejection. Storage Rules cap objects at 24 MiB.
- Only the computed peak array (≤ 256 floats) crosses IPC; the audio
  bytes never reach the webview.
- 10 unit tests in `commands::audio::tests` cover accepted URLs (encoded
  and decoded prefix), http, wrong host, suffix spoofing, link-local
  metadata, wrong object prefix, query and fragment smuggling, and
  non-object paths.

### Unfinished-recording recovery (Session 66, ROADMAP #5)

A new class of local audio file. While dictating, audio is journaled to
`%APPDATA%\ai.popo.desktop\recovery\<uuid>.pcm` with a `<uuid>.json`
sidecar, **regardless of the Store audio setting**, and deleted when the
dictation completes. It survives only a crash or a failed transcription.

- Three new commands, `cmd_list_recoveries`, `cmd_recover_recording`,
  `cmd_discard_recovery`. All are main-window only, enforced both by
  `custom_command_allowed` (asserted by
  `recovery_commands_are_main_window_only`) and by a check inside each
  command.
- Ids from the frontend must be canonical lowercase hyphenated UUIDs
  (`is_valid_id`), so no id can name a path outside the recovery folder.
  Sidecars whose stored id disagrees with their file name are rejected.
- An in-process active set prevents listing, recovering or discarding a
  journal that is still being written. An in-flight set prevents a
  double click from transcribing, and billing, the same recording twice.
- Recovery reuses the existing service-account credential and the
  same pre-API guards as a live dictation (minimum duration, silence
  threshold), so silent files never reach the paid API.
- Journals are never uploaded or synced. Startup purges any older than
  7 days. `cmd_clear_local_user_data` deletes them, and uninstall's
  local-data removal covers the folder.
- Disclosed in `PRIVACY.md`.

### Origin gate and capability changes (Session 66)

- The Quick Switcher's allowlist grew from three commands to **four**:
  `cmd_set_pending_forced_mode` was added so a switcher pick can override a
  per-app mode binding for one dictation. It takes a mode ID string,
  rejects empty input, and only sets a value that `on_press` consumes
  once. `switcher_has_only_its_required_command_surface` asserts it.
- `capabilities/pill.json` now grants `core:window:allow-start-dragging`
  (pill dragging had been silently broken since capabilities were split)
  and `core:event:allow-unlisten`. `capabilities/default.json` gained
  `core:event:allow-unlisten`; without it every listener teardown in the
  main window failed and leaked.
- No new filesystem, shell, or opener permission was granted.

### Storage Rules denied every audio upload (found and fixed in Session 66)

The July rules matched `audio/{userId}/{fileName=**}` and then called
`fileName.matches(...)`. Under `rules_version = '2'` a recursive wildcard
binds a **path**, not a string, so evaluation failed with
`Function not found error: Name: [matches]` and every create was denied,
including a valid `.wav` from the owner. The emulator returned HTTP 403
for it. Uploads fail quietly in the client (a console warning, the local
copy stays), so the symptom was recordings that never reached the cloud.
Whether production was affected depends on which ruleset is deployed
there; the owner should check in the Firebase console.

The fix splits the match: `audio/{userId}/{allPaths=**}` grants owner
read, list and delete (recursive, as before, so account deletion's
`listAll` still works), and `audio/{userId}/{fileName}` grants create and
update. A single-segment wildcard binds a string, and it also forbids
nested folders under `audio/{uid}/`.

Verified against the Firestore and Storage emulators (firebase-tools
14.22.0) with 31 cases, all passing:

- Allowed: owner create and overwrite of `.opus` as `audio/ogg`, owner
  create of `.wav` as `audio/wav`, exactly 10 MiB, owner metadata read,
  byte download, prefix list, delete of either format.
- Denied: other user and unauthenticated create, read, list and delete;
  `.opus` labelled `audio/wav` and the reverse; `.mp3`; a nested folder;
  a space in the name; an empty object; 10 MiB + 1 byte; any path outside
  `audio/`.
- (The size limit was later raised to 24 MiB and re-verified; see the
  long-dictation section above.)
- Firestore `sessions.audioCloudPath`: `.opus`, `.wav` and absent are
  allowed; another session's id, another user's folder, `.mp3`, and a
  write into another user's sessions are denied.

The same run against the July ruleset fails both owner uploads with the
`matches` error above.

### Long dictations: segment relay and new size limits (Session 66)

- Transcription of a dictation now spans several Live API sockets, one
  per ~3-minute segment (`gcp/relay.rs`), because the server ends a turn
  by itself after ~222 s. Same endpoint, credential, scope and setup on
  every socket; no new host. At most two sockets are open at once (the
  current one and a standby), plus a short-lived replay socket if one
  fails. Tokens are minted per socket from the existing cached
  `Authenticator`.
- Each segment's audio (≤ ~6 MB) is held in memory until its text is
  confirmed, then dropped. Nothing new is written to disk; the journal
  is unchanged except for its cap (15 min → 2 h 5 min, ~240 MB, still
  deleted as soon as the dictation completes).
- `gcp/probe.rs` is an `#[ignore]` test that calls the real, paid API
  with the developer's own `gcp.json`. It never runs in CI and prints no
  token or key.
- Raised limits, each sized for the new 2-hour cap: Storage Rules object
  size 10 → 24 MiB; Firestore `rawTranscript`/`formattedTranscript`
  100,000 → 200,000 characters; the cloud-peaks download cap 12 → 26 MiB
  (still enforced while streaming). Re-verified in the emulators: 15
  cases including both new boundaries and their +1 denials.
- `cmd_read_audio_bytes` returns raw bytes (`tauri::ipc::Response`)
  instead of a JSON number array. Same validation, same main-window gate.
- Fixed: `useAudioUpload` ignored Privacy mode and uploaded recordings
  to Firebase Storage while session sync was off. It now skips the
  upload when Privacy mode is on, as `PRIVACY.md` already stated.
- Flash-Lite polish no longer accepts a `MAX_TOKENS` (cut off) result;
  the complete raw transcript is used instead. Its output ceiling and
  timeout scale with the transcript (to 65,536 tokens and 240 s).

### Dependency security updates (Session 66, after the long-dictation merge)

GitHub listed 32 open Dependabot alerts on `main`. All are resolved:

- **Tauri 2.11.0 → 2.13.0** (origin confusion that could let a remote page
  invoke app commands, fixed in 2.11.1). Cargo's resolver had held Tauri
  back because Tauri 2.11.1+ needs Rust 1.90 and `rust-version` said 1.85;
  it is now 1.90. The npm `@tauri-apps/*` packages were moved to the same
  minor versions (Tauri refuses mismatches). `serde_with` 3.19 → 3.22.
- **Vite 5.4 → 6.4.6** (dev-server path traversal, `fs.deny` bypass and
  launch-editor issues; dev only, never shipped), which also brings
  esbuild 0.25. postcss 8.5.34, react-router 7.18.7, sharp 0.35.6 and the
  transitive nanoid, source-map-js, browserslist, baseline-browser-mapping
  and `@babel/core` are at or past their fixed versions.
- **`glib` 0.18 → 0.22.11** (unsound iterator impls, fixed in 0.20). This
  came with Tauri 2.13, which moved its Linux GTK stack to gtk 0.19. It is
  a Linux-only dependency (`cargo tree --target x86_64-pc-windows-msvc -i
  glib` finds nothing), so the Windows build never contained it.

`cargo audit` and `pnpm security:audit:npm` pass; the OSV acceptance for
react-router was retired because the fix is now installed.

### Stored audio is Ogg Opus (Session 66)

- With Store audio on, recordings are now Ogg Opus (`{sessionId}.opus`,
  `audio/ogg`, 16 kHz mono, ~24 kb/s) instead of 16 kHz PCM-16 WAV, about
  10× smaller. WAVs saved by earlier versions are still read, played and
  deleted. Both rule files accept exactly these two extension and content
  type pairs. **Both rule files must be deployed before an Opus client
  ships**, or its cloud backups are rejected.
- New dependencies: `opus-rs = "=0.1.42"` (pure Rust, `#![forbid(unsafe_code)]`,
  no dependencies, BSD-3-Clause, pinned exactly because it is young) and
  `ogg = "0.9.2"` (BSD-3-Clause, depends only on `byteorder`). Neither has
  a build script or links C code. Lockfile checksums were compared with
  crates.io. `rust-version` rose from 1.80 to 1.85 (later 1.90, for Tauri 2.13) because `opus-rs` uses
  edition 2024. Rejected alternatives: `audiopus_sys` (builds libopus C
  with CMake) and `rusty-opus` (a newer fork with `unsafe` SIMD).
- Playback is decoded by WebView2's own media stack. Rust decodes only to
  draw waveform peaks, on a blocking thread, from local files that passed
  the existing path checks or from cloud bytes fetched by
  `cmd_get_cloud_audio_peaks`, which keeps its streaming size cap. The
  decoder rejects a stream without valid `OpusHead` and `OpusTags`
  packets, and the format is chosen by content (`OggS` or `RIFF`), not by
  a name the caller supplies.
- The file carries no user metadata: OpusTags holds only the encoder
  name. The upload's custom metadata (session id, duration, language) is
  unchanged from the WAV era.
- The local-file commands `cmd_read_audio_bytes`, `cmd_delete_audio_file`
  and `cmd_get_audio_peaks` accept `.opus` or `.wav` and nothing else,
  after the same canonicalization and folder checks as before.

## Implemented controls

### OAuth and Firebase authentication

- Restored the Google-issued Desktop client credential required by PoPo's existing registration. A value embedded in a distributed desktop executable is extractable and is not treated as a security boundary; PKCE S256, state, and the loopback callback protections provide per-attempt binding.
- Uses system-browser authorization code flow, PKCE S256, independent cryptographic state, random `127.0.0.1` port, exact callback-state validation, bounded reads, connection/overall timeouts, and a concurrency guard.
- Rust validates the exact Google authorization endpoint and required parameters before opening it through the Tauri opener plugin.
- OAuth codes/errors are delivered only to the `main` webview. Callback HTML is static, no-store, framed/script/object denied, and embeds the tracked local Geist Pixel Square font.
- Firebase initializes only with a complete public web configuration. Firestore database ID is configurable for isolated source builds.

### Tauri IPC, events, capabilities, and CSP

- A centralized command-origin gate gives `main` app-command access, permits the Quick Switcher only its three required commands, and denies all custom commands to `pill`/unknown webviews. Unit tests cover this policy.
- Sensitive audio/export/account/OAuth/secret commands retain command-level main-window checks where especially destructive or data-bearing.
- Capabilities are split by webview and no longer grant direct frontend filesystem, notifications, global-shortcut mutation, autostart mutation, path opening/reveal, broad opener, or wildcard asset access.
- Rust routes pill UI events only to `pill`; OAuth/session/snippet/test payloads only to `main`.
- Production/dev CSPs restrict scripts, connections, media/images/fonts, and deny objects, forms, frames, base URI, and framing.

### Secrets and local data

- Gemini AI Studio keys persist only through Windows current-user DPAPI at `%APPDATA%\ai.popo.desktop\gemini-api-key.dpapi` and are excluded from WebView local storage/Firestore/logs. Migration cannot erase a valid protected key during initial hydration.
- The GCP service-account JSON remains external. PoPo stores only its source path/project/language metadata, checks the source remains a regular file before token use, and never deletes the external key file.
- Local audio commands canonicalize both app audio root and requested file, reject junction/path escape, require regular WAV files, and enforce size/bar/format bounds.
- Export no longer accepts an arbitrary frontend path; Rust opens the native save dialog, enforces JSON/TXT, validates the suggested name, and caps content.
- Release logs rotate at 5 MiB with one predecessor. Transcript/prompt text, credential contents, tokens, API keys, and bearer URLs were removed from logging. Account deletion schedules guaranteed next-launch log cleanup.

DPAPI protects against accidental plaintext disclosure and other Windows users; like all current-user stores, it does not defend against malware already executing as the same user. The external service-account key and optional local WAVs share that OS-user threat boundary.

### Cloud data and deletion

- New session writes strip machine-local WAV paths, legacy bearer download URLs, and inline app icons. Cloud audio persists only `audio/{uid}/{sessionId}.wav`; authenticated SDK URLs are resolved on demand. Legacy records remain playback-compatible.
- Individual session deletion removes the constrained local WAV, Firestore record, and cloud WAV even if privacy mode was enabled after the original sync.
- Full deletion queries every known Firestore subcollection directly rather than trusting the 200-row UI cache, recursively deletes owner Storage audio, removes the profile, clears local Rust/browser/DPAPI/GCP metadata, then deletes the Firebase Auth user and uses non-syncing store resets.
- Firestore Rules require authenticated UID ownership, explicit collections, bounded keys/types/string/list sizes, deterministic audio paths, immutable legacy fields, and default deny.
- Storage Rules v2 enforce owner-only read/delete, owner-only non-empty flat WAV writes, strict filename/MIME, 10 MiB maximum, and default deny.

Any future user subcollection must update `firestore.rules`, `apps/desktop/src/lib/cloudDeletion.ts`, privacy inventory, and tests together.

### Dependencies and automation

- Fixed/pruned the audited quick-xml, quinn-proto, undici, protobufjs, websocket-driver, PostCSS, Sharp, gRPC, React Router, Next peer, and native-notification paths.
- `pnpm` does not auto-install Geist's unused Next peer. Geist is pinned to `1.7.2`, and the font copier resolves the pinned workspace dependency before stale virtual-store entries so tracked PoPo fonts do not drift.
- Added PoPo-specific frontend/Windows Rust CI, CodeQL, dependency review, Gitleaks, RustSec, Dependabot, and a reproducible production OSV scan.
- The only accepted OSV result is `GHSA-qwww-vcr4-c8h2` for React Router RSC server actions. PoPo is a static Vite/Tauri BrowserRouter client with no RSC/server action endpoint, and OSV's listed fixed 8.3.0 release is not published. This acceptance must be removed if architecture changes or a compatible fix ships.

## Verification evidence

- `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib`: **20 passed, 0 failed**.
- `cargo fmt ... -- --check`: passed.
- `cargo check --locked --release ...`: passed.
- `pnpm --filter desktop typecheck`: passed.
- `pnpm --filter desktop build`: passed (5,073 modules; only known Node deprecation/chunk-size warnings).
- `pnpm --filter desktop tauri info`: parsed capabilities/CSP successfully.
- `pnpm security:audit:npm`: 98 unique production packages; no applicable known OSV vulnerability.
- `cargo audit`: zero vulnerabilities; remaining warnings are unmaintained target/transitive crates. GTK/glib/memmap warnings are absent from the Windows target graph; `unic-*` remains through Tauri URL-pattern machinery as a maintenance warning.
- Tracked secret-signature scan: no private key, Google API-key, access-token, GitHub-token, AWS-key, or OAuth-secret signature found.
- Firestore Rules compiled in Firebase's official local emulator JAR.
- Storage Rules compiled/linted in Firebase's official rules runtime; recursive-match notices are expected for owner-tree listing/deletion and final default deny.
- `pnpm --filter desktop tauri dev`: Vite and `target/debug/popo.exe` stayed running; hotkeys registered, GCP config restored, Chirp prewarmed, and normal main IPC hydration completed without runtime/blocked-command errors.
- `git diff --check`: passed.
- Independent reviewer: no blocking security finding.

## Residual/manual release risks

1. **Production backend:** repository Rules do nothing until deployed. The owner must deploy to the exact project, configure API restrictions/quotas/budgets/monitoring, and run cross-owner and disposable-account deletion tests.
2. **Desktop App Check:** built-in Firebase web/mobile attestation does not provide a defensible Tauri boundary. A real custom provider needs a backend and meaningful attestation; embedding a static “attestation secret” would be security theater. Until such a system exists, production relies on Auth, Rules, quotas, monitoring, and trusted distribution.
3. **No certificate pinning:** PoPo intentionally uses platform/WebPKI validation for Google-managed endpoints. Static leaf/intermediate pinning would create rotation/outage risk and is not treated as a required control.
4. **Same-user compromise:** same-user malware can inspect process memory, clipboard, optional WAVs, the external service-account key, and invoke DPAPI under that user. Code signing and OS hygiene reduce distribution risk but cannot solve a compromised account.
5. **Distribution trust:** direct Authenticode signing does not guarantee immediate SmartScreen reputation. Microsoft Store is the strongest warning-reduction path; direct files need consistent validated signing, timestamping, Defender review, and published hashes.
6. **Legal/operator identity:** no OSI license or production legal/privacy contact is present. The repository is source-visible, not yet licensed open source, and privacy documentation is a technical baseline pending operator/legal review.
7. **Manual product matrix:** exact release artifacts still require real OAuth, STT, AI Studio, Vertex, sync/audio, interrupted deletion/re-authentication, CSP, pill/switcher, paste, installer/uninstaller, clean-VM, and signed-artifact tests.

## Authoritative follow-up

- Configuration: `docs/OPEN_SOURCE_CONFIGURATION.md`
- Privacy behavior: `PRIVACY.md`
- Vulnerability reporting: `SECURITY.md`
- Release/signing/SmartScreen/malware checklist: `docs/RELEASE_SECURITY_CHECKLIST.md`
