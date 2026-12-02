#!/usr/bin/env node
// Interactive performance, the same way every time: the scenarios in scenarios.json on the
// DOM, canvas and GPU renderers in Chrome and on the Mac host, each frame's cost split by
// where the work happened. See README.md.
//
//   node tools/internal/benchmarks/interactive/run.mjs [options]
//
//   --renderers dom,canvas,gpu,mac   which renderers (default: all four)
//   --set core                       the short run (the four core scenarios); default all
//   --scenarios tracker,calendar     scenario ids, or their prefixes
//   --rounds 3                       rounds; the order alternates each round
//   --app "Declare Mac Next"         the Mac app: a name in /Applications or a path
//                                    (default: $DECLARE_MAC_APP, else "Declare Mac")
//   --b ~/Code/declare-older         compare against a second tree, run in the same session
//   --b-app "Declare Mac Older"      that tree's Mac app
//   --out dir                        where results.json and report.html go
//                                    (default: my-apps/bench-results/interactive-<time>/)
//
// Every window opens in the background; nothing takes focus.

import http from "node:http";
import path from "node:path";
import os from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { treeBuild, machine, load } from "./common.mjs";
import { chromeRun } from "./chrome.mjs";
import { macApp, macRun } from "./mac.mjs";
import { summarize, writeReport } from "./report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../../..");
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const resolveTree = (p) => path.resolve(p.replace(/^~(?=\/)/, os.homedir()));
const resolveApp = (a) => a.includes("/") ? resolveTree(a) : path.join("/Applications", a.endsWith(".app") ? a : `${a}.app`);

const spec = JSON.parse(readFileSync(path.join(HERE, "scenarios.json"), "utf8"));
const wanted = opt("--scenarios", ""), set = opt("--set", "all");
const scenarios = spec.scenarios.filter((s) => (set === "all" || s.set === set) && (wanted === "" || wanted.split(",").some((w) => s.id.startsWith(w))));
if (scenarios.length === 0) { console.error(`no scenario matches ${wanted}`); process.exit(2); }
const renderers = opt("--renderers", "dom,canvas,gpu,mac").split(",");
const rounds = Number(opt("--rounds", 3));
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outDir = path.resolve(opt("--out", path.join(ROOT, "my-apps/bench-results", `interactive-${stamp}`)));
mkdirSync(outDir, { recursive: true });
const scratch = mkdtempSync(path.join(os.tmpdir(), "declare-bench-"));

// the trees being measured: this one, and a second when comparing revisions
const variants = [{ label: opt("--label-a", "A"), root: ROOT, app: opt("--app", process.env.DECLARE_MAC_APP ?? "Declare Mac") }];
if (opt("--b", "")) variants.push({ label: opt("--label-b", "B"), root: resolveTree(opt("--b")), app: opt("--b-app", "") });
for (const v of variants) {
  if (!existsSync(path.join(v.root, "server/create.mjs"))) { console.error(`not a Declare tree: ${v.root}`); process.exit(2); }
  if (renderers.includes("mac")) {
    if (!v.app) { console.error(`--b-app is needed to run the Mac host for ${v.root}`); process.exit(2); }
    v.mac = macApp(resolveApp(v.app));
  }
  const { createDeclareServer } = await import(pathToFileURL(path.join(v.root, "server/create.mjs")).href);
  const server = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: v.root }, { prefix: "/declare/", dir: v.root, platform: true }], mode: "distro" });
  v.http = http.createServer(server.handler).on("upgrade", server.upgrade);
  await new Promise((r) => v.http.listen(0, "127.0.0.1", r));
  v.origin = `http://127.0.0.1:${v.http.address().port}`;
  v.tree = treeBuild(v.root);
}
if (variants.length === 2 && renderers.includes("mac") && variants[0].mac.pipe === variants[1].mac.pipe && variants[0].mac.binary === variants[1].mac.binary)
  console.error("note: both trees use the same Mac app — the Mac rows compare the trees' programs, not their hosts");

const meta = {
  tool: "interactive", scenariosVersion: spec.version, size: spec.size, inputEvery: spec.inputEvery,
  started: new Date().toISOString(), machine: machine(), loadBefore: load(), rounds, renderers,
  scenarios: scenarios.map(({ id, name, app, window }) => ({ id, name, app, window })),
  variants: variants.map((v) => ({ label: v.label, tree: v.tree, mac: v.mac ? { app: v.mac.app, toolchain: v.mac.toolchain } : null })),
};
const results = [];
const save = () => writeFileSync(path.join(outDir, "results.json"), JSON.stringify({ meta, results }, null, 1));

for (let round = 1; round <= rounds; round++) {
  for (const sc of scenarios) {
    // each renderer's trees side by side; the whole order reverses every other round
    const order = renderers.flatMap((rd) => variants.map((v) => [v, rd]));
    if (round % 2 === 0) order.reverse();
    for (const [v, rd] of order) {
      const job = { origin: v.origin, scenario: sc, size: spec.size, inputEvery: spec.inputEvery, scratch };
      const before = load();
      const r = rd === "mac" ? await macRun({ ...job, app: v.mac }) : await chromeRun({ ...job, renderer: rd });
      Object.assign(r, { scenario: sc.id, variant: v.label, round, loadBefore: before, loadAfter: load() });
      if (r.chrome && !meta.chrome) meta.chrome = r.chrome;
      results.push(r);
      save();
      const total = r.seg ? Object.values(r.seg).reduce((s, x) => s + (x ?? 0), 0) / Math.max(1, r.frames) : 0;
      console.error(`r${round} ${sc.id.padEnd(16)} ${(variants.length > 1 ? v.label + " " : "") + rd.padEnd(6)} ` + (r.error ? `ERROR ${r.error}` :
        `${String(r.frames).padStart(4)} frames  ${total.toFixed(2)} ms/frame  ` +
        Object.entries(r.seg).filter(([, x]) => x !== null).map(([k, x]) => `${k} ${(x / Math.max(1, r.frames)).toFixed(2)}`).join("  ") +
        `  gap ${r.gapMax}  hitches ${r.hitches}  settle ${r.settleMs}` +
        `\n      busiest: ${r.threads.slice(0, 4).map((t) => `${t.name} ${(t.ms / Math.max(1, r.frames)).toFixed(2)}`).join(", ")}`));
    }
  }
}
meta.finished = new Date().toISOString();
meta.loadAfter = load();
save();
for (const v of variants) v.http.close();
writeReport({ meta, results }, path.join(outDir, "report.html"));
console.log(summarize({ meta, results }));
console.log(`\n${outDir}/results.json\n${outDir}/report.html`);
