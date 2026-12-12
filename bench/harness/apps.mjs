// Real apps, driven as a person would, headless: the whole page-thread cost of each
// interaction (script + style + layout + paint, from Chrome's trace), with stamps on
// and off, medians of N fresh pages.
//   node bench/harness/apps.mjs [--runs 3] [app…]
import { serve, chrome, quiet, clickText } from "./lib.mjs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const RUNS = Number(opt("--runs", "3"));
const only = argv.filter((a) => !a.startsWith("--") && !/^\d+$/.test(a));
const wheel = (n, dy) => async (p) => { await p.mouse.move(640, 500); for (let i = 0; i < n; i++) { await p.mouse.wheel({ deltaY: dy }); await new Promise((r) => setTimeout(r, 50)); } };
const clicks = (...labels) => async (p) => { for (const l of labels) { try { await clickText(p, new RegExp(`^${l}$`)); } catch { /* not on screen in this layout */ } await quiet(p, 500); } };
const drag = (role) => async (p) => {
  const box = await p.evaluate((role) => { const e = document.querySelector(`[role=${role}]`); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width }; }, role);
  if (box === null) return;
  await p.mouse.move(box.x + 2, box.y); await p.mouse.down();
  for (let i = 1; i <= 60; i++) { await p.mouse.move(box.x + 2 + (box.w - 4) * i / 60, box.y); await new Promise((r) => setTimeout(r, 16)); }
  await p.mouse.up();
};
const SCEN = {
  tracker: { do: wheel(30, 300), what: "scroll the issue list" },
  calendar: { do: clicks("Month", "Year", "Week", "Day", "Week"), what: "week → month → year → week → day → week" },
  todo: { do: clicks("All", "Important", "Today", "All"), what: "switch lists" },
  birds: { do: wheel(20, 400), what: "scroll the shelf" },
  weather: { do: wheel(15, 300), what: "scroll the page" },
  marketmap: { do: drag("slider"), what: "drag the day slider" },
  sampler: { do: clicks("Data", "Forms", "Overlays", "Controls"), what: "switch pages" },
  docs: { do: wheel(20, 400), what: "scroll the guide" },
};
const apps = only.length ? only : Object.keys(SCEN);
const busy = (ev) => {
  const kinds = { FunctionCall: "script", EvaluateScript: "script", FireAnimationFrame: "script", EventDispatch: "script", TimerFire: "script", RunMicrotasks: "script", v8: "script", UpdateLayoutTree: "style", Layout: "layout", Paint: "paint", PrePaint: "paint", Layerize: "paint", Commit: "paint" };
  const main = ev.find((e) => e.name === "TracingStartedInBrowser")?.args?.data?.frames?.[0];
  const pid = ev.find((e) => e.name === "FunctionCall" || e.name === "EventDispatch")?.pid, tid = ev.find((e) => e.name === "FunctionCall" || e.name === "EventDispatch")?.tid;
  const b = { script: 0, style: 0, layout: 0, paint: 0 }, ends = {};
  for (const e of ev.filter((x) => x.ph === "X" && x.pid === pid && x.tid === tid && kinds[x.name]).sort((a, c) => a.ts - c.ts)) {
    const k = kinds[e.name], s = Math.max(e.ts, ends[k] ?? -1), f = e.ts + e.dur; if (f > s) { b[k] += (f - s) / 1000; ends[k] = f; }
  }
  void main; return b;
};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const { server, base } = await serve(); const br = await chrome();
try {
  for (const app of apps) {
    const res = { on: [], off: [] }; let stats = null;
    for (let r = 0; r < RUNS; r++) for (const mode of ["off", "on"]) {
      const p = await br.newPage(); await p.setViewport({ width: 1280, height: 860 });
      if (mode === "off") await p.evaluateOnNewDocument(() => { globalThis.__declareNoStamps = true; });
      await p.goto(`${base}/apps/${app}/`, { waitUntil: "load" }); await quiet(p, 2500);
      await p.tracing.start({ categories: ["devtools.timeline", "v8"] });
      await SCEN[app].do(p); await quiet(p, 800);
      const b = busy(JSON.parse(Buffer.from(await p.tracing.stop()).toString("utf8")).traceEvents);
      res[mode].push(b);
      if (mode === "on") stats = await p.evaluate(() => JSON.parse(JSON.stringify(globalThis.__declareStamps ?? {})));
      await p.close();
    }
    const f = (xs) => { const t = median(xs.map((x) => x.script + x.style + x.layout + x.paint)); return `${t.toFixed(0)} ms (script ${median(xs.map((x) => x.script)).toFixed(0)})`; };
    console.log(`${app.padEnd(10)} ${SCEN[app].what}: stamps off ${f(res.off)} · on ${f(res.on)} · stamps ${stats?.stamps ?? 0} plans ${stats?.plans ?? 0} faults ${stats?.faults ?? 0} refused ${stats?.refused ?? 0}`);
  }
} finally { await br.close(); server.close(); }
