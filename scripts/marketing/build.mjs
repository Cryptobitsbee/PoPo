#!/usr/bin/env node
// Builds the marketing images in docs/assets/marketing/.
//
//   pnpm --filter desktop build             (captures use the real UI)
//   node scripts/marketing/build.mjs [--skip-capture] [--set v1|v2|v3]
//
// 1. Captures app screens with demo data (capture.json + demo-app.js)
//    into scripts/marketing/.cache/site/ui/ at 3x (5x for v3 History).
// 2. Renders the scene pages in headless Edge (scripts/screenshot-ui.mjs).
//
// v1 (scenes.html) -> docs/assets/marketing/
//    store/   3840x2160 without text, plus the super hero art (no text, no UI)
//    github/  1920x1080 with headline and subhead
// v2 (scenes-v2.html) -> docs/assets/marketing/v2/
//    store/   3840x2160, headline and visual in the image
//    github/  the same images at 1920x1080
//    social-preview.png  1280x640, for the GitHub repo settings
// v3 (scenes-v3.html) -> docs/assets/marketing/v3/
//    graphite and ivory campaign, plus overview.png for side-by-side review
//
// Without --set, every set is built.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const cache = join(here, ".cache");
const site = join(cache, "site");
const marketing = join(root, "docs", "assets", "marketing");
const shooter = join(root, "scripts", "screenshot-ui.mjs");
const args = process.argv.slice(2);
const skipCapture = args.includes("--skip-capture");
const setArg = args.includes("--set") ? args[args.indexOf("--set") + 1] : null;

function run(list) {
  const result = spawnSync(process.execPath, [shooter, ...list], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function geistSansDir() {
  const direct = [
    join(root, "apps", "desktop", "node_modules", "geist", "dist", "fonts", "geist-sans"),
    join(root, "node_modules", "geist", "dist", "fonts", "geist-sans"),
  ].find((p) => existsSync(p));
  if (direct) return direct;
  const store = join(root, "node_modules", ".pnpm");
  for (const entry of existsSync(store) ? readdirSync(store) : []) {
    if (!entry.startsWith("geist@")) continue;
    const dir = join(store, entry, "node_modules", "geist", "dist", "fonts", "geist-sans");
    if (existsSync(dir)) return dir;
  }
  throw new Error("Geist Sans fonts not found. Run pnpm install.");
}

// ── Site folder: scene pages, fonts, logo, captures ─────────────────
mkdirSync(join(site, "fonts"), { recursive: true });
for (const page of ["scenes.html", "scenes-v2.html", "scenes-v3.html"]) {
  copyFileSync(join(here, page), join(site, page));
}
copyFileSync(
  join(root, "apps", "desktop", "public", "fonts", "GeistPixel-Square.woff2"),
  join(site, "fonts", "GeistPixel-Square.woff2"),
);
const sans = geistSansDir();
for (const weight of ["Regular", "Medium", "SemiBold"]) {
  copyFileSync(join(sans, `Geist-${weight}.woff2`), join(site, "fonts", `Geist-${weight}.woff2`));
}
// The patch mark: flat in ink for light scenes, flat in off-white and the
// silver app icon for dark ones.
const mark = readFileSync(join(root, "apps", "desktop", "brand", "patch-02", "patch-sidebar.svg"), "utf8");
for (const [name, fill] of [["mark-ink", "#1c1b19"], ["mark-light", "#edebe6"]]) {
  writeFileSync(join(site, `${name}.svg`), mark.replace('fill="#9a978c"', `fill="${fill}"`));
}
copyFileSync(join(root, "apps", "desktop", "brand", "patch-02", "patch-mark.png"), join(site, "mark.png"));
// The Store tile icon, as used outside the app.
copyFileSync(
  join(root, "apps", "desktop", "src-tauri", "icons", "msix", "300.png"),
  join(site, "logo.png"),
);

// App logos (logos.json), downloaded once into the cache.
const logos = JSON.parse(readFileSync(join(here, "logos.json"), "utf8"));
mkdirSync(join(site, "logos"), { recursive: true });
for (const [name, url] of Object.entries(logos)) {
  if (name.startsWith("_")) continue;
  const file = join(site, "logos", `${name}.svg`);
  if (existsSync(file)) continue;
  const res = await fetch(url, {
    headers: { "user-agent": "PoPo-marketing-build/1.0 (https://github.com/Cryptobitsbee/PoPo)" },
  });
  const body = await res.text();
  if (!res.ok || !body.includes("<svg")) {
    console.error(`Logo "${name}" failed to download (${res.status}) from ${url}`);
    process.exit(1);
  }
  writeFileSync(file, body);
  console.log(`logo ${name}`);
}

const capture = JSON.parse(readFileSync(join(here, "capture.json"), "utf8"));
const captureClassic = setArg !== "v3";
const captureV3 = !setArg || setArg === "v3";
if (!skipCapture) {
  // Real app icons for the History rows and the Apps filter. A small
  // init script draws each logo to a PNG, and demo-app.js attaches it to
  // the demo sessions (the app's own icon store is cleared when signed out).
  const appLogos = {
    Slack: "slack",
    Outlook: "outlook",
    "VS Code": "vscode",
    Notion: "notion",
    Chrome: "chrome",
    "Microsoft Word": "word",
    "Microsoft Teams": "teams",
  };
  const svgs = Object.fromEntries(
    Object.entries(appLogos).map(([app, logo]) => [
      app,
      readFileSync(join(site, "logos", `${logo}.svg`), "utf8"),
    ]),
  );
  const iconsScript = join(cache, "app-icons.js");
  writeFileSync(
    iconsScript,
    `(() => {
  const svgs = ${JSON.stringify(svgs)};
  const size = 96;
  const out = {};
  window.__popoDemoIcons = Promise.all(Object.entries(svgs).map(([name, svg]) => new Promise((done) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = size;
        const w = img.naturalWidth || size, h = img.naturalHeight || size;
        const s = Math.min(size / w, size / h);
        c.getContext("2d").drawImage(img, (size - w * s) / 2, (size - h * s) / 2, w * s, h * s);
        out[name] = c.toDataURL("image/png").split(",")[1];
      } catch (e) {
        console.warn("icon", name, e);
      }
      done();
    };
    img.onerror = () => done();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }))).then(() => out);
})();
`,
  );

  const inits = capture
    .filter((s) => s.initScript)
    .map((s) => ({ initScript: resolve(here, s.initScript) }));
  const rest = capture.filter((s) => !s.initScript);
  const steps = [
    ...inits,
    { initScript: iconsScript },
    ...rest,
  ];
  function captureScreens(name, sequence, scale) {
    const file = join(cache, `${name}-steps.json`);
    writeFileSync(file, JSON.stringify(sequence, null, 2));
    run([file, "--out", join(site, "ui"), "--scale", String(scale)]);
  }
  if (captureClassic) captureScreens("capture", steps, 3);
  if (captureV3) {
    // The magnified search control is 2.5x at CSS size, so 5x at Store size.
    // Capture only this window; keep the other sets' viewport and cache intact.
    const search = steps.findIndex(step => step.shot === "history-search");
    if (search < 0) throw new Error("Expected a history-search step in capture.json");
    const history = steps.slice(0, search).filter(step => !step.shot)
      .map(step => step.viewport ? { viewport: [1040, 660] } : step);
    captureScreens("capture-v3", [...history, { shot: "history-v3" }], 5);
  }
} else {
  // Every capture, not just the first: an interrupted run leaves the
  // later ones missing, and rendering from them gives broken images.
  const required = captureClassic ? capture.filter(s => s.shot).map(s => s.shot) : [];
  if (captureV3) required.push("history-v3");
  const missing = required.filter(shot => !existsSync(join(site, "ui", `${shot}.png`)));
  if (missing.length > 0) {
    console.error(`Captures missing (${missing.join(", ")}); run without --skip-capture first.`);
    process.exit(2);
  }
}

// ── Render ──────────────────────────────────────────────────────────
const number = (i) => String(i + 1).padStart(2, "0");
function render(name, shots, outDir, scale) {
  const file = join(cache, `${name}-steps.json`);
  const steps = [
    { viewport: [1920, 1080] },
    ...shots.flatMap(({ path, shot }) => [{ goto: path }, { wait: 500 }, { shot }]),
  ];
  writeFileSync(file, JSON.stringify(steps, null, 2));
  run([file, "--root", site, "--out", outDir, "--scale", String(scale)]);
}

const sets = {
  v1() {
    const scenes = ["dictate", "modes", "history", "words", "cloud"];
    render(
      "v1-store",
      [
        ...scenes.map((s, i) => ({ path: `/scenes.html?scene=${s}`, shot: `${number(i)}-${s}` })),
        { path: "/scenes.html?scene=hero", shot: "super-hero-art" },
      ],
      join(marketing, "store"),
      2,
    );
    render(
      "v1-github",
      scenes.map((s, i) => ({ path: `/scenes.html?scene=${s}&text=1`, shot: `${number(i)}-${s}` })),
      join(marketing, "github"),
      1,
    );
  },
  v2() {
    const scenes = [
      "cover",
      "apps",
      "cleanup",
      "modes",
      "languages",
      "snippets",
      "history",
      "privacy",
      "cost",
    ];
    const shots = scenes.map((s, i) => ({ path: `/scenes-v2.html?scene=${s}`, shot: `${number(i)}-${s}` }));
    render("v2-store", shots, join(marketing, "v2", "store"), 2);
    render("v2-github", shots, join(marketing, "v2", "github"), 1);
    // GitHub social preview: Settings > General > Social preview.
    writeFileSync(
      join(cache, "v2-social-steps.json"),
      JSON.stringify([
        { viewport: [1280, 640] },
        { goto: "/scenes-v2.html?scene=social" },
        { wait: 500 },
        { shot: "social-preview" },
      ]),
    );
    run([join(cache, "v2-social-steps.json"), "--root", site, "--out", join(marketing, "v2"), "--scale", "1"]);
  },
  async v3() {
    const scenes = [
      "cover",
      "anywhere",
      "cleanup",
      "edit",
      "modes",
      "languages",
      "snippets",
      "history",
      "yours",
    ];
    const shots = scenes.map((s, i) => ({ path: `/scenes-v3.html?scene=${s}`, shot: `${number(i)}-${s}` }));
    render("v3-store", shots, join(marketing, "v3", "store"), 2);
    render("v3-github", shots, join(marketing, "v3", "github"), 1);
    writeFileSync(
      join(cache, "v3-social-steps.json"),
      JSON.stringify([
        { viewport: [1280, 640] },
        { goto: "/scenes-v3.html?scene=social" },
        { wait: 500 },
        { shot: "social-preview" },
      ]),
    );
    const out = join(marketing, "v3");
    run([join(cache, "v3-social-steps.json"), "--root", site, "--out", out, "--scale", "1"]);

    const { default: sharp } = await import("sharp");
    const tiles = await Promise.all(shots.map(async ({ shot }, i) => ({
      input: await sharp(join(out, "github", `${shot}.png`)).resize(640, 360).png().toBuffer(),
      left: 12 + (i % 3) * 652,
      top: 12 + Math.floor(i / 3) * 372,
    })));
    await sharp({ create: { width: 1968, height: 1128, channels: 3, background: "#777570" } })
      .composite(tiles).png().toFile(join(out, "overview.png"));
  },
};

if (setArg && !sets[setArg]) {
  console.error(`Unknown set "${setArg}". Use v1, v2 or v3.`);
  process.exit(2);
}
for (const [name, build] of Object.entries(sets)) {
  if (!setArg || setArg === name) await build();
}
console.log(`Done: ${marketing}`);
