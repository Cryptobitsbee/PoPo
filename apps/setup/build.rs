// Build script for PoPo Setup.
//
// - Reads the version and copyright from the app's tauri.conf.json, so
//   Setup and the app it installs can never disagree.
// - Embeds the installer named by POPO_SETUP_PAYLOAD (the Tauri NSIS
//   setup). Without it the payload is empty: `cargo check` works and
//   `--demo` shows the window, but a real install reports that the build
//   has no installer inside.
// - Compiles the icon, version information and application manifest.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let tauri_dir = manifest_dir.join("..").join("desktop").join("src-tauri");

    let conf_path = tauri_dir.join("tauri.conf.json");
    println!("cargo:rerun-if-changed={}", conf_path.display());
    let conf: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&conf_path).expect("read tauri.conf.json"))
            .expect("parse tauri.conf.json");
    let version = conf["version"]
        .as_str()
        .expect("tauri.conf.json version")
        .to_string();
    let copyright = conf["bundle"]["copyright"]
        .as_str()
        .unwrap_or("PoPo contributors")
        .to_string();
    println!("cargo:rustc-env=POPO_SETUP_VERSION={version}");

    println!("cargo:rerun-if-env-changed=POPO_SETUP_PAYLOAD");
    let payload = out_dir.join("payload.bin");
    match env::var_os("POPO_SETUP_PAYLOAD") {
        Some(source) => {
            let source = PathBuf::from(source);
            println!("cargo:rerun-if-changed={}", source.display());
            fs::copy(&source, &payload)
                .unwrap_or_else(|e| panic!("copy installer {}: {e}", source.display()));
        }
        None => {
            fs::write(&payload, []).expect("write empty payload");
            println!(
                "cargo:warning=POPO_SETUP_PAYLOAD is not set: this Setup has no installer inside (use --demo)"
            );
        }
    }
    println!(
        "cargo:rustc-env=POPO_SETUP_PAYLOAD_FILE={}",
        payload.display()
    );

    let icon = tauri_dir.join("icons").join("icon.ico");
    let app_manifest = manifest_dir.join("setup.manifest");
    println!("cargo:rerun-if-changed={}", icon.display());
    println!("cargo:rerun-if-changed={}", app_manifest.display());

    let numbers: Vec<u16> = version
        .split(['.', '-', '+'])
        .take(3)
        .map(|part| part.parse().unwrap_or(0))
        .collect();
    let (major, minor, patch) = (
        numbers[0],
        numbers.get(1).copied().unwrap_or(0),
        numbers.get(2).copied().unwrap_or(0),
    );

    let rc = format!(
        r#"1 ICON "{icon}"
1 24 "{manifest}"
1 VERSIONINFO
FILEVERSION {major},{minor},{patch},0
PRODUCTVERSION {major},{minor},{patch},0
FILEFLAGSMASK 0x3F
FILEFLAGS 0x0
FILEOS 0x40004
FILETYPE 0x1
FILESUBTYPE 0x0
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "CompanyName", "PoPo"
      VALUE "FileDescription", "PoPo Setup"
      VALUE "FileVersion", "{version}"
      VALUE "InternalName", "popo-setup"
      VALUE "LegalCopyright", "{copyright}"
      VALUE "OriginalFilename", "PoPo-Setup.exe"
      VALUE "ProductName", "PoPo"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#,
        icon = rc_path(&icon),
        manifest = rc_path(&app_manifest),
        copyright = copyright.replace('"', "\"\""),
    );
    let rc_file = out_dir.join("setup.rc");
    fs::write(&rc_file, rc).expect("write setup.rc");
    embed_resource::compile(&rc_file, embed_resource::NONE)
        .manifest_required()
        .expect("compile Windows resources (needs rc.exe from the Windows SDK)");

    // Resolve the executable's own DLL imports from System32 only. Setup is
    // usually run from Downloads, where a planted d2d1.dll or dwmapi.dll
    // would otherwise load first (LOAD_LIBRARY_SEARCH_SYSTEM32 = 0x800).
    println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0x800");
}

/// Absolute path with backslashes doubled, as rc.exe string literals need.
fn rc_path(path: &Path) -> String {
    let absolute = fs::canonicalize(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let text = absolute.display().to_string();
    // canonicalize returns a \\?\ verbatim path, which rc.exe rejects.
    text.trim_start_matches(r"\\?\").replace('\\', "\\\\")
}
