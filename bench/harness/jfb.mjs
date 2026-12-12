// The js-framework-benchmark's keyed operations, per framework: a fresh page for each
// run, the setup clicks untimed, the measured click traced from press to last paint.
//
//   node bench/harness/jfb.mjs [--fw declare,react,…] [--runs 7] [--ops create1k,…] [--cpu 1]
import { serve, chrome, quiet, clickText, traced, heapMB, median } from "./lib.mjs";

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "vanilla,solid,svelte,vue,react,declare").split(",");
const RUNS = Number(opt("--runs", "7"));
const CPU = Number(opt("--cpu", "1"));

const CREATE = /^Create 1,000 rows$/, LOTS = /^Create 10,000 rows$/, ADD = /^Append 1,000 rows$/,
  UPDATE = /^Update every 10th row$/, CLEAR = /^Clear$/, SWAP = /^Swap Rows$/, LABEL = /^[a-z]+ [a-z]+ [a-z]+( !!!)*$/, REMOVE = /^×$/;

// name → [setup clicks, the measured click]
const OPS = {
  create1k: [[], [CREATE]],
  replace1k: [[CREATE], [CREATE]],
  update10th: [[CREATE], [UPDATE]],
  select: [[CREATE], [LABEL, 1]],
  swap: [[CREATE], [SWAP]],
  remove: [[CREATE], [REMOVE, 3]],
  create10k: [[], [LOTS]],
  append1k: [[CREATE], [ADD]],
  clear1k: [[CREATE], [CLEAR]],
  // as the official benchmark measures: five warm-up runs of the operation first
  create1kWarm: [[CREATE, CLEAR, CREATE, CLEAR, CREATE, CLEAR, CREATE, CLEAR, CREATE, CLEAR], [CREATE]],
  replace1kWarm: [[CREATE, CREATE, CREATE, CREATE, CREATE, CREATE], [CREATE]],
  update10thWarm: [[CREATE, UPDATE, UPDATE, UPDATE, UPDATE, UPDATE], [UPDATE]],
  swapWarm: [[CREATE, SWAP, SWAP, SWAP, SWAP, SWAP], [SWAP]],
  clear1kWarm: [[CREATE, CLEAR, CREATE, CLEAR, CREATE, CLEAR, CREATE, CLEAR, CREATE], [CLEAR]],
};
const ops = opt("--ops", Object.keys(OPS).join(",")).split(",");

const { server, base } = await serve();
const browser = await chrome();
const results = {};
try {
  for (const fw of FWS) {
    results[fw] = {};
    const fresh = async () => {
      const page = await browser.newPage();
      if (process.env.INIT_GLOBAL) await page.evaluateOnNewDocument((g) => { globalThis[g] = true; }, process.env.INIT_GLOBAL);
      if (CPU > 1) { const c = await page.createCDPSession(); await c.send("Emulation.setCPUThrottlingRate", { rate: CPU }); }
      await page.goto(`${base}/${process.env.CASE ?? "jfb"}/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction(() => [...document.querySelectorAll("body *")].some((e) => e.textContent.trim() === "Clear" && e.childElementCount === 0), { timeout: 30000 });
      await quiet(page, 200);
      return page;
    };
    for (const op of ops) {
      const [setup, [what, n = 0]] = OPS[op];
      const runs = [];
      for (let r = 0; r < RUNS; r++) {
        const page = await fresh();
        for (const s of setup) { await clickText(page, s); await quiet(page, 150); }
        if (op === "replace1kWarm") {
          // a series in one page, its median: one fixed iteration aliases with when the
          // collector runs (the 7th create took a major GC in one build and not another)
          const series = [];
          for (let k = 0; k < 7; k++) { series.push(await traced(page, () => clickText(page, what, n))); await quiet(page, 150); }
          series.sort((a, b) => a.script - b.script);
          runs.push(series[3]);
        } else
        runs.push(await traced(page, () => clickText(page, what, n)));
        await page.close();
      }
      const ok = runs.filter(Boolean);
      results[fw][op] = Object.fromEntries(["total", "script", "style", "layout", "paint", "gc", "busy", "idle", "frames", "firstFrame", "longest"].map((k) => [k, median(ok.map((x) => x[k]))]));
      const r = results[fw][op];
      console.log(`${fw.padEnd(8)} ${op.padEnd(11)} total ${r.total.toFixed(1).padStart(7)} ms  script ${r.script.toFixed(1).padStart(6)}  style ${r.style.toFixed(1).padStart(5)}  layout ${r.layout.toFixed(1).padStart(5)}  paint ${r.paint.toFixed(1).padStart(5)}  (n=${ok.length})`);
      if (process.env.JFB_FRAMES) console.log(`${"".padEnd(8)} ${"".padEnd(11)} busy  ${r.busy.toFixed(1).padStart(7)} ms  idle   ${r.idle.toFixed(1).padStart(6)}  gc    ${r.gc.toFixed(1).padStart(5)}  frames ${String(r.frames).padStart(3)}  shown at ${r.firstFrame.toFixed(1).padStart(6)} ms  longest task ${r.longest.toFixed(1).padStart(6)} ms`);
    }
    // memory: ready, with 1k rows, with 10k rows
    if (process.env.NOMEM) continue;
    const page = await fresh();
    const ready = await heapMB(page);
    await clickText(page, CREATE); await quiet(page, 300);
    const k1 = await heapMB(page);
    await clickText(page, LOTS); await quiet(page, 500);
    const k10 = await heapMB(page);
    await page.close();
    results[fw].memory = { ready, k1, k10 };
    console.log(`${fw.padEnd(8)} memory      ready ${ready.heap.toFixed(1)} MB · 1k ${k1.heap.toFixed(1)} MB (${k1.elements} el) · 10k ${k10.heap.toFixed(1)} MB (${k10.elements} el)`);
  }
} finally {
  await browser.close();
  server.close();
}
const { writeFileSync, mkdirSync } = await import("node:fs");
mkdirSync(new URL("../results/", import.meta.url), { recursive: true });
writeFileSync(new URL(`../results/jfb-cpu${CPU}-${Date.now()}.json`, import.meta.url), JSON.stringify(results, null, 1));
