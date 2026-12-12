// Interactions in the apps on the object model and on the kernel-first core: the same
// click on a fresh page, traced from press to last paint. Reported per scenario: busy
// (script + style + layout + paint, the work the click caused) and total (press to the
// last paint, which for a sprung change includes the motion's length).
//
//   node bench/harness/apptime.mjs [--runs 7] [scenario …]
import { serve, chrome, quiet, traced, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const RUNS = Number(argv[argv.indexOf("--runs") + 1] || 7);
const pick = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--runs");
// name → [app, setup clicks, the measured click]
const SCEN = {
  "todo: open a task":      ["todo", [], [500, 212]],
  "todo: tick a task":      ["todo", [], [311, 220]],
  "todo: switch list":      ["todo", [], [70, 336]],
  "calendar: week→month":   ["calendar", [], [1148, 30]],
  "calendar: month→year":   ["calendar", [[1148, 30]], [1221, 30]],
  "calendar: open event":   ["calendar", [], [500, 310]],
  "weather: choose a city": ["weather", [], [170, 200]],
  "sampler: open a menu":   ["sampler", [], [609, 378]],
};
// APPTIME_BEFORE / APPTIME_AFTER: the pages compared, `{app}` for the app (two kernel-first builds, say)
const PAGES = (app) => ({ before: (process.env.APPTIME_BEFORE ?? "apps/{app}/").replaceAll("{app}", app), after: (process.env.APPTIME_AFTER ?? "{app}/core/").replaceAll("{app}", app) });
const { server, base } = await serve();
const browser = await chrome();
try {
  for (const [name, [app, setup, [x, y]]] of Object.entries(SCEN)) {
    if (pick.length > 0 && !pick.some((p) => name.includes(p))) continue;
    const out = {};
    for (const [which, url] of Object.entries(PAGES(app))) {
      const runs = [];
      for (let r = 0; r < RUNS; r++) {
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 800 });
        await page.goto(`${base}/${url}`, { waitUntil: "load" });
        await quiet(page, 1500);
        for (const [sx, sy] of setup) { await page.mouse.click(sx, sy); await quiet(page, 900); }
        const t = await traced(page, () => page.mouse.click(x, y));
        if (t !== null) runs.push(t);
        await page.close();
      }
      out[which] = { busy: median(runs.map((t) => t.script + t.style + t.layout + t.paint)), script: median(runs.map((t) => t.script)), total: median(runs.map((t) => t.total)), n: runs.length };
    }
    const f = (v) => v.toFixed(1).padStart(6);
    console.log(`${name.padEnd(24)} busy ${f(out.before.busy)} → ${f(out.after.busy)} ms (script ${f(out.before.script)} → ${f(out.after.script)})   total ${f(out.before.total)} → ${f(out.after.total)}   n=${out.before.n}/${out.after.n}`);
  }
} finally { await browser.close(); server.close(); }
