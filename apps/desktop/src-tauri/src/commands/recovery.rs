// commands/recovery.rs — History's "unfinished recordings" (ROADMAP #5).
//
// Thin IPC layer over `hotkey::recover`. Every command is main-window
// only: these read and delete audio on disk and can spend money on the
// transcription API, so neither the pill nor the Quick Switcher may call
// them. `custom_command_allowed` in lib.rs enforces the same policy
// independently; the check here is defence in depth, matching the
// audio-file commands.

use tauri::{AppHandle, WebviewWindow};

use crate::hotkey::recover::{self, RecoveredSession, RecoveryItem};

fn require_main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("recording recovery is available only in the main window".into());
    }
    Ok(())
}

/// Recordings that did not finish, newest first.
#[tauri::command]
pub async fn cmd_list_recoveries(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<RecoveryItem>, String> {
    require_main_window(&window)?;
    recover::list(&app).await
}

/// Transcribe one recording into History. The new session also arrives
/// through the normal `session:created` event.
#[tauri::command]
pub async fn cmd_recover_recording(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<RecoveredSession, String> {
    require_main_window(&window)?;
    recover::recover(&app, &id).await
}

/// Delete one recording without transcribing it.
#[tauri::command]
pub async fn cmd_discard_recovery(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    require_main_window(&window)?;
    recover::discard(&app, &id).await
}
