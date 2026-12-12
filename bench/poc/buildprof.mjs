// The headless build of N rows, profiled alone (after a warm-up build): where per-instance machinery goes.
import { Session } from "node:inspector/promises";
import { writeFileSync } from "node:fs";
const N = Number(process.argv[2] ?? 2000), out = process.argv[3];
const { compile, settleHeadless } = await import("../../compiler/dist/compile-node.js");
const items = Array.from({ length: N }, (_, i) => ({ i, n: (i * 37) % 100, label: "row " + i }));
const src = `
class Cell extends View [ width = { parent.width / 4 - 2 }, height = { 20 + :n / 10 }, x = { (parent.width - this.width) / 2 }, y = { :i * 24 + 4 }, opacity = { :n > 50 ? 1 : 0.5 },
  t: Text [ text = { :label }, width = 120 ] ]
App [ width = 1000, height = 600, w: number = 1000, ds: Dataset { ${JSON.stringify({ items })} },
  col: View [ datapath = { app.ds.value }, width = { app.w }, height = 100, Cell [ datapath = :items[] ] ] ]`;
const r = await compile(src, {});
settleHeadless(r.program);                       // warm-up: every code path compiled once
const s = new Session(); s.connect();
await s.post("Profiler.enable"); await s.post("Profiler.setSamplingInterval", { interval: 100 }); await s.post("Profiler.start");
const t0 = performance.now(); settleHeadless(r.program); const ms = performance.now() - t0;
const { profile } = await s.post("Profiler.stop");
writeFileSync(out, JSON.stringify(profile));
console.log(`build ${N} rows (2 views each): ${ms.toFixed(0)} ms, ${(ms * 1000 / N / 2).toFixed(1)} µs per view`);
