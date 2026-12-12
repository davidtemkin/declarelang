// POC 1: the same numeric rule bodies under three executors, in Node (no DOM):
//   getter — today's JS closure through attribute getters (the profiler's itemize switch)
//   bytecode — the kernel's EXPR bytecode (today's default for these bodies)
//   js — a generated JS function over the kernel's cell array, fixed edges, kernel-scheduled
//   node bench/poc/exec3.mjs getter|bytecode|js [rows]
const mode = process.argv[2], N = Number(process.argv[3] ?? 1000);
if (mode === "getter") globalThis.__declareProfileItemize = true;
if (mode === "js") globalThis.__declareExprMode = "js";
if (process.env.NO_SHARED) globalThis.__noSharedCode = true;
const { compile, settleHeadless } = await import("../../compiler/dist/compile-node.js");
const { settle } = await import("../../runtime/dist/index.js");
const items = Array.from({ length: N }, (_, i) => ({ i, n: (i * 37) % 100 }));
const src = `
class Cell extends View [
  width = { parent.width / 4 - 2 },
  height = { 20 + :n / 10 },
  x = { (parent.width - this.width) / 2 },
  y = { :i * 24 + 4 },
  opacity = { :n > 50 ? 1 : 0.5 } ]
App [ width = 1000, height = 600, w: number = 1000,
  ds: Dataset { ${JSON.stringify({ items })} },
  col: View [ datapath = { app.ds.value }, width = { app.w }, height = 100,
    Cell [ datapath = :items[] ] ] ]`;
const r = await compile(src, {});
if (r.errors.length) { console.error(r.errors.map((e) => e.message).join("\n")); process.exit(1); }
let t0 = performance.now();
const app = settleHeadless(r.program);
const build = performance.now() - t0;
const rows = app.col.children;
const check = () => rows.slice(0, 3).map((c) => [c.width, c.x, c.y, c.opacity].map((v) => Math.round(v * 100) / 100).join("/")).join(" ");
const before = check();
// warm, then measure: each width change re-runs width and x of every row (2 × N rules)
for (let k = 0; k < 10; k++) { app.w = k % 2 ? 1000 : 1200; settle(); }
t0 = performance.now();
const R = 60;
for (let k = 0; k < R; k++) { app.w = k % 2 ? 1000 : 1200; settle(); }
const per = (performance.now() - t0) / R;
app.w = 1200; settle();
console.log(`${mode.padEnd(8)} build ${build.toFixed(1)} ms · resize settle ${per.toFixed(2)} ms (${(per * 1000 / (2 * N)).toFixed(3)} µs per rule run) · check ${before} → ${check()}`);
