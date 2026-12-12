// Typing into a filter, per framework: each keystroke traced from key press to the
// last paint, then the sort button, then clearing the field.
//   node bench/harness/typing.mjs <case> [--fw …] [--runs 3] [--text "lovel"]
import { serve, chrome, quiet, clickText, traced, heapMB, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const cs = argv[0];
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "solid,svelte,react,declare").split(","), RUNS = Number(opt("--runs", "3")), TEXT = opt("--text", "lovel");
const { server, base } = await serve();
const browser = await chrome();
// a keystroke's start is its keydown dispatch
const keyTraced = async (page, act) => {
  await page.tracing.start({ categories: ["devtools.timeline", "v8"] });
  await act();
  await quiet(page, 300);
  const ev = JSON.parse(Buffer.from(await page.tracing.stop()).toString("utf8")).traceEvents;
  const kd = ev.filter((e) => e.name === "EventDispatch" && e.args?.data?.type === "keydown");
  if (!kd.length) return null;
  const { pid, tid, ts } = kd[0];
  const main = ev.filter((e) => e.pid === pid && e.tid === tid && e.ph === "X" && e.ts >= ts);
  const paints = main.filter((e) => e.name === "Commit" || e.name === "Paint");
  const end = Math.max(...paints.map((e) => e.ts + e.dur));
  let script = 0, until = -1;
  for (const e of main.filter((e) => ["EventDispatch", "FunctionCall", "FireAnimationFrame", "TimerFire", "RunMicrotasks"].includes(e.name) && e.ts <= end).sort((a, b) => a.ts - b.ts)) {
    const s = Math.max(e.ts, until), f = e.ts + e.dur; if (f > s) { script += f - s; until = f; } }
  return { total: (end - ts) / 1000, script: script / 1000 };
};
try {
  for (const fw of FWS) {
    const per = [], sorts = [], clears = [], boots = [];
    let mem = null;
    for (let r = 0; r < RUNS; r++) {
      const page = await browser.newPage();
      const t0 = Date.now();
      await page.goto(`${base}/${cs}/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction(() => /\d+ shown/.test(document.body.innerText) && document.querySelectorAll("body *").length > 5000, { timeout: 60000 });
      boots.push(Date.now() - t0);
      await quiet(page, 400);
      if (r === 0) mem = await heapMB(page);
      const box = await page.evaluate(() => { const r = document.querySelector("input").getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; });
      await page.mouse.click(box.x, box.y); await quiet(page, 200);
      const keys = [];
      for (const ch of TEXT) keys.push(await keyTraced(page, () => page.keyboard.press(ch)));
      per.push(keys.map((k) => k?.total ?? NaN));
      // clear the query (one keystroke per character), then sort the full list
      for (let i = 0; i < TEXT.length - 1; i++) { await page.keyboard.press("Backspace"); await quiet(page, 50); }
      clears.push(await keyTraced(page, () => page.keyboard.press("Backspace")));
      sorts.push(await traced(page, () => clickText(page, /^Sort by amount$/)));
      await page.close();
    }
    const keyMed = TEXT.split("").map((_, i) => median(per.map((p) => p[i])));
    console.log(`${cs} ${fw.padEnd(8)} boot ${median(boots)} ms · heap ${mem.heap.toFixed(1)} MB · ${mem.elements} el · keys ${keyMed.map((x) => x.toFixed(0)).join("/")} ms · back to all ${median(clears.map((c) => c?.total)).toFixed(0)} ms (script ${median(clears.map((c) => c?.script)).toFixed(0)}) · sort ${median(sorts.map((s) => s?.total)).toFixed(0)} ms (script ${median(sorts.map((s) => s?.script)).toFixed(0)})`);
  }
} finally { await browser.close(); server.close(); }
