#!/usr/bin/env node
// Writes THIRD_PARTY_NOTICES.txt: the license of every Rust crate compiled
// into popo.exe or PoPo Setup (apps/setup), and every npm package that can
// end up in the interface bundle. The installer ships the file, as the MIT, BSD, ISC and OFL terms of
// those components require.
//
// Needs cargo-about 0.9 or later and pnpm:
//   cargo install cargo-about --locked --features cli
//   node scripts/gen-third-party-notices.mjs
//
// Run it again before every release (see docs/RELEASE_SECURITY_CHECKLIST.md),
// and commit the result. The output is sorted and carries no date, so an
// unchanged dependency tree gives a byte-identical file.

import { execSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "apps", "desktop", "src-tauri");
const setupDir = join(root, "apps", "setup");
/** Our own crates; LICENSE covers them. */
const OWN_CRATES = new Set(["popo", "popo-setup"]);
const outFile = join(root, "THIRD_PARTY_NOTICES.txt");

const LICENSE_FILE = /^(licen[cs]e|copying|copyright|notice)/i;
const RULE = "=".repeat(78);
const SUBRULE = "-".repeat(78);

// npm counterpart of `accepted` in src-tauri/about.toml. Every identifier in
// a package's license expression must be listed, so a copyleft or unknown
// license stops the generator for a human to review.
const NPM_ACCEPTED = new Set([
  "Apache-2.0",
  "MIT",
  "ISC",
  "0BSD",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
  "SIL OPEN FONT LICENSE", // geist: the OFL-1.1 text is in its LICENSE.txt
  "OFL-1.1",
]);

function run(command) {
  // stderr is kept quiet on success: cargo-about warns about every
  // clarification in the shared about.toml whose crate is not in the
  // Setup graph. On failure it is shown in full.
  try {
    return execSync(command, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    process.stderr.write(error.stderr ?? "");
    throw error;
  }
}

/** LF line endings, no trailing spaces, no leading or trailing blank lines. */
function clean(text) {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+/, "")
    .replace(/\s+$/, "");
}

/**
 * Key under which identical license texts are printed once. Only whitespace
 * and an unfilled Apache-2.0 appendix are ignored: the appendix explains how
 * to apply the license and holds a notice only when its placeholders were
 * replaced, in which case the text stays separate.
 */
function dedupKey(id, text) {
  const end = "END OF TERMS AND CONDITIONS";
  let body = text;
  const at = body.indexOf(end);
  if (at >= 0 && /\[yyyy\]|\{yyyy\}/.test(body.slice(at))) {
    body = body.slice(0, at + end.length);
  }
  return `${id}\u0000${body.replace(/\s+/g, " ").trim()}`;
}

function licenseFiles(dir) {
  return readdirSync(dir)
    .filter((name) => LICENSE_FILE.test(name) && statSync(join(dir, name)).isFile())
    .sort();
}

/** Copyright lines from the license files a package ships, if any. */
function copyrightLines(dir) {
  const placeholder = /<year>|<owner>|\[yyyy\]|\{yyyy\}|copyright (holders?|owner|notice)/i;
  // "Copyright (c) 2016 Dropbox", "Copyright The X Developers", "(c) 2020 Y".
  // License bodies also contain "copyright license to..." and "(c) You must",
  // which these deliberately do not match.
  const notice = /^(?:[Cc]opyright|COPYRIGHT)\s+(?:\([cC]\)\s*|©\s*)?(?:\d{4}|[A-Z])|^(?:\([cC]\)|©)\s*\d{4}/;
  const lines = new Set();
  for (const name of licenseFiles(dir)) {
    for (const line of clean(readFileSync(join(dir, name), "utf8")).split("\n")) {
      const trimmed = line.replace(/^[\s*#/]+/, "").trim();
      if (notice.test(trimmed) && !placeholder.test(trimmed)) lines.add(trimmed);
    }
  }
  return [...lines];
}

function byName(a, b) {
  return a.name === b.name
    ? a.version.localeCompare(b.version, "en", { numeric: true })
    : a.name < b.name
      ? -1
      : 1;
}

class Section {
  constructor() {
    this.groups = new Map();
  }

  add(id, name, text, user) {
    const body = clean(text);
    const key = dedupKey(id, body);
    let group = this.groups.get(key);
    if (!group) {
      group = { id, name, text: body, users: [] };
      this.groups.set(key, group);
    }
    if (!group.users.some((u) => u.name === user.name && u.version === user.version)) {
      group.users.push(user);
    }
  }

  sorted() {
    const groups = [...this.groups.values()];
    for (const group of groups) group.users.sort(byName);
    return groups.sort((a, b) =>
      a.id === b.id ? byName(a.users[0], b.users[0]) : a.id < b.id ? -1 : 1,
    );
  }

  /** Distinct name@version count. */
  componentCount() {
    const seen = new Set();
    for (const group of this.groups.values()) {
      for (const user of group.users) seen.add(`${user.name}@${user.version}`);
    }
    return seen.size;
  }

  render() {
    const out = [];
    for (const group of this.sorted()) {
      const title = group.name === group.id ? group.id : `${group.name} (${group.id})`;
      out.push(SUBRULE, title, "", "Used by:");
      for (const user of group.users) {
        out.push(`  ${user.name} ${user.version}${user.url ? `  <${user.url}>` : ""}`);
        for (const line of user.notices ?? []) out.push(`      ${line}`);
      }
      out.push("", group.text, "");
    }
    return out.join("\n");
  }
}

// --- Rust ------------------------------------------------------------------

const rust = new Section();
// One about.toml (accepted licenses, clarifications) for both crates.
const aboutConfig = join(tauriDir, "about.toml");
const aboutRuns = [tauriDir, setupDir].map((dir) =>
  JSON.parse(
    run(
      `cargo about generate --format json --fail --locked -c "${aboutConfig}" -m "${join(dir, "Cargo.toml")}"`,
    ),
  ),
);
const about = { licenses: aboutRuns.flatMap((r) => r.licenses) };

for (const license of about.licenses) {
  // Texts cargo-about had to synthesize keep their "<year> <owner>"
  // placeholders, so each crate gets its own copyright line printed under
  // it. Apache-2.0 has no copyright line to fill in.
  const synthesized = !license.source_path && license.id !== "Apache-2.0";
  for (const { crate } of license.used_by) {
    if (OWN_CRATES.has(crate.name)) continue; // covered by LICENSE
    const user = {
      name: crate.name,
      version: crate.version,
      url: crate.repository || crate.homepage || `https://crates.io/crates/${crate.name}`,
    };
    if (synthesized) {
      const lines = copyrightLines(dirname(crate.manifest_path));
      user.notices = lines.length
        ? lines
        : [`Authors (from Cargo.toml): ${(crate.authors ?? []).join(", ") || "not listed"}`];
      if (!lines.length) {
        console.warn(
          `warning: ${crate.name} ${crate.version} (${license.id}) has no license file with a ` +
            "copyright line. Add a clarification to src-tauri/about.toml.",
        );
      }
    }
    rust.add(license.id, license.name, license.text, user);
  }
}

// --- npm -------------------------------------------------------------------

const npm = new Section();
const apacheText = readFileSync(join(root, "LICENSE"), "utf8");
const listing = JSON.parse(run("pnpm --filter desktop licenses list --prod --json"));
// Full license names for headings, reusing the ones cargo-about reports.
const licenseNames = new Map(about.licenses.map((l) => [l.id, l.name]));
licenseNames.set("SIL OPEN FONT LICENSE", "SIL Open Font License 1.1");

for (const [license, packages] of Object.entries(listing)) {
  const ids = license.split(/\s+(?:OR|AND|WITH)\s+|[()]/).filter(Boolean);
  const rejected = ids.filter((id) => !NPM_ACCEPTED.has(id));
  if (rejected.length) {
    const names = packages.map((p) => p.name).join(", ");
    throw new Error(`Unreviewed npm license "${license}" (${rejected.join(", ")}) used by ${names}`);
  }

  for (const pkg of packages) {
    for (const dir of pkg.paths) {
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      const repository =
        typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
      const user = {
        name: pkg.name,
        version: manifest.version,
        url: (manifest.homepage || repository || `https://www.npmjs.com/package/${pkg.name}`)
          .replace(/^git\+/, "")
          .replace(/\.git$/, ""),
      };

      const files = licenseFiles(dir);
      let text;
      if (files.length) {
        text = files
          .map((name) => {
            const body = clean(readFileSync(join(dir, name), "utf8"));
            return files.length > 1 ? `[${name}]\n${body}` : body;
          })
          .join("\n\n");
      } else if (license === "Apache-2.0") {
        // The Firebase packages publish no license file; their package.json
        // names Apache-2.0, whose full text is the same as PoPo's LICENSE.
        text = apacheText;
      } else {
        throw new Error(`${pkg.name}@${manifest.version} (${license}) ships no license file`);
      }
      npm.add(license, licenseNames.get(license) ?? license, text, user);
    }
  }
}

// --- Output ----------------------------------------------------------------

const version = JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8")).version;
const rustCount = rust.componentCount();
const npmCount = npm.componentCount();

const header = `PoPo ${version} for Windows: third-party software notices
${RULE}

PoPo is licensed under the Apache License, Version 2.0. See LICENSE.

The PoPo installer also contains the open-source software listed below. Each
component is distributed under its own license, reproduced in full here.

Part 1. Rust crates compiled into PoPo and PoPo Setup (${rustCount})
Part 2. JavaScript packages for the interface (${npmCount})

Generated by scripts/gen-third-party-notices.mjs from Cargo.lock and
pnpm-lock.yaml. Regenerate it rather than editing it by hand.
`;

const output = [
  header,
  RULE,
  `PART 1. RUST CRATES COMPILED INTO POPO AND POPO SETUP (${rustCount})`,
  RULE,
  "",
  rust.render(),
  RULE,
  `PART 2. JAVASCRIPT PACKAGES FOR THE INTERFACE (${npmCount})`,
  RULE,
  "",
  npm.render(),
].join("\n");

writeFileSync(outFile, `${output.replace(/\s+$/, "")}\n`, "utf8");
console.log(
  `Wrote ${outFile}: ${rustCount} crates, ${npmCount} npm packages, ` +
    `${rust.groups.size + npm.groups.size} license texts, ${Buffer.byteLength(output)} bytes.`,
);
