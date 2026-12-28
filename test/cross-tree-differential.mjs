// TWO BUILDS OF THE ENGINE GIVE EVERY APP THE SAME STATE. Each app (ALL=1: every program in the
// corpus) is started headless as the page runs it (DECLARE_HEADLESS=page), on a clock the runner
// turns, and each control pressed (test/shortcuts-differential-run.mjs) — once on this tree, twice
// to tell a program's own randomness from a difference, and once on another tree: a checkout of
// the last release, or a copy made before a change to the engine. Every attribute of every view
// must agree; the rule runs each build took are printed beside it, with every app whose count
// moved. Run by hand, before a release that touches the engine (docs/system-design/
// engine-acceptance.md); both trees must be built (`npx tsc -b`).
//   node test/cross-tree-differential.mjs <the other tree>
//   node test/cross-tree-differential.mjs --kernels    this tree on its two kernels ("there" is the JavaScript one)
import { spawn } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { resolve, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { programDirs, programFile } from "../tools/internal/program-dirs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (process.argv[2] === undefined) { console.error("usage: node test/cross-tree-differential.mjs <the other tree> | --kernels"); process.exit(2); }
const KERNELS = process.argv[2] === "--kernels", OTHER = KERNELS ? ROOT : resolve(process.argv[2]);
const RUN = resolve(ROOT, "test/cross-tree-run.mjs");
const folder = (dir) => existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".declare")).map((f) => resolve(dir, f)) : [];
const all = programDirs(ROOT).map(programFile);
const apps = all.filter((f) => relative(ROOT, f).startsWith("apps/") && !relative(ROOT, f).startsWith("apps/docs/demos"));
const files = (process.env.ALL === "1" ? [...all, ...folder(resolve(ROOT, "apps/docs/demos")), ...folder(resolve(ROOT, "test/probe"))] : apps)
  .map((f) => relative(ROOT, f)).filter((f) => existsSync(resolve(OTHER, f)));

const run = (tree, f, count, js = false) => new Promise((done) => {
  const p = spawn(process.execPath, [RUN, tree, resolve(tree, f)], { cwd: tree, env: { ...process.env, ACT: "1", DECLARE_SLOW: "", DECLARE_HEADLESS: "page", COUNT: count ? "1" : "", DECLARE_KERNEL: js ? "js" : "" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.setEncoding("utf8"); p.stderr.setEncoding("utf8");   // (a letter of several bytes may fall across two chunks)
  p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { err += d; });
  const timer = setTimeout(() => p.kill("SIGKILL"), 180000);
  p.on("close", () => { clearTimeout(timer); done({ out, runs: Number(/RULERUNS total=(\d+)/.exec(err)?.[1] ?? NaN) }); });
});
// (a path names the tree it was read in: the same file, in either)
const parse = (s, tree) => { const m = new Map(); for (const l of s.split(tree).join("").split("\n")) { const i = l.indexOf("="); if (i > 0 && !l.slice(0, i).includes(".$")) m.set(l.slice(0, i), l.slice(i + 1)); } return m; };

let differing = 0, compared = 0, runsHere = 0, runsOther = 0;
const moved = [];
for (const f of files) {
  const [a, a2, o, ca, co] = await Promise.all([run(ROOT, f, false), run(ROOT, f, false), run(OTHER, f, false, KERNELS), run(ROOT, f, true), run(OTHER, f, true, KERNELS)]);
  if (a.out.startsWith("NOPROGRAM")) continue;
  if (a.out.trim() === "" || o.out.trim() === "") { differing++; console.log(`${f}: gave no answer in three minutes ${a.out.trim() === "" ? "here" : "there"}`); continue; }
  if (a.out.startsWith("BOOTFAIL") !== o.out.startsWith("BOOTFAIL")) { differing++; console.log(`${f}: starts in one tree only — here: ${a.out.slice(0, 100)} | there: ${o.out.slice(0, 100)}`); continue; }
  if (a.out.startsWith("BOOTFAIL")) continue;
  compared++;
  const A = parse(a.out, ROOT), A2 = parse(a2.out, ROOT), O = parse(o.out, OTHER), diffs = [];
  for (const [k, v] of A) { if (A2.get(k) !== v) continue; const ov = O.get(k); if (ov === undefined) diffs.push(`${k}: here only`); else if (ov !== v) diffs.push(`${k}: here ${v.slice(0, 80)} | there ${ov.slice(0, 80)}`); }
  for (const k of O.keys()) if (!A.has(k) && !A2.has(k)) diffs.push(`${k}: there only`);
  if (diffs.length > 0) { differing++; console.log(`${f}: ${diffs.length} differences\n    ${diffs.slice(0, 8).join("\n    ")}`); }
  if (Number.isFinite(ca.runs) && Number.isFinite(co.runs)) { runsHere += ca.runs; runsOther += co.runs; if (ca.runs !== co.runs) moved.push(`  ${f}: ${co.runs} there, ${ca.runs} here`); }
}
console.log(`programs compared: ${compared}, with differences: ${differing}`);
console.log(`rule runs, started and pressed through: ${runsOther} there, ${runsHere} here`);
for (const l of moved) console.log(l);
process.exit(differing > 0 ? 1 : 0);
