// Inclusive time by function in a .cpuprofile (each function counted once per sample).
//   node bench/harness/incl.mjs <file> [--match substr] [--top N]
import { readFileSync } from "node:fs";
const a = process.argv.slice(2), opt = (n, d) => { const i = a.indexOf(n); return i < 0 ? d : a[i + 1]; };
const p = JSON.parse(readFileSync(a[0], "utf8")), match = opt("--match", ""), top = +opt("--top", 40);
const byId = new Map(p.nodes.map((n) => [n.id, n])), parent = new Map();
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const lab = (n) => `${n.callFrame.functionName || "(anon)"} ${(n.callFrame.url || "").replace(/^.*\//, "")}:${n.callFrame.lineNumber + 1}`;
const tot = new Map(); const dt = p.timeDeltas;
for (let i = 0; i < p.samples.length; i++) {
  const d = (dt[i + 1] ?? 0) / 1000, seen = new Set();
  for (let id = p.samples[i]; id !== undefined; id = parent.get(id)) { const l = lab(byId.get(id)); if (!seen.has(l)) { seen.add(l); tot.set(l, (tot.get(l) ?? 0) + d); } }
}
[...tot].filter(([l]) => l.includes(match)).sort((x, y) => y[1] - x[1]).slice(0, top).forEach(([l, t]) => console.log(t.toFixed(1).padStart(8), l));
