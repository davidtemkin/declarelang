// What the page thread would do in worker mode, measured: record every DOM write
// Declare makes during an interaction, then replay that op stream in a page with no
// Declare, the ops arriving from a real worker by postMessage. The replay's page-thread
// time is worker mode's page-thread cost (a floor: a real applier also reports facts
// back); Declare's own page-thread time today is beside it.
//   node bench/harness/worker-sim/run.mjs <dist path> --click "<label>" [--before "<label>"] [--runs 5] [--frames]
import { readFileSync } from "node:fs";
import { serve, chrome, quiet, clickText, traced, median } from "../lib.mjs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const target = argv[0], click = opt("--click"), before = opt("--before", null), RUNS = Number(opt("--runs", "5"));
const esc = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const recorder = readFileSync(new URL("./recorder.js", import.meta.url), "utf8");
const replayHtml = readFileSync(new URL("./replay.html", import.meta.url), "utf8");
const { server, base } = await serve(); const browser = await chrome();
const today = [], replay = [], sizes = [];
try {
  for (let r = 0; r < RUNS; r++) {
    // 1. Declare, recorded
    const p = await browser.newPage();
    await p.evaluateOnNewDocument(recorder);
    await p.goto(`${base}/${target}/`, { waitUntil: "load" }); await quiet(p, 500);
    if (before) { await clickText(p, esc(before)); await quiet(p, 400); }
    const snapshot = await p.evaluate(() => window.__rec.snapshot());
    await p.evaluate(() => { window.__rec.ops = []; window.__rec.on = true; });
    today.push(await traced(p, () => clickText(p, esc(click))));
    const ops = await p.evaluate(() => { window.__rec.on = false; return window.__rec.ops; });
    const shape = await p.evaluate(() => ({ el: document.body.querySelectorAll("*").length, text: document.body.innerText.length }));
    await p.close();
    sizes.push({ ops: ops.length, bytes: JSON.stringify(ops).length });
    // 2. the replay: the snapshot, a worker holding the ops, a button that asks for them
    const q = await browser.newPage();
    await q.setContent(replayHtml);
    await q.evaluate((html, ops) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      for (const sc of doc.querySelectorAll("script")) sc.remove();   // the page as it stood, styles and all, but none of its code
    document.head.replaceWith(document.importNode(doc.head, true));
    document.body.replaceWith(document.importNode(doc.body, true));
      window.__nodes = new Map();
      for (const e of document.querySelectorAll("[data-rid]")) window.__nodes.set(+e.getAttribute("data-rid"), e);
      const w = new Worker(URL.createObjectURL(new Blob([`let ops = null; onmessage = (e) => { if (e.data.ops) ops = e.data.ops; else postMessage(ops); };`], { type: "text/javascript" })));
      w.postMessage({ ops });
      w.onmessage = (e) => window.__apply(e.data);
      const b = document.createElement("button"); b.textContent = "Replay"; b.style.cssText = "position:fixed;right:4px;bottom:4px;z-index:99999";
      b.onclick = () => w.postMessage({ go: true });
      document.body.appendChild(b);
    }, snapshot, ops);
    await quiet(q, 300);
    replay.push(await traced(q, () => clickText(q, /^Replay$/)));
    const shape2 = await q.evaluate(() => ({ el: document.body.querySelectorAll("*").length - 1, text: document.body.innerText.length - "Replay".length - 1 }));
    if (r === 0) console.log(`  check: Declare's page ${shape.el} elements, ${shape.text} chars of text · replayed ${shape2.el} elements, ${shape2.text} chars`);
    await q.close();
  }
} finally { await browser.close(); server.close(); }
const m = (xs, k) => median(xs.map((x) => x[k]));
const busy = (xs) => median(xs.map((x) => x.script + x.style + x.layout + x.paint));
console.log(`${target} · ${click}: ${sizes[0].ops} DOM ops (${(sizes[0].bytes / 1024).toFixed(0)} KB as JSON)`);
console.log(`  today, Declare on the page thread: total ${m(today, "total").toFixed(1)} ms · busy ${busy(today).toFixed(1)} (script ${m(today, "script").toFixed(1)}, style ${m(today, "style").toFixed(1)}, layout ${m(today, "layout").toFixed(1)}, paint ${m(today, "paint").toFixed(1)})`);
console.log(`  worker mode, the page thread's share (replay from a worker): total ${m(replay, "total").toFixed(1)} ms · busy ${busy(replay).toFixed(1)} (script ${m(replay, "script").toFixed(1)}, style ${m(replay, "style").toFixed(1)}, layout ${m(replay, "layout").toFixed(1)}, paint ${m(replay, "paint").toFixed(1)})`);
