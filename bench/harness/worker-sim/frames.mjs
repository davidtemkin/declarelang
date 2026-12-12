// Worker mode, frame by frame: record each animation frame's DOM ops while a running
// workload runs, then replay them one frame per requestAnimationFrame, each frame's batch
// sent from a worker. Reports the page thread's busy time per frame in the replay (worker
// mode's page side), beside the page thread's per-frame time today, and Declare's own
// script per frame (worker mode's worker side, less the DOM writes that move to the page).
//   node bench/harness/worker-sim/frames.mjs <dist path> [--start Start] [--ms 3000]
import { readFileSync } from "node:fs";
import { serve, chrome, quiet, clickText } from "../lib.mjs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const target = argv[0], start = opt("--start", "Start"), MS = Number(opt("--ms", "3000"));
const recorder = readFileSync(new URL("./recorder.js", import.meta.url), "utf8");
const replayHtml = readFileSync(new URL("./replay.html", import.meta.url), "utf8");
const busyOf = (ev) => {
  const kinds = { FunctionCall: "script", FireAnimationFrame: "script", EventDispatch: "script", TimerFire: "script", RunMicrotasks: "script",
    UpdateLayoutTree: "style", Layout: "layout", Paint: "paint", PrePaint: "paint", Layerize: "paint", Commit: "paint" };
  const main = ev.find((e) => e.name === "FireAnimationFrame") ?? ev.find((e) => e.name === "FunctionCall");
  const b = { script: 0, style: 0, layout: 0, paint: 0 }, ends = {};
  for (const e of ev.filter((x) => x.ph === "X" && main && x.pid === main.pid && x.tid === main.tid && kinds[x.name]).sort((a, c) => a.ts - c.ts)) {
    const k = kinds[e.name], s = Math.max(e.ts, ends[k] ?? -1), f = e.ts + e.dur; if (f > s) { b[k] += (f - s) / 1000; ends[k] = f; } }
  return b;
};
const { server, base } = await serve(); const browser = await chrome();
try {
  // today, with the recorder on (its cost is in today's script)
  const p = await browser.newPage();
  await p.evaluateOnNewDocument(recorder);
  await p.goto(`${base}/${target}/`, { waitUntil: "load" }); await quiet(p, 500);
  if (opt("--drag-role", null)) await p.waitForFunction((role) => document.querySelector(`[role=${role}]`) !== null, { timeout: 30000 }, opt("--drag-role")).then(() => quiet(p, 2500));
  const snapshot = await p.evaluate(() => window.__rec.snapshot());
  await p.tracing.start({ categories: ["devtools.timeline", "v8"] });
  await p.evaluate(() => { window.__rec.ops = []; window.__rec.frames = []; window.__rec.on = true; });
  if (opt("--drag-role", null)) {
    // a person's drag: press on the control, move across it over the window, release
    const box = await p.evaluate((role) => { const e = document.querySelector(`[role=${role}]`); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width }; }, opt("--drag-role"));
    await p.mouse.move(box.x + 2, box.y); await p.mouse.down();
    const steps = Math.round(MS / 16.7);
    for (let i = 1; i <= steps; i++) { await p.mouse.move(box.x + 2 + (box.w - 4) * i / steps, box.y); await new Promise((r) => setTimeout(r, 16)); }
    await p.mouse.up();
    await new Promise((r) => setTimeout(r, 800));
  } else {
    await clickText(p, new RegExp(`^${start}$`));
    await new Promise((r) => setTimeout(r, MS));
  }
  const { ops, frames } = await p.evaluate(() => { window.__rec.on = false; return { ops: window.__rec.ops, frames: window.__rec.frames }; });
  const todayB = busyOf(JSON.parse(Buffer.from(await p.tracing.stop()).toString("utf8")).traceEvents);
  await p.close();
  const batches = []; for (let i = 0; i < frames.length; i++) { const a = frames[i], z = frames[i + 1] ?? ops.length; if (z > a) batches.push(ops.slice(a, z)); }
  const n = batches.length;
  // replay: the worker sends one frame's batch per animation frame the page asks for
  const q = await browser.newPage();
  await q.setContent(replayHtml);
  await q.evaluate((html, batches) => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const sc of doc.querySelectorAll("script")) sc.remove();   // the page as it stood, styles and all, but none of its code
    document.head.replaceWith(document.importNode(doc.head, true));
    document.body.replaceWith(document.importNode(doc.body, true));
    window.__nodes = new Map();
    for (const e of document.querySelectorAll("[data-rid]")) window.__nodes.set(+e.getAttribute("data-rid"), e);
    const w = new Worker(URL.createObjectURL(new Blob([`let b = null, i = 0; onmessage = (e) => { if (e.data.batches) { b = e.data.batches; return; } if (i < b.length) postMessage(b[i++]); else postMessage(null); };`], { type: "text/javascript" })));
    w.postMessage({ batches });
    window.__done = new Promise((done) => {
      w.onmessage = (e) => { if (e.data === null) { done(); return; } window.__apply(e.data); requestAnimationFrame(() => w.postMessage({ next: true })); };
    });
    window.__go = () => w.postMessage({ next: true });
  }, snapshot, batches);
  await quiet(q, 300);
  await q.tracing.start({ categories: ["devtools.timeline", "v8"] });
  await q.evaluate(() => { window.__go(); return window.__done; });
  const replayB = busyOf(JSON.parse(Buffer.from(await q.tracing.stop()).toString("utf8")).traceEvents);
  await q.close();
  const f = (b) => Object.entries(b).map(([k, v]) => `${k} ${(v / n).toFixed(2)}`).join(", ");
  const today = (todayB.script + todayB.style + todayB.layout + todayB.paint) / n, page = (replayB.script + replayB.style + replayB.layout + replayB.paint) / n;
  const worker = Math.max(0, todayB.script / n - replayB.script / n);   // Declare's script, less what the page's apply now does
  console.log(`${target}: ${n} frames with DOM writes, ${(ops.length / n).toFixed(0)} ops a frame`);
  console.log(`  today, one thread: ${today.toFixed(2)} ms a frame (${f(todayB)})`);
  console.log(`  worker mode, page thread: ${page.toFixed(2)} ms a frame (${f(replayB)})`);
  console.log(`  worker mode, worker (Declare's script less the apply): ≈${worker.toFixed(2)} ms a frame`);
  console.log(`  a frame's critical path: today ${today.toFixed(2)} → worker mode max(${worker.toFixed(2)}, ${page.toFixed(2)}) = ${Math.max(worker, page).toFixed(2)} ms · work that fits in a 16.7 ms frame: ×${(16.7 / today).toFixed(1)} → ×${(16.7 / Math.max(worker, page)).toFixed(1)}`);
} finally { await browser.close(); server.close(); }
