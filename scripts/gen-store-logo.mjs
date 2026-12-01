#!/usr/bin/env node
// Writes docs/assets/store/logo-300.png: the 300 x 300 Store logo for the
// Partner Center listing (Store listings → Store logos → 1:1 square). Same
// tile as the app icon (scripts/gen-icons-from-png.mjs): the PoPo mark on
// a dark rounded square.
//
//   node scripts/gen-store-logo.mjs

import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mark = join(root, "apps", "desktop", "public", "popo-mark.png");
const outDir = join(root, "docs", "assets", "store");
const SIZE = 300;
const radius = Math.round(SIZE * 0.1875);

const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#161616" />
      <stop offset="100%" stop-color="#0a0a0a" />
    </linearGradient>
  </defs>
  <rect width="${SIZE}" height="${SIZE}" rx="${radius}" ry="${radius}" fill="url(#bg)" />
  <rect x="0.5" y="0.5" width="${SIZE - 1}" height="${SIZE - 1}" rx="${radius - 0.5}" ry="${radius - 0.5}"
    fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1" />
</svg>`;

mkdirSync(outDir, { recursive: true });
const logo = await sharp(mark)
  .resize(SIZE, SIZE, { fit: "contain", kernel: sharp.kernel.lanczos3 })
  .png()
  .toBuffer();
const target = join(outDir, "logo-300.png");
await sharp(Buffer.from(tile))
  .composite([{ input: logo, left: 0, top: 0 }])
  .png({ compressionLevel: 9 })
  .toFile(target);
console.log(`Wrote ${target}`);
