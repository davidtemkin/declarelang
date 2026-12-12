// Cold load, the current runtime vs the kernel-first runtime, both built by declarec (pages
// bench/dist/apps/<app>/ and bench/dist/kc/<app>/). Chrome's own counters for the page's
// renderer (CDP Performance.getMetrics), read once the page has come to rest: the time it
// spent compiling and running script, on style and layout, and all its tasks; and when the
// first contentful paint came. Medians of --runs, the two builds alternating.
//   node bench/harness/kcload.mjs [--runs 7] [app …]
import { serve, chrome, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const RUNS = Number(argv[argv.indexOf("--runs") + 1] || 7);
const apps = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--runs");
const { server, base } = await serve(); const br = await chrome();
try {
  for (const app of apps) {
    const res = { current: [], core: [] };
    for (let r = 0; r < RUNS; r++) for (const [which, url] of [["current", `apps/${app}/`], ["core", `kc/${app}/`]]) {
      const p = await br.newPage(); await p.setCacheEnabled(false); await p.setViewport({ width: 1280, height: 800 });
      const s = await p.createCDPSession(); await s.send("Performance.enable", { timeDomain: "threadTicks" });
      await p.goto(`${base}/${url}`, { waitUntil: "load" });
      await new Promise((r) => setTimeout(r, 2500));
      const m = Object.fromEntries((await s.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
      const fcp = await p.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1);
      res[which].push({ fcp, script: m.ScriptDuration * 1000, style: m.RecalcStyleDuration * 1000, layout: m.LayoutDuration * 1000, task: m.TaskDuration * 1000, heap: m.JSHeapUsedSize / 1048576 });
      await p.close();
    }
    const f = (v) => v.toFixed(1).padStart(6);
    for (const w of ["current", "core"]) {
      const o = Object.fromEntries(Object.keys(res[w][0]).map((n) => [n, median(res[w].map((x) => x[n]))]));
      console.log(`${app.padEnd(10)} ${w.padEnd(8)} FCP ${f(o.fcp)} ms   all tasks ${f(o.task)}   script ${f(o.script)}   style ${f(o.style)}   layout ${f(o.layout)} ms   heap ${f(o.heap)} MB   (n=${RUNS})`);
    }
  }
} finally { await br.close(); server.close(); }
