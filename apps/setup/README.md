# PoPo Setup

The installer people download: a small window with the PoPo mark, a status line and a progress bar, in place of the standard Windows installer pages. The same program, installed as `PoPo Uninstall.exe`, is the window that removes PoPo.

Setup does not copy files itself. It embeds the NSIS installer that `pnpm tauri build --bundles nsis` produces and runs it silently (`/S /R`), so everything a normal install does still happens: the per-user install under `%LOCALAPPDATA%\PoPo`, Microsoft Edge WebView2 when it is missing, the Start menu and desktop shortcuts, the entry in Settings → Apps, closing a running PoPo during an update, and PoPo's install hooks (`apps/desktop/src-tauri/assets/installer/hooks.nsh`). When the installer finishes, NSIS starts PoPo and Setup closes.

## Build

```powershell
pnpm --filter desktop tauri:build:setup
```

This builds PoPo Uninstall (this program with no installer inside), then the app and its NSIS installer, which installs PoPo Uninstall next to `popo.exe`, then Setup around that installer, and writes
`apps/desktop/src-tauri/target/release/bundle/setup/PoPo_<version>_x64-setup.exe`.
Add `--skip-app` (`node scripts/build-setup.mjs --skip-app`) to reuse an NSIS installer that is already built. The build needs `rc.exe` from the Windows SDK.

Without the `POPO_SETUP_PAYLOAD` variable that the script sets, Setup builds with nothing inside; `cargo check` and the design modes below still work.

## Command line

| Command | What it does |
| --- | --- |
| `PoPo-Setup.exe` | The Setup window. |
| `PoPo-Setup.exe /S` | Silent install for deployment tools: no window, PoPo is not started, and the exit code is the installer's (0 on success). |
| `PoPo-Setup.exe --demo` | The window going through a successful install, without installing anything. |
| `PoPo-Setup.exe --demo-fail` | The same, ending in the failure state. |
| `"PoPo Uninstall.exe" --uninstall` | The Uninstall window. Settings → Apps and the Start menu's Uninstall PoPo run this. |
| `PoPo-Setup.exe --demo-uninstall` | The Uninstall window going through a removal, without removing anything. `--demo-uninstall-fail` ends in the failure state. |

## How it behaves

- **Progress.** Silent NSIS reports no progress, so the bar shows an estimate that eases toward the end and fills when the installer exits. It shows no percentage for that reason. A missing WebView2 runtime means a download, so the estimate slows down and the status says so.
- **Motion.** The mark assembles cell by cell when the window opens, and a light band crosses its echo cells while the install runs. With Windows' animation effects turned off, the mark is static.
- **Failure.** The window says what happened and what to do, with Try again and Close (Enter, Esc, Tab between them). The window title carries the same text for screen readers.
- **Closing.** The window cannot be closed while the installer runs, because stopping NSIS halfway leaves a partial install.
- **Stray input.** Clicks on the buttons do nothing for the first 0.6 seconds after the window opens. Enter and Space wait 0.6 seconds after the window comes to the front and ignore auto-repeat, so a key meant for another window cannot start the uninstall.
- **Uninstall.** The window asks whether to also remove the user's PoPo data on this PC (settings, history, recordings, the Gemini key), unticked by default, then runs the NSIS uninstaller silently: `uninstall.exe /S _?=<dir>`, adding `/DELETEAPPDATA` when the box is ticked. Data synced to the Google account and the service-account key file are never touched. It first copies itself to a new folder under `%TEMP%` and runs from there, so the install folder can be removed, and that copy deletes its folder when it exits. When NSIS's own reinstall page runs the uninstall entry (`/UPDATE`, `_?=`), it hands the run straight to `uninstall.exe` without a window.
- **Safety.** Setup runs as the current user (manifest `asInvoker`, which also stops Windows from asking for administrator rights because the name contains "Setup"). It writes the installer to a new folder under `%TEMP%` that only it uses, and deletes it afterwards. The executable resolves its own DLLs from System32 only (`/DEPENDENTLOADFLAG`), so a DLL planted next to it in Downloads is not loaded.

## Files

- `src/main.rs`: command line.
- `src/install.rs`: writes and runs the embedded installer, reads the existing version and WebView2 state.
- `src/uninstall.rs`: PoPo Uninstall: the move to `%TEMP%`, running the NSIS uninstaller, and the hand-over for NSIS's reinstall page.
- `src/ui.rs`: the window for both, drawn with Direct2D and DirectWrite.
- `build.rs`: version and copyright from `tauri.conf.json`, the embedded installer, and the icon, version information and manifest.

## Signing

Setup contains the NSIS installer, so the order is: sign `popo.exe` and the NSIS installer during `tauri build`, build Setup, then sign Setup. See [`docs/CODE_SIGNING.md`](../../docs/CODE_SIGNING.md).
