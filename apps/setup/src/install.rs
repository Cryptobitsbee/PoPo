// install.rs — runs the embedded Tauri NSIS installer.
//
// Setup does not copy files itself. It writes the NSIS installer that
// `pnpm tauri build --bundles nsis` produced to a new folder under %TEMP%
// and runs it with /S (silent). NSIS keeps doing everything it already
// does and is tested for: the per-user install under %LOCALAPPDATA%\PoPo,
// WebView2 when it is missing, shortcuts, the uninstall entry, closing a
// running PoPo, and PoPo's install hooks. Silent NSIS reports no
// progress, so the window shows an estimate (see ui.rs).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};

/// The Tauri NSIS installer, embedded by build.rs. Empty in builds made
/// without POPO_SETUP_PAYLOAD.
pub static PAYLOAD: &[u8] = include_bytes!(env!("POPO_SETUP_PAYLOAD_FILE"));

/// Version of the PoPo inside, from tauri.conf.json.
pub const VERSION: &str = env!("POPO_SETUP_VERSION");

const UNINSTALL_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PoPo");
/// WebView2 Evergreen Runtime client key, as Microsoft documents and the
/// Tauri NSIS template checks.
const WEBVIEW2_KEY_MACHINE: PCWSTR = w!(
    "SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
);
const WEBVIEW2_KEY_USER: PCWSTR =
    w!("Software\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}");

#[derive(Debug, Clone)]
pub enum Failure {
    /// This Setup was built without an installer inside.
    NoPayload,
    /// Writing or starting the installer failed.
    Start(String),
    /// The installer ran and returned a non-zero exit code.
    Exit(i32),
}

impl Failure {
    /// Text for the window, in two parts: what happened and what to do.
    pub fn describe(&self, webview2_needed: bool) -> (String, String) {
        match self {
            Failure::NoPayload => (
                "This Setup has no installer inside".into(),
                "Download PoPo again from the GitHub release page.".into(),
            ),
            Failure::Start(reason) => (
                "PoPo couldn't be installed".into(),
                format!("Setup couldn't start the installer: {reason}"),
            ),
            Failure::Exit(1) => (
                "Setup was cancelled".into(),
                "PoPo was not changed. Run Setup again to install it.".into(),
            ),
            Failure::Exit(code) => {
                let hint = if webview2_needed {
                    "PoPo also needs Microsoft Edge WebView2, which Setup downloads. Check your internet connection and try again."
                } else {
                    "If PoPo is open, quit it from the system tray, then try again."
                };
                // No-break space keeps "code 2" together when the line wraps.
                (
                    "PoPo couldn't be installed".into(),
                    format!("{hint} (code\u{a0}{code})"),
                )
            }
        }
    }
}

/// Version of an existing per-user PoPo install, if any.
pub fn installed_version() -> Option<String> {
    read_string(HKEY_CURRENT_USER, UNINSTALL_KEY, w!("DisplayVersion"))
}

/// Whether the WebView2 runtime PoPo's window needs is installed. When it
/// is not, NSIS downloads it during the install, which takes longer.
pub fn webview2_installed() -> bool {
    [
        (HKEY_LOCAL_MACHINE, WEBVIEW2_KEY_MACHINE),
        (HKEY_CURRENT_USER, WEBVIEW2_KEY_USER),
    ]
    .into_iter()
    .filter_map(|(root, key)| read_string(root, key, w!("pv")))
    .any(|version| !version.is_empty() && version != "0.0.0.0")
}

/// Write the installer to a fresh temp folder, run it silently and wait.
/// `launch` adds /R so NSIS starts PoPo (as the current user) on success.
pub fn run_installer(launch: bool) -> Result<(), Failure> {
    if PAYLOAD.is_empty() {
        return Err(Failure::NoPayload);
    }
    let folder = new_temp_folder().map_err(|e| Failure::Start(e.to_string()))?;
    let result = (|| {
        let installer = folder.join(format!("PoPo_{VERSION}_x64-setup.exe"));
        fs::write(&installer, PAYLOAD).map_err(|e| Failure::Start(e.to_string()))?;
        let mut command = Command::new(&installer);
        command.arg("/S");
        if launch {
            command.arg("/R");
        }
        let status = command
            .status()
            .map_err(|e| Failure::Start(e.to_string()))?;
        match status.code() {
            Some(0) => Ok(()),
            Some(code) => Err(Failure::Exit(code)),
            None => Err(Failure::Exit(-1)),
        }
    })();
    remove_folder(&folder);
    result
}

/// A folder only this process writes to, so nothing else can swap the
/// installer (or plant a DLL beside it) before it runs.
fn new_temp_folder() -> std::io::Result<PathBuf> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("PoPo-Setup-{}-{nanos:x}", std::process::id()));
    fs::create_dir(&folder)?; // fails if it already exists
    Ok(folder)
}

fn remove_folder(folder: &Path) {
    for _ in 0..5 {
        if fs::remove_dir_all(folder).is_ok() || !folder.exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn read_string(root: HKEY, key: PCWSTR, value: PCWSTR) -> Option<String> {
    let mut size = 0u32;
    let status =
        unsafe { RegGetValueW(root, key, value, RRF_RT_REG_SZ, None, None, Some(&mut size)) };
    if status != ERROR_SUCCESS || size < 2 {
        return None;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    let status = unsafe {
        RegGetValueW(
            root,
            key,
            value,
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let length = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
    Some(
        String::from_utf16_lossy(&buffer[..length])
            .trim()
            .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::Failure;

    #[test]
    fn failures_explain_what_to_do() {
        let (title, detail) = Failure::Exit(2).describe(false);
        assert_eq!(title, "PoPo couldn't be installed");
        assert!(detail.contains("quit it from the system tray"));
        assert!(detail.ends_with("(code\u{a0}2)"));

        let (_, detail) = Failure::Exit(2).describe(true);
        assert!(detail.contains("WebView2"));

        let (title, _) = Failure::Exit(1).describe(false);
        assert_eq!(title, "Setup was cancelled");
    }
}
