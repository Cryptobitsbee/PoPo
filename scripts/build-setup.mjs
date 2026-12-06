#!/usr/bin/env node
// Builds PoPo Setup, the branded installer people download (apps/setup).
//
//   node scripts/build-setup.mjs             build the app's NSIS installer,
//                                            then Setup around it
//   node scripts/build-setup.mjs --skip-app  reuse the NSIS installer that
//                                            is already built
//
// Output: apps/desktop/src-tauri/target/release/bundle/setup/
//         PoPo_<version>_x64-setup.exe
//
// Order:
//   1. PoPo Uninstall: this same program built with no installer inside,
//      staged as target/release/popo-uninstall/PoPo Uninstall.exe. The NSIS
//      hooks install it next to popo.exe (hooks.nsh).
//   2. The app and its NSIS installer (`tauri build --bundles nsis`).
//   3. PoPo Setup, with that NSIS installer inside.
//
// Setup embeds the NSIS installer, so build order matters for signing:
// popo.exe and the NSIS installer are signed during `tauri build` (by
// bundle.windows.signCommand, once configured), and the Setup this script
// writes must be signed afterwards. See docs/CODE_SIGNING.md.

import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const desktop = join(root, "apps", "desktop");
const tauriDir = join(desktop, "src-tauri");
const setupDir = join(root, "apps", "setup");
const skipApp = process.argv.includes("--skip-app");

const { version } = JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8"));
const nsis = join(tauriDir, "target", "release", "bundle", "nsis", `PoPo_${version}_x64-setup.exe`);

const cargoSetup = (env) =>
  execFileSync(
    "cargo",
    ["build", "--release", "--locked", "--manifest-path", join(setupDir, "Cargo.toml")],
    { stdio: "inherit", env },
  );
const builtSetup = join(setupDir, "target", "release", "popo-setup.exe");

if (!skipApp) {
  console.log("Building PoPo Uninstall…");
  const env = { ...process.env };
  delete env.POPO_SETUP_PAYLOAD;
  cargoSetup(env);
  const stage = join(tauriDir, "target", "release", "popo-uninstall");
  mkdirSync(stage, { recursive: true });
  copyFileSync(builtSetup, join(stage, "PoPo Uninstall.exe"));

  console.log("Building the app and its NSIS installer…");
  execSync("pnpm tauri build --bundles nsis", { cwd: desktop, stdio: "inherit" });
}
if (!existsSync(nsis)) {
  console.error(`NSIS installer not found: ${nsis}\nRun without --skip-app first.`);
  process.exit(1);
}

console.log(`Building Setup around ${nsis}…`);
cargoSetup({ ...process.env, POPO_SETUP_PAYLOAD: nsis });

const outDir = join(tauriDir, "target", "release", "bundle", "setup");
mkdirSync(outDir, { recursive: true });
const output = join(outDir, `PoPo_${version}_x64-setup.exe`);
copyFileSync(builtSetup, output);

const bytes = readFileSync(output);
const sha256 = createHash("sha256").update(bytes).digest("hex");
console.log(`\nWrote ${output}`);
console.log(`  ${statSync(output).size.toLocaleString("en-US")} bytes`);
console.log(`  SHA-256 ${sha256}`);
