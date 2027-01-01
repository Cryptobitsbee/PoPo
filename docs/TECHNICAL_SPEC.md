# TECHNICAL_SPEC.md — popo architecture decisions

> Phase 1 deliverable. Output of the Agent Execution Order step `[2]`.
> This document explains *why* each major tech choice was made. The brief
> fixed the stack; this spec traces every decision back to a requirement.
> If a future change contradicts something here, update this file AND the
> brief — or don't make the change.

## 0. Reading order

Treat this spec as the authoritative reference for *how popo is built*.
The [README](../README.md) and the [user guide](USER_GUIDE.md) cover
*what it does*.

## 1. Process model

### Decision: one Tauri v2 binary, two webview windows, tray-backed

- `pill` window — transparent, 340×80, always-on-top, focus-refusing,
  created at app boot, **never destroyed**.
- `main` window — 1080×680 frameless, `visible: false` at boot, shown on
  tray click, hidden (not destroyed) on close button.
- System tray icon is the authoritative lifecycle hook: Open popo / Quit.

### Why

- **Tauri v2 over Electron**: 14MB binary vs 150MB+, ~30MB RAM vs ~200MB+,
  native Rust pipeline for audio and Win32. The brief mandates Tauri; the
  RAM and size targets are non-achievable with CEF.
- **Two windows, not one**: the pill must be transparent + always-on-top +
  non-focusable, which are fundamentally incompatible flags with a full
  1080×680 app surface. Separate webviews are the least-hacky solution.
- **Never destroy the pill**: re-creating a Tauri window costs ≥100ms on
  Windows for HWND + webview init. Our target for hotkey → pill-ready is
  100ms. Destruction is therefore disallowed.
- **Never destroy the main window**: hide/show gives instant reopen from
  tray; users hate "the main window re-loaded my state" every time.

### Alternatives rejected

- **Electron** — mandated against by the brief; doesn't meet size/RAM budget.
- **Flutter desktop** — mandated against; tooling immature on Windows for
  the Win32 integration depth we need (enigo, UIAutomation).
- **Native Win32 (no webview)** — would meet latency/RAM effortlessly but
  drops us below a reasonable dev velocity for the React UI surface area
  (history, modes, stats).
- **Single-window-with-overlay-canvas** — would force the pill to live
  inside a transparent parent that extends over the entire screen. This
  conflicts with the main window's non-overlay nature and makes Win32
  focus management much harder.

## 2. Frontend

### Decision: React 18 + TypeScript, Vite, Tailwind v4, Framer Motion, Zustand

Mandated by the brief. Noteworthy implementation constraints:

- **Framer Motion `layout` prop** is the *only* allowed method for the pill
  morph. No manual CSS transitions. The `layout` prop triggers FLIP
  (First-Last-Invert-Play) which is GPU-accelerated and guarantees
  velocity-matched animations when state changes interrupt each other.
- **Zustand stores** are thin — no middleware, no persistence layer, no
  async side effects. Stores persist to localStorage (or, for History,
  through Rust commands) by hand.
- **Tailwind v4** (config-less, CSS-vars-native) matches the design
  system's CSS-variable vocabulary cleanly. We add no plugins.

### Two entry points (routing)

- `/pill` — `PillPage.tsx`, rendered in the pill webview, listens to
  `pill:state:*` and `pill:waveform` events.
- `/` (and nested `/history`, `/modes`, `/stats`, `/settings`,
  `/account`) — rendered in the main webview.

Tauri's `url` field per window picks the right entry: `"/"` or `"/pill"`.
Vite SPA routing handles the rest via `react-router`.

## 3. Rust core

### Crate responsibilities

```
src-tauri/src/
├── main.rs                  // Builder setup, windows, tray, hotkey, event wiring
├── commands/                // #[tauri::command] fns (stateless shells)
│   ├── audio.rs
│   ├── transcribe.rs
│   ├── paste.rs
│   └── settings.rs
├── audio/
│   ├── capture.rs           // cpal stream → bounded mpsc
│   ├── pcm.rs               // hand-rolled resample to 16k mono + PCM-16 (rubato removed)
│   ├── processor.rs         // waveform buckets
│   ├── recovery.rs          // crash-safe PCM-16 journal of the dictation in progress
│   ├── opus.rs              // Ogg Opus encode (storage) + decode (waveform peaks)
│   └── storage.rs           // Store audio: {id}.opus, 16 kHz mono ~24 kb/s
├── gcp/
│   ├── auth.rs              // gcp-auth service-account token cache
│   ├── transcribe_live.rs   // Live API WebSocket client (replaced client.rs + chirp.rs)
│   ├── gemini.rs            // Flash-Lite polish (AI Studio / Vertex)
│   └── cost.rs              // token-based cost estimate
├── tray/mod.rs
├── hotkey/mod.rs            // plugin wiring + hold/release edge detection
├── focus/windows.rs         // GetForegroundWindow, SetForegroundWindow, paste chain
└── db/local.rs              // rusqlite session table
```

### Decision: Tokio multi-thread runtime with dedicated tasks per concern

- `cpal` input callback is OS-owned and synchronous; we push samples to a
  `tokio::sync::mpsc` ring (bounded, backpressure = drop-oldest).
- A chunk-forwarder task ticks every 100 ms, resamples new samples to
  16 kHz (`audio/pcm.rs`), and queues them through an `AudioSender`.
- `LiveSession` owns a writer task (sole owner of the WebSocket sink) and
  a reader task that parses `serverContent` transcription events. Both are
  plain `spawn`s on the runtime. (Session 65; replaced the gRPC send/recv
  stream pair.)
- Paste + Win32 focus manipulation runs on `spawn_blocking` to avoid
  stalling the runtime during the 150ms-ish paste critical section.

### Why not async-std, smol, or raw threads?

- `tokio-tungstenite`, `reqwest` and Tauri are all Tokio-native. Mixing
  runtimes is painful. (Originally argued for `tonic`, removed in Session 65.)
- Raw `std::thread` is fine for cpal's callback shim, but a bidirectional
  streaming socket demands a futures executor. Tokio covers both needs.

## 4. Audio pipeline

### Decision: cpal default WASAPI shared-mode, resampled to 16kHz mono PCM16

- cpal picks the system default input; exposes channel count and sample rate.
- Resample to 16kHz mono with the hand-rolled resampler in `audio/pcm.rs`.
  (`rubato::SincFixedIn` was the original plan; it was removed after its
  chunk-size requirements caused a runtime panic in Session 15.)
- Send on a 100 ms tick as base64 `realtimeInput.audio` JSON frames,
  split into sub-chunks of at most 25,600 bytes (800 ms at 16 kHz PCM-16)
  so a large first tick of buffered audio doesn't become one oversized
  frame.
- Waveform: decimate to 40ms windows, compute 16-bucket RMS for bar
  heights. Cheaper than FFT; visually indistinguishable for our use case.

### Alternatives rejected

- **Direct WASAPI via `windows::Win32::Media::Audio`** — considered for
  <10ms latency. cpal's shared-mode WASAPI gives ~10–20ms, which is within
  budget. We can drop to direct WASAPI in v0.2+ if needed; the audio
  module is encapsulated so the swap is local.
- **Exclusive-mode WASAPI** — requires the device be free of other apps.
  Dictation while Zoom is open or YouTube is playing is a core use case;
  exclusive-mode breaks that.
- **24kHz or 48kHz to GCP** — the Live API's input audio is natively
  16 kHz PCM-16. It will resample other rates, but higher rates add
  bandwidth and latency without improving accuracy.

## 5. Speech-to-Text

### Decision: Gemini 3.5 Transcribe Live over the Vertex AI Live API (WebSocket)

PoPo transcribes with `gemini-3.5-transcribe-live-preview` on Vertex AI /
Gemini Enterprise Agent Platform, over a `BidiGenerateContent` WebSocket.
This replaced Google Chirp 3 (Speech-to-Text v2 over tonic gRPC). Full
engine reference and migration record: `docs/GEMINI_TRANSCRIBE_LIVE.md`.
The superseded Chirp docs remain as historical context.

### Why we moved off Chirp 3

- **Latency and accuracy.** Google reports roughly 70% faster
  voice-to-final-text versus Chirp 3, with live word error rate at 5.5%
  (2.6% on the batch endpoint).
- **`mode: "SMART"` removes an entire network hop for the default
  case.** Disfluency removal, spoken self-correction resolution,
  punctuation, capitalisation, and list/number/date formatting all happen
  inside the transcription pass. PoPo's stock Auto mode previously paid a
  full Gemini round trip for exactly that work.
- **`custom_vocabulary` works with automatic language detection.**
  Chirp's PhraseSet adaptation required a concrete locale and returned
  NOT_FOUND against `["auto"]`, so the user Dictionary was silently
  dropped whenever Auto-detect was on. That constraint is gone.
- **Native code-switching.** `languageCodes: []` handles mid-utterance
  language changes, which is why the explicit `multiLanguageCodes`
  setting could be deleted.
- **Smaller dependency surface.** `tonic`, `tonic-prost`, `prost`,
  `prost-types`, `googleapis-tonic-google-cloud-speech-v2`, plus
  `hyper`, `hyper-util`, `http`, `tower` and `tokio-stream` were all
  removed in favour of one WebSocket and `serde_json`.
- **Roughly half the cost:** about `$0.009/min` blended against Chirp's
  `$0.016/min`.

### Endpoint, model, and location

```
wss://aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent
Authorization: Bearer {service-account OAuth token}
model: projects/{project}/locations/global/publishers/google/models/gemini-3.5-transcribe-live-preview
```

Two details that are easy to get wrong:

- The Vertex model ID carries a **`-preview` suffix**. The unsuffixed
  `gemini-3.5-transcribe-live` is the AI Studio ID and does not resolve
  here.
- The model is served from **`global` only**, with single- and
  multi-region "coming soon". There is no region setting. Do not reuse
  `gemini::normalize_vertex_location`, which governs Flash-Lite's
  genuine global/us/eu choice.

### Request shape

`setup` carries `inputAudioTranscription` with `languageCodes`,
`customVocabulary` (capped at 1000 terms, best results under ~100), and
`mode`, plus `realtimeInputConfig.automaticActivityDetection.disabled`
for manual VAD. Audio is raw 16-bit PCM at 16 kHz mono little-endian,
base64-encoded in ~100 ms chunks — unchanged from what
`audio/processor.rs` already produced.

### Two constraints that shape the architecture

**`setupComplete` is a hard gate.** Google: sending audio before it
arrives "can cause the session to cancel unexpectedly and may result in
empty transcriptions, particularly on short audio clips." PoPo dictations
are short. `LiveSession::open()` therefore does not return until the gate
clears. This inverts the Session 27 design, which deliberately avoided
awaiting stream open because Chirp blocked ~12s on response headers.

**Setup parameters are immutable once processed.** `mode`,
`languageCodes` and `customVocabulary` all live in `setup`, and all three
vary per dictation, so one socket cannot switch tier mid-life. Sockets
are therefore keyed on a config fingerprint; see
`GEMINI_TRANSCRIBE_LIVE.md` §4.2.

### Session limits

Connection lifetime is ~10 minutes, with a `goAway` warning 60 seconds
before close; PoPo finishes the current turn then reopens. **Session
resumption is deliberately disabled** — it works by server-side caching
audio and text, which is incompatible with PoPo's privacy posture.

As built (Session 66): the server also ends a single turn by itself
about 222 s after it starts (measured; not documented), and closes the
connection if audio arrives faster than ~4x real time. Dictations are
therefore carried by `gcp/relay.rs`: one socket and one turn per
~2.5–3.25 minute segment, cut at pauses, with the next socket opened
ahead of time. A `goAway` makes the relay switch sockets early. A single
dictation is capped at **2 hours** (`MAX_DICTATION` in `hotkey/mod.rs`,
warning a minute before) to bound the journal, the stored recording and
the transcript. Audio is read from the capture ring by absolute
position, so recordings longer than the ring's 3 minutes are sent in
full. Details and measurements: `GEMINI_TRANSCRIBE_LIVE.md` §4.5.

### Auth

Unchanged. The user-selected service-account JSON via `gcp::auth`, scope
`cloud-platform`, which covers `aiplatform.googleapis.com`. Every token
use first verifies the configured path is still a regular file, so
deleting the key fails closed (Session 58). No API key, no new secret.

The service account needs the **Vertex AI API enabled** and
**`roles/aiplatform.user`**. Installs created before this migration
likely hold only `roles/speech.client` and must be updated.

### Alternatives rejected

- **Staying on Chirp 3** — slower, more expensive, larger dependency
  tree, and the Dictionary silently broke under auto-detect.
- **`gemini-3.5-transcribe-preview` (batch)** — no streaming, so the
  transcript could not start before the user released the hotkey.
- **AI Studio instead of Vertex** — would introduce a second credential
  (API key) alongside the service-account JSON users already configure,
  and free-tier AI Studio traffic may be used to improve Google's
  products.
- **On-device Whisper** — still deferred to v1.0 as an optional offline
  fallback.
## 6. Post-processing (AI polish)

### Decision: Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`), REST, master Auto-format switch

- Auto-format is the strict master switch. When off, no mode prompt,
  app binding, mode hotkey, SMART transcription, or Gemini polish applies.
- Provider is selected explicitly in Settings:
  - **AI Studio** uses `x-goog-api-key`.
  - **Vertex AI** reuses the configured GCP service-account OAuth token,
    project ID, and selected Vertex location. Gemini 3.5 Flash-Lite is
    available at `global`, `us`, and `eu`; popo defaults to `global` and
    normalizes legacy single-region settings to `global` to avoid 404s.
- Both providers call the same stable GA model with the generateContent
  request shape; only endpoint and authentication differ.
- Gemini 3.5 Flash-Lite defaults to minimal thinking. Requests omit the
  deprecated `temperature`, `top_p`, and `top_k` sampling fields and the
  2.5-only `thinkingBudget` field.
- Calls have a 12-second wall-clock ceiling and fail open: on timeout or
  provider error, popo pastes the raw VERBATIM transcript.

## 7. Paste mechanic

Summary here; full design in `docs/PASTE_MECHANICS.md`.

### Decision: 4-method chain, enigo first, clipboard always saved+restored

1. `enigo` Ctrl+V (SendInput) — primary, ~90% of apps
2. `PostMessage(WM_PASTE)` — standard Win32 edit controls
3. `IUIAutomation` `ValuePattern::SetValue` — WinUI/UWP/Office
4. `AttachThreadInput` + `SendMessage(WM_PASTE)` — cross-process stragglers

Fallbacks are attempted in order when heuristics suggest the primary failed.
There is **no user-facing "that didn't work, paste manually" dialog**.

### Why this order

- `enigo` Ctrl+V is fast and OS-standard; it's what humans actually do.
- `WM_PASTE` is cheaper than UIAutomation but only works on classic Edit
  controls.
- UIAutomation is the only universally-reliable modern path but is slow
  (COM activation, 50–100ms).
- `AttachThreadInput` is a sharp tool; it's last because its side effects
  (temporary shared input queue) can affect other windows if we mess up.

## 8. Window styles — Win32 specifics

### Decision: OR in `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` on the pill HWND

Applied in the Tauri `setup` hook, before the window is shown:

```rust
#[cfg(target_os = "windows")]
{
    use windows::Win32::UI::WindowsAndMessaging::*;
    let hwnd = pill_window.hwnd()?.0 as isize;
    unsafe {
        let cur = GetWindowLongPtrW(HWND(hwnd as _), GWL_EXSTYLE);
        let new = cur | (WS_EX_NOACTIVATE.0 as isize) | (WS_EX_TOOLWINDOW.0 as isize);
        SetWindowLongPtrW(HWND(hwnd as _), GWL_EXSTYLE, new);
    }
}
```

- `WS_EX_NOACTIVATE` — the pill never steals focus when clicked. Critical;
  this is the whole reason the user's cursor stays in the target app.
- `WS_EX_TOOLWINDOW` — keeps the pill out of Alt-Tab and ensures
  `skipTaskbar` actually sticks in all Windows 11 builds (there's a known
  Tauri v2 regression where `skipTaskbar: true` alone sometimes fails).

We do **not** set `WS_EX_TRANSPARENT` globally; click-through is controlled
dynamically via `window.set_ignore_cursor_events(true|false)` based on
pill state. Sleep → true (click-through so the user can click desktop
below). Ready/Active/Processing → false (so `Escape` can cancel via
a focused-in-pill keybinding... actually, because the pill is never
focusable, Escape is intercepted via global shortcut, so in practice we
could leave `set_ignore_cursor_events(true)` always on. Ship defaults to
dynamic; decide based on Phase 3 testing).

## 9. Foreground window restoration

### Decision: store HWND on hotkey-down; `SetForegroundWindow` after clipboard write; 50ms dwell

- `GetForegroundWindow()` is called the instant the hotkey goes down, before
  the pill even morphs to ready. This is correct because the pill is
  non-focusable; the user's cursor is still in their target app.
- After writing the transcript to the clipboard, we call
  `SetForegroundWindow(stored_hwnd)` and sleep 50ms.
- Rationale for 50ms: Windows 10/11 have a foreground-lock timeout that
  suppresses `SetForegroundWindow` from apps without user attention. 50ms
  gives the OS enough slack to confirm activation. If this proves flaky,
  we'll run `SystemParametersInfo(SPI_SETFOREGROUNDLOCKTIMEOUT, 0)` at
  app start, which most utility apps do.
- If `SetForegroundWindow` returns false, we retry once with
  `AttachThreadInput`.

## 10. Persistence

> **Superseded (offline-only PoPo).** PoPo has no sign-in, Firebase or cloud sync. History is one JSON file per session in `local-sessions\` (`commands/sessions.rs`); settings, modes, snippets and the dictionary are in the webview's localStorage. The original decision is kept below for history.

### Decision: SQLite local primary, Firestore cloud mirror best-effort

- **SQLite** via `rusqlite`, bundled (`features = ["bundled"]` so we don't
  depend on a system SQLite dll). Schema:

  ```sql
  CREATE TABLE sessions (
      id TEXT PRIMARY KEY,               -- uuid
      created_at INTEGER NOT NULL,       -- unix ms
      duration_ms INTEGER NOT NULL,
      word_count INTEGER NOT NULL,
      language TEXT NOT NULL,
      mode_id TEXT,
      raw_transcript TEXT NOT NULL,
      formatted_transcript TEXT,
      audio_storage_path TEXT,
      gcp_cost_estimate REAL,
      synced INTEGER NOT NULL DEFAULT 0  -- 0 = local-only, 1 = in Firestore
  );
  CREATE INDEX idx_sessions_created ON sessions(created_at DESC);

  CREATE TABLE modes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      system_prompt TEXT NOT NULL,
      language TEXT,
      output_format TEXT NOT NULL,       -- 'paragraph' | 'bullets' | 'raw'
      is_default INTEGER NOT NULL DEFAULT 0,
      usage_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      synced INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL                -- json-encoded
  );
  ```

- **Firestore** is a mirror. Writes go local-first, then a background task
  uploads `synced = 0` rows. On conflict (same id already in Firestore
  with a newer updated_at), Firestore wins and we overwrite locally.
- **Privacy Mode** off by default. When on, the Firestore sync task is
  skipped for `sessions`. `settings` and `modes` still sync so the user's
  configuration travels with their account — but their transcripts do not.

### Why not Firestore-only?

- The pill must work offline (no internet on a train, hotel wifi, etc.).
  Wait, the pill *can't* actually work offline — transcription is cloud
  (Gemini 3.5 Transcribe Live; Chirp 3 before Session 65).
  But after a session, paste must not block on a network write; local-first
  guarantees that.
- SQLite gives us a fast history page without waiting on Firestore
  round-trips or pagination cursors.
- If the user signs out or never signs in, local-only still works fully.

## 11. Authentication

> **Superseded (offline-only PoPo).** PoPo has no sign-in, Firebase or cloud sync. The only credentials are the user's Google Cloud service-account key and optional AI Studio key. The original decision is kept below for history.

### Decision: Firebase Auth (Google OAuth) from the React main-window webview only

- Main-window webview imports the Firebase JS SDK.
- After sign-in, the React side obtains an ID token (`user.getIdToken()`)
  and passes it to Rust via `cmd_firebase_token(token)` for Firestore REST
  writes.
- Rust does **not** depend on firebase-rs or similar. We do plain HTTPS
  POSTs to `firestore.googleapis.com` with `Authorization: Bearer <id-token>`.

### Why

- Firebase JS SDK is hefty (~200kB gzipped) but only loaded in the main
  window (which is already the heavier UI surface); the pill webview
  stays minimal.
- A pure-Rust Firebase Auth implementation isn't stable/maintained enough
  in late 2025 to rely on.
- Passing tokens in works; it's the pattern Google's own sample apps use
  for similar hybrid architectures.

## 12. Tray

### Decision: `tauri-plugin-tray-icon` with minimal menu

- Icon: popo waveform glyph (monochrome, adapts to light/dark system tray)
- Menu: `Open popo` (→ `cmd_open_main_window`), `Quit` (→ `cmd_quit`)
- Single left-click: `Open popo`
- Double-click: also `Open popo` (for users who double-click reflexively)

No submenus, no "Start dictation" menu item (that would imply a visible
recording UI, contradicting the pill-is-ambient principle).

## 13. Build / packaging

### Decision: Tauri bundler, NSIS + MSI, WebView2 downloadBootstrapper

- Installer size target ≤12MB (brief Section 9).
- WebView2 Evergreen: `"webviewInstallMode": "downloadBootstrapper"` in
  `tauri.conf.json`. The installer pulls WebView2 on first install if the
  machine doesn't have it (effectively every modern Windows install does).
- No offline installer variant in v0.1; add in v1.0 if customers need it.

## 14. Telemetry & errors

### Decision: none in v0.1 beyond local log file

- Local log: `%APPDATA%\popo\logs\popo.log`, rotated at 5MB, keep 3 files.
- `tracing` + `tracing-subscriber` with `tracing-appender`.
- No Sentry, no PostHog, no analytics service in v0.1. We do not collect
  audio, transcripts, device identifiers, or any user data. Speech audio, and
  text when formatting or editing is used, go only to the user's own Google
  Cloud project or AI Studio key.
- Settings offers an "Export logs" button (v0.3+) that zips the log file
  for email bug reports.

## 15. Security stance

- The GCP service-account JSON is the most sensitive input. It remains at the
  user-selected path and is never copied into popo storage. Only path/project/
  language metadata is stored in `%APPDATA%\ai.popo.desktop\gcp.json`.
  Deleting or moving the source file makes token access fail closed.
- Clipboard restore runs in all success paths and in all error paths where
  we wrote to the clipboard except one (paste exhausted all methods — see
  systemPatterns.md).
- No IPC commands accept raw Win32 HWNDs from the frontend. All HWND
  manipulation happens in Rust, which stores the foreground HWND itself.
- All external URLs are HTTPS-only. TLS pins are not implemented; Tauri's
  default CA store is acceptable.

## 16. Performance budget (derived from brief §9)

| Stage                                         | Target  | Max     | Instrumentation              |
| --------------------------------------------- | ------- | ------- | ---------------------------- |
| Hotkey down → `pill:state:ready` emitted      | 50ms    | 100ms   | `tracing` span               |
| Hotkey down → cpal first callback             | 100ms   | 200ms   | `tracing` span               |
| Speech end → gRPC final transcript            | 400ms   | 800ms   | gRPC recv timestamp          |
| (opt) Gemini Flash polish                     | 400ms   | 800ms   | HTTP latency                 |
| `SetForegroundWindow` + dwell + Ctrl+V + dwell | 200ms   | 300ms   | paste module span            |
| Total speech-end → paste                      | 700ms   | 1200ms  | aggregate                    |
| App cold start → tray ready                   | 500ms   | 800ms   | main.rs init                 |
| RAM idle (Rust + pill webview + main hidden)  | 40MB    | 50MB    | Task Manager                 |
| RAM recording                                 | 100MB   | 150MB   | Task Manager                 |
| Installer size                                | 10MB    | 12MB    | bundler output               |

Tracing spans for each of these are wired early, so we can validate in
Phase 3 before declaring MVP shippable.

## 17. Deferred decisions (intentionally out of Phase 1 scope)

- Context-aware mode selection via UIAutomation (v0.3).
- Quick mode switcher pill (v0.2).
- Offline Whisper via ONNX runtime (v1.0).
- Multi-monitor pill positioning (v0.3). Phase 1: single-monitor, primary.
- Auto-update via Tauri updater (v1.0).
- Code signing (v1.0).

## 18. One-page mental model

> popo is a Rust daemon that wraps a Tokio runtime around: a WASAPI input,
> a Vertex AI Live API WebSocket client for Gemini 3.5 Transcribe Live, a
> Win32 focus+paste orchestrator, and local persistence. It exposes Tauri
> webviews — a transparent pill for
> the live state and a hidden frameless app for configuration. The pill
> renders one morphing `motion.div`; the app renders a frameless shell
> with a 64px sidebar. Every interaction originates from a global hotkey
> and terminates in `enigo.key(V)` inside the user's target app.
