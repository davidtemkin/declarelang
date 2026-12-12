// A .cpuprofile, summed by function: self and total (inclusive, once per sample) time.
//   node bench/harness/cpuprof.mjs <file.cpuprofile> [--top 50] [--from ms --to ms] [--match <url substring>]
import { readFileSync } from "node:fs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const prof = JSON.parse(readFileSync(argv[0], "utf8"));
const top = Number(opt("--top", 50)), match = opt("--match", null);
const from = opt("--from", null), to = opt("--to", null);
const byId = new Map(prof.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const label = (n) => { const f = n.callFrame; const u = (f.url || "").replace(/^.*\//, ""); return `${f.functionName || "(anon)"} ${u}:${f.lineNumber + 1}`; };
const self = new Map(), total = new Map();
let t = prof.startTime, sum = 0;
for (let i = 0; i < prof.samples.length; i++) {
  const dt = (prof.timeDeltas[i] ?? 0) / 1000; t += prof.timeDeltas[i] ?? 0;
  const ms = (t - prof.startTime) / 1000;
  if (from !== null && ms < Number(from)) continue;
  if (to !== null && ms > Number(to)) continue;
  const leaf = byId.get(prof.samples[i]);
  if (match && !(leaf.callFrame.url || "").includes(match) && leaf.callFrame.functionName !== "(garbage collector)") { /* keep for totals */ }
  sum += dt;
  const k = label(leaf); self.set(k, (self.get(k) ?? 0) + dt);
  const seen = new Set();
  for (let id = leaf.id; id !== undefined; id = parent.get(id)) { const kk = label(byId.get(id)); if (seen.has(kk)) continue; seen.add(kk); total.set(kk, (total.get(kk) ?? 0) + dt); }
}
console.log(`${sum.toFixed(0)} ms sampled`);
console.log("— by self time");
for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`${v.toFixed(1).padStart(8)}  ${k}`);
if (argv.includes("--total")) {
  console.log("— by total time");
  for (const [k, v] of [...total].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`${v.toFixed(1).padStart(8)}  ${k}`);
}
