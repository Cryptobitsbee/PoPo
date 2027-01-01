#!/usr/bin/env node
// Builds the README's animated images in docs/assets/readme/.
//
//   node scripts/marketing/readme-assets.mjs
//
// GitHub strips styling from READMEs but shows SVG images with their CSS
// animations. An SVG used as an image can't load anything, so the fonts are
// embedded. Each file loops, and shows its end state with reduced motion.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = join(root, "docs", "assets", "readme");
const fonts = join(root, "apps", "desktop", "public", "fonts");
mkdirSync(out, { recursive: true });

const font = (family, file) =>
  `@font-face{font-family:${family};src:url(data:font/woff2;base64,${readFileSync(file).toString("base64")}) format("woff2")}`;
const PIXEL = font("Pixel", join(fonts, "GeistPixel-Square.woff2"));
const sansDir = join(root, "node_modules", ".pnpm", "geist@1.9.2", "node_modules", "geist", "dist", "fonts", "geist-sans");
const SANS = font("Sans", join(sansDir, "Geist-Regular.woff2"));

const INK = "#edebe6";
const DIM = "#9a978c";
const MARK = readFileSync(join(root, "apps", "desktop", "brand", "patch-02", "patch-sidebar.svg"), "utf8")
  .replace(/^[\s\S]*?<svg[^>]*>/, "")
  .replace(/<\/svg>\s*$/, "")
  .replaceAll("#9a978c", INK);

/**
 * Keyframes for something visible from `from` to `to` percent of the loop,
 * fading over `fade` percent at each end.
 */
const shown = (name, from, to, fade = 3) =>
  `@keyframes ${name}{0%,${from}%{opacity:0}${from + fade}%,${to}%{opacity:1}${to + fade}%,100%{opacity:0}}`;

const card = (width, height, css, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">
<style>${PIXEL}${SANS}
text{font-family:Sans,'Segoe UI',system-ui,sans-serif;fill:${INK}}
.pixel{font-family:Pixel,ui-monospace,monospace}
.dim{fill:${DIM}}
${css}
</style>
<rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="28" fill="#0d0d0d" stroke="#2c2a27" stroke-width="2"/>
${body}
</svg>
`;

/** The recording pill with its waveform, centred on (cx, cy). */
function pill(cx, cy, cls) {
  const levels = [0.25, 0.5, 0.35, 0.75, 0.55, 0.9, 0.45, 1, 0.85, 0.5, 0.95, 0.6, 0.75, 0.35, 0.55, 0.25];
  const bars = levels
    .map((level, i) => {
      const h = 8 + level * 34;
      const x = cx - 93 + i * 12;
      return `<rect class="bar" x="${x}" y="${cy - h / 2}" width="6" height="${h}" rx="3" fill="${INK}" style="animation-delay:-${((i * 7) % 11) / 10}s"/>`;
    })
    .join("");
  return `<g class="${cls}"><rect x="${cx - 132}" y="${cy - 38}" width="264" height="76" rx="38" fill="#171716" stroke="#3d3a36" stroke-width="2"/>${bars}</g>`;
}
const BARS = `.bar{transform-box:fill-box;transform-origin:center;animation:bar 1.1s ease-in-out infinite alternate}
@keyframes bar{from{transform:scaleY(.35)}to{transform:scaleY(1)}}`;

const STILL = (hide, show) =>
  `@media (prefers-reduced-motion:reduce){*{animation:none!important}${hide}{opacity:0}${show}{opacity:1}}`;

// ── Hero: say it messy, get it clean ────────────────────────────────
// `narrow` is the phone layout: a smaller canvas, so text stays readable.
function hero(narrow) {
  const LOOP = 10;
  const [w, h, cx] = narrow ? [640, 520, 320] : [1200, 470, 600];
  // [word, filler]
  const said = [["Um,", 1], ["let’s", 0], ["meet", 0], ["on", 0], ["Thursday,", 1], ["sorry,", 1], ["Friday", 0], ["at", 0], ["four.", 0]];
  const word = ([text, filler], i) => `<tspan class="w w${i}${filler ? " filler" : ""}">${text} </tspan>`;
  // The narrow canvas wraps the sentence after "sorry,".
  const raw = narrow
    ? [said.slice(0, 6), said.slice(6)]
        .map((line, l) => `<text class="raw" x="${cx}" y="${428 + l * 44}" font-size="32" text-anchor="middle">${line.map((entry, i) => word(entry, i + l * 6)).join("")}</text>`)
        .join("")
    : `<text class="raw" x="${cx}" y="418" font-size="32" text-anchor="middle">${said.map(word).join("")}</text>`;
  const wordCss = said
    .map((_, i) => {
      const at = 9 + i * 4;
      return `.w${i}{animation-name:w${i}}@keyframes w${i}{0%,${at}%{fill-opacity:0}${at + 2}%,100%{fill-opacity:1}}`;
    })
    .join("");
  const css = `${BARS}
.w{animation-duration:${LOOP}s;animation-iteration-count:infinite;fill:${DIM}}
${wordCss}
.filler{text-decoration:line-through}
.raw,.clean,.rec,.rest{animation:${LOOP}s infinite}
.rec{animation-name:rec}.raw{animation-name:raw}.clean{animation-name:clean}.rest{animation-name:rest}
${shown("rec", 4, 50)}
${shown("raw", 4, 55)}
${shown("clean", 60, 93)}
@keyframes rest{0%,3%{opacity:1}6%,52%{opacity:0}56%,100%{opacity:1}}
.caret{animation:blink 1s steps(1) infinite}@keyframes blink{50%{opacity:0}}
.clean,.rec{opacity:0}
${STILL(".raw,.rec", ".clean,.rest")}`;
  const [top, title, titleSize, sub, pillY] = narrow ? [46, 190, 60, 242, 328] : [44, 176, 76, 224, 312];
  const body = `
<g transform="translate(${cx - 69} ${top}) scale(.44)">${MARK}</g>
<text class="pixel" x="${cx - 10}" y="${top + 33}" font-size="34">PoPo</text>
<text class="pixel" x="${cx}" y="${title}" font-size="${titleSize}" text-anchor="middle">Hold. Talk. Let go.</text>
<text class="dim" x="${cx}" y="${sub}" font-size="24" text-anchor="middle">Voice typing for Windows</text>
<rect class="rest" x="${cx - 48}" y="${pillY - 8}" width="96" height="16" rx="8" fill="#2c2a27"/>
${pill(cx, pillY, "rec")}
${raw}
<g class="clean"><text x="${cx}" y="${narrow ? 448 : 418}" font-size="${narrow ? 34 : 36}" text-anchor="middle">Let’s meet on Friday at four.<tspan class="caret">▏</tspan></text></g>`;
  return card(w, h, css, body);
}

// ── Edit by voice: select, speak, replaced ──────────────────────────
function edit(narrow) {
  const LOOP = 10;
  const css = `${BARS}
.select,.before,.after,.rec{animation:${LOOP}s infinite}
.select{transform-box:fill-box;transform-origin:left;animation-name:select}
@keyframes select{0%,8%{transform:scaleX(0);opacity:1}20%,55%{transform:scaleX(1);opacity:1}60%,100%{transform:scaleX(1);opacity:0}}
.before{animation-name:before}@keyframes before{0%,55%{opacity:1}60%,95%{opacity:0}100%{opacity:1}}
.after{animation-name:after;opacity:0}${shown("after", 60, 92)}
.rec{animation-name:rec;opacity:0}${shown("rec", 22, 54)}
${STILL(".before,.select,.rec", ".after")}`;
  // The text box: to the right on the wide canvas, below on the narrow one.
  const [bx, by] = narrow ? [50, 188] : [580, 40];
  const tx = bx + 48;
  const intro = narrow
    ? `<text class="pixel" x="320" y="90" font-size="50" text-anchor="middle">Edit by voice.</text>
<text class="dim" x="320" y="140" font-size="25" text-anchor="middle">Select text and say what to change.</text>
${pill(320, 532, "rec")}
<text class="rec" x="320" y="606" font-size="26" text-anchor="middle">“Make it a numbered list.”</text>`
    : `<text class="pixel" x="80" y="100" font-size="52">Edit by voice.</text>
<text class="dim" x="80" y="148" font-size="24">Select text, hold the same</text>
<text class="dim" x="80" y="182" font-size="24">shortcut, say what to change.</text>
${pill(212, 266, "rec")}
<text class="rec" x="80" y="342" font-size="24">“Make it a numbered list.”</text>`;
  const body = `${intro}
<rect x="${bx}" y="${by}" width="540" height="${narrow ? 274 : 308}" rx="18" fill="#171716" stroke="#2c2a27" stroke-width="2"/>
<rect class="select" x="${tx - 4}" y="${by + 85}" width="438" height="44" rx="4" fill="#3d3a36"/>
<rect class="select" x="${tx - 4}" y="${by + 135}" width="328" height="44" rx="4" fill="#3d3a36"/>
<g class="before" font-size="30">
<text x="${tx}" y="${by + 117}">book the room, print the menus</text>
<text x="${tx}" y="${by + 167}">and then call the florist</text>
</g>
<g class="after" font-size="30">
<text x="${tx}" y="${by + 87}">1. Book the room.</text>
<text x="${tx}" y="${by + 147}">2. Print the menus.</text>
<text x="${tx}" y="${by + 207}">3. Call the florist.</text>
</g>`;
  return narrow ? card(640, 650, css, body) : card(1200, 388, css, body);
}

// ── Link buttons ────────────────────────────────────────────────────
function button(label, width, primary) {
  const [fill, stroke, ink] = primary ? [INK, "#cfccc4", "#141413"] : ["#141413", "#3a3935", INK];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="44" viewBox="0 0 ${width} 44">
<style>${PIXEL}</style>
<rect x="1" y="1" width="${width - 2}" height="42" rx="11" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>
<text x="${width / 2}" y="28" font-family="Pixel,ui-monospace,monospace" font-size="16" fill="${ink}" text-anchor="middle">${label}</text>
</svg>
`;
}

for (const [name, svg] of Object.entries({
  hero: hero(false),
  "hero-narrow": hero(true),
  edit: edit(false),
  "edit-narrow": edit(true),
  "button-store": button("Get it from Microsoft Store", 300, true),
  "button-download": button("Download for Windows 10", 270),
})) {
  writeFileSync(join(out, `${name}.svg`), svg);
}
console.log(`Done: ${out}`);
