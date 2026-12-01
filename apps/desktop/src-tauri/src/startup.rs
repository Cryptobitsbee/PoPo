// startup.rs — "Start PoPo when I sign in to Windows".
//
// PoPo ships two ways, and they need different mechanisms:
//
// - NSIS installer (unpackaged): tauri-plugin-autostart writes a value
//   under HKCU\Software\Microsoft\Windows\CurrentVersion\Run.
// - Microsoft Store MSIX (packaged): that does not work. A packaged app's
//   HKCU writes go to a private per-package hive that Explorer never reads,
//   and the exe path inside WindowsApps changes with every Store update.
//   Packaged apps declare a `windows.startupTask` in AppxManifest.xml
//   (scripts/build-msix.ps1, TaskId below) and switch it with the
//   Windows.ApplicationModel.StartupTask API. If the user turns PoPo off in
//   Task Manager or Settings → Apps → Startup, Windows reports
//   DisabledByUser and only the user can turn it back on.
//
// Development builds never register anything: a Run value pointing at
// target\debug\popo.exe would outlive the installed app.

use tauri::AppHandle;

/// Must match `TaskId` in the MSIX manifest written by build-msix.ps1.
pub const STARTUP_TASK_ID: &str = "PoPoStartup";

/// True when this process runs with MSIX package identity.
#[cfg(target_os = "windows")]
pub fn is_packaged() -> bool {
    use std::sync::OnceLock;
    use windows::core::PWSTR;
    use windows::Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE;
    use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

    static PACKAGED: OnceLock<bool> = OnceLock::new();
    *PACKAGED.get_or_init(|| {
        let mut length = 0u32;
        // With a zero-length buffer this returns ERROR_INSUFFICIENT_BUFFER
        // when there is a package, and APPMODEL_ERROR_NO_PACKAGE otherwise.
        let result = unsafe { GetCurrentPackageFullName(&mut length, PWSTR::null()) };
        result != APPMODEL_ERROR_NO_PACKAGE
    })
}

#[cfg(not(target_os = "windows"))]
pub fn is_packaged() -> bool {
    false
}

/// Turn start-at-login on or off. Blocks on a WinRT call when packaged,
/// so call it from a blocking-capable context, not the UI thread.
pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    if cfg!(debug_assertions) {
        tracing::info!("start at login ignored in a debug build (requested: {enabled})");
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    if is_packaged() {
        let _ = app;
        return set_packaged_task(enabled);
    }

    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    result.map_err(|e| format!("could not update start at login: {e}"))
}

#[cfg(target_os = "windows")]
fn set_packaged_task(enabled: bool) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::ApplicationModel::{StartupTask, StartupTaskState};

    let task = StartupTask::GetAsync(&HSTRING::from(STARTUP_TASK_ID))
        .and_then(|operation| operation.get())
        .map_err(|e| format!("startup task {STARTUP_TASK_ID} is unavailable: {e}"))?;

    if !enabled {
        return task
            .Disable()
            .map_err(|e| format!("could not turn off start at login: {e}"));
    }

    let state = task
        .RequestEnableAsync()
        .and_then(|operation| operation.get())
        .map_err(|e| format!("could not turn on start at login: {e}"))?;
    match state {
        StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy => Ok(()),
        StartupTaskState::DisabledByUser => Err(
            "Start at login is turned off for PoPo in Windows. Turn it on in Settings → Apps → Startup."
                .to_string(),
        ),
        StartupTaskState::DisabledByPolicy => {
            Err("Start at login for PoPo is turned off by your organization.".to_string())
        }
        other => Err(format!(
            "Windows did not turn on start at login (state {})",
            other.0
        )),
    }
}
