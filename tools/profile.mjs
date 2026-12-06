#!/usr/bin/env node
// declare-profile — why a program is slow, or will not settle, in the terms it
// was written in (runtime/src/profile.ts; docs/operational/profile.md).
//
//   declare-profile <file.declare> [--scenario <script.mjs>] [--native] [--no-samples] [--functions] [--save] [--runs N]
//                   [--phone] [--size WxH] [--url <address>] [--fixtures <dir>] [--json] [--idle <ms>]
//   declare-profile <file.declare> --mac [--for <ms>] [--json]
//
// Profiles the program from its first settle: boot (what was built, by class;
// the first layout; the first data), then the scenario if one is given — a
// declare-verify behaviour script whose default export drives the program with
// real input — then `--idle` ms with nothing done (default 1000), which is when
// what will not settle shows. Prints the report: the costliest turns and the
// rules in each, fan-out (rules that ran often to little effect), rules by
// runs, what was built, and what is still moving.
//
// By default every rule runs in JavaScript (itemized), so the kernel's native
// arithmetic rules are named and counted too — the commonest fan-out is one of
// them. Their times are then slower than shipped: `--native` runs as shipped, for
// true times and frame times, and counts those rules only in total. There is
// no profile of a production build: production is development without the
// developer's checks, so a --native profile measures what ships. `--mac`
// profiles it in the Mac host instead, for `--for` ms (default 3000), with the
// host's own frames (tools/internal/profile-mac.mjs); a person may use the window.
// `--invalidations` also records Chrome's style invalidations, which name the
// views that changed while a layer repainted; recording them slows the page
// enough to change its frames, so it is off unless asked for.
//
// The report starts with where ALL the time went — Declare, the browser, the
// program's scripts and each library, garbage collection, the network — from the
// JavaScript engine's samples (tools/internal/profile-time.mjs). Sampling slows
// JavaScript, as any sampling profiler does; `--no-samples` leaves it out, for
// true times. `--functions` adds the program's and its libraries' functions by
// self and total time; `--save` writes the samples (.cpuprofile) and Chrome's trace
// to declare-cache/tmp/profile/, for DevTools, speedscope or Perfetto. `--runs N`
// profiles N times and puts the medians (and ranges) of the main measures first,
// so a before and an after can be compared through the noise; each such summary is
// saved, and `--baseline <that file>` puts a later run beside it, before → after.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runDir, scratchDir } from "./internal/scratch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const flag = (n) => { const i = argv.indexOf(n); if (i < 0) return false; argv.splice(i, 1); return true; };
const scenario = opt("--scenario"), url = opt("--url"), size = opt("--size"), idle = Number(opt("--idle") ?? 1000), fixtures = opt("--fixtures");
// itemized by default: every rule named and counted, the kernel's native arithmetic
// included — the counts are the point; --native runs as shipped, for true times
const mac = flag("--mac"), forMs = Number(opt("--for") ?? 3000);
const runs = Math.max(1, Number(opt("--runs") ?? 1) || 1), baseline = opt("--baseline");
const samples = !flag("--no-samples"), functions = flag("--functions"), save = flag("--save") ? scratchDir(`profile/${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`) : null;
const invalidations = flag("--invalidations"), native = flag("--native"), itemize = !native && (flag("--itemize") || true), phone = flag("--phone"), json = flag("--json");
// which writes opened each turn: the wake trace copies the value table each settle, so
// it is left out of an as-shipped profile, which is for times
const why = !native && !flag("--no-why");
const file = argv[0];
if (!file) {
  console.error("usage: declare-profile <file.declare> [--scenario <script.mjs>] [--native] [--no-samples] [--functions] [--save] [--runs N] [--baseline <runs.json>] [--invalidations] [--phone] [--size WxH] [--url <address>] [--fixtures <dir>] [--json] [--idle <ms>]");
  console.error("       declare-profile <file.declare> --mac [--for <ms>] [--json]");
  process.exit(2);
}
if (mac) {
  const { profileOnMac } = await import("./internal/profile-mac.mjs");
  try {
    const r = await profileOnMac({ file, forMs, why: !flag("--no-why") });
    console.log(json ? JSON.stringify({ ...r.report, host: r.host }, null, 2) : r.text);
    process.exit(0);
  } catch (e) { console.error(`declare-profile --mac: ${e.message}`); process.exit(1); }
}
const [w, h] = (size ?? (phone ? "390x844" : "1280x800")).split("x").map(Number);
const device = { width: w, height: h, touch: phone };

const dir = runDir("profile-");
const wrapper = join(dir, "profile.mjs");
writeFileSync(wrapper, `${scenario ? `import * as scenario from ${JSON.stringify(pathToFileURL(resolve(scenario)).href)};` : "const scenario = {};"}
export const device = scenario.device ?? ${JSON.stringify(device)};
export default async (ctx) => {
  const { drive } = ctx;
  await drive.profileFromBoot({ itemize: ${itemize}, why: ${why}, invalidations: ${invalidations}, samples: ${samples}, functions: ${functions}, save: ${JSON.stringify(save)} });
  if (typeof scenario.default === "function") await scenario.default(ctx);
  // the idle: the program runs live for real time — real frames, its own time
  // keeping pace — as a profile of a page should see it
  await drive.waitReal(${idle});
  const { report, text, time } = await drive.profileReport();
  console.log("<<<PROFILE");
  console.log(${json} ? JSON.stringify({ ...report, time }, null, 2) : text);
  console.log("PROFILE>>>");
  if (${runs > 1 || baseline !== null}) { console.log("<<<DATA"); console.log(JSON.stringify({ ...report, time })); console.log("DATA>>>"); }
};
`);
const args = [join(HERE, "verify.mjs"), resolve(file), "--assert", wrapper];
if (url) args.push("--url", url);
if (fixtures) args.push("--fixtures", resolve(fixtures));
// --runs N: the same profile N times, then the medians (and the range) of what
// a before-and-after compares, ahead of the last run's report
const datas = [];
let r = null;
for (let i = 0; i < runs; i++) {
  r = await run(args);
  const d = (r.stdout ?? "").match(/<<<DATA\n([\s\S]*?)\nDATA>>>/);
  if (d) datas.push(JSON.parse(d[1]));
}
rmSync(dir, { recursive: true, force: true });
const out = r.stdout ?? "";
const m = out.match(/<<<PROFILE\n([\s\S]*?)\nPROFILE>>>/);
if (m && (runs > 1 || baseline !== null) && datas.length > 0) console.log(runsText(datas) + "\n\n" + "the last run:\n");
if (m) { console.log(m[1]); process.exit(0); }
// no report: say what declare-verify said, so the reason is visible
process.stdout.write(out);
process.stderr.write(r.stderr ?? "");
process.exit(r.status || 1);

/** Over several runs: each measure's median and range — saved, so a later run can be
 *  compared with it (`--baseline <file>`): before → after, and the change. */
function runsText(ds) {
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const fmt = (n) => (Math.abs(n) >= 100 ? String(Math.round(n)) : n.toFixed(1));
  const measures = [];
  const add = (label, vals, unit = " ms") => { if (vals.length > 0) measures.push({ label, unit, med: med(vals), min: Math.min(...vals), max: Math.max(...vals) }); };
  add("Declare's turns (instrumented: rules, building, the runtime's steps)", ds.map((d) => d.ms));
  add("the main thread busy (sampled)", ds.filter((d) => d.time).map((d) => d.time.busyMs));
  const NAMES = { declare: "Declare's code", render: "the browser drawing it", scripts: "your scripts", libraries: "libraries", gc: "garbage collection", code: "loading code", other: "the browser's other work" };
  for (const g of Object.keys(NAMES)) {
    const v = ds.filter((d) => d.time).map((d) => d.time.groups.find((x) => x.group === g)?.ms ?? 0);
    if (v.some((x) => x >= 0.5)) add(`  ${NAMES[g]}`, v);
  }
  add("turns", ds.map((d) => d.turns), "");
  add("requests", ds.map((d) => d.requests.length), "");
  const last = (d) => Math.max(0, ...d.requests.filter((q) => q.ms !== null).map((q) => q.at + q.ms));
  if (ds.some((d) => d.requests.length > 0)) add("the last answer, at", ds.map(last));
  // each cause's time, in every run that has it (0 where a run had none)
  const causes = new Set(ds.flatMap((d) => d.causes.map((c) => c.cause)));
  for (const c of causes) {
    const v = ds.map((d) => d.causes.find((x) => x.cause === c)?.ms ?? 0);
    if (med(v) >= 1) add(`turns opened by ${c}`, v);
  }
  const file = join(scratchDir("profile"), `runs-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`);
  writeFileSync(file, JSON.stringify({ runs: ds.length, measures }));
  let before = null;
  if (baseline !== null) { try { before = new Map(JSON.parse(readFileSync(resolve(baseline), "utf8")).measures.map((m) => [m.label, m])); } catch (e) { console.error(`declare-profile: --baseline ${baseline}: ${e.message}`); } }
  const out = [before !== null ? `over ${ds.length} runs, against ${baseline} — the median before → after (the change), and this run's range` : `over ${ds.length} runs — the median (and the range)`];
  for (const m of measures) {
    const b = before?.get(m.label);
    const range = ds.length > 1 ? ` (${fmt(m.min)}–${fmt(m.max)})` : "";
    if (before !== null) out.push(`  ${m.label}: ${b !== undefined ? `${fmt(b.med)} → ` : "new: "}${fmt(m.med)}${m.unit}${b !== undefined ? ` (${m.med - b.med >= 0 ? "+" : ""}${fmt(m.med - b.med)})` : ""}${range}`);
    else out.push(`  ${m.label}: ${fmt(m.med)}${m.unit}${range}`);
  }
  if (before !== null) for (const [label, b] of before) if (!measures.some((m) => m.label === label)) out.push(`  ${label}: ${fmt(b.med)}${b.unit} → gone`);
  out.push(`  (saved as ${file}: give it to --baseline to compare a later run with this one)`);
  return out.join("\n");
}

/** A child node process, its output collected. */
function run(a) {
  return new Promise((res) => {
    const c = spawn("node", a, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    c.stdout.on("data", (d) => (stdout += d)); c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
}
