// Cold load from a trace, the current runtime vs the kernel-first runtime (declarec builds:
// bench/dist/apps/<app>/, bench/dist/kc/<app>/). The page's own renderer, as the trace names it
// (the CommitLoad of its URL → its process), its main thread's top-level tasks in the first
// 3 s, by kind: script (with compile), style, layout, paint, GC, other. Medians of --runs, alternating.
// Every load is in a NEW browser with a NEW, empty profile (declare-cache/tmp/agent/profiles/):
// nothing V8 or the HTTP cache kept from an earlier load (compiled code, the script itself) helps.
//   node bench/harness/kcload2.mjs [--runs 7] [app …]   (KCLOAD_CUR / KCLOAD_CORE: other dist folders, a renderer's builds)
import { serve, chrome, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const RUNS = Number(argv[argv.indexOf("--runs") + 1] || 7);
const apps = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--runs");
const KIND = { FunctionCall: "script", EvaluateScript: "script", "v8.evaluateModule": "script", "v8.compile": "script", "v8.compileModule": "script", RunMicrotasks: "script", TimerFire: "script", FireAnimationFrame: "script", EventDispatch: "script", "V8.GCScavenger": "gc", MajorGC: "gc", MinorGC: "gc", "V8.GC_MC_BACKGROUND_MARKING": null,
  UpdateLayoutTree: "style", Layout: "layout", Paint: "paint", PrePaint: "paint", Layerize: "paint", Commit: "paint", ParseHTML: "html" };
import { mkdirSync, rmSync } from "node:fs";
const PROFILES = new URL("../../declare-cache/tmp/agent/profiles/", import.meta.url).pathname;
mkdirSync(PROFILES, { recursive: true });
let seq = 0;
const { server, base } = await serve();
try {
  for (const app of apps) {
    const res = { current: [], core: [] };
    for (let r = 0; r < RUNS; r++) for (const [which, url] of [["current", `${process.env.KCLOAD_CUR ?? "apps"}/${app}/`], ["core", `${process.env.KCLOAD_CORE ?? "kc"}/${app}/`]]) {
      const dir = `${PROFILES}${process.pid}-${++seq}`;
      const br = await chrome([`--user-data-dir=${dir}`]);
      const p = await br.newPage(); await p.setCacheEnabled(false); await p.setViewport({ width: 1280, height: 800 });
      await p.tracing.start({ categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8", "toplevel", "loading"] });
      await p.goto(`${base}/${url}`, { waitUntil: "load" });
      await new Promise((r) => setTimeout(r, 3000));
      const ev = JSON.parse(Buffer.from(await p.tracing.stop()).toString("utf8")).traceEvents;
      const fcp = await p.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1);
      await br.close();
      rmSync(dir, { recursive: true, force: true });   // a profile is used once: nothing to keep
      // the page's process: the frame the navigation committed in
      const nav = ev.filter((e) => e.name === "CommitLoad" && e.args?.data?.isMainFrame && String(e.args.data.url).includes(url));
      const pid = nav.length > 0 ? nav[nav.length - 1].pid : undefined;
      const tid = ev.find((e) => e.ph === "M" && e.name === "thread_name" && e.pid === pid && e.args?.name === "CrRendererMain")?.tid;
      if (pid === undefined || tid === undefined) { console.warn("no page thread", which, r); continue; }
      const t0 = nav[nav.length - 1].ts, until = t0 + 3_000_000;
      const mine = ev.filter((e) => e.pid === pid && e.tid === tid && e.ph === "X" && e.ts >= t0 && e.ts < until);
      const tasks = mine.filter((e) => e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask");
      const all = tasks.reduce((t, e) => t + e.dur, 0) / 1000;
      const k = { script: 0, style: 0, layout: 0, paint: 0, gc: 0, html: 0 }, ends = {};
      for (const e of mine.filter((x) => KIND[x.name]).sort((a, b) => a.ts - b.ts)) {
        const kind = KIND[e.name], s = Math.max(e.ts, ends[kind] ?? -1), fin = e.ts + e.dur; if (fin > s) { k[kind] += (fin - s) / 1000; ends[kind] = fin; }
      }
      const last = tasks.filter((e) => e.dur > 1000).reduce((m, e) => Math.max(m, (e.ts + e.dur - t0) / 1000), 0);
      // task time no event names (a page's own boot can run as a bare task, with no script event
      // around it): counted, so the parts add up to the whole
      const named = k.script + k.style + k.layout + k.paint + k.gc + k.html;
      res[which].push({ fcp, all, ...k, other: Math.max(0, all - named), last });
    }
    const f = (v) => v.toFixed(1).padStart(6);
    for (const w of ["current", "core"]) {
      if (res[w].length === 0) continue;
      const o = Object.fromEntries(Object.keys(res[w][0]).map((n) => [n, median(res[w].map((x) => x[n]))]));
      console.log(`${app.padEnd(10)} ${w.padEnd(8)} FCP ${f(o.fcp)}  all tasks ${f(o.all)}  script ${f(o.script)}  style ${f(o.style)}  layout ${f(o.layout)}  paint ${f(o.paint)}  gc ${f(o.gc)}  other ${f(o.other)}  last long task ends ${f(o.last)} ms  (n=${res[w].length})`);
    }
  }
} finally { server.close(); }
