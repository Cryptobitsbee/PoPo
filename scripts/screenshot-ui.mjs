#!/usr/bin/env node
// Renders the desktop frontend in headless Microsoft Edge and saves PNG
// screenshots, for reviewing UI changes without the Tauri shell.
//
//   pnpm --filter desktop build
//   node scripts/screenshot-ui.mjs <steps.json> [--out <dir>] [--scale 1|2] [--root <dir>]
//
// steps.json is an array run in order against one page:
//   { "goto": "/history" }                  navigate (served from apps/desktop/dist,
//                                           or from --root)
//   { "eval": "localStorage.clear()" }      run JavaScript in the page
//   { "key": "ArrowRight" }                 dispatch a key press
//   { "click": "button[aria-label=Skip]" }  click the first matching element
//   { "wait": 800 }                         wait in milliseconds
//   { "shot": "welcome" }                   save <out>/welcome.png
//   { "viewport": [1080, 680] }             resize the viewport (CSS pixels)
//   { "reducedMotion": true }               emulate prefers-reduced-motion
//   { "initScript": "demo.js" }             run this file before every page's
//                                           own scripts (path relative to the
//                                           steps file), e.g. to stand in for
//                                           the Tauri APIs with demo data
//
// A steps file is code: "eval" runs whatever it contains in the page, so
// only run steps files you wrote or reviewed.
//
// Tauri APIs are absent in a browser, so anything that calls Rust renders
// its signed-out or empty state. Uses only Node built-ins (fetch, WebSocket)
// and the Edge that ships with Windows.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const stepsFile = args.find((a) => !a.startsWith("--"));
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const outDir = resolve(option("out", join(tmpdir(), "popo-screenshots")));
const scale = Number(option("scale", "1"));
// --root serves another folder instead of the desktop build (used by
// scripts/marketing/build.mjs to render its scene pages).
const customRoot = option("root", null);
const dist = customRoot ? resolve(customRoot) : join(root, "apps", "desktop", "dist");

if (!stepsFile) {
  console.error(
    "usage: node scripts/screenshot-ui.mjs <steps.json> [--out dir] [--scale 1|2] [--root dir]",
  );
  process.exit(2);
}
if (customRoot && !existsSync(dist)) {
  console.error(`--root ${dist} does not exist.`);
  process.exit(2);
}
if (!customRoot && !existsSync(join(dist, "index.html"))) {
  console.error(`No build at ${dist}. Run: pnpm --filter desktop build`);
  process.exit(2);
}
const steps = JSON.parse(readFileSync(stepsFile, "utf8"));
mkdirSync(outDir, { recursive: true });

const edgeCandidates = [
  process.env.EDGE_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);
const edge = edgeCandidates.find((p) => existsSync(p));
if (!edge) {
  console.error("Microsoft Edge not found; set EDGE_PATH.");
  process.exit(2);
}

// ── Static server with SPA fallback ─────────────────────────────────
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
};
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let file = normalize(join(dist, path));
  if (!file.startsWith(dist + sep) || !existsSync(file) || path === "/") {
    file = join(dist, "index.html");
  }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// ── Edge over the DevTools protocol ─────────────────────────────────
const profile = mkdtempSync(join(tmpdir(), "popo-edge-"));
const browser = spawn(
  edge,
  [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--hide-scrollbars",
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port;
for (let i = 0; i < 100 && !port; i++) {
  await sleep(100);
  const file = join(profile, "DevToolsActivePort");
  if (existsSync(file)) port = readFileSync(file, "utf8").split("\n")[0].trim();
}
if (!port) throw new Error("Edge did not open a DevTools port");

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});

let nextId = 0;
const pending = new Map();
const listeners = [];
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve: ok, reject: fail } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? fail(new Error(msg.error.message)) : ok(msg.result);
  } else if (msg.method) {
    for (const l of listeners) l(msg);
  }
};
const send = (method, params = {}) =>
  new Promise((ok, fail) => {
    const id = ++nextId;
    pending.set(id, { resolve: ok, reject: fail });
    ws.send(JSON.stringify({ id, method, params }));
  });
const once = (method) =>
  new Promise((ok) => {
    const l = (msg) => {
      if (msg.method === method) {
        listeners.splice(listeners.indexOf(l), 1);
        ok(msg.params);
      }
    };
    listeners.push(l);
  });
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? "evaluate failed");
  }
  return result.result.value;
};
/** Call a fixed function with `this` = document and data passed as arguments. */
const callOnDocument = async (functionDeclaration, ...args) => {
  const doc = await send("Runtime.evaluate", { expression: "document" });
  const result = await send("Runtime.callFunctionOn", {
    functionDeclaration,
    objectId: doc.result.objectId,
    arguments: args.map((value) => ({ value })),
    returnByValue: true,
  });
  await send("Runtime.releaseObject", { objectId: doc.result.objectId });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? "call failed");
  }
  return result.result.value;
};

let width = 1080;
let height = 680;
const applyViewport = () =>
  send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: false,
  });

const consoleErrors = [];
listeners.push((msg) => {
  if (msg.method === "Runtime.exceptionThrown") {
    consoleErrors.push(msg.params.exceptionDetails?.exception?.description ?? "exception");
  }
});

try {
  await send("Page.enable");
  // The app window has no background of its own (acrylic on Windows), so
  // stand in for the dark backdrop.
  await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 16, g: 16, b: 18, a: 1 } });
  await send("Runtime.enable");
  await applyViewport();
  // Same media the app sees in WebView2 unless a step overrides it.
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });

  for (const step of steps) {
    if (step.viewport) {
      [width, height] = step.viewport;
      await applyViewport();
    } else if (step.goto) {
      const loaded = once("Page.loadEventFired");
      await send("Page.navigate", { url: origin + step.goto });
      await loaded;
      await evaluate("document.fonts.ready.then(() => true)");
    } else if (step.eval) {
      await evaluate(step.eval);
    } else if (step.key) {
      for (const type of ["keyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", { type, key: step.key, code: step.key });
      }
    } else if (step.click) {
      // The selector is passed as an argument, never spliced into code.
      const found = await callOnDocument(
        "function (selector) { const el = this.querySelector(selector); if (!el) return false; el.click(); return true; }",
        step.click,
      );
      if (!found) throw new Error(`no element matches ${step.click}`);
    } else if (step.wait) {
      await sleep(step.wait);
    } else if (step.initScript) {
      const source = readFileSync(resolve(dirname(resolve(stepsFile)), step.initScript), "utf8");
      await send("Page.addScriptToEvaluateOnNewDocument", { source });
    } else if (step.reducedMotion !== undefined) {
      await send("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-reduced-motion", value: step.reducedMotion ? "reduce" : "no-preference" },
        ],
      });
    } else if (step.shot) {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      const file = join(outDir, `${step.shot}.png`);
      writeFileSync(file, Buffer.from(data, "base64"));
      console.log(file);
    }
  }
} finally {
  ws.close();
  browser.kill();
  server.close();
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch {
    // Edge can hold the profile a moment after exit; a leftover temp folder is harmless.
  }
}

if (consoleErrors.length) {
  console.warn(`page exceptions (${consoleErrors.length}):`);
  for (const e of [...new Set(consoleErrors)].slice(0, 10)) console.warn(`  ${e.split("\n")[0]}`);
}
