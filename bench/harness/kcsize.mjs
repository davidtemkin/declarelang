// Bundle size, the current runtime vs the kernel-first runtime: each app built by declarec both
// ways (the same program, bodies, registry and capabilities; only the boot differs), with
// declarec's own breakdown — program, runtime, kernel — and the modules each carries.
// THE SLIMMING CHECK: a kernel-first build carries no runtime module the current build of the
// same program leaves out (a Font class in a program with no Font), but the core's own. Such a
// module is reached from the core by a static import; it must go through the registry (or a
// capability) so the build includes it only for a program that uses it. Exits 1 naming it.
//   node bench/harness/kcsize.mjs [app …]
import { readFileSync } from "node:fs";
import { buildProduction } from "../../tools/declarec.mjs";
const root = new URL("../../", import.meta.url).pathname;
const APPS = { todo: "apps/todo/todo.declare", tracker: "apps/tracker/tracker.declare", calendar: "apps/calendar/calendar.declare", weather: "apps/weather/weather.declare",
  sampler: "apps/sampler/sampler.declare", marketmap: "apps/marketmap/marketmap.declare", birds: "apps/birds/birds.declare", jfb: "bench/cases/jfb/declare/jfb.declare" };
const pick = process.argv.slice(2);
const kb = (n) => (n / 1024).toFixed(1);
const rows = [], mods = {}, leaks = [];
// the kernel-first core's own modules: what it brings in place of the object model's
const CORE_OWN = (m) => m.startsWith("core/") || m === "expr-code";
const carried = (m) => m.status === "core" || m.status === "aboard";
for (const [name, file] of Object.entries(APPS)) {
  if (pick.length > 0 && !pick.includes(name)) continue;
  const src = readFileSync(root + file, "utf8"), out = {};
  for (const core of [false, true]) {
    // KC_RENDER=canvas|gpu: those renderers' builds (the GPU's: page, worker and compositor together)
    const r = await buildProduction(src, { name, originDir: root + file.replace(/[^/]*$/, ""), sizes: true, core, ...(process.env.KC_RENDER ? { render: process.env.KC_RENDER } : {}) });
    if (!r.ok) { console.log(name, core ? "core" : "current", "failed:", r.errors?.[0]?.message); continue; }
    const p = r.sizesReport.parts;
    out[core ? "core" : "cur"] = { total: r.sizes.appGzip, raw: r.sizes.appRaw, program: p.program, runtime: p.runtime, kernel: p.kernel, modules: new Map(r.sizesReport.modules.map((m) => [m.module, m.raw])),
      carries: new Map(r.sizesReport.modules.filter(carried).map((m) => [m.module, m.gzip])) };
  }
  if (!out.cur || !out.core) continue;
  rows.push([name, out]);
  for (const [k, gz] of out.core.carries) if (!out.cur.carries.has(k) && !CORE_OWN(k)) leaks.push(`${name}: ${k} (${kb(gz)} KB gzip)`);
  for (const [k, v] of out.core.modules) if (!out.cur.modules.has(k)) mods[k] = Math.max(mods[k] ?? 0, v);
  for (const [k, v] of out.cur.modules) if (!out.core.modules.has(k)) mods["(current only) " + k] = Math.max(mods["(current only) " + k] ?? 0, v);
}
console.log("app        bundle min KB (cur → core)   gzip KB (cur → core)   program gz   runtime gz (cur → core)   kernel gz");
for (const [n, o] of rows) console.log(`${n.padEnd(10)} ${kb(o.cur.raw).padStart(7)} → ${kb(o.core.raw).padStart(7)}        ${kb(o.cur.total).padStart(6)} → ${kb(o.core.total).padStart(6)}      ${kb(o.cur.program.gzip).padStart(6)}       ${kb(o.cur.runtime.gzip).padStart(6)} → ${kb(o.core.runtime.gzip).padStart(6)}       ${kb(o.core.kernel.gzip)}`);
console.log("\nmodules only one build carries (largest raw size seen):");
for (const [k, v] of Object.entries(mods).sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(kb(v).padStart(7), k);
if (leaks.length > 0) {
  console.log("\nSLIMMING CHECK FAILED — carried by the kernel-first build only (reach these through the registry or a capability):");
  for (const l of leaks) console.log("  " + l);
  process.exitCode = 1;
} else console.log("\nslimming check: the kernel-first builds carry nothing the current builds leave out, but the core's own");
