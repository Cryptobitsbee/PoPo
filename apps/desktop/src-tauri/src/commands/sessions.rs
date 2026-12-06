// commands/sessions.rs — sessions kept on this PC.
//
// History lives in Firestore. A session that is not there yet would
// otherwise exist only in the webview's memory and vanish on restart:
//
//   - dictated while signed out, or with "Keep sessions local" on;
//   - waiting for its first upload (the write failed, or PoPo closed).
//
// Each one is a JSON file `local-sessions/<id>.json` under the app data
// folder, written by the main window (hooks/useSessionSave) and removed
// once the session is in Firestore or deleted. The file holds the
// frontend's entry ({ session, owner, upload }) as-is; Rust only checks
// the id and the size.

use std::path::PathBuf;

use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

/// Far above a two-hour dictation's transcript (~120k characters) plus its
/// app icon, and small enough to refuse anything else.
const MAX_ENTRY_BYTES: usize = 2 * 1024 * 1024;

fn require_main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("local sessions are available only to the main window".into());
    }
    Ok(())
}

pub(crate) fn local_sessions_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir failed: {e}"))?;
    Ok(base.join("local-sessions"))
}

/// Session ids are uuids; the same pattern the Firestore rules accept.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Write or replace one entry.
#[tauri::command]
pub async fn cmd_local_sessions_save(
    app: AppHandle,
    window: WebviewWindow,
    entry: Value,
) -> Result<(), String> {
    require_main_window(&window)?;
    let id = entry
        .get("session")
        .and_then(|s| s.get("id"))
        .and_then(Value::as_str)
        .filter(|id| valid_id(id))
        .ok_or("invalid session id")?
        .to_string();
    let bytes = serde_json::to_vec(&entry).map_err(|e| format!("invalid session: {e}"))?;
    if bytes.len() > MAX_ENTRY_BYTES {
        return Err("session is too large to keep locally".into());
    }
    let dir = local_sessions_dir(&app)?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("could not create the local sessions folder: {e}"))?;
    // Write a temp file, then rename, so a crash cannot leave half a file.
    let tmp = dir.join(format!("{id}.json.tmp"));
    tokio::fs::write(&tmp, &bytes)
        .await
        .map_err(|e| format!("could not save the session: {e}"))?;
    tokio::fs::rename(&tmp, dir.join(format!("{id}.json")))
        .await
        .map_err(|e| format!("could not save the session: {e}"))
}

/// Every entry. A file that cannot be read is skipped, not fatal.
#[tauri::command]
pub async fn cmd_local_sessions_list(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<Value>, String> {
    require_main_window(&window)?;
    let dir = local_sessions_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Vec::new(); // no folder yet: nothing kept locally
        };
        let mut out = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let parsed = std::fs::read(&path)
                .ok()
                .filter(|bytes| bytes.len() <= MAX_ENTRY_BYTES)
                .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
            match parsed {
                Some(value) => out.push(value),
                None => tracing::warn!("local sessions: skipped unreadable {:?}", path.file_name()),
            }
        }
        out
    })
    .await
    .map_err(|e| format!("could not read local sessions: {e}"))
}

/// Remove one entry. A missing file is not an error.
#[tauri::command]
pub async fn cmd_local_sessions_delete(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<(), String> {
    require_main_window(&window)?;
    if !valid_id(&id) {
        return Err("invalid session id".into());
    }
    let path = local_sessions_dir(&app)?.join(format!("{id}.json"));
    match tokio::fs::remove_file(&path).await {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("could not delete the local session: {e}")),
    }
}
