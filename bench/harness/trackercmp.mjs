// The tracker on the object model and on the kernel-first core: the same gestures,
// page-thread busy (script + style + layout + paint) from Chrome's trace, medians.
//   node bench/harness/trackercmp.mjs [--runs 3]
import { serve, chrome, quiet, clickText } from "./lib.mjs";
const RUNS = Number(process.argv[process.argv.indexOf("--runs") + 1] || 3);
const PAGES = { old: process.env.TRK_OLD ?? "apps/tracker/", core: process.env.TRK_CORE ?? "tracker/core/" };
const busy = (ev) => {
  const kinds = { FunctionCall: "script", EvaluateScript: "script", FireAnimationFrame: "script", EventDispatch: "script", TimerFire: "script", RunMicrotasks: "script", v8: "script", UpdateLayoutTree: "style", Layout: "layout", Paint: "paint", PrePaint: "paint", Layerize: "paint", Commit: "paint" };
  const f = ev.find((e) => e.name === "FunctionCall" || e.name === "EventDispatch" || e.name === "EvaluateScript");
  const b = { script: 0, style: 0, layout: 0, paint: 0 }, ends = {};
  for (const e of ev.filter((x) => x.ph === "X" && x.pid === f?.pid && x.tid === f?.tid && kinds[x.name]).sort((a, c) => a.ts - c.ts)) {
    const k = kinds[e.name], s = Math.max(e.ts, ends[k] ?? -1), fin = e.ts + e.dur; if (fin > s) { b[k] += (fin - s) / 1000; ends[k] = fin; }
  }
  return b;
};
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const sum = (b) => b.script + b.style + b.layout + b.paint;
const SCEN = {
  boot: async (p, url, base) => { await p.tracing.start({ categories: ["devtools.timeline", "v8"] }); await p.goto(`${base}/${url}`, { waitUntil: "load" }); await quiet(p, 2500); },
  filter: async (p) => { await p.tracing.start({ categories: ["devtools.timeline", "v8"] }); for (const l of ["Blocked", "Blocked", "Open", "Open"]) { await clickText(p, new RegExp(`^${l}$`)); await quiet(p, 400); } },
  load100k: async (p) => { await p.tracing.start({ categories: ["devtools.timeline", "v8"] }); await clickText(p, /^100K$/); await quiet(p, 3000); },
  load1M: async (p) => { await p.tracing.start({ categories: ["devtools.timeline", "v8"] }); await clickText(p, /^1M$/); await quiet(p, 12000); },
    scroll: async (p) => { await p.tracing.start({ categories: ["devtools.timeline", "v8"] }); await p.mouse.move(400, 500); for (let i = 0; i < 30; i++) { await p.mouse.wheel({ deltaY: 300 }); await new Promise((r) => setTimeout(r, 50)); } await quiet(p, 800); },
};
const { server, base } = await serve(); const br = await chrome();
try {
  const only = process.argv.slice(2).filter((x) => !x.startsWith("--") && !/^\d+$/.test(x));
  for (const [name, run] of Object.entries(SCEN)) {
    if (only.length > 0 && !only.includes(name)) continue;
    const res = { old: [], core: [] };
    for (let r = 0; r < RUNS; r++) for (const fw of ["old", "core"]) {
      const p = await br.newPage(); await p.setViewport({ width: 1280, height: 860 });
      if (name !== "boot") { await p.goto(`${base}/${PAGES[fw]}`, { waitUntil: "load" }); await quiet(p, 2500); }
      await run(p, PAGES[fw], base);
      res[fw].push(busy(JSON.parse(Buffer.from(await p.tracing.stop()).toString("utf8")).traceEvents));
      await p.close();
    }
    const check = await Promise.resolve(null);
    const fmt = (xs) => `${med(xs.map(sum)).toFixed(0)} ms (script ${med(xs.map((x) => x.script)).toFixed(0)}, layout ${med(xs.map((x) => x.layout)).toFixed(0)})`;
    console.log(`${name.padEnd(7)} old ${fmt(res.old)} · core ${fmt(res.core)}`);
  }
} finally { await br.close(); server.close(); }
