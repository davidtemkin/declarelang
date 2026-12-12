// Motion and layout cases, driven the same way for every framework.
//
//   reorder, expand — press the control, follow one element's place every frame until it rests.
//     Reports click → first moved frame, the motion's length, its frame intervals (p50, p95,
//     over 20 ms), and the main thread's time from the press to rest (and per motion frame).
//     expand runs open then close, reported separately.
//   resize — the app runs in a same-origin iframe the host page widens and narrows every frame,
//     1280 → 700 → 1280 px over --secs (a window resize, as far as the app can tell). Reports
//     frame intervals, per-frame script/style/layout/paint, and frames where the app's layout
//     had not caught up with the width it was given ("stale").
//
//   node bench/harness/motion.mjs <reorder|expand|resize> [--fw declare-base,react] [--runs 3] [--secs 3] [--cpu 1]
//   node bench/harness/motion.mjs <case> --shots <dir>     a mid-motion screenshot per framework (untimed)
import { serve, chrome, quiet, findAll, clickText, median } from "./lib.mjs";

const argv = process.argv.slice(2);
const cs = argv[0];
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "declare-base,react").split(",");
const CPU = Number(opt("--cpu", "1")), DUMP = argv.includes("--dump");
const RUNS = Number(opt("--runs", "3")), SECS = Number(opt("--secs", "3")), SHOTS = opt("--shots", null);
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN; };

const KIND = { FunctionCall: "script", FireAnimationFrame: "script", EventDispatch: "script", TimerFire: "script", RunMicrotasks: "script",
  "V8.Execute": "script", MinorGC: "script", MajorGC: "script",
  UpdateLayoutTree: "style", Layout: "layout", Paint: "paint", PrePaint: "paint", Layerize: "paint", Commit: "paint" };
/** Main-thread time by kind, outermost events only, inside [from, to] (trace µs). */
function busy(events, pid, tid, from, to) {
  const out = { script: 0, style: 0, layout: 0, paint: 0 }, ends = {};
  for (const e of events.filter((x) => x.ph === "X" && x.pid === pid && x.tid === tid && KIND[x.name]).sort((a, b) => a.ts - b.ts)) {
    const k = KIND[e.name], s = Math.max(e.ts, ends[k] ?? -1, from), f = Math.min(e.ts + (e.dur ?? 0), to);
    if (f > s) { out[k] += (f - s) / 1000; ends[k] = e.ts + (e.dur ?? 0); }
  }
  return out;
}

const SPEC = {
  reorder: { ready: /^Reorder$/, steps: [{ name: "reorder", press: /^Reorder$/, track: "ada.torvalds416@example.com" }] },
  expand: { ready: /^Item 6 ·/, steps: [{ name: "open", press: /^Item 6 ·/, track: /^Item 6 ·/ }, { name: "close", press: /^Item 6 ·/, track: /^Item 6 ·/ }] },
};

/** Follow `track` (exact text or a pattern, the first leaf showing it) after every frame:
 *  its top, the frame's time, and the time of the last click. */
async function follow(page, track) {
  await page.evaluate((src, flags) => {
    const re = new RegExp(src, flags);
    const el = [...document.querySelectorAll("body *")].find((e) => e.childElementCount === 0 && re.test((e.textContent ?? "").trim()));
    window.__s = []; window.__click = 0; window.__stop = false;
    let ran = 0;
    addEventListener("click", (e) => { window.__click = e.timeStamp; ran = performance.now(); }, { capture: true });
    const ch = new MessageChannel();
    let t = 0;
    // a read taken after the click handler ran, for a frame that began before it, is not that
    // frame's picture: drop it
    ch.port1.onmessage = () => { if (!(ran > t)) window.__s.push({ t, top: el.getBoundingClientRect().top }); };
    const f = (now) => { t = now; ch.port2.postMessage(0); if (!window.__stop) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  }, track instanceof RegExp ? track.source : `^${track.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, track instanceof RegExp ? track.flags : "");
}

async function step(page, s) {
  await follow(page, s.track);
  await quiet(page, 200);
  await page.tracing.start({ categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8"] });
  await clickText(page, s.press);
  await new Promise((r) => setTimeout(r, 1500));
  const { samples, click } = await page.evaluate(() => { window.__stop = true; return { samples: window.__s, click: window.__click }; });
  const tr = JSON.parse(Buffer.from(await page.tracing.stop()).toString("utf8")).traceEvents;
  const base = samples.filter((x) => x.t <= click).at(-1)?.top ?? samples[0].top;
  const after = samples.filter((x) => x.t > click);
  const i0 = after.findIndex((x) => Math.abs(x.top - base) > 0.5);
  if (i0 < 0) throw new Error(`${s.name}: the tracked element never moved`);
  let i1 = i0; for (let i = i0 + 1; i < after.length; i++) if (Math.abs(after[i].top - after[i - 1].top) > 0.01) i1 = i;
  const start = after[i0].t, end = after[i1].t;
  if (DUMP) console.log(s.name, after.slice(0, i1 + 3).map((x) => `${(x.t - click).toFixed(0)}:${x.top.toFixed(0)}`).join(" "));
  // intervals of the frames that showed the motion, from the frame before it began
  const frames = after.slice(Math.max(0, i0 - 1), i1 + 1).map((x) => x.t);
  const iv = frames.slice(1).map((t, i) => t - frames[i]);
  // trace: the click's dispatch is the origin; perf times map onto it by offset
  const cd = tr.find((e) => e.name === "EventDispatch" && e.args?.data?.type === "click");
  const md = tr.find((e) => e.name === "EventDispatch" && e.args?.data?.type === "mousedown") ?? cd;
  const { pid, tid } = cd;
  const toTs = (t) => cd.ts + (t - click) * 1000;
  const all = busy(tr, pid, tid, md.ts, toTs(end) + 17000);
  const mo = busy(tr, pid, tid, toTs(start) - 17000, toTs(end));
  const n = Math.max(1, iv.length);
  return { latency: start - click, duration: end - start, frames: iv.length, p50: pct(iv, 0.5), p95: pct(iv, 0.95), max: Math.max(...iv),
    over20: iv.filter((x) => x > 20).length, script: all.script, style: all.style, layout: all.layout, paint: all.paint,
    scriptPF: mo.script / n, stylePF: mo.style / n, layoutPF: mo.layout / n, paintPF: mo.paint / n };
}

const HOST = (src) => `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;overflow:hidden}</style></head>
<body><iframe id="f" src="${src}" style="border:0;display:block;width:1280px;height:900px"></iframe></body></html>`;

async function resizeRun(page, base, fw) {
  await page.setRequestInterception(true);
  page.on("request", (r) => r.url().endsWith("/__host") ? r.respond({ status: 200, contentType: "text/html", body: HOST(`/resize/${fw}/`) }) : r.continue());
  await page.goto(`${base}/__host`, { waitUntil: "load" });
  const frame = () => page.frames().find((f) => f.url().includes(`/resize/${fw}/`));
  await page.waitForFunction(() => { const d = document.getElementById("f").contentDocument; return d && [...d.querySelectorAll("body *")].some((e) => e.childElementCount === 0 && e.textContent.trim() === "Overview"); }, { timeout: 30000 });
  await quiet(frame(), 300);
  const title = (await import("../shared/motion.js")).dashboard().items[0].title;
  await page.tracing.start({ categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8"] });
  const out = await page.evaluate((secs, title) => new Promise((done) => {
    const f = document.getElementById("f"), d = f.contentDocument;
    // the list's copy of the title (the rightmost: a nav label can share the words)
    const el = () => [...d.querySelectorAll("body *")].filter((e) => e.childElementCount === 0 && e.textContent.trim() === title)
      .sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left)[0];
    // The width for each frame is set in a task between frames, with the host's layout forced, so
    // the frame begins with the iframe at its new size and the app's resize steps run in it, as
    // they do for a window the person drags. After each frame: where the list's first title sits,
    // against where that width puts it (W − 268).
    const s = []; let t0 = 0, t = 0, cur = 1280, last = false;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      const e = el(); s.push({ t, w: cur, left: e ? e.getBoundingClientRect().left : NaN });
      const p = (t + 16.7 - t0) / (secs * 1000);
      if (last) { f.style.width = "1280px"; done({ s }); return; }
      if (p >= 1) last = true;
      cur = p >= 1 ? 1280 : Math.round(1280 - 580 * (1 - Math.cos(2 * Math.PI * p)) / 2);
      f.style.width = cur + "px"; f.getBoundingClientRect();
      requestAnimationFrame(tick);
    };
    const tick = (now) => { if (!t0) t0 = now; t = now; ch.port2.postMessage(0); };
    requestAnimationFrame(tick);
  }), SECS, title);
  const tr = JSON.parse(Buffer.from(await page.tracing.stop()).toString("utf8")).traceEvents;
  const s = out.s, iv = s.slice(1).map((x, i) => x.t - s[i].t);
  const stale = s.filter((x) => !(Math.abs(x.left - (x.w - 268)) <= 1.5)).length;
  // the renderer main thread: the one that ran our animation frames
  const raf = tr.filter((e) => e.name === "FireAnimationFrame");
  const { pid, tid } = raf[0];
  const ts = raf.map((e) => e.ts), from = Math.min(...ts), to = Math.max(...ts);
  const b = busy(tr, pid, tid, from, to + 16000);
  const n = iv.length;
  return { frames: n, fps: n / SECS, p50: pct(iv, 0.5), p95: pct(iv, 0.95), max: Math.max(...iv), over20: iv.filter((x) => x > 20).length,
    stale, scriptPF: b.script / n, stylePF: b.style / n, layoutPF: b.layout / n, paintPF: b.paint / n };
}

const { server, base } = await serve();
const browser = await chrome();
/** A fresh page, slowed `--cpu` times. */
async function newPage() {
  const page = await browser.newPage();
  if (CPU > 1) { const c = await page.createCDPSession(); await c.send("Emulation.setCPUThrottlingRate", { rate: CPU }); }
  return page;
}
try {
  if (SHOTS) {
    const { mkdirSync } = await import("node:fs"); mkdirSync(SHOTS, { recursive: true });
    for (const fw of FWS) {
      const page = await browser.newPage();
      if (cs === "resize") {
        await page.setRequestInterception(true);
        page.on("request", (r) => r.url().endsWith("/__host") ? r.respond({ status: 200, contentType: "text/html", body: HOST(`/resize/${fw}/`) }) : r.continue());
        await page.goto(`${base}/__host`, { waitUntil: "load" });
        await new Promise((r) => setTimeout(r, 1500));
        // narrow it by steps, as the run does, to 900 px, and picture it
        for (let w = 1280; w >= 900; w -= 20) await page.evaluate((w) => new Promise((r) => { document.getElementById("f").style.width = w + "px"; requestAnimationFrame(() => r()); }), w);
        await page.screenshot({ path: `${SHOTS}/${cs}-${fw}-900.png` });
      } else {
        await page.goto(`${base}/${cs}/${fw}/`, { waitUntil: "load" });
        await page.waitForFunction((src) => [...document.querySelectorAll("body *")].some((e) => e.childElementCount === 0 && new RegExp(src).test(e.textContent.trim())), { timeout: 30000 }, SPEC[cs].ready.source);
        await quiet(page, 300);
        for (const s of SPEC[cs].steps) {
          await clickText(page, s.press);
          await new Promise((r) => setTimeout(r, 180));
          await page.screenshot({ path: `${SHOTS}/${cs}-${s.name}-${fw}-mid.png` });
          await new Promise((r) => setTimeout(r, 1200));
          await page.screenshot({ path: `${SHOTS}/${cs}-${s.name}-${fw}-end.png` });
        }
      }
      await page.close();
    }
  } else if (cs === "resize") {
    for (const fw of FWS) {
      const runs = [];
      for (let r = 0; r < RUNS; r++) { const page = await newPage(); runs.push(await resizeRun(page, base, fw)); await page.close(); }
      const m = (k) => median(runs.map((x) => x[k]));
      console.log(`resize cpu${CPU} ${fw.padEnd(13)} fps ${m("fps").toFixed(0).padStart(3)}  interval p50 ${m("p50").toFixed(1)} p95 ${m("p95").toFixed(1)} max ${m("max").toFixed(1)} ms  >20ms ${m("over20")}  stale ${m("stale")}/${m("frames")}  per frame: script ${m("scriptPF").toFixed(2)} style ${m("stylePF").toFixed(2)} layout ${m("layoutPF").toFixed(2)} paint ${m("paintPF").toFixed(2)} ms`);
    }
  } else {
    for (const fw of FWS) {
      const res = {};
      for (let r = 0; r < RUNS; r++) {
        const page = await newPage();
        await page.goto(`${base}/${cs}/${fw}/`, { waitUntil: "load" });
        await page.waitForFunction((src) => [...document.querySelectorAll("body *")].some((e) => e.childElementCount === 0 && new RegExp(src).test(e.textContent.trim())), { timeout: 30000 }, SPEC[cs].ready.source);
        await quiet(page, 500);
        for (const s of SPEC[cs].steps) (res[s.name] ??= []).push(await step(page, s));
        await page.close();
      }
      for (const [name, runs] of Object.entries(res)) {
        const m = (k) => median(runs.map((x) => x[k]));
        console.log(`${name.padEnd(8)} cpu${CPU} ${fw.padEnd(13)} click→motion ${m("latency").toFixed(1)} ms  motion ${m("duration").toFixed(0)} ms / ${m("frames")} frames  interval p50 ${m("p50").toFixed(1)} p95 ${m("p95").toFixed(1)} max ${m("max").toFixed(1)}  >20ms ${m("over20")}  ` +
          `press→rest: script ${m("script").toFixed(1)} style ${m("style").toFixed(1)} layout ${m("layout").toFixed(1)} paint ${m("paint").toFixed(1)} ms  per motion frame: script ${m("scriptPF").toFixed(2)} style ${m("stylePF").toFixed(2)} layout ${m("layoutPF").toFixed(2)} paint ${m("paintPF").toFixed(2)}`);
      }
    }
  }
} finally { await browser.close(); server.close(); }
