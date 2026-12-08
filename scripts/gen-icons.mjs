#!/usr/bin/env node
/**
 * gen-icons.mjs: every PoPo icon that appears outside the app.
 *
 *   node scripts/gen-icons.mjs
 *
 * The mark is drawn as vectors from its grid, apps/setup/src/logo.rs
 * (generated from docs/assets/logo-dark.png by gen-setup-logo.mjs), so
 * every size is rendered natively instead of being shrunk from one PNG.
 *
 * The tile has depth after Zed's app icon ("subtle" in the logo round
 * where it was chosen): lighter at the top and near-black at the bottom,
 * a soft sheen near the top, and a faint light rim along the top edge.
 * Inside the app the mark stays bare, on the app's own dark canvas.
 *
 * Small sizes (40 px and below) draw the letters solid, without the echo
 * layer and a little larger: at taskbar size the dots and echo blur into
 * a faint grey, which is what made the mark hard to see.
 *
 * Outputs:
 *   apps/desktop/src-tauri/icons/
 *     32x32.png, 128x128.png, 128x128@2x.png (256), icon.png (64)
 *     icon.ico (16, 20, 24, 30, 32, 36, 40, 48, 64, 256): popo.exe, the
 *       taskbar, the tray, shortcuts, Settings → Apps, PoPo Setup and
 *       PoPo Uninstall
 *     msix/<size>.png: exact sizes for scripts/build-msix.ps1
 *   docs/assets/store/logo-300.png: the Partner Center listing logo
 *   apps/desktop/src-tauri/assets/oauth/popo-icon.svg: the sign-in page
 *   apps/desktop/public/popo-mark.svg: the bare mark, for in-app use
 *
 * scripts/gen-installer-images.mjs draws the same icon into the NSIS
 * installer's banner images.
 */

import sharp from "sharp";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOGO_RS = path.join(ROOT, "apps/setup/src/logo.rs");
const ICONS = path.join(ROOT, "apps/desktop/src-tauri/icons");

// ─── The mark's grid ───────────────────────────────────────────────

export function readMark() {
  const source = fs.readFileSync(LOGO_RS, "utf8");
  const constant = (name) => Number(new RegExp(`${name}: \\w+ = ([\\d.]+);`).exec(source)[1]);
  const block = source.slice(source.indexOf("SQUARES"));
  const squares = [...block.matchAll(/\((\d+), (\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const mark = {
    columns: constant("COLUMNS"),
    rows: constant("ROWS"),
    echoOffset: constant("ECHO_OFFSET"),
    squareSize: constant("SQUARE_SIZE"),
    squares,
  };
  if (squares.length < 50) throw new Error(`logo.rs: only ${squares.length} squares found`);
  return mark;
}

const INK = "#ffffff";
/** Echo opacity, as in docs/assets/logo-dark.png (alpha 78 of 255). */
const ECHO_ALPHA = 0.31;

/**
 * SVG shapes of the mark, centred in a `size` square.
 *   width: the mark's width as a share of `size`
 *   small: solid letters, no echo (taskbar sizes)
 */
export function markShapes(mark, size, { width, small = false }) {
  const columns = small ? mark.columns - mark.echoOffset : mark.columns;
  const rows = small ? mark.rows - mark.echoOffset : mark.rows;
  const cell = (size * width) / columns;
  const left = (size - columns * cell) / 2;
  const top = (size - rows * cell) / 2;
  const f = (n) => +n.toFixed(3);
  const parts = [];
  if (!small) {
    const r = cell * 0.47;
    parts.push(`<g fill="${INK}" fill-opacity="${ECHO_ALPHA}">`);
    for (const [c, rr] of mark.squares) {
      const cx = left + (c + mark.echoOffset + 0.5) * cell;
      const cy = top + (rr + mark.echoOffset + 0.5) * cell;
      parts.push(`<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}"/>`);
    }
    parts.push("</g>");
  }
  // Solid letters: each cell fills its pitch and slightly overlaps the
  // next, so neighbouring squares merge into strokes without seams.
  const side = small ? cell * 1.04 : cell * mark.squareSize;
  const radius = small ? 0 : cell * 0.08;
  parts.push(`<g fill="${INK}">`);
  for (const [c, rr] of mark.squares) {
    const x = left + (c + 0.5) * cell - side / 2;
    const y = top + (rr + 0.5) * cell - side / 2;
    parts.push(
      `<rect x="${f(x)}" y="${f(y)}" width="${f(side)}" height="${f(side)}"${radius ? ` rx="${f(radius)}"` : ""}/>`,
    );
  }
  parts.push("</g>");
  return parts.join("");
}

// ─── The tile ─────────────────────────────────────────────────────

const RADIUS = 0.1875; // share of the side, as before
const TILE = {
  top: "#242424",
  middle: "#151515", // at 55 % height
  bottom: "#0a0a0a",
  sheenAlpha: 0.063,
  rimAlpha: 0.18,
};

/** SVG for the tile; `id` keeps ids unique when several are inlined. */
export function tileShapes(size, id = "t") {
  const r = size * RADIUS;
  const rim = Math.max(1, size * 0.006);
  const f = (n) => +n.toFixed(3);
  // The rim fades out by 38 % of the height, (1 - t / 0.38) ^ 1.6.
  const rimStops = [0, 0.1, 0.2, 0.3, 0.38]
    .map((t) => {
      const a = TILE.rimAlpha * Math.pow(Math.max(0, 1 - t / 0.38), 1.6);
      return `<stop offset="${t}" stop-color="#fff" stop-opacity="${a.toFixed(4)}"/>`;
    })
    .join("");
  return `<defs>
<linearGradient id="${id}-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${TILE.top}"/><stop offset="0.55" stop-color="${TILE.middle}"/><stop offset="1" stop-color="${TILE.bottom}"/></linearGradient>
<linearGradient id="${id}-rim" x1="0" y1="0" x2="0" y2="1">${rimStops}</linearGradient>
<filter id="${id}-blur" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${f(size * 0.12)}"/></filter>
<clipPath id="${id}-clip"><rect width="${size}" height="${size}" rx="${f(r)}"/></clipPath>
</defs>
<rect width="${size}" height="${size}" rx="${f(r)}" fill="url(#${id}-bg)"/>
<g clip-path="url(#${id}-clip)"><ellipse cx="${f(size * 0.575)}" cy="${f(size * -0.05)}" rx="${f(size * 0.475)}" ry="${f(size * 0.5)}" fill="#fff" fill-opacity="${TILE.sheenAlpha}" filter="url(#${id}-blur)"/></g>
<rect x="${f(rim / 2)}" y="${f(rim / 2)}" width="${f(size - rim)}" height="${f(size - rim)}" rx="${f(r - rim / 2)}" fill="none" stroke="url(#${id}-rim)" stroke-width="${f(rim)}"/>`;
}

/** The app icon's shapes at one size: the tile and the mark. */
export function iconShapes(mark, size, id = "t") {
  const small = size <= 40;
  return tileShapes(size, id) + markShapes(mark, size, { width: small ? 0.8 : 0.652, small });
}

/** The app icon at one size, as an SVG document. */
export function iconSvg(mark, size) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${iconShapes(mark, size)}</svg>`;
}

export async function iconPng(mark, size) {
  return sharp(Buffer.from(iconSvg(mark, size)))
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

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

async function main() {
  const mark = readMark();

  for (const [name, size] of [
    ["32x32.png", 32],
    ["128x128.png", 128],
    ["128x128@2x.png", 256],
    ["icon.png", 64],
  ]) {
    write(path.join(ICONS, name), await iconPng(mark, size));
  }

  const frames = [];
  for (const size of ICO_SIZES) frames.push({ size, data: await iconPng(mark, size) });
  write(path.join(ICONS, "icon.ico"), buildIco(frames));

  for (const size of MSIX_SIZES) {
    write(path.join(ICONS, "msix", `${size}.png`), await iconPng(mark, size));
  }

  write(path.join(ROOT, "docs/assets/store/logo-300.png"), await iconPng(mark, 300));

  // The sign-in page draws the icon inline (its CSP blocks images).
  const page = 64;
  write(
    path.join(ROOT, "apps/desktop/src-tauri/assets/oauth/popo-icon.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg" width="${page}" height="${page}" viewBox="0 0 ${page} ${page}" role="img" aria-label="PoPo">${tileShapes(page, "popo")}${markShapes(mark, page, { width: 0.652 })}</svg>\n`,
  );

  // The bare mark, cropped to its grid, for the app itself.
  const w = mark.columns * 10;
  const h = mark.rows * 10;
  // Whole `y` / `cy` attributes only: `fill-opacity="0.31"` ends in `y="`.
  const bare = markShapes(mark, w, { width: 1 }).replace(/(\s)(c?y)="(-?[\d.]+)"/g, (all, space, name, value) => {
    const shift = (w - h) / 2;
    return `${space}${name}="${+(Number(value) - shift).toFixed(3)}"`;
  });
  write(
    path.join(ROOT, "apps/desktop/public/popo-mark.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">${bare}</svg>\n`,
  );

  console.log(
    `[gen-icons] icons in ${path.relative(ROOT, ICONS)} (ICO ${ICO_SIZES.join(", ")}; MSIX ${MSIX_SIZES.length} sizes), ` +
      "the Store logo, the sign-in page icon and popo-mark.svg",
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
