// PoPo Setup — the file people download to install PoPo, and, as
// "PoPo Uninstall.exe" in the install folder, the way to remove it.
//
//   PoPo-Setup.exe              the Setup window (ui.rs)
//   PoPo-Setup.exe /S           silent install for IT tools, no window and
//                               PoPo is not started; exits with the
//                               installer's code (0 on success), or 6
//                               while PoPo Setup or Uninstall is running
//   PoPo-Setup.exe --demo       the window without installing anything,
//   PoPo-Setup.exe --demo-fail  and its failure state, for design work
//
//   "PoPo Uninstall.exe" --uninstall    the Uninstall window (uninstall.rs)
//   PoPo-Setup.exe --demo-uninstall     the Uninstall window without
//   PoPo-Setup.exe --demo-uninstall-fail  removing anything
//
// The install itself is the Tauri NSIS installer, embedded and run
// silently (install.rs). Everything a normal install does still happens,
// including the uninstall entry in Settings → Apps.

#![windows_subsystem = "windows"]

mod install;
mod logo;
mod ui;
mod uninstall;

use std::sync::atomic::Ordering;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let has = |flag: &str| args.iter().any(|a| a.eq_ignore_ascii_case(flag));

    let named_uninstall = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .is_some_and(|n| n.eq_ignore_ascii_case(uninstall::INSTALLED_NAME));
    let demo_uninstall = if has("--demo-uninstall") {
        Some(ui::Demo::Succeed)
    } else if has("--demo-uninstall-fail") {
        Some(ui::Demo::Fail)
    } else {
        None
    };

    if has("--uninstall") || named_uninstall || demo_uninstall.is_some() {
        if demo_uninstall.is_none() {
            // NSIS's reinstall page runs the uninstall entry itself.
            if let Some(code) = uninstall::pass_through(&args) {
                std::process::exit(code);
            }
            // Run from a temp copy, so the install folder can be removed.
            match uninstall::relocate_if_installed(&args) {
                uninstall::Relocation::NotNeeded => {}
                uninstall::Relocation::Started => return,
                uninstall::Relocation::Failed => {
                    ui::show_message(uninstall::RELOCATION_FAILED);
                    std::process::exit(7);
                }
            }
        }
        // A temp copy that stops here still removes its folder.
        let Some(_instance) = ui::single_instance(ui::Mode::Uninstall) else {
            uninstall::schedule_self_cleanup();
            return;
        };
        let _operation = if demo_uninstall.is_none() {
            match ui::operation_lock(true) {
                Some(guard) => Some(guard),
                None => {
                    uninstall::schedule_self_cleanup();
                    return;
                }
            }
        } else {
            None
        };
        let result = ui::run(ui::Mode::Uninstall, demo_uninstall);
        uninstall::schedule_self_cleanup();
        if result.is_err() {
            std::process::exit(5);
        }
        std::process::exit(ui::EXIT_CODE.load(Ordering::SeqCst));
    }

    if args
        .iter()
        .any(|a| a == "/S" || a.eq_ignore_ascii_case("--silent"))
    {
        let Some(_operation) = ui::operation_lock(false) else {
            std::process::exit(6);
        };
        let code = match install::run_installer(false) {
            Ok(()) => 0,
            Err(install::Failure::Exit(code)) => code,
            Err(install::Failure::NoPayload) => 3,
            Err(install::Failure::Start(_)) => 4,
        };
        std::process::exit(code);
    }

    let demo = args.iter().find_map(|a| match a.as_str() {
        "--demo" => Some(ui::Demo::Succeed),
        "--demo-fail" => Some(ui::Demo::Fail),
        _ => None,
    });

    let Some(_instance) = ui::single_instance(ui::Mode::Install) else {
        return;
    };
    let _operation = if demo.is_none() {
        match ui::operation_lock(true) {
            Some(guard) => Some(guard),
            None => return,
        }
    } else {
        None
    };
    if ui::run(ui::Mode::Install, demo).is_err() {
        std::process::exit(5);
    }
    std::process::exit(ui::EXIT_CODE.load(Ordering::SeqCst));
}
