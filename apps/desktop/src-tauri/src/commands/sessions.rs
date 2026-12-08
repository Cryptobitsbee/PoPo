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
//
// Saves, deletes and "Delete all my data" run one at a time (`LOCK`):
// a delete answered before a pending save reached its rename would
// otherwise be undone by that rename, and the deletion's folder removal
// could be followed by a save it had already overtaken.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

/// Far above a two-hour dictation's transcript (~120k characters) plus its
/// app icon, and small enough to refuse anything else.
const MAX_ENTRY_BYTES: usize = 2 * 1024 * 1024;

/// One local-sessions file operation at a time (see the top of the file).
static LOCK: Mutex<()> = Mutex::new(());

/// How many times the folder was erased ("Delete all my data"). The lock
/// keeps saves and the erase from overlapping, but not in the order they
/// were asked for: a save still queued on the blocking pool can take the
/// lock after the erase. Each save notes this count when it is requested
/// and is dropped if an erase came since, so deleted data is not
/// written back.
static ERASES: AtomicU64 = AtomicU64::new(0);

fn locked<T>(f: impl FnOnce() -> T) -> T {
    // A poisoned lock only means an earlier operation panicked; the files
    // are still consistent (every write is a temp file and a rename).
    let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    f()
}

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
    let requested_in = ERASES.load(Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        save_unless_erased(&dir, &id, &bytes, requested_in)
    })
    .await
    .map_err(|e| format!("could not save the session: {e}"))?
}

/// Save, unless the folder was erased after the save was requested.
fn save_unless_erased(dir: &Path, id: &str, bytes: &[u8], requested_in: u64) -> Result<(), String> {
    locked(|| {
        if ERASES.load(Ordering::SeqCst) != requested_in {
            tracing::info!("local sessions: dropped a save requested before the erase");
            return Ok(());
        }
        save_entry(dir, id, bytes)
    })
}

fn save_entry(dir: &Path, id: &str, bytes: &[u8]) -> Result<(), String> {
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("could not create the local sessions folder: {e}"))?;
    // Write a temp file, then rename, so a crash cannot leave half a file.
    let tmp = dir.join(format!("{id}.json.tmp"));
    std::fs::write(&tmp, bytes).map_err(|e| format!("could not save the session: {e}"))?;
    std::fs::rename(&tmp, dir.join(format!("{id}.json")))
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
    tauri::async_runtime::spawn_blocking(move || {
        locked(|| match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("could not delete the local session: {e}")),
        })
    })
    .await
    .map_err(|e| format!("could not delete the local session: {e}"))?
}

/// Remove every session kept on this PC ("Delete all my data"), after any
/// save or delete already running. A missing folder is not an error.
pub(crate) fn remove_all(app: &AppHandle) -> std::io::Result<()> {
    let Ok(dir) = local_sessions_dir(app) else {
        return Ok(());
    };
    erase_dir(&dir)
}

fn erase_dir(dir: &Path) -> std::io::Result<()> {
    // Counted before waiting for the lock, so a save requested while the
    // erase waits is dropped too.
    ERASES.fetch_add(1, Ordering::SeqCst);
    locked(|| match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_requested_before_an_erase_is_dropped() {
        let dir =
            std::env::temp_dir().join(format!("popo-sessions-erase-{}", uuid::Uuid::new_v4()));
        let requested_in = ERASES.load(Ordering::SeqCst);
        save_entry(&dir, "kept", b"{}").unwrap();
        erase_dir(&dir).unwrap();
        // The queued save runs only now, after the erase.
        save_unless_erased(&dir, "late", b"{}", requested_in).unwrap();
        assert!(!dir.exists());
        // A save requested after the erase is written.
        save_unless_erased(&dir, "new", b"{}", ERASES.load(Ordering::SeqCst)).unwrap();
        assert!(dir.join("new.json").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saves_replace_and_leave_no_temp_file() {
        let dir = std::env::temp_dir().join(format!("popo-sessions-test-{}", uuid::Uuid::new_v4()));
        save_entry(&dir, "abc", b"{\"v\":1}").unwrap();
        save_entry(&dir, "abc", b"{\"v\":2}").unwrap();
        assert_eq!(std::fs::read(dir.join("abc.json")).unwrap(), b"{\"v\":2}");
        assert!(!dir.join("abc.json.tmp").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
