// A sustained workload, per framework: press Start, record `--secs` of frames, press Stop.
// Reports the frame intervals the page saw (p50, p95, over 20 ms, frames shown) and
// the main thread's time in the trace, per frame.
//
//   node bench/harness/frames.mjs <case> [--fw declare,react,…] [--secs 3] [--runs 3] [--cpu 1]
import { serve, chrome, quiet, clickText, median } from "./lib.mjs";

const argv = process.argv.slice(2);
const cs = argv[0];
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "solid,svelte,react,declare").split(",");
const SECS = Number(opt("--secs", "3")), RUNS = Number(opt("--runs", "3")), CPU = Number(opt("--cpu", "1"));

const { server, base } = await serve();
const browser = await chrome();
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
try {
  for (const fw of FWS) {
    const runs = [];
    for (let r = 0; r < RUNS; r++) {
      const page = await browser.newPage();
      if (CPU > 1) { const c = await page.createCDPSession(); await c.send("Emulation.setCPUThrottlingRate", { rate: CPU }); }
      await page.goto(`${base}/${cs}/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction(() => [...document.querySelectorAll("body *")].some((e) => e.textContent.trim() === "Start" && e.childElementCount === 0), { timeout: 30000 });
      await quiet(page, 300);
      await page.tracing.start({ categories: ["devtools.timeline", "v8"] });
      await page.evaluate(() => { window.__iv = []; let last = performance.now(); const f = (t) => { window.__iv.push(t - last); last = t; window.__raf = requestAnimationFrame(f); }; window.__raf = requestAnimationFrame(f); });
      await clickText(page, /^Start$/);
      await new Promise((res) => setTimeout(res, SECS * 1000));
      const iv = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__iv.slice(2); });
      const tr = JSON.parse(Buffer.from(await page.tracing.stop()).toString("utf8")).traceEvents;
      await clickText(page, /^Stop$/);
      const main = tr.find((e) => e.name === "EventDispatch");
      const busy = { script: 0, style: 0, layout: 0, paint: 0 };
      const kind = { FunctionCall: "script", FireAnimationFrame: "script", EventDispatch: "script", TimerFire: "script", RunMicrotasks: "script",
        UpdateLayoutTree: "style", Layout: "layout", Paint: "paint", PrePaint: "paint", Layerize: "paint", Commit: "paint" };
      // outermost only, per kind
      const ends = {};
      for (const e of tr.filter((x) => x.ph === "X" && main && x.pid === main.pid && x.tid === main.tid && kind[x.name]).sort((a, b) => a.ts - b.ts)) {
        const k = kind[e.name], s = Math.max(e.ts, ends[k] ?? -1), f = e.ts + (e.dur ?? 0);
        if (f > s) { busy[k] += (f - s) / 1000; ends[k] = f; }
      }
      const n = iv.length;
      runs.push({ frames: n, fps: n / SECS, p50: pct(iv, 0.5), p95: pct(iv, 0.95), over20: iv.filter((x) => x > 20).length,
        scriptPerFrame: busy.script / n, stylePerFrame: busy.style / n, layoutPerFrame: busy.layout / n, paintPerFrame: busy.paint / n });
      await page.close();
    }
    const m = (k) => median(runs.map((x) => x[k]));
    console.log(`${cs} ${fw.padEnd(8)} fps ${m("fps").toFixed(0).padStart(4)}  interval p50 ${m("p50").toFixed(1)} p95 ${m("p95").toFixed(1)} ms  >20ms ${m("over20")}  per frame: script ${m("scriptPerFrame").toFixed(2)} style ${m("stylePerFrame").toFixed(2)} layout ${m("layoutPerFrame").toFixed(2)} paint ${m("paintPerFrame").toFixed(2)} ms`);
  }
} finally { await browser.close(); server.close(); }
