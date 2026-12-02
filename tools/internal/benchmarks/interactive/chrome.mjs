// Chrome's adapter: the DOM, canvas and GPU renderers in a real Chrome window, opened in the
// background (nothing takes focus). Input goes through the DevTools protocol, paced on the
// clock. Frames shown come from Chrome's display compositor, in its trace. Where the time
// went comes from each thread's own CPU time (threads.py), each thread put in a segment by
// its name; the trace splits the page thread's time between Blink's work and script.
// BENCH_KEEP_TRACE=1 keeps each trace and prints where.

import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { sleep, procs, descendants, windowServer, cpuMs, windowServerIdle, settle, frameStats, threadCpu, threadDelta, resolveStep } from "./common.mjs";

export const CHROME = process.env.BENCH_CHROME ?? "/Applications/Google Chrome.app";
const PORT = Number(process.env.BENCH_CHROME_PORT ?? 9333);

// Blink's own work on a page thread — style, layout, paint recording, layer updates, the
// commit to the compositor. Whatever else the thread runs is Declare's (script and its GC).
const BLINK = new Set(["UpdateLayoutTree", "RecalculateStyles", "Layout", "PrePaint", "Paint", "PaintImage",
  "Layerize", "UpdateLayer", "UpdateLayerTree", "Commit", "HitTest", "ParseHTML", "ParseAuthorStyleSheet",
  "IntersectionObserverController::computeIntersections", "LocalFrameView::RunPostLifecycleSteps", "ScrollLayer"]);

/** A thread's segment, by its process's kind and its name. */
function role(kind, name, renderer) {
  if (kind === "gpu") return /VizCompositor/.test(name) ? "compositor" : "gpu";
  if (name === "CrRendererMain") return renderer === "gpu" ? "page" : "main";   // render=gpu's page is the shell
  if (/^DedicatedWorker/.test(name)) return "declare";
  if (/^Compositor$|^CompositorTileWorker/.test(name)) return "compositor";
  return name === "" ? "other" : "page";
}

/** Blink's CPU (ms) on each renderer's page thread inside [t0, t1], from the trace: the
 *  thread-CPU durations of its outermost style, layout, paint and commit events. */
function blinkByPid(evs, t0, t1) {
  const main = new Set();
  for (const e of evs) if (e.ph === "M" && e.name === "thread_name" && e.args?.name === "CrRendererMain") main.add(`${e.pid}:${e.tid}`);
  const spans = new Map();
  for (const e of evs) {
    if (e.ph !== "X" || !(e.dur > 0) || !BLINK.has(e.name) || !main.has(`${e.pid}:${e.tid}`)) continue;
    const a = e.ts / 1000;
    if (a < t0 || a >= t1) continue;
    if (!spans.has(e.pid)) spans.set(e.pid, []);
    spans.get(e.pid).push([e.ts, e.ts + e.dur, (e.tdur ?? e.dur) / 1000]);
  }
  const out = new Map();
  for (const [pid, s] of spans) {
    s.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
    let end = -Infinity, sum = 0;
    for (const [a, b, c] of s) if (a >= end) { sum += c; end = b; }
    out.set(pid, sum);
  }
  return out;
}

const mouse = (cdp, type, x, y, extra = {}) => cdp.send("Input.dispatchMouseEvent", { type, x, y, ...extra }).catch(() => {});
/** `n` sends every `every` ms on the clock, each without waiting for the last: the input's
 *  pace, not the protocol's round trips. */
async function paced(n, every, send) {
  const start = performance.now();
  for (let i = 1; i <= n; i++) {
    const wait = start + i * every - performance.now();
    if (wait > 0) await sleep(wait);
    send(i);
  }
}
async function act(cdp, step, every) {
  const [k, ...v] = step;
  if (k === "wait") await sleep(v[0]);
  else if (k === "click") {
    await mouse(cdp, "mouseMoved", v[0], v[1]);
    await mouse(cdp, "mousePressed", v[0], v[1], { button: "left", buttons: 1, clickCount: 1 });
    await mouse(cdp, "mouseReleased", v[0], v[1], { button: "left", buttons: 0, clickCount: 1 });
  } else if (k === "drag") {
    const [x0, y0, x1, y1, n] = v;
    await mouse(cdp, "mouseMoved", x0, y0);
    await mouse(cdp, "mousePressed", x0, y0, { button: "left", buttons: 1, clickCount: 1 });
    await paced(n, every, (i) => mouse(cdp, "mouseMoved", x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, { button: "left", buttons: 1 }));
    await mouse(cdp, "mouseReleased", x1, y1, { button: "left", buttons: 0, clickCount: 1 });
  } else if (k === "wheel") {
    const [x, y, dy, n] = v;
    await mouse(cdp, "mouseMoved", x, y);
    await paced(n, every, () => mouse(cdp, "mouseWheel", x, y, { deltaX: 0, deltaY: dy }));
  }
}

/** A fresh Chrome — its own profile, so no cache carries over — opened in the background,
 *  with one blank page: { browser, pid, page, profile }. */
export async function openChrome({ scratch, size: [W, H] }) {
  const puppeteer = (await import("puppeteer-core")).default;
  const profile = path.join(scratch, `chrome-${Date.now()}`);
  mkdirSync(profile, { recursive: true });
  spawn("open", ["-g", "-n", "-a", CHROME, "--args", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`,
    "--no-first-run", "--no-default-browser-check", "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
    "--disable-features=CalculateNativeWinOcclusion", `--window-size=${W},${H + 100}`, "--window-position=60,60",
    "about:blank"], { stdio: "ignore" }).unref();
  let browser;
  for (let i = 0; ; i++) {
    try { browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null }); break; }
    catch { if (i > 150) throw new Error("Chrome did not open its debugging port"); await sleep(100); }
  }
  const pid = Number(execFileSync("/usr/bin/pgrep", ["-f", `user-data-dir=${profile}`], { encoding: "utf8" }).trim().split("\n").map(Number).sort((a, b) => a - b)[0]);
  const first = await browser.pages();
  const page = await browser.newPage();
  for (const p of first) await p.close().catch(() => {});
  return { browser, pid, page, profile };
}

/** Sizes the window so the page's content is W×H. */
export async function fitWindow(page, [W, H]) {
  const cdp = await page.createCDPSession();
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  const fit = async () => {
    const inner = await page.evaluate(() => [innerWidth, innerHeight]);
    const { bounds } = await cdp.send("Browser.getWindowBounds", { windowId });
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: bounds.width + W - inner[0], height: bounds.height + H - inner[1] } });
  };
  await fit(); await sleep(200); await fit();
  return cdp;
}

export const closeChrome = async ({ browser, pid }) => {
  try { await browser?.close(); } catch { /* gone */ }
  if (pid) { try { process.kill(pid); } catch { /* gone */ } }
  await sleep(800);
};

/** One scenario on one Chrome renderer, served from `origin`. */
export async function chromeRun({ origin, scenario: sc, renderer, size: [W, H], inputEvery, scratch }) {
  const r = { renderer };
  let c = null;
  try {
    c = await openChrome({ scratch, size: [W, H] });
    const { browser, pid, page } = c;
    r.chrome = await browser.version();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    const url = `${origin}/${sc.app}${sc.app.includes("?") ? "&" : "?"}render=${renderer}`;
    await page.goto(url, { waitUntil: "networkidle0", timeout: 90000 });
    const cdp = await fitWindow(page, [W, H]);
    await sleep(sc.warm ?? 2500);
    // setup the scenario needs first (a tab opened, a list scrolled back), unmeasured
    // views a step aims at are found where this renderer put them: the page's realm, or the
    // GPU renderer's worker
    const locate = (expr) => renderer === "gpu" ? page.evaluate((e) => window.__declareGpu.ask(e), expr) : page.evaluate((e) => (0, eval)(e), expr);
    if (sc.before?.length) { for (const s of sc.before) await act(cdp, await resolveStep(s, locate), inputEvery); await sleep(1000); }
    const steps = [];
    for (const s of sc.steps) steps.push(await resolveStep(s, locate));
    const wsIdle = await windowServerIdle();
    const traceFile = path.join(scratch, `trace-${Date.now()}.json`);
    await page.tracing.start({ path: traceFile, categories: ["toplevel", "viz", "devtools.timeline", "disabled-by-default-display.framedisplayed"] });
    // the window opens with a marker in the trace (its clock) and CPU readings
    await page.evaluate(() => console.timeStamp("bench-start"));
    const children = (m) => descendants(m, pid).filter((p) => p !== pid);
    const m0 = procs(), w0 = performance.now(), th0 = threadCpu(children(m0));
    const nominal = sleep(sc.window);
    for (const s of steps) await act(cdp, s, inputEvery);
    await nominal;
    r.settleMs = Math.round(await settle(children));
    const m1 = procs(), w1 = performance.now(), th1 = threadCpu(children(m1));
    await page.tracing.stop();
    const ev = JSON.parse(readFileSync(traceFile, "utf8"));
    const evs = Array.isArray(ev) ? ev : ev.traceEvents;
    if (process.env.BENCH_KEEP_TRACE) console.error(`  trace kept: ${traceFile}`);
    else try { unlinkSync(traceFile); } catch { /* gone */ }
    const t0 = evs.find((e) => e.name === "TimeStamp" && e.args?.data?.message === "bench-start")?.ts / 1000;
    if (!(t0 > 0)) throw new Error("no window marker in the trace");
    const t1 = t0 + (w1 - w0);
    const shown = evs.filter((e) => e.name === "Display::FrameDisplayed").map((e) => e.ts / 1000);
    Object.assign(r, frameStats(shown, t0, t0 + sc.window, t1));

    // each process's kind, from the trace's names for them (its pids are the system's)
    const kind = new Map();
    for (const e of evs) if (e.ph === "M" && e.name === "process_name") {
      const n = e.args?.name ?? "";
      kind.set(e.pid, /Renderer/i.test(n) ? "renderer" : /GPU/i.test(n) ? "gpu" : "other");
    }
    const blink = blinkByPid(evs, t0, t1);
    const seg = { declare: 0, page: 0, compositor: 0, gpu: 0, other: 0 };
    const threads = [];
    for (const t of threadDelta(th0, th1)) {
      const k = kind.get(t.pid);
      if (k !== "renderer" && k !== "gpu") continue;   // the browser, network and other utility processes
      let rl = role(k, t.name, renderer);
      if (rl === "main") {
        const b = Math.min(t.ms, blink.get(t.pid) ?? 0);
        seg.page += b; seg.declare += t.ms - b;
      } else seg[rl] += t.ms;
      threads.push({ name: `${t.name || "unnamed"} (${k === "gpu" ? "GPU process" : "renderer"})`, ms: +t.ms.toFixed(2) });
    }
    threads.sort((a, b) => b.ms - a.ms);
    const ws = windowServer(m1), wsMs = ws ? cpuMs(m0, m1, [ws]) : 0;
    for (const k in seg) seg[k] = +seg[k].toFixed(2);
    seg.windowserver = +Math.max(0, wsMs - wsIdle * (w1 - w0) / 1000).toFixed(2);
    r.seg = seg;
    r.windowMs = +(w1 - w0).toFixed(1);
    r.browserMs = +cpuMs(m0, m1, [pid]).toFixed(1);   // carries this harness's DevTools input: recorded apart
    r.wsRawMs = +wsMs.toFixed(1);
    r.wsIdlePerSec = +wsIdle.toFixed(1);
    r.threads = threads.slice(0, 10);
    if (errors.length) r.pageErrors = errors.slice(0, 3);
  } catch (e) { r.error = String(e.message ?? e); }
  finally { if (c) await closeChrome(c); }
  return r;
}
