// commands/engine_snapshot.rs — the dictation settings, saved by Rust.
//
// The settings reach Rust from the main window (useApplySettingsToRust),
// which only loads a second or more after PoPo starts at Windows sign-in.
// Until then a dictation used the defaults: Ctrl+Shift+Space instead of
// the user's shortcut, push-to-talk, no snippets, Auto-format off. So the
// values Rust last received are saved here (the frontend asks for a save
// shortly after its pushes) and applied at startup, before any window
// exists (lib.rs run), so the frontend's pushes always come after and win.
// Applying them later in setup raced with a fast-loading window and
// overwrote its newer values.
//
// `engine-settings.json` in the app data folder. It holds snippets and
// mode prompts, so "Delete everything" removes it (commands/account.rs).

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, WebviewWindow};

use crate::hotkey::{ModeBinding, PasteOverride, PopoState, RecordingMode, SnippetEntry};

const FILE_NAME: &str = "engine-settings.json";

/// One save at a time, so two cannot interleave on disk.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Snapshot {
    hotkey: Option<String>,
    recording_mode: Option<String>,
    /// None: the Windows default microphone.
    mic_id: Option<String>,
    silence_seconds: Option<u32>,
    restore_clipboard: Option<bool>,
    store_audio: Option<bool>,
    sound_effects: Option<bool>,
    auto_format: Option<bool>,
    auto_format_prompt: Option<String>,
    snippets: Option<Vec<SnippetEntry>>,
    dictionary: Option<Vec<String>>,
    mode_bindings: Option<Vec<ModeBinding>>,
    paste_overrides: Option<Vec<PasteOverride>>,
    gemini_provider: Option<String>,
    vertex_location: Option<String>,
}

/// `%APPDATA%\<identifier>\engine-settings.json`: Tauri's app data folder
/// on Windows, resolved without an AppHandle so startup can read it
/// before the app is built (main.rs finds the log folder the same way).
fn snapshot_path_for(identifier: &str) -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|dir| PathBuf::from(dir).join(identifier).join(FILE_NAME))
}

pub(crate) fn snapshot_path(app: &AppHandle) -> Result<PathBuf, String> {
    snapshot_path_for(&app.config().identifier).ok_or_else(|| "APPDATA is not set".into())
}

fn read<T: Clone>(slot: &Mutex<T>) -> Option<T> {
    slot.lock().ok().map(|g| g.clone())
}

fn capture(state: &PopoState) -> Snapshot {
    Snapshot {
        hotkey: read(&state.current_hotkey_str),
        recording_mode: state.recording_mode.lock().ok().map(|g| {
            match *g {
                RecordingMode::PushToTalk => "push-to-talk",
                RecordingMode::Toggle => "toggle",
            }
            .to_string()
        }),
        mic_id: read(&state.selected_mic_id).flatten(),
        silence_seconds: read(&state.silence_detection_seconds),
        restore_clipboard: read(&state.restore_clipboard),
        store_audio: read(&state.store_audio),
        sound_effects: read(&state.sound_effects),
        auto_format: read(&state.auto_format_enabled),
        auto_format_prompt: read(&state.auto_format_prompt),
        snippets: read(&state.snippets),
        dictionary: read(&state.dictionary),
        mode_bindings: read(&state.mode_bindings),
        paste_overrides: read(&state.paste_overrides),
        gemini_provider: read(&state.gemini_provider),
        vertex_location: read(&state.vertex_location),
    }
}

/// Save the settings Rust has now. Called by the main window once its
/// pushes settle.
#[tauri::command]
pub async fn cmd_save_engine_snapshot(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, PopoState>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("only the main window saves settings".into());
    }
    let bytes = serde_json::to_vec(&capture(state.inner()))
        .map_err(|e| format!("could not encode settings: {e}"))?;
    let path = snapshot_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = WRITE_LOCK
            .lock()
            .map_err(|_| "settings save lock poisoned".to_string())?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("could not save settings: {e}"))?;
        }
        // Temp file, then rename, so a crash cannot leave half a file.
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, &bytes).map_err(|e| format!("could not save settings: {e}"))?;
        std::fs::rename(&tmp, &path).map_err(|e| format!("could not save settings: {e}"))
    })
    .await
    .map_err(|e| format!("could not save settings: {e}"))?
}

fn set<T>(slot: &Mutex<T>, value: Option<T>) {
    if let (Some(value), Ok(mut guard)) = (value, slot.lock()) {
        *guard = value;
    }
}

/// Apply the saved settings to `state`, at startup, before the app is
/// built. Returns false when there is nothing saved (first start) or it
/// cannot be read.
pub fn restore(identifier: &str, state: &PopoState) -> bool {
    let Some(path) = snapshot_path_for(identifier) else {
        return false;
    };
    let Ok(bytes) = std::fs::read(&path) else {
        return false;
    };
    let snapshot: Snapshot = match serde_json::from_slice(&bytes) {
        Ok(snapshot) => snapshot,
        Err(e) => {
            tracing::warn!("saved settings unreadable, using defaults: {e}");
            return false;
        }
    };

    if let Some(hotkey) = snapshot.hotkey {
        match crate::commands::settings::parse_shortcut(&hotkey) {
            Ok(shortcut) => {
                set(&state.current_hotkey, Some(shortcut));
                set(&state.current_hotkey_str, Some(hotkey));
            }
            Err(e) => tracing::warn!("saved hotkey {hotkey:?} unusable: {e}"),
        }
    }
    set(
        &state.recording_mode,
        snapshot
            .recording_mode
            .as_deref()
            .and_then(RecordingMode::parse),
    );
    set(&state.selected_mic_id, Some(snapshot.mic_id));
    set(&state.silence_detection_seconds, snapshot.silence_seconds);
    set(&state.restore_clipboard, snapshot.restore_clipboard);
    set(&state.store_audio, snapshot.store_audio);
    set(&state.sound_effects, snapshot.sound_effects);
    set(&state.auto_format_enabled, snapshot.auto_format);
    set(&state.auto_format_prompt, snapshot.auto_format_prompt);
    set(&state.snippets, snapshot.snippets);
    set(&state.dictionary, snapshot.dictionary);
    set(&state.mode_bindings, snapshot.mode_bindings);
    set(&state.paste_overrides, snapshot.paste_overrides);
    set(&state.gemini_provider, snapshot.gemini_provider);
    set(&state.vertex_location, snapshot.vertex_location);
    tracing::info!("restored saved dictation settings");
    true
}
