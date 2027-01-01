#!/usr/bin/env node
// Builds the README's images in docs/assets/readme/ from the v3 marketing set.
//
//   node scripts/marketing/build.mjs --set v3   (only if the scenes changed)
//   node scripts/marketing/readme-assets.mjs
//
// The pictures become WebP, about a tenth of the PNG size. The link buttons
// are rendered in the app's pixel font, since GitHub strips CSS from READMEs.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const source = join(root, "docs", "assets", "marketing", "v3", "github");
const out = join(root, "docs", "assets", "readme");
mkdirSync(out, { recursive: true });

const PICTURES = {
  cover: "01-cover",
  anywhere: "02-anywhere",
  cleanup: "03-cleanup",
  edit: "04-edit",
  modes: "05-modes",
  languages: "06-languages",
  snippets: "07-snippets",
  history: "08-history",
  free: "09-yours",
};
for (const [name, file] of Object.entries(PICTURES)) {
  await sharp(join(source, `${file}.png`))
    .resize({ width: 1600 })
    .webp({ quality: 86 })
    .toFile(join(out, `${name}.webp`));
}

// ── Link buttons ────────────────────────────────────────────────────
const HEIGHT = 48;
const BUTTONS = {
  store: { label: "Get it from Microsoft Store", width: 330, primary: true },
  download: { label: "Download for Windows 10", width: 290 },
  guide: { label: "User guide", width: 150 },
  privacy: { label: "Privacy", width: 126 },
};

const site = mkdtempSync(join(tmpdir(), "popo-readme-"));
copyFileSync(
  join(root, "apps", "desktop", "public", "fonts", "GeistPixel-Square.woff2"),
  join(site, "pixel.woff2"),
);
writeFileSync(
  join(site, "button.html"),
  `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Pixel; src: url(pixel.woff2); }
html, body { margin: 0; height: ${HEIGHT}px; overflow: hidden; }
body { display: flex; align-items: center; justify-content: center; box-sizing: border-box;
  border: 1px solid #3a3935; border-radius: 12px; background: #141413; color: #edebe6;
  font: 500 17px/1 Pixel, monospace; -webkit-font-smoothing: antialiased; }
body.primary { background: #edebe6; border-color: #cfccc4; color: #141413; }
</style><body><script>
const q = new URLSearchParams(location.search);
document.body.textContent = q.get("label");
if (q.has("primary")) document.body.className = "primary";
</script>`,
);
const steps = Object.entries(BUTTONS).flatMap(([name, button]) => [
  { viewport: [button.width, HEIGHT] },
  { goto: `/button.html?label=${encodeURIComponent(button.label)}${button.primary ? "&primary" : ""}` },
  { wait: 400 },
  { shot: name },
]);
writeFileSync(join(site, "steps.json"), JSON.stringify(steps));
const shots = join(site, "shots");
const result = spawnSync(
  process.execPath,
  [join(root, "scripts", "screenshot-ui.mjs"), join(site, "steps.json"), "--root", site, "--out", shots, "--scale", "2"],
  { stdio: "inherit" },
);
if (result.status !== 0) process.exit(result.status ?? 1);

// Screenshots are opaque: cut the rounded corners so both GitHub themes work.
for (const [name, button] of Object.entries(BUTTONS)) {
  const [w, h] = [button.width * 2, HEIGHT * 2];
  const mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="24"/></svg>`);
  await sharp(join(shots, `${name}.png`))
    .ensureAlpha()
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toFile(join(out, `button-${name}.png`));
}
rmSync(site, { recursive: true, force: true });
console.log(`Done: ${out}`);
