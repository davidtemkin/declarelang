// A .cpuprofile, its time by the bundle's MODULE: each sample goes to the nearest
// frame in the app bundle (a browser built-in is charged to the module that called it),
// and that frame's line to the module whose `// runtime/dist/x.js` header precedes it.
//   node bench/harness/bymodule.mjs <profile> <unminified bundle> [--from ms --to ms]
import { readFileSync } from "node:fs";
const [pf, bundle] = process.argv.slice(2);
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i < 0 ? null : Number(argv[i + 1]); };
const from = opt("--from"), to = opt("--to");
const prof = JSON.parse(readFileSync(pf, "utf8"));
const heads = [];
readFileSync(bundle, "utf8").split("\n").forEach((l, i) => { const m = /^\/\/ ((?:runtime\/dist|browser|library|bench)[^ ]*)$/.exec(l); if (m) heads.push([i, m[1].replace("runtime/dist/", "").replace(/\.js$/, "")]); });
const modOf = (line) => { let lo = 0, hi = heads.length - 1, best = "(before any module)"; while (lo <= hi) { const mid = (lo + hi) >> 1; if (heads[mid][0] <= line) { best = heads[mid][1]; lo = mid + 1; } else hi = mid - 1; } return best; };
const byId = new Map(prof.nodes.map((n) => [n.id, n]));
const parent = new Map(); for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const out = new Map(); let t = prof.startTime, total = 0;
for (let i = 0; i < prof.samples.length; i++) {
  t += prof.timeDeltas[i] ?? 0; const ms = (t - prof.startTime) / 1000; const dt = (prof.timeDeltas[i] ?? 0) / 1000;
  if (from !== null && ms < from) continue; if (to !== null && ms > to) continue;
  let id = prof.samples[i], key = null;
  const leaf = byId.get(id).callFrame;
  if (leaf.functionName === "(idle)") continue;
  if (leaf.functionName === "(garbage collector)") key = "(garbage collector)";
  else if (leaf.functionName === "(program)") key = "(program: style, layout, paint, other native)";
  for (; key === null && id !== undefined; id = parent.get(id)) {
    const f = byId.get(id).callFrame;
    if (f.url && f.url.includes("/app.")) key = modOf(f.lineNumber);
    else if (/^wasm|wasm-function/.test(f.functionName) || (f.url || "").startsWith("wasm")) key = "(the kernel, WASM)";
  }
  key ??= "(other)";
  out.set(key, (out.get(key) ?? 0) + dt); total += dt;
}
console.log(`${total.toFixed(0)} ms busy`);
for (const [k, v] of [...out].sort((a, b) => b[1] - a[1]).slice(0, 28)) console.log(`${v.toFixed(1).padStart(8)}  ${(v / total * 100).toFixed(1).padStart(5)}%  ${k}`);
