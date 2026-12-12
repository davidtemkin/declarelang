// Typing into a long multi-line field sized to its text, per runtime: each keystroke traced from
// key press to the last paint (a letter, then a line break, at the end of the note).
//   node bench/harness/notes.mjs [--fw declare,om] [--runs 3] [--text "hello"]
import { serve, chrome, quiet, heapMB, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "declare,om").split(","), RUNS = Number(opt("--runs", "3")), TEXT = opt("--text", "hello");
const { server, base } = await serve();
const browser = await chrome();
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
    const letters = [], breaks = [], boots = [];
    let mem = null;
    for (let r = 0; r < RUNS; r++) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1024, height: 900 });
      const t0 = Date.now();
      await page.goto(`${base}/notes/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction(() => document.querySelector("textarea") !== null && /characters/.test(document.body.innerText), { timeout: 60000 });
      boots.push(Date.now() - t0);
      await quiet(page, 400);
      if (r === 0) mem = await heapMB(page);
      await page.focus("textarea");
      await page.evaluate(() => { const t = document.querySelector("textarea"); t.setSelectionRange(t.value.length, t.value.length); });
      await quiet(page, 200);
      for (const ch of TEXT) { const k = await keyTraced(page, () => page.keyboard.press(ch)); if (k) letters.push(k); }
      const k = await keyTraced(page, () => page.keyboard.press("Enter")); if (k) breaks.push(k);
      await page.close();
    }
    const m = (xs, f) => median(xs.map(f)).toFixed(1);
    console.log(`notes ${fw.padEnd(8)} boot ${median(boots)} ms · heap ${mem.heap.toFixed(1)} MB · letter ${m(letters, (x) => x.total)} ms (script ${m(letters, (x) => x.script)}) · line break ${m(breaks, (x) => x.total)} ms (script ${m(breaks, (x) => x.script)})`);
  }
} finally { await browser.close(); server.close(); }
