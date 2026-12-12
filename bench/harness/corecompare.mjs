// Every app on the object model and on the kernel-first core: built fresh, screenshotted
// at the same size once settled, pixel-diffed; the core page's errors listed.
//   node bench/harness/corecompare.mjs [--no-build] [app …]
import { execFileSync } from "node:child_process";
import { readdirSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { serve, chrome, quiet } from "./lib.mjs";
const ROOT = new URL("../../", import.meta.url).pathname;
const OUT = ROOT + "declare-cache/tmp/agent/compare/";
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2), noBuild = argv.includes("--no-build");
const APPS = argv.filter((a) => !a.startsWith("--"));
const apps = APPS.length ? APPS : ["todo", "tracker", "sampler", "birds", "weather", "calendar", "marketmap", "docs", "desktop"];
const mainOf = (app) => { const d = ROOT + "apps/" + app + "/"; const f = readdirSync(d).find((x) => x === app + ".declare") ?? readdirSync(d).find((x) => x.endsWith(".declare")); return d + f; };
if (!noBuild) for (const app of apps) {
  const src = mainOf(app), dir = ROOT + "apps/" + app + "/", old = ROOT + "bench/dist/apps/" + app + "/";
  try {
    execFileSync("node", [ROOT + "tools/declarec.mjs", src, "-o", old, "--quiet"], { stdio: "pipe" });
    for (const f of readdirSync(dir)) if (!/\.(declare|html|ts|md)$/.test(f) && f !== "tests") cpSync(dir + f, old + f, { recursive: true });
  } catch (e) { console.log(`${app}: old build failed — ${String(e.stderr ?? e).slice(0, 300)}`); }
  try { execFileSync("node", [ROOT + "bench/poc/corepage.mjs", app, src], { stdio: "pipe" }); }
  catch (e) { console.log(`${app}: core build failed — ${String(e.stderr ?? e).slice(0, 300)}`); }
}
const { server, base } = await serve(); const br = await chrome();
const shoot = async (url, file) => {
  const p = await br.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(String(e.message ?? e).slice(0, 200))); p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { const t = m.text(); if (!/404|favicon/.test(t)) errs.push(t.slice(0, 200)); } });
  await p.setViewport({ width: 1280, height: 800 }); await p.goto(`${base}/${url}`, { waitUntil: "load" }); await quiet(p, 3000);
  const shot = await p.screenshot({ path: file, encoding: "base64" }); await p.close(); return { shot, errs };
};
const diffPage = await br.newPage();
const pct = async (a, b) => diffPage.evaluate(async (a, b) => {
  const load = (s) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = "data:image/png;base64," + s; });
  const [A, B] = await Promise.all([load(a), load(b)]);
  const px = (i) => { const c = new OffscreenCanvas(i.width, i.height).getContext("2d"); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; };
  const x = px(A), y = px(B); let big = 0;
  for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2])) > 64) big++;
  return (100 * big / (x.length / 4)).toFixed(2);
}, a, b);
const rows = [];
try {
  for (const app of apps) {
    const o = await shoot(`apps/${app}/`, OUT + app + "-old.png"), c = await shoot(`${app}/core/`, OUT + app + "-core.png");
    const d = await pct(o.shot, c.shot);
    rows.push({ app, diff: +d, errs: c.errs.length, first: c.errs[0] ?? "" });
    console.log(`${app.padEnd(10)} differs ${d.padStart(6)}%  core errors ${c.errs.length}${c.errs.length ? " — " + c.errs[0] : ""}${o.errs.length ? `  (old errors ${o.errs.length}: ${o.errs[0]})` : ""}`);
  }
} finally { await br.close(); server.close(); }
writeFileSync(OUT + "summary.json", JSON.stringify(rows, null, 1));
