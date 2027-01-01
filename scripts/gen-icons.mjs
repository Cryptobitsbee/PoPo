#!/usr/bin/env node
/**
 * gen-icons.mjs: every PoPo icon that appears outside the app.
 *
 *   node scripts/gen-icons.mjs
 *
 * The "patch" mark (apps/desktop/brand/patch-02) with no tile behind it:
 * the app icon is the silver mark (patch-mark.png, from render-mark.mjs)
 * and the tray icon is the flat one used inside the app.
 *
 * Outputs:
 *   apps/desktop/src-tauri/icons/
 *     32x32.png, 128x128.png, 128x128@2x.png (256), icon.png (64)
 *     icon.ico (16 to 256): popo.exe, the taskbar, shortcuts, Settings →
 *       Apps, PoPo Setup and PoPo Uninstall
 *     tray.png: the flat mark
 *     msix/<size>.png: exact sizes for scripts/build-msix.ps1
 *   docs/assets/store/logo-300.png: the Partner Center listing logo
 */

import sharp from "sharp";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ICONS = path.join(ROOT, "apps/desktop/src-tauri/icons");

/** Pack PNG-encoded frames into one .ico (Vista and later read PNG frames). */
function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = 6 + 16 * frames.length;
  const entries = frames.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...frames.map((frame) => frame.data)]);
}

// ─── Outputs ──────────────────────────────────────────────────────

/** Sizes build-msix.ps1 needs: tiles, StoreLogo, and the taskbar targetsizes. */
const MSIX_SIZES = [16, 20, 24, 30, 32, 36, 40, 44, 48, 50, 60, 64, 72, 80, 88, 96, 100, 150, 256, 300];
const ICO_SIZES = [16, 20, 24, 30, 32, 36, 40, 48, 64, 256];

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

const PATCH = path.join(ROOT, "apps/desktop/brand/patch-02");
const MASTER = path.join(PATCH, "patch-mark.png");
const FLAT = path.join(PATCH, "patch-sidebar.svg");

async function patchPng(size) {
  const mark = await sharp(MASTER).resize(size, size, { kernel: "lanczos3" }).png().toBuffer();
  if (size > 64) return mark;
  // At taskbar sizes the soft shadow disappears, and silver vanishes on a
  // light taskbar. A tight dark edge keeps the shape.
  const edge = await sharp(mark).blur(0.7).linear([0, 0, 0, 1.5], [0, 0, 0, 0]).png().toBuffer();
  return sharp(edge)
    .composite([{ input: mark }])
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

/** The flat in-app mark, cropped close so it fills the tray slot. */
function trayPng(size) {
  const svg = fs
    .readFileSync(FLAT, "utf8")
    .replace('width="100" height="100" viewBox="0 0 100 100"', 'width="512" height="512" viewBox="4 4 92 92"');
  return sharp(Buffer.from(svg)).resize(size, size, { kernel: "lanczos3" }).png().toBuffer();
}

async function main() {
  for (const [name, size] of [
    ["32x32.png", 32],
    ["128x128.png", 128],
    ["128x128@2x.png", 256],
    ["icon.png", 64],
  ]) {
    write(path.join(ICONS, name), await patchPng(size));
  }

  const frames = [];
  for (const size of ICO_SIZES) frames.push({ size, data: await patchPng(size) });
  write(path.join(ICONS, "icon.ico"), buildIco(frames));

  write(path.join(ICONS, "tray.png"), await trayPng(32));

  for (const size of MSIX_SIZES) {
    write(path.join(ICONS, "msix", `${size}.png`), await patchPng(size));
  }

  write(path.join(ROOT, "docs/assets/store/logo-300.png"), await patchPng(300));

  console.log(`[gen-icons] patch icons in ${path.relative(ROOT, ICONS)} (MSIX ${MSIX_SIZES.length} sizes)`);
}

await main();
