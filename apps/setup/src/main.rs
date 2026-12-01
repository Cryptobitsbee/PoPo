// PoPo Setup — the file people download to install PoPo.
//
//   PoPo-Setup.exe              the Setup window (ui.rs)
//   PoPo-Setup.exe /S           silent install for IT tools, no window and
//                               PoPo is not started; exits with the
//                               installer's code (0 on success)
//   PoPo-Setup.exe --demo       the window without installing anything,
//   PoPo-Setup.exe --demo-fail  and its failure state, for design work
//
// The install itself is the Tauri NSIS installer, embedded and run
// silently (install.rs). Everything a normal install does still happens,
// including the uninstall entry in Settings → Apps.

#![windows_subsystem = "windows"]

mod install;
mod logo;
mod ui;

use std::sync::atomic::Ordering;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();

    if args
        .iter()
        .any(|a| a == "/S" || a.eq_ignore_ascii_case("--silent"))
    {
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

    let Some(_instance) = ui::single_instance() else {
        return;
    };
    if ui::run(demo).is_err() {
        std::process::exit(5);
    }
    std::process::exit(ui::EXIT_CODE.load(Ordering::SeqCst));
}
