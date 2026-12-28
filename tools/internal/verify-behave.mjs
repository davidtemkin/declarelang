// verify-behave — verify's rungs 5 and 6 (docs/system-design/verify-and-evals.md §2.4–§2.5):
// drive the compiled app with REAL input in a real browser, assert at the
// language's altitude (named views and attributes through the __declare
// bridge — never DOM selectors), with deterministic motion (the driven clock)
// and fixture data (no live network); and capture NAMED VISUAL STATES,
// compared against blessed baselines by in-page pixel diff (the perceptual
// suite's technique — the browser's own PNG decode, no Node-side dependency).
// Loaded lazily by tools/verify.mjs; also the eval harness's execution seam.

import { withLocators, parseChord, pressChord, heldBy, inFlight } from "./verify-locators.mjs";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, existsSync, statSync, mkdirSync, rmSync } from "node:fs";
import { runDir } from "./scratch.mjs";
import { join, resolve, dirname, extname, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sharedChrome } from "./chrome.mjs";
import { timing } from "./timing.mjs";
import { analyzeTime, timeText, frameGroupText, browserTimeline, functionsText } from "./profile-time.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Every string the program and the library write as a literal: the words a
 *  control's label may never be cut from (boot-check, "a control's own words cut
 *  short"). From the program's folder, the files its classes came from, and the
 *  library; a Dataset's literal records are data, and are left out, as is any
 *  string built at run time. Once per program. */
const AUTHOR_TEXT = new WeakMap();
function authorTextOf(program, appDir) {
  if (program != null && AUTHOR_TEXT.has(program)) return AUTHOR_TEXT.get(program);
  const files = new Set();
  const walk = (d, depth) => {
    let names = [];
    try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      if (e.name === "node_modules" || e.name === "declare-cache" || e.name.startsWith(".")) continue;
      const f = join(d, e.name);
      if (e.isDirectory()) { if (depth > 0) walk(f, depth - 1); }
      else if (e.name.endsWith(".declare")) files.add(f);
    }
  };
  if (appDir) walk(appDir, 3);
  walk(join(ROOT, "library"), 3);
  for (const c of program?.classes ?? []) {
    const f = c.pos?.file;
    if (typeof f !== "string") continue;
    for (const base of [appDir ?? ROOT, ROOT]) { const p = resolve(base, f); if (existsSync(p)) { files.add(p); break; } }
  }
  // a Dataset's literal body is data: `Dataset { … }`, or `Dataset [ … ] { … }` (its attributes
  // first: a schema), brackets and braces balanced
  const withoutData = (s) => {
    let out = "", i = 0;
    for (const m of s.matchAll(/\bDataset\s*(?=[[{])/g)) {
      if (m.index < i) continue;
      let j = m.index + m[0].length;
      if (s[j] === "[") { let d = 1; j++; while (j < s.length && d > 0) { if (s[j] === "[") d++; else if (s[j] === "]") d--; j++; } while (j < s.length && /\s/.test(s[j])) j++; }
      if (s[j] !== "{") continue;   // (attributes only, no literal body: nothing to leave out)
      out += s.slice(i, m.index);
      j++; let depth = 1;
      while (j < s.length && depth > 0) { if (s[j] === "{") depth++; else if (s[j] === "}") depth--; j++; }
      i = j;
    }
    return out + s.slice(i);
  };
  const strings = new Set();
  for (const f of files) {
    let s;
    try { s = withoutData(readFileSync(f, "utf8")); } catch { continue; }
    for (const m of s.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)) {
      const t = (m[1] ?? m[2]).replace(/\\(.)/g, "$1");
      if (t.trim() !== "") strings.add(t);
    }
  }
  const list = [...strings];
  if (program != null) AUTHOR_TEXT.set(program, list);
  return list;
}

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".css": "text/css", ".png": "image/png",
  ".jpg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".woff": "font/woff", ".map": "application/json",
  ".declare": "text/plain", ".txt": "text/plain",
};

function findChrome() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error("no Chrome found — set PUPPETEER_EXECUTABLE_PATH");
}

/** The one failure type the runners report in the diagnostic register. */
/** A path read through: the longest prefix that names a view, then the rest as members of
 *  its values (`app.deck.value.slides.length`, `app.hist.undos.length`) — one reading for
 *  drive.read, expect.attr and `declare-look --read`. Runs in the page. */
const READ_THROUGH = (full) => {
  const d = window.__declare, segs = full.match(/"[^"]*"|[^.]+/g) ?? [];
  for (let k = segs.length - 1; k > 0; k--) {
    let v = d.find(segs.slice(0, k).join("."));
    if (v == null) continue;
    for (const s of segs.slice(k)) {
      const name = s.replace(/^"|"$/g, "");
      if (v == null || typeof v !== "object" || !(name in Object(v))) {
        if (v != null && typeof v !== "object" && name in Object(v)) { v = v[name]; continue; }
        return { noMember: `'${segs.slice(0, k).join(".")}' has no '${segs.slice(k).join(".")}'${v == null ? ` (it reads ${v} before '${name}')` : ""}` };
      }
      v = v[name];
    }
    if (typeof v === "object" && v !== null && "children" in v) return { value: `(a ${v.constructor?.name ?? "view"})` };
    try { return { value: JSON.parse(JSON.stringify(v ?? null)) }; } catch { return { value: String(v) }; }
  }
  return { missing: segs.length > 1 ? segs.slice(0, -1).join(".") : full };
};

export class VerifyAssertion extends Error {}

// ── the ephemeral host (shared by rungs 5 and 6) ────────────────────────────
// A static server over the repo tree (the app's <base> resolves its own data
// and resources), a fixtures overlay mapped over the app's base (verify NEVER
// touches live network, §2.6), one headless Chrome, and a host page embedding
// the ALREADY-built program — the dev server's own host-page shape.
//
// `built` runs a PRODUCTION build instead (declarec's files, built with
// `bridge: true` so the rungs can drive it): its files are served over the
// app's folder and its own index.html is the page — how the corpus gate
// proves a slimmed build behaves as the program does.

/** A request body, parsed when it is JSON. */
function parseBody(raw) {
  if (raw === undefined || raw === null || raw === "") return null;
  try { return JSON.parse(raw); } catch { return raw; }
}
/** Does `body` hold every field `want` names, with the same value (deeply)? */
function bodyHas(body, want) {
  if (want === null || typeof want !== "object") return body === want;
  if (body === null || typeof body !== "object") return false;
  return Object.entries(want).every(([k, v]) => bodyHas(body[k], v));
}

async function withHost({ compiled, appDir, fixturesDir = null, backendClass = "DomBackend", built = null, scrollbars = false, url = null }, fn) {
  // A program inside the Declare tree is served at its own path in it; one outside
  // (a project of its own, a scratch folder) is mounted whole at /__app__/, so what it
  // names relatively (data/home.json, an image) is found beside it. It used to get a
  // base of "/../../…" that named nothing, every relative file answered 404, and a run
  // passed with its data sources failed (the NYT front-page exercise, 2026-11-07).
  const appRoot = resolve(appDir);
  const inTree = !relative(ROOT, appRoot).startsWith("..");
  const baseHref = inTree ? "/" + relative(ROOT, appRoot).split("\\").join("/") + "/" : "/__app__/";
  const APP_MOUNT = "/__app__/";
  const fileOf = (p) => !inTree && p.startsWith(APP_MOUNT) ? join(appRoot, p.slice(APP_MOUNT.length)) : join(ROOT, p);
  const builtFiles = new Map((built?.files ?? []).map((f) => [f.name, f.contents]));
  const cfg = { backend: backendClass, program: compiled?.program ?? null };
  // The viewport meta is LOAD-BEARING: without it a mobile-sized emulation
  // renders the legacy 980px desktop layout viewport, so every phone assertion
  // silently measured a desktop — which falsified the mobile half of any
  // multi-viewport claim made through this harness.
  const hostPage = `<!doctype html><meta charset="utf-8"><title>verify</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="${baseHref}">
<style>html,body{margin:0;padding:0}</style>
<div id="host"></div>
<script type="module">
import { bootHost } from "/browser/host-any.js";
const cfg = ${JSON.stringify(cfg)};
// a program this one embeds (an AppIsland) is fetched beside it and compiled by
// this harness's server, as the dev server compiles one
cfg.islandBase = ${JSON.stringify(baseHref)};
cfg.compile = async (source, name, dir, at) => {
  const r = await fetch("/__verify__/compile", { method: "POST", body: JSON.stringify({ source, name, dir: dir || cfg.islandBase, at: at || null }) });
  return r.ok ? r.json() : null;
};
bootHost(cfg);
</script>`;

  // a file answered whole, or the byte range asked for: media seeks by range
  // requests, and a server that answers them with the whole file (200) leaves
  // every seek at the start
  const send = (req, res, type, body) => {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (m === null || (m[1] === "" && m[2] === "")) {
      res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": body.length });
      return res.end(body);
    }
    const n = body.length;
    const start = m[1] === "" ? Math.max(0, n - Number(m[2])) : Number(m[1]);
    const end = m[1] === "" || m[2] === "" ? n - 1 : Math.min(Number(m[2]), n - 1);
    if (start > end || start >= n) { res.writeHead(416, { "content-range": `bytes */${n}` }); return res.end(); }
    res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${n}`, "content-length": end - start + 1 });
    return res.end(body.subarray(start, end + 1));
  };
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (pathname === "/__verify__/compile" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", async () => {
        try {
          const { source, name, dir, at } = JSON.parse(body);
          const { compile } = await import(pathToFileURL(join(ROOT, "compiler/dist/compile-node.js")).href);
          // (`at`: the program's own address, where the runtime worked one out — a library path's
          // is not its name joined to a folder)
          const served = (u) => { try { return decodeURIComponent(new URL(String(u), "http://x").pathname); } catch { return String(u); } };
          const file = fileOf(at ? served(at) : served(String(dir ?? baseHref).replace(/\/?$/, "/") + String(name) + ".declare"));
          const r = await compile(source, { originDir: dirname(file), mainId: file });
          const out = r.errors.length > 0 ? { report: r.errors.map((e) => e.message).join("\n") } : { program: r.program };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(out));
        } catch (e) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end(String(e?.message ?? e));
        }
      });
      return;
    }
    if (pathname === "/__verify__/" || pathname === "/__verify__/index.html") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end(hostPage);
    }
    if (pathname.startsWith(baseHref) && builtFiles.has(pathname.slice(baseHref.length))) {
      const built = builtFiles.get(pathname.slice(baseHref.length));
      return send(req, res, MIME[extname(pathname)] ?? "application/octet-stream", Buffer.isBuffer(built) ? built : Buffer.from(built));
    }
    const candidates = [];
    if (fixturesDir !== null && pathname.startsWith(baseHref)) {
      candidates.push(join(resolve(fixturesDir), pathname.slice(baseHref.length)));
    }
    candidates.push(fileOf(pathname));
    for (const file of candidates) {
      if (!file.startsWith(ROOT) && (inTree || !file.startsWith(appRoot)) && (fixturesDir === null || !file.startsWith(resolve(fixturesDir)))) continue;
      if (existsSync(file) && statSync(file).isFile()) {
        return send(req, res, MIME[extname(file)] ?? "application/octet-stream", readFileSync(file));
      }
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found: " + pathname);
  });
  await timing.time("serve: start the program's server", () => new Promise((r) => server.listen(0, "127.0.0.1", r)));
  const port = server.address().port;

  // by package name, as Node resolves it: installed as a project's dependency,
  // the package manager may hoist it above this package's own node_modules
  const { default: puppeteer } = await import("puppeteer-core");
  // A behavior run shows real scrollbars, so a script can grab a thumb and drag
  // it as a person would: headless Chrome hides them, and an overlay scrollbar
  // (macOS) has no thumb until it is scrolling — so both are turned off, and the
  // page gets the classic bar Windows and Linux draw. The visual rung keeps them
  // hidden, as its baselines were drawn.
  // a Chrome kept running between calls (chrome.mjs): each run works in a
  // browser context of its own, so nothing carries from one run to the next
  const { context: browser, release } = await timing.time("chrome: a browser (shared between calls)", () => sharedChrome({
    // Chrome's own role and accessible name, read by the script's locators
    // (verify-locators.mjs) as a screen reader is given them
    args: ["--no-sandbox", "--enable-blink-features=ComputedAccessibilityInfo", ...(scrollbars ? ["--disable-features=OverlayScrollbar,OverlayScrollbars"] : [])],
    ...(scrollbars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {}) }));
  try {
    /** A fresh page with the app booted and the language-altitude API bound. */
    const openApp = async ({ width = 1024, height = 768, clock = null, scheme = "light", dpr = 1, touch = false, hideScrollbars = false, echoConsole = false, onPage = null, budgetMs = 15000, check = null, fromStart = false } = {}) => {
      const page = await timing.time("page: a new page", () => browser.newPage());
      // watched from before the program's first line: a program that stops
      // answering — while it boots, or later, under a click — is paused where it
      // is and its lines quoted, rather than holding the run until a timeout
      const watch = watchPage(page, budgetMs);
      onPage?.(page);
      // what the page writes to its console, from its first line (declare-look --console)
      // (the browser's own request for a favicon is not the program's)
      // asked for the console, and the page logged nothing: say so, or an empty run reads as
      // a tool that did not run (riff-habits run 1: a handler that never fired logged nothing)
      if (echoConsole) {
        let logged = 0;
        page.on("console", (m) => { if (!/favicon\.ico$/.test(m.location()?.url ?? "")) { logged++; console.log("console." + m.type() + ": " + m.text()); } });
        page.once("close", () => { if (logged === 0) console.log("console: the page logged nothing"); });
      }
      // scrollbars drawn or not is the page's from its first paint
      if (hideScrollbars) await (await page.target().createCDPSession()).send("Emulation.setScrollbarsHidden", { hidden: true });
      // `touch`: a phone or tablet — touch is the device's input, and every
      // press, drag and hold the driver makes is a FINGER (touch events), not a
      // mouse in a small window: no hover, gesture claims, a drag that scrolls.
      // `dpr` rasterizes at device pixels per CSS pixel — a specimen sheet whose
      // subject IS the rendering (stroke weight, a 1px hairline) needs the real
      // pixels, not a 1× approximation of them. Layout is unchanged; only the
      // raster grid is finer, so the baseline is dpr× the clip in each axis.
      await page.setViewport({ width, height, deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch });
      // A PINNED COLOUR SCHEME, for the same reason as the pinned clock: an app
      // that follows `prefers-color-scheme` renders whatever the HOST MACHINE
      // happens to be wearing, so baselines blessed in daylight fail when macOS
      // turns itself dark in the evening. Measured exactly that, mid-session.
      // Default light; a state asks for dark with `scheme: "dark"`.
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e) + programFrames(e?.stack)));
      // what the page's own boot says went wrong, so a boot that fails is
      // reported by its reason rather than by the wait for a ready signal it
      // will never give
      const bootSaid = [];
      // …and what the program threw that the runtime caught and logged with
      // its place (`onClick on app.b threw: …`): an error, though not the page's
      const thrown = [];
      // …and every error the page logged, the last few — what a boot that never
      // came up is said with when nothing else names its reason
      const pageSaid = [];
      // what the runtime warns of, once each — a call that did nothing, focus it
      // dropped — said beside the verdict, since nothing on screen shows it
      const warned = [];
      // A WINDOW THE PROGRAM OPENS (window.open: a page to print, a document)
      // comes up in front, and the program's page, now in the background, makes
      // no frames, so every step after it would wait out its budget. The
      // program's page is put back in front, as a person would go back to it,
      // and the window is said beside the verdict: verify drives only the
      // program's page.
      const opened = [];
      page.on("popup", (w) => {
        if (w === null) return;
        // a window opened blank and written into carries the opener's address: no address to say
        const at = w.url() !== "" && w.url() !== "about:blank" && w.url() !== page.url() ? ` at ${w.url()}` : "";
        const said = `the program opened a window${at}; verify kept testing the program's page, and doesn't drive the window`;
        if (!opened.includes(said) && opened.length < 4) opened.push(said);
        page.bringToFront().catch(() => {});
      });
      page.on("console", (m) => {
        if (m.type() === "warn" || m.type() === "warning") {
          const t = m.text();
          if (t.startsWith("[Declare] ") && !warned.includes(t.slice(10)) && warned.length < 12) warned.push(t.slice(10));
          return;
        }
        if (m.type() !== "error") return;
        const t = m.text().replace(/(?: JSHandle@\w+)+$/, "");
        pageSaid.push(t.split("\n")[0].slice(0, 300));
        if (pageSaid.length > 5) pageSaid.shift();
        if (t.startsWith("[Declare] boot failed")) bootSaid.push(consoleText(m));
        else if (/^\[Declare\] .* threw: /.test(t)) {
          // the error rides as the message's second argument: its stack names
          // the program's own frames (expr.ts bodyLabel)
          const i = thrown.push(t.slice("[Declare] ".length)) - 1;
          m.args()[1]?.evaluate((e) => e?.stack ?? "").then((st) => { thrown[i] += programFrames(st); }, () => {});
        }
        // every other error the runtime reports — a value it could not use, a
        // binding naming no method — fails a flow as it fails the boot (R4):
        // a view built after boot meets the same rule
        else if (t.startsWith("[Declare] ")) thrown.push(t.slice("[Declare] ".length).split("\n")[0]);
      });
      // THE REQUESTS THE PROGRAM MAKES — its DataSources, streams and sockets,
      // not the page's own scripts, styles, fonts and pictures — in order, with
      // what each carried and what came back: a check asks what was sent
      // (expect.request) rather than inferring it from the screen.
      const requests = [];
      const PROGRAM_KINDS = new Set(["fetch", "xhr", "eventsource", "websocket"]);
      page.on("request", (r) => {
        if (!PROGRAM_KINDS.has(r.resourceType()) || r.method() === "OPTIONS") return;
        const u = new URL(r.url());
        // the dev server compiling the page it serves (a --url run) is the host's
        // own work, not a request the program made
        let pageOrigin = null;
        try { pageOrigin = new URL(page.url()).origin; } catch { /* no page yet */ }
        if (u.origin === pageOrigin && u.pathname === "/compile") return;
        // the headers the program set (an Authorization, a Content-Type), not the ones the browser adds
        const headers = Object.fromEntries(Object.entries(r.headers()).filter(([k]) => !/^(sec-|user-agent$|accept|referer$|origin$|cache-control$|pragma$|connection$|host$|content-length$|priority$)/.test(k)));
        const q = { method: r.method(), url: r.url(), path: u.pathname + u.search, body: parseBody(r.postData()), headers, status: null, $req: r };
        // a request the script answers itself (request interception's respond)
        // or aborts never reaches the service: it is not a write to it
        for (const verb of ["respond", "abort"]) {
          const real = r[verb]?.bind(r);
          if (real !== undefined) r[verb] = (...a) => { q.intercepted = verb === "respond" ? "answered by the script" : "aborted by the script"; return real(...a); };
        }
        requests.push(q);
      });
      page.on("response", (res) => {
        const e = requests.find((q) => q.$req === res.request());
        if (e !== undefined) e.status = res.status();
      });
      // A PINNED WALL CLOCK, installed before any page script runs. An app whose
      // initial state derives from today — the calendar's month grid, a "3 days
      // ago" label — otherwise photographs a different program every day, and
      // its baselines rot with nobody having changed a line. `clock` is an ISO
      // string given by the state; `Date.now()` and `new Date()` answer from it,
      // while the DRIVEN animation clock (window.__declare.clock) is untouched,
      // so motion still settles frame-exactly.
      // a script that starts from the start drives the animation clock from boot
      if (fromStart) await page.evaluateOnNewDocument(() => { globalThis.__declareClockHeld = true; });
      if (clock !== null) {
        await page.evaluateOnNewDocument((iso) => {
          const fixed = new Date(iso).getTime();
          const Real = Date;
          const Pinned = function (...a) { return a.length === 0 ? new Real(fixed) : new Real(...a); };
          Pinned.prototype = Real.prototype;
          Pinned.now = () => fixed;
          Pinned.parse = Real.parse;
          Pinned.UTC = Real.UTC;
          globalThis.Date = Pinned;
        }, clock);
      }
      // VIRTUAL DEFERRED TIME. settleMotion drives the animation clock
      // frame-exactly and costs no real time, so declared motion is already
      // deterministic — but a raw `setTimeout` (a tooltip's 1s show delay, a
      // 220ms press flash) runs on WALL time, invisible to it. Whether such a
      // timer had fired when the frame was captured then depended on machine
      // load, which is a visual flake nobody can reproduce.
      //
      // So DELAYED timers (> 0ms) are virtualized: they fire only when the
      // harness advances time — each driven clock step (clock.onStepped) and
      // each drive.wait(ms). A real stall adds no virtual time, so the same
      // route always yields the same picture.
      //
      // Zero-delay timers stay REAL: `setTimeout(fn, 0)` is ordering ("after
      // this task"), not timing, and boot-time deferrals depend on it running
      // without anyone driving the clock.
      await page.evaluateOnNewDocument(() => {
        const realSet = globalThis.setTimeout.bind(globalThis);
        const realClear = globalThis.clearTimeout.bind(globalThis);
        // the platform's own processes (the user's scroll going quiet) keep real
        // time: runtime/src/platform-time.ts reads this pair
        globalThis.__declarePlatformTimers = { set: realSet, clear: realClear };
        let now = 0, seq = 0;
        const pend = new Map();   // id → { due, fn, args, every }
        // THE PROGRAM'S DATE is the same time: it reads the instant the runner
        // has let pass, so a Time, an afterDelay and a double-click's pairing see
        // one clock, and only the script moves it. (A pinned clock, installed
        // just before this, is where it starts.) performance.now stays real: the
        // platform's own processes — the user's scroll going quiet — run on it.
        const RealDate = globalThis.Date, base = RealDate.now();
        const ProgramDate = function (...a) {
          if (!new.target) return new RealDate(Math.floor(base + now)).toString();
          return a.length === 0 ? new RealDate(Math.floor(base + now)) : new RealDate(...a);
        };
        ProgramDate.prototype = RealDate.prototype;
        // whole milliseconds, as a browser's Date.now() always is (frames step `now` by fractions)
        ProgramDate.now = () => Math.floor(base + now);
        ProgramDate.parse = RealDate.parse;
        ProgramDate.UTC = RealDate.UTC;
        globalThis.Date = ProgramDate;
        globalThis.setTimeout = (fn, ms, ...args) => {
          const d = Number(ms) || 0;
          if (d <= 0) return realSet(fn, d, ...args);
          const id = "v" + ++seq;
          pend.set(id, { due: now + d, fn, args, every: 0 });
          return id;
        };
        globalThis.setInterval = (fn, ms, ...args) => {
          const d = Math.max(1, Number(ms) || 1);
          const id = "v" + ++seq;
          pend.set(id, { due: now + d, fn, args, every: d });
          return id;
        };
        globalThis.clearTimeout = globalThis.clearInterval = (id) => {
          if (typeof id === "string" && pend.has(id)) { pend.delete(id); return; }
          realClear(id);
        };
        // The frames the app has asked for and not yet had: a wait that drives
        // the clock lets one go by while any is owed (an afterDelay arms its
        // timer only once the frame it was asked in has been shown).
        const realRaf = globalThis.requestAnimationFrame.bind(globalThis);
        const realCaf = globalThis.cancelAnimationFrame.bind(globalThis);
        const owed = new Set();
        globalThis.requestAnimationFrame = (fn) => { const id = realRaf((t) => { owed.delete(id); fn(t); }); owed.add(id); return id; };
        globalThis.cancelAnimationFrame = (id) => { owed.delete(id); realCaf(id); };
        globalThis.__declareTimers = {
          framesOwed: () => owed.size,
          nextFrame: () => new Promise((r) => realRaf(() => r())),
          advance(ms) {
            now += ms;
            // due-ordered, and re-read each pass: a fired callback may arm more
            for (;;) {
              let next = null;
              // a hair of slack: a wait taken in 16.7 ms frames sums to 999.999… of 1000
              for (const [id, t] of pend) if (t.due <= now + 1e-6 && (next === null || t.due < next[1].due)) next = [id, t];
              if (next === null) return;
              const [id, t] = next;
              if (t.every > 0) t.due += t.every; else pend.delete(id);
              try { t.fn(...t.args); } catch (e) { console.error("virtual timer:", e); }
            }
          },
          pending: () => pend.size,
        };
      });
      // READY WHEN THE APP IS: booted, and nothing it asked for still on its way.
      // This counts the page's own requests (a stream or a socket, open for good,
      // is not one), and is quiet once none is in flight and two frames have
      // gone by with none begun — a request the program makes is announced
      // before the frame after it, so a data source that fetches as the app
      // boots, or fetches again from what came back, has begun by then. No
      // window of silence is waited out.
      // An event stream sent by fetch (an EventStream with credentials or a
      // body) is a "fetch" whose response never ends: once its headers say
      // text/event-stream it is open for good, and no longer waited on.
      const inflight = new Set();
      let lastChange = Date.now();
      const LONG_LIVED = new Set(["eventsource", "websocket"]);
      // A navigation (the page's own document) is not one either: the page
      // arriving is awaited by arrive(). And a page another load replaced takes
      // its requests with it, unreported — neither a finish nor a failure —
      // so they are forgotten when the new page commits: Codex Venue 3's
      // usability flow waited out settles on its own GET of venue.declare,
      // then on a script of the page it replaced (2026-11-02).
      // requests the script holds (drive.hold({ method, path })) are not waited
      // for: the script is looking at the program while they are out
      const holds = [];
      const heldRequest = (method, url) => holds.some((h) => h.matches(method, url));
      page.on("request", (r) => { if (!LONG_LIVED.has(r.resourceType()) && !r.isNavigationRequest() && !heldRequest(r.method(), r.url())) { inflight.add(r); lastChange = Date.now(); } });
      const settled = (r) => { if (inflight.delete(r)) lastChange = Date.now(); };
      page.on("framenavigated", (f) => {
        if (f !== page.mainFrame()) return;
        for (const r of [...inflight]) if (r.frame() === f) settled(r);
      });
      page.on("requestfinished", settled);
      page.on("requestfailed", settled);
      // …and a request that has answered is done half a second later at most,
      // whatever the browser reports after: Venue run 18's declined POST
      // /api/orders had its response but never a finish (neither Puppeteer's
      // event nor Chrome's own loadingFinished), and every settle after it
      // waited out its 10 s. Half a second is ample for a body behind its headers.
      page.on("response", (res) => {
        const r = res.request();
        if (/^text\/event-stream/i.test(res.headers()["content-type"] ?? "")) settled(r);
        else setTimeout(() => settled(r), 500);
      });
      // a settle that waited its whole time out, and what it waited on — said
      // beside the verdict, once each, rather than passed over in silence
      const waited = [];
      const quiet = async (timeoutMs = 10000) => {
        const until = Date.now() + timeoutMs;
        while (Date.now() < until) {
          if (inflight.size > 0) { await new Promise((r) => setTimeout(r, 10)); continue; }
          const seen = lastChange;
          await frames(page);
          if (inflight.size === 0 && lastChange === seen) return;
        }
        for (const r of inflight) {
          const t = `${r.method()} ${r.url()}`;
          if (!waited.includes(t) && waited.length < 12) waited.push(t);
        }
      };
      // THE PAGE ARRIVING — at the start, and again after drive.device() loads it
      // on another device: up (or said why not), its fonts in, its requests
      // quiet, its opening motion run, and its deferred time on the driven clock.
      // One sequence, so a reloaded page is as ready as the first.
      const arrive = async (load) => {
        await watch.during("boot", async () => {
          await load();
          // A page served elsewhere (--url) boots by its own path, after its load
          // event, and the page's own timers are virtual here — so a polling wait
          // inside the page would never poll again. It is polled from outside,
          // its time let pass as it comes up.
          const served = async () => {
            const until = Date.now() + 10000;
            for (;;) {
              const up = await page.evaluate(() => (globalThis.__declareTimers?.advance?.(50), !!window.__declare?.inspect)).catch(() => false);
              if (up) return;
              if (Date.now() > until) throw new Error("Waiting failed: 10000ms exceeded");
              await new Promise((r) => setTimeout(r, 50));
            }
          };
          await (url === null ? page.waitForFunction("!!window.__declare?.inspect", { timeout: 10000, polling: 10 }) : served()).catch(async (e) => {
            const lines = bootFailure(await Promise.all(bootSaid), pageErrors);
            // nothing named a reason: say what is known, never the bare timeout
            if (lines.length === 0) {
              const loaded = await page.evaluate(() => ({ declare: typeof window.__declare, built: window.__declare?.stub !== undefined && window.__declare?.inspect === undefined, scripts: document.scripts.length })).catch(() => null);
              if (loaded?.built) {
                // a declarec build runs, but leaves out the inspector every rung drives
                lines.push("boot: this page is a built program (declarec), which leaves out the inspector that declare-look and declare-verify drive. " +
                  "Point them at the program itself (declare-look app.declare) or at its dev-server address");
              } else {
                lines.push(`boot: the page loaded, but the program never came up within 10 s (${e?.message ?? "no answer"}), and the page reported no error`);
                if (loaded !== null && loaded.declare === "undefined") lines.push("  the runtime never started on the page: its script did not run (a request for it failed, or it was blocked)");
              }
              for (const t of pageSaid) lines.push(`  the page logged: ${t}`);
            }
            throw Object.assign(new VerifyAssertion(lines.join("\n")), { lines });
          });
          // a served program that failed to compile comes up as the host's error
          // page (library/platform-apps/error) in its place: that is the answer,
          // said as such, never driven and checked as if it were the program
          if (url !== null) {
            const failed = await page.evaluate(() => {
              const a = window.__declare?.find?.("app");
              return a != null && typeof a.errors === "string" && typeof a.subject === "string" && a.body?.col?.retry != null ? a.errors : null;
            }).catch(() => null);
            if (failed !== null) {
              const lines = ["the served program did not compile — the dev server shows its error page instead:", ...failed.split("\n").filter((l) => l.trim() !== "").map((l) => "  " + l)];
              throw Object.assign(new VerifyAssertion(lines.join("\n")), { lines });
            }
          }
          // the program's own fonts: a Font starts its faces' loads as the app comes
          // up, and the browser's document.fonts.ready can resolve before they begin
          await page.waitForFunction(() => {
            const pending = (n) => n.$pending === true || (n.children ?? []).some(pending);
            return !pending(window.__declare.find("app"));
          }, { timeout: 8000, polling: 20 }).catch(() => {});
          await quiet();
          await page.evaluate(() => document.fonts.ready);
          // …and at rest: motion the app starts as it comes up (a spring settling into
          // place) is run to its end on the driven clock — a loop that never ends
          // does not hold it — and two frames go by, for what the page applies after
          // a settle (its scroll extent among them)
          // …and the clock stays driven: between steps nothing moves, so what a
          // step finds is what the steps before it made, whatever the machine is doing
          // (a script that starts from the start — `export const fromStart = true` —
          // finds the motion where the arrival left it, its clock held there)
          if (!fromStart) await page.evaluate(() => { const c = window.__declare.clock; c?.settleMotion?.(5000); });
          await frames(page);
        });
        // Deferred time now rides the driven clock for every stepper — the
        // asserts' clock.step, settleMotion, and the states' routes alike.
        await page.evaluate(() => {
          const c = window.__declare.clock, T = globalThis.__declareTimers;
          if (c && T && typeof c.onStepped === "function") c.onStepped((ms) => T.advance(ms));
        });
      };
      // --url: the app where it is served (a dev server, its own address), not the
      // verify host's copy — what a person opening it gets, its origin included
      await timing.time("page: load, compile in the page and boot", () => arrive(() => page.goto(url ?? `http://127.0.0.1:${port}${built !== null ? baseHref + "index.html" : "/__verify__/"}`, { waitUntil: "load", timeout: 30000 })));

      const log = [];
      const step = (s) => log.push(s);
      // RUNG 4'S LAYOUT QUESTIONS, ASKED WHERE THE SCRIPT HAS DRIVEN IT. The boot
      // check sees the screen the program starts on; a sheet opened, a list
      // filled, a seat map built only after a press were never asked about a
      // finger's reach or a control another view covers. With `check` set, every
      // place the script lets the program come to rest (settleMotion,
      // settleData) — and its end — is asked the same questions, on the same
      // device, and remembers which of the program's own classes were built.
      const checks = [];
      const reported = new Set(check?.skip ?? []);
      let deferredAt = null;
      const checkHere = async (where) => {
        if (check === null) return;
        try {
          // SCROLLING IS THE PLATFORM'S, AND ASYNC: a fling after a drag, an
          // animated reveal, a script's own scrollIntoView all land over frames
          // of their own, and the model's scroll positions follow the browser's
          // events. Asked mid-scroll, the check would measure a place about to
          // change. So wait as the driver's own swipes do — three frames with no
          // scroll event and no scroller reporting the user's scroll live, in
          // real time, at most 2.5 s — then two frames for the model to take
          // the last position.
          await timing.time("check: scrolling come to rest", () => page.evaluate(() => new Promise((done) => {
            const until = performance.now() + 2500;
            let n = 0, seen = -1, still = 0;
            const count = () => { n++; };
            addEventListener("scroll", count, true);
            const live = () => {
              const visit = (v) => v.userScrolling === true || (v.childViews ?? []).some(visit);
              const app = window.__declare?.find?.("app");
              return app != null && visit(app);
            };
            const frame = () => {
              still = n === seen ? still + 1 : 0;
              seen = n;
              if ((still >= 3 && !live()) || performance.now() > until) {
                removeEventListener("scroll", count, true);
                requestAnimationFrame(() => requestAnimationFrame(done));
              } else requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          })));
          // MOTION STILL IN FLIGHT: a place the network rested (settleData) can
          // be mid-transition — a panel growing over the list it replaces covers
          // it only on the way, and a real press leaves its own look moving on
          // the driven clock. What the screen comes to is what is asked: the
          // motion is run to rest here (bounded, as settleMotion runs it), two
          // frames go by, and then the questions. Motion that does not come to
          // rest in that time is asked about at the next rest, or at the
          // script's end (said under the step it was deferred from)
          if (where !== "at the end of the script" && await page.evaluate(() => window.__declare?.clock?.settling === true).catch(() => false)) {
            const rested = await page.evaluate(() => window.__declare.clock.settleMotion?.(2000) === true).catch(() => false);
            if (!rested) { deferredAt ??= where; return; }
            await frames(page);
          }
          if (deferredAt !== null) { where = deferredAt; deferredAt = null; }
          const r = await timing.time("check: the layout questions", () => page.evaluate((o) => window.__declare?.bootCheck?.(o) ?? null, { touch, realText: true, classes: check.classes ?? [], skip: [...reported], authorText: check.authorText }));
          if (r !== null) {
            for (const k of r.flagged ?? []) reported.add(k);
            checks.push({ where, layout: r.layout, faults: r.faults ?? [], notes: r.notes, unbuilt: r.unbuilt, neverBuilt: r.neverBuilt, flagged: r.flagged ?? [] });
          }
        } catch { /* a page that went away answers nothing */ }
      };
      const atRest = () => checkHere(log.length > 1 ? `after ${log[log.length - 2]}` : "at the start");
      // A PATH THAT NAMES NOTHING: the deepest part of it that does name a view,
      // and what is there nearest the missing step — its members by name, or,
      // for a step named by what it says, what the views under it say — so a
      // wrong price or a stale label is answered in the failure itself.
      const nearNodes = async (path) => {
        try {
          const r = await page.evaluate((p) => {
            const segs = p.match(/"[^"]*"|[^.]+/g) ?? [];
            let i = segs.length - 1;
            while (i > 0 && window.__declare.find(segs.slice(0, i).join(".")) == null) i--;
            const base = segs.slice(0, i).join("."), miss = segs[i] ?? "";
            const top = window.__declare.find(base);
            if (top == null || i === 0) return null;
            // a declared child that is not built now: the State that builds it
            // (an `exists`, or one written) is not applied
            if (!miss.startsWith('"') && typeof window.__declare.declaredUnbuilt === "function") {
              // (a runtime that answers it from its templates)
              if (window.__declare.declaredUnbuilt(base, miss)) return { base, miss, near: [], unbuilt: true };
            }
            else if (!miss.startsWith('"')) {
              const holder = (n, d) => {
                if (n == null || d > 8) return null;
                if (Array.isArray(n.childTemplates) && n.childTemplates.some((t) => t?.el?.name === miss)) return n;
                for (const c of n.children ?? []) { const h = holder(c, d + 1); if (h !== null) return h; }
                return null;
              };
              const st = holder(top, 0);
              if (st !== null && st.applied !== true) return { base, miss, near: [], unbuilt: true };
            }
            const out = new Set();
            if (miss.startsWith('"')) {
              const walk = (v, d) => {
                if (v == null || d > 12 || out.size > 300 || (v.visible === false && v.exiting !== true)) return;
                for (const s of [v.accessibilityLabel, v.label, v.text]) if (typeof s === "string" && s.trim() !== "") out.add(`"${s}"`);
                for (const c of v.children ?? []) walk(c, d + 1);
              };
              walk(top, 0);
            } else {
              // a child without a name is reached by its place: `0`, `1` — said with
              // its class, so a path written with class names finds its way
              let byClass = null;
              for (const c of window.__declare.inspect(base)?.children ?? []) {
                const step = String(c.path ?? "").split(".").pop();
                if (c.name) out.add(c.name);
                else if (step) { out.add(`${step} (a ${c.kind})`); if (c.kind === miss && byClass === null) byClass = step; }
              }
              if (byClass !== null) return { base, miss, near: [...out], byClass };
            }
            // a control's parts are its own: `_` members are never a script's route
            const ins = window.__declare.inspect(base);
            return { base, miss, near: [...out].filter((n) => !n.startsWith("_")), hidden: [...out].some((n) => n.startsWith("_")),
              kind: ins?.kind ?? "", role: String(top.accessibilityRole ?? ""), stepped: typeof top.accessibilityIncrement === "function" };
          }, path);
          if (r === null) return "";
          if (r.unbuilt) return ` — '${r.miss}' is not built now: its exists is false (or the State that holds it is not applied), so there is no view there to ask about`;
          // a control whose parts are internal: its public route, as a person drives it
          if (r.near.length === 0 && r.hidden) {
            const what = r.kind !== "" ? `a ${r.kind}` : "a control";
            const route = r.stepped
              ? `step it as a person does: drive.click("${r.base}"), then drive.key("ArrowUp") or drive.key("ArrowDown")`
              : `drive it as a whole: drive.click("${r.base}"), then keys once it has focus`;
            return ` — '${r.base}' is ${what}, and its parts are internal (not a script's to reach); ${route}`;
          }
          if (r.near.length === 0) return "";
          if (r.byClass) return ` — '${r.miss}' is a class, not a name: in '${r.base}' that child is '${r.byClass}' (a path names a view by its member name, or by its place among the views beside it). Give it a name where it is written to reach it by that name`;
          const dist = (a, b) => {
            const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
            for (let j = 1; j <= b.length; j++) d[0][j] = j;
            for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            return d[a.length][b.length];
          };
          const near = r.near.sort((a, b) => dist(a, r.miss) - dist(b, r.miss)).slice(0, 5);
          return ` — '${r.base}' holds nothing called ${r.miss}; nearest there: ${near.join(", ")}`;
        } catch { return ""; }
      };
      // A PATH THAT NAMES TWO: a step by what a view says (`app.row.Count`) that
      // two views say alike names neither — refused, naming both, as a strict
      // locator is; never the first of them taken silently (7GUIs run 2)
      const noNode = async (path) => {
        const a = await page.evaluate((p) => window.__declare.ambiguity?.(p) ?? null, path).catch(() => null);
        if (a !== null) return `'${path}' is ambiguous: '${a.step}' in '${a.at}' names ${a.matches.length} views alike — ${a.matches.join(", ")}. Name the one you mean by its address (or give it a name where it is written)`;
        // not there yet may be waiting on held time: what still moves or waits is said
        return `no node at '${path}'${await nearNodes(path)}${await heldNote()}`;
      };
      // every path the script has found a view at: one that names nothing now
      // was there, and is gone — hidden, as a person sees it (expect.hidden)
      const reached = new Set();
      const node = async (path) => {
        const n = await page.evaluate((p) => window.__declare.inspect(p), path);
        if (n === null) throw new VerifyAssertion(await noNode(path));
        reached.add(path);
        return n;
      };
      // the nearest view above `path` whose own visible is false, by its path
      const hider = (path) => page.evaluate((p) => {
        const segs = p.match(/"[^"]*"|[^.]+/g) ?? [];
        for (let k = segs.length - 1; k > 0; k--) { const v = window.__declare.find(segs.slice(0, k).join(".")); if (v?.visible === false && v.exiting !== true) return segs.slice(0, k).join("."); }
        return "an ancestor";
      }, path);
      // rootX/rootY is where the view is SEEN (inspect.ts takes every enclosing
      // scroll out). It used to be a plain sum of ancestor x/y, so driving
      // anything below a scrolled pane's fold aimed at the position the view
      // would have had unscrolled, and missed.
      // A point inside a view, in its own units, as seen: through every scale,
      // rotation and scroll above it (a scaled figure's middle is not its
      // origin plus half its unscaled size).
      const pointIn = async (path, x, y) => {
        const p = await page.evaluate((q, px, py) => window.__declare.rootPoint?.(q, px, py) ?? null, path, x, y);
        if (p !== null) return p;
        const n = await node(path);
        return { x: n.rootX + x, y: n.rootY + y };
      };
      const center = async (path) => {
        const n = await node(path);
        return pointIn(path, n.width / 2, n.height / 2);
      };

      // THE SCROLL A PERSON MAKES. Reaching a view off the window (or under a
      // pane's fold, or under pinned chrome) is a SWIPE — a finger on a touch
      // device, the wheel elsewhere — sent through Chrome's own gesture
      // synthesizer, so the browser scrolls natively, as it does for a hand:
      // touch (or wheel) events, scroll frames, momentum's end, `scrollend`. It is
      // the platform's process and ASYNC, so the driver never moves a scroll
      // offset or asks the program to: it swipes, waits until the platform says
      // the scroll is over, looks where the view is now, and swipes again if it
      // must — the same split the language has between the scroll position (a
      // fact the platform reports) and a request to scroll (which may wait).
      let gestureSession = null;
      const swipe = async (x, y, dx, dy) => {
        gestureSession ??= await page.target().createCDPSession();
        // (the gesture's distance is the finger's travel: content scrolled down,
        // toward its end, is a finger moving up)
        await gestureSession.send("Input.synthesizeScrollGesture", {
          x: Math.round(x), y: Math.round(y), xDistance: Math.round(-dx), yDistance: Math.round(-dy),
          gestureSourceType: touching() ? "touch" : "mouse", speed: 1200, preventFling: true,
        });
      };
      // over when no scroll event has come for three frames and no scroller
      // holding the view reports the user's scroll live — in REAL time (the
      // platform's), at most 2.5 s; answers whether a scroll was still live
      const scrollOver = (path) => page.evaluate((p) => new Promise((done) => {
        const until = performance.now() + 2500;
        let n = 0, seen = -1, still = 0;
        const count = () => { n++; };
        addEventListener("scroll", count, true);
        const live = () => { for (let v = window.__declare.find(p); v != null; v = v.parent) if (v.userScrolling === true) return true; return false; };
        const frame = () => {
          still = n === seen ? still + 1 : 0;
          seen = n;
          if ((still >= 3 && !live()) || performance.now() > until) { removeEventListener("scroll", count, true); done(live()); }
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }), path);
      // where the view's point is in the window, and every scroller holding it:
      // its box in the window (clipped to it) and how far it can still go
      const scrollPlan = (path, at) => page.evaluate((p, at) => {
        const d = window.__declare, t = d.find(p);
        if (t == null) return null;
        const pt = (v, x, y) => d.rootPoint(v, x, y);
        const c = at !== null ? pt(t, at.x, at.y) : pt(t, t.width / 2, t.height / 2);
        const scrollers = [];
        for (let v = t.parent; v != null; v = v.parent) {
          const ax = v.scrolls;
          if (ax !== "y" && ax !== "x" && ax !== "both") continue;
          // its box as it sits in its parent — the point of a view inside it
          // would carry its own scroll; the root's is the window
          const a = v.parent == null ? { x: 0, y: 0 } : pt(v.parent, v.x, v.y);
          const b = v.parent == null ? { x: innerWidth, y: innerHeight } : pt(v.parent, v.x + v.width, v.y + v.height);
          if (a === null || b === null) continue;
          scrollers.push({
            at: scrollers.length, name: d.pathOf?.(v) ?? v.name ?? v.constructor.name, y: ax !== "x", x: ax !== "y", scrolling: v.userScrolling === true,
            box: { l: Math.max(0, Math.min(a.x, b.x)), t: Math.max(0, Math.min(a.y, b.y)), r: Math.min(innerWidth, Math.max(a.x, b.x)), b: Math.min(innerHeight, Math.max(a.y, b.y)) },
            up: Math.max(0, v.scrollY ?? 0), down: Math.max(0, (v.contentHeight ?? 0) - v.height - (v.scrollY ?? 0)),
            left: Math.max(0, v.scrollX ?? 0), right: Math.max(0, (v.contentWidth ?? 0) - v.width - (v.scrollX ?? 0)),
          });
        }
        return { c, scrollers };
      }, path, at);
      // A GESTURE BELONGS TO THE SCROLLER UNDER THE FINGER where it starts — a
      // swipe begun over a pane inside the page scrolls the pane. So the finger
      // starts where the nearest scroller is the one meant, with its travel
      // inside it, as a person puts a thumb on the page and not on the list in it.
      const startOn = (path, pick, dx, dy) => page.evaluate((p, idx, box, dx, dy) => {
        const d = window.__declare, t = d.find(p);
        let want = null;
        for (let v = t?.parent, k = 0; v != null; v = v.parent) {
          const ax = v.scrolls;
          if (ax !== "y" && ax !== "x" && ax !== "both") continue;
          if (k++ === idx) { want = v; break; }
        }
        const owner = (x, y) => {
          const h = d.at(x, y);
          if (h === null) return null;
          for (let v = d.find(h.path); v != null; v = v.parent) if (v.scrolls === "y" || v.scrolls === "x" || v.scrolls === "both") return v;
          return null;
        };
        const xs = [0.5, 0.3, 0.7, 0.15, 0.85, 0.03, 0.97].map((f) => box.l + (box.r - box.l) * f);
        const ys = [0.5, 0.6, 0.4, 0.7, 0.3, 0.8, 0.2, 0.9, 0.1].map((f) => box.t + (box.b - box.t) * f);
        for (const sx0 of xs) for (const sy0 of ys) {
          const sx = Math.min(Math.max(sx0, box.l + 4 + Math.max(0, dx)), box.r - 4 + Math.min(0, dx));
          const sy = Math.min(Math.max(sy0, box.t + 4 + Math.max(0, dy)), box.b - 4 + Math.min(0, dy));
          if (owner(sx, sy) === want) return { x: sx, y: sy };
        }
        return null;
      }, path, pick.at, pick.box, dx, dy);
      // Swipe until the view's point rests inside `band` (a window rectangle)
      // and inside every pane holding it: the nearest scroller that can still
      // move it there is the one swiped, at most most of its height per swipe.
      // Answers the point and what was tried, for a failure that says what the
      // platform did ("2 swipes up on App moved it 0 px").
      const scrollInto = async (path, at, band) => {
        const tried = [];
        let P = await scrollPlan(path, at);
        for (let i = 0; P !== null && i < 8; i++) {
          let pick = null, by = null, short = null;
          for (const s of P.scrollers) {
            const lo = Math.max(band.t, s.box.t + 8), hi = Math.min(band.b, s.box.b - 8);
            const lx = Math.max(band.l, s.box.l + 8), hx = Math.min(band.r, s.box.r - 8);
            const needY = s.y && lo < hi && (P.c.y < lo || P.c.y > hi) ? P.c.y - (lo + hi) / 2 : 0;
            const needX = s.x && lx < hx && (P.c.x < lx || P.c.x > hx) ? P.c.x - (lx + hx) / 2 : 0;
            if (needY === 0 && needX === 0) continue;
            const ny = needY > 0 ? Math.min(needY, s.down) : Math.max(needY, -s.up);
            const nx = needX > 0 ? Math.min(needX, s.right) : Math.max(needX, -s.left);
            if (Math.abs(ny) < 1 && Math.abs(nx) < 1) { short ??= s; continue; }   // at its end that way
            pick = s; by = { x: nx, y: ny };
            break;
          }
          if (pick === null) return { c: P.c, tried, short };
          const bw = pick.box.r - pick.box.l, bh = pick.box.b - pick.box.t;
          const dy = Math.sign(by.y) * Math.min(Math.abs(by.y), bh * 0.7), dx = Math.sign(by.x) * Math.min(Math.abs(by.x), bw * 0.7);
          // where to start it (startOn), and a shorter swipe where a long one has
          // nowhere to start: a thumb above the list, not on it
          let start = null, gx = dx, gy = dy;
          for (const f of [1, 0.6, 0.35]) {
            gx = dx * f; gy = dy * f;
            start = await startOn(path, pick, gx, gy);
            if (start !== null) break;
          }
          if (start === null) { tried.push({ on: pick.name, way: dy > 0 ? "up" : "down", moved: 0, live: false, nowhere: true }); break; }
          await swipe(start.x, start.y, gx, gy);
          const live = await scrollOver(path);
          await page.evaluate(() => window.__declare.clock?.settleMotion?.());
          const was = P.c;
          P = await scrollPlan(path, at);
          if (P === null) break;
          const moved = Math.round(Math.hypot(P.c.x - was.x, P.c.y - was.y));
          tried.push({ on: pick.name, way: Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? "up" : "down") : (dx > 0 ? "left" : "right"), moved, live });
          if (moved === 0 && tried.length >= 2 && tried[tried.length - 2].moved === 0) break;
        }
        return { c: P?.c ?? null, tried, short: null };
      };
      // a view swiping did not bring into the window: what was tried, and the
      // open overlay whose scroll hold refused it, when one did
      const notBroughtIn = async (path, c, r) => {
        const held = await page.evaluate((p) => window.__declare.scrollHeld?.(p) ?? null, path).catch(() => null);
        return new VerifyAssertion(`'${path}' is outside the window at (${Math.round(c.x)}, ${Math.round(c.y)}), and swiping did not bring it in: ${toldTried(r)}${held ? ` — ${heldBy(held)}` : ""}`);
      };
      const toldTried = (r) => {
        if (r.tried.some((t) => t.nowhere)) return `no point on '${r.tried.find((t) => t.nowhere).on}' to start a swipe from: what is under a finger there belongs to another scroller`;
        if (r.tried.length === 0) return r.short !== null ? `'${r.short.name}' is already at its end that way` : "nothing holding it scrolls that way";
        const by = new Map();
        for (const t of r.tried) { const k = `${t.way} on '${t.on}'`; const e = by.get(k) ?? { n: 0, moved: 0, live: false }; e.n++; e.moved += t.moved; e.live ||= t.live; by.set(k, e); }
        return [...by].map(([k, e]) => `${e.n} swipe${e.n === 1 ? "" : "s"} ${k} moved it ${e.moved} px${e.live ? " (its scroll was still live — scrolling = true — when the driver gave up waiting)" : ""}`).join("; ");
      };

      // Where a press on a view lands, as a person's would: a view below the fold
      // is scrolled into sight first (as a person scrolls to it), and a point some
      // other view covers is said, not pressed — a press that reaches nothing used
      // to pass in silence, and the step after it failed for a reason it never named.
      // `at`, a point inside the view in its own units, is the one checked and
      // returned in place of the centre (clickAt: a day on a drawn chart).
      // `drag`: a finger's drag over a view that takes no presses is the scroll of
      // the pane holding it, so reaching that pane there is reaching the view
      const reach = async (path, at = null, { drag = false, hover = false } = {}) => {
        // A HIDDEN VIEW IS NOT THERE TO PRESS. Its box still has a centre, and a
        // press there lands on what holds it — which used to count as reaching
        // it, and pressed nothing in silence (7GUIs run 3). Said by name first.
        const was = await node(path);
        // a node with no box — a DataSource, a Time, a Node of the program's own:
        // nothing on screen to press; said by its kind, not by a crash further on
        const boxless = await page.evaluate((p) => typeof window.__declare.find(p)?.rootOrigin !== "function", path);
        if (boxless) throw new VerifyAssertion(`'${path}' is a ${was.kind}, not a view — it has no place on screen, so a ${hover ? "hover" : drag ? "drag" : "press"} can't reach it. Press the control that uses it, or call its method (declare-look's --call)`);
        if (!was.shown) {
          const why = !was.visible ? "its own visible is false" : `'${await hider(path)}' above it is hidden`;
          throw new VerifyAssertion(`'${path}' is hidden (${why}), so a ${hover ? "hover" : drag ? "drag" : "press"} can't reach it — what holds it would take it instead. Check the path names the view you mean, or show it first`);
        }
        const spot = () => at === null ? center(path) : pointIn(path, at.x, at.y);
        // A TARGET STILL MOVING is aimed at where it will be, not where it was: a
        // native smooth scroll, or a scroll request that lands a frame later,
        // moves it between the look and the press. Wait (in real frames, up to
        // about half a second) until three looks in a row agree — a scroll asked
        // for this frame starts only on the next; one that never settles is said.
        // Asked first, and again after each scroll made here.
        const still = async () => {
          let c = await spot();
          for (let tries = 0, same = 0; same < 3; tries++) {
            await frames(page);
            const again = await spot();
            if (Math.abs(again.x - c.x) < 0.5 && Math.abs(again.y - c.y) < 0.5) { same++; continue; }
            same = 0;
            c = again;
            if (tries >= 40) throw new VerifyAssertion(`'${path}' is still moving (now at (${Math.round(c.x)}, ${Math.round(c.y)})) — a press would land where it was, not where it is going. Let its motion finish first (drive.wait, or settleMotion)`);
          }
          return c;
        };
        let c = await still();
        const vp = page.viewport() ?? { width: 1280, height: 800 };
        const off = (q) => q.x < 0 || q.y < 0 || q.x >= vp.width || q.y >= vp.height;
        const whole = { l: 0, t: 0, r: vp.width, b: vp.height };
        if (off(c)) {
          const r = await scrollInto(path, at, whole);
          c = await still();
          if (off(c)) throw await notBroughtIn(path, c, r);
        }
        // the view a press there reaches must be the target, inside it, or what holds it;
        // one that pinned chrome covers is scrolled clear of it first, as a person would
        // pressAt: where a real press goes, past views that take none (a
        // container's box over a control is not in its way)
        // (a hover goes to the topmost view there, whether or not it takes presses)
        const reaches = () => page.evaluate((p, x, y, hov) => {
          const d = window.__declare, at = ((hov ? null : d.pressAt) ?? d.at)(x, y);
          if (at === null) return { ok: false, path: null };
          const t = d.find(p), h = d.find(at.path);
          const inside = (a, b) => { for (let n = a; n != null; n = n.parent) if (n === b) return true; return false; };
          // a scroller that holds the target, hit where the target should be,
          // is the pane it is clipped by there — not a press that reaches it
          const clipped = t !== null && h !== null && h !== t && inside(t, h) && h.scrolls !== undefined && h.scrolls !== "none";
          return { ok: t !== null && h !== null && !clipped && (inside(h, t) || inside(t, h)), path: at.path, clipped };
        }, path, c.x, c.y, hover);
        const reachesFor = async () => { const h = await reaches(); return drag && touching() && h.clipped ? { ...h, ok: true, clipped: false } : h; };
        let hit = await reachesFor();
        // below its pane's fold, though on the screen: scrolled into its pane, as a person would
        if (hit.clipped) {
          await scrollInto(path, at, whole);
          c = await still();
          hit = await reachesFor();
        }
        if (!hit.ok) {
          // past the covering view, as a person scrolls it clear. Which side it
          // covers from is read in the WINDOW, where the press is: a cover in the
          // upper half is a header, and the view must come to rest below it; one
          // lower down is a bar at the window's foot, and the view rests above it.
          // (the cover is the whole thing in the way — the outermost view over
          // the hit that does not hold the target: the bar, not its button)
          const k = hit.path === null ? null : await page.evaluate((p, cover) => {
            const d = window.__declare, t = d.find(p);
            let n = d.find(cover);
            if (n == null) return null;
            const holds = (a, b) => { for (let v = b; v != null; v = v.parent) if (v === a) return true; return false; };
            while (n.parent != null && !holds(n.parent, t)) n = n.parent;
            const a = d.rootPoint(n, 0, 0), b = d.rootPoint(n, n.width, n.height);
            return a && b ? { t: Math.min(a.y, b.y), b: Math.max(a.y, b.y) } : null;
          }, path, hit.path);
          if (k !== null) {
            const band = (k.t + k.b) / 2 < vp.height / 2 ? { ...whole, t: k.b + 8 } : { ...whole, b: k.t - 8 };
            if (band.b > band.t) { await scrollInto(path, at, band); c = await still(); hit = await reachesFor(); }
          }
        }
        if (!hit.ok)
          throw new VerifyAssertion(`a press on '${path}'${at === null ? "" : ` at (${at.x}, ${at.y}) in it`} — (${Math.round(c.x)}, ${Math.round(c.y)}) in the window — would reach ${hit.path === null ? "nothing" : `'${hit.path}'`}: it is covered there, or takes no presses`);
        // A FINGER IS NOT A POINT. A browser moves a tap onto a control within a
        // finger's reach of where it landed (Chrome's touch adjustment, as phones
        // do), so a tap a few pixels from a pinned button is the button's. On touch
        // the ring a finger covers is checked too, and a control there that is not
        // the target, inside it or holding it is said, not tapped.
        if (touching() && !drag) {
          const takerAt = (q) => page.evaluate((p, x, y) => {
            const d = window.__declare, t = d.find(p);
            const inside = (a, b) => { for (let n = a; n != null; n = n.parent) if (n === b) return true; return false; };
            const presses = (v) => typeof v.press === "function" || typeof v.onClick === "function" || (typeof v.link === "string" && v.link !== "");
            for (const r of [6, 12]) for (let k = 0; k < 8; k++) {
              const a = (d.pressAt ?? d.at)(x + r * Math.cos(k * Math.PI / 4), y + r * Math.sin(k * Math.PI / 4));
              if (a === null) continue;
              // the nearest view holding the hit that takes a press, by its path
              const segs = a.path.match(/"[^"]*"|[^.]+/g) ?? [];
              let n = segs.length, v = null;
              for (; n > 0; n--) { v = d.find(segs.slice(0, n).join(".")); if (v != null && presses(v)) break; }
              if (n > 0 && v !== t && !inside(v, t) && !inside(t, v)) return { path: segs.slice(0, n).join("."), r };
            }
            return null;
          }, path, q.x, q.y);
          let taker = await takerAt(c);
          // a control that stays put beside it (a bar pinned to the window's
          // foot): scrolled up clear of it, into the upper third, as a person would
          if (taker !== null) {
            await scrollInto(path, at, { ...whole, t: Math.round(vp.height * 0.2), b: Math.round(vp.height * 0.45) });
            const was = c;
            c = await still();
            if (!off(c) && (await reaches()).ok && (await takerAt(c)) === null) taker = null;
            else c = was;
          }
          if (taker !== null)
            throw new VerifyAssertion(`a tap on '${path}'${at === null ? "" : ` at (${at.x}, ${at.y}) in it`} lands within ${taker.r} px of '${taker.path}', and a finger there is taken by it — a browser moves a tap onto a control that close. Tap farther from it, or give the two more room`);
        }
        return c;
      };

      // ON A TOUCH DEVICE THE PRESS IS A FINGER. The page decides by the
      // viewport it was given (openApp's `touch`, declare-look's --touch): every
      // verb below then sends touch events, as a hand would — a mouse in a
      // phone-sized window would hover, never claim a gesture, and pass tests
      // a finger fails.
      const touching = () => page.viewport()?.hasTouch === true;
      // WHAT A PRESS STARTS, LANDED: a handler that hands its work to the next
      // frame (afterDelay(0) — a Menu passing on its choice) has run before the
      // script reads, as it has for a person, who never acts within one frame
      // WHAT HELD TIME IS STILL HOLDING, said beside a failure that waiting could
      // answer — a view not there yet, not yet shown or not yet gone: the
      // program's time moves only when the script moves it, so motion short of
      // rest and timers not yet due are what a check made too soon finds. Never
      // beside a refused press or a value read now: there it reads as a cause
      const heldNote = async () => {
        const h = await page.evaluate(() => ({ timers: globalThis.__declareTimers?.pending?.() ?? 0 })).catch(() => ({ timers: 0 }));
        const moving = await inFlight(page, true);   // only motion a lookup could see or be blocked by
        const said = [];
        if (moving !== "") said.push(`motion is still in flight (${moving}) — the program's time stands still between steps; drive.settleMotion() runs it to rest`);
        if (h.timers > 0) said.push(`${h.timers} timer${h.timers === 1 ? "" : "s"} still waiting — drive.wait(ms) runs them`);
        return said.length > 0 ? ` (${said.join("; ")})` : "";
      };
      const landed = async () => {
        await frames(page);
        await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
        // what the action asked of the network has answered, as after drive.wait
        // (a request it made is announced by the frames just waited)
        if (inflight.size > 0) await quiet();
      };
      // ONE CLICK: the program's clock moves only when the script moves it, so a
      // click after another on the same view would arrive 0 ms after it and pair
      // into a double-click. A scripted click is one click; drive.dblclick makes two
      const press = async (x, y) => {
        await page.evaluate(() => window.__declare?.freshClick?.()).catch(() => {});
        if (touching()) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        await landed();
      };
      // `ms` of the program's time, driven a frame at a time (drive.wait, without
      // its wait for the network: what passes between a pair's two presses)
      const passTime = async (ms) => {
        await page.evaluate(async (m) => {
          const c = window.__declare.clock, T = globalThis.__declareTimers;
          c.manual();
          // a frame the app is owed goes by for real — never more of them, in
          // all, than `ms` of real time would have held
          const until = performance.now() + m;
          const owed = async () => { while (T.framesOwed() > 0 && performance.now() < until) await T.nextFrame(); };
          await owed();
          for (let t = 0; t < m; t += 16.7) { c.step(Math.min(16.7, m - t)); await owed(); }
          // A NATIVE SCROLL IN FLIGHT — a smooth scrollIntoView, the browser's
          // own glide — runs on real frames, which the driven steps above do
          // not give it: let it land (three quiet frames, or as long as the
          // wait asked for), or it stops where the burst left it
          let seen = scrollY, still = 0;
          const quietUntil = performance.now() + Math.max(m, 300);
          while (still < 3 && performance.now() < quietUntil) {
            await T.nextFrame();
            const y = scrollY + [...document.querySelectorAll("[data-declare-scroll]")].reduce((n, e) => n + e.scrollTop + e.scrollLeft, 0);
            still = Math.abs(y - seen) < 0.5 ? still + 1 : 0;
            seen = y;
          }
        }, ms);
      };
      // A DOUBLE (or triple) CLICK AS A PERSON MAKES ONE: `count` presses, each
      // one down and up — click count 1, then 2, as the platform numbers them —
      // a person's beat (100 ms of the program's time, inside the pair's window)
      // apart, and nothing else between them: no wait for the network, which a
      // hand does not make. (Puppeteer's mouse.click({ count: 2 }) is itself both
      // presses, so it is never sent after a press of its own.) A finger taps.
      const pressSeries = async (x, y, { button = "left", count = 2 } = {}) => {
        for (let k = 1; k <= count; k++) {
          if (k > 1) await passTime(100);
          if (touching()) await page.touchscreen.tap(x, y);
          else {
            await page.mouse.move(x, y);
            await page.mouse.down({ button, clickCount: k });
            await page.mouse.up({ button, clickCount: k });
          }
        }
        await landed();
      };
      // a pointer held down between press() and release(): where it is, and the finger
      let held = null;
      // What the platform did with the input while `fn` ran, read from Chrome's own
      // trace — observed, never altered: how many scroll updates the browser's
      // compositor handled (a scroll the platform owns, on its own thread and time),
      // and how many input events had to wait for the page's main thread first (a
      // non-passive listener in the way). A scroll a program sets shows no updates.
      const traceInput = async (fn) => {
        if (frameSession !== null) throw nestedTrace("drive.traceInput");
        const s = await page.target().createCDPSession();
        const events = [];
        s.on("Tracing.dataCollected", (d) => events.push(...d.value));
        const complete = new Promise((r) => s.once("Tracing.tracingComplete", r));
        await s.send("Tracing.start", { traceConfig: { includedCategories: ["input", "cc", "benchmark", "latencyInfo"] }, transferMode: "ReportEvents" });
        try { await fn(); }
        finally { await s.send("Tracing.end"); await complete; await s.detach().catch(() => {}); }
        const thread = {};
        for (const e of events) if (e.ph === "M" && e.name === "thread_name") thread[`${e.pid}:${e.tid}`] = e.args?.name ?? "";
        const on = (e) => thread[`${e.pid}:${e.tid}`] ?? "";
        return {
          platformScrollUpdates: events.filter((e) => e.name === "InputHandler::ScrollUpdate" && /Compositor/.test(on(e))).length,
          waitedOnPage: events.filter((e) => e.name === "WidgetInputHandlerManager::DidHandleInputEventSentToMain").length,
        };
      };
      // ── frames: the time to generate each one, and where it went ────────────
      // Read from Chrome's own trace while a profile runs: each frame's pipeline
      // (PipelineReporter, begin to presentation) and its stages, the main
      // thread's style, layout and paint inside it, and Declare's settles, which
      // the profiler marks in the page's timeline. Not frame RATE — that is the
      // display's — but how long a frame took to make: the margin a live
      // interaction has. (Headless Chrome draws with a software GPU; the main
      // thread's share carries over to a real browser, the GPU's less so.)
      // …and PAINTING: which layers the browser re-rasterized, and which views
      // changed in the page meanwhile, mapped back to the program (the bridge's
      // profile.viewOf) with what each declares that costs to paint — a view that
      // moves every frame repaints the layer it sits in (Pagemap's drag ghost)
      let frameSession = null, frameEvents = [], frameDone = null, layerSeen = new Map();
      let framesWithInvalidations = false, framesWithoutSamples = false, sampling = false;
      // the Network domain's events while profiling (profile-time.mjs browserTimeline), and
      // the page clock's time the recording began (a profile from boot: its reload, 0)
      let netEvents = [], profileFrom = 0, lastExtra = [];
      // asked for by the caller: the functions section, and a folder to save the raw profile and trace in
      let profileAsk = { functions: false, save: null }, lastSaved = null;
      // One Chrome trace at a time: a second Tracing.start answers only with a
      // protocol error. declare-profile --scenario already profiles the whole
      // script from boot, so a drive.profile (or traceInput) inside it is the
      // nested case, refused here in the script's own terms.
      const nestedTrace = (what) => new VerifyAssertion(`${what} inside a profile that is already recording — declare-profile --scenario profiles the whole script from boot, so drop ${what} from the script (its report covers what it would have), or run the script with declare-verify --assert to profile just that part`);
      // `invalidations`: Chrome's record of every style invalidation, with its
      // stack — what names the views that changed while a layer repainted. It is
      // costly enough to change what it measures (the calendar's view changes:
      // 5 slow frames without it, 70 with it, read by RuntimeMetrics), so it is
      // recorded only when asked for, and the frames then say so.
      /** Listen to the page's layers afresh — Chrome reports them once enabled, and stops across a
       *  reload — and wait for the first report (a page that commits no frame meanwhile: a second). */
      let layerHeard = null;
      const relistenLayers = async (s) => {
        const heard = new Promise((r) => { layerHeard = r; setTimeout(r, 1000); });
        await s.send("LayerTree.disable").catch(() => {});
        await s.send("DOM.getDocument", { depth: -1 }).catch(() => {});
        await s.send("LayerTree.enable").catch(() => {});
        await heard;
        layerHeard = null;
      };
      const startFrames = async ({ invalidations = false, samples = true } = {}) => {
        framesWithInvalidations = invalidations;
        framesWithoutSamples = !samples;
        if (frameSession !== null) throw nestedTrace("drive.profile");
        frameSession = await page.target().createCDPSession();
        frameEvents = []; layerSeen = new Map();
        frameSession.on("Tracing.dataCollected", (d) => frameEvents.push(...d.value));
        frameSession.on("LayerTree.layerTreeDidChange", (e) => {
          layerHeard?.();
          for (const l of e.layers ?? []) { const was = layerSeen.get(l.layerId); layerSeen.set(l.layerId, { node: l.backendNodeId ?? null, w: l.width, h: l.height, first: was?.first ?? l.paintCount, last: l.paintCount }); }
        });
        frameDone = new Promise((r) => frameSession.once("Tracing.tracingComplete", r));
        netEvents = []; lastExtra = [];
        for (const ev of ["Network.requestWillBeSent", "Network.loadingFinished", "Network.loadingFailed", "Network.webSocketCreated", "Network.webSocketFrameReceived", "Network.webSocketFrameSent"])
          frameSession.on(ev, (p) => netEvents.push([ev, p]));
        await frameSession.send("Network.enable").catch(() => {});
        await frameSession.send("DOM.enable").catch(() => {});
        await frameSession.send("DOM.getDocument", { depth: -1 }).catch(() => {});
        await frameSession.send("LayerTree.enable").catch(() => {});
        await frameSession.send("Tracing.start", { traceConfig: { includedCategories: ["cc", "benchmark", "viz", "toplevel", "blink.user_timing", "devtools.timeline", "disabled-by-default-devtools.timeline.frame", "disabled-by-default-devtools.timeline",
          ...(invalidations ? ["disabled-by-default-devtools.timeline.invalidationTracking"] : []), "gpu"] }, transferMode: "ReportEvents" });
        // …and the JavaScript engine's sampler on the page's main thread, for where ALL
        // its time went, whoever's code it was (profile-time.mjs), every millisecond.
        // Like any sampling profiler it slows JavaScript: with it running, V8 records
        // each function it compiles, and a Declare boot compiles thousands (the
        // calendar's: 138 ms → 163 ms in Declare). `samples: false` leaves it off.
        sampling = !samples ? false : await frameSession.send("Profiler.enable")
          .then(() => frameSession.send("Profiler.setSamplingInterval", { interval: 1000 }))
          .then(() => frameSession.send("Profiler.start")).then(() => true, () => false);
      };
      const stopFrames = async () => {
        if (frameSession === null) return null;
        const samples = sampling ? await frameSession.send("Profiler.stop").then((r) => r.profile, () => null) : null;
        sampling = false;
        await frameSession.send("Tracing.end"); await frameDone;
        const s = frameSession;
        const frames = analyzeFrames(frameEvents);
        if (frames !== null) frames.withInvalidations = framesWithInvalidations;
        // where all the time went, and each slow frame's time outside Declare and drawing, by whose it was
        const scriptMap = await page.evaluate(() => globalThis.__declareScriptMap ?? {}).catch(() => ({}));
        const time = samples !== null ? analyzeTime(frameEvents, samples, { pid: frames?.pid ?? null, scriptMap }) : null;
        // the browser's part of the timeline: the page's load, others' requests, websockets
        const clock = await page.evaluate(() => {
          const n = performance.getEntriesByType("navigation")[0], fcp = performance.getEntriesByName("first-contentful-paint")[0];
          return { timeOrigin: performance.timeOrigin, origin: location.origin, response: n?.responseEnd ?? null, dcl: n?.domContentLoadedEventEnd ?? null, load: n?.loadEventEnd ?? null, fcp: fcp?.startTime ?? null };
        }).catch(() => null);
        lastExtra = browserTimeline(netEvents, clock, scriptMap, profileFrom);
        // the raw recordings, for a standard tool: the samples as a .cpuprofile
        // (Chrome DevTools › Performance, speedscope), the trace as JSON (Perfetto)
        lastSaved = null;
        if (profileAsk.save !== null) {
          mkdirSync(profileAsk.save, { recursive: true });
          const cpu = join(profileAsk.save, "profile.cpuprofile"), trace = join(profileAsk.save, "trace.json");
          if (samples !== null) writeFileSync(cpu, JSON.stringify(samples));
          writeFileSync(trace, JSON.stringify({ traceEvents: frameEvents }));
          lastSaved = { cpu: samples !== null ? cpu : null, trace };
        }
        if (frames !== null) {
          frames.time = time;
          if (time !== null) for (const x of frames.slowest) if (x.mainAt !== null) {
            x.inMain = time.within(x.mainAt[0], x.mainAt[1]).groups;
            if (x.waitMain > 0.1) x.before = time.within(x.at, x.mainAt[0]).groups;
          }
        }
        // the layers as they stand now: a reload since the start (profileFromBoot)
        // made new ones, which the earlier snapshot does not know
        await relistenLayers(s);
        if (frames !== null) frames.painting = await analyzePainting(frameEvents.filter((e) => e.pid === frames.pid), layerSeen, async (backendNodeId) => {
          try {
            const { object } = await s.send("DOM.resolveNode", { backendNodeId });
            const r = await s.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function () { return window.__declare && window.__declare.profile && window.__declare.profile.viewOf ? window.__declare.profile.viewOf(this) : null; }", returnByValue: true });
            return r.result?.value ?? null;
          } catch { return null; }
        }, gpuRasterMs(frameEvents));
        await s.detach().catch(() => {});
        frameSession = null;
        return frames;
      };
      // a trace a failed script left recording is ended, unread: Chrome holds one
      // trace at a time, shared by every page of the browser, so one left running
      // refuses the next script's profile ("Tracing has already been started")
      const endFrames = async () => {
        if (frameSession === null) return;
        const s = frameSession;
        frameSession = null;
        if (sampling) { sampling = false; await s.send("Profiler.stop").catch(() => {}); }
        await s.send("Tracing.end").catch(() => {});
        await Promise.race([frameDone, new Promise((r) => setTimeout(r, 2000))]);
        await s.detach().catch(() => {});
      };
      // the trace's frames, then the drawings measured alone on the GPU, then the report
      const finishProfile = async (drawings) => {
        const frames = await stopFrames();
        // the browser's work for each turn's frames goes onto the turn before the text is told
        const r = await page.evaluate((d, byTurn, timeline) => {
          const p = window.__declare.profile; if (d) p.measureDrawings(); const report = p.report({ browserByTurn: byTurn, timeline });
          return { report, text: p.text(report) };
        }, drawings, frames?.byTurn ?? {}, lastExtra);
        const time = frames?.time ?? null;
        const fnText = profileAsk.functions && time !== null ? functionsText(time) + "\n\n" : "";
        const saved = lastSaved !== null ? `\n\nsaved: ${[lastSaved.cpu !== null ? `${lastSaved.cpu} (the samples: Chrome DevTools › Performance, or speedscope)` : null, `${lastSaved.trace} (the trace: Perfetto, or DevTools)`].filter(Boolean).join(" · ")}` : "";
        const head = time !== null ? timeText(time) + "\n\n" + fnText : framesWithoutSamples ? "recorded without the JavaScript engine's samples: true times, and the time outside Declare not named by whose it was\n\n" : "";
        return { ...r, frames, time, text: head + r.text + (frames !== null ? "\n\n" + framesText(frames) : "") + saved };
      };
      const drive = {
        /** Run `fn` and answer what the program did meanwhile, in its own terms
         *  (runtime/src/profile.ts): the turns, the rules each ran — how often, how
         *  often to any effect, how long — what was built, and what keeps it from
         *  settling. `{ report, text }`. */
        async profile(fn, { why = true, drawings = true, samples = true, functions = false, save = null } = {}) {
          step("profile");
          profileAsk = { functions, save };
          profileFrom = await page.evaluate(() => performance.now()).catch(() => 0);
          await startFrames({ samples });
          await page.evaluate((w) => window.__declare.profile.start({ mark: true, why: w, frames: false }), why);
          try { await fn(); }
          catch (e) {
            await page.evaluate(() => window.__declare.profile.stop()).catch(() => {});
            await endFrames();
            throw e;
          }
          await page.evaluate(() => window.__declare.profile.stop());
          return finishProfile(drawings);
        },
        /** Profile the program from its first settle: the page reloads with the
         *  profiler armed before the runtime loads, so the boot — construction,
         *  first layout, first data — is recorded; `itemize` keeps every rule in
         *  JavaScript, so the kernel's native arithmetic is named too (slower);
         *  `why` records which writes opened each turn. */
        async profileFromBoot({ itemize = false, why = true, invalidations = false, samples = true, functions = false, save = null } = {}) {
          profileAsk = { functions, save };
          step(`profile from boot${itemize ? " (itemized)" : ""}`);
          await page.evaluateOnNewDocument((it, w) => { globalThis.__declareProfileAtBoot = true; globalThis.__declareProfileMark = true; globalThis.__declareProfileFrames = false; if (it) globalThis.__declareProfileItemize = true; if (w) globalThis.__declareProfileWhy = true; }, itemize, why);
          profileFrom = 0;
          await startFrames({ invalidations, samples });
          await arrive(() => page.reload({ waitUntil: "load", timeout: 30000 }));
          // (a reload ends Chrome's layer tree reports to a session listening before it: heard again)
          if (frameSession !== null) await relistenLayers(frameSession);
        },
        /** The profile recorded so far (after profileFromBoot), and stop. */
        async profileReport({ drawings = true } = {}) {
          await page.evaluate(() => window.__declare.profile.stop());
          return finishProfile(drawings);
        },
        /** Run `fn` (gestures) and answer what the platform did with them, from
         *  Chrome's trace: `{ platformScrollUpdates, waitedOnPage }`. */
        async traceInput(fn) {
          step("traceInput");
          return traceInput(fn);
        },
        /** Bring a view into sight as a person does — swiping the page (and any
         *  pane holding it) until it is in the window, waiting each time for the
         *  platform to say the scroll is over. Nothing is pressed. */
        async reveal(path) {
          step(`reveal ${path}`);
          const vp = page.viewport() ?? { width: 1280, height: 800 };
          const r = await scrollInto(path, null, { l: 0, t: 0, r: vp.width, b: vp.height });
          if (r.c === null) throw new VerifyAssertion(await noNode(path));
          const c = r.c;
          if (c.x < 0 || c.y < 0 || c.x >= vp.width || c.y >= vp.height)
            throw await notBroughtIn(path, c, r);
        },
        /** A press on the view, as a person makes it. `{ modifiers: ["Shift"],
         *  button: "right" }` holds keys down through it (Cmd, Option, Mod…), or
         *  presses another button. */
        async click(path, o = {}) {
          const odd = Object.keys(o).filter((k) => k !== "modifiers" && k !== "button");
          if (odd.length > 0) throw new VerifyAssertion(`drive.click(…, { ${odd.join(", ")} }): not an option — modifiers, button`);
          const c = await reach(path);
          const mods = (o.modifiers ?? []).map((m) => parseChord(m + "+x").mods[0]);
          step(`${mods.length ? mods.join("+") + "+" : ""}${o.button && o.button !== "left" ? o.button + "-" : ""}${touching() ? "tap" : "click"} ${path}`);
          for (const m of mods) await page.keyboard.down(m);
          if ((o.button ?? "left") === "left" || touching()) await press(c.x, c.y);
          else { await page.mouse.click(c.x, c.y, { button: o.button }); await landed(); }
          for (const m of [...mods].reverse()) await page.keyboard.up(m);
        },
        /** The pointer brought over the view, and left there: what hovered answers. */
        async hover(path) {
          const c = await reach(path, null, { hover: true });
          step(`hover ${path}`);
          await page.mouse.move(c.x, c.y);
          await landed();
        },
        /** Make the page another device, and load the app again on it:
         *  `{ width, height, touch }` — a phone is `{ width: 390, height: 844,
         *  touch: true }`. On a touch device every press, drag and hold after
         *  this is a finger. */
        async device({ width, height, touch = false } = {}) {
          const vp = page.viewport() ?? { width: 1024, height: 768 };
          step(`device ${width ?? vp.width}x${height ?? vp.height}${touch ? " touch" : ""}`);
          await page.setViewport({ ...vp, width: width ?? vp.width, height: height ?? vp.height, hasTouch: touch, isMobile: touch });
          await arrive(() => page.reload({ waitUntil: "load", timeout: 30000 }));
        },
        /** Press and hold `ms` (the app's time advances by exactly that), then
         *  release in place — a finger's press-and-hold, or a held mouse button.
         *  What `onHold` answers, and a context menu on a touch screen.
         *  `{ thenDrag: [dx, dy] }` carries it before letting go: a hold that picks
         *  something up and moves it — on a touch device, the finger the hold
         *  gave the drag to, where a plain drag would be the page's scroll. */
        async hold(path, ms = 600, o = {}) {
          // a REQUEST held: { method, path } — it stays out until release(), so
          // the script can look at what the program shows while it waits
          if (typeof path === "object" && path !== null && !Array.isArray(path)) return holdRequests(path);
          const odd = Object.keys(o).filter((k) => k !== "thenDrag");
          if (odd.length > 0) throw new VerifyAssertion(`drive.hold(…, { ${odd.join(", ")} }): not an option — thenDrag: [dx, dy]`);
          if (o.thenDrag !== undefined) {
            const [dx, dy = 0] = o.thenDrag;
            await this.press(path);
            await this.wait(ms);
            await this.moveBy(dx, dy);
            await this.release();
            return;
          }
          const c = await reach(path);
          step(`hold ${path} for ${ms} ms`);
          if (touching()) {
            const t = await page.touchscreen.touchStart(c.x, c.y);
            await this.wait(ms);
            await t.end();
          } else {
            await page.mouse.move(c.x, c.y);
            await page.mouse.down();
            await this.wait(ms);
            await page.mouse.up();
          }
          await landed();
        },
        /** A pinch on the view about its centre, spread (scale > 1) or drawn
         *  together (< 1), as the device makes it. On a touch device, two
         *  fingers — the program's onPinch* run. Otherwise a trackpad pinch,
         *  which the browser delivers as wheel events with ctrl held — the
         *  program's onWheel runs with `e.pinch` true, as under a Mac trackpad. */
        async pinch(path, scale, steps = 12) {
          const c = await reach(path);
          step(`pinch ${path} by ${scale}${touching() ? "" : " (trackpad)"}`);
          const s = await page.target().createCDPSession();
          if (!touching()) {
            // Chrome scales a page by exp(-deltaY / 100) per ctrl-wheel, so the
            // same total delta is what a trackpad sends for this scale
            const total = -100 * Math.log(scale);
            await page.mouse.move(c.x, c.y);
            for (let i = 0; i < steps; i++) {
              await s.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: c.x, y: c.y, deltaX: 0, deltaY: total / steps, modifiers: 2 });
              await new Promise((r) => setTimeout(r, 16));
            }
            await s.detach();
            return;
          }
          const d0 = 40, d1 = d0 * scale;
          const at = (d) => [{ x: c.x - d, y: c.y, id: 1 }, { x: c.x + d, y: c.y, id: 2 }];
          await s.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(d0) });
          for (let i = 1; i <= steps; i++) {
            await s.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(d0 + (d1 - d0) * i / steps) });
            await new Promise((r) => setTimeout(r, 16));
          }
          await s.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await s.detach();
        },
        /** Press at (x, y) inside the view, from its top-left in its own units —
         *  a part of a drawn control (a step of a scale, a day of a chart) that
         *  is not a view of its own. Reached as `click` reaches the view, at that
         *  point: one some other view covers there is said, not pressed.
         *  `{ modifiers: ["Shift"] }` holds keys down through it, and `{ button:
         *  "right" }` presses another button, as `click`'s do. */
        async clickAt(path, x, y, o = {}) {
          const odd = Object.keys(o).filter((k) => k !== "modifiers" && k !== "button");
          if (odd.length > 0) throw new VerifyAssertion(`drive.clickAt(…, { ${odd.join(", ")} }): not an option — modifiers, button`);
          const p = await reach(path, { x, y });
          const mods = (o.modifiers ?? []).map((m) => parseChord(m + "+x").mods[0]);
          step(`${mods.length ? mods.join("+") + "+" : ""}${o.button && o.button !== "left" ? o.button + "-" : ""}${touching() ? "tap" : "click"} ${path} at (${x}, ${y})`);
          for (const m of mods) await page.keyboard.down(m);
          if ((o.button ?? "left") === "left" || touching()) await press(p.x, p.y);
          else { await page.mouse.click(p.x, p.y, { button: o.button }); await landed(); }
          for (const m of [...mods].reverse()) await page.keyboard.up(m);
        },
        /** A double-click as a person makes one — what `onDoubleClick` answers —
         *  on the view, or at a point inside it: two presses 100 ms of the
         *  program's time apart, inside the platform's window for a pair. */
        async dblclick(path, x, y) {
          const p = await reach(path, x === undefined ? null : { x, y });
          step(`double-${touching() ? "tap" : "click"} ${path}${x === undefined ? "" : ` at (${x}, ${y})`}`);
          await pressSeries(p.x, p.y);
        },
        async drag(path, dx, dy = 0, steps = 10) {
          const c = await reach(path, null, { drag: true });
          step(`drag ${path} by (${dx}, ${dy})`);
          if (touching()) {
            // a finger's drag, a frame between moves: inside a scroller it is
            // the page's scroll unless the view claims it, as under a hand
            const t = await page.touchscreen.touchStart(c.x, c.y);
            for (let i = 1; i <= steps; i++) {
              await t.move(c.x + (dx * i) / steps, c.y + (dy * i) / steps);
              await new Promise((r) => setTimeout(r, 16));
            }
            await t.end();
            await landed();
            return;
          }
          await page.mouse.move(c.x, c.y);
          await page.mouse.down();
          await page.mouse.move(c.x + dx, c.y + dy, { steps });
          await page.mouse.up();
          await landed();
        },
        /** A drag a step at a time, to look at it mid-gesture: `press` puts the
         *  pointer down on the view (at `x, y` inside it, else its centre) and
         *  keeps it down; `moveBy` moves it while held, in steps a frame apart;
         *  `release` lets go. Between them a script reads, expects and takes
         *  pictures of the drag in progress — the ghost, the target lit. A
         *  finger under touch, a mouse otherwise, as `drag`. */
        async press(path, x, y) {
          if (held !== null) throw new VerifyAssertion(`press ${path}: the pointer is already down — release it first`);
          const c = await reach(path, x === undefined ? null : { x, y });
          step(`press ${path}${x === undefined ? "" : ` at (${x}, ${y})`}`);
          if (touching()) held = { at: c, finger: await page.touchscreen.touchStart(c.x, c.y) };
          else { await page.mouse.move(c.x, c.y); await page.mouse.down(); held = { at: c, finger: null }; }
          await frames(page);
        },
        async moveBy(dx, dy = 0, steps = 10) {
          if (held === null) throw new VerifyAssertion(`moveBy(${dx}, ${dy}): nothing is pressed — press a view first`);
          step(`move by (${dx}, ${dy})`);
          const from = held.at, to = { x: from.x + dx, y: from.y + dy };
          for (let i = 1; i <= steps; i++) {
            const p = { x: from.x + (dx * i) / steps, y: from.y + (dy * i) / steps };
            if (held.finger !== null) await held.finger.move(p.x, p.y); else await page.mouse.move(p.x, p.y);
            await new Promise((r) => setTimeout(r, 16));
          }
          held.at = to;
          await frames(page);
        },
        async release() {
          if (held === null) throw new VerifyAssertion("release: nothing is pressed");
          step("release");
          if (held.finger !== null) await held.finger.end(); else await page.mouse.up();
          held = null;
          await landed();
        },
        /** Turn the wheel over a view: `dy` (and `dx`) in pixels, as a trackpad
         *  or wheel would — the view under the pointer, or a scroller above it,
         *  takes it. */
        async wheel(path, dy, dx = 0) {
          const c = await reach(path);
          step(`wheel ${path} by ${dy} down${dx !== 0 ? `, ${dx} across` : ""}`);
          await page.mouse.move(c.x, c.y);
          // A native scroll lands after the wheel event, over frames of its own:
          // count the page's scroll events, and wait until three frames go by
          // with none (or a second and a half, for a scroll that never stops).
          await page.evaluate(() => {
            window.__declareScrolls = 0;
            if (window.__declareScrollCount === undefined) {
              window.__declareScrollCount = () => { window.__declareScrolls++; };
              addEventListener("scroll", window.__declareScrollCount, true);
            }
          });
          await page.mouse.wheel({ deltaX: dx, deltaY: dy });
          await page.evaluate(() => new Promise((done) => {
            const until = performance.now() + 1500;
            let seen = -1, still = 0;
            const frame = () => {
              const n = window.__declareScrolls;
              still = n === seen ? still + 1 : 0;
              seen = n;
              if (still >= 3 || performance.now() > until) done(); else requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          }));
          // …and until the user's scroll is over: the wheel's stream ends when it
          // goes quiet (real time), and a request made before that would wait
          await page.evaluate((p) => new Promise((done) => {
            const until = performance.now() + 1000;
            const live = () => { for (let n = window.__declare.find(p); n != null; n = n.parent) if (n.userScrolling === true) return true; return false; };
            const frame = () => { if (!live() || performance.now() > until) done(); else requestAnimationFrame(frame); };
            frame();
          }), path);
        },
        /** The requests the program has made so far: { method, url, path, body,
         *  status } each, in order (body parsed when it is JSON). */
        requests() { return requests.map(({ $req, ...q }) => q); },
        /** A key, or a chord written with "+": "Enter", "Shift+Tab", "Meta+Z". */
        async key(name) {
          step(`key ${name}`);
          const { mods, key: last } = parseChord(name);
          await pressChord(page, name);
          // Select-all is the platform's editing command, which a real keyboard
          // runs and a headless one does not: done here, in the focused text
          // field, as a person's ⌘A / Ctrl+A does before typing over a value.
          if (mods.length === 1 && /^(meta|control)$/i.test(mods[0]) && last.toLowerCase() === "a") {
            await page.evaluate(() => {
              const el = document.activeElement;
              if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select();
            });
          }
          await landed();
        },
        async type(text) { step(`type "${text}"`); await page.keyboard.type(text); await landed(); },
        /** Select everything in a text field (focusing it): what select-all does
         *  before typing over a value. */
        async selectAll(path) {
          const field = (p) => {
            const n = window.__declare.find(p);
            if (n == null) return "";
            if (typeof n.select !== "function") return `'${p}' is not a text field — it has no select()`;
            return null;
          };
          const r = await page.evaluate(field, path);
          // a path that names nothing is answered as click's is: what is there nearest it
          if (r === "") throw new VerifyAssertion(`selectAll: ${await noNode(path)}`);
          if (r !== null) throw new VerifyAssertion(`selectAll: ${r}`);
          // a press into the field, as a person gives it focus, then its whole text
          await this.click(path);
          step(`select all in ${path}`);
          await page.evaluate((p) => { window.__declare.find(p).select("all"); }, path);
          await landed();
        },
        async tab(n = 1) { for (let i = 0; i < n; i++) await this.key("Tab"); },
        /** Let `ms` of REAL time pass with the program running live — what
         *  runs on the world's clock (a service's own schedule, a socket's
         *  timed frames), or is measured over real frames. drive.wait never
         *  waits for real; this is the one that does. */
        async waitReal(ms) {
          // the program runs LIVE with the world for `ms`: real frames move its
          // motion, and its own time (timers, Date) keeps pace with them; then
          // it is held again. In slices of at most 10 s (and the budget), each
          // its own evaluate: a long wait is the driver's, and must never read
          // as an evaluate the program does not finish
          await page.evaluate((m) => {
            const now = performance.now();
            globalThis.__declareRealWait = { last: now, end: now + m };
            window.__declare.clock.auto();
          }, ms);
          while (await page.evaluate(async (slice) => {
            const T = globalThis.__declareTimers, w = globalThis.__declareRealWait;
            const until = Math.min(w.end, performance.now() + slice);
            while (performance.now() < until) {
              await T.nextFrame();
              const t = performance.now();
              T.advance(Math.min(t, w.end) - w.last);
              w.last = Math.min(t, w.end);
            }
            if (performance.now() < w.end) return true;
            T.advance(w.end - w.last);
            window.__declare.clock.manual();
            delete globalThis.__declareRealWait;
            return false;
          }, Math.min(10000, budgetMs)));
          await quiet(Math.max(ms, 1000));
        },
        /** Let `ms` of the app's time pass: its clock is driven through it a
         *  frame at a time — motion moves, later calls (`afterDelay`, a hold's
         *  timer) come due — so a route that waits 300 ms always sees exactly
         *  300 ms of the app's time, whatever the machine is doing, and none of
         *  it is waited out for real. What the browser still owes — a request
         *  the app made, the frame after — is waited for, as it lands. */
        async wait(ms) {
          await passTime(ms);
          await quiet(Math.max(ms, 1000));
        },
        /** Run in-flight motion to rest DETERMINISTICALLY (driven clock,
         *  in-page, frame-exact); the clock stays driven. */
        async settleMotion(maxMs = 5000) {
          step("settleMotion");
          // the program's motion runs to rest, and then the world has its say: a
          // native scroll still gliding, the visibility it reports a frame later, a
          // request's answer. Two quiet frames end it; anything they deliver that
          // starts motion is run to rest in turn.
          let ok = true;
          for (let round = 0; round < 5; round++) {
            const done = await page.evaluate((m) => window.__declare.clock.settleMotion(m), maxMs);
            if (!done) { ok = false; break; }
            const still = await page.evaluate(async () => {
              const T = globalThis.__declareTimers;
              const at = () => scrollY + [...document.querySelectorAll("[data-declare-scroll]")].reduce((n, e) => n + e.scrollTop + e.scrollLeft, 0);
              let seen = at(), quietFrames = 0;
              const until = performance.now() + 2000;
              while (quietFrames < 2 && performance.now() < until) {
                await T.nextFrame();
                const y = at();
                quietFrames = Math.abs(y - seen) < 0.5 ? quietFrames + 1 : 0;
                seen = y;
              }
              return !window.__declare.clock.settling;
            });
            if (inflight.size > 0) { await quiet(2000); continue; }
            if (still) break;
          }
          if (!ok) { const moving = await inFlight(page); throw new VerifyAssertion(`motion did not settle within ${maxMs} ms${moving !== "" ? ` (still in flight: ${moving})` : ""}`); }
          await atRest();
        },
        async settleData() { step("settleData"); await quiet(); await atRest(); },
        /** Run `fn` — the press that saves a file — and answer the file the
         *  program gave the person, as the browser saved it: `{ name, size,
         *  text }` (`text` read as UTF-8). Waits up to `timeout` ms of real time
         *  for the file; none is said, never taken for an empty one. */
        async download(fn, { timeout = 5000 } = {}) {
          const dir = runDir("download-");
          // Browser-level commands and events go over the connection's ROOT
          // session, which every connection has: no target is attached, so
          // nothing can race the other calls sharing this Chrome.
          const pageSession = await page.createCDPSession();
          const root = pageSession.connection();
          const handlers = [];
          const s = {
            send: (method, params) => root.send(method, params),
            on: (event, fn) => { root.on(event, fn); handlers.push([event, fn]); },
            detach: async () => { for (const [event, fn] of handlers) root.off(event, fn); await pageSession.detach(); },
          };
          try {
            const ctx = page.browserContext().id;
            await s.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dir, eventsEnabled: true, ...(ctx ? { browserContextId: ctx } : {}) });
            let name = null;
            const done = new Promise((res, rej) => {
              s.on("Browser.downloadWillBegin", (e) => { name = e.suggestedFilename; });
              s.on("Browser.downloadProgress", (e) => {
                if (e.state === "completed") res(e.guid);
                else if (e.state === "canceled") rej(new VerifyAssertion("drive.download: the browser cancelled the download"));
              });
            });
            await fn();
            let timer;
            const guid = await Promise.race([done, new Promise((_, rej) => { timer = setTimeout(() => rej(new VerifyAssertion(`drive.download: nothing was downloaded within ${timeout} ms of what the function did`)), timeout); })]).finally(() => clearTimeout(timer));
            const bytes = readFileSync(join(dir, guid));
            step(`downloaded "${name}" (${bytes.length} bytes)`);
            await landed();
            return { name, size: bytes.length, text: bytes.toString("utf8") };
          } finally {
            await s.send("Browser.setDownloadBehavior", { behavior: "default", ...(page.browserContext().id ? { browserContextId: page.browserContext().id } : {}) }).catch(() => {});
            await s.detach().catch(() => {});
            rmSync(dir, { recursive: true, force: true });
          }
        },
        /** Run `fn` — the press that opens a file dialog — and choose `files` in
         *  it, as a person picks them: each a path (from where declare-verify
         *  runs, or absolute) or `{ name, text }` made up in the script. */
        async chooseFiles(files, fn) {
          const list = Array.isArray(files) ? files : [files];
          const dir = runDir("choose-");
          try {
            const paths = list.map((f) => {
              if (typeof f === "string") return resolve(f);
              if (f == null || typeof f.name !== "string") throw new VerifyAssertion("drive.chooseFiles: each file is a path or { name, text }");
              const at = join(dir, f.name);
              writeFileSync(at, f.text ?? "");
              return at;
            });
            for (const at of paths) if (!existsSync(at)) throw new VerifyAssertion(`drive.chooseFiles: no file at ${at}`);
            const chooser = page.waitForFileChooser({ timeout: 5000 }).catch(() => null);
            await fn();
            const c = await chooser;
            if (c === null) throw new VerifyAssertion("drive.chooseFiles: no file dialog opened from what the function did");
            step(`choose ${list.map((f) => typeof f === "string" ? f : f.name).join(", ")}`);
            await c.accept(paths);
            await landed();
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        },
        /** Assign an attribute on a live node — the write twin of the asserts'
         *  find-based read. An assignment, so constraints fire exactly as a
         *  handler's write would; a { }-owned slot refuses exactly as it should. */
        async set(path, name, value) {
          step(`set ${path}.${name}`);
          await page.evaluate((p, a, v) => { window.__declare.find(p)[a] = v; }, path, name, value);
        },
        /** Call a method on a live node and return what it returns:
         *  `drive.call("app.plan", "movePages", ["p3"], 7)`. For a TEST PROGRAM —
         *  a part of the app on its own, with fixed data — where the method under
         *  test is the point. It goes around the controls, so against the whole
         *  app it proves nothing a person can do: there, press what they press. */
        async call(path, method, ...args) {
          step(`call ${path}.${method}()`);
          const r = await page.evaluate((p, m, a) => {
            const node = window.__declare.find(p);
            if (node == null) return { missing: true };
            if (typeof node[m] !== "function") return { noMethod: true, kind: node.constructor?.name ?? "node" };
            try {
              const v = node[m](...a);
              try { return { value: JSON.parse(JSON.stringify(v ?? null)) }; } catch { return { value: String(v) }; }
            } catch (e) { return { threw: String(e?.message ?? e) }; }
          }, path, method, args);
          if (r.missing) throw new VerifyAssertion(await noNode(path));
          if (r.noMethod) throw new VerifyAssertion(`${path} (a ${r.kind}) has no method '${method}'`);
          if (r.threw !== undefined) throw new VerifyAssertion(`${path}.${method}(${args.map((x) => JSON.stringify(x)).join(", ")}) threw: ${r.threw}`);
          return r.value;
        },
        /** A value, as `--read` gives it: `drive.read("app.list.height")` — the
         *  attribute after the last dot, on the view the rest names. A view comes
         *  back as its class's name; a path that names no view is said. */
        async read(path) {
          const r = await page.evaluate(READ_THROUGH, path);
          if (r.missing !== undefined) throw new VerifyAssertion(await noNode(r.missing));
          if (r.noMember !== undefined) throw new VerifyAssertion(r.noMember);
          return r.value;
        },
        page,
      };
      timing.wrap("drive", drive);

      const fail = (msg) => { throw new VerifyAssertion(msg); };
      /** drive.hold({ method, path }): every request that matches waits, unsent
       *  to the service, until the returned `release()` — `path` a prefix of the
       *  URL's path, or a RegExp over the whole URL; `method` any when left out. */
      async function holdRequests({ method, path: want }) {
        if (want === undefined) fail("drive.hold({ method, path }) needs a path: a prefix of the request's path, or a RegExp");
        const matches = (m, url) => {
          if (method !== undefined && String(method).toUpperCase() !== String(m).toUpperCase()) return false;
          if (want instanceof RegExp) return want.test(url);
          let at = url;
          try { at = new URL(url).pathname; } catch { /* as written */ }
          return at.startsWith(String(want));
        };
        const session = await page.target().createCDPSession();
        const paused = [];
        const hold = { matches, paused };
        holds.push(hold);
        session.on("Fetch.requestPaused", (ev) => {
          if (matches(ev.request.method, ev.request.url)) paused.push(ev.requestId);
          else session.send("Fetch.continueRequest", { requestId: ev.requestId }).catch(() => {});
        });
        await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
        step(`hold ${method ?? "any"} ${want}`);
        return {
          /** How many requests are being held now. */
          get count() { return paused.length; },
          /** Let the held requests go, and stop holding; the program then settles. */
          async release() {
            holds.splice(holds.indexOf(hold), 1);
            for (const id of paused.splice(0)) await session.send("Fetch.continueRequest", { requestId: id }).catch(() => {});
            await session.send("Fetch.disable").catch(() => {});
            await session.detach().catch(() => {});
            step(`release ${method ?? "any"} ${want}`);
            await drive.wait(0);
          },
        };
      }
      // An attribute written with a dot — expect.attr("app", "weekCount.shown") — when
// the part before the dot is a node: the path and the attribute split there.
const nodeAttrHint = async (path, name, v) => {
  if (v !== undefined || !name.includes(".")) return "";
  const head = name.slice(0, name.indexOf(".")), rest = name.slice(name.indexOf(".") + 1);
  const isNode = await page.evaluate((p) => { const n = window.__declare.find(p); return n != null && typeof n === "object" && "children" in n; }, `${path}.${head}`);
  return isNode ? ` — '${head}' is a node, not an attribute: the path is "${path}.${head}" and the attribute "${rest}"` : "";
};
const expect = {
        /** The program sent a request: `method` and a path (a string the
         *  request's path starts with, or a RegExp), optionally how many times
         *  (`count`) and what its body holds (`body`: the fields that must
         *  match). Fails naming the requests that were sent. */
        async request(method, path, { count, body } = {}) {
          await quiet();   // a request just made has reached the log, and come back
          const matches = requests.filter((q) => q.method === method.toUpperCase()
            && (path instanceof RegExp ? path.test(q.path) : q.path.startsWith(path))
            && (body === undefined || bodyHas(q.body, body)));
          if (count === undefined ? matches.length === 0 : matches.length !== count) {
            // what came closest first — the same call with another body, then the
            // same verb — and the rest as a count: a run's reads would bury it
            const M = method.toUpperCase();
            const atPath = (q) => (path instanceof RegExp ? path.test(q.path) : q.path.startsWith(path));
            const line = (q, withBody) => `${q.method} ${q.path}${q.status !== null ? ` → ${q.status}` : ""}${withBody && q.body != null ? ` with ${JSON.stringify(q.body).slice(0, 200)}` : ""}`;
            const near = requests.filter((q) => q.method === M && atPath(q));
            const sameVerb = requests.filter((q) => q.method === M && !atPath(q));
            const rest = requests.length - near.length - sameVerb.length;
            const parts = [];
            if (near.length > 0) parts.push(`${near.length} ${M} ${path}: ${near.slice(-5).map((q) => line(q, true)).join("; ")}`);
            if (sameVerb.length > 0) parts.push(`other ${M}s: ${sameVerb.slice(-5).map((q) => line(q, false)).join(", ")}${sameVerb.length > 5 ? ` (and ${sameVerb.length - 5} more)` : ""}`);
            if (rest > 0) parts.push(`and ${rest} other request${rest == 1 ? "" : "s"}`);
            fail(`expected ${count === undefined ? "a" : count} ${M} ${path}${body !== undefined ? ` with ${JSON.stringify(body)}` : ""} — sent: ${parts.join(" · ") || "none"}`);
          }
          step(`request ${method.toUpperCase()} ${path} ✓`);
        },
        /** A profile (drive.profile's answer) kept within a budget. Counts are the
         *  same on every machine, so they make the steadiest budgets: `runsPerTurn`
         *  (the most rule runs in one turn), `built` and `builtPerTurn` (views
         *  built), `reranForNothing` (how many rules may re-run for nothing: ran often
         *  and almost never changed anything; 0 for none). Times
         *  hold on the machine they were set on: `turnMs` (the costliest turn),
         *  `frameMs` (from Chrome's trace, at the 95th percentile: the time
         *  a frame took to reach the screen, and the time between new pictures
         *  while the page was drawing — a pause between the script's steps is
         *  not counted; the frames as the page saw them where there is no trace). `settled: true` asks that nothing still moves or
         *  waits. Fails naming each budget passed and what spent it. */
        budget(profile, limits) {
          const r = profile?.report ?? profile;
          if (r == null || !Array.isArray(r.costliest)) fail("expect.budget takes what drive.profile() answered");
          const over = [];
          const top = r.costliest[0];
          const turnName = (t) => t === undefined ? "" : ` — turn ${t.n}, ${t.origin[0] ?? "no user code"}`;
          if (limits.turnMs !== undefined && top !== undefined && top.ms + top.lead > limits.turnMs) over.push(`the costliest turn took ${(top.ms + top.lead).toFixed(1)} ms, over ${limits.turnMs}${turnName(top)}`);
          if (limits.runsPerTurn !== undefined && r.peak.runs > limits.runsPerTurn) over.push(`turn ${r.peak.runsTurn} (${r.peak.origin.runs}) ran ${r.peak.runs} rules, over ${limits.runsPerTurn}`);
          const built = r.built.reduce((n, b) => n + b.n, 0);
          if (limits.built !== undefined && built > limits.built) over.push(`${built} views built, over ${limits.built} (${r.built.slice(0, 3).map((b) => `${b.cls} ×${b.n}`).join(", ")})`);
          if (limits.builtPerTurn !== undefined && r.peak.built > limits.builtPerTurn) over.push(`turn ${r.peak.builtTurn} (${r.peak.origin.built}) built ${r.peak.built} views, over ${limits.builtPerTurn}`);
          if (limits.reranForNothing !== undefined && r.reranForNothing.length > limits.reranForNothing) over.push(`${r.reranForNothing.length} rule${r.reranForNothing.length === 1 ? "" : "s"} re-ran for nothing, over ${limits.reranForNothing}: ${r.reranForNothing.slice(0, 3).map((f) => `${f.label}${f.source ? ` (${f.source})` : ""} ${f.runs} runs, ${f.unchanged} changing nothing`).join("; ")}`);
          const shown = profile?.frames ?? null;
          if (limits.frameMs !== undefined && shown != null && shown.presented > 0) {
            if (shown.p95 > limits.frameMs) over.push(`a frame took ${shown.p95.toFixed(1)} ms to reach the screen at the 95th percentile, over ${limits.frameMs}`);
            if (shown.everyP95 > limits.frameMs) over.push(`a new picture reached the screen every ${shown.everyP95.toFixed(1)} ms at the 95th percentile, over ${limits.frameMs}`);
          } else if (limits.frameMs !== undefined && r.frames != null && r.frames.withWork > 0) {
            if (r.frames.p95 > limits.frameMs) over.push(`frames came every ${r.frames.p95.toFixed(1)} ms at the 95th percentile, over ${limits.frameMs} (Declare ${r.frames.slowest[0]?.declare.toFixed(1) ?? "?"} ms of the slowest)`);
          } else if (limits.frameMs !== undefined) over.push(`frameMs: no frame reached the screen while profiling, so there was nothing to hold to it — profile a step that changes what is shown`);
          if (limits.settled === true && (r.unsettled.motion.length > 0 || r.unsettled.waiting.length > 0)) over.push(`not settled: ${[...r.unsettled.motion, ...r.unsettled.waiting].slice(0, 4).join("; ")}`);
          if (over.length > 0) fail(`over budget: ${over.join(" · ")}`);
          step(`budget ${Object.keys(limits).join(", ")} ✓`);
        },
        async exists(path) { await node(path); },
        // SHOWN, not just its own slot: a view inside a hidden panel has
        // `visible` true and is not on screen, so the answer is the view's and
        // every ancestor's, with a size — and a failure names what hides it
        async visible(path) {
          const n = await node(path);
          if (n.shown && n.width > 0 && n.height > 0) return;
          const why = !n.visible ? "its own visible is false"
            : !n.shown ? `'${await hider(path)}' above it is hidden`
            : `it has no size (${Math.round(n.width)}×${Math.round(n.height)})`;
          fail(`expected '${path}' visible — it isn't: ${why}${await heldNote()}`);
        },
        async hidden(path) {
          // a path that names nothing is said, never a pass — unless the script
          // found a view there earlier: it is gone, which a person sees as hidden
          if (reached.has(path) && await page.evaluate((p) => window.__declare.inspect(p), path) === null) return;
          const n = await node(path);
          if (n.shown && n.width > 0 && n.height > 0) fail(`expected '${path}' hidden — it is shown (${Math.round(n.width)}×${Math.round(n.height)} at (${Math.round(n.rootX)}, ${Math.round(n.rootY)}))${await heldNote()}`);
        },
        async attr(path, name, expected) {
          // find(path)[attr] is the LIVE read — it answers for formula-defaulted
          // slots too, where explain()'s value can be absent (a formula has no
          // cell); explain stays the fallback for what find cannot reach.
          // a dotted name reads on through the value (`expect.attr("app.deck", "value.title", …)`),
          // as drive.read and `declare-look --read` do
          const v = await page.evaluate((p, a, through) => {
            if (a.includes(".")) { const r = eval("(" + through + ")")(p + "." + a); return r.value; }
            const n = window.__declare.find(p);
            return n != null && a in n ? n[a] : window.__declare.explain(p, a)?.value;
          }, path, name, READ_THROUGH.toString());
          // STRUCTURAL equality: these values crossed the page boundary as
          // JSON, so identity is the wrong comparator — it failed every array
          // while printing two identical-looking values at the reader.
          const same = v === expected || JSON.stringify(v) === JSON.stringify(expected);
          if (!same) {
            fail(`expected ${path}.${name} = ${JSON.stringify(expected)}, got ${JSON.stringify(v)}${await nodeAttrHint(path, name, v)}`);
          }
        },
        async approx(path, name, expected, tol = 1) {
          const v = await page.evaluate((p, a) => {
            const n = window.__declare.find(p);
            return n != null && a in n ? n[a] : window.__declare.explain(p, a)?.value;
          }, path, name);
          if (typeof v !== "number" || Math.abs(v - expected) > tol) fail(`expected ${path}.${name} ≈ ${expected} (±${tol}), got ${JSON.stringify(v)}${await nodeAttrHint(path, name, v)}`);
        },
        /** Structural equality on any two values the script already holds —
         *  for reads made through page.evaluate, where identity never holds. */
        equal(actual, expected, label = "values") {
          if (actual !== expected && JSON.stringify(actual) !== JSON.stringify(expected)) {
            fail(`expected ${label} to be ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
          }
        },
        /** The text the view shows — its own, or, for a row or a card, all its
         *  visible descendants' together, in tree order. */
        async text(path, contains) {
          await node(path);
          const said = await page.evaluate((p) => {
            const words = [];
            const walk = (v) => {
              if (v == null || (v.visible === false && v.exiting !== true)) return;
              if (typeof v.text === "string" && v.text !== "") words.push(v.text);
              for (const c of v.children ?? []) walk(c);
            };
            walk(window.__declare.find(p));
            // rich text (HTMLText, RichText) holds its words in runs, not `text`:
            // what the semantic tree gives a screen reader says them
            const said = [];
            const sem = (n) => { if (n == null) return; if (n.name) said.push(n.name); if (n.value?.text) said.push(n.value.text); (n.children ?? []).forEach(sem); };
            try { sem(window.__declare.semantics(p, true)); } catch { /* no semantic tree for this node */ }
            // …only what the words above did not already say: a button's name
            // is its label, and a row's would otherwise come out twice
            const base = words.join(" ");
            return [base, ...said.filter((n) => !base.includes(n))].filter((x) => x !== "").join(" ");
          }, path);
          // compared as a person reads it: a no-break space is a space, and a run
          // of spaces one (Cadence run 32 lost a minute to "1h\u00a024m" against
          // "1h 24m", the two printed alike)
          const read = (x) => x.replace(/\s+/g, " ").trim();
          if (!read(said).includes(read(contains))) {
            fail(`expected '${path}' text to contain "${contains}", got "${said}"${invisibleDifference(read(said), read(contains))}`);
          }
        },
        /** Something the program said through `Accessibility.announce` (since the
         *  page loaded; the latest 20) contains `contains`. */
        async announced(contains) {
          const said = await page.evaluate(() => window.__declare.announced?.() ?? null);
          if (said === null) fail("expect.announced: this runtime does not report what it announced");
          if (!said.some((a) => a.text.includes(contains))) {
            fail(`expected an announcement containing "${contains}" — announced: ${said.length === 0 ? "nothing" : said.map((a) => JSON.stringify(a.text)).join(", ")}`);
          }
        },
        async count(path, kind, expected) {
          const n = await node(path);
          let c = 0;
          const walk = (x) => { if (x.kind === kind) c++; x.children.forEach(walk); };
          walk(n);
          if (c !== expected) fail(`expected ${expected} ${kind} under '${path}', found ${c}`);
        },
        async explain(path, name) {
          return page.evaluate((p, a) => window.__declare.explain(p, a), path, name);
        },
        /** The wake trace: start recording, then read what each settle since
         *  changed and what opened it — as data, or as lines. */
        async traceStart(n = 64) { step("trace start"); await page.evaluate((k) => window.__declare.trace.start(k), n); },
        async trace() { return page.evaluate(() => window.__declare.trace.read()); },
        async traceText() { return page.evaluate(() => window.__declare.trace.text()); },
        fail,
      };

      // A PASS THAT JUDGED NOTHING. A script whose every step ran and that never
      // asked what came of it passes R5 only in that nothing threw: count the
      // asks that judge (not explain, the trace, or fail itself), so the
      // verdict can say a pass asserted nothing.
      let asserted = 0;
      for (const k of ["request", "exists", "visible", "hidden", "attr", "approx", "equal", "text", "announced", "count"]) {
        const judge = expect[k];
        expect[k] = (...a) => { asserted++; return judge(...a); };
      }

      /** Run `work` (a script, a route) with the page watched: if the program
       *  stops answering, the run fails at once, naming the step it was on and
       *  the program's lines it was running. */
      const watched = (work) => watch.during(() => log.length > 0 ? `during ${log[log.length - 1]}` : "the script", work);
      // the script's page: Playwright's locators on it (getByRole, getByLabel, …),
      // pressing through the driver's own input and settling as its verbs do
      const located = withLocators(page, {
        act: async (x, y, o = {}) => {
          step(`${o.button && o.button !== "left" ? o.button + "-" : ""}press at (${Math.round(x)}, ${Math.round(y)})`);
          if (touching() || (o.button ?? "left") === "left") await press(x, y);
          else { await page.mouse.click(x, y, { button: o.button }); await landed(); }
        },
        series: async (x, y, o = {}) => {
          step(`${o.button && o.button !== "left" ? o.button + "-" : ""}${o.count === 2 ? "double-" : o.count + "×"}press at (${Math.round(x)}, ${Math.round(y)})`);
          await pressSeries(x, y, o);
        },
        settle: async () => { await landed(); await frames(page); },
        advance: (ms) => page.evaluate((ms) => globalThis.__declareTimers?.advance?.(ms), ms).catch(() => {}),
        step,
        fail,
        judged: () => { asserted++; },
      });
      const scriptPage = located.page;
      // one page by either name: drive.page is the script's page, locators and all
      drive.page = scriptPage;
      // `expect` is both: Playwright's expect(locator / page / value), and the
      // driver's own asks by program path (expect.text, expect.attr, expect.request, …)
      const scriptExpect = Object.assign((target) => located.expect(target), expect);
      return { page, scriptPage, drive, expect: scriptExpect, node, log, pageErrors, thrown, quiet, watched, checks, checkHere, asserted: () => asserted, warned, opened, waited, endFrames };
    };

    return await fn({ openApp });
  } finally {
    await timing.time("end: the browser context released", () => release());
    server.close();
  }
}

// ── rung 5: behavior ────────────────────────────────────────────────────────

// ── rung 4 in a browser: the boot, with real layout and real text ──────────
// The program booted in the Chrome kept running (chrome.mjs), at each window
// asked, and asked rung 4's questions through the page bridge
// (runtime/src/boot-check.ts) — the same questions the headless boot asks, now
// with text measured for real. A boot that does not settle within its budget is
// caught by the watch every page has (below), and the lines it was running quoted.

export async function runBootInBrowser({ compiled, appDir, windows, queries = null, classes = [], budgetMs = 15000 }) {
  return withHost({ compiled, appDir }, async ({ openApp }) => {
    const out = [];
    let first = true;
    for (const w of windows) {
      const record = { ok: false, nodes: 0, ms: 0, errors: [], notes: [], layout: [], unbuilt: [], neverBuilt: [], answers: [], samples: [] };
      const contained = [];
      const t0 = Date.now();
      let app;
      try {
        app = await openApp({ width: w.size[0], height: w.size[1], touch: w.touch, budgetMs, onPage: (p) => {
          // (a message that also hands over the error object already says what it was)
          p.on("console", (m) => { const t = m.text().replace(/(?: JSHandle@\w+)+$/, ""); if (m.type() === "error" && t.startsWith("[Declare] ")) contained.push(t.slice("[Declare] ".length)); });
        } });
      } catch (e) {
        record.errors.push(...(e?.lines ?? [`boot: ${String(e?.message ?? e).split("\n")[0]}`]));
        out.push(record);
        if (e?.lines !== undefined) break;   // a program that runs away does so at every size
        continue;
      }
      record.ms = Date.now() - t0;
      try {
        const r = await app.watched(() => app.page.evaluate((o) => window.__declare.bootCheck(o), { touch: w.touch, realText: true, classes, feed: true, queries: first ? queries : null, authorText: authorTextOf(compiled?.program, appDir) }));
        Object.assign(record, r);
        for (const f of r.faults ?? []) record.errors.push(`boot: ${f}`);
      } catch (e) {
        record.errors.push(...(e?.lines ?? [`boot: ${String(e?.message ?? e).split("\n")[0]}`]));
      }
      for (const e of app.pageErrors) record.errors.push(`boot: ${e}`);
      for (const c of new Set(contained)) record.errors.push(`boot: ${c}`);
      record.ok = record.errors.length === 0;
      await app.page.close().catch(() => {});
      out.push(record);
      first = false;
    }
    return out;
  });
}

/** Why two texts that print alike still differ: the first character either
 *  holds that a reader cannot see — a zero-width or format character, or an
 *  accent composed differently — named by its code point and its index. Empty
 *  when they differ visibly. */
const INVISIBLE_NAMES = { "200B": "zero-width space", "200C": "zero-width non-joiner", "200D": "zero-width joiner", "2060": "word joiner", FEFF: "zero-width no-break space", "00AD": "soft hyphen" };
function invisibleDifference(got, want) {
  const plain = (x) => x.normalize("NFC").replace(/\p{Cf}/gu, "");
  if (!plain(got).includes(plain(want))) return "";
  const odd = (x, whose) => {
    let i = 0;
    for (const ch of x) {
      const decomposed = /\p{M}/u.test(ch) && i > 0 && (x[i - 1] + ch).normalize("NFC").length === 1;
      if (/\p{Cf}/u.test(ch) || decomposed) {
        const cp = ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
        const name = INVISIBLE_NAMES[cp] ?? (decomposed ? "a combining mark, an accent written apart from its letter" : "a format character");
        return `${whose} holds U+${cp} (${name}) at index ${i}`;
      }
      i += ch.length;
    }
    return null;
  };
  const which = odd(got, "the view's text") ?? odd(want, "yours");
  return which === null ? "" : ` — they differ where nothing shows: ${which}`;
}

// ── a page that stops answering ─────────────────────────────────────────────
// Every page a rung opens is watched the same way, from before the program's
// first line to its close. The watch asks the page a trivial question every
// moment; a page that leaves it unanswered for the budget is running something
// that does not return. It is paused there — through a debugger enabled before
// the program ran, since a page already caught in a loop cannot be given one —
// the program's own lines on its stack are quoted, and the page is closed from
// the browser's side, so the run fails at once with the line rather than at
// some timeout with none.

/** The program's own frames in a page error's stack: compiled bodies carry
 *  their owner, member and place (runtime expr.ts bodyLabel), so the error is
 *  said as " — in PayForm.showProblems (the library's), from Venue.leave
 *  (venue.declare:212)", rather than as minified frames. The shipped library
 *  carries no places, so its bodies are named by class and method alone. */
function programFrames(stack) {
  const seen = [];
  // a body of the program's is `declare/Class.method@file:line:col:…`; one the
  // library wrote, inherited or called, is `declare/Class.method:line:col` —
  // named by its class and method, its line being the library's own
  for (const m of String(stack ?? "").matchAll(/declare\/([A-Za-z0-9_$.]+)(?:@([^\s)]+?):(\d+):\d+:\d+|:\d+:\d+)/g)) {
    const at = m[2] === undefined ? `${m[1]} (the library's)` : `${m[1]} (${m[2] === "main" ? `line ${m[3]}` : `${m[2]}:${m[3]}`})`;
    if (!seen.includes(at)) seen.push(at);
    if (seen.length === 2) break;
  }
  return seen.length === 0 ? "" : ` — in ${seen[0]}${seen.length > 1 ? `, from ${seen[1]}` : ""}`;
}

/** Race `p` against `ms`; `TIMED_OUT` when the time ran out first. Its timer is
 *  cleared either way, so a watch ended early holds nothing open. */
const TIMED_OUT = Symbol("timed out");
function within(p, ms) {
  let timer;
  return Promise.race([p, new Promise((r) => { timer = setTimeout(() => r(TIMED_OUT), ms); })]).finally(() => clearTimeout(timer));
}

/** A console message's text with its error arguments spelled out (the
 *  browser's own text for `console.error("…", e)` names the error only as a
 *  handle). */
async function consoleText(m) {
  const parts = await Promise.all(m.args().map((h) => h.evaluate((v) => (v instanceof Error ? v.stack ?? v.message : String(v))).catch(() => null)));
  return parts.length > 0 && parts.every((p) => p !== null) ? parts.join(" ") : m.text();
}

/** The lines that say why a boot never came up: what the boot logged as it
 *  failed — its header and the error's own first line, without the runtime's
 *  frames — or, failing that, the page's uncaught errors. Empty when the page
 *  said nothing. */
function bootFailure(said, pageErrors) {
  const lines = [];
  for (const s of said) {
    const rest = s.replace(/^\[Declare\] boot failed\s*(?:—[^:\n]*)?:?\s*/, "").split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("at "));
    lines.push(`boot: the program compiled but did not come up — ${(rest[0] ?? "no reason given").replace(/^Error: /, "")}`);
  }
  if (lines.length === 0) for (const e of pageErrors) lines.push(`boot: the program did not come up — ${e}`);
  return [...new Set(lines)];
}

/** The first line of a stack outside this harness and its libraries — the script
 *  line that asked (`checks/flow.mjs:42`) — or null when the harness asked itself. */
function scriptLine(stack) {
  for (const l of String(stack ?? "").split("\n").slice(1)) {
    const m = /(?:file:\/\/)?([^\s()]+\.m?js):(\d+):\d+/.exec(l);
    if (m === null) continue;
    const file = m[1];
    if (/verify-behave\.mjs$|node_modules|node:/.test(file) || file.startsWith("node:")) continue;
    return `${file.split("/").slice(-2).join("/")}:${m[2]}`;
  }
  return null;
}

function watchPage(page, budgetMs) {
  let pausing = false;
  const session = page.target().createCDPSession().then(async (s) => {
    // a `debugger` statement in the program is not a pause the watch asked for
    s.on("Debugger.paused", () => { if (!pausing) s.send("Debugger.resume").catch(() => {}); });
    await s.send("Debugger.enable");
    return s;
  }).catch(() => null);
  const secs = Math.round(budgetMs / 1000);

  // EVERY EVALUATE, NAMED. A page can go on answering while an evaluate waits on
  // something that never comes — a promise nothing resolves (a database open
  // blocked by an older version, a request with no answer, an event that never
  // fires). The silence watch below cannot see that: the page answers. So each
  // evaluate is recorded with what it evaluates and the script line that asked,
  // and one still waiting past twice the budget ends the run naming both, where
  // the protocol's own timeout, minutes later, named only the last step logged.
  const pending = new Set();
  const stuckMs = budgetMs * 2;
  for (const m of ["evaluate", "evaluateHandle"]) {
    const orig = page[m].bind(page);
    page[m] = (fn, ...args) => {
      const rec = { code: (typeof fn === "string" ? fn : String(fn)).replace(/\s+/g, " ").slice(0, 120), at: scriptLine(new Error().stack), since: Date.now() };
      pending.add(rec);
      const p = orig(fn, ...args);
      p.then(() => pending.delete(rec), () => pending.delete(rec));
      return p;
    };
  }
  /** Resolves with the evaluate that has waited too long; never, while none has. */
  const stuck = async (stop) => {
    while (!stop.done && !page.isClosed()) {
      for (const r of pending) if (Date.now() - r.since > stuckMs) return r;
      await new Promise((res) => setTimeout(res, 250));
    }
    return new Promise(() => {});
  };

  /** Resolves once the page has gone the budget without answering; never, while
   *  it answers or after `stop.done`. */
  const silence = async (stop) => {
    const s = await session;
    while (s !== null && !stop.done && !page.isClosed()) {
      const asked = Date.now();
      const answer = s.send("Runtime.evaluate", { expression: "0" }).then(() => true, () => true);
      if (await within(answer, budgetMs) === TIMED_OUT) { if (!stop.done && !page.isClosed()) return; break; }
      await new Promise((r) => setTimeout(r, Math.max(0, 200 - (Date.now() - asked))));
    }
    return new Promise(() => {});
  };

  return {
    /** `work` with the page watched; if the program stops answering, throws a
     *  VerifyAssertion whose `lines` say so, `what` it was doing (or a function
     *  that says, asked then), and where. */
    async during(what, work) {
      const stop = { done: false };
      const SILENT = Symbol("silent");
      const r = await Promise.race([
        Promise.resolve().then(work).then((v) => ({ v }), (e) => ({ e })),
        silence(stop).then(() => SILENT),
        stuck(stop).then((rec) => ({ stuck: rec })),
      ]);
      stop.done = true;
      if (r !== SILENT && "stuck" in r) {
        if (typeof what === "function") what = what();
        const rec = r.stuck;
        const lines = [`${rec.at ?? what}: an evaluate in the page has not finished in ${Math.round(stuckMs / 1000)} s, though the page answers — it is waiting on something that never comes (a promise nothing resolves: a request with no answer, a database open that is blocked, an event that never fires)`,
          `  evaluating: ${rec.code}`, ...(rec.at !== null ? [`  the step before it: ${typeof what === "string" ? what.replace(/^during /, "") : "?"}`] : [])];
        await within(page.close().catch(() => {}), 2000);
        throw Object.assign(new VerifyAssertion(lines.join("\n")), { lines });
      }
      if (r !== SILENT) { if ("e" in r) throw r.e; return r.v; }
      if (typeof what === "function") what = what();   // the step it had reached
      const boot = what === "boot";
      const head = boot
        ? `boot: did not settle within ${secs} s — something the boot ran does not finish (a loop whose exit never comes, most often)`
        : `${what}: the program stopped answering for ${secs} s — something it ran does not finish (a loop whose exit never comes, most often)`;
      const quoted = await pausedLines(await session, () => { pausing = true; });
      const lines = [head, ...quoted.map((q) => (boot ? "boot: " : "  ") + q)];
      // left paused (so it answers), and closed from the browser's side
      await within(page.close().catch(() => {}), 2000);
      throw Object.assign(new VerifyAssertion(lines.join("\n")), { lines });
    },
  };
}

/** Pause a page whose program is running away, and quote the program's own
 *  lines on its stack (a body compiled from source has no file: its text is
 *  the clearer name). */
async function pausedLines(s, asking) {
  if (s === null) return [];
  const quoted = [];
  try {
    asking();
    const frames = await within(new Promise((resolve) => { s.once("Debugger.paused", (e) => resolve(e.callFrames)); s.send("Debugger.pause").catch(() => resolve([])); }), 3000);
    for (const f of frames === TIMED_OUT ? [] : frames) {
      if (quoted.length >= 4) break;
      const src = (await s.send("Debugger.getScriptSource", { scriptId: f.location.scriptId })).scriptSource ?? "";
      if (!src.startsWith("(function anonymous(") && !src.startsWith("(async function anonymous(")) continue;
      // a body's first line carries the shared preamble: quote around where it was
      // …past the preamble that unpacks the program's names, which is not its code
      const whole = src.split("\n")[f.location.lineNumber] ?? "";
      const pre = whole.lastIndexOf("} = $d;", f.location.columnNumber ?? 0);
      const full = pre >= 0 ? whole.slice(pre + "} = $d;".length).trimStart() : whole;
      const col = Math.max(0, (f.location.columnNumber ?? 0) - (whole.length - full.length));
      const ret = full.lastIndexOf("return (", col);
      const from = ret >= 0 && col - ret < 70 ? ret : Math.max(0, col - 40);
      let line = full.length <= 110 ? full.trim() : full.slice(from, from + 110).trim();
      line = line.replace(/this\.\$root\./g, "app.").replace(/^"use strict";\s*/, "");
      if (full.length > 110 && from > 0 && ret < 0) line = "…" + line;
      if (full.length > 110 && from + 110 < full.length) line = line + "…";
      if (line !== "" && !quoted.includes(line)) quoted.push(line);
    }
  } catch { /* no stack to report: the budget message stands alone */ }
  if (quoted.length === 0) return [];
  return [`it was running  ${quoted[0]}`, ...quoted.slice(1).map((q) => `  called from  ${q}`)];
}

/** Two frames: what the page applies after a change has been applied, and
 *  presented — and the browser's reports of what shows (IntersectionObserver,
 *  which the renderer's visibility and raster density follow) delivered and
 *  answered. Those come in a task of their own after a frame, so a frame count
 *  alone can beat them; one observer's first report arrives in the same task
 *  as every other observer's. */
function frames(page) {
  return page.evaluate(() => new Promise((r) => {
    const io = new IntersectionObserver(() => {
      io.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => r()));
    });
    io.observe(document.documentElement);
  }));
}

/** Load an assert or states script. A script that does not parse is said
 *  with its place — Node's import gives a SyntaxError with no line ("missing )
 *  after argument list"), so the file is checked again to find it. */
async function importScript(path) {
  try {
    return await import(pathToFileURL(resolve(path)).href);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    const r = spawnSync(process.execPath, ["--check", resolve(path)], { encoding: "utf8" });
    // Node names the file by its real path (/private/var/… for /var/…): the
    // place is the line that ends in the file's name and a line number
    const said = (r.stderr ?? "").split("\n");
    const base = path.split(/[\\/]/).pop().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const at = said.findIndex((l) => new RegExp(`${base}:\\d+$`).test(l));
    const place = at >= 0 ? `${path}:${said[at].match(/:(\d+)$/)[1]}` : path;
    const code = at >= 0 ? said.slice(at + 1, at + 3).filter((l) => l.trim() !== "") : [];
    throw new VerifyAssertion([`${place} — the script does not parse: ${e.message}`, ...code.map((l) => `  ${l}`)].join("\n"));
  }
}

export async function runBehavior({ compiled, appDir, assertPath, fixturesDir = null, backendClass = "DomBackend", built = null, budgetMs = 15000, url = null, classes = null, skip = [] }) {
  // the writes the script sent to a live service (no fixtures answered them):
  // what they made stays there — a failed run's half-finished story included —
  // so a run reports them
  const writesOf = (app) => fixturesDir !== null ? [] : app.drive.requests()
    .filter((q) => q.method !== "GET" && q.method !== "HEAD" && q.intercepted === undefined).map((q) => `${q.method} ${q.path}`);
  // writes the script intercepted: in the page's requests, never at the service
  const interceptedOf = (app) => app.drive.requests()
    .filter((q) => q.method !== "GET" && q.method !== "HEAD" && q.intercepted !== undefined).map((q) => `${q.method} ${q.path} (${q.intercepted})`);
  // the services this run talked to, and those it wrote to, by origin — what a
  // later run that fails is told it may be meeting (verify.mjs)
  const originsOf = (app, writing) => fixturesDir !== null ? [] : [...new Set(app.drive.requests()
    .filter((q) => q.intercepted === undefined && (!writing || (q.method !== "GET" && q.method !== "HEAD")))
    .map((q) => { try { return new URL(q.url).origin; } catch { return null; } }).filter((o) => o !== null))];
  return withHost({ compiled, appDir, fixturesDir, backendClass, built, scrollbars: true, url }, async ({ openApp }) => {
    const failures = [];
    // a script may name the device it runs on — `export const device = { width,
    // height, touch }` — so the app loads once, on it, rather than twice. With
    // none, the laptop window rung 4 boots in (1280×800), as verify.md says.
    const mod = await importScript(assertPath);
    if (typeof mod.default !== "function") throw new VerifyAssertion(`${assertPath} has no default export function`);
    let app;
    try {
      app = await timing.time("open: the app loaded and arrived, in all", () => openApp({ width: 1280, height: 800, ...(mod.device ?? {}), budgetMs, check: classes === null ? null : { classes, skip, authorText: authorTextOf(compiled?.program, appDir) }, fromStart: mod.fromStart === true }));
    } catch (e) {
      if (e?.lines === undefined) throw e;
      return { ok: false, failures: e.lines, log: [] };
    }
    try {
      await timing.time("script: the assert script, in all", () => app.watched(() => mod.default({ drive: app.drive, expect: app.expect, page: app.scriptPage })));
    } catch (e) {
      if (e?.lines !== undefined) { failures.push(...e.lines); await app.endFrames(); return { ok: false, failures, log: app.log, writes: writesOf(app), intercepted: interceptedOf(app), talked: originsOf(app, false), wrote: originsOf(app, true), warned: app.warned, opened: app.opened, waited: app.waited }; }
      const where = app.log.length > 0 ? ` (after: ${app.log.slice(-3).join(" → ")})` : "";
      // For an unexpected error, the first stack frame is the difference
      // between "my assert threw here" and an anonymous page error a reader
      // cannot distinguish from a runtime crash.
      const frame = e instanceof VerifyAssertion ? "" :
        (String(e?.stack ?? "").split("\n").find((l) => l.includes(".mjs")) ?? "").trim();
      // A press that followed a link leaves the program: every step after it
      // fails inside the driver, which is not what a reader should be told.
      const left = !(e instanceof VerifyAssertion) && await app.page.evaluate(() => window.__declare === undefined).catch(() => false);
      if (left) failures.push(`the page left the program — it is now at ${app.page.url()}${where}: a press followed a link, or the program navigated away, and a flow ends where it leaves the program`);
      else failures.push(`${e instanceof VerifyAssertion ? "" : "unexpected error: "}${e?.message ?? e}${where}${frame ? `\n      at ${frame}` : ""}`);
    }
    // a profile the script started and never read (it failed first) stops recording
    await app.endFrames();
    if (failures.length === 0) {
      await timing.time("end: the network quiet after the script", () => app.quiet(2000));
      await timing.time("end: layout questions at the end of the script", () => app.checkHere("at the end of the script"));
    }
    // THE PAGE CLOSED AS A PERSON CLOSES A TAB, at once: it is told it is leaving
    // (beforeunload, pagehide, hidden), a "Leave site?" it asks is answered by
    // leaving, and what it sends on the way out is sent. Work the program had
    // only scheduled for later is lost, as it would be: a program saves on leave
    app.page.on("dialog", (d) => { d.accept().catch(() => {}); });
    const closed = new Promise((r) => app.page.once("close", r));
    // At most two seconds, the close included: close() with beforeunload resolves
    // only once the page is gone, and a page busy leaving (a large tree torn
    // down, a clip still streaming) took ten (Murmur run 15) with nothing to show
    await timing.time("end: the page closed", async () => {
      const closing = app.page.close({ runBeforeUnload: true }).catch(() => {});
      await Promise.race([Promise.all([closing, closed]), new Promise((r) => setTimeout(r, 2000))]);
    });
    for (const e of app.pageErrors) failures.push(`page error: ${e}`);
    for (const e of new Set(app.thrown)) failures.push(`error: ${e}`);
    for (const c of app.checks ?? []) for (const f of c.faults ?? []) failures.push(`${f} (${c.where})`);
    // what the program asked for and did not get — a data file not found, a service
    // that refused — said beside the verdict: a run otherwise passes with its data empty
    const refused = [...new Set(app.drive.requests().filter((q) => q.intercepted === undefined && typeof q.status === "number" && q.status >= 400).map((q) => `${q.method} ${q.path} answered ${q.status}`))];
    return { ok: failures.length === 0, failures, log: app.log, writes: writesOf(app), intercepted: interceptedOf(app), talked: originsOf(app, false), wrote: originsOf(app, true), checks: app.checks, asserted: app.asserted(), warned: app.warned, opened: app.opened, waited: app.waited, refused };
  });
}

// ── rung 6: named visual states vs blessed baselines ───────────────────────

/** Screenshot the APP's box (the tree's own extent, not the viewport), at the
 *  page's scroll: a route that scrolls the page captures what it scrolled to.
 *
 *  PRESENTED, not just settled. The model can be at rest while the COMPOSITOR
 *  still owes a frame: a `backdrop` (frost) samples what lies beneath and is
 *  re-rastered on the GPU, so a capture taken the instant the model quiesces
 *  can catch the blur one frame stale. Measured as exactly that — the sampler's
 *  frosted `appearance-menu-dark` differing by max Δ 10 over ~0.2% of the image,
 *  perhaps one run in four, and only ever under load. Two frames are the
 *  standard guarantee (the first schedules, the second runs after that frame is
 *  presented), so the pixels being read are the pixels a user would see. */
async function shootApp(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  const app = await page.evaluate(() => {
    const a = window.__declare.inspect();
    return { width: a.width, height: a.height, top: window.scrollY };
  });
  // A capture wider than the window resizes the page for the shot, and the pointer leaves it:
  // every hover is gone from the picture. Within the window, it is taken as the person sees it.
  const vp = page.viewport();
  const fits = vp !== null && app.width <= vp.width && app.height <= vp.height;
  return page.screenshot({
    clip: { x: 0, y: app.top, width: Math.max(1, Math.ceil(app.width)), height: Math.max(1, Math.ceil(app.height)) },
    encoding: "base64",
    captureBeyondViewport: !fits,
  });
}

/** A LONG DOCUMENT, captured as a sequence of settled viewport frames instead of
 *  one very tall image.
 *
 *  A document app's extent is its content, which can be many screens; shooting it
 *  whole makes an image nobody can look at, and any single shifted pixel fails the
 *  whole page without saying where. A frame sequence is bounded, and a failure
 *  names the frame — which is the part of the document to go and look at.
 *
 *  Each frame is SETTLED before it is shot, not merely scrolled to: the scroll is
 *  requested through the app's own page scroller, the model is allowed to quiesce
 *  (a virtualized flow builds rows on arrival, prose re-measures), and then the
 *  two-frame present guarantee applies as it does for a whole-app shot. The last
 *  frame is clamped to the document's end, so a document that is not a whole
 *  multiple of the viewport does not get a band of background in its baseline. */
async function shootFrames(page, viewportH) {
  // The document's length is the app's CONTENT extent, not its box. An app that
  // scrolls its own page is exactly viewport-high by construction — reading
  // `height` there gave one frame for a document of any length, which is the
  // whole case this exists for.
  // The document's length is what SCROLLS, not the app's box. An app that scrolls
  // its own page is exactly viewport-high by construction, so reading the box gave
  // one frame for a document of any length — the whole case this exists for. The
  // page's scroll extent is the honest measure, and it is what the scroll below
  // actually moves through; the app's own box is the floor for an app that does
  // not scroll at all.
  const extent = await page.evaluate(() => {
    const a = window.__declare.inspect();
    const doc = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
    return { w: a.width, h: Math.max(a.height ?? 0, doc) };
  });
  const total = Math.max(1, Math.ceil(extent.h));
  const step = Math.max(1, Math.floor(viewportH));
  const tops = [];
  for (let y = 0; y < total; y += step) tops.push(Math.min(y, Math.max(0, total - step)));
  const shots = [];
  for (const top of [...new Set(tops)]) {
    await page.evaluate((y) => { window.scrollTo(0, y); }, top);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    shots.push({
      top,
      data: await page.screenshot({
        clip: { x: 0, y: top, width: Math.max(1, Math.ceil(extent.w)), height: Math.min(step, total - top) },
        encoding: "base64",
        captureBeyondViewport: false,   // a frame of the window: keep the hover the person would see
      }),
    });
  }
  await page.evaluate(() => { window.scrollTo(0, 0); });
  return shots;
}

/** In-page strict pixel diff (per-channel tolerance): the browser's own PNG
 *  decode — the perceptual suite's technique. Returns { over, max, total }.
 *
 *  `mask` excludes rectangles from the comparison — for regions that measure
 *  the MACHINE rather than the design. The tracker's `loadMs`/`adoptMs` readouts
 *  are the case in point: they render `performance.now()` deltas, so they differ
 *  every run by construction, and no amount of settling or clock-pinning makes
 *  them stable (the animation clock IS performance.now, so freezing it would
 *  stop motion instead). Masking states the truth — this rectangle is not part
 *  of the visual contract — rather than loosening the tolerance everywhere and
 *  going blind to the 1px shifts a chrome change actually produces. */
async function diffPng(page, aBase64, bBase64, tolerance = 4, mask = []) {
  return page.evaluate(async (a, b, tol, boxes) => {
    const load = async (b64) => {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return { d: ctx.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height };
    };
    const A = await load(a), B = await load(b);
    if (A.w !== B.w || A.h !== B.h) return { over: -1, max: 0, total: 0, note: `size ${A.w}x${A.h} vs ${B.w}x${B.h}` };
    const masked = new Uint8Array(A.w * A.h);
    for (const r of boxes || []) {
      for (let y = Math.max(0, r.y); y < Math.min(A.h, r.y + r.h); y++) {
        for (let x = Math.max(0, r.x); x < Math.min(A.w, r.x + r.w); x++) masked[y * A.w + x] = 1;
      }
    }
    let over = 0, max = 0;
    for (let p = 0; p < masked.length; p++) {
      if (masked[p]) continue;
      const i = p * 4;
      for (let k = 0; k < 3; k++) {
        const d = Math.abs(A.d[i + k] - B.d[i + k]);
        if (d > max) max = d;
        if (d > tol) { over++; break; }
      }
    }
    return { over, max, total: A.d.length / 4 };
  }, aBase64, bBase64, tolerance, mask);
}

/** Run a states module: capture each named state, bless or compare.
 *  States module default export:
 *    [{ name, viewport?, clock?, scheme?, dpr?, mask?, route?: async ({drive, expect, page}) }]
 *  `clock` (ISO string) pins the wall clock before the app boots — required by
 *  any app whose initial state derives from today, or its baselines rot on
 *  their own. `scheme` pins `prefers-color-scheme` ("light" default, "dark" to
 *  capture a dark state) so a capture never depends on the host machine's own
 *  appearance. `mask` is a list of {x,y,w,h} rectangles excluded from the diff,
 *  for regions that measure the machine (see diffPng). */
export async function runStates({ compiled, appDir, statesPath, baselinesDir, bless = false, fixturesDir = null, backendClass = "DomBackend", tolerance = 4, built = null, budgetMs = 15000, classes = null, skip = [] }) {
  const mod = await importScript(statesPath);
  const states = mod.default;
  if (!Array.isArray(states)) throw new VerifyAssertion(`${statesPath} must default-export an array of states`);
  const suffix = backendClass === "CanvasBackend" ? "-canvas" : "";

  return withHost({ compiled, appDir, fixturesDir, backendClass, built }, async ({ openApp }) => {
    const failures = [];
    const results = [];
    const checks = [];
    const reported = new Set(skip);
    const KNOWN_STATE_KEYS = new Set(["name", "viewport", "clock", "scheme", "dpr", "touch", "mask", "route", "frames"]);
    for (const st of states) {
      for (const k of Object.keys(st)) {
        if (KNOWN_STATE_KEYS.has(k)) continue;
        // Unknown keys used to be IGNORED, which is how an agent shipped
        // `width`/`height` at the top level and got 1024×768 baselines with no
        // warning — a silently-wrong capture is worse than a loud one.
        const hint = k === "width" || k === "height" ? ` — did you mean viewport: { width, height }?` : "";
        console.warn(`states: '${st.name ?? "?"}' has unknown key '${k}' (ignored)${hint}`);
      }
      const viewport = st.viewport ?? { width: 1024, height: 768 };
      let app;
      try {
        app = await openApp({ ...viewport, clock: st.clock ?? null, scheme: st.scheme ?? "light", dpr: st.dpr ?? 1, touch: st.touch === true, budgetMs, check: classes === null ? null : { classes, skip: [...reported], authorText: authorTextOf(compiled?.program, appDir) } });
      } catch (e) {
        if (e?.lines === undefined) throw e;
        failures.push(...e.lines.map((l, i) => i === 0 ? `${st.name}: ${l}` : l));
        break;   // a program that runs away as it boots does so in every state
      }
      // a text caret blinks on its own clock: a picture taken mid-blink would
      // differ from its baseline by the caret alone, so a state hides it
      await app.page.addStyleTag({ content: "* { caret-color: transparent !important; }" });
      try {
        // the route and the capture alike, with the page watched
        await app.watched(async () => {
          if (typeof st.route === "function") await st.route({ drive: app.drive, expect: app.expect, page: app.scriptPage });
          // LET LATE DATA LAND. The page is `networkidle0` when the program boots,
          // but an `auto` DataSource fetches AFTER that — so a document app can be
          // captured before its own document arrives. The viewer was exactly this:
          // blessed empty at 360×220 one run and full at 1024×768 the next, which
          // makes a baseline a coin toss rather than a fact.
          //
          // Tolerant by construction: an app that never goes idle (a live stream, a
          // poll) simply proceeds after the wait times out, because "no more
          // requests" is a convenience here and never a requirement.
          await app.quiet(5000);
          // AND LET MOTION FINISH. A focus ring travels on springs, a menu opens on
          // one, a dock magnifies on one — so a capture two frames after the model
          // quiesces can still catch a spring mid-flight, and the frame it catches
          // depends on how busy the machine was. That is what made the sampler's
          // `focus-first-tab` differ run to run by tens of channels while nothing
          // about the program changed.
          //
          // `motionBusy` is the shared clock's own answer (inspect.ts stats): true
          // while any animator or spring is still running. Waiting for it makes the
          // captured frame a property of the PROGRAM rather than of the machine.
          // Perpetual motion — a `Time` at `tick = frame`, an idle animation — never
          // rests, so this is a bounded wait and not a requirement; such a state
          // should pin the clock instead.
          try {
            await app.page.waitForFunction(
              () => window.__declare?.stats?.().motionBusy === false,
              { timeout: 5000, polling: 50 });
          } catch { /* perpetual motion: capture it where it is */ }
          // the state, at rest, asked rung 4's layout questions
          await app.checkHere(`in state '${st.name}'`);
          for (const c of app.checks) for (const k of c.flagged) reported.add(k);
          checks.push(...app.checks.map((c) => c.where.startsWith("in state") ? c : { ...c, where: `in state '${st.name}', ${c.where}` }));
          // `frames: true` — a long document, as a sequence of settled viewport
          // frames rather than one very tall image. Each frame is its own baseline,
          // so a failure names the screen to go and look at.
          const shots = st.frames === true
            ? await shootFrames(app.page, viewport.height)
            : [{ top: null, data: await shootApp(app.page) }];
          const base = join(resolve(baselinesDir), `${st.name}@${viewport.width}x${viewport.height}${suffix}`);
          for (let i = 0; i < shots.length; i++) {
            const { top, data: shot } = shots[i];
            const label = top === null ? st.name : `${st.name} frame ${i + 1}/${shots.length} (y ${top})`;
            const file = top === null ? `${base}.png` : `${base}.f${i + 1}.png`;
            if (bless) {
              mkdirSync(dirname(file), { recursive: true });
              writeFileSync(file, Buffer.from(shot, "base64"));
              results.push(`${label}: blessed → ${relative(ROOT, file)}`);
            } else if (!existsSync(file)) {
              failures.push(`${label}: no baseline (${relative(ROOT, file)}) — run with --bless to create it`);
            } else {
              const baseline = readFileSync(file).toString("base64");
              const d = await diffPng(app.page, baseline, shot, tolerance, st.mask ?? []);
              if (d.over !== 0) {
                const actual = file.replace(/\.png$/, ".actual.png");
                writeFileSync(actual, Buffer.from(shot, "base64"));
                failures.push(`${label}: ${d.over === -1 ? d.note : `${d.over} channel values past tolerance (max Δ ${d.max})`} — actual saved to ${relative(ROOT, actual)}`);
              } else {
                results.push(`${label}: matches baseline`);
              }
            }
          }
        });
        for (const e of app.pageErrors) failures.push(`${st.name}: page error: ${e}`);
        for (const e of new Set(app.thrown)) failures.push(`${st.name}: error: ${e}`);
      } catch (e) {
        if (e?.lines !== undefined) failures.push(...e.lines.map((l, i) => i === 0 ? `${st.name}: ${l}` : l));
        else failures.push(`${st.name}: ${e?.message ?? e}`);
      } finally {
        await app.page.close().catch(() => {});
      }
    }
    return { ok: failures.length === 0, failures, results, checks };
  });
}


// ── frames, from a Chrome trace (drive.profile) ──────────────────────────────
// A frame, as Chrome's compositor reports it (PipelineReporter), is a sequence
// of stages sharing the frame's id — an id later frames reuse, so stages are
// matched to the frame open when they arrive. TIME TO DISPLAY runs from the
// frame's start to its PRESENTATION: the page's part (the main thread, commit,
// activation, submission) and then the display's — the display compositor
// taking the frame, the GPU drawing it (canvases are drawn here: a drawing's
// script only records, 2026-10-29), and the swap to the screen. Ending at
// submission hid the GPU's part entirely: a shadowed canvas frame submitted in
// 14 ms and reached the screen 195 ms later. What is not work in it is the wait
// for the display compositor's next draw, at most an interval when nothing is
// behind; when the GPU is behind, that wait grows, and it is named.
const STAGES = ["BeginImplFrameToSendBeginMainFrame", "SendBeginMainFrameToCommit", "Commit", "EndCommitToActivation", "Activation", "EndActivateToSubmitCompositorFrame",
  "SubmitToReceiveCompositorFrame", "ReceiveCompositorFrameToStartDraw", "StartDrawToSwapStart", "BufferAvailableToBufferReady", "BufferReadyToLatch", "SubmitCompositorFrameToPresentationCompositorFrame"];
// Chrome's later names for two stages: the compositor now submits a "display
// tree" where it submitted a compositor frame. Read as the stages they replace.
const RENAMED = {
  EndActivateToSubmitUpdateDisplayTree: "EndActivateToSubmitCompositorFrame",
  SubmitUpdateDisplayTreeToPresentationCompositorFrame: "SubmitCompositorFrameToPresentationCompositorFrame",
};
export function analyzeFrames(events) {
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const marks = sorted.filter((e) => typeof e.name === "string" && e.name.startsWith("declare settle"));
  const reporters = sorted.filter((e) => e.name === "PipelineReporter" && e.ph === "b");
  // the page's own compositor: where Declare marked its settles, else where the
  // main thread did frame work
  const score = {};
  for (const e of marks) score[e.pid] = (score[e.pid] ?? 0) + 1000;
  for (const e of sorted) if (e.name === "SendBeginMainFrameToCommit" && e.ph === "b") score[e.pid] = (score[e.pid] ?? 0) + 1;
  const pid = Number(Object.entries(score).sort((a, b) => b[1] - a[1])[0]?.[0] ?? reporters[0]?.pid);
  const open = new Map(), frames = [];
  for (const e of sorted) {
    if (e.pid !== pid) continue;
    const id = e.id2?.local ?? e.id2?.global ?? e.id;
    if (e.name === "PipelineReporter") {
      if (e.ph === "b") open.set(id, { start: e.ts, end: null, state: e.args?.frame_reporter?.state ?? "", st: {}, at: {}, breakdown: null });
      else if (e.ph === "e" && open.has(id)) { const f = open.get(id); open.delete(id); f.end = e.ts; frames.push(f); }
      continue;
    }
    const name = RENAMED[e.name] ?? e.name;
    if (!STAGES.includes(name) || !open.has(id)) continue;
    const f = open.get(id);
    if (e.ph === "b") { f.at[name] = e.ts; if (name === "SendBeginMainFrameToCommit") f.breakdown = e.args?.send_begin_mainframe_to_commit_breakdown ?? null; }
    else if (e.ph === "e" && f.at[name] !== undefined) {
      f.st[name] = (f.st[name] ?? 0) + (e.ts - f.at[name]);
      if (name === "EndActivateToSubmitCompositorFrame") f.submit = e.ts;
      if (name === "SubmitCompositorFrameToPresentationCompositorFrame") f.presentedAt = e.ts;
      if (name === "SendBeginMainFrameToCommit") f.mainSpan = [f.at[name], e.ts];
    }
  }
  // a presented frame whose last stage Chrome marks as an instant, with no end:
  // the frame's own reporter closes at the presentation
  for (const f of frames) if (f.presentedAt === undefined && /PRESENTED/.test(f.state) && f.submit !== undefined && f.end !== null) f.presentedAt = f.end;
  // the GPU process's main thread and the display compositor's thread, as busy
  // spans (their top-level tasks): what a frame's wait after submission was spent on
  const names = {};
  for (const e of sorted) if (e.name === "thread_name") names[`${e.pid}:${e.tid}`] = e.args?.name ?? "";
  const busy = { gpu: [], viz: [] };
  for (const e of sorted) {
    if (e.ph !== "X" || !e.dur || e.name !== "ThreadControllerImpl::RunTask") continue;
    const n = names[`${e.pid}:${e.tid}`] ?? "";
    if (n === "CrGpuMain") busy.gpu.push([e.ts, e.ts + e.dur]);
    else if (n === "VizCompositorThread") busy.viz.push([e.ts, e.ts + e.dur]);
  }
  const merged = (list) => { const out = []; for (const [a, b] of list.sort((x, y) => x[0] - y[0])) { const l = out[out.length - 1]; if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); } return out; };
  busy.gpu = merged(busy.gpu); busy.viz = merged(busy.viz);
  const overlap = (list, a, b) => list.reduce((n, [s, t]) => n + Math.max(0, Math.min(b, t) - Math.max(a, s)), 0);
  // Declare's settles, as spans
  // (each named by its turn when the profiler marked it: `declare settle #12`)
  const spans = [], m0 = new Map();
  for (const e of marks) { if (e.pid !== pid) continue; const id = e.id2?.local ?? e.id ?? "x"; if (e.ph === "b") m0.set(id, e.ts); else if (e.ph === "e" && m0.has(id)) { const n = Number(/#(\d+)$/.exec(e.name)?.[1] ?? NaN); spans.push([m0.get(id), e.ts, Number.isNaN(n) ? null : n]); m0.delete(id); } }
  const within = (a, b) => spans.reduce((n, [s, t]) => n + Math.max(0, Math.min(b, t) - Math.max(a, s)), 0);
  // a breakdown field Chrome could not measure arrives as an unsigned −1: not a time
  const us = (v) => (typeof v === "number" && v >= 0 && v < 1e10 ? v : 0) / 1000;
  const out = frames.filter((f) => f.end !== null).map((f) => {
    const presented = /PRESENTED/.test(f.state) && f.presentedAt !== undefined;
    const end = presented ? f.presentedAt : (f.submit ?? f.end);
    const b = f.breakdown ?? {};
    return {
      at: f.start, mainAt: f.mainSpan ?? null, presentedAt: presented ? f.presentedAt : null, total: us(end - f.start), toSubmit: us((f.submit ?? f.end) - f.start), presented, state: f.state,
      waitMain: us(f.st.BeginImplFrameToSendBeginMainFrame), main: us(f.st.SendBeginMainFrameToCommit),
      declare: us(within(f.start, f.submit ?? f.end)),
      declareInMain: us(f.mainSpan ? within(f.mainSpan[0], f.mainSpan[1]) : 0),
      lateStart: us(b.begin_main_sent_to_started_us),
      animate: us(b.animate_us), style: us(b.style_update_us), layout: us(b.layout_update_us),
      paint: us((b.prepaint_us ?? 0) + (b.paint_us ?? 0) + (b.compositing_inputs_us ?? 0) + (b.update_layers_us ?? 0)),
      input: us(b.handle_input_events_us),
      commitRaster: us((f.st.Commit ?? 0) + (f.st.EndCommitToActivation ?? 0) + (f.st.Activation ?? 0)),
      submit: us(f.st.EndActivateToSubmitCompositorFrame),
      // the display's part: the display compositor taking it and waiting to draw, the GPU drawing it, the swap
      toDraw: us((f.st.SubmitToReceiveCompositorFrame ?? 0) + (f.st.ReceiveCompositorFrameToStartDraw ?? 0)),
      gpu: us(f.st.StartDrawToSwapStart),
      swap: us((f.st.BufferAvailableToBufferReady ?? 0) + (f.st.BufferReadyToLatch ?? 0)),
      // after submission, how much of the wait the GPU process and the display compositor were working
      // the turns whose settles ran inside it, with their time there: its browser work is theirs
      turns: spans.filter(([s, t2, n]) => n !== null && Math.min(f.submit ?? f.end, t2) > Math.max(f.start, s)).map(([s, t2, n]) => ({ n, us: Math.min(f.submit ?? f.end, t2) - Math.max(f.start, s) })),
      gpuBusy: presented && f.submit !== undefined ? us(overlap(busy.gpu, f.submit, f.presentedAt)) : 0,
      vizBusy: presented && f.submit !== undefined ? us(overlap(busy.viz, f.submit, f.presentedAt)) : 0,
    };
  });
  const made = out.filter((f) => f.main > 0 || f.waitMain > 0.5);   // frames the page took part in
  const pct = (a, p) => { if (a.length === 0) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
  // the display's interval: the begin-frame ticks
  const ticks = sorted.filter((e) => e.pid === pid && e.name === "BeginImplFrameToSendBeginMainFrame" && e.ph === "b").map((e) => e.ts);
  const tickGaps = []; for (let i = 1; i < ticks.length; i++) tickGaps.push((ticks[i] - ticks[i - 1]) / 1000);
  const display = pct(tickGaps.filter((g) => g > 2), 0.1) || 16.7;
  // A frame that waited for the display compositor longer than two intervals while
  // neither it nor the GPU process was busy waited on nothing of the page's (the
  // browser drew it when it chose to): left out of the time to display, and counted
  const presentedAll = made.filter((f) => f.presented);
  for (const f of presentedAll) f.idleWait = f.toDraw - f.gpuBusy - f.vizBusy > 2 * display;
  const shown = presentedAll.filter((f) => !f.idleWait);
  const t = shown.map((f) => f.total);
  // how often a new picture of the page reached the screen, while it was making
  // them: a gap counts only when the next frame was already under way within two
  // display intervals of the last picture. A frame that began later was asked
  // for later: the page had nothing to draw in between (a pause between a
  // script's steps), and that pause is not a slow frame
  const byTime = [...presentedAll].sort((a, b) => a.presentedAt - b.presentedAt);
  const gaps = [];
  for (let i = 1; i < byTime.length; i++) {
    const prev = byTime[i - 1].presentedAt, next = byTime[i];
    if ((next.at - prev) / 1000 > 2 * display) continue;
    gaps.push((next.presentedAt - prev) / 1000);
  }
  return { pid, frames: out.length, withPage: made.length, presented: presentedAll.length, idle: presentedAll.length - shown.length, dropped: out.filter((f) => /DROPPED/.test(f.state)).length,
    display,
    median: pct(t, 0.5), p95: pct(t, 0.95), worst: t.length ? Math.max(...t) : 0,
    submitMedian: pct(made.map((f) => f.toSubmit), 0.5),
    everyMedian: pct(gaps, 0.5), everyP95: pct(gaps, 0.95),
    declareMs: made.reduce((n, f) => n + f.declare, 0),
    byTurn: browserByTurn(out),
    slowest: [...shown].sort((a, b) => b.total - a.total).slice(0, 5) };
}
/** Each turn's share of the browser's work for the frames it fed — style, layout,
 *  paint, and committing and rastering — a frame fed by several turns shared by
 *  their time in it. `{ [turn]: { ms, style, layout, paint, raster } }`. */
function browserByTurn(frames) {
  const by = {};
  for (const f of frames) {
    const fed = f.turns ?? [];
    const all = fed.reduce((n, t) => n + t.us, 0);
    if (all <= 0) continue;
    for (const t of fed) {
      const k = t.us / all, b = by[t.n] ?? (by[t.n] = { ms: 0, style: 0, layout: 0, paint: 0, raster: 0 });
      b.style += f.style * k; b.layout += f.layout * k; b.paint += f.paint * k; b.raster += f.commitRaster * k;
      b.ms += (f.style + f.layout + f.paint + f.commitRaster) * k;
    }
  }
  return by;
}
/** Which layers the browser re-rasterized (its raster tasks, by layer), and which
 *  views changed in the page meanwhile (its style invalidations, by element), each
 *  named through `nameOf(backendNodeId)` → { view, paints } (null: the page itself). */
/** The GPU process's time rastering the page's tiles, in all: a raster call
 *  made for a renderer (`RendererRasterWorker`), and the end of it, which
 *  flushes it to the GPU. Not by layer: nothing in the trace ties a raster call
 *  to the tile it draws (no shared id, and the counts do not pair — 194 calls
 *  for 184 tiles, measured 2026-10-29). */
export function gpuRasterMs(events) {
  const workers = events.filter((e) => e.ph === "X" && e.name === "RendererRasterWorker");
  let ms = 0, n = 0;
  for (const e of events) if (e.ph === "X" && (e.name === "RasterDecoderImpl::DoRasterCHROMIUM" || e.name === "RasterDecoderImpl::DoEndRasterCHROMIUM")
    && workers.some((w) => w.pid === e.pid && w.tid === e.tid && e.ts >= w.ts && e.ts <= w.ts + w.dur)) { ms += (e.dur ?? 0) / 1000; if (e.name === "RasterDecoderImpl::DoRasterCHROMIUM") n++; }
  return { ms, calls: n };
}
export async function analyzePainting(events, layers, nameOf, gpu = null) {
  const tiles = new Map();
  for (const e of events) if (e.name === "RasterTask" && e.args?.tileData?.layerId !== undefined) {
    const id = String(e.args.tileData.layerId), t = tiles.get(id) ?? { tiles: 0, ms: 0 };
    t.tiles++; t.ms += (e.dur ?? 0) / 1000; tiles.set(id, t);
  }
  const changed = new Map();
  for (const e of events) if (/InvalidationTracking$/.test(e.name) && typeof e.args?.data?.nodeId === "number") changed.set(e.args.data.nodeId, (changed.get(e.args.data.nodeId) ?? 0) + 1);
  const layersOut = [];
  // the page's layers only (a layer it never reported is the browser's own)
  for (const [id, t] of [...tiles].filter(([id]) => layers.has(id)).sort((a, b) => b[1].tiles - a[1].tiles).slice(0, 4)) {
    const l = layers.get(id);
    const who = l?.node != null ? await nameOf(l.node) : null;
    layersOut.push({ layer: id, tiles: t.tiles, ms: t.ms, repaints: l ? Math.max(0, l.last - l.first) : null, view: who?.view ?? null, paints: who?.paints ?? [], size: l ? `${Math.round(l.w)}×${Math.round(l.h)}` : null });
  }
  const byView = new Map();
  for (const [node, n] of [...changed].sort((a, b) => b[1] - a[1]).slice(0, 40)) {
    const who = await nameOf(node);
    if (who === null) continue;
    const v = byView.get(who.view) ?? { view: who.view, paints: who.paints, changes: 0 };
    v.changes += n; byView.set(who.view, v);
  }
  return { layers: layersOut, changed: [...byView.values()].sort((a, b) => b.changes - a.changes).slice(0, 5), gpu };
}
export function paintingText(p) {
  if (p == null || p.layers.length === 0) return null;
  const out = ["painting (Chrome's raster): the layers re-rasterized most, and the views that changed meanwhile"];
  for (const l of p.layers) {
    const who = l.view === null ? "the page's own layer" : `the layer of ${l.view}`;
    out.push(`  ${who}${l.size ? ` (${l.size})` : ""}: ${l.tiles} tile${l.tiles === 1 ? "" : "s"} rasterized, ${ms1(l.ms)} ms recording them${l.repaints !== null ? `, repainted ${l.repaints === 1 ? "once" : `${l.repaints} times`}` : ""}${l.paints.length ? ` — it has ${l.paints.join(", ")}` : ""}`);
  }
  if (p.gpu !== null && p.gpu.calls > 0) out.push(`  the GPU process rastered the page's tiles for ${ms1(p.gpu.ms)} ms in all (${p.gpu.calls} raster calls; Chrome does not say which layer each was for)`);
  if (p.changed.length > 0) out.push(`  changed while they repainted: ${p.changed.map((v) => `${v.view} ×${v.changes}${v.paints.length ? ` (${v.paints.join(", ")})` : ""}`).join(" · ")}`);
  out.push("  (a view whose look changes every frame repaints the layer it sits in, and everything painted there with it; a shadow or a blur makes each repaint dearer. A view that only moves, with nothing painted over it, is given a layer of its own while it moves)");
  return out.join("\n");
}
const ms1 = (n) => n.toFixed(1);
export function framesText(f) {
  if (f.withPage === 0) return `frames: ${f.frames} drawn, none with work from the page while profiling`;
  const out = [`frames (Chrome's trace): ${f.withPage} with work from the page, ${f.presented} of them reached the screen${f.dropped > 0 ? `, ${f.dropped} dropped` : ""} · the display refreshes every ${ms1(f.display)} ms`
    + (f.withInvalidations ? "\n  recorded with --invalidations: tracking them slows the page, so these frames are slower than the program's own" : ""),
    `  time to display, from a frame's start to its presentation: median ${ms1(f.median)} ms · p95 ${ms1(f.p95)} · worst ${ms1(f.worst)} (the page's part, to submission: median ${ms1(f.submitMedian)})${f.idle > 0 ? ` — ${f.idle} frame${f.idle === 1 ? "" : "s"} that waited on nothing of the page's left out` : ""}`,
    `  a new picture reached the screen every: median ${ms1(f.everyMedian)} ms · p95 ${ms1(f.everyP95)}`];
  for (const x of f.slowest) {
    // Chrome's breakdown names its own phases; Declare's settle runs in the frame's
    // script time, which it leaves unnamed — so Declare is taken out of "other"
    const declareBefore = Math.max(0, x.declare - x.declareInMain);
    // Declare's settle often runs inside the animation callbacks (a frame's spring
    // steps): counted once, as Declare, and the callbacks show only the rest
    const animOther = Math.max(0, x.animate - x.declareInMain);
    const other = Math.max(0, x.main - Math.max(x.declareInMain, x.animate) - x.style - x.layout - x.paint - x.input);
    // With the engine's samples (profile-time.mjs), the main thread's time is named
    // by whose it was: Declare's and everyone else's, with Chrome's own phases
    const declareOf = (gs) => gs.find((g) => g.group === "declare")?.ms ?? 0;
    const othersOf = (gs) => gs.filter((g) => g.group !== "declare" && g.group !== "render" && g.ms >= 0.1).map(frameGroupText);
    const inMain = x.inMain != null
      ? [`Declare ${ms1(declareOf(x.inMain))}`, `style ${ms1(x.style)}`, `layout ${ms1(x.layout)}`, `paint ${ms1(x.paint)}`, x.input > 0.1 ? `input ${ms1(x.input)}` : null, ...othersOf(x.inMain)]
      : [`Declare ${ms1(x.declareInMain)}`, animOther > 0.1 ? `other animation callbacks ${ms1(animOther)}` : null, `style ${ms1(x.style)}`, `layout ${ms1(x.layout)}`, `paint ${ms1(x.paint)}`, x.input > 0.1 ? `input ${ms1(x.input)}` : null, other > 0.1 ? `other script and tasks ${ms1(other)}` : null];
    const before = x.before != null
      ? [declareOf(x.before) > 0.1 ? `Declare ${ms1(declareOf(x.before))}` : null, ...othersOf(x.before)].filter(Boolean).join(" · ")
      : declareBefore > 0.1 ? `Declare ${ms1(declareBefore)}` : "";
    const parts = [
      x.waitMain > 0.1 ? `main thread busy before the frame ${ms1(x.waitMain)}${before !== "" ? ` (${before})` : ""}` : null,
      `main thread ${ms1(x.main)}: ${inMain.filter(Boolean).join(" · ")}`,
      `commit and raster ${ms1(x.commitRaster)}`, `submit ${ms1(x.submit)}`,
      `waiting for the display compositor ${ms1(x.toDraw)}`, `the GPU drawing it ${ms1(x.gpu)}`, x.swap > 0.1 ? `swap ${ms1(x.swap)}` : null,
      `after submission the GPU process was busy ${ms1(x.gpuBusy)} and the display compositor ${ms1(x.vizBusy)}`,
    ].filter(Boolean);
    out.push(`  ${ms1(x.total)} ms — ${parts.join(" | ")}`);
  }
  const painted = paintingText(f.painting);
  if (painted !== null) out.push(painted);
  out.push("  (frames overlap: while one is drawn on the GPU the next is being made, so a GPU that is behind shows as long draws and long waits for the display compositor, with the GPU process busy through them; a long wait with both idle is a frame that waited for nothing of the page's — the browser drawing when it chose to)");
  return out.join("\n");
}
