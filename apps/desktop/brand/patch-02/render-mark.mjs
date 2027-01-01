/**
 * Renders patch-mark.png: the metallic patch symbol on its own, with no
 * tile behind it, for the taskbar, Start menu and installer icons.
 *
 *   node apps/desktop/brand/patch-02/render-mark.mjs
 *
 * The shading is the one used for the earlier tile (patch-icon-large.png).
 * The soft shadow keeps the silver readable on a light taskbar.
 */
import sharp from "sharp";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const n = 2048;
const length = n * n;
const clamp = (v) => Math.max(0, Math.min(1, v));
const byte = (v) => Math.round(clamp(v / 255) * 255);
let seed = 176;
const grain = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5);

// The same drawing as the in-app mark, cropped close to its ink.
const art = readFileSync(join(dir, "patch-sidebar.svg"), "utf8")
  .replace('width="100" height="100" viewBox="0 0 100 100"', `width="${n}" height="${n}" viewBox="3 3 94 94"`)
  .replace('fill="#9a978c"', 'fill="white"');
const alpha = await sharp(Buffer.from(art)).extractChannel("alpha").raw().toBuffer();

// Distance from each silver pixel to the cut edge, including both eye holes.
const dist = Float32Array.from(alpha, (v) => (v ? Math.min(64, (v / 255) * 64) : 0));
for (const step of [1, -1]) {
  for (let p = step > 0 ? n : length - n - 1; p >= n && p < length - n; p += step) {
    if (!dist[p]) continue;
    const q = p - step * n;
    dist[p] = Math.min(
      dist[p],
      1 + Math.min(dist[p - step], dist[q]),
      Math.SQRT2 + Math.min(dist[q + 1], dist[q - 1]),
    );
  }
}

// Wide studio reflections on the satin face; a polished chamfer around it.
const silver = [[0, 178], [0.14, 232], [0.26, 252], [0.44, 180], [0.54, 161], [0.64, 196], [0.76, 246], [0.84, 226], [1, 140]];
function reflection(t) {
  for (let k = 1; k < silver.length; k++) {
    const [b, high] = silver[k];
    const [a, low] = silver[k - 1];
    if (t <= b) return low + (high - low) * clamp((t - a) / (b - a));
  }
  return 140;
}

const metal = Buffer.alloc(length * 4);
const bevelWidth = 24;
for (let y = 0; y < n; y++) {
  const row = grain() * 5;
  let brush = 0;
  for (let x = 0; x < n; x++) {
    const p = n * y + x;
    if (!alpha[p]) continue;
    const u = x / n;
    const v = y / n;
    brush = 0.96 * brush + grain() * 3.7;
    const d = dist[p];
    const t = 0.55 * u + 0.45 * v + 0.012 * Math.sin(u * 6 + v * 3);
    const face = reflection(t) + row + brush + grain() * 8;
    let level = face;
    if (d < bevelWidth) {
      const a = dist[p + 6] - dist[p - 6];
      const b = dist[p + 6 * n] - dist[p - 6 * n];
      const light = (0.54 * a + 0.84 * b) / (Math.hypot(a, b) || 1);
      const f = d / bevelWidth;
      const bevel = 137 + 107 * light + 32 * Math.cos(11 * f + light * 2) + 54 * Math.exp(-(((f - 0.27) / 0.14) ** 2));
      level = bevel + (face - bevel) * clamp((f - 0.64) / 0.36);
    }
    metal.fill(byte(level), 4 * p, 4 * p + 3);
    metal[4 * p + 3] = alpha[p];
  }
}

const mark = await sharp(metal, { raw: { width: n, height: n, channels: 4 } }).png().toBuffer();
const shadow = await sharp(mark).blur(14).linear([0, 0, 0, 0.55], [0, 0, 0, 0]).png().toBuffer();
const flat = await sharp({ create: { width: n, height: n, channels: 4, background: "#00000000" } })
  .composite([
    { input: shadow, top: 8, left: 0 },
    { input: mark, top: 0, left: 0 },
  ])
  .png()
  .toBuffer();
await sharp(flat).resize(1024, 1024).png({ compressionLevel: 9 }).toFile(join(dir, "patch-mark.png"));
console.log("patch-mark.png written");
