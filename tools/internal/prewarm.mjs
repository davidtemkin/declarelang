// tools/internal/prewarm.mjs — generate the COMMITTED pre-warm cache (bundles/cache/).
//
// The static deploy's default model is UNIFORM browser-compile: the deployed
// `.declare` SOURCE is the source of truth, compiled in the browser on load
// (browser/boot-uniform.js). This tool adds an OPTIONAL, additive tier on top —
// a curated set of high-traffic programs shipped PRECOMPILED so the browser can
// render them with no compiler download and no recompile (browser/prewarm-cache.js).
//
//   node tools/internal/prewarm.mjs
//
// For each curated program it writes bundles/cache/<key>.json for two kinds:
//   • run — the compiled program as the parsed, checked, deps-applied program
//     object (`programJson`, what every reader instantiates with no parser)
//     + the source, plus the dependency CLOSURE
//     rewritten for the browser: every FILE read becomes a DEPLOY-RELATIVE id with a
//     CONTENT-HASH validator the browser re-derives by GET-and-hash. That is what
//     makes the tier self-validating and drift-proof. (Library reads are KEPT — a
//     class's source shapes the output like any include, and the browser's own
//     compile records them too. Only the runtime/compiler BUNDLE stays out, gated by
//     BUILD_ID. An earlier note here claimed they were dropped; they never were.)
//   • segments — { path, segments } for the code viewer, served by the
//     service worker's `?segments` route (it builds the key itself).
//   • sizes — the production build's size report for the Viewer's Sizes tab,
//     served by the service worker's `?sizes` route the same way.
//
// (The `crawler` kind was removed 2026-08-12 — nothing ever read it. See the
// note at the write site.)
//
// NO BUILD_ID is written into the artifacts: they live under bundles/, which the
// derive chain (tools/internal/derive.mjs → stamp-version.mjs) hashes into the
// BUILD_ID AFTER this runs. Embedding the id would be circular; the closure
// re-check is the real freshness gate. The hook runs this BEFORE stamping so a
// commit ships freshly-regenerated artifacts — but correctness never depends on
// it: an un-regenerated artifact simply reads stale and boot falls through to
// compile the live source. Writes are idempotent (only changed files rewritten),
// and artifacts no longer produced are pruned.

import path from "node:path";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { lineMetrics } from "../../compiler/dist/compile-node.js";
import { PREWARMED } from "../../browser/prewarm-manifest.js";
import { pool } from "./pool.mjs";
import { fileSet, setHash } from "./filesets.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CACHE_DIR = path.join(ROOT, "bundles", "cache");

// The curated set is a DECLARATION, and it lives in browser/prewarm-manifest.js so
// the readers can consult it too — boot asks "is there a build for this program?"
// before requesting anything, instead of computing a key and discovering the answer
// as a 404. This tool is one of that list's three readers; it writes an artifact per
// entry. (prewarm-cache.js stays the oracle for HOW a key is computed.)
const PROGRAMS = PREWARMED;

mkdirSync(CACHE_DIR, { recursive: true });

const generated = new Set();
let wrote = 0, skipped = 0;

function writeArtifact(name, json) {
  const file = path.join(CACHE_DIR, name);
  generated.add(name);
  if (existsSync(file) && readFileSync(file, "utf8") === json) { skipped++; return json.length; }
  writeFileSync(file, json);
  wrote++;
  return json.length;
}

// The homepage's figures, computed rather than claimed: line metrics for the
// apps it cites, written beside it as its own material (stats.json — the same
// pattern as language.json, so the live page, the dev server, and both crawls
// read the same bytes). Before the compile loop when both halves run in one
// pass; under derive, its own rule (see the split note below).
if (!process.argv.includes("--no-stats")) {
const stats = {}, builders = pool(path.join(HERE, "prewarm-worker.mjs"));
const calendar = builders.run({ calendarParts: true });
await Promise.all(["apps/homepage/homepage.declare", "apps/calendar/calendar.declare",
                   "apps/tracker/tracker.declare", "apps/desktop/desktop.declare",
                   "apps/todo/todo.declare"].map(async (rel) => {
  const src = readFileSync(path.join(ROOT, rel), "utf8");
  const name = path.basename(rel, ".declare");
  stats[name] = null;                           // (its place in the file, whichever build ends first)
  // the "over the wire" figure is the STANDALONE PRODUCTION BUILD — declarec's
  // package for this one app (its page, its one file of runtime + program +
  // page host, its islands' artifacts), gzipped: what a deploy of the app
  // ships, which is the number the caption promises. The distro's own page
  // for the same app downloads the uniform boot and this program's artifact
  // instead — a different, capable arrangement (hosting.md), not the one
  // measured here.
  stats[name] = { ...lineMetrics(src), ...await builders.run({ figures: rel }) };
}));
// The to-do app, the program the skill has an agent read first, is two files
// read together: its own, and the parts it includes. Prose cites both.
{
  const parts = lineMetrics(readFileSync(path.join(ROOT, "apps/todo/todo-parts.declare"), "utf8"));
  stats.todo.codeWithParts = stats.todo.code + parts.code;
}
// The calendar's build, block by block — what the Architecture page draws to
// scale (Fig. 4) and quotes in its prose: site-figures.mjs, from the same
// production builds, DOM and canvas, and the Mac host's own backend.
stats.calendarParts = await calendar;
builders.close();
const statsFile = path.join(ROOT, "apps/homepage/stats.json");
const statsJson = JSON.stringify(stats, null, 2) + "\n";
if (!existsSync(statsFile) || readFileSync(statsFile, "utf8") !== statsJson) {
  writeFileSync(statsFile, statsJson);
  console.log(`prewarm: wrote apps/homepage/stats.json (${Object.entries(stats).filter(([, v]) => v.code !== undefined).map(([k, v]) => `${k} ${v.code} code · ${(v.wireGzip / 1024).toFixed(1)}KB gz`).join(", ")})`);
}
}

// The two halves are SEPARATE derive rules, because they sit on opposite sides
// of stamp-stats: the stats above are an input to the figure stamping, while the
// compile-and-crawl loop below READS the stamped prose — the homepage crawl
// fetches declare-faq.md and docs/declare.md, so it must run after their figures
// are current. As one pass, the crawl always carried LAST round's figures (the
// same one-round lag the buildId had), which the derive graph refused the moment
// the edges were declared. `--stats-only` is the first rule; `--no-stats` the
// second; a bare run still does both, stats first (the standalone behavior).
if (process.argv.includes("--stats-only")) process.exit(0);

console.log(`prewarm: generating committed cache for ${PROGRAMS.length} program(s) → bundles/cache/`);

// `--timing`: how long each program took to come back.
const TIMING = process.argv.includes("--timing");

// EACH PROGRAM BY A WORKER (prewarm-worker.mjs, pool.mjs), and only when something that goes into
// its artifacts changed since they were made. What goes into them: the toolchain (the compiler, the
// runtime, the library, the page boot, the build tool and its packages), everything in the program's
// own folder, and every file its compile read, or looked for and did not find. A program that opens others (`ship`, an island) carries
// them in its build, so everything in apps/ goes into its. The record is this clone's own
// (.derive/prewarm.json); `--fresh` passes it over, and a record whose artifact is not on disk as it
// was written counts for nothing.
const LEDGER = path.join(ROOT, ".derive/prewarm.json");
const ledger = existsSync(LEDGER) && !process.argv.includes("--fresh") ? JSON.parse(readFileSync(LEDGER, "utf8")) : {};
const toolchain = setHash(ROOT, fileSet(ROOT, ["compiler/dist", "runtime/dist", "library", "browser", "package-lock.json",
  "tools/declarec.mjs", { dir: "tools/internal", ext: ".mjs", exclude: ["doc", "gpu", "sim", "hooks"] }]));
const inApp = (dir) => ({ dir, exclude: ["dist", "tests", "index.html", "README.md"] });
const opensOthers = (files) => files.some((f) => f.startsWith("apps/") && f.endsWith(".declare") && existsSync(path.join(ROOT, f)) && /\bship\s*\[|\b(App|DOM)?Island\b/.test(readFileSync(path.join(ROOT, f), "utf8")));
function inputsOf(prog, deps) {
  const own = [...fileSet(ROOT, [inApp(path.dirname(prog.main))])];
  const set = new Set([...own, ...deps]);
  if (opensOthers([...set])) for (const f of fileSet(ROOT, [inApp("apps"), "docs/declare.md"])) set.add(f);
  return setHash(ROOT, set) + toolchain + JSON.stringify(prog);
}
const shaOf = (s) => createHash("sha1").update(s).digest("hex");
const asWritten = (rec) => Object.entries(rec.files).every(([n, h]) => { const f = path.join(CACHE_DIR, n); return existsSync(f) && shaOf(readFileSync(f, "utf8")) === h; });

const next = {};
const changed = PROGRAMS.filter((prog) => {
  const rec = ledger[prog.main];
  if (rec === undefined || rec.key !== inputsOf(prog, rec.deps) || !asWritten(rec)) return true;
  for (const n of Object.keys(rec.files)) generated.add(n);
  next[prog.main] = rec;
  return false;
});
const kept = PROGRAMS.length - changed.length;
const workers = pool(path.join(HERE, "prewarm-worker.mjs"), { of: changed.length });
await Promise.all(changed.map(async (prog) => {
  const t = Date.now();
  const { files, deps, line } = await workers.run(prog);
  const written = {};
  for (const { name, json } of files) { writeArtifact(name, json); written[name] = shaOf(json); }
  next[prog.main] = { key: inputsOf(prog, deps), deps, files: written };
  console.log(`  ${prog.main.padEnd(38)} ${line}${TIMING ? ` · ${((Date.now() - t) / 1000).toFixed(1)} s from the start` : ""}`);
}));
workers.close();
mkdirSync(path.dirname(LEDGER), { recursive: true });
writeFileSync(LEDGER, JSON.stringify(next, null, 1) + "\n");
if (kept > 0) console.log(`  ${kept} program(s) as they were: nothing that goes into them changed`);

// Prune artifacts no longer produced (a program dropped from the curated set, or
// a kind removed) so bundles/cache/ exactly reflects the manifest.
let pruned = 0;
for (const f of readdirSync(CACHE_DIR)) {
  if (f.endsWith(".json") && !generated.has(f)) { unlinkSync(path.join(CACHE_DIR, f)); pruned++; }
}
console.log(`prewarm: ${wrote} written, ${skipped} unchanged${pruned ? `, ${pruned} pruned` : ""} · ${generated.size} artifact(s)`);
