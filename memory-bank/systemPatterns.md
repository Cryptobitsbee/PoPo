# systemPatterns.md — Rust command patterns, windowing, paste mechanic

## High-level architecture

```
┌──────────────────────────────────────────────────────────────┐
│  Rust (src-tauri) — the daemon                               │
│                                                              │
│  cpal audio capture ─┐                                       │
│                      ├─► hand-rolled resample ─► WebSocket ─► Vertex AI Live API
│  global-shortcut ────┤                                     Transcribe Live
│                      │                                       │
│  windows-rs focus ───┤                                       ▼
│  arboard clipboard ──┤                                   transcript
│  enigo paste ────────┘                                       │
│                                                       (optional) Gemini Flash
│  Tauri events ──► React (main window + pill window)          │
└──────────────────────────────────────────────────────────────┘
```

## Process model

- **One Tauri binary**, three webview windows:
  - `pill` — always created at boot, 300×180 transparent host with a much
    smaller visible pill, never focusable.
  - `main` — 1080×680, created hidden and shown from tray/first run.
  - `switcher` — 360×300 transparent Quick Switcher, hidden until invoked.
- System tray icon owns the lifecycle: Open popo / Quit.
- Global hotkey is registered once in `main.rs` via
  `tauri-plugin-global-shortcut`, not re-registered per session.

## The canonical dictation state machine (Rust side)

```
Idle ── hotkey_down ──► Arming
                            │ save foreground HWND, save clipboard
                            ▼
                        Recording ── voice ──► bars emitted every 40ms
                            │
                            │ hotkey_up
                            ▼
                       Finalizing ── join forwarder, send activityEnd,
                                     collect final inputTranscription ──► have transcript?
                                                              │
                                                              ▼
                                       (tier 3 only) Gemini 3.5 Flash-Lite polish
                                                              │
                                                              ▼
                                                          Pasting
                                                              │
                                                              ▼
                                                       Restoring clipboard
                                                              │
                                                              ▼
                                                           Success ─► Idle
```

Any error → emit `pill:state:error`, restore clipboard if we wrote to it,
restore foreground window, log, return to Idle.

## Tauri event protocol (Rust → React)

All pill state lives in Rust. React only listens and renders.

- `pill:state:sleep`       — payload `{}`
- `pill:state:ready`       — payload `{}`
- `pill:state:active`      — payload `{}` (sent once; active is driven by waveform events)

### Security routing invariant (Session 61)

- `pill:*` events go only to `pill`.
- `oauth:callback`, `session:created`, snippet bookkeeping, and `test:*` go
  only to `main`; never broadcast authorization codes or transcripts.
- Cross-webview store-change notifications are the only intentionally shared
  frontend events.
- Capability JSON restricts plugin/core APIs, and `custom_command_allowed()`
  independently gates all registered app commands: `main` may call app
  commands (including the Session 66 recovery commands, which are
  main-only by design); `switcher` may call only mode-binding, prompt,
  hide, and (since Session 66) `cmd_set_pending_forced_mode` for its
  one-shot override;
  `pill` may call only `cmd_open_mic_settings`, which accepts no URL and opens
  the compile-time `ms-settings:privacy-microphone` URI; unknown labels may
  call none.
- Every new custom command or event must update this origin model and tests.


- `pill:state:processing`  — payload `{}`
- `pill:state:success`     — payload `{}`
- `pill:state:error`       — payload `{ code, message, severity?, persistent?, action? }`; `action` is a closed enum, never an arbitrary URL/command
- `pill:waveform`          — payload `{ bars: number[16] }` every ~40ms during Recording

Microphone failures are classified in `audio/mic_error.rs` from concrete CPAL
variants plus known WASAPI HRESULTs. Explicit selected devices fail closed if
missing instead of silently falling back. Runtime stream failures persist in
`CaptureDiagnostics` until release. Do not add an exclusive-mode preflight:
it can fail for healthy shared-mode endpoints and create false busy errors.
Raw backend strings and microphone names must not enter pill payloads/logs.

The React `pillStore` (Zustand) is a thin reducer over these events.

## Command protocol (React → Rust)

Invoked via `@tauri-apps/api/core`'s `invoke()`:

- `cmd_get_settings()` → `Settings`
- `cmd_update_settings(partial)` → `Settings`
- `cmd_list_sessions(limit, cursor)` → `SessionPage`
- `cmd_delete_session(id)` → `()`
- `cmd_copy_session(id)` → `()`
- `cmd_test_paste(text)` → `PasteResult` (used by Test page)
- `cmd_list_modes()` / `cmd_save_mode(mode)` / `cmd_delete_mode(id)`
- `cmd_gcp_test_connection(path)` → `GcpTestResult`
- `cmd_sign_in_google()` / `cmd_sign_out()`
- `cmd_open_main_window()` / `cmd_quit()` (also invoked from tray menu)

No long-running commands block — all STT / paste work is spawned on a Tokio
task and communicates via the pill events above.

## Window management rules (non-negotiable)

- **Pill is never focusable.** Applied at setup via Win32:
  `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW` OR-ed into the ex-style via
  `GetWindowLongPtrW(GWL_EXSTYLE)` / `SetWindowLongPtrW`.
- `set_ignore_cursor_events(true)` in `sleep` state; `false` in ready / active
  / processing / success / error.
- Main window: `decorations: false`, custom 40px drag region on top of both
  sidebar and content (`data-tauri-drag-region`).

## The paste mechanic — canonical ordering

**This ordering is law. Fallback methods must preserve it.**

```
1.  fg_hwnd      = GetForegroundWindow()
2.  prev_clip    = arboard::Clipboard::get_text()      (may be empty/err — fine)
3.  arboard::Clipboard::set_text(final_text)
4.  SetForegroundWindow(fg_hwnd)
5.  sleep(50ms)   ← OS focus handoff
6.  primary:  enigo.key(Control, Press); enigo.key('v', Click); enigo.key(Control, Release)
7.  sleep(100ms)  ← wait for paste to consume clipboard
8.  if paste verified or best-effort: arboard::Clipboard::set_text(prev_clip)
```

Fallback chain when primary fails (detected via heuristic: focus didn't change
back; Edit control accessible and content unchanged; explicit user report):

- (a) `PostMessage(fg_hwnd, WM_PASTE, 0, 0)` — standard Win32 edit controls
- (b) `IUIAutomation` + `TextPattern` / `ValuePattern::SetValue` — WinUI / UWP / Office
- (c) `AttachThreadInput` + `SetFocus` + `SendMessage(WM_PASTE, 0, 0)` — cross-process edge cases

Clipboard restore runs regardless of which method succeeded. See
`docs/PASTE_MECHANICS.md` for method-per-app mapping.

## Zustand store shapes (React side)

```ts
// pillStore.ts
type PillState = 'sleep' | 'ready' | 'active' | 'processing' | 'success' | 'error';
interface PillStore {
  state: PillState;
  bars: number[];                // length 16, 0..1
  error?: { code: string; message: string };
  setState: (s: PillState) => void;
  setBars: (bars: number[]) => void;
  setError: (e: { code: string; message: string }) => void;
}

// settingsStore.ts — mirrors Settings type from shared-types
// historyStore.ts — paginated sessions cache + mutations
```

Pill never transitions itself — only `setState` is called from event
listeners. No timers in the React tree (except the 300ms hold for success,
which is an animation detail inside the single motion.div).

## Error handling philosophy

- Transcription failure → `error` state, log, `Idle` return. Previous clipboard
  restored. No partial paste.
- Paste failure after exhausting fallbacks → `error` state with a clear
  message; clipboard is left containing the transcript so the user can at
  least Ctrl+V manually *if they want*. This is not a "manual paste fallback
  UI" — there is no prompt; it's just the natural side effect of clipboard
  being the last thing we wrote. Previous clipboard is not restored in this
  specific case (logged as known trade-off).

## Threading

- Tokio multi-thread runtime, `#[tokio::main(flavor = "multi_thread")]`.
- `cpal` callback writes PCM into a bounded `tokio::sync::mpsc` channel.
- A chunk-forwarder task resamples to 16 kHz (`audio/pcm.rs`, hand-rolled;
  `rubato` was removed) and pushes through a cloneable `AudioSender`.
- `LiveSession` owns two tasks: a writer that owns the WebSocket sink and
  drains an `mpsc<Outbound>`, and a reader parked on the stream. Only the
  session owner can start or end a turn. `close()` is bounded by
  `CLOSE_TIMEOUT` (750 ms) because it runs on the interactive path.
- Paste task runs on a dedicated blocking task (`tokio::task::spawn_blocking`)
  because enigo + Win32 calls are synchronous.

## Session 58 reliability boundaries

- **Auto-format is a true master gate.** Resolve it before forced/default/app mode selection; mode prompts and mode-specific sounds must not leak through when off.
- **Selected credential files remain authoritative.** Caching parsed key material or OAuth tokens is allowed for performance, but every credential use must first verify the original configured path still exists as a regular file. Never imply that popo copied a key when it only persisted path metadata.
- **One provider seam.** AI Studio and Vertex share request/response logic through `GeminiBackend`; every test, prewarm, keep-warm, and dictation call must resolve the same persisted provider selection.
- **Model upgrades include payload migration.** Moving to Gemini 3.5 required removing deprecated sampling fields and the 2.5-only thinking budget, not only changing the model string.
- **Development builds must never mutate OS autostart.** Otherwise a source-tree debug executable survives installed-app uninstall and launches a console/pill later. Uninstall cleanup must exist both in-app (plugin disable) and in NSIS (Run-value deletion).


## Session 59 reliability boundaries

- A model ID and a cloud location are one compatibility contract. Before
  changing a model, verify its product-specific location table; Gemini 3.5
  Flash-Lite Vertex calls must use `global`, `us`, or `eu`. Normalize stale
  persisted locations both at the IPC boundary and URL builder.
- Do not keep a latency-optimized preview endpoint after Google removes
  feature availability. (Historical: in Session 59 this moved Chirp 3 from
  `asia-south1` to the GA `eu` multi-region with `language_codes=["auto"]`.
  Neither detail applies to the current engine: Gemini 3.5 Transcribe Live
  is `global`-only and auto-detects with `languageCodes: []`. A Session 65
  find-and-replace briefly rewrote this bullet to claim otherwise; corrected
  in Session 66.)
- A disabled master feature must also disable its selector UX. Retaining a
  saved preference is fine, but do not show an active marker or emit selection
  commands while the master switch is off.

## Session 61 security and data-lifecycle boundaries

- Firebase client config and desktop OAuth client IDs are public identifiers,
  never authorization secrets. Source builds use separate projects or no
  Firebase; backend defense is Auth + Rules + quotas/API restrictions.
- OAuth uses a validated Google endpoint, PKCE S256, independent random state,
  random IPv4 loopback port, bounded/time-limited reads, exact callback state,
  and no client secret.
- Gemini AI Studio keys are transient in frontend memory and persist only via
  Windows current-user DPAPI. Initial `null` must never erase the protected key
  before secure hydration completes.
- Audio/export custom IPC never accepts an unconstrained filesystem primitive:
  audio paths canonicalize under app audio storage and native export selects
  the destination itself.
- New Firestore session writes strip `audioStoragePath`, `audioDownloadUrl`,
  and inline app icons. Cloud playback resolves `audioCloudPath` through the
  authenticated SDK.
- Any future Firestore user subcollection must be added simultaneously to
  `firestore.rules`, `cloudDeletion.ts`, privacy inventory, and tests.
- Account deletion performs cloud documents + Storage while authenticated,
  local Rust data/DPAPI/browser data, then Auth deletion and non-syncing store
  resets. Uninstall local-data choice removes bundle AppData and separate logs;
  uninstall alone does not remove cloud data.
- Release logs rotate at 5 MiB with one predecessor and must never include
  transcript/prompt content, tokens, API keys, service-account contents, or
  bearer URLs. Account deletion schedules guaranteed next-start log removal.

## Session 66 boundaries

- **Mode precedence is a rule/exception model.** Forced mode (per-mode
  hotkey or a Quick Switcher pick) → app binding → default → legacy. An
  app binding is a standing rule; a switcher pick is a one-dictation
  exception stored in `pending_forced_mode_id` and consumed with `take()`
  in `on_press`. The switcher must never write `defaultModeId`: a quick
  override must not change tomorrow's behaviour.
- **Cloud bytes go through Rust, never `fetch`.** Firebase Storage sends no
  CORS header. Any Rust command that fetches a frontend-supplied URL is an
  SSRF surface: validate scheme, exact host and path shape, disable
  redirects, set timeouts, and cap the body while streaming.
- **Pill placement follows the dictation target's monitor.**
  `reposition_pill_for_hwnd()` runs in `on_press`'s synchronous phase,
  before the pill leaves `sleep`, and moves it only when its centre is on a
  different monitor's work area (`MONITORINFO.rcWork`). A drag on the
  current monitor is never undone.
- **The pill proximity zone is click-stealing.** Entering it makes the
  whole transparent window interactive. Keep it sized to the visible bar
  (`BOTTOM_ZONE 24`, `TOP_EXTRA 0`, `MARGIN 10`).
- **Pages own their scroll container.** `PageShell` gives every page a
  non-scrolling header and a scrolling body. Do not use `position: sticky`
  for page headings.
- **Floating UI is portalled.** `Tooltip` and `InfoHint` render into
  `document.body` with `position: fixed`; centring lives on a wrapper so
  framer-motion's `transform` cannot overwrite it.
- **Contrast is computed.** Text tokens clear 4.5:1 at the 10–11 px sizes in
  use; `--border-control` (3.09:1) is applied on focus/open, not at rest.
- **Every recording has a journal, and every exit path decides its fate.**
  `RecordingSession.journal` must go through `finish_journal` on every
  return in `on_release` and `on_cancel`: Discard when transcription
  succeeded, the recording was too short/silent, the user cancelled, or
  GCP is not configured; Keep only when a real transcription attempt
  failed. A new early return that forgets the journal leaves a stale
  recovery offer (harmless but wrong), never data loss.
- **Recovery reuses the live path, it does not copy it.** `hotkey/recover.rs`
  is a child module so it can call the private `resolve_effective_prompt`,
  `select_transcribe_mode`, `apply_mode_polish`, `expand_snippets` and
  emit the same `SessionPayload`. Change formatting once, in `hotkey/mod.rs`.
- **Ring readers use absolute positions.** The capture ring holds the last
  3 minutes and then stops growing, so `len()` and an index into it are not
  progress. Any code that reads "new samples since last time" must track a
  position against `CaptureDiagnostics::samples_written` and call
  `capture::new_samples_offset`. Readers that send must claim before
  sending (`take_unsent_samples`), so two senders can never duplicate or
  skip audio. Whole-recording facts (peak level, stored audio) come from
  `peak_post_agc()` and the journal, never from the ring. The Test page is
  the one known reader still on the ring.
- **One Live API turn is at most ~3 minutes; a dictation is up to 2
  hours.** The server ends a turn by itself ~222 s after `activityStart`
  and ignores the rest of its audio, so `gcp/relay.rs` runs one socket and
  one turn per 150–195 s segment, cut at pauses, standby socket opened
  5 s ahead, each segment's audio kept until its text is confirmed.
  Anything that transcribes audio goes through the relay (live) or
  `relay::transcribe_recording` (a recording in hand). Never send faster
  than 3x real time: 10x gets the connection closed. `MAX_DICTATION`
  (2 h, warning 60 s before) bounds the journal, the stored file and the
  transcript, all three sized for it. Measurements: `GEMINI_TRANSCRIBE_LIVE.md`
  §4.5; re-measure with `gcp/probe.rs`.
- **Nothing slow runs between the paste and the pill going back to
  sleep.** `session:created` is emitted without audio; the recording is
  encoded in the background and announced with `session:audio`. The
  session is saved to History even when the paste fails.
- **Stops from a timer use identity, not "whatever is recording".** Any
  stop that is scheduled rather than triggered by the user goes through
  `release_if_current(app, &running)`, which ends the recording only if
  its `running` Arc is the one the timer captured.
- **Stored audio is Ogg Opus, and WAV must stay readable.** New files are
  `{id}.opus` (`audio/ogg`, 16 kHz mono, 24 kb/s, OpusTags vendor only).
  Older `{id}.wav` files are read, played, deleted and uploaded unchanged.
  Pick the decoder by content (`looks_like_ogg` vs RIFF) and the MIME type
  by extension (`lib/audio-format.ts`). Any change to formats updates
  `storage.rules`, `firestore.rules` (`audioCloudPath`), `cloudDeletion.ts`
  and `PRIVACY.md` together.
- **Storage rules: never call string functions on a `{name=**}` wildcard.**
  Under rules v2 it binds a path, and the failed call silently denies the
  request. Validate file names in a single-segment `{fileName}` match.
  Test rules in the emulator before claiming they work; compilation alone
  proved nothing here.
