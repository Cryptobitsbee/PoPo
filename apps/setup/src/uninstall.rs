// uninstall.rs — PoPo Uninstall: the branded way to remove PoPo.
//
// The install keeps a copy of this program as "PoPo Uninstall.exe" next
// to popo.exe (hooks.nsh), and the entry in Settings → Apps runs it with
// --uninstall. It does not delete anything itself: it runs the NSIS
// uninstaller that Tauri wrote (uninstall.exe) silently, so everything NSIS
// already does still happens (closing PoPo, shortcuts, the Run value, the
// uninstall entry, PoPo's hooks). The window only replaces the standard
// pages:
//
//   keep my data      uninstall.exe /S _?=<dir>
//   remove my data    uninstall.exe /S /DELETEAPPDATA _?=<dir>
//
// _?= makes NSIS run in place and lets this process wait for its exit
// code; NSIS then cannot delete uninstall.exe itself, so this program
// removes it and the empty folder afterwards.
//
// The copy in the install folder would keep that folder from being
// deleted, so it first moves to a new folder under %TEMP% and runs from
// there. That copy deletes its folder after it exits.

use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};

const UNINSTALL_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PoPo");
/// File name of this program inside the install folder (hooks.nsh).
pub const INSTALLED_NAME: &str = "PoPo Uninstall.exe";
/// Marks the relaunched copy, so it does not relaunch again.
pub const RELOCATED_FLAG: &str = "--relocated";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone)]
pub enum Failure {
    /// No per-user PoPo install was found.
    NotInstalled,
    /// Starting the NSIS uninstaller failed.
    Start(String),
    /// The uninstaller ran and returned a non-zero exit code.
    Exit(i32),
}

impl Failure {
    /// Text for the window, in two parts: what happened and what to do.
    pub fn describe(&self) -> (String, String) {
        match self {
            Failure::NotInstalled => (
                "PoPo isn't installed".into(),
                "There is nothing to remove for this Windows user.".into(),
            ),
            Failure::Start(reason) => (
                "PoPo couldn't be removed".into(),
                format!("The uninstaller couldn't start: {reason}"),
            ),
            Failure::Exit(1) => (
                "Uninstall was cancelled".into(),
                "PoPo was not changed.".into(),
            ),
            Failure::Exit(code) => (
                "PoPo couldn't be removed".into(),
                format!(
                    "If PoPo is open, quit it from the system tray, then try again. (code\u{a0}{code})"
                ),
            ),
        }
    }
}

/// The per-user install folder, from the uninstall entry.
pub fn install_dir() -> Option<PathBuf> {
    let raw = read_string(UNINSTALL_KEY, w!("InstallLocation"))?;
    let dir = PathBuf::from(raw.trim_matches('"'));
    dir.join("uninstall.exe").is_file().then_some(dir)
}

/// Version of the installed PoPo, for the window text.
pub fn installed_version() -> Option<String> {
    read_string(UNINSTALL_KEY, w!("DisplayVersion"))
}

/// What `relocate_if_installed` did.
#[derive(Debug, PartialEq, Eq)]
pub enum Relocation {
    /// Not running from the install folder: carry on here.
    NotNeeded,
    /// The temp copy is running; this process should exit.
    Started,
    /// Running from the install folder, and no temp copy could start.
    /// Uninstalling from here would leave this file and the folder
    /// behind while reporting success, so stop instead.
    Failed,
}

/// When this program runs from the install folder, copy it to a new temp
/// folder and start the copy with the same arguments.
pub fn relocate_if_installed(args: &[String]) -> Relocation {
    if args.iter().any(|a| a == RELOCATED_FLAG) {
        return Relocation::NotNeeded;
    }
    let (Ok(exe), Some(dir)) = (std::env::current_exe(), install_dir()) else {
        return Relocation::NotNeeded;
    };
    let inside = exe.parent().map(|p| same_path(p, &dir)).unwrap_or(false);
    if !inside {
        return Relocation::NotNeeded;
    }
    let Ok(folder) = new_temp_folder("PoPo-Uninstall") else {
        return Relocation::Failed;
    };
    let copy = folder.join(INSTALLED_NAME);
    if fs::copy(&exe, &copy).is_err() {
        remove_folder(&folder);
        return Relocation::Failed;
    }
    let spawned = Command::new(&copy)
        .args(args)
        .arg(RELOCATED_FLAG)
        // Not the copy's own folder: a working directory there would keep
        // the folder from being deleted afterwards.
        .current_dir(std::env::temp_dir())
        .spawn()
        .is_ok();
    if !spawned {
        remove_folder(&folder);
        return Relocation::Failed;
    }
    Relocation::Started
}

/// Shown when `relocate_if_installed` fails.
pub const RELOCATION_FAILED: &str = "PoPo Uninstall couldn't start from a temporary copy, so it can't remove PoPo's folder. Check that your Temp folder has free space and isn't blocked, then try again.";

/// Run the NSIS uninstaller silently and wait for it.
pub fn run_uninstaller(delete_data: bool) -> Result<(), Failure> {
    let dir = install_dir().ok_or(Failure::NotInstalled)?;
    let nsis = dir.join("uninstall.exe");
    let mut command = Command::new(&nsis);
    command.arg("/S");
    if delete_data {
        command.arg("/DELETEAPPDATA");
    }
    // NSIS wants this flag last and unquoted, even with spaces.
    command.raw_arg(format!("_?={}", dir.display()));
    let status = command
        .status()
        .map_err(|e| Failure::Start(e.to_string()))?;
    match status.code() {
        Some(0) => {
            let _ = fs::remove_file(&nsis);
            let _ = fs::remove_file(dir.join(INSTALLED_NAME));
            let _ = fs::remove_dir(&dir); // only succeeds when empty
            Ok(())
        }
        Some(code) => Err(Failure::Exit(code)),
        None => Err(Failure::Exit(-1)),
    }
}

/// NSIS's own reinstall page runs the uninstall entry with /UPDATE, /P and
/// _?=. Hand those runs straight to uninstall.exe, without a window, and
/// return its exit code.
pub fn pass_through(args: &[String]) -> Option<i32> {
    let nsis_args: Vec<&String> = args.iter().filter(|a| !a.starts_with("--")).collect();
    let for_nsis = nsis_args
        .iter()
        .any(|a| a.eq_ignore_ascii_case("/UPDATE") || a.starts_with("_?="));
    if !for_nsis {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    let nsis = exe.parent()?.join("uninstall.exe");
    let mut command = Command::new(nsis);
    for a in nsis_args {
        command.raw_arg(a);
    }
    Some(command.status().ok().and_then(|s| s.code()).unwrap_or(4))
}

/// After the window closes: delete the temp folder this copy runs from,
/// once this process has exited.
pub fn schedule_self_cleanup() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(folder) = exe.parent() else { return };
    let name = folder
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !name.starts_with("PoPo-Uninstall-")
        || folder.parent() != Some(std::env::temp_dir().as_path())
    {
        return;
    }
    let path = folder.display().to_string();
    if path.contains('"') {
        return;
    }
    let _ = Command::new("cmd.exe")
        .raw_arg(format!(
            "/d /c ping -n 3 127.0.0.1 >nul & rmdir /s /q \"{path}\""
        ))
        // cmd cannot remove the folder it is working in.
        .current_dir(std::env::temp_dir())
        // A hidden console that ping shares. Not DETACHED_PROCESS: cmd would
        // then have no console, and Windows would open a visible one for ping.
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

fn same_path(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a.as_os_str().eq_ignore_ascii_case(b.as_os_str()),
    }
}

fn new_temp_folder(prefix: &str) -> std::io::Result<PathBuf> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("{prefix}-{}-{nanos:x}", std::process::id()));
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

fn read_string(key: PCWSTR, value: PCWSTR) -> Option<String> {
    let mut size = 0u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            value,
            RRF_RT_REG_SZ,
            None,
            None,
            Some(&mut size),
        )
    };
    if status != ERROR_SUCCESS || size < 2 {
        return None;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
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
        let (title, detail) = Failure::Exit(2).describe();
        assert_eq!(title, "PoPo couldn't be removed");
        assert!(detail.contains("quit it from the system tray"));
        assert!(detail.ends_with("(code\u{a0}2)"));
        assert_eq!(Failure::Exit(1).describe().0, "Uninstall was cancelled");
        assert_eq!(Failure::NotInstalled.describe().0, "PoPo isn't installed");
    }
}
