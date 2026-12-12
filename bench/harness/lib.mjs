// Shared harness pieces: a static server for bench/dist, a Chrome, a real click on
// what a person sees, and the trace analysis that turns one interaction into
// numbers (press → last paint, and where the main thread spent it).
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome } from "../../tools/internal/chrome.mjs";

export const BENCH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png" };

export function serve(root = path.join(BENCH, "dist")) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let f = path.join(root, p);
    if (existsSync(f) && statSync(f).isDirectory()) f = path.join(f, "index.html");
    if (!f.startsWith(root) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(f));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

export async function chrome(extra = []) {
  return launchChrome({ headless: true, defaultViewport: { width: 1280, height: 900 },
    args: ["--no-sandbox", "--mute-audio", "--js-flags=--expose-gc", ...extra] });
}

/** Wait until nothing is scheduled: two frames and a quiet gap. */
export async function quiet(page, ms = 120) {
  await page.evaluate((ms) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ms)))), ms);
}

/** Leaf elements whose own text matches, top to bottom. */
export async function findAll(page, match) {
  return page.evaluate((src, flags) => {
    const re = new RegExp(src, flags);
    const out = [];
    for (const e of document.querySelectorAll("body *")) {
      if (e.childElementCount > 0) continue;
      const t = (e.textContent ?? "").trim();
      if (!re.test(t)) continue;
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      out.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, t });
    }
    return out.sort((a, b) => a.y - b.y || a.x - b.x);
  }, match.source, match.flags);
}

/** A real mouse press and release at what shows `match` (the n-th, top to bottom). */
export async function clickText(page, match, n = 0) {
  const all = await findAll(page, match);
  const hit = all[n];
  if (!hit) throw new Error(`nothing shows ${match} (#${n}; ${all.length} found)`);
  if (hit.y < 0 || hit.y > 900) await page.evaluate((y) => window.scrollBy(0, y - 450), hit.y);
  const again = (await findAll(page, match))[n];
  await page.mouse.click(again.x, again.y);
}

const SCRIPT = new Set(["EventDispatch", "FunctionCall", "FireAnimationFrame", "TimerFire", "RunMicrotasks", "EvaluateScript", "v8.compile", "V8.Execute", "GCEvent", "MinorGC", "MajorGC", "V8.GC_SCAVENGER", "BlinkGC.AtomicPhase"]);
const STYLE = new Set(["UpdateLayoutTree", "RecalculateStyles", "ParseAuthorStyleSheet"]);
const LAYOUT = new Set(["Layout"]);
const GC = new Set(["GCEvent", "MinorGC", "MajorGC", "V8.GC_SCAVENGER", "BlinkGC.AtomicPhase"]);
const PAINT = new Set(["Paint", "PrePaint", "Layerize", "Commit", "CompositeLayers", "UpdateLayer", "PaintImage", "RasterTask"]);

/** Trace one interaction: run `act`, wait for quiet, and report press → last paint,
 *  with the main thread's time in it split by kind. */
export async function traced(page, act) {
  await page.tracing.start({ categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8", "blink.user_timing", "toplevel"] });
  await act();
  await quiet(page, 300);
  const buf = await page.tracing.stop();
  return analyze(JSON.parse(Buffer.from(buf).toString("utf8")).traceEvents);
}

export function analyze(events) {
  // the renderer main thread: where the input's EventDispatch ran
  const inputs = events.filter((e) => e.name === "EventDispatch" && ["mousedown", "pointerdown"].includes(e.args?.data?.type));
  if (inputs.length === 0) return null;
  const start = Math.min(...inputs.map((e) => e.ts));
  const { pid, tid } = inputs[0];
  const main = events.filter((e) => e.pid === pid && e.tid === tid && e.ph === "X" && e.ts >= start);
  const paints = main.filter((e) => e.name === "Commit" || e.name === "Paint");
  const end = paints.length ? Math.max(...paints.map((e) => e.ts + (e.dur ?? 0))) : Math.max(...main.map((e) => e.ts + (e.dur ?? 0)));
  // outermost events of each kind only (nesting double-counts)
  const sum = (set) => {
    const xs = main.filter((e) => set.has(e.name) && e.ts <= end).sort((a, b) => a.ts - b.ts);
    let t = 0, until = -1;
    for (const e of xs) { const s = Math.max(e.ts, until), f = e.ts + (e.dur ?? 0); if (f > s) { t += f - s; until = f; } }
    return t / 1000;
  };
  // the main thread's tasks, whole: busy is their union (any work, whatever its kind); the rest of
  // total is time the change waited (for a frame, another thread, the next task)
  const tasks = main.filter((e) => (e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask") && e.ts <= end);
  // busy: the union of every main-thread event (a task's own events are not always inside one)
  const busy = sum(new Set(main.map((e) => e.name)));
  const commits = main.filter((e) => e.name === "Commit" && e.ts <= end).sort((a, b) => a.ts - b.ts);
  // shown: the end of the first frame committed after the change was laid out (its last layout);
  // later commits in the window are frames with nothing of the change in them
  const lays = main.filter((e) => (LAYOUT.has(e.name) || STYLE.has(e.name)) && e.ts <= end);
  const laidOut = lays.length > 0 ? Math.max(...lays.map((e) => e.ts + (e.dur ?? 0))) : start;
  const shownC = commits.find((c) => c.ts >= laidOut) ?? commits[commits.length - 1];
  const firstFrame = shownC !== undefined ? (shownC.ts + (shownC.dur ?? 0) - start) / 1000 : NaN;
  const longest = tasks.reduce((m, e) => Math.max(m, (e.dur ?? 0) / 1000), 0);
  const total = (end - start) / 1000;
  return { total, script: sum(SCRIPT), style: sum(STYLE), layout: sum(LAYOUT), paint: sum(PAINT), gc: sum(GC), busy, idle: Math.max(0, total - busy), frames: commits.length, firstFrame, longest };
}

export async function heapMB(page) {
  const cdp = await page.createCDPSession();
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("Performance.enable");
  const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  await cdp.detach();
  return { heap: m.JSHeapUsedSize / 1048576, nodes: m.Nodes, elements: await page.evaluate(() => document.querySelectorAll("*").length) };
}

export const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

/** Trace one keystroke: from its keydown dispatch to the last paint, with script time. */
export async function keyTraced(page, act) {
  await page.tracing.start({ categories: ["devtools.timeline", "v8"] });
  await act();
  await quiet(page, 300);
  const ev = JSON.parse(Buffer.from(await page.tracing.stop()).toString("utf8")).traceEvents;
  const kd = ev.filter((e) => e.name === "EventDispatch" && e.args?.data?.type === "keydown");
  if (!kd.length) return null;
  const { pid, tid, ts } = kd[0];
  const main = ev.filter((e) => e.pid === pid && e.tid === tid && e.ph === "X" && e.ts >= ts);
  const paints = main.filter((e) => e.name === "Commit" || e.name === "Paint");
  const end = paints.length ? Math.max(...paints.map((e) => e.ts + e.dur)) : ts;
  let script = 0, until = -1;
  for (const e of main.filter((e) => ["EventDispatch", "FunctionCall", "FireAnimationFrame", "TimerFire", "RunMicrotasks"].includes(e.name) && e.ts <= end).sort((a, b) => a.ts - b.ts)) {
    const s = Math.max(e.ts, until), f = e.ts + e.dur; if (f > s) { script += f - s; until = f; } }
  return { total: (end - ts) / 1000, script: script / 1000 };
}
