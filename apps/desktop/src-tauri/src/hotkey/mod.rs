// hotkey — global shortcut handler + dictation state machine.
//
// Per brief §5 Core Dictation Flow:
//
//   User HOLDS Ctrl+Shift+Space
//     1. GetForegroundWindow → store target_hwnd
//     2. Read clipboard → store previous_clipboard
//     3. emit pill:state:ready → pill morphs sleep → ready
//     4. Start cpal audio stream
//     5. Every 40ms emit pill:waveform with 16 bars
//
//   User RELEASES
//     6. Drop cpal stream (audio stops)
//     7. emit pill:state:processing
//     8. GCP transcribe (Phase 2 [6] = 800ms fake stub)
//     9. Write transcript to clipboard (arboard)
//    10. [Phase 2 [7] will restore foreground + Ctrl+V here]
//    11. emit pill:state:success
//    12. After ~400ms emit pill:state:sleep
//
// Phase 2 [6] scope: everything above EXCEPT step 10 (the actual paste).
// Transcript sits on the clipboard; user can Ctrl+V themselves. The full
// paste orchestrator lands in Phase 2 [7].

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutEvent, ShortcutState};

pub mod recover;

use crate::audio::capture::SafeStream;
use crate::audio::mic_error::{MicCaptureError, MicErrorKind};
use crate::audio::{self, processor};
use crate::focus;
use crate::gcp::{self, auth::Authenticator, GcpConfig};

// ── Hotkey definition ────────────────────────────────────────

/// The default push-to-talk hotkey. Brief §5: Ctrl+Shift+Space.
/// Used as the seed for PopoState.current_hotkey at boot; the frontend
/// may override it later via `cmd_set_hotkey` after reading the user's
/// saved preference.
///
/// `Shortcut::new` isn't a const fn, so this is a function rather than
/// a const. Call sites: `lib.rs` setup hook (once, at boot); helper
/// for initializing PopoState::default().
pub fn default_hotkey() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space)
}

/// Canonical string representation of the default hotkey. Kept in
/// lockstep with `default_hotkey()` above.
pub const DEFAULT_HOTKEY_STR: &str = "Ctrl+Shift+Space";

/// True if the given `Shortcut` matches whatever is currently
/// configured as the push-to-talk hotkey in PopoState.
fn is_popo_hotkey(s: &Shortcut, state: &PopoState) -> bool {
    match state.current_hotkey.lock() {
        Ok(current) => *current == *s,
        Err(_) => false,
    }
}

/// Classifier for every hotkey event the global-shortcut plugin
/// reports. Exists so `on_event` can dispatch to the right handler
/// based on WHICH hotkey fired — the primary Ctrl+Shift+Space, one of
/// the per-mode dedicated hotkeys, the ESC-cancel shortcut (only
/// registered during an active recording), or something unrelated.
#[derive(Debug, Clone)]
pub enum HotkeyKind {
    /// Not one of popo's hotkeys — pass through.
    None,
    /// The main push-to-talk shortcut.
    Primary,
    /// A per-mode shortcut. The recording should force the named
    /// mode's prompt regardless of which app is in focus.
    Mode(String),
    /// ESC while recording — cancel + discard + back to sleep.
    Cancel,
    /// Ctrl+Shift+M — open the Quick Mode Switcher window. Doesn't
    /// start a recording; just shows the switcher UI.
    OpenSwitcher,
}

/// Escape key, used for cancel-during-recording. Only registered on
/// the global-shortcut manager WHILE a recording is active; cleaned
/// up on release / cancel. Using a function (not a const) because
/// `Shortcut::new` isn't const.
fn cancel_hotkey() -> Shortcut {
    Shortcut::new(None, Code::Escape)
}

/// Check whether `s` is the cancel shortcut.
fn is_cancel_hotkey(s: &Shortcut) -> bool {
    *s == cancel_hotkey()
}

/// Quick-switcher open shortcut — `Ctrl+Shift+M`. Fixed at boot; a
/// future settings field could make this configurable. Registered
/// persistently in `lib.rs` setup hook (not transient like ESC).
pub fn switcher_hotkey() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyM)
}

/// Check whether `s` is the quick-switcher shortcut.
fn is_switcher_hotkey(s: &Shortcut) -> bool {
    *s == switcher_hotkey()
}

/// Look up `s` in the per-mode hotkey table. Returns the mode id
/// that the shortcut belongs to, or `None` if no mode claims it.
fn lookup_mode_hotkey(s: &Shortcut, state: &PopoState) -> Option<String> {
    let guard = state.mode_hotkeys.lock().ok()?;
    for (shortcut, mode_id) in guard.iter() {
        if *shortcut == *s {
            return Some(mode_id.clone());
        }
    }
    None
}

/// Classify an incoming shortcut event.
fn classify_hotkey(s: &Shortcut, state: &PopoState) -> HotkeyKind {
    if is_popo_hotkey(s, state) {
        return HotkeyKind::Primary;
    }
    if is_switcher_hotkey(s) {
        return HotkeyKind::OpenSwitcher;
    }
    if is_cancel_hotkey(s) {
        // ESC is only meaningful WHILE recording — suppress it at all
        // other times so we don't swallow the user's ESC keystroke.
        // The global-shortcut manager only has ESC registered during
        // active recording (see `register_cancel_hotkey`); if we got
        // an event, a session is (probably) active.
        let has_session = state.recording.lock().map(|g| g.is_some()).unwrap_or(false);
        return if has_session {
            HotkeyKind::Cancel
        } else {
            HotkeyKind::None
        };
    }
    if let Some(mode_id) = lookup_mode_hotkey(s, state) {
        return HotkeyKind::Mode(mode_id);
    }
    HotkeyKind::None
}

// ── Shared state held in Tauri managed state ────────────────────

/// popo's global runtime state. Held in `tauri::State<PopoState>` so
/// commands + hotkey handlers can access it.
pub struct PopoState {
    /// Active recording, if any. `None` means idle.
    pub recording: Mutex<Option<RecordingSession>>,
    /// Cached GCP configuration + authenticator. `None` until the user
    /// runs the setup wizard (or Rust restores it on boot from disk).
    /// When `None`, on_release falls back to gcp::fake_transcribe so
    /// the app still demos without credentials.
    pub gcp: Mutex<Option<(GcpConfig, Authenticator)>>,
    /// The currently-registered push-to-talk hotkey. Mutated by
    /// `cmd_set_hotkey` after it successfully swaps registrations.
    /// Initial value is `default_hotkey()`.
    pub current_hotkey: Mutex<Shortcut>,
    /// Canonical string representation of `current_hotkey`, kept in
    /// sync by `cmd_set_hotkey`. Exposed by `cmd_get_current_hotkey`
    /// so the frontend can sanity-check what's actually bound.
    pub current_hotkey_str: Mutex<String>,
    /// User's chosen input device name, or `None` for system default.
    /// Set by `cmd_set_mic`. Read by `on_press` when opening the cpal
    /// stream for the next recording.
    pub selected_mic_id: Mutex<Option<String>>,
    /// Recording mode: `"push-to-talk"` (default) or `"toggle"`.
    /// Push-to-talk starts on press and ends on release.
    /// Toggle starts on first press and ends on the next press;
    /// the hotkey release is ignored.
    pub recording_mode: Mutex<RecordingMode>,
    /// If true (default), paste.rs restores the user's previous
    /// clipboard after pasting the transcript. If false, the
    /// transcript stays on the clipboard.
    pub restore_clipboard: Mutex<bool>,
    /// Selected text plus the hotkey edits the selection by voice.
    pub voice_edit: Mutex<bool>,
    /// Silence-auto-stop threshold in seconds. Only honored in Toggle
    /// mode. 0 disables auto-stop.
    pub silence_detection_seconds: Mutex<u32>,
    /// If true, Rust writes raw PCM to disk after each session.
    /// See audio::storage for the write path.
    pub store_audio: Mutex<bool>,
    /// If true, Rust emits `pill:sound:*` events the pill window plays
    /// via Web Audio API tones. Mutes everything when false.
    pub sound_effects: Mutex<bool>,

    // ── Phase D: Gemini Flash post-processing ────────────────────
    /// If true, run transcripts through Gemini Flash using
    /// `auto_format_prompt` before pasting. Guarded by the frontend's
    /// `settings.autoFormat` toggle + a resolved default mode prompt.
    pub auto_format_enabled: Mutex<bool>,
    /// The system prompt to feed Gemini. Resolved from
    /// `modes[defaultModeId].systemPrompt` by the frontend.
    pub auto_format_prompt: Mutex<String>,

    // ── Snippets + Dictionary ──────────────────────────────
    /// User-defined text expansion shortcuts. Pushed from the
    /// frontend via `cmd_set_snippets` whenever the user adds /
    /// edits / deletes a snippet. Consumed by `on_release` AFTER
    /// the transcript arrives and BEFORE the paste, to substitute
    /// trigger words with their stored values.
    pub snippets: Mutex<Vec<SnippetEntry>>,

    /// Phrase hints biased into `customVocabulary`. Pushed from the
    /// frontend via `cmd_set_dictionary`. Consumed by `on_press` when
    /// building the Live API setup message. Unlike the old PhraseSet
    /// adaptation, this applies even with automatic language detection.
    pub dictionary: Mutex<Vec<String>>,

    // ── Per-mode app bindings + per-app paste overrides ─────────
    /// All modes + their per-app bindings. Pushed from the frontend
    /// via `cmd_set_mode_bindings` whenever modesStore changes. Used
    /// by `on_press` to pick the active mode prompt based
    /// on the foreground app:
    ///   1. First binding whose `apps` list contains the foreground
    ///      app's friendly name (case-insensitive) wins.
    ///   2. Fall back to whichever binding has `is_default = true`.
    ///   3. Fall back to `auto_format_prompt` (backward-compat path).
    ///
    /// Empty list = frontend hasn't pushed yet → `auto_format_prompt`
    /// is used exactly as before Session 32.
    pub mode_bindings: Mutex<Vec<ModeBinding>>,

    /// Per-app paste keystroke overrides. Pushed from the frontend
    /// via `cmd_set_paste_overrides` whenever Settings → Paste →
    /// Per-app shortcuts changes. Consumed by `focus::paste::execute`
    /// which matches the target app's friendly name against this
    /// list (case-insensitive, first-match-wins) and sends the
    /// configured keystroke instead of the default Ctrl+V.
    pub paste_overrides: Mutex<Vec<PasteOverride>>,

    // ── Per-mode dedicated hotkeys ────────────────────────────
    /// Dedicated shortcuts registered for individual modes. When a
    /// user configures a mode with a `hotkey` (e.g. Code →
    /// Ctrl+Shift+C), pressing it opens a recording that forces
    /// THIS mode's prompt regardless of what app is in focus.
    ///
    /// Maintained via `cmd_set_mode_bindings`: on every bindings
    /// refresh, Rust unregisters old per-mode shortcuts and
    /// registers the new ones. Entries are `(shortcut, mode_id)`;
    /// the ID is looked up against `mode_bindings` at press time to
    /// resolve the prompt + sound preset.
    pub mode_hotkeys: Mutex<Vec<(Shortcut, String)>>,

    // ── Quick Mode Switcher state ──────────────────────────
    /// Mode id the user picked in the Quick Switcher, waiting to be
    /// consumed by the very next recording. Set by
    /// `cmd_set_pending_forced_mode`; consumed + cleared in `on_press`
    /// as if a per-mode hotkey had been used.
    ///
    /// Intentionally no auto-expiry — if the user picks a mode but
    /// never dictates, the choice just waits. Re-opening the switcher
    /// and picking a different mode overwrites it. ESC in the switcher
    /// clears it via `cmd_clear_pending_forced_mode`.
    pub pending_forced_mode_id: Mutex<Option<String>>,
    /// When the pending pick was made (Unix ms), so an Auto-format change
    /// the frontend sends later, but made earlier, does not clear it
    /// (`cmd_set_auto_format`).
    pub pending_forced_mode_at_ms: Mutex<u64>,
    /// The HWND that was foreground at the moment the Quick Switcher
    /// opened. Restored when the switcher closes so focus returns to
    /// wherever the user was typing before. Mirrors the
    /// foreground-save pattern of the dictation flow itself.
    pub switcher_caller_hwnd: Mutex<Option<isize>>,

    // ── Gemini polish (Session 34, simplified Session 35) ──────
    // Session 35 merged smart_cleanup into auto_format_enabled —
    // one master toggle for AI formatting.
    /// Google AI Studio API key for the Gemini Flash-Lite call.
    /// `None` when the user hasn't configured it. With
    /// `auto_format_enabled=true` AND a non-empty key, polish runs;
    /// otherwise we skip polish (the transcript passes through, with
    /// its own custom_prompt biasing if auto_format is on).
    pub gemini_api_key: Mutex<Option<String>>,
    /// Which Gemini provider to use: "vertex" (default) or "aistudio".
    /// Vertex is the default because it reuses the service-account key
    /// that transcription already needs, so it works without a second
    /// credential. Chosen in Settings; never auto-detected on the hot path.
    pub gemini_provider: Mutex<String>,
    /// Vertex AI location (`global`, `us`, or `eu`). Only consulted when
    /// `gemini_provider == "vertex"`. Vertex reuses the GCP service
    /// account already in `gcp` for its access token + project id.
    pub vertex_location: Mutex<String>,

    /// Pill notices already shown (`FormatNotice::key`, polish failures).
    /// Each shows once, then again only after the settings it is about
    /// change (`forget_shown_notices`), so a standing rule such as "Zed
    /// uses Code" does not raise the same note on every dictation.
    pub shown_notices: Mutex<std::collections::HashSet<String>>,
}

/// Rust-side representation of a Snippet. Mirrors
/// `packages/shared-types/src/index.ts::Snippet` minus the fields
/// the matcher doesn't need (createdAt / updatedAt / usageCount /
/// label). Serde renames are camelCase so JSON round-trips cleanly.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetEntry {
    #[serde(default)]
    pub id: String,
    pub trigger: String,
    pub value: String,
}

/// Rust-side representation of a Mode + its app binding list. Pushed
/// as a whole-list replace via `cmd_set_mode_bindings`. Only the
/// fields Rust needs at press time are included — `usageCount`,
/// `createdAt`, `outputFormat`, etc. are frontend-only.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModeBinding {
    #[serde(default)]
    pub id: String,
    /// Display name — only used in tracing output so the log tells
    /// us WHICH mode matched a given app.
    #[serde(default)]
    pub name: String,
    pub system_prompt: String,
    /// App friendly names (e.g. "VS Code", "Cursor"). First-match-wins
    /// with case-insensitive compare against the foreground app's
    /// `pretty_app_name` at press time.
    #[serde(default)]
    pub apps: Vec<String>,
    /// True when this is the user's default mode (the fallback when
    /// no app-specific binding matches).
    #[serde(default)]
    pub is_default: bool,
    /// Optional dedicated hotkey string (e.g. "Ctrl+Shift+C"). Empty
    /// / missing when the mode has no dedicated shortcut. Parsed by
    /// `commands::settings::parse_shortcut`; invalid strings are
    /// logged + dropped (the mode still works via app/default path).
    #[serde(default)]
    pub hotkey: String,
    /// Audio preset name for the pill's start/paste tones when this
    /// mode is active ("default" / "soft" / "chime" / "bell" /
    /// "none"). Empty / missing => "default". Shipped inside the
    /// `pill:sound` event payload; the frontend's usePillSound
    /// picks the matching glide.
    #[serde(default)]
    pub sound_preset: String,
    /// Spoken-language hint while this mode applies. Empty uses the
    /// Settings language, "auto" forces auto-detect, anything else is
    /// the BCP-47 code sent as `languageCodes`. See `resolve_language`.
    #[serde(default)]
    pub language: String,
}

/// Rust-side representation of a per-app paste override. Pushed via
/// `cmd_set_paste_overrides` whenever Settings changes. Consumed by
/// `focus::paste::execute`.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOverride {
    /// Friendly name of the app this override applies to
    /// (e.g. "VS Code"). Matched case-insensitively against the
    /// foreground app's `pretty_app_name`.
    pub app_name: String,
    /// Keystroke to send (e.g. "Ctrl+Shift+V"). Parsed lazily in
    /// `focus::paste` via `parse_paste_keystroke`.
    pub keystroke: String,
}

/// Serializable recording mode matching the frontend Settings type.
/// Parsed from strings by `RecordingMode::from_str`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordingMode {
    PushToTalk,
    Toggle,
}

impl RecordingMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "push-to-talk" | "push_to_talk" | "pushToTalk" => Some(Self::PushToTalk),
            "toggle" => Some(Self::Toggle),
            _ => None,
        }
    }
}

impl Default for PopoState {
    fn default() -> Self {
        Self {
            recording: Mutex::new(None),
            gcp: Mutex::new(None),
            current_hotkey: Mutex::new(default_hotkey()),
            current_hotkey_str: Mutex::new(DEFAULT_HOTKEY_STR.to_string()),
            selected_mic_id: Mutex::new(None),
            recording_mode: Mutex::new(RecordingMode::PushToTalk),
            restore_clipboard: Mutex::new(false),
            voice_edit: Mutex::new(true),
            silence_detection_seconds: Mutex::new(3),
            store_audio: Mutex::new(false),
            sound_effects: Mutex::new(true),
            // Phase C defaults.
            // Phase D defaults. auto_format_enabled stays false until
            // the frontend pushes Settings → Auto-format toggle.
            auto_format_enabled: Mutex::new(false),
            auto_format_prompt: Mutex::new(String::new()),
            snippets: Mutex::new(Vec::new()),
            dictionary: Mutex::new(Vec::new()),
            mode_bindings: Mutex::new(Vec::new()),
            paste_overrides: Mutex::new(Vec::new()),
            mode_hotkeys: Mutex::new(Vec::new()),
            pending_forced_mode_id: Mutex::new(None),
            pending_forced_mode_at_ms: Mutex::new(0),
            switcher_caller_hwnd: Mutex::new(None),
            gemini_api_key: Mutex::new(None),
            gemini_provider: Mutex::new("vertex".to_string()),
            vertex_location: Mutex::new("global".to_string()),
            shown_notices: Mutex::new(std::collections::HashSet::new()),
        }
    }
}

/// One in-flight dictation session. Created on hotkey-down, consumed
/// on hotkey-up.
pub struct RecordingSession {
    /// Keeps the cpal stream alive. Dropping stops audio capture.
    #[allow(dead_code)]
    stream: SafeStream,
    /// Shared ring buffer the audio callback writes into.
    samples: Arc<Mutex<VecDeque<f32>>>,
    sample_rate: u32,
    /// Live diagnostic counters from the audio capture stream. Read
    /// in `on_release` to distinguish runtime disconnects, a stream
    /// with no callbacks, and audio that was delivered but too quiet.
    capture_diag: Arc<crate::audio::capture::CaptureDiagnostics>,
    /// Unix timestamp (ms) when this recording session started.
    /// Used to compute durationMs in the session:created event.
    started_at_ms: u64,
    /// Flipped to `false` on release to stop the waveform-emitter task.
    running: Arc<AtomicBool>,
    /// HWND captured at hotkey-down.
    foreground_hwnd: Option<isize>,
    /// Clipboard text captured at hotkey-down.
    prev_clipboard: Option<String>,
    /// Display-friendly name of the foreground app (e.g. "Chrome",
    /// "VS Code"). Resolved from the process's .exe path at press time.
    /// None when the lookup failed — rare, falls back to "Unknown".
    app_name: Option<String>,
    /// Base64-encoded PNG of the foreground app's icon. Emitted to
    /// the pill webview on press AND stored here so the `session:created`
    /// event at release time can ship it to History — useful for
    /// filtering / grouping sessions by app, and for an at-a-glance
    /// icon bubble on each SessionRow.
    app_icon_b64: Option<String>,
    /// The dictation's transcription relay (`gcp::relay`): a chain of
    /// Live API sockets, one per ~3-minute segment, so a dictation can
    /// run past the server's ~3:42 turn limit. `Some` once the first
    /// socket cleared `setupComplete` after the press. `None` means it
    /// never opened, which is a hard failure: there is no batch fallback.
    relay: Option<gcp::relay::Relay>,
    /// JoinHandle for the chunk-forwarder task that pumps audio into the
    /// relay every ~100ms during recording. Aborted/joined on release.
    chunk_forwarder: Option<tokio::task::JoinHandle<()>>,
    /// How many samples have been forwarded to streaming so far.
    /// Used by the chunk-forwarder to only send NEW samples each tick.
    sent_count: Arc<std::sync::atomic::AtomicUsize>,
    /// How this dictation formats its transcript, decided once at press
    /// time (`plan_format`). Release uses the same plan, so changing a
    /// setting mid-dictation cannot give a VERBATIM transcript without
    /// the Gemini pass that was meant to follow it.
    format_plan: FormatPlan,
    /// The mode id that actually won resolution at press time. Stored
    /// so the paste-success chime on release can look up the matched
    /// mode's `sound_preset` without re-running the resolver.
    matched_mode_id: Option<String>,
    /// The language hinted at press time ("" = auto-detect), saved on the
    /// session as what this dictation was transcribed with.
    language: String,
    /// Crash-safe on-disk copy of this recording (ROADMAP #5). `None`
    /// when GCP is not configured (there is nothing to retry against)
    /// or the journal could not start. Every exit path of `on_release`
    /// and `on_cancel` must hand it to `finish_journal`.
    journal: Option<audio::recovery::JournalHandle>,
}

// ── Event payloads ──────────────────────────────────────────────────

/// Serializable payload emitted as the `session:created` Tauri event
/// after a successful dictation + paste. The frontend (main window)
/// receives this and keeps the session on this PC (commands/sessions.rs).
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SessionPayload {
    id: String,
    created_at: u64,  // unix ms
    duration_ms: u64, // recording duration
    word_count: usize,
    language: String,
    raw_transcript: String,
    gcp_cost_estimate: f64, // rough USD estimate based on duration
    /// Absolute path of the stored WAV (Settings → Privacy → Store audio).
    /// `None` when the feature is disabled. Serialized as camelCase on
    /// the wire via the struct-level `rename_all` attribute so the JS
    /// side sees `audioStoragePath`.
    #[serde(skip_serializing_if = "Option::is_none")]
    audio_storage_path: Option<String>,
    /// Display-friendly name of the app that received the paste.
    /// History uses this for the primary chip label (replaces the
    /// old locale-code chip) and the App filter dropdown.
    #[serde(skip_serializing_if = "Option::is_none")]
    app_name: Option<String>,
    /// Base64-encoded PNG of the target app's icon. The history row
    /// renders it as a small circle; the App filter dropdown dedupes
    /// by name and reuses whichever icon we last saw for that name.
    #[serde(skip_serializing_if = "Option::is_none")]
    app_icon: Option<String>,
    /// One entry per snippet expansion that fired during this session.
    /// Used by History's SessionRow to label + highlight expanded
    /// text in place. Omitted when the list is empty so older
    /// sessions without expansions stay visually unchanged.
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    expanded_snippets: Vec<ExpansionInstance>,
}

/// One snippet expansion recorded during a session — shipped to the
/// frontend as part of the `session:created` payload. Mirrors
/// `packages/shared-types/src/index.ts::SnippetExpansion`.
///
/// `start_char` + `end_char` are CHARACTER indices into the final
/// transcript (the string that was actually pasted). Frontend uses
/// them to mark up the expanded segments in the History row.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExpansionInstance {
    pub snippet_id: String,
    pub trigger: String,
    pub value: String,
    pub start_char: usize,
    pub end_char: usize,
}

/// Matches `PillWaveformPayload` in @popo/shared-types.
#[derive(Serialize, Clone)]
struct WaveformPayload {
    bars: [f32; processor::BARS],
}

// ── Public entry point ──────────────────────────────────────────────

/// Handler wired into `tauri_plugin_global_shortcut::Builder::with_handler`.
/// Called by the plugin on every hotkey event (press + release).
///
/// Offloads real work onto tauri's async runtime so the handler returns
/// immediately — any hiccup (slow clipboard, slow device) won't block
/// the OS's hotkey dispatcher.
pub fn on_event(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    let state = app.state::<PopoState>();
    let kind = classify_hotkey(shortcut, state.inner());
    if matches!(kind, HotkeyKind::None) {
        return;
    }
    let app = app.clone();
    let shortcut_state = event.state();
    tauri::async_runtime::spawn(async move {
        // Cancel is special: ESC press aborts the current recording
        // regardless of push-to-talk / toggle mode. Release of ESC
        // is ignored.
        if matches!(kind, HotkeyKind::Cancel) {
            if matches!(shortcut_state, ShortcutState::Pressed) {
                if let Err(e) = on_cancel(&app).await {
                    tracing::error!("on_cancel failed: {e:?}");
                }
            }
            return;
        }

        // Quick Mode Switcher: Ctrl+Shift+M. Shows the switcher window;
        // doesn't start a recording. Release is ignored.
        if matches!(kind, HotkeyKind::OpenSwitcher) {
            if matches!(shortcut_state, ShortcutState::Pressed) {
                if let Err(e) = crate::commands::switcher::show_mode_switcher(&app).await {
                    tracing::error!("show_mode_switcher failed: {e}");
                }
            }
            return;
        }

        // Resolve whether this press forces a specific mode. Primary
        // hotkey => None (normal resolution). Mode hotkey => Some(id).
        let forced_mode_id: Option<String> = match &kind {
            HotkeyKind::Mode(id) => Some(id.clone()),
            _ => None,
        };

        // Read the current recording mode. Toggle mode reinterprets the
        // Pressed event as start-or-stop; Released is ignored.
        let mode = app
            .state::<PopoState>()
            .inner()
            .recording_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(RecordingMode::PushToTalk);

        match (mode, shortcut_state) {
            // Push-to-talk: press starts, release finishes.
            (RecordingMode::PushToTalk, ShortcutState::Pressed) => {
                if let Err(e) = on_press(&app, forced_mode_id).await {
                    tracing::error!("hotkey press handler failed: {e:?}");
                    let _ = app.emit_to(
                        "pill",
                        "pill:state:error",
                        ErrorPayload::error(
                            "press_failed",
                            "Dictation could not start. Try again.",
                        ),
                    );
                }
            }
            (RecordingMode::PushToTalk, ShortcutState::Released) => {
                if let Err(e) = on_release(&app).await {
                    tracing::error!("hotkey release handler failed: {e:?}");
                    let _ = app.emit_to(
                        "pill",
                        "pill:state:error",
                        ErrorPayload::error("release_failed", format!("{e}")),
                    );
                }
            }

            // Toggle mode: press flips state; release is ignored.
            (RecordingMode::Toggle, ShortcutState::Pressed) => {
                let is_recording = app
                    .state::<PopoState>()
                    .inner()
                    .recording
                    .lock()
                    .map(|g| g.is_some())
                    .unwrap_or(false);

                if is_recording {
                    if let Err(e) = on_release(&app).await {
                        tracing::error!("toggle stop handler failed: {e:?}");
                        let _ = app.emit_to(
                            "pill",
                            "pill:state:error",
                            ErrorPayload::error("release_failed", format!("{e}")),
                        );
                    }
                } else if let Err(e) = on_press(&app, forced_mode_id).await {
                    tracing::error!("toggle start handler failed: {e:?}");
                    let _ = app.emit_to(
                        "pill",
                        "pill:state:error",
                        ErrorPayload::error(
                            "press_failed",
                            "Dictation could not start. Try again.",
                        ),
                    );
                }
            }
            (RecordingMode::Toggle, ShortcutState::Released) => {
                // Intentionally ignored — in toggle mode, only presses
                // change the dictation state.
            }
        }
    });
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ErrorAction {
    OpenMicSettings { label: String },
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ErrorPayload {
    code: String,
    message: String,
    /// Matches `PillErrorPayload.severity` in shared-types. `None` (the
    /// default when we omit the field) deserializes as `undefined` on
    /// the React side which the pillStore treats as the red-border
    /// error variant. Set to `Some("info")` for soft hints like the
    /// GCP-not-configured nudge — those render with a neutral border
    /// and leave the pill's visible state alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    severity: Option<String>,
    /// When true the frontend keeps the tooltip visible until the user
    /// clicks it or Rust emits `pill:error:clear`. Used for
    /// blocking status notices (GCP not configured) and actionable
    /// microphone errors that must remain clickable.
    #[serde(skip_serializing_if = "Option::is_none")]
    persistent: Option<bool>,
    /// A fixed, reviewed action. The frontend never receives a URL or
    /// command name from Rust, only this closed enum.
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<ErrorAction>,
}

impl ErrorPayload {
    /// Red-border pill failure. Use for any real dictation-pipeline error.
    fn error(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            severity: None,
            persistent: None,
            action: None,
        }
    }

    /// Build consistent microphone copy from the stable category. Windows
    /// privacy failures remain visible because their fixed settings action
    /// must be clickable; other categories use the normal 10-second hold.
    fn microphone(kind: MicErrorKind) -> Self {
        let action =
            (kind == MicErrorKind::PermissionBlocked).then(|| ErrorAction::OpenMicSettings {
                label: "Open settings".into(),
            });
        Self {
            code: kind.code().into(),
            message: kind.user_message().into(),
            severity: None,
            persistent: action.as_ref().map(|_| true),
            action,
        }
    }

    fn from_capture_error(error: &MicCaptureError) -> Self {
        Self::microphone(error.kind())
    }

    /// A microphone stream opened but delivered no callback data. Do not
    /// claim permission is definitely blocked; give a precise description
    /// and a direct path to inspect Windows access controls.
    fn microphone_no_data() -> Self {
        Self {
            code: "mic_no_data".into(),
            message: "No audio reached popo. Check Windows microphone access or pick another mic."
                .into(),
            severity: None,
            persistent: Some(true),
            action: Some(ErrorAction::OpenMicSettings {
                label: "Open settings".into(),
            }),
        }
    }

    /// Neutral-border, state-preserving hint. Auto-dismisses after ~10 s.
    fn info(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            severity: Some("info".into()),
            persistent: None,
            action: None,
        }
    }
}

/// Peak amplitude (post input boost) below which a recording is treated
/// as silence and never sent to the paid API. Shared by `on_release`
/// and crash recovery; the tuning rationale is at its use in
/// `on_release`.
const MIN_SPEECH_AMPLITUDE: f32 = 0.005;

/// True when `transcript` looks like the model echoing its own prompt.
///
/// Heuristic: the transcript's first 30 lowercase characters appear
/// inside the lowercase prompt. At least 12 characters are required so
/// short real transcripts ("ok", "hello there") can't false-positive.
fn is_prompt_echo(transcript: &str, prompt: &str) -> bool {
    if prompt.is_empty() || transcript.trim().is_empty() {
        return false;
    }
    let head: String = transcript.to_lowercase().chars().take(30).collect();
    head.chars().count() >= 12 && prompt.to_lowercase().contains(&head)
}

/// What the Gemini pass did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Polish {
    /// Not needed (no prompt, Auto-format off) or not possible.
    Skipped,
    Applied,
    /// The call failed, for this reason (pill copy, lower case).
    Failed(&'static str),
}

/// Pill copy for a failed Gemini call, from the error chain.
fn polish_failure_reason(error: &anyhow::Error, vertex: bool) -> &'static str {
    let text = format!("{error:#}");
    if text.contains("HTTP 401") || text.contains("HTTP 403") {
        if vertex {
            "Vertex AI isn't enabled for your Google Cloud key"
        } else {
            "Google rejected the AI Studio key"
        }
    } else if text.contains("HTTP 404") {
        "the Gemini model isn't available in this location"
    } else if text.contains("HTTP 429") {
        "the Gemini quota is used up for now"
    } else if text.contains("finishReason") || text.contains("empty response") {
        "Gemini's reply was incomplete"
    } else if text.contains("request send failed") || text.contains("timed out") {
        "Gemini didn't answer in time"
    } else {
        "Gemini returned an error"
    }
}
/// Credentials for one Flash-Lite call.
enum OwnedCreds {
    AiStudio(String),
    Vertex {
        token: String,
        project: String,
        location: String,
    },
}

impl OwnedCreds {
    fn backend(&self) -> gcp::gemini::GeminiBackend<'_> {
        match self {
            OwnedCreds::AiStudio(key) => gcp::gemini::GeminiBackend::AiStudio { api_key: key },
            OwnedCreds::Vertex {
                token,
                project,
                location,
            } => gcp::gemini::GeminiBackend::Vertex {
                access_token: token,
                project_id: project,
                location,
            },
        }
    }
}

/// The credentials for the chosen provider. `Ok(None)` when none are set
/// up, `Err` with pill copy when they exist but can't be used.
///
/// Everything is copied out from under the mutexes before the await (minting
/// a Vertex token is async), so no guard is held across the network call.
async fn gemini_credentials(
    app: &AppHandle,
    provider: &str,
) -> Result<Option<OwnedCreds>, &'static str> {
    let st = app.state::<PopoState>();
    if provider == "aistudio" {
        let key = st
            .inner()
            .gemini_api_key
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_default();
        return Ok((!key.trim().is_empty()).then_some(OwnedCreds::AiStudio(key)));
    }

    // Vertex reuses the service account already configured for transcription.
    let gcp_snap = st.inner().gcp.lock().ok().and_then(|g| g.clone());
    let location = st
        .inner()
        .vertex_location
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "global".to_string());
    match gcp_snap {
        Some((config, auth)) if config.is_configured() => match auth.access_token().await {
            Ok(token) => Ok(Some(OwnedCreds::Vertex {
                token,
                project: config.project_id.clone(),
                location,
            })),
            Err(e) => {
                tracing::warn!("gemini(vertex): could not get an access token ({e:#})");
                Err("PoPo couldn't sign in to Google Cloud")
            }
        },
        _ => {
            tracing::warn!("gemini(vertex): GCP service account not configured");
            Ok(None)
        }
    }
}

/// Selected text beyond this is refused rather than half-edited.
const MAX_EDIT_CHARS: usize = 60_000;

/// Apps where the selection may be a terminal's output, and a multi-line
/// paste would run as commands: voice editing stays off. JetBrains IDEs are
/// here because their terminal can't be told apart from the editor.
fn is_terminal(app_name: &str) -> bool {
    let name = app_name.to_ascii_lowercase();
    matches!(
        name.trim_end_matches("64"),
        "windows terminal"
            | "powershell"
            | "command prompt"
            | "conhost"
            | "openconsole"
            | "mintty"
            | "alacritty"
            | "wezterm-gui"
            | "conemu"
            | "cmder"
            | "putty"
            | "hyper"
            | "tabby"
            | "warp"
            | "wsl"
            | "bash"
            | "intellij idea"
            | "webstorm"
            | "pycharm"
            | "rider"
            | "goland"
            | "clion"
            | "phpstorm"
            | "rubymine"
            | "datagrip"
            | "rustrover"
            | "studio"
    )
}

/// Editors with a built-in terminal that mark what their text editor copies.
/// Only a marked copy is edited in them.
fn has_built_in_terminal(app_name: &str) -> bool {
    matches!(
        app_name.to_ascii_lowercase().as_str(),
        "zed" | "vs code" | "vs code insiders" | "vscodium" | "cursor" | "windsurf" | "trae"
    )
}

/// A dictation made while text was selected.
struct VoiceEdit {
    instruction: String,
    selected: String,
    provider: String,
    target_hwnd: Option<isize>,
    prev_clipboard: Option<String>,
    app_name: Option<String>,
    mode_id: Option<String>,
}

/// Rewrite the selection as the spoken instruction says and paste it over.
/// Unlike formatting this fails closed: on any error nothing is pasted, so
/// the instruction can never overwrite the user's text. Edits are not saved
/// to History; Ctrl+Z in the app brings the old text back.
async fn finish_voice_edit(app: &AppHandle, edit: VoiceEdit) {
    let result = if edit.instruction.trim().is_empty() {
        Err("No speech detected")
    } else if edit.selected.chars().count() > MAX_EDIT_CHARS {
        Err("The selection is too long to edit at once")
    } else {
        match gemini_credentials(app, &edit.provider).await {
            Ok(Some(creds)) => {
                match gcp::gemini::edit(creds.backend(), &edit.instruction, &edit.selected).await {
                    Ok(Some(edited)) => Ok(edited),
                    Ok(None) => Err("That didn't sound like an edit"),
                    Err(e) => {
                        let detail: String = format!("{e:#}").chars().take(300).collect();
                        tracing::warn!("voice edit failed: {detail}");
                        Err(polish_failure_reason(&e, edit.provider != "aistudio"))
                    }
                }
            }
            Ok(None) => Err("Editing selected text needs your Google key"),
            Err(unusable) => Err(unusable),
        }
    };

    let edited = match result {
        Ok(edited) => edited,
        Err(reason) => {
            let _ = app.emit_to(
                "pill",
                "pill:state:error",
                ErrorPayload::error("edit_failed", format!("{reason}. Your text is unchanged.")),
            );
            tokio::time::sleep(Duration::from_millis(2000)).await;
            let _ = app.emit_to("pill", "pill:state:sleep", ());
            return;
        }
    };

    let paste_overrides = app
        .state::<PopoState>()
        .inner()
        .paste_overrides
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let had_clipboard_text = edit.prev_clipboard.is_some();
    let outcome = focus::paste::execute(focus::paste::PasteContext {
        text: edited,
        target_hwnd: edit.target_hwnd,
        prev_clipboard: edit.prev_clipboard,
        // The user didn't ask for new text on their clipboard.
        restore_clipboard: true,
        target_app_name: edit.app_name.clone(),
        paste_overrides,
    })
    .await;

    match outcome {
        focus::paste::PasteOutcome::Ok { .. } => {
            if !had_clipboard_text {
                // Nothing to put back, so don't leave the new text there.
                if let Err(e) = focus::clear_clipboard() {
                    tracing::warn!("voice edit: could not clear the clipboard: {e}");
                }
            }
            let sound_on = app
                .state::<PopoState>()
                .inner()
                .sound_effects
                .lock()
                .map(|g| *g)
                .unwrap_or(true);
            if sound_on {
                let preset =
                    resolve_sound_preset(app.state::<PopoState>().inner(), edit.mode_id.as_deref());
                let _ = app.emit_to(
                    "pill",
                    "pill:sound",
                    serde_json::json!({ "kind": "paste", "preset": preset }),
                );
            }
            let _ = app.emit_to("pill", "pill:state:success", ());
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        focus::paste::PasteOutcome::Failed { reason } => {
            let _ = app.emit_to(
                "pill",
                "pill:state:error",
                ErrorPayload::error(
                    "paste_failed",
                    format!("Couldn't paste. The new text is on your clipboard. {reason}"),
                ),
            );
            tokio::time::sleep(Duration::from_millis(2000)).await;
        }
    }
    let _ = app.emit_to("pill", "pill:state:sleep", ());
}

/// Tier-3 formatting: run the transcript through Gemini 3.5 Flash-Lite
/// with the resolved mode prompt. Returns the text and what happened.
///
/// `sys_prompt` and `provider` come from the press-time `FormatPlan`; the
/// prompt is empty when Auto-format was off then, so turning it off (or
/// switching provider) mid-recording cannot drop the Gemini pass that
/// the VERBATIM transcription was planned around.
///
/// No-op when the prompt or transcript is empty (tiers 1 and 2), or the
/// provider has no usable credentials. Fail-open: any Gemini error
/// returns the raw transcript so the user still gets their words. Shared
/// by live dictation and recovery so both format identically.
async fn apply_mode_polish(
    app: &AppHandle,
    sys_prompt: &str,
    provider: &str,
    transcript: String,
) -> (String, Polish) {
    let vertex = provider != "aistudio";

    let creds = if transcript.trim().is_empty() || sys_prompt.trim().is_empty() {
        Ok(None)
    } else {
        gemini_credentials(app, provider).await
    };
    let creds = match creds {
        Ok(Some(creds)) => creds,
        Ok(None) => return (transcript, Polish::Skipped),
        Err(unusable) => return (transcript, Polish::Failed(unusable)),
    };

    let gemini_system = gcp::gemini::mode_system_prompt(sys_prompt);

    match gcp::gemini::polish(creds.backend(), &gemini_system, &transcript).await {
        Ok(polished) => {
            tracing::info!("gemini: smart-cleanup applied");
            (polished, Polish::Applied)
        }
        Err(e) => {
            // The chain holds Google's status and error body, never the
            // transcript. Truncated: the body can be a long JSON blob.
            let detail: String = format!("{e:#}").chars().take(300).collect();
            tracing::warn!("gemini: smart-cleanup failed ({detail}); pasting the raw transcript");
            (
                transcript,
                Polish::Failed(polish_failure_reason(&e, vertex)),
            )
        }
    }
}

/// Pill copy for a failed transcription. When the recording was saved
/// the reassurance leads, because "your words are not lost" is the thing
/// the user needs to read first in a 248 px tooltip.
fn transcription_failure_message(detail: &str, saved: bool) -> String {
    if saved {
        format!("Recording saved. Transcribe it from History. {detail}")
    } else {
        detail.to_string()
    }
}

/// Current wall-clock time as Unix milliseconds. Used to timestamp
/// recording start + end for the session:created event.
pub(crate) fn unix_now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Walk an anyhow error's `source` chain and join every message with
/// ": ". This is crucial for pipeline errors where our top-level
/// `.context("transcription call failed")` hides the
/// actual Google gRPC Status message underneath — the user needs to
/// see BOTH layers to understand what's wrong.
fn format_error_chain(err: &anyhow::Error) -> String {
    let mut out = format!("{err}");
    let mut current = err.source();
    while let Some(cause) = current {
        out.push_str(": ");
        out.push_str(&cause.to_string());
        current = cause.source();
    }
    out
}

// ── Press ────────────────────────────────────────────────────────────

/// Handle a hotkey-press event. Split into two phases:
///
///   PHASE 1 (synchronous, <30 ms): open mic, claim the `recording`
///   slot in PopoState, spawn the waveform emitter. Critically, this
///   completes BEFORE any async await, so by the time we return from
///   this function the mutex says `recording.is_some()`. This is
///   what fixes bugs 1 (toggle race) + 3 (PTT stray release) from
///   activeContext.md — prior code set `*recording = Some(session)`
///   only AFTER a 200-500 ms `gcp::streaming::start().await`, which
///   left a window where toggle-mode re-presses saw `is_some()==false`
///   and called on_press AGAIN, and PTT fast releases saw
///   `recording==None` and bailed with "stray release".
///
///   PHASE 2 (async, background): open the StreamingRecognize gRPC
///   stream. When it opens, patch the streaming_handle + chunk
///   forwarder into the already-active session. If the session was
///   consumed by on_release before streaming opened, the handle
///   drops (half-closes the stream). Identity is verified with
///   `Arc::ptr_eq(&session.running, &our_running)` so a
///   press→release→press cycle can't accidentally get its streaming
///   handle patched into the NEXT session.
async fn on_press(app: &AppHandle, forced_mode_id: Option<String>) -> anyhow::Result<()> {
    let state = app.state::<PopoState>();

    // If the user picked a mode in the Quick Switcher and HASN'T yet
    // pressed a mode hotkey to override it, consume that pending pick
    // now. The explicit per-mode hotkey (if any) still takes priority.
    let forced_mode_id: Option<String> = forced_mode_id.or_else(|| {
        state
            .inner()
            .pending_forced_mode_id
            .lock()
            .ok()
            .and_then(|mut g| g.take())
    });
    if let Some(ref id) = forced_mode_id {
        tracing::info!("on_press: using forced mode {id:?} (from hotkey or switcher)");
    }

    // Debounce check (advisory — the real guard is the claim below).
    {
        let recording = state
            .inner()
            .recording
            .lock()
            .expect("PopoState mutex poisoned");
        if recording.is_some() {
            tracing::warn!("hotkey press ignored — already recording");
            return Ok(());
        }
    }

    let press_start = std::time::Instant::now();

    // 1. Capture foreground + clipboard BEFORE touching the pill.
    //    The pill is WS_EX_NOACTIVATE so it won't steal focus, but
    //    the user's cursor context is still the anchor of truth.
    let foreground_hwnd = focus::get_foreground_hwnd();
    let prev_clipboard = focus::get_clipboard_text();

    // 1b. Extract and emit the foreground app's icon so the pill can
    //     show WHICH app will receive the transcription. Also capture
    //     a human-readable app name so the session log (history) can
    //     show an icon + label on every row.
    #[cfg(target_os = "windows")]
    let mut app_icon_b64: Option<String> = None;
    #[cfg(target_os = "windows")]
    let mut app_name: Option<String> = None;

    // 1a-bis. Multi-monitor: put the pill on the screen the user is
    //     actually looking at before it becomes visible.
    //
    //     Done here, in the synchronous claim phase, because the pill is
    //     about to transition out of `sleep` and must already be on the
    //     right monitor — moving it after it is visible would show a
    //     jump across screens. It is a single SetWindowPos on an
    //     already-created window, and it no-ops entirely when the pill is
    //     already on the target monitor, so the Session 27 claim-before-
    //     async budget is unaffected.
    #[cfg(target_os = "windows")]
    if let Some(hwnd) = foreground_hwnd {
        crate::reposition_pill_for_hwnd(app, hwnd);
    }

    #[cfg(target_os = "windows")]
    if let Some(hwnd) = foreground_hwnd {
        let icon = focus::app_icon::get_app_icon_base64(hwnd);
        if !icon.is_empty() {
            tracing::info!("app icon extracted: {} bytes base64", icon.len());
            let _ = app.emit_to("pill", "pill:app-icon", icon.clone());
            app_icon_b64 = Some(icon);
        } else {
            tracing::warn!("app icon: extraction returned empty for hwnd {hwnd}");
        }
        app_name = focus::app_icon::get_app_name(hwnd);
    }

    // Non-Windows stubs — we don't build this crate for other OSes
    // in production, but keep the bindings so the Rust compile works
    // in CI environments that aren't Windows.
    #[cfg(not(target_os = "windows"))]
    let app_icon_b64: Option<String> = None;
    #[cfg(not(target_os = "windows"))]
    let app_name: Option<String> = None;

    // 2. Start the audio pipeline (honors the user's selected mic if any).
    let selected_mic = state
        .inner()
        .selected_mic_id
        .lock()
        .ok()
        .and_then(|g| g.clone());
    // A chosen mic that isn't connected (earbuds off, USB unplugged):
    // record from the Windows default instead of refusing, and say so
    // once. Settings keeps the choice for when it comes back.
    let chosen_mic = selected_mic.as_deref().filter(|name| !name.is_empty());
    let first_try = audio::capture::start(chosen_mic);
    let first_try = match (first_try, chosen_mic) {
        (Err(error), Some(name))
            if matches!(
                error.kind(),
                MicErrorKind::Unplugged | MicErrorKind::Unknown
            ) =>
        {
            tracing::info!(
                "chosen mic not available ({}); using the default",
                error.code()
            );
            let fallback = audio::capture::start(None);
            if fallback.is_ok() {
                show_notice_once(
                    app,
                    format!("mic_fallback:{name}"),
                    ErrorPayload::info(
                        "mic_fallback",
                        format!("{name} isn't connected, so PoPo used the Windows default mic."),
                    ),
                );
            }
            fallback
        }
        (result, _) => result,
    };
    let capture = match first_try {
        Ok(capture) => capture,
        Err(error) => {
            tracing::warn!("microphone open failed: {}", error.code());
            let _ = app.emit_to(
                "pill",
                "pill:state:error",
                ErrorPayload::from_capture_error(&error),
            );
            return Ok(());
        }
    };
    let sample_rate = capture.sample_rate;
    let samples = capture.samples.clone();
    // Capture diagnostics are shared with the audio callback so release can
    // distinguish disconnect, no-callback, and low-signal failures.
    let capture_diag = capture.diag.clone();

    // 3. Spin up a 25 Hz waveform-emitter task. Runs until `running` flips.
    let running = Arc::new(AtomicBool::new(true));
    spawn_waveform_task(app.clone(), running.clone(), samples.clone(), sample_rate);

    // 4. Tell the pill we're ready.
    let _ = app.emit_to("pill", "pill:state:ready", ());

    // Sound: soft ping on record-start when soundEffects is on.
    //
    // When a per-mode hotkey was used, we already know the mode id.
    // When the primary hotkey was used, we have to peek at what
    // resolve_effective_prompt WOULD pick so the start ping matches
    // the paste chime. This peek is O(bindings) and lock-brief.
    let sound_on = state
        .inner()
        .sound_effects
        .lock()
        .map(|g| *g)
        .unwrap_or(true);
    // The whole formatting decision for this dictation, made once. When
    // Auto-format is off it has no mode, so per-mode sound presets
    // cannot leak through a disabled mode either.
    let format_plan = plan_format(
        state.inner(),
        app_name.as_deref(),
        forced_mode_id.as_deref(),
    );
    let press_mode_for_ping: Option<String> = format_plan.mode.as_ref().map(|(id, _)| id.clone());
    // The language hint for this dictation, decided now like the format:
    // the mode's own language, else the Settings one ("" = auto-detect).
    // The live socket, the recovery journal and the saved session all
    // use this one value.
    let press_language = {
        let settings_language = state
            .inner()
            .gcp
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|(c, _)| c.language_code.clone()))
            .unwrap_or_default();
        resolve_language(
            &settings_language,
            state.inner(),
            press_mode_for_ping.as_deref(),
        )
    };
    let _ = app.emit_to(
        "pill",
        "pill:mode",
        pill_mode_label(state.inner(), &format_plan),
    );
    if sound_on {
        let preset = resolve_sound_preset(state.inner(), press_mode_for_ping.as_deref());
        // Payload: { kind: "start", preset: "default"|"soft"|... }.
        let _ = app.emit_to(
            "pill",
            "pill:sound",
            serde_json::json!({ "kind": "start", "preset": preset }),
        );
    }

    let sent_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));

    let started_at_ms = unix_now_ms();

    // 4b. Crash-safe journal (ROADMAP #5). Started BEFORE the claim so
    //     it goes straight into the session: there is no later patch
    //     step for a fast release to race. It spawns one thread and
    //     does its file I/O there, so the sync phase only pays the
    //     spawn. Only when GCP is configured: without credentials the
    //     release path pastes the setup hint and nothing is worth
    //     retrying.
    let journal = start_journal(
        app,
        state.inner(),
        started_at_ms,
        app_name.clone(),
        press_mode_for_ping.clone(),
        &press_language,
        &samples,
        &capture_diag,
        sample_rate,
        &running,
    );

    // 5. CLAIM THE SESSION SLOT IMMEDIATELY — this is the critical
    //    line for bug fixes 1 and 3. No await has happened yet; from
    //    here on, `recording.is_some()` observably == true.
    {
        let mut recording = state
            .inner()
            .recording
            .lock()
            .expect("PopoState mutex poisoned");
        if recording.is_some() {
            // Another on_press won the race in the microsecond since
            // our debounce check. Abort + clean up.
            running.store(false, Ordering::Relaxed);
            finish_journal(app, journal, audio::recovery::JournalOutcome::Discard);
            tracing::warn!("on_press lost claim race — aborting new session");
            return Ok(());
        }
        *recording = Some(RecordingSession {
            stream: capture.stream,
            samples: samples.clone(),
            sample_rate,
            capture_diag,
            started_at_ms,
            running: running.clone(),
            foreground_hwnd,
            prev_clipboard,
            app_name,
            app_icon_b64,
            relay: None,
            chunk_forwarder: None,
            sent_count: sent_count.clone(),
            format_plan: format_plan.clone(),
            matched_mode_id: press_mode_for_ping.clone(),
            language: press_language.clone(),
            journal,
        });
    }

    // Register ESC as a global shortcut so the user can cancel the
    // active recording. Unregistered in on_release / on_cancel when
    // the recording ends. Best-effort: if registration fails (e.g.
    // another app has ESC globally claimed) we carry on silently
    // — the recording still works via the primary release path.
    register_cancel_hotkey(app);

    let sync_elapsed_ms = press_start.elapsed().as_millis();
    tracing::info!("on_press: session claimed in {sync_elapsed_ms}ms (sync phase complete)");

    // 6. Open StreamingRecognize in the BACKGROUND. No await in the
    //    foreground path — this function returns immediately so the
    //    hotkey dispatch can see the claimed state.
    let gcp_snapshot: Option<(GcpConfig, gcp::auth::Authenticator)> = {
        let guard = state
            .inner()
            .gcp
            .lock()
            .expect("PopoState gcp mutex poisoned");
        guard.as_ref().cloned()
    };

    if let Some((config, auth)) = gcp_snapshot {
        // Empty = automatic language identification with native
        // mid-utterance code-switching, which is why `multiLanguageCodes`
        // no longer exists as a setting.
        let language_codes = language_codes_for(&press_language);

        // The prompt and mode from the press-time plan (`plan_format`):
        // forced mode → app binding → default mode → legacy prompt, or
        // nothing when Auto-format is off or the mode cannot run.
        let effective_prompt_owned = format_plan.prompt.clone();
        let matched_mode = format_plan.mode.clone();

        // Debug-log the prompt resolution for observability. The
        // ID+name come from resolve_effective_prompt's second tuple
        // element; None means the legacy/empty path was taken.
        if let Some((mode_id, mode_name)) = &matched_mode {
            tracing::info!(
                "on_press: custom_prompt from mode {mode_name:?} ({mode_id}), {} chars",
                effective_prompt_owned.chars().count()
            );
        } else if !effective_prompt_owned.is_empty() {
            tracing::info!(
                "on_press: custom_prompt from legacy auto_format_prompt, {} chars",
                effective_prompt_owned.chars().count()
            );
        } else {
            tracing::info!("on_press: custom_prompt empty (auto-format off or no match)");
        }

        // Dictionary phrases for `custom_vocabulary` biasing.
        //
        // Session 31's constraint is GONE. The old PhraseSet
        // adaptation required a concrete language and returned NOT_FOUND
        // against `["auto"]`, so popo silently dropped the whole
        // Dictionary whenever Auto-detect was on. Gemini 3.5 Transcribe
        // Live's `customVocabulary` works alongside automatic language
        // identification, so the Dictionary now always applies.
        //
        // Google accepts up to 1000 terms but reports best results
        // under ~100, so we cap rather than send an unbounded list.
        let custom_vocabulary = custom_vocabulary_snapshot(state.inner());

        // Identity tag for the patcher. The Arc we just stored in the
        // session + the one we move into the spawned task are
        // Arc::ptr_eq equal to each other. If a later press replaces
        // the session, its `running` Arc is a different allocation
        // and the patcher skips it.
        let identity = running.clone();

        let app_clone = app.clone();
        let samples_fwd = samples.clone();
        let running_fwd = running.clone();
        let sent_count_fwd = sent_count.clone();
        let project_id = config.project_id.clone();

        let transcribe_mode = format_plan.transcribe_mode;

        let session_config = gcp::transcribe_live::SessionConfig {
            mode: transcribe_mode,
            language_codes: language_codes.clone(),
            custom_vocabulary,
        };

        tauri::async_runtime::spawn(async move {
            let open_start = std::time::Instant::now();

            // The Live API requires a Bearer token, minted before the
            // socket opens. Never hold a MutexGuard across this await
            // (Session 57 rule).
            let token = match auth.access_token().await {
                Ok(t) => t,
                Err(e) => {
                    tracing::error!("transcribe_live: could not get an access token: {e:#}");
                    return;
                }
            };

            match gcp::transcribe_live::LiveSession::open(
                &token,
                &project_id,
                session_config.clone(),
            )
            .await
            {
                Ok(session) => {
                    // `open()` has already awaited setupComplete, so the
                    // relay may start the turn at once. Sending audio
                    // before that gate clears yields empty transcripts on
                    // short clips, which is exactly popo's workload.
                    tracing::info!(
                        "transcribe_live: session ready in {}ms",
                        open_start.elapsed().as_millis()
                    );

                    // Patch into the active session IFF identity matches.
                    let state = app_clone.state::<PopoState>();
                    let mut recording = state
                        .inner()
                        .recording
                        .lock()
                        .expect("PopoState mutex poisoned");

                    match recording.as_mut() {
                        Some(rec) if Arc::ptr_eq(&rec.running, &identity) => {
                            // Later segments open their own sockets with
                            // the same setup. A fresh token each time:
                            // `Authenticator` caches and refreshes it, so
                            // a dictation can outlive one token.
                            let opener: gcp::relay::Opener = Arc::new(move || {
                                let auth = auth.clone();
                                let project_id = project_id.clone();
                                let config = session_config.clone();
                                Box::pin(async move {
                                    let token = auth.access_token().await?;
                                    gcp::transcribe_live::LiveSession::open(
                                        &token,
                                        &project_id,
                                        config,
                                    )
                                    .await
                                })
                            });
                            let relay = gcp::relay::Relay::start(
                                session,
                                opener,
                                gcp::relay::Timing::default(),
                            );
                            let forwarder = spawn_chunk_forwarder(
                                relay.sender(),
                                samples_fwd,
                                rec.capture_diag.clone(),
                                sample_rate,
                                running_fwd,
                                sent_count_fwd,
                            );
                            rec.relay = Some(relay);
                            rec.chunk_forwarder = Some(forwarder);
                            tracing::info!(
                                "transcribe_live: patched relay + forwarder into live recording"
                            );
                        }
                        Some(_) => {
                            tracing::info!(
                                "transcribe_live: session identity changed (press/release/press race) — dropping socket"
                            );
                        }
                        None => {
                            tracing::info!(
                                "transcribe_live: recording already ended before the socket opened — dropping"
                            );
                        }
                    }
                }
                Err(e) => {
                    tracing::error!("transcribe_live: failed to open session: {e:#}");
                }
            }
        });
    }

    Ok(())
}

/// Tier selection (spec §3), shared by live dictation and recovery so
/// the two can never disagree.
///
/// Auto-format off, or on with no mode prompt, both mean no Gemini hop;
/// the difference is whether the model cleans up. A non-empty prompt
/// means Flash-Lite owns formatting, so the wire mode must be VERBATIM.
fn select_transcribe_mode(
    state: &PopoState,
    effective_prompt: &str,
) -> gcp::transcribe_live::TranscribeMode {
    use gcp::transcribe_live::TranscribeMode;
    if !effective_prompt.trim().is_empty() {
        return TranscribeMode::Verbatim;
    }
    let auto_on = state
        .auto_format_enabled
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    if auto_on {
        TranscribeMode::Smart
    } else {
        TranscribeMode::Verbatim
    }
}

/// Why a dictation did not format the way the user set it up. Shown on
/// the pill once (`show_notice_once`), after the paste.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum FormatNotice {
    /// Auto-format is off, but an app rule, a mode shortcut or the Quick
    /// Switcher asked for this mode. The transcript is pasted as spoken.
    FormattingOff { mode_id: String, mode_name: String },
    /// The mode needs Gemini, the provider is AI Studio, and no key is
    /// set. The dictation used Auto (SMART transcription) instead.
    NoAiStudioKey { mode_id: String, mode_name: String },
    /// The mode needs Gemini on Vertex AI, and no service-account key is
    /// loaded. The dictation used Auto instead.
    NoVertexAccount { mode_id: String, mode_name: String },
}

impl FormatNotice {
    fn key(&self) -> String {
        match self {
            FormatNotice::FormattingOff { mode_id, .. } => format!("formatting_off:{mode_id}"),
            FormatNotice::NoAiStudioKey { mode_id, .. } => format!("no_aistudio_key:{mode_id}"),
            FormatNotice::NoVertexAccount { mode_id, .. } => {
                format!("no_vertex_account:{mode_id}")
            }
        }
    }

    fn payload(&self) -> ErrorPayload {
        match self {
            FormatNotice::FormattingOff { mode_name, .. } => ErrorPayload::info(
                "formatting_off",
                format!(
                    "AI formatting is off in Settings, so {} wasn't used.",
                    mode_phrase(mode_name)
                ),
            ),
            FormatNotice::NoAiStudioKey { mode_name, .. } => ErrorPayload::info(
                "no_aistudio_key",
                format!(
                    "No AI Studio key is set, so PoPo used Auto instead of {}.",
                    mode_phrase(mode_name)
                ),
            ),
            FormatNotice::NoVertexAccount { mode_name, .. } => ErrorPayload::info(
                "no_vertex_account",
                format!(
                    "Vertex AI needs your Google Cloud key, so PoPo used Auto instead of {}.",
                    mode_phrase(mode_name)
                ),
            ),
        }
    }
}

/// "Code mode" for a mode named "Code"; "your mode" without a name.
fn mode_phrase(name: &str) -> String {
    let name = name.trim();
    if name.is_empty() {
        "your mode".into()
    } else if name.to_lowercase().ends_with(" mode") {
        name.into()
    } else {
        format!("{name} mode")
    }
}

/// How one dictation formats its transcript.
#[derive(Debug, Clone)]
pub(crate) struct FormatPlan {
    /// The mode prompt for Gemini Flash-Lite, with `BASELINE_CORRECTION`.
    /// Empty: no Gemini call.
    pub(crate) prompt: String,
    /// The mode that applies, for its sound preset and the recovery
    /// journal. `None` when Auto-format is off.
    pub(crate) mode: Option<(String, String)>,
    pub(crate) transcribe_mode: gcp::transcribe_live::TranscribeMode,
    /// The Gemini provider ("vertex" or "aistudio") at press time. Release
    /// uses it rather than re-reading the setting, as with the prompt.
    pub(crate) provider: String,
    /// Set when the plan differs from what the user configured.
    pub(crate) notice: Option<FormatNotice>,
}

/// Decide how a dictation formats, once, at press time. Shared by live
/// dictation and recovery.
///
///   - Auto-format off: VERBATIM, no mode. If an app rule, mode shortcut
///     or switcher pick asked for a mode with a prompt, say so.
///   - On, the mode has no prompt (Auto): SMART transcription.
///   - On, the mode has a prompt and the provider has credentials:
///     VERBATIM, then Gemini applies the prompt.
///   - On, the mode has a prompt but the provider has no credentials:
///     Auto instead (SMART), and say so. VERBATIM with no Gemini pass
///     would paste rougher text than Auto gives.
pub(crate) fn plan_format(
    state: &PopoState,
    app_name: Option<&str>,
    forced_mode_id: Option<&str>,
) -> FormatPlan {
    use gcp::transcribe_live::TranscribeMode;
    let auto_on = state
        .auto_format_enabled
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    let provider = polish_provider(state);

    if !auto_on {
        let notice = match_mode(state, app_name, forced_mode_id)
            .filter(|m| {
                matches!(m.source, ModeSource::Forced | ModeSource::App)
                    && !m.prompt.trim().is_empty()
            })
            .and_then(|m| m.id_name)
            .map(|(mode_id, mode_name)| {
                tracing::info!("format plan: Auto-format is off, so mode {mode_name:?} is skipped");
                FormatNotice::FormattingOff { mode_id, mode_name }
            });
        return FormatPlan {
            prompt: String::new(),
            mode: None,
            transcribe_mode: TranscribeMode::Verbatim,
            provider,
            notice,
        };
    }

    let (prompt, mode) = resolve_effective_prompt(state, app_name, forced_mode_id);
    if !prompt.trim().is_empty() {
        if let Some(missing) = missing_polish_credentials(state, &provider) {
            let (mode_id, mode_name) = mode.clone().unwrap_or_default();
            tracing::info!(
                "format plan: {missing} has no credentials, so Auto replaces mode {mode_name:?}"
            );
            let notice = if missing == "aistudio" {
                FormatNotice::NoAiStudioKey { mode_id, mode_name }
            } else {
                FormatNotice::NoVertexAccount { mode_id, mode_name }
            };
            return FormatPlan {
                prompt: String::new(),
                mode,
                transcribe_mode: TranscribeMode::Smart,
                provider,
                notice: Some(notice),
            };
        }
    }
    let transcribe_mode = select_transcribe_mode(state, &prompt);
    FormatPlan {
        prompt,
        mode,
        transcribe_mode,
        provider,
        notice: None,
    }
}

/// The selected Gemini provider: "aistudio", or "vertex" (the default).
fn polish_provider(state: &PopoState) -> String {
    state
        .gemini_provider
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "vertex".to_string())
}

/// The mode name shown above the pill while recording: what will
/// actually format this dictation.
fn pill_mode_label(state: &PopoState, plan: &FormatPlan) -> String {
    let auto_on = state
        .auto_format_enabled
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    if !auto_on {
        return "No formatting".into();
    }
    match (&plan.notice, &plan.mode) {
        // No credentials for this mode's AI step: Auto runs instead.
        (Some(FormatNotice::NoAiStudioKey { .. } | FormatNotice::NoVertexAccount { .. }), _) => {
            "Auto".into()
        }
        (_, Some((_, name))) if !name.trim().is_empty() => name.clone(),
        _ => "Auto".into(),
    }
}

/// The provider ("aistudio" or "vertex") when it has no credentials
/// loaded. A cheap local check; a key Google rejects is only found by the
/// call itself (`Polish::Failed`).
fn missing_polish_credentials(state: &PopoState, provider: &str) -> Option<&'static str> {
    if provider == "aistudio" {
        let has_key = state
            .gemini_api_key
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .is_some_and(|key| !key.trim().is_empty());
        (!has_key).then_some("aistudio")
    } else {
        let configured = state
            .gcp
            .lock()
            .ok()
            .is_some_and(|g| g.as_ref().is_some_and(|(config, _)| config.is_configured()));
        (!configured).then_some("vertex")
    }
}

/// Show `payload` on the pill, unless the notice `key` was shown since
/// the settings it is about last changed.
fn show_notice_once(app: &AppHandle, key: String, payload: ErrorPayload) {
    let first = app
        .state::<PopoState>()
        .inner()
        .shown_notices
        .lock()
        .map(|mut shown| shown.insert(key))
        .unwrap_or(true);
    if first {
        let _ = app.emit_to("pill", "pill:state:error", payload);
    }
}

/// Let every notice show again. Called when Auto-format, the provider,
/// the key or the modes change.
pub fn forget_shown_notices(state: &PopoState) {
    if let Ok(mut shown) = state.shown_notices.lock() {
        shown.clear();
    }
}
/// Longest single dictation.
///
/// Transcription itself has no length limit: `gcp::relay` carries a
/// dictation across as many Live API sockets as it needs, because the
/// server ends a turn by itself after ~3:42 and a connection after 10
/// minutes. The cap is a guard against a hotkey left on by mistake, and
/// it keeps everything downstream inside known bounds: the journal
/// (~230 MB), the stored Opus file (~22 MB), and the transcript (~120k
/// characters, well under the 2 MiB a saved session may take).
const MAX_DICTATION: Duration = Duration::from_secs(2 * 60 * 60);

/// How long before `MAX_DICTATION` the pill warns.
const DICTATION_LIMIT_WARNING: Duration = Duration::from_secs(60);

#[derive(Debug, PartialEq, Eq)]
enum DictationLimit {
    Within,
    Warn,
    Stop,
}

/// What the length limit asks for at `elapsed` into a recording.
fn dictation_limit(elapsed: Duration) -> DictationLimit {
    if elapsed >= MAX_DICTATION {
        DictationLimit::Stop
    } else if elapsed >= MAX_DICTATION - DICTATION_LIMIT_WARNING {
        DictationLimit::Warn
    } else {
        DictationLimit::Within
    }
}

/// Payload of `session:audio`: a saved session's recording is ready.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SessionAudioPayload {
    id: String,
    audio_storage_path: String,
}

/// Encode and store a session's recording off the dictation path, then
/// emit `session:audio` so History picks it up.
///
/// Source: the journal's complete 16 kHz copy, streamed from disk (a
/// two-hour journal is ~230 MB). Falls back to the capture ring, which
/// holds only the last three minutes, when there is no usable journal.
/// Always consumes the journal.
fn spawn_store_audio(
    app: AppHandle,
    session_id: String,
    journal: Option<audio::recovery::JournalHandle>,
    ring_snapshot: Vec<f32>,
    ring_rate: u32,
) {
    tauri::async_runtime::spawn(async move {
        let worker_app = app.clone();
        let id = session_id.clone();
        let stored = tokio::task::spawn_blocking(move || {
            let from_journal = journal.map(|j| {
                j.consume_file_blocking(|pcm| {
                    crate::audio::storage::save_pcm16_file(&worker_app, &id, pcm)
                })
            });
            match from_journal {
                Some(Ok(path)) => Ok(path),
                other => {
                    if let Some(Err(e)) = other {
                        tracing::warn!("storeAudio: journal unusable ({e:#}); using the ring");
                    }
                    crate::audio::storage::save_session_audio(
                        &worker_app,
                        &id,
                        &ring_snapshot,
                        ring_rate,
                    )
                }
            }
        })
        .await;
        match stored {
            Ok(Ok(path)) => {
                let _ = app.emit_to(
                    "main",
                    "session:audio",
                    SessionAudioPayload {
                        id: session_id,
                        audio_storage_path: path,
                    },
                );
            }
            Ok(Err(e)) => tracing::error!("storeAudio write failed: {e:?}"),
            Err(e) => tracing::error!("storeAudio task failed: {e}"),
        }
    });
}

/// Settings → Privacy → Store audio.
fn store_audio_enabled(app: &AppHandle) -> bool {
    app.state::<PopoState>()
        .inner()
        .store_audio
        .lock()
        .map(|g| *g)
        .unwrap_or(false)
}

/// Dictionary phrases for `customVocabulary`, capped at the API limit.
fn custom_vocabulary_snapshot(state: &PopoState) -> Vec<String> {
    let mut v: Vec<String> = state
        .dictionary
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    v.truncate(gcp::transcribe_live::MAX_CUSTOM_VOCABULARY);
    v
}

/// Start the crash-safe journal for a new recording. `None` when GCP is
/// not configured or the journal could not start; neither ever blocks
/// the dictation.
#[allow(clippy::too_many_arguments)]
fn start_journal(
    app: &AppHandle,
    state: &PopoState,
    started_at_ms: u64,
    app_name: Option<String>,
    mode_id: Option<String>,
    language: &str,
    samples: &Arc<Mutex<VecDeque<f32>>>,
    diag: &Arc<crate::audio::capture::CaptureDiagnostics>,
    sample_rate: u32,
    running: &Arc<AtomicBool>,
) -> Option<audio::recovery::JournalHandle> {
    {
        let guard = state.gcp.lock().ok()?;
        let (config, _) = guard.as_ref()?;
        if !config.is_configured() {
            return None;
        }
    }
    let language_codes = language_codes_for(language);
    let language = language.to_string();
    let dir = audio::recovery::recovery_dir(&app.path().app_data_dir().ok()?);
    let meta = audio::recovery::JournalMeta::new(
        uuid::Uuid::new_v4().to_string(),
        started_at_ms,
        app_name,
        mode_id,
        language,
        language_codes,
    );
    audio::recovery::JournalHandle::start(
        dir,
        meta,
        samples.clone(),
        diag.clone(),
        sample_rate,
        running.clone(),
    )
}

/// Hand a finished recording's journal its outcome without delaying the
/// caller: the writer's final flush and the file work run in the
/// background. When a journal is kept, the main window is told so an
/// open History page can show it immediately.
fn finish_journal(
    app: &AppHandle,
    journal: Option<audio::recovery::JournalHandle>,
    outcome: audio::recovery::JournalOutcome,
) {
    let Some(journal) = journal else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let id = journal.id().to_string();
        if journal.finish(outcome).await {
            tracing::info!("recovery: kept journal {id} for retry from History");
            let _ = app.emit_to("main", "recovery:available", ());
        }
    });
}

/// The language this dictation hints, "" for auto-detect: the applying
/// mode's own language when it sets one, else the Settings language.
///
/// `mode_id` is the mode from the press-time `FormatPlan`, so a mode's
/// language applies exactly when its prompt and sound do (not when
/// Auto-format is off).
fn resolve_language(settings_language: &str, state: &PopoState, mode_id: Option<&str>) -> String {
    let mode_language = mode_id.and_then(|id| {
        let bindings = state.mode_bindings.lock().ok()?;
        bindings
            .iter()
            .find(|b| b.id == id)
            .map(|b| b.language.clone())
    });
    effective_language(settings_language, mode_language.as_deref())
}

/// `resolve_language` without the locks. A mode language of "" defers to
/// Settings; "auto" (from either) means auto-detect, returned as "".
fn effective_language(settings_language: &str, mode_language: Option<&str>) -> String {
    let chosen = mode_language
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .unwrap_or_else(|| settings_language.trim());
    if chosen.eq_ignore_ascii_case("auto") {
        String::new()
    } else {
        chosen.to_string()
    }
}

/// The `languageCodes` array for the Live API setup message.
///
/// Empty means automatic language identification, which Gemini 3.5
/// Transcribe Live handles across 85+ languages including
/// mid-utterance code-switching. A code is only a hint: Google's model
/// still transcribes other languages it hears, so picking Telugu makes
/// Telugu more accurate without blocking Hindi or English.
fn language_codes_for(language: &str) -> Vec<String> {
    if language.is_empty() {
        Vec::new()
    } else {
        vec![language.to_string()]
    }
}

#[cfg(test)]
mod language_tests {
    use super::*;

    fn binding(id: &str, language: &str) -> ModeBinding {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "systemPrompt": "",
            "language": language,
        }))
        .expect("valid binding")
    }

    #[test]
    fn mode_without_language_uses_settings() {
        assert_eq!(effective_language("te-IN", None), "te-IN");
        assert_eq!(effective_language("te-IN", Some("")), "te-IN");
        assert_eq!(effective_language("te-IN", Some("  ")), "te-IN");
    }

    #[test]
    fn mode_language_overrides_settings() {
        assert_eq!(effective_language("", Some("hi-IN")), "hi-IN");
        assert_eq!(effective_language("te-IN", Some("hi-IN")), "hi-IN");
    }

    #[test]
    fn auto_means_auto_detect_from_either_side() {
        assert_eq!(effective_language("te-IN", Some("auto")), "");
        assert_eq!(effective_language("auto", None), "");
        assert_eq!(effective_language("", None), "");
    }

    #[test]
    fn language_codes_are_empty_for_auto_detect() {
        assert!(language_codes_for("").is_empty());
        assert_eq!(language_codes_for("te-IN"), vec!["te-IN".to_string()]);
    }

    #[test]
    fn resolve_language_reads_the_applying_mode() {
        let state = PopoState::default();
        state
            .mode_bindings
            .lock()
            .unwrap()
            .extend([binding("mode-hi", "hi-IN"), binding("mode-plain", "")]);

        assert_eq!(resolve_language("te-IN", &state, Some("mode-hi")), "hi-IN");
        assert_eq!(
            resolve_language("te-IN", &state, Some("mode-plain")),
            "te-IN"
        );
        // No applying mode (Auto-format off) or a stale id: Settings.
        assert_eq!(resolve_language("te-IN", &state, None), "te-IN");
        assert_eq!(resolve_language("te-IN", &state, Some("gone")), "te-IN");
    }

    #[test]
    fn bindings_from_an_older_frontend_have_no_language() {
        let b: ModeBinding =
            serde_json::from_value(serde_json::json!({ "id": "m", "systemPrompt": "" }))
                .expect("valid binding");
        assert!(b.language.is_empty());
    }
}

/// Resolve the effective mode prompt for the upcoming
/// dictation session.
///
/// Priority:
///   1. `forced_mode_id` — when set (the user pressed a per-mode
///      hotkey), that mode ALWAYS wins. No app lookup, no default
///      fallback. Returns `(prompt, Some(id, name))` or `("", None)`
///      if the id doesn't exist in bindings.
///   2. `auto_format_enabled == false` → empty string (no prompt).
///      This is the master switch: Settings → Transcription →
///      Auto-format. When off, transcription runs VERBATIM.
///   3. Walk `mode_bindings`. If any binding's `apps` list contains
///      the foreground app's friendly name (case-insensitive), use
///      that binding's `system_prompt`. First match wins (tracing
///      log warns when a second match is found so users can spot
///      conflicts in their configuration).
///   4. Fall back to the binding with `is_default == true`.
///   5. Final fallback: `auto_format_prompt` (the legacy field
///      pushed by `cmd_set_auto_format_prompt`). This keeps the
///      flow working for users on an old frontend build that hasn't
///      started pushing mode_bindings yet.
///
/// Returns the resolved prompt + an optional (mode id, mode name)
/// tuple describing which binding matched — useful for the tracing
/// log. `None` means no binding matched (fell through to legacy or
/// an empty prompt).
///
/// **Every non-empty returned prompt is prefixed with
/// `BASELINE_CORRECTION`** so factual cleanups (self-corrections,
/// stutter collapse, obvious mis-transcriptions, grammar) apply
/// uniformly across all modes. Only when auto-format is OFF do we
/// return empty — that path produces truly the raw transcript output for
/// users who want unmodified text.
#[cfg(test)]
mod prompt_resolution_tests {
    use super::*;

    fn forced_binding() -> ModeBinding {
        ModeBinding {
            id: "mode-test".into(),
            name: "Test mode".into(),
            system_prompt: "Rewrite as a concise note.".into(),
            apps: Vec::new(),
            is_default: false,
            hotkey: "Ctrl+Shift+T".into(),
            sound_preset: "default".into(),
            language: String::new(),
        }
    }

    #[test]
    fn forced_mode_cannot_bypass_disabled_auto_format() {
        let state = PopoState::default();
        state.mode_bindings.lock().unwrap().push(forced_binding());

        let (prompt, matched) =
            resolve_effective_prompt(&state, Some("Notepad"), Some("mode-test"));

        assert!(prompt.is_empty());
        assert!(matched.is_none());
    }

    #[test]
    fn forced_mode_still_applies_when_auto_format_is_enabled() {
        let state = PopoState::default();
        *state.auto_format_enabled.lock().unwrap() = true;
        state.mode_bindings.lock().unwrap().push(forced_binding());

        let (prompt, matched) =
            resolve_effective_prompt(&state, Some("Notepad"), Some("mode-test"));

        assert!(prompt.starts_with(BASELINE_CORRECTION));
        assert!(prompt.ends_with("Rewrite as a concise note."));
        assert_eq!(matched, Some(("mode-test".into(), "Test mode".into())));
    }

    #[test]
    fn tier_selection_follows_the_three_tier_rule() {
        use gcp::transcribe_live::TranscribeMode;
        let state = PopoState::default();

        // Auto-format off: VERBATIM regardless of prompt.
        assert_eq!(select_transcribe_mode(&state, ""), TranscribeMode::Verbatim);

        *state.auto_format_enabled.lock().unwrap() = true;
        // On + empty prompt (the Auto mode): SMART.
        assert_eq!(select_transcribe_mode(&state, "   "), TranscribeMode::Smart);
        // On + prompt: VERBATIM, because Flash-Lite owns formatting.
        assert_eq!(
            select_transcribe_mode(&state, "Format as an email."),
            TranscribeMode::Verbatim
        );
    }

    #[test]
    fn recovery_resolution_falls_back_when_the_saved_mode_was_deleted() {
        // Recovery passes the journal's mode id as a forced mode. If the
        // user deleted that mode since, resolution must fall through to
        // the app binding / default rather than dropping formatting.
        let state = PopoState::default();
        *state.auto_format_enabled.lock().unwrap() = true;
        let mut default_mode = forced_binding();
        default_mode.id = "mode-default".into();
        default_mode.is_default = true;
        state.mode_bindings.lock().unwrap().push(default_mode);

        let (_, matched) = resolve_effective_prompt(&state, Some("Zed"), Some("mode-deleted"));
        assert_eq!(matched.map(|(id, _)| id).as_deref(), Some("mode-default"));
    }

    #[test]
    fn prompt_echo_needs_a_long_enough_overlap() {
        let prompt = "Format the transcript as a professional email with a greeting.";
        assert!(is_prompt_echo(
            "Format the transcript as a professional email",
            prompt
        ));
        // Short genuine speech that happens to appear in the prompt.
        assert!(!is_prompt_echo("email", prompt));
        assert!(!is_prompt_echo("Please send the report today", prompt));
        assert!(!is_prompt_echo("anything at all here", ""));
    }

    #[test]
    fn dictation_limit_warns_then_stops_at_two_hours() {
        let s = |secs| Duration::from_secs(secs);
        // Well past the old 9-minute cap and the server's 3:42 turn.
        assert_eq!(dictation_limit(s(9 * 60)), DictationLimit::Within);
        assert_eq!(dictation_limit(s(7_139)), DictationLimit::Within);
        assert_eq!(dictation_limit(s(7_140)), DictationLimit::Warn);
        assert_eq!(dictation_limit(s(7_199)), DictationLimit::Warn);
        assert_eq!(dictation_limit(s(7_200)), DictationLimit::Stop);
        // The journal must hold the whole of the longest dictation.
        assert!(
            MAX_DICTATION.as_secs() < audio::recovery::MAX_JOURNAL_SECONDS,
            "a dictation could outlast its recovery copy"
        );
    }

    /// Push `n` samples the way the audio callback does: ring and counter
    /// updated under one lock, ring capped at `cap`. Each sample's value
    /// is its absolute index, so readers can check order and coverage.
    fn push_indexed(
        ring: &Mutex<VecDeque<f32>>,
        diag: &crate::audio::capture::CaptureDiagnostics,
        n: usize,
        cap: usize,
    ) {
        let mut g = ring.lock().unwrap();
        let start = diag.samples_written.load(Ordering::Relaxed);
        for i in 0..n as u64 {
            if g.len() >= cap {
                g.pop_front();
            }
            g.push_back((start + i) as f32);
        }
        diag.samples_written.fetch_add(n as u64, Ordering::Relaxed);
    }

    #[test]
    fn forwarder_and_tail_flush_read_a_long_stream_exactly_once() {
        // Regression test for the 3-minute truncation. The ring holds 1 s
        // of 48 kHz audio and is wrapped ~40 times; the old index-based
        // reader stopped for good after the first wrap.
        let ring = Mutex::new(VecDeque::new());
        let diag = crate::audio::capture::CaptureDiagnostics::new();
        let sent = std::sync::atomic::AtomicUsize::new(0);
        let cap = 48_000;
        let mut read: Vec<f32> = Vec::new();

        // ~40 s in 480-frame callbacks, read every 100 ms like the
        // forwarder, with odd-sized bursts so alignment is exercised.
        for tick in 0..400u64 {
            for _ in 0..10 {
                push_indexed(&ring, &diag, 480 + (tick % 3) as usize, cap);
            }
            read.extend(take_unsent_samples(&ring, &diag, &sent, 48_000, true));
        }
        // Release: the unaligned tail flush takes whatever is left.
        push_indexed(&ring, &diag, 7, cap);
        read.extend(take_unsent_samples(&ring, &diag, &sent, 48_000, false));

        let total = diag.samples_written.load(Ordering::Relaxed);
        assert_eq!(read.len() as u64, total, "every sample read");
        for (i, v) in read.iter().enumerate() {
            assert_eq!(*v, i as f32, "sample {i} out of order or duplicated");
        }
        // Nothing left: a second flush must not resend anything.
        assert!(take_unsent_samples(&ring, &diag, &sent, 48_000, false).is_empty());
    }

    #[test]
    fn aligned_reads_hold_back_only_a_partial_resampler_block() {
        let ring = Mutex::new(VecDeque::new());
        let diag = crate::audio::capture::CaptureDiagnostics::new();
        let sent = std::sync::atomic::AtomicUsize::new(0);
        push_indexed(&ring, &diag, 100, 1_000);
        // 48 kHz block is 3 samples: 99 now, the last 1 waits.
        assert_eq!(
            take_unsent_samples(&ring, &diag, &sent, 48_000, true).len(),
            99
        );
        assert_eq!(
            take_unsent_samples(&ring, &diag, &sent, 48_000, false).len(),
            1
        );
    }

    #[test]
    fn failure_copy_leads_with_reassurance_only_when_saved() {
        let saved = transcription_failure_message("Network down.", true);
        assert!(saved.starts_with("Recording saved."));
        assert!(saved.ends_with("Network down."));
        assert_eq!(
            transcription_failure_message("Network down.", false),
            "Network down."
        );
    }
}

fn resolve_effective_prompt(
    state: &PopoState,
    app_name: Option<&str>,
    forced_mode_id: Option<&str>,
) -> (String, Option<(String, String)>) {
    // Auto-format is a strict master switch. No default, app-bound,
    // switcher-selected, or per-mode-hotkey prompt may bypass it.
    let auto_format_on = state
        .auto_format_enabled
        .lock()
        .map(|g| *g)
        .unwrap_or(false);
    if !auto_format_on {
        if forced_mode_id.is_some() {
            tracing::info!("mode resolution: forced mode ignored because Auto-format is off");
        }
        return (String::new(), None);
    }
    match match_mode(state, app_name, forced_mode_id) {
        Some(found) => (combine_with_baseline(&found.prompt), found.id_name),
        None => (String::new(), None),
    }
}

/// Where a matched mode came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ModeSource {
    /// A mode shortcut, the Quick Switcher, or a recovery's saved mode.
    Forced,
    /// The foreground app is in the mode's app list.
    App,
    Default,
    /// The legacy `auto_format_prompt`.
    Legacy,
}

struct ModeMatch {
    /// `None` for the legacy prompt.
    id_name: Option<(String, String)>,
    /// The mode's own prompt, without `BASELINE_CORRECTION`.
    prompt: String,
    source: ModeSource,
}

/// The mode that applies, by the priority in `resolve_effective_prompt`,
/// ignoring the Auto-format switch.
fn match_mode(
    state: &PopoState,
    app_name: Option<&str>,
    forced_mode_id: Option<&str>,
) -> Option<ModeMatch> {
    let found = |b: &ModeBinding, source| ModeMatch {
        id_name: Some((b.id.clone(), b.name.clone())),
        prompt: b.system_prompt.clone(),
        source,
    };

    // Snapshot bindings once so we drop the lock quickly.

    let bindings: Vec<ModeBinding> = state
        .mode_bindings
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();

    // Priority 1: explicit forced mode from a per-mode hotkey. This
    // wins over app/default selection, but only after the master
    // Auto-format gate above has allowed mode processing.
    if let Some(fid) = forced_mode_id {
        if let Some(m) = bindings.iter().find(|b| b.id == fid) {
            tracing::info!(
                "mode resolution: forced via hotkey → mode {:?} ({})",
                m.name,
                m.id
            );
            return Some(found(m, ModeSource::Forced));
        }
        tracing::warn!(
            "mode resolution: forced_mode_id {fid:?} didn't match any binding; falling through"
        );
    }

    // Priority 2: app-specific match.
    if let Some(app) = app_name {
        let app_lower = app.to_lowercase();
        let mut first_match: Option<&ModeBinding> = None;
        let mut second_match: Option<&ModeBinding> = None;
        for b in bindings.iter() {
            if b.apps.iter().any(|a| a.to_lowercase() == app_lower) {
                if first_match.is_none() {
                    first_match = Some(b);
                } else if second_match.is_none() {
                    second_match = Some(b);
                    break;
                }
            }
        }
        if let Some(first) = first_match {
            if let Some(second) = second_match {
                tracing::warn!(
                    "mode resolution: app {app:?} matches both {:?} and {:?} — using first",
                    first.name,
                    second.name
                );
            } else {
                tracing::info!("mode resolution: app {app:?} → mode {:?}", first.name);
            }
            return Some(found(first, ModeSource::App));
        }
    }

    // Priority 3: default mode.
    if let Some(def) = bindings.iter().find(|b| b.is_default) {
        tracing::info!(
            "mode resolution: no app match for {:?} → default mode {:?}",
            app_name.unwrap_or("<unknown>"),
            def.name
        );
        return Some(found(def, ModeSource::Default));
    }

    // Priority 4: legacy fallback.
    let legacy = state
        .auto_format_prompt
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    if !legacy.is_empty() {
        tracing::info!(
            "mode resolution: falling back to legacy auto_format_prompt for app {:?}",
            app_name.unwrap_or("<unknown>")
        );
        return Some(ModeMatch {
            id_name: None,
            prompt: legacy,
            source: ModeSource::Legacy,
        });
    }
    None
}

/// Baseline transcript cleanup rules that prefix EVERY mode prompt
/// when `auto_format` is on. Ensures basic quality fixes happen
/// regardless of whether the user's in Casual / Code / Email / etc.
///
/// Design goals:
///   - Conservative: never invents content, never paraphrases
///     beyond fixing obvious errors.
///   - Mode-orthogonal: doesn't force formality, doesn't add
///     structure. Every mode's specific instructions still apply
///     on top.
///   - Concise + directive: short numbered rules, no example
///     parade. The model follows principles better than it
///     imitates examples.
///
/// Exposed as `pub const` so a future settings page / mode editor
/// could show these rules to users who want to understand what
/// popo's doing to their transcript.
pub const BASELINE_CORRECTION: &str = concat!(
    "Read the raw transcript with these rules, then follow the mode's ",
    "instructions below.\n\n",
    "1. Honor self-corrections. If the speaker overrides an earlier ",
    "statement (with cues like \"sorry\", \"actually\", \"no wait\", ",
    "\"I meant\"), keep only the final corrected version.\n",
    "2. Remove filler words, stutters, repetitions and false starts.\n",
    "3. Correct a mis-transcription only when the context makes the ",
    "intended word unambiguous.\n",
    "4. Fix grammar, capitalisation and punctuation.\n",
    "5. Keep the meaning and every fact. Never add information the speaker ",
    "did not give. The mode's instructions decide how much to reword.\n\n",
    "Mode instructions:\n\n"
);

/// Prepend `BASELINE_CORRECTION` to a mode's system prompt, unless
/// the mode prompt is empty/whitespace — in which case return empty
/// (preserves the auto-format-off / no-binding-matched semantics of
/// "no prompt at all").
fn combine_with_baseline(mode_prompt: &str) -> String {
    let trimmed = mode_prompt.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    format!("{BASELINE_CORRECTION}{trimmed}")
}

/// Look up a mode's `sound_preset` by id. Returns "default" when
/// the mode doesn't exist in bindings or has no preset set — never
/// returns empty, so pill sound-effect emitters always have a
/// canonical string to ship in the event payload.
fn resolve_sound_preset(state: &PopoState, mode_id: Option<&str>) -> String {
    let Some(id) = mode_id else {
        return "default".to_string();
    };
    let bindings = state
        .mode_bindings
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    bindings
        .iter()
        .find(|b| b.id == id)
        .map(|b| b.sound_preset.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "default".to_string())
}

// ── Cancel recording (ESC hotkey) ───────────────────────

/// Register the ESC shortcut with the global-shortcut plugin.
/// Idempotent: if the manager fails because it's already registered,
/// we log and carry on (the handler still fires fine either way).
pub(crate) fn register_cancel_hotkey(app: &AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if let Err(e) = app.global_shortcut().register(cancel_hotkey()) {
        // Non-fatal: recording still works without ESC-cancel, the
        // user just has to wait for the natural release.
        tracing::warn!("failed to register ESC cancel shortcut: {e}");
    } else {
        tracing::debug!("ESC cancel shortcut registered");
    }
}

/// Unregister the ESC shortcut so it stops claiming the ESC key
/// globally when no recording is active. Called from on_release /
/// on_cancel / any terminal branch.
pub(crate) fn unregister_cancel_hotkey(app: &AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if let Err(e) = app.global_shortcut().unregister(cancel_hotkey()) {
        // Likely wasn't registered; safe to ignore.
        tracing::debug!("ESC cancel unregister (ignored): {e}");
    }
}

/// Abort the active recording + discard any in-flight transcription.
/// Triggered by ESC during a recording. Differs from on_release:
///   - Skips the transcribe + paste pipeline entirely.
///   - Restores the user's original clipboard (nothing new to paste).
///   - Shows a brief "Cancelled" hint above the pill, then sleeps.
///   - Aborts the in-flight turn so Google stops billing.
pub(crate) async fn on_cancel(app: &AppHandle) -> anyhow::Result<()> {
    // Take the session. If there's nothing to cancel, just make sure
    // ESC is no longer registered and return.
    let session_opt = {
        let state = app.state::<PopoState>();
        let mut g = state
            .inner()
            .recording
            .lock()
            .expect("PopoState mutex poisoned");
        g.take()
    };
    let Some(session) = session_opt else {
        unregister_cancel_hotkey(app);
        return Ok(());
    };

    // Stop waveform + audio capture immediately.
    session.running.store(false, Ordering::Relaxed);
    // (cpal::Stream drops at end of scope when we move out of `session`.)

    // Destructure out just the fields we need to move/use. Doing this
    // in one shot avoids partial-move errors when we later access
    // `prev_clipboard` after taking `relay` + `chunk_forwarder`.
    let RecordingSession {
        relay,
        chunk_forwarder,
        prev_clipboard,
        journal,
        ..
    } = session;

    // An explicit cancel means "throw this away", not "save it for later".
    finish_journal(app, journal, audio::recovery::JournalOutcome::Discard);

    // Close every socket so Google stops billing for a dictation the
    // user explicitly cancelled.
    if let Some(forwarder) = chunk_forwarder {
        forwarder.abort();
    }
    if let Some(relay) = relay {
        relay.abort().await;
    }

    // Restore the user's original clipboard — we haven't written the
    // transcript yet, so there's nothing "sticky" to worry about, but
    // we might have nudged it earlier in some edge cases.
    if let Some(prev) = prev_clipboard.as_ref() {
        let _ = focus::set_clipboard_text(prev);
    }

    unregister_cancel_hotkey(app);
    tracing::info!("recording cancelled via ESC");

    // Visual feedback: info-severity tooltip "Cancelled", brief hold.
    let _ = app.emit_to(
        "pill",
        "pill:state:error",
        ErrorPayload::info("cancelled", "Cancelled"),
    );
    tokio::time::sleep(Duration::from_millis(700)).await;
    let _ = app.emit_to("pill", "pill:state:sleep", ());
    Ok(())
}

/// Spawn a background task that reads NEW samples from the ring buffer every
/// ~100ms, resamples to 16 kHz, converts to PCM16 bytes, and sends them to
/// the active StreamingRecognize session via the mpsc sender.
///
/// The task runs until `running` is flipped to false (on hotkey release).
// ── Snippet expansion ─────────────────────────────────────────────
//
// Post-dictation substitution: scan the transcript for any snippet's
// `trigger` word and replace it with the snippet's `value`. Rules:
//
//   • Whole-word only. A trigger matches only when surrounded by
//     non-letter/non-digit characters (including start/end of text).
//     So a snippet with trigger="addr" matches "addr" in "my addr"
//     but NOT inside "address" or "readdr". Uses Unicode letter/
//     digit classes via char::is_alphanumeric so Hindi / Telugu
//     triggers work correctly.
//
//   • Case-insensitive match, case-preserving replace:
//       addr   → hello, world
//       Addr   → Hello, world   (title-case preserved on first char)
//       ADDR   → HELLO, WORLD   (all-caps uppercased whole value)
//
//   • Every occurrence is replaced. Single pass over the original
//     text, so if a snippet's VALUE contains another trigger we
//     don't recursively expand (prevents infinite loops).
//
//   • Longest trigger wins when two triggers would match starting
//     at the same position (e.g. "email" vs "emailaddress").
//
// Returns the transformed transcript and the list of snippet ids
// that actually expanded at least once.

/// Result of `expand_snippets`: the new text + which snippets hit.
///
/// `instances` records EVERY expansion that fired (one entry per
/// occurrence) with character offsets into the returned `text`.
/// `matched_ids` is kept as a deduped id list for the
/// `snippets:expanded` frontend event (used to bump usageCount).
pub struct SnippetExpansion {
    pub text: String,
    pub matched_ids: Vec<String>,
    pub instances: Vec<ExpansionInstance>,
}

pub fn expand_snippets(text: &str, snippets: &[SnippetEntry]) -> SnippetExpansion {
    if snippets.is_empty() || text.is_empty() {
        return SnippetExpansion {
            text: text.to_string(),
            matched_ids: Vec::new(),
            instances: Vec::new(),
        };
    }

    // Sort triggers by length desc so "emailaddress" matches before
    // "email" when both are registered.
    let mut sorted: Vec<&SnippetEntry> = snippets.iter().collect();
    sorted.sort_by_key(|s| std::cmp::Reverse(s.trigger.chars().count()));

    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let is_word = |c: char| c.is_alphanumeric() || c == '_';

    let mut out = String::with_capacity(text.len());
    // Track the CHARACTER position inside `out` as we build it, so we
    // can record accurate start/end offsets for each expansion.
    // `out.chars().count()` would be O(n) per step; we maintain it
    // incrementally instead.
    let mut out_char_pos: usize = 0;
    let mut matched_ids: Vec<String> = Vec::new();
    let mut instances: Vec<ExpansionInstance> = Vec::new();
    let mut i = 0usize;

    while i < n {
        let at_boundary = i == 0 || !is_word(chars[i - 1]);
        let mut consumed = 0usize;
        let mut replacement: Option<String> = None;
        let mut matched_id: Option<String> = None;

        if at_boundary {
            for entry in &sorted {
                let trigger_chars: Vec<char> = entry.trigger.chars().collect();
                let tlen = trigger_chars.len();
                if tlen == 0 || i + tlen > n {
                    continue;
                }
                // Case-insensitive compare via .to_lowercase().
                let matches = trigger_chars
                    .iter()
                    .zip(chars[i..i + tlen].iter())
                    .all(|(a, b)| {
                        let al: String = a.to_lowercase().collect();
                        let bl: String = b.to_lowercase().collect();
                        al == bl
                    });
                if !matches {
                    continue;
                }
                let right_ok = i + tlen == n || !is_word(chars[i + tlen]);
                if !right_ok {
                    continue;
                }
                let actual: String = chars[i..i + tlen].iter().collect();
                let propagated = propagate_case(&actual, &entry.value);
                replacement = Some(propagated.clone());
                consumed = tlen;
                matched_id = Some(entry.id.clone());
                // Record the expansion inline. `trigger` captures the
                // transcript-side spelling ("Addr") since that's what
                // the user literally said. `end_char` is patched in
                // once we know the replacement's length (below).
                instances.push(ExpansionInstance {
                    snippet_id: entry.id.clone(),
                    trigger: actual,
                    value: propagated,
                    start_char: out_char_pos,
                    end_char: 0,
                });
                break;
            }
        }

        if let (Some(rep), Some(id)) = (replacement, matched_id) {
            let rep_len = rep.chars().count();
            out.push_str(&rep);
            // Patch the just-pushed instance's end_char with the real
            // end position. Unwrap is safe because we just pushed.
            if let Some(last) = instances.last_mut() {
                last.end_char = out_char_pos + rep_len;
            }
            out_char_pos += rep_len;
            if !matched_ids.contains(&id) {
                matched_ids.push(id);
            }
            i += consumed;
        } else {
            out.push(chars[i]);
            out_char_pos += 1;
            i += 1;
        }
    }

    SnippetExpansion {
        text: out,
        matched_ids,
        instances,
    }
}

/// Mirror the case of `source` onto `target`:
///   - source ALL UPPERCASE  → uppercase `target`
///   - source Title Case     → capitalize `target`'s first letter
///   - otherwise             → leave `target` as-authored
fn propagate_case(source: &str, target: &str) -> String {
    let letter_count = source.chars().filter(|c| c.is_alphabetic()).count();
    if letter_count == 0 {
        return target.to_string();
    }

    let all_upper = letter_count > 1
        && source
            .chars()
            .filter(|c| c.is_alphabetic())
            .all(|c| c.is_uppercase());
    if all_upper {
        return target.to_uppercase();
    }

    let first_upper = source
        .chars()
        .find(|c| c.is_alphabetic())
        .map(|c| c.is_uppercase())
        .unwrap_or(false);
    if first_upper {
        let mut chars = target.chars();
        match chars.next() {
            Some(c) => c.to_uppercase().chain(chars).collect(),
            None => String::new(),
        }
    } else {
        target.to_string()
    }
}

// ── Streaming audio to the engine ───────────────────────────────────

/// Take the captured audio the engine has not been sent yet, and mark it
/// as taken.
///
/// `sent` counts input samples since the recording began: an ABSOLUTE
/// position, translated into the ring through
/// `audio::capture::new_samples_offset`. It used to be an index into the
/// ring, compared against the ring's length. The ring stops growing once
/// it holds three minutes, so that comparison went permanently false and
/// every dictation longer than ~3:00 was silently cut off there, with the
/// turn still "succeeding". See ROADMAP / activeContext Session 66.
///
/// Claim-before-send: `sent` advances under the buffer lock, before the
/// caller sends anything. The forwarder and the release-time tail flush
/// both read through here, so they can never take the same samples. If a
/// send then fails, those samples are lost to the live turn, which fails
/// anyway, and the recovery journal still has them.
///
/// `align` cuts the chunk on a resampler block boundary (see
/// `aligned_input_len`) so consecutive chunks resample seamlessly. The
/// final flush passes `false` to take everything.
fn take_unsent_samples(
    samples: &Mutex<VecDeque<f32>>,
    diag: &crate::audio::capture::CaptureDiagnostics,
    sent: &std::sync::atomic::AtomicUsize,
    input_sample_rate: u32,
    align: bool,
) -> Vec<f32> {
    let Ok(ring) = samples.lock() else {
        return Vec::new();
    };
    // Read under the lock: the audio callback updates the ring and this
    // counter while holding it, so the two are always consistent.
    let total = diag.samples_written.load(Ordering::Relaxed);
    let consumed = sent.load(Ordering::Relaxed) as u64;
    if total <= consumed {
        return Vec::new();
    }
    let (offset, lost) = crate::audio::capture::new_samples_offset(consumed, total, ring.len());
    if lost > 0 {
        // Only possible if this reader stalled for longer than the whole
        // ring (minutes). Say so rather than silently skipping.
        tracing::warn!("streaming: {lost} samples dropped by the ring before they were sent");
    }
    let available = ring.len().saturating_sub(offset);
    let take = if align {
        crate::audio::pcm::aligned_input_len(available, input_sample_rate)
    } else {
        available
    };
    sent.store((consumed + lost + take as u64) as usize, Ordering::Relaxed);
    ring.iter().skip(offset).take(take).copied().collect()
}

/// Largest audio frame sent in one message: 800 ms of 16 kHz PCM-16.
/// Keeps a large first tick of buffered audio from becoming one oversized
/// frame that stalls the socket.
const MAX_CHUNK_BYTES: usize = 25_600;

/// Spawn the task that streams audio to the Live API turn every ~100 ms
/// until `running` goes false (release, cancel, or an auto-stop).
fn spawn_chunk_forwarder(
    tx: crate::gcp::relay::RelaySender,
    samples: Arc<Mutex<VecDeque<f32>>>,
    diag: Arc<crate::audio::capture::CaptureDiagnostics>,
    input_sample_rate: u32,
    running: Arc<AtomicBool>,
    sent_count: Arc<std::sync::atomic::AtomicUsize>,
) -> tokio::task::JoinHandle<()> {
    use crate::audio::pcm::{f32_to_pcm16_bytes, resample_to_16k, TARGET_SR};

    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(100));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        let start = std::time::Instant::now();
        let mut chunk_count: u32 = 0;

        while running.load(Ordering::Relaxed) {
            ticker.tick().await;

            let new_samples =
                take_unsent_samples(&samples, &diag, &sent_count, input_sample_rate, true);
            if new_samples.is_empty() {
                continue;
            }

            let resampled = if input_sample_rate as usize == TARGET_SR {
                new_samples
            } else {
                resample_to_16k(&new_samples, input_sample_rate as usize)
            };
            let pcm_bytes = f32_to_pcm16_bytes(&resampled);
            if pcm_bytes.is_empty() {
                continue;
            }

            let mut send_failed = false;
            let mut num_sub_chunks = 0;
            for sub_chunk in pcm_bytes.chunks(MAX_CHUNK_BYTES) {
                num_sub_chunks += 1;
                if tx.send_audio(sub_chunk.to_vec()).await.is_err() {
                    tracing::warn!("transcribe_live: forwarder queue closed, stopping");
                    send_failed = true;
                    break;
                }
            }
            if send_failed {
                break;
            }

            chunk_count += 1;
            if chunk_count == 1 {
                // The visible "real-time streaming is active" signal.
                tracing::info!(
                    "streaming: first chunk sent at +{}ms ({} bytes, {} sub-chunks)",
                    start.elapsed().as_millis(),
                    pcm_bytes.len(),
                    num_sub_chunks
                );
            } else if chunk_count % 10 == 0 {
                tracing::debug!(
                    "streaming: chunk #{chunk_count} sent at +{}ms",
                    start.elapsed().as_millis()
                );
            }
        }

        tracing::info!(
            "streaming: chunk forwarder stopped after {chunk_count} chunks over {}ms",
            start.elapsed().as_millis()
        );
    })
}

fn spawn_waveform_task(
    app: AppHandle,
    running: Arc<AtomicBool>,
    samples: Arc<Mutex<VecDeque<f32>>>,
    sample_rate: u32,
) {
    tauri::async_runtime::spawn(async move {
        // Tiny preroll so the first frames aren't [0; 16] (audio buffer
        // needs a moment to fill after stream.play()).
        tokio::time::sleep(Duration::from_millis(40)).await;

        let mut ticker = tokio::time::interval(Duration::from_millis(40));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        // Voice-detection flag. Once any bar crosses the silence threshold
        // (0.06 RMS-normalized = roughly a clearly-audible consonant), we
        // emit pill:state:active ONCE and stay there until release.
        //
        // Why sticky rather than per-tick toggling: flickering between
        // ready and active during pauses would wash out the waveform's
        // color signal. Brief §2 says the transition is one-way within
        // a session — release is what brings us back to sleep.
        let mut voice_detected = false;
        const VOICE_THRESHOLD: f32 = 0.06;

        // Bar shape, smoothing and noise gate live in the meter.
        let mut meter = processor::BarMeter::new();

        // Silence-detection bookkeeping. Only used in Toggle mode with
        // silence_detection_seconds > 0. `last_voice_at` anchors the
        // countdown; it's reset every time a voiced frame arrives.
        // If `voice_detected` stays false forever (user never speaks),
        // auto-stop never fires — they'd use the hotkey to cancel.
        let mut last_voice_at = std::time::Instant::now();
        let mut auto_stop_fired = false;

        // Long-dictation limit (see MAX_DICTATION). Measured from when
        // this task started, which is within a few ms of the press.
        let recording_started = std::time::Instant::now();
        let mut limit_warned = false;
        let mut last_limit_check = recording_started;

        while running.load(Ordering::Relaxed) {
            ticker.tick().await;

            // Length limit, checked once a second; nothing about it is
            // time-critical to the 40 ms frame.
            if !auto_stop_fired && last_limit_check.elapsed() >= Duration::from_secs(1) {
                last_limit_check = std::time::Instant::now();
                match dictation_limit(recording_started.elapsed()) {
                    DictationLimit::Within => {}
                    DictationLimit::Warn => {
                        if !limit_warned {
                            limit_warned = true;
                            let _ = app.emit_to(
                                "pill",
                                "pill:state:error",
                                ErrorPayload::info(
                                    "dictation_limit_soon",
                                    "1 minute left. This dictation will stop and paste at 2 hours.",
                                ),
                            );
                        }
                    }
                    DictationLimit::Stop => {
                        auto_stop_fired = true;
                        tracing::info!(
                            "long-dictation limit: stopping at {}s",
                            recording_started.elapsed().as_secs()
                        );
                        let app2 = app.clone();
                        let identity = running.clone();
                        tauri::async_runtime::spawn(async move {
                            match release_if_current(&app2, &identity).await {
                                Ok(true) => {
                                    // After the paste, so the hint is the
                                    // last thing on screen. Info severity
                                    // leaves the pill in its sleep state.
                                    let _ = app2.emit_to(
                                        "pill",
                                        "pill:state:error",
                                        ErrorPayload::info(
                                            "dictation_limit_reached",
                                            "Stopped at 2 hours, the longest single dictation. Press the hotkey to keep going.",
                                        ),
                                    );
                                }
                                Ok(false) => {}
                                Err(e) => tracing::error!("long-dictation stop failed: {e:?}"),
                            }
                        });
                        continue;
                    }
                }
            }
            // Fixed bars: loudness sets the height, the spectrum sets
            // the shape (see audio::processor). Voice detection uses the
            // loudest level of the last 640 ms, as before.
            let frame = meter.tick(&samples, sample_rate);
            let bars = frame.bars;
            let voiced = frame.recent_peak > VOICE_THRESHOLD;

            // Flip to active state on first voiced frame.
            if !voice_detected && voiced {
                voice_detected = true;
                let _ = app.emit_to("pill", "pill:state:active", ());
            }

            // Refresh the silence countdown anchor every voiced frame.
            if voiced {
                last_voice_at = std::time::Instant::now();
            }

            let _ = app.emit_to("pill", "pill:waveform", WaveformPayload { bars });

            // Auto-stop: only after voice was first detected, only in
            // Toggle mode, only if silence_detection_seconds > 0.
            // Fire exactly once per session; subsequent ticks no-op.
            if voice_detected && !auto_stop_fired {
                let state = app.state::<PopoState>();
                let mode = state
                    .inner()
                    .recording_mode
                    .lock()
                    .map(|g| *g)
                    .unwrap_or(RecordingMode::PushToTalk);
                let silence_secs = state
                    .inner()
                    .silence_detection_seconds
                    .lock()
                    .map(|g| *g)
                    .unwrap_or(0);

                if mode == RecordingMode::Toggle && silence_secs > 0 {
                    let elapsed = last_voice_at.elapsed().as_secs() as u32;
                    if elapsed >= silence_secs {
                        auto_stop_fired = true;
                        tracing::info!("silence auto-stop: {silence_secs}s elapsed in toggle mode");
                        let app2 = app.clone();
                        let identity = running.clone();
                        tauri::async_runtime::spawn(async move {
                            // Identity-checked: never stop a newer
                            // recording the user started in the meantime.
                            if let Err(e) = release_if_current(&app2, &identity).await {
                                tracing::error!("silence auto-stop release failed: {e:?}");
                            }
                        });
                    }
                }
            }
        }
    });
}

// ── Release ──────────────────────────────────────────────────────────

async fn on_release(app: &AppHandle) -> anyhow::Result<()> {
    release_session(app, None).await.map(|_| ())
}

/// Release the recording, but only if it is still the one identified by
/// `running` (its `RecordingSession::running` Arc).
///
/// Used by the auto-stops in the waveform task (silence, and the
/// long-dictation limit). They fire from a task that belongs to ONE
/// recording; if the user released and pressed again in between, a plain
/// `on_release` would stop the NEW recording. Returns whether it released.
async fn release_if_current(app: &AppHandle, running: &Arc<AtomicBool>) -> anyhow::Result<bool> {
    release_session(app, Some(running)).await
}

/// Shared body of `on_release` and `release_if_current`. Returns whether a
/// recording was taken and released.
async fn release_session(
    app: &AppHandle,
    identity: Option<&Arc<AtomicBool>>,
) -> anyhow::Result<bool> {
    // Take the session out of the Mutex ASAP so we don't hold the lock
    // across the awaits below. Extract only the Send-safe fields we need
    // for the rest of the flow — this keeps the spawned future Send
    // (cpal::Stream is wrapped in SafeStream but still best kept local).
    let (
        samples,
        sample_rate,
        started_at_ms,
        foreground_hwnd,
        prev_clipboard,
        pcm_snapshot,
        relay,
        chunk_forwarder,
        sent_count,
        app_name,
        app_icon_b64,
        format_plan,
        matched_mode_id,
        press_language,
        capture_diag,
        journal,
    ) = {
        let session_opt = {
            let state = app.state::<PopoState>();
            let mut g = state
                .inner()
                .recording
                .lock()
                .expect("PopoState mutex poisoned");
            // An identity-checked release (auto-stop) takes the session
            // only if it is still the recording that asked. The check and
            // the take happen under one lock, so a new press cannot slip
            // in between them.
            if let Some(id) = identity {
                if !g.as_ref().is_some_and(|rec| Arc::ptr_eq(&rec.running, id)) {
                    // A different recording owns the slot now. Leave it,
                    // and leave its ESC hotkey registered.
                    return Ok(false);
                }
            }
            g.take()
        };
        let Some(session) = session_opt else {
            // Stray release (no matching press). ESC might still be
            // registered from a previous race; clear it defensively.
            unregister_cancel_hotkey(app);
            return Ok(false);
        };

        // Stop the waveform task first so we don't emit bars during processing.
        session.running.store(false, Ordering::Relaxed);
        // Stream drops at end of this block (partial-move of the fields
        // below leaves the rest of the session to fall out of scope).
        // cpal's callback thread stops when the stream drops.
        //
        // IMPORTANT: capture the PCM snapshot HERE, inside the block,
        // so we drain the buffer at the exact moment audio stops flowing.
        // Doing it later (after async transcription) risks reading a
        // modified buffer or missing the lock window.
        let pcm_snapshot: Vec<f32> = session
            .samples
            .lock()
            .map(|g| g.iter().copied().collect())
            .unwrap_or_default();
        (
            session.samples,
            session.sample_rate,
            session.started_at_ms,
            session.foreground_hwnd,
            session.prev_clipboard,
            pcm_snapshot,
            session.relay,
            session.chunk_forwarder,
            session.sent_count,
            session.app_name,
            session.app_icon_b64,
            session.format_plan,
            session.matched_mode_id,
            session.language,
            session.capture_diag,
            session.journal,
        )
    };

    // The recording has ended — ESC cancel is no longer meaningful.
    // Release it so the user's ESC key is free for their focused app
    // during the paste + any downstream UI work.
    unregister_cancel_hotkey(app);

    // ── Pre-API guards ──────────────────────────────────────────────────
    //
    // Three protections run BEFORE any paid transcription API activity:
    //
    //   1. Minimum recording duration (400 ms). Accidental hotkey taps
    //      never reach the API.
    //   2. Minimum audio amplitude (max |sample| >= 0.02, ~ -34 dBFS).
    //      Sessions held in silence (muted mic, hotkey stuck) are
    //      rejected without charge.
    //   3. Any active streaming handle is `abort()`ed — drops the
    //      send side so GCP half-closes and stops billing, and cancels
    //      the response collector so we don't wait on a transcript we
    //      don't want.
    //
    // These guards ALSO prevent a known model misbehavior: when
    // audio is mostly silence AND custom_prompt_config is set, the
    // model can hallucinate the prompt text itself as the returned
    // transcript (the prompt-echo bug). We double-guard against that
    // below with a post-transcript check, but skipping the API call
    // entirely is the cleanest fix for the common case.
    let duration_ms = unix_now_ms().saturating_sub(started_at_ms);
    // Peak over the WHOLE recording. `pcm_snapshot` is only what the ring
    // still holds (the last three minutes), so on its own it would reject
    // a long dictation that happened to end in a quiet stretch. The
    // capture diagnostics track the boosted peak of every callback.
    let max_amp: f32 = pcm_snapshot
        .iter()
        .copied()
        .fold(capture_diag.peak_post_agc(), |a, s| a.max(s.abs()));
    const MIN_DURATION_MS: u64 = 400;
    // Session 48 — retuned for the 8× fixed input boost added to
    // `audio::capture`. Real signals are now post-boost, so the
    // threshold can go up without rejecting quiet built-in mics:
    //
    //   Built-in mic raw peak 0.001 → boosted 0.008  (passes 0.005)
    //   Built-in mic raw peak 0.0005 → boosted 0.004 (just under)
    //   Muted mic raw peak ~0.0001 → boosted 0.0008 (correctly rejected)
    //
    // 0.005 (~-46 dBFS post-boost) is comfortably above the noise
    // floor for muted-mic / hotkey-on-desk cases while still
    // accepting the realistic dictation envelope.
    const MIN_AMPLITUDE: f32 = MIN_SPEECH_AMPLITUDE;
    let too_short = duration_ms < MIN_DURATION_MS;
    let too_quiet = max_amp < MIN_AMPLITUDE;

    if too_short || too_quiet {
        // Pull diagnostics so the error message can name the device
        // and report what the audio callback ACTUALLY saw. Lets the
        // user tell at a glance whether the issue is "hotkey tapped
        // too fast" vs "selected mic delivered no audio". Session 43.
        let cb_count = capture_diag.callbacks.load(Ordering::Relaxed);
        let samples_count = capture_diag.samples_written.load(Ordering::Relaxed);
        let peak_pre = capture_diag.peak_pre_agc();
        let peak_post = capture_diag.peak_post_agc();
        let stream_error_kind = capture_diag.stream_error_kind();
        tracing::info!(
            "on_release: skipping transcribe (duration={}ms max_amp={:.4} too_short={} too_quiet={}) | callbacks={} samples_written={} peak_raw={:.4} peak_boosted={:.4} stream_error={:?}",
            duration_ms,
            max_amp,
            too_short,
            too_quiet,
            cb_count,
            samples_count,
            peak_pre,
            peak_post,
            stream_error_kind
        );
        // Close the turn cleanly so Google stops billing, without
        // waiting for a transcript we already know we don't want.
        if let Some(forwarder) = chunk_forwarder {
            forwarder.abort();
        }
        if let Some(relay) = relay {
            relay.abort().await;
        }
        // Too short or silent: retrying later would fail the same way.
        finish_journal(app, journal, audio::recovery::JournalOutcome::Discard);

        let payload = if let Some(kind) = stream_error_kind {
            ErrorPayload::microphone(kind)
        } else if too_short {
            ErrorPayload::info("recording_too_short", "Too short. Hold the hotkey longer.")
        } else if cb_count == 0 {
            ErrorPayload::microphone_no_data()
        } else {
            ErrorPayload::error(
                "mic_too_quiet",
                "No speech detected. Unmute your microphone or pick another in Settings.",
            )
        };
        let _ = app.emit_to("pill", "pill:state:error", payload);
        tokio::time::sleep(Duration::from_millis(900)).await;
        let _ = app.emit_to("pill", "pill:state:sleep", ());
        return Ok(true);
    }

    // Resolve the custom_prompt once so we can use it for the
    // post-transcript prompt-echo guard below. (The streaming path
    // already baked this into the stream at on_press time; the batch
    // fallback paths resolve it locally for the API call. We only
    // need it here for the echo check.)
    //
    // Uses the same per-app resolver as on_press so per-mode app
    // bindings apply consistently on the batch-fallback path.
    //
    // The press-time plan, not a fresh resolution: the transcription
    // mode was chosen from it, and the two must agree.
    let effective_prompt_for_guard: String = format_plan.prompt.clone();
    let format_plan_provider: String = format_plan.provider.clone();

    // Pill: processing
    let _ = app.emit_to("pill", "pill:state:processing", ());

    // Text selected in the target app turns this dictation into an
    // instruction about it. Read while transcription runs, so it adds no wait.
    let voice_edit_on = app
        .state::<PopoState>()
        .inner()
        .voice_edit
        .lock()
        .map(|g| *g)
        .unwrap_or(true);
    // An app that can't be identified (an elevated one, say) is treated as a
    // terminal.
    let editable_app = app_name.as_deref().filter(|name| !is_terminal(name));
    let editor_only = editable_app.is_some_and(has_built_in_terminal);
    let can_edit = voice_edit_on && relay.is_some() && editable_app.is_some();
    let selection_task = can_edit.then(|| {
        let prev = prev_clipboard.clone();
        tauri::async_runtime::spawn(async move {
            focus::selection::read(foreground_hwnd, prev.as_deref(), editor_only).await
        })
    });

    // ── Transcribe ───────────────────────────────────────────────────────
    //
    // Two paths, and no batch fallback (Session 65):
    //   A) A Live API socket is attached → stop the forwarder, flush the
    //      tail, send activityEnd, collect the final transcript.
    //   B) No socket. GCP not configured → paste the setup hint. GCP
    //      configured → the socket failed to open; fail closed.
    //
    // A failure on either real path KEEPS the recovery journal so the
    // recording can be transcribed later from History (ROADMAP #5).
    // Every other outcome discards it.

    // The journal, kept after a successful transcription when Store audio
    // is on: it is the only complete copy of a long recording, and it is
    // encoded to Opus after the paste. Every exit path that does not
    // store it must hand it to `finish_journal`.
    let mut stored_journal: Option<audio::recovery::JournalHandle> = None;

    let (transcript, used_fake) = match relay {
        Some(relay) => {
            // Live API path. There is no second transport: the old batch
            // `Recognize` fallback is gone, so a failure here fails
            // closed with a real message rather than silently degrading.
            let finish_start = std::time::Instant::now();

            // 1. Let the chunk forwarder observe `running == false` and
            //    stop. It ticks at 100ms, so 150ms covers worst case
            //    plus one final send. Session 27 tightened this from
            //    500ms, which was adding 300-400ms of dead time to
            //    every release.
            if let Some(mut forwarder) = chunk_forwarder {
                let join_start = std::time::Instant::now();
                let joined = tokio::time::timeout(Duration::from_millis(150), &mut forwarder).await;
                if joined.is_err() {
                    // Never leave it running into the tail flush below.
                    // Samples it already claimed are not re-sent (see
                    // take_unsent_samples), so aborting cannot duplicate
                    // audio; at worst it drops one in-flight chunk.
                    forwarder.abort();
                }
                tracing::info!(
                    "transcribe_live: forwarder joined in {}ms (ok={})",
                    join_start.elapsed().as_millis(),
                    joined.is_ok()
                );
            }

            // 2. Flush whatever the forwarder didn't get to. Through the
            //    same absolute-position reader as the forwarder, so this
            //    is correct however long the recording was.
            {
                let remaining =
                    take_unsent_samples(&samples, &capture_diag, &sent_count, sample_rate, false);
                if !remaining.is_empty() {
                    let resampled = if sample_rate as usize == crate::audio::pcm::TARGET_SR {
                        remaining
                    } else {
                        crate::audio::pcm::resample_to_16k(&remaining, sample_rate as usize)
                    };
                    let pcm_bytes = crate::audio::pcm::f32_to_pcm16_bytes(&resampled);
                    // The relay chunks and paces it like everything else.
                    if let Err(e) = relay.send_audio(pcm_bytes).await {
                        tracing::warn!("transcribe_live: final chunk not sent: {e:#}");
                    }
                }
            }

            // 3. Finish the last segment and join every segment's text.
            let outcome = relay.finish().await.map(|t| {
                tracing::info!(
                    "transcribe_live: {} segment(s), {} words",
                    t.segments,
                    t.text.split_whitespace().count()
                );
                t.text
            });

            match outcome {
                Ok(t) => {
                    tracing::info!(
                        "transcribe_live: transcript returned in {}ms total",
                        finish_start.elapsed().as_millis()
                    );
                    // Transcription succeeded, so there is nothing left to
                    // recover. Everything after this (polish, snippets,
                    // paste) works on the transcript, not the audio.
                    //
                    // Except Store audio: it wants the WHOLE recording, and
                    // the capture ring only holds the last three minutes.
                    // The journal is the complete copy, so it is kept and
                    // encoded after the paste.
                    if store_audio_enabled(app) {
                        stored_journal = journal;
                    } else {
                        finish_journal(app, journal, audio::recovery::JournalOutcome::Discard);
                    }
                    (t, false)
                }
                Err(e) => {
                    let full = format_error_chain(&e);
                    tracing::error!("transcribe_live: turn failed: {full}");
                    let saved = journal.is_some();
                    finish_journal(
                        app,
                        journal,
                        audio::recovery::JournalOutcome::Keep {
                            failure: "Transcription failed".into(),
                        },
                    );
                    let _ = app.emit_to(
                        "pill",
                        "pill:state:error",
                        ErrorPayload::error(
                            "transcribe_failed",
                            transcription_failure_message(&full, saved),
                        ),
                    );
                    tokio::time::sleep(Duration::from_millis(2000)).await;
                    let _ = app.emit_to("pill", "pill:state:sleep", ());
                    return Ok(true);
                }
            }
        }
        None => {
            if let Some(forwarder) = chunk_forwarder {
                forwarder.abort();
            }

            // No socket at release. Either GCP was never configured (in
            // which case the setup hint is the correct, self-teaching
            // output), or the socket failed to open, which is a real
            // error the user needs to see.
            let configured = {
                let st = app.state::<PopoState>();
                let guard = st.inner().gcp.lock().ok();
                guard
                    .as_ref()
                    .and_then(|g| g.as_ref())
                    .map(|(c, _)| c.is_configured())
                    .unwrap_or(false)
            };

            if configured {
                tracing::error!("transcribe_live: no live session available at release");
                let saved = journal.is_some();
                finish_journal(
                    app,
                    journal,
                    audio::recovery::JournalOutcome::Keep {
                        failure: "Couldn't reach the transcription service".into(),
                    },
                );
                let _ = app.emit_to(
                    "pill",
                    "pill:state:error",
                    ErrorPayload::error(
                        "transcribe_failed",
                        transcription_failure_message(
                            "Couldn't reach the transcription service. Check your connection, and that the Vertex AI API is enabled with roles/aiplatform.user granted.",
                            saved,
                        ),
                    ),
                );
                tokio::time::sleep(Duration::from_millis(2000)).await;
                let _ = app.emit_to("pill", "pill:state:sleep", ());
                return Ok(true);
            }

            // Not configured: the setup hint is pasted, and there is no
            // engine to retry against later.
            finish_journal(app, journal, audio::recovery::JournalOutcome::Discard);
            tracing::info!("no GCP config yet — using fake transcribe");
            (gcp::fake_transcribe(&samples).await, true)
        }
    };

    // ── Prompt-echo guard ───────────────────────────────────────────
    //
    // Second layer of defence against prompt-echo hallucination: even
    // after the duration + amplitude guards above, edge cases (half a
    // second of a voiced consonant that didn't quite parse) can make the
    // model echo the prompt. Only meaningful on the real engine path.
    if !used_fake && is_prompt_echo(&transcript, &effective_prompt_for_guard) {
        tracing::warn!("prompt-echo detected; discarding transcript");
        // Nothing worth storing or recovering.
        finish_journal(
            app,
            stored_journal.take(),
            audio::recovery::JournalOutcome::Discard,
        );
        let _ = app.emit_to(
            "pill",
            "pill:state:error",
            ErrorPayload::info("no_speech", "No speech detected"),
        );
        tokio::time::sleep(Duration::from_millis(900)).await;
        let _ = app.emit_to("pill", "pill:state:sleep", ());
        return Ok(true);
    }

    let selected = match selection_task {
        Some(task) => task.await.ok().flatten(),
        None => None,
    };
    if let Some(selected) = selected {
        // The audio is an instruction, not a dictation worth keeping.
        finish_journal(
            app,
            stored_journal.take(),
            audio::recovery::JournalOutcome::Discard,
        );
        finish_voice_edit(
            app,
            VoiceEdit {
                instruction: transcript,
                selected,
                provider: format_plan_provider,
                target_hwnd: foreground_hwnd,
                prev_clipboard,
                app_name,
                mode_id: matched_mode_id,
            },
        )
        .await;
        return Ok(true);
    }

    // The STT transcript before any LLM pass. Kept so the cost estimate
    // bills the speech-to-text call on what the STT model actually
    // emitted, not on Flash-Lite's (often much shorter) rewrite.
    let raw_stt_transcript = transcript.clone();

    // Tier 3 only: Gemini 3.5 Flash-Lite applies the mode prompt. Tiers
    // 1 and 2 return the transcript unchanged. Never on the setup-hint
    // path, which is not a transcript.
    let (transcript, polish) = if used_fake {
        (transcript, Polish::Skipped)
    } else {
        apply_mode_polish(
            app,
            &effective_prompt_for_guard,
            &format_plan_provider,
            transcript,
        )
        .await
    };
    let polish_applied = polish == Polish::Applied;

    // Snippet expansion: replace any trigger words with their values
    // BEFORE the paste. Snippets were pushed from the frontend via
    // cmd_set_snippets and live in PopoState.snippets. This runs
    // locally, is O(text), and never hits the network.
    let snippets_snapshot: Vec<SnippetEntry> = {
        let st = app.state::<PopoState>();
        let guard = st.inner().snippets.lock();
        match guard {
            Ok(g) => g.clone(),
            Err(_) => Vec::new(),
        }
    };
    // `expansion_instances` is the per-session record of every
    // snippet expansion that fired — passed to the SessionPayload
    // so History can highlight the substituted spans.
    let mut expansion_instances: Vec<ExpansionInstance> = Vec::new();
    let transcript = if snippets_snapshot.is_empty() {
        transcript
    } else {
        let expansion = expand_snippets(&transcript, &snippets_snapshot);
        if !expansion.matched_ids.is_empty() {
            tracing::info!(
                "snippets: expanded {} trigger(s), {} occurrence(s): {:?}",
                expansion.matched_ids.len(),
                expansion.instances.len(),
                expansion.matched_ids
            );
            // Notify the frontend so it can bump usageCount on the
            // matched snippets. Non-blocking.
            let _ = app.emit_to("main", "snippets:expanded", &expansion.matched_ids);
        }
        expansion_instances = expansion.instances;
        expansion.text
    };

    // Snapshot the paste-override list so execute() can dispatch to
    // a non-default keystroke for this foreground app if the user
    // has one configured (Feature 1).
    let paste_overrides_snapshot: Vec<PasteOverride> = {
        let st = app.state::<PopoState>();
        st.inner()
            .paste_overrides
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    };

    let restore_clip = app
        .state::<PopoState>()
        .inner()
        .restore_clipboard
        .lock()
        .map(|g| *g)
        .unwrap_or(true);
    let outcome = focus::paste::execute(focus::paste::PasteContext {
        text: transcript.clone(),
        target_hwnd: foreground_hwnd,
        prev_clipboard,
        restore_clipboard: restore_clip,
        target_app_name: app_name.clone(),
        paste_overrides: paste_overrides_snapshot,
    })
    .await;

    let paste_failure = match outcome {
        focus::paste::PasteOutcome::Ok { method } => {
            tracing::info!("paste succeeded via {method:?}");

            // Sound: paste chime if the user has soundEffects on.
            // Uses the same mode's preset as the start ping so the
            // start + end tones feel coherent.
            let sound_on = app
                .state::<PopoState>()
                .inner()
                .sound_effects
                .lock()
                .map(|g| *g)
                .unwrap_or(true);
            if sound_on {
                let preset = resolve_sound_preset(
                    app.state::<PopoState>().inner(),
                    matched_mode_id.as_deref(),
                );
                let _ = app.emit_to(
                    "pill",
                    "pill:sound",
                    serde_json::json!({ "kind": "paste", "preset": preset }),
                );
            }
            None
        }
        focus::paste::PasteOutcome::Failed { reason } => {
            tracing::warn!("paste failed, transcript stays on clipboard: {reason}");
            Some(reason)
        }
    };

    // The session goes to History whether or not the paste landed. Before
    // Session 66 a failed paste left the text only on the clipboard, which
    // after a long dictation (focus has often moved by then) could lose
    // an hour of work to the next copy.
    let now_ms = unix_now_ms();
    let duration_ms = now_ms.saturating_sub(started_at_ms);
    let word_count = transcript.split_whitespace().count();
    // Spend estimate. Gemini 3.5 Transcribe Live bills tokens, not
    // 15-second wall-clock increments, and tier 3 also pays for the
    // Flash-Lite polish call — which the previous code never counted at
    // all. See gcp/cost.rs.
    let cost = gcp::cost::session_cost_usd(
        duration_ms,
        &transcript,
        if polish_applied {
            Some(gcp::cost::PolishUsage {
                system_prompt: &effective_prompt_for_guard,
                raw_transcript: &raw_stt_transcript,
                polished: &transcript,
            })
        } else {
            None
        },
    );
    // What this dictation was transcribed with, decided at press.
    let lang = press_language;
    let session_id = uuid::Uuid::new_v4().to_string();

    // Emitted now, without audio, so the transcript is in History at
    // once. The recording follows in `session:audio` when it is encoded.
    let _ = app.emit_to(
        "main",
        "session:created",
        SessionPayload {
            id: session_id.clone(),
            created_at: started_at_ms,
            duration_ms,
            word_count,
            language: if lang.is_empty() {
                "en-US".into()
            } else {
                lang
            },
            raw_transcript: transcript.clone(),
            gcp_cost_estimate: (cost * 10000.0).round() / 10000.0,
            audio_storage_path: None,
            app_name: app_name.clone(),
            app_icon: app_icon_b64.clone(),
            expanded_snippets: expansion_instances.clone(),
        },
    );

    // Optional audio retention (Settings → Privacy → Store audio), in the
    // background. Encoding is not on the dictation path: in a debug build
    // an 8-minute recording took ~50 s, and the pill stayed busy for all
    // of it after the text had already been pasted.
    if stored_journal.is_some() || store_audio_enabled(app) {
        spawn_store_audio(
            app.clone(),
            session_id,
            stored_journal.take(),
            pcm_snapshot,
            sample_rate,
        );
    }

    match paste_failure {
        None => {
            // Pill: success flash (brief §2: 300ms hold).
            let _ = app.emit_to("pill", "pill:state:success", ());
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        Some(reason) => {
            // Pill: error state (brief §2: 2s hold, border --accent-error).
            let _ = app.emit_to(
                "pill",
                "pill:state:error",
                ErrorPayload::error(
                    "paste_failed",
                    format!("Couldn't paste. Press Ctrl+V, or copy it from History. {reason}"),
                ),
            );
            tokio::time::sleep(Duration::from_millis(2000)).await;
        }
    }

    // Pill: back to ambient sleep.
    let _ = app.emit_to("pill", "pill:state:sleep", ());

    // If we just ran the fake-transcribe path because GCP isn't
    // configured, surface a soft hint above the pill so the user
    // knows this wasn't a real transcription — the pasted string
    // already tells them where to go, and the tooltip reinforces it
    // with a 10s persistent reminder. severity="info" means the
    // pill keeps its sleep state + no Windows toast fires.
    if used_fake {
        let _ = app.emit_to(
            "pill",
            "pill:state:error",
            ErrorPayload::info("gcp_not_configured", gcp::GCP_SETUP_HINT),
        );
    } else if let Polish::Failed(reason) = polish {
        show_notice_once(
            app,
            format!("polish_failed:{reason}"),
            ErrorPayload::info(
                "polish_failed",
                format!("AI formatting failed: {reason}. PoPo pasted the plain transcript."),
            ),
        );
    } else if let Some(notice) = &format_plan.notice {
        show_notice_once(app, notice.key(), notice.payload());
    }

    Ok(true)
}

#[cfg(test)]
mod voice_edit_app_tests {
    use super::{has_built_in_terminal, is_terminal};

    #[test]
    fn terminals_are_never_edited_and_editors_need_a_marked_copy() {
        for name in [
            "Windows Terminal",
            "PowerShell",
            "Mintty",
            "Clion64",
            "IntelliJ IDEA",
        ] {
            assert!(is_terminal(name), "{name}");
        }
        for name in ["Notepad", "Chrome", "Telegram", "Word"] {
            assert!(!is_terminal(name) && !has_built_in_terminal(name), "{name}");
        }
        for name in ["Zed", "VS Code", "Cursor"] {
            assert!(!is_terminal(name) && has_built_in_terminal(name), "{name}");
        }
    }
}

#[cfg(test)]
mod mic_error_payload_tests {
    use super::{ErrorPayload, MicErrorKind};

    #[test]
    fn permission_error_serializes_fixed_settings_action() {
        let value = serde_json::to_value(ErrorPayload::microphone(MicErrorKind::PermissionBlocked))
            .expect("microphone payload should serialize");

        assert_eq!(value["code"], "mic_permission_blocked");
        assert_eq!(value["persistent"], true);
        assert_eq!(value["action"]["kind"], "openMicSettings");
        assert_eq!(value["action"]["label"], "Open settings");
    }

    #[test]
    fn unplugged_error_has_actionable_copy_without_an_ipc_action() {
        let value = serde_json::to_value(ErrorPayload::microphone(MicErrorKind::Unplugged))
            .expect("microphone payload should serialize");

        assert_eq!(value["code"], "mic_unplugged");
        assert!(value["message"]
            .as_str()
            .expect("message should be text")
            .contains("pick another in Settings"));
        assert!(value.get("action").is_none());
        assert!(value.get("persistent").is_none());
    }
}
