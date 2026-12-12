// Each app with stamps and without: decoded-pixel difference after it settles, errors
// (page and console), element counts, and what the stamps did.
//   node bench/harness/sweep.mjs <app>…   (apps built into bench/dist/apps/<app>)
import { serve, chrome, quiet } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
const out = new URL("../../declare-cache/tmp/agent/sweep/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const { server, base } = await serve(); const b = await chrome();
const shot = async (app, off) => {
  const p = await b.newPage(); await p.setViewport({ width: 1280, height: 860 });
  const errs = [];
  p.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
  p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errs.push(m.text().slice(0, 200)); });
  if (off) await p.evaluateOnNewDocument(() => { globalThis.__declareNoStamps = true; });
  await p.goto(`${base}/apps/${app}/`, { waitUntil: "load" }); await quiet(p, 2500);
  const png = await p.screenshot({ encoding: "base64" });
  const stats = await p.evaluate(() => JSON.parse(JSON.stringify(globalThis.__declareStamps ?? {})));
  const els = await p.evaluate(() => document.querySelectorAll("*").length);
  const diff = async (other) => p.evaluate(async (x, y) => {
    const load = (d) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = "data:image/png;base64," + d; });
    const [i1, i2] = await Promise.all([load(x), load(y)]);
    const c = document.createElement("canvas"); c.width = i1.width; c.height = i1.height; const g = c.getContext("2d");
    g.drawImage(i1, 0, 0); const d1 = g.getImageData(0, 0, c.width, c.height).data; g.clearRect(0, 0, c.width, c.height); g.drawImage(i2, 0, 0); const d2 = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let k = 0; k < d1.length; k += 4) if (d1[k] !== d2[k] || d1[k + 1] !== d2[k + 1] || d1[k + 2] !== d2[k + 2]) { n++; const px = (k / 4) % c.width, py = Math.floor(k / 4 / c.width); x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py); }
    return n === 0 ? "identical" : `${n} px differ in [${x0},${y0}–${x1},${y1}]`;
  }, png, other);
  return { png, errs, stats, els, diff, close: () => p.close() };
};
try {
  for (const app of process.argv.slice(2)) {
    const off = await shot(app, true); const on = await shot(app, false);
    const d = await on.diff(off.png);
    writeFileSync(out + `${app}-on.png`, Buffer.from(on.png, "base64")); writeFileSync(out + `${app}-off.png`, Buffer.from(off.png, "base64"));
    console.log(`${app}: pixels ${d} · elements ${on.els}/${off.els} · stamps ${on.stats.stamps ?? 0}, plans ${on.stats.plans ?? 0}, refused ${on.stats.refused ?? 0} ${JSON.stringify((on.stats.why ?? []).slice(0, 3))} · errors on ${on.errs.length} off ${off.errs.length} ${on.errs.slice(0, 2).join(" | ")}`);
    await on.close(); await off.close();
  }
} finally { await b.close(); server.close(); }
