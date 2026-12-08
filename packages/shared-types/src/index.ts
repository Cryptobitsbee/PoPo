// @popo/shared-types
//
// Types mirrored between Rust (serialized over Tauri IPC) and the React
// frontend. When a type changes on the Rust side, it must be updated here
// by hand — we intentionally do NOT use ts-rs or similar generators in
// Phase 2 so both sides of the contract are reviewed by humans.

// ----- Pill state ------------------------------------------------------

export type PillState =
  | "sleep"
  | "ready"
  | "active"
  | "processing"
  | "success"
  | "error";

export type PillErrorAction = {
  /** Open the fixed Windows microphone privacy panel. */
  kind: "openMicSettings";
  /** Concise action copy rendered inside the tooltip. */
  label: string;
};

export interface PillErrorPayload {
  code: string;
  message: string;
  /**
   * Visual severity of the pill tooltip.
   *   - `"error"` (default): red-bordered tooltip + flips pill state
   *     to "error" for the duration of the hold.
   *   - `"info"`: neutral-bordered tooltip, does NOT change pill
   *     state. Used for soft hints (e.g. "finish GCP setup to start
   *     dictating") that accompany a normal success flow.
   */
  severity?: "error" | "info";
  /**
   * When true, the tooltip stays visible until the user clicks it or
   * Rust emits `pill:error:clear`. Used for blocking-status
   * notices like "GCP not configured" that should stay on screen
   * until the condition is resolved. When false/omitted the tooltip
   * auto-dismisses after ~10s.
   */
  persistent?: boolean;
  /**
   * Optional reviewed action. Rust sends a closed kind plus label; it never
   * sends an arbitrary URL or Tauri command for the pill to execute.
   */
  action?: PillErrorAction;
}

export interface PillWaveformPayload {
  /** 16 bars, each in 0..1 */
  bars: number[];
}

// ----- Settings --------------------------------------------------------

/** User-tunable preferences that shape the pill + dictation pipeline. */
export interface Settings {
  // Recording
  /** Global hotkey string, e.g. "Ctrl+Shift+Space". */
  hotkey: string;
  /** Push-to-talk holds the key; Toggle flips on first press, off on second. */
  recordingMode: "push-to-talk" | "toggle";
  /** cpal / WebAudio device id. null = follow system default. */
  micDeviceId: string | null;
  /** Auto-stop after N seconds of silence. 0 disables. Applies to Toggle mode. */
  silenceDetectionSeconds: number;

  // Transcription
  /** BCP-47 code, or "auto" for automatic language detection. */
  language: string;
  /** Mode id to use when no override is set. References Mode.id. */
  defaultModeId: string | null;
  /**
   * Master AI-formatting switch, and the tier selector for
   * transcription (see docs/GEMINI_TRANSCRIBE_LIVE.md §3).
   *
   *   - OFF: Gemini 3.5 Transcribe Live runs in VERBATIM mode. Filler
   *     words, stutters and false starts are all preserved. No AI step.
   *   - ON, active mode has no prompt (the stock Auto mode): SMART
   *     transcription. Google removes fillers, resolves spoken
   *     self-corrections, and applies punctuation, capitalisation and
   *     list/number/date formatting inside the transcription pass. Still
   *     no separate AI round trip, so it stays fast.
   *   - ON, active mode has a prompt (Professional, Email, Code, a
   *     translation mode, or any custom mode): VERBATIM transcription
   *     followed by Gemini 3.5 Flash-Lite applying that prompt. When the
   *     selected provider has no credentials, the dictation uses Auto
   *     (SMART) instead and the pill says so (hotkey::plan_format).
   *
   * OFF also means app rules, mode shortcuts and Quick Switcher picks do
   * nothing; the pill says so once when one of them would have applied.
   * Snippets still expand.
   */
  autoFormat: boolean;

  // Paste
  /** Restore the user's previous clipboard contents after paste. */
  restoreClipboard: boolean;
  /**
   * Per-app paste keystroke overrides. When the foreground app at
   * paste time matches one of these entries by `appName` (the same
   * pretty-name that `focus::app_icon::get_app_name` returns —
   * e.g. "VS Code", "Cursor", "Windows Terminal"), Rust sends the
   * configured `keystroke` instead of the default Ctrl+V.
   *
   * Typical use:
   *   - Cursor / VS Code:        Ctrl+Shift+V  (paste-without-formatting)
   *   - Windows Terminal / WSL:  Ctrl+Shift+V
   *   - Some IRC/chat clients:   Shift+Insert
   *
   * Leave empty to use the default everywhere. Matches are
   * case-insensitive on `appName` and first-match-wins.
   */
  pasteOverrides: PasteOverride[];

  // Privacy
  /** If on, the raw PCM is retained alongside the transcript. Default OFF. */
  storeAudio: boolean;
  /** If on, skip Firestore sync for sessions (settings still sync). */
  privacyMode: boolean;

  // Sound
  /** Ping on record start / soft chime on paste. */
  soundEffects: boolean;

  // System
  /**
   * Start PoPo when the user signs in to Windows: an HKCU\Run value for the
   * NSIS install, the MSIX startup task for the Store package (see
   * src-tauri/src/startup.rs). Shown on the setup assistant's last step.
   */
  startAtLogin: boolean;

  // Pill appearance (Session 49 — feature #20)
  /**
   * Pill opacity when in `sleep` state. Range 0.0–1.0.
   * Default 0.78 — the value the pill had hardcoded since the
   * pill was first drafted. The original Session 49 value of 0.18
   * was a typo on my part: I confused it with an older note that
   * mentioned 0.18. The real previous
   * default was always 0.78. Set to 0.0 to make the sleep pill
   * fully invisible (some users want zero visual presence at
   * idle); set lower than 0.78 for quieter ambient presence.
   */
  pillSleepOpacity: number;
  /**
   * Pill opacity when in any non-sleep state (ready / active /
   * processing / success / error). Range 0.0–1.0. Default 1.0.
   * Lower this if the pill feels visually intrusive while
   * dictating (e.g. over fullscreen content).
   */
  pillActiveOpacity: number;
}

export const DEFAULT_SETTINGS: Settings = {
  hotkey: "Ctrl+Shift+Space",
  recordingMode: "push-to-talk",
  micDeviceId: null,
  silenceDetectionSeconds: 3,
  language: "auto",
  defaultModeId: "mode-auto",
  autoFormat: false,
  restoreClipboard: false,
  pasteOverrides: [],
  storeAudio: false,
  privacyMode: false,
  soundEffects: true,
  // A background daemon should start with Windows by default. On first
  // install, lib.rs also turns it on (startup::set_enabled) before the
  // frontend mounts. The setup assistant shows the choice on its last
  // step, and Settings → System → Start at login changes it.
  startAtLogin: true,

  // Pill appearance — see Settings interface for rationale.
  pillSleepOpacity: 0.78,
  pillActiveOpacity: 1.0,
};

/** GCP credentials + project metadata. Configured via Settings → GCP Setup. */
export interface GCPSettings {
  /** Absolute path to the user-selected JSON. The original file remains authoritative and is never copied by popo. */
  serviceAccountJsonPath: string | null;
  projectId: string;
  /** Timestamp (epoch ms) of the last Test Connection click. */
  lastConnectionTest: number | null;
  /** Result of that last test. null = never tested. */
  lastConnectionOk: boolean | null;
  /**
   * Google AI Studio API key (separate from the GCP service account).
   * When set AND `Settings.autoFormat` is on, transcripts are polished
   * through Gemini 3.5 Flash-Lite using the active mode's prompt.
   * Get one free at ai.dev. Stored locally on this machine only —
   * never synced to Firestore (each machine configures its own).
   *
   * `null` / empty with the AI Studio provider: modes with a prompt use
   * Auto (SMART transcription) instead, and the pill says so.
   */
  geminiApiKey: string | null;

  /**
   * Which Gemini provider to use for polish: "vertex" (default) or
   * "aistudio". Chosen here in Settings — popo never auto-detects the
   * provider on the dictation path, so there's no per-paste latency cost.
   *
   * - "vertex":   reuses the GCP service account already configured for
   *   transcription (no separate key), which is why it is the default.
   *   The Vertex AI API must be enabled and the service account needs
   *   `roles/aiplatform.user`. AI Studio keys are NOT accepted by
   *   Vertex, which is why Vertex goes through the service-account OAuth.
   * - "aistudio": uses `geminiApiKey` above (free key from ai.dev).
   *
   * Machine-local like the rest of GCPSettings — never synced.
   */
  geminiProvider: "aistudio" | "vertex";

  /**
   * Vertex AI location (`global`, `us`, or `eu`). Only used when
   * `geminiProvider === "vertex"`. The literal "global" targets the
   * location-agnostic endpoint. Ignored for the AI Studio provider but
   * preserved so switching back to Vertex restores the last region.
   */
  vertexLocation: string;
}

export const DEFAULT_GCP_SETTINGS: GCPSettings = {
  serviceAccountJsonPath: null,
  projectId: "",
  lastConnectionTest: null,
  lastConnectionOk: null,
  geminiApiKey: null,
  geminiProvider: "vertex",
  vertexLocation: "global",
};

// ----- Modes & sessions ------------------------------------------------

export interface Mode {
  id: string;
  name: string;
  systemPrompt: string;
  /**
   * Spoken-language hint while this mode applies: a code from
   * `TRANSCRIBE_LANGUAGE_OPTIONS`, or "auto" to force auto-detect.
   * `undefined` uses `Settings.language`. Sent to Rust as
   * `ModeBinding.language`. A hint only: the speech model still
   * transcribes other languages it hears.
   */
  language?: string;
  /**
   * Legacy and unused: nothing reads it, and the editor no longer shows
   * it. Still written because `firestore.rules` requires it on every
   * mode; a mode's prompt decides its shape.
   */
  outputFormat: "paragraph" | "bullets" | "raw";
  isDefault: boolean;
  usageCount: number;
  createdAt: number;
  /**
   * List of app display names (as returned by `focus::app_icon::
   * get_app_name` — e.g. "VS Code", "Chrome", "Slack") in which
   * this mode should be auto-selected when `Settings.autoFormat`
   * is enabled.
   *
   * Resolution priority at press time:
   *   1. If any mode's `apps` contains the foreground app's
   *      friendly name (case-insensitive), that mode wins.
   *      First match by modes-array order is used when two modes
   *      both claim the same app.
   *   2. Otherwise the mode marked `isDefault === true` is used.
   *
   * Empty / undefined means "not app-scoped" — the mode is only
   * picked when it's the default.
   */
  apps?: string[];
  /**
   * Optional dedicated hotkey for this mode. When registered, pressing
   * this shortcut skips app-based resolution entirely and forces THIS
   * mode for the recording that follows. Release of the shortcut ends
   * the recording (push-to-talk semantics); toggle-mode semantics are
   * preserved from Settings.
   *
   * Format: same as `Settings.hotkey` — "Ctrl+Shift+C", "Alt+F1", etc.
   * Conflicts (two modes with the same hotkey, OR a mode hotkey equal
   * to the main hotkey) are rejected by Rust with a registration error
   * surfaced on save.
   */
  hotkey?: string;
  /**
   * Audio cue played by the pill at record-start + paste-success when
   * this mode is active and Settings → Sound is ON.
   *
   *   - `"default"` — the ascending ping/chime the app shipped with
   *                  (same as existing behavior pre-Session 33).
   *   - `"soft"`    — lower-frequency, longer-decay. Calmer.
   *   - `"chime"`   — two-note triad. Brighter.
   *   - `"bell"`    — higher-pitched single ping.
   *   - `"none"`    — silent. Useful for Code / Focus / Meeting modes.
   *
   * `undefined` inherits `"default"`. The pill's `usePillSound` hook
   * reads the preset from the `pill:sound` event payload and selects
   * the corresponding glide parameters.
   */
  soundPreset?: "default" | "soft" | "chime" | "bell" | "none";
  /**
   * Legacy and unused. Translation is just the mode's prompt: the
   * editor's Translate picker writes a translation prompt, and
   * `translationTarget()` reads the language back out of it. Older
   * modes may still carry this field; nothing reads it.
   */
  translateTo?: string;
}

/**
 * A single snippet expansion that fired for a specific session.
 * Recorded post-transcription, pre-paste: Rust scans the final
 * transcript, notes each matched trigger, and persists these
 * records alongside the session so the History UI can show
 * "this word was expanded from snippet X" in situ.
 *
 * `startChar` / `endChar` are character indices (NOT byte indices,
 * NOT UTF-16 code units) into the final `formattedTranscript` /
 * `rawTranscript` that gets pasted. Counted via Rust's
 * `char_indices()` so Unicode (Hindi, emoji) is safe.
 */
export interface SnippetExpansion {
  /** `Snippet.id` this expansion came from. */
  snippetId: string;
  /**
   * What the user actually said / was transcribed — e.g. if the
   * trigger is "addr" but the model produced "Addr", this holds "Addr".
   */
  trigger: string;
  /** The replacement value that ended up in the paste. */
  value: string;
  /** Character offset (inclusive) of `value` inside the final text. */
  startChar: number;
  /** Character offset (exclusive) of `value` inside the final text. */
  endChar: number;
}

export interface Session {
  id: string;
  createdAt: number;
  durationMs: number;
  wordCount: number;
  language: string;
  modeId?: string;
  rawTranscript: string;
  formattedTranscript?: string;
  audioStoragePath?: string;
  /** Firebase Storage object path resolved on demand with the signed-in SDK. */
  audioCloudPath?: string;
  /** Legacy bearer download URL retained only for pre-hardening sessions. */
  audioDownloadUrl?: string;
  gcpCostEstimate?: number;
  /**
   * Human-readable name of the app the transcript was pasted into
   * (e.g. "Chrome", "VS Code", "Slack"). Resolved on the Rust side
   * from the foreground window's process image path. Used by the
   * history list as the primary chip + by the App filter dropdown.
   */
  appName?: string;
  /**
   * Base64-encoded PNG of the target app's icon. Rendered as a small
   * circle on each SessionRow for at-a-glance context. Typically ~2–5
   * KB; stored inline on the session doc. Missing when icon extraction
   * failed (very rare) — UI falls back to just the app name label.
   */
  appIcon?: string;
  /**
   * When snippet expansion fired during this dictation, each matched
   * expansion is recorded here (trigger word, replacement value,
   * and its character range in the final text). Used by History to
   * label + highlight the expanded segments so users can see what
   * their snippets produced without having to re-read the raw
   * transcript.
   *
   * Optional / may be empty — older sessions created before this
   * field shipped simply render without highlights.
   */
  expandedSnippets?: SnippetExpansion[];
}

// ----- Paste overrides ------------------------------------------------

/**
 * An entry in `Settings.pasteOverrides`. When the foreground app
 * at paste time matches `appName` (case-insensitive), Rust sends
 * `keystroke` instead of Ctrl+V.
 *
 * `keystroke` is a human-readable shortcut string. Accepted tokens:
 *   - Modifiers: Ctrl / Control / Shift / Alt / Win / Meta / Super
 *   - Main key: single letter A-Z, digit 0-9, F1-F24, plus named
 *     keys Space, Enter, Return, Tab, Escape, Backspace, Delete,
 *     Insert, Home, End, PageUp / PgUp, PageDown / PgDn, Up /
 *     UpArrow, Down, Left, Right
 *
 * Examples: "Ctrl+V" (default), "Ctrl+Shift+V",
 * "Shift+Insert", "Alt+Enter".
 */
export interface PasteOverride {
  /**
   * The app's friendly display name. Must exactly match what
   * `focus::app_icon::get_app_name` produces for the window —
   * case-insensitive. When a user picks from the running-apps
   * list this is set automatically; manual entries are typed.
   */
  appName: string;
  /** Keystroke to send. Parsed by Rust into an enigo sequence. */
  keystroke: string;
  /**
   * Optional base64-encoded PNG of the app's icon, captured at
   * pick-time. Persisted on the override entry so the Settings UI
   * can render the icon in the chip even when the app isn't
   * currently running (and therefore absent from the live
   * `cmd_list_running_apps` result).
   *
   * Rust ignores this field — it's pure display data. Manual-entry
   * overrides (typed app names) save without an icon; Settings
   * falls back to the generic app glyph in that case.
   */
  iconBase64?: string;
}

// ----- Running apps (Settings + Modes pickers) -------------------------

/**
 * A currently-running top-level app as reported by
 * `cmd_list_running_apps`. Used by `AppPicker` (Settings paste
 * overrides, Mode editor app bindings). Icon is a base64 PNG
 * when extraction succeeded, or undefined when it didn't
 * (rare — e.g. system processes we couldn't open).
 *
 * The shape is deduped in Rust by friendly `name` — one entry
 * per unique app, not per window. Chrome with 14 windows open
 * still produces a single "Chrome" entry.
 */
export interface RunningApp {
  /** Friendly name (e.g. "Chrome", "VS Code"). Same key used for matching. */
  name: string;
  /** Full .exe path. Kept for tooltips / debug display only. */
  exePath: string;
  /** Window title of the first visible window we saw for this app. */
  title?: string;
  /** Base64-encoded PNG of the app's icon. Displayed in AppPicker rows. */
  iconBase64?: string;
  /**
   * True when the app has at least one visible window right now.
   * Running apps come from `EnumWindows`; `isRunning = false` means
   * the entry came from the Start Menu scan (installed but not
   * currently open). The picker renders not-running rows with
   * slightly softer color so users can tell them apart.
   */
  isRunning: boolean;
}

// ----- Snippets (text expansion) --------------------------------------

/**
 * A user-defined text-expansion entry. When the user dictates the
 * `trigger` word (matched whole-word, case-insensitive, Unicode-aware),
 * the snippet engine substitutes its `value` before pasting.
 *
 * Example: trigger="addr" + value="221B Baker Street, London".
 * The user says "please mail this to my addr today" → pastes
 * "please mail this to my 221B Baker Street, London today".
 *
 * Expansion rules live in Rust (`hotkey::mod::expand_snippets`):
 *   • whole-word only (Unicode letter/number boundaries)
 *   • case-insensitive match, case-preserving replace
 *     (addr→Hello / Addr→Hello / ADDR→HELLO)
 *   • every occurrence is replaced, single pass (no infinite
 *     substitution loops if a value contains a trigger)
 */
export interface Snippet {
  id: string;
  /** Short keyword the user dictates to trigger expansion. */
  trigger: string;
  /** The text that gets pasted in place of the trigger. */
  value: string;
  /**
   * Optional friendly name for the Snippets list when the trigger
   * itself is cryptic (`hmaddr` → label "Home address"). Not used
   * for matching.
   */
  label?: string;
  createdAt: number;
  updatedAt: number;
  /** Incremented each time this snippet expands during a dictation. */
  usageCount: number;
}

// ----- Dictionary (speech adaptation) ---------------------------------

/**
 * A user-defined phrase biased into the speech model.
 * Typical use: proper nouns ("Bengaluru", "Aarav"), technical terms
 * ("ReactJS", "Kubernetes"), brand names, or any word the model
 * mis-transcribes.
 *
 * Passed to Gemini 3.5 Transcribe Live as `customVocabulary`, a plain
 * list of terms with no per-term weight. Up to 1000 entries per
 * session; Google documents best results under about 100. Works with
 * automatic language detection (the old Chirp PhraseSet did not).
 */
export interface DictionaryEntry {
  id: string;
  /** The word or short phrase the model should recognize correctly. */
  phrase: string;
  /**
   * Legacy Chirp PhraseSet boost (0–20). **Ignored since Session 65**:
   * `customVocabulary` has no weight. Kept optional so older stored and
   * synced entries still type-check; never set it on new entries.
   */
  boost?: number;
  createdAt: number;
  /**
   * If true, the entry is pinned to the top of the dictionary list
   * regardless of `createdAt`. Useful for the user's most
   * critical phrases (their name, key product/brand names) so
   * they're always at the top of a long dictionary.
   *
   * Default false. Backward-compatible: existing entries with no
   * `pinned` field are treated as unpinned. Session 49 — feature #17.
   */
  pinned?: boolean;
}

// ----- Audio devices ---------------------------------------------------

/**
 * An input device as reported by Rust (cpal) via `cmd_list_mics`.
 *
 *  - `id`   : empty string ⇒ the synthetic "System default" row.
 *             Any other value is the cpal device name, used as both
 *             display label and the identifier round-tripped back
 *             via `cmd_set_mic`.
 *  - `name` : human-readable label (currently identical to id for
 *             real devices; "System default microphone" for the
 *             synthetic row).
 *  - `isDefault` : true if cpal currently reports this as the host's
 *             default input device.
 */
export interface MicDevice {
  id: string;
  name: string;
  isDefault: boolean;
}

// ----- Unfinished-recording recovery (ROADMAP #5) ---------------------

/**
 * Why a recording is being offered for recovery. Mirrors
 * `hotkey::recover::RecoveryReason` in Rust.
 *
 *  - `interrupted` : the app stopped while the hotkey was held.
 *  - `failed`      : the recording finished but transcription failed.
 *  - `damaged`     : its details file is unreadable; it can only be
 *                    discarded.
 */
export type RecoveryReason = "interrupted" | "failed" | "damaged";

/**
 * One unfinished recording, from `cmd_list_recoveries`. Local only:
 * these never sync, and are deleted once transcribed or discarded.
 */
export interface RecoveryItem {
  id: string;
  /** Unix ms when recording started. `null` only for damaged entries. */
  startedAtMs: number | null;
  durationMs: number;
  appName: string | null;
  reason: RecoveryReason;
}

/** Result of `cmd_recover_recording`. */
export interface RecoveredSession {
  sessionId: string;
  transcript: string;
}
