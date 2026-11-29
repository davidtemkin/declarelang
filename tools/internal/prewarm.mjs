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
import { gzipSync } from "node:zlib";
import { compileTracked, lineMetrics, highlight } from "../../compiler/dist/compile-node.js";
import { programFromCompiled } from "../../compiler/dist/program-build.js";
import { fnv1a } from "../../compiler/dist/closure.js";
import { prewarmKey } from "../../browser/prewarm-cache.js";
import { PREWARMED } from "../../browser/prewarm-manifest.js";
import { buildProduction, compactValue, minifyBodies } from "../declarec.mjs";
import { calendarParts } from "./site-figures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CACHE_DIR = path.join(ROOT, "bundles", "cache");

// The curated set is a DECLARATION, and it lives in browser/prewarm-manifest.js so
// the readers can consult it too — boot asks "is there a build for this program?"
// before requesting anything, instead of computing a key and discovering the answer
// as a 404. This tool is one of that list's three readers; it writes an artifact per
// entry. (prewarm-cache.js stays the oracle for HOW a key is computed.)
const PROGRAMS = PREWARMED;

const toPosix = (p) => p.split(path.sep).join("/");

/** Rewrite one disk closure entry for the browser: deploy-relative id + a
 *  content-hash validator (or {missing} preserved). Dirs are dropped by the
 *  caller (the Node include host records only files, but be defensive). */
function browserEntry(e) {
  const id = toPosix(path.relative(ROOT, e.id));
  if (e.v?.missing) return { id, kind: "file", v: { missing: true } };
  return { id, kind: "file", v: { hash: fnv1a(readFileSync(e.id, "utf8")) } };
}

/** The browser-shaped closure for a compile: every FILE the compile read — the
 *  main source, its `include`s, the auto-included class library it actually
 *  resolved, and the manifest — each a deploy-relative content-hash entry. This is
 *  the SAME set compileTracked records on both hosts; the browser re-probes it by
 *  content hash exactly as the Node side re-probes by disk stat, so a class edit
 *  invalidates uniformly with no build step. Only the runtime/compiler BUNDLE stays
 *  out (a load-time artifact, BUILD_ID-gated). Dirs carry no source, so drop them. */
function browserClosure(closure, props) {
  const entries = closure.entries
    .filter((e) => e.kind === "file")
    .map(browserEntry);
  return { entries, props };
}

mkdirSync(CACHE_DIR, { recursive: true });

const generated = new Set();
let wrote = 0, skipped = 0;

function writeArtifact(key, artifact) {
  const file = path.join(CACHE_DIR, key + ".json");
  const json = JSON.stringify(artifact) + "\n";
  generated.add(key + ".json");
  if (existsSync(file) && readFileSync(file, "utf8") === json) { skipped++; return json.length; }
  writeFileSync(file, json);
  wrote++;
  return json.length;
}

// ── the compiles, once per program ─────────────────────────────────────────
// Every curated program compiles ONCE per run, in both currencies at once: the
// merged text (compileTracked — the closure, the viewer's text fallback) and
// the PROGRAM object (compiler/src/program-build.ts — what the run artifact
// carries as `programJson`, what a site module inlines, and what a hosting
// page unions its registry over).
const COMPILED = new Map();   // main → { src, absMain, tracked, pb }
async function compileEntry(prog) {
  const hit = COMPILED.get(prog.main);
  if (hit !== undefined) return hit;
  const absMain = path.join(ROOT, prog.main);
  if (!existsSync(absMain)) throw new Error(`prewarm: ${prog.main} does not exist`);
  const src = readFileSync(absMain, "utf8");
  const tracked = await compileTracked(src, { originDir: path.dirname(absMain), mainId: absMain, props: prog.props });
  if (tracked.source === null || tracked.errors?.length) {
    throw new Error(`prewarm: ${prog.main} did not compile:\n` +
      (tracked.errors ?? []).map((e) => "  " + (e.pos?.line != null ? `line ${e.pos.line}: ` : "") + e.message).join("\n"));
  }
  const pb = await programFromCompiled(tracked);
  if (pb.program === null) throw new Error(`prewarm: ${prog.main} did not build as a program:\n${pb.report}`);
  // the artifact's bodies are shipped bytes: whitespace-minified exactly as a
  // production build's are (positions are already stripped; comments are the
  // author's, and every diagnostic a body could raise was raised at compile)
  await minifyBodies(pb.program);
  const out = { src, absMain, tracked, pb };
  COMPILED.set(prog.main, out);
  return out;
}

/** A program's run artifact — the ONE compiled form of it on the distro: the
 *  parsed, checked, deps-applied program object, compacted exactly as a
 *  production build embeds it (hydrateProgram restores the elided fields at
 *  load), plus the dependency closure the tier validates by. What a page's
 *  module fetches for its own program, what an island's mount loads, what the
 *  uniform boot renders. No source text: the Viewer reads a program's source
 *  as its own page (boot-source), never a run page. */
function runArtifact(prog) {
  const { tracked, pb } = COMPILED.get(prog.main);
  return {
    main: prog.main, kind: "run", props: prog.props,
    programJson: JSON.parse(JSON.stringify(pb.program, compactValue)),
    closure: browserClosure(tracked.closure, prog.props),
  };
}

// The homepage's figures, computed rather than claimed: line metrics for the
// apps it cites, written beside it as its own material (stats.json — the same
// pattern as language.json, so the live page, the dev server, and both crawls
// read the same bytes). Before the compile loop when both halves run in one
// pass; under derive, its own rule (see the split note below).
if (!process.argv.includes("--no-stats")) {
const stats = {};
for (const rel of ["apps/homepage/homepage.declare", "apps/calendar/calendar.declare",
                   "apps/tracker/tracker.declare", "apps/desktop/desktop.declare",
                   "apps/todo/todo.declare"]) {
  const src = readFileSync(path.join(ROOT, rel), "utf8");
  const name = path.basename(rel, ".declare");
  // the "over the wire" figure is the STANDALONE PRODUCTION BUILD — declarec's
  // package for this one app (its page, its one file of runtime + program +
  // page host, its islands' artifacts), gzipped: what a deploy of the app
  // ships, which is the number the caption promises. The distro's own page
  // for the same app downloads the uniform boot and this program's artifact
  // instead — a different, capable arrangement (hosting.md), not the one
  // measured here.
  const built = await buildProduction(src, { name, originDir: path.join(ROOT, path.dirname(rel)) });
  if (!built.ok) throw new Error(`prewarm stats: ${rel} failed the production build\n${built.report}`);
  stats[name] = { ...lineMetrics(src), wireGzip: built.sizes.totalGzip, programGzip: built.sizes.programGzip };
}
// The to-do app, the program the skill has an agent read first, is two files
// read together: its own, and the parts it includes. Prose cites both.
{
  const parts = lineMetrics(readFileSync(path.join(ROOT, "apps/todo/todo-parts.declare"), "utf8"));
  stats.todo.codeWithParts = stats.todo.code + parts.code;
}
// The calendar's build, block by block — what the Architecture page draws to
// scale (Fig. 4) and quotes in its prose: site-figures.mjs, from the same
// production builds, DOM and canvas, and the Mac host's own backend.
stats.calendarParts = await calendarParts(readFileSync(path.join(ROOT, "apps/calendar/calendar.declare"), "utf8"),
  path.join(ROOT, "apps/calendar"));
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

// `--timing`: a line per STEP as it happens, with its own cost. This script is the
// slowest thing in the commit path — it recompiles every program and executes the
// crawler pages to t=0 (in Node; no browser is involved) — and it printed only a
// per-program summary AFTER the work, so a long run was indistinguishable from a
// hang. Real-time visibility is worth one flag.
const TIMING = process.argv.includes("--timing");
let stepT0 = Date.now();
const step = (label) => {
  if (!TIMING) return;
  const dt = Date.now() - stepT0;
  stepT0 = Date.now();
  process.stdout.write(`  ${String(dt).padStart(6)}ms  ${label}\n`);
};

for (const prog of PROGRAMS) {
  const { src } = await compileEntry(prog);
  const artifact = runArtifact(prog);
  const closureRun = artifact.closure;
  const sizes = [];
  writeArtifact(prewarmKey(prog.main, "run", prog.props), artifact);
  sizes.push(`run ${(gzipSync(Buffer.from(JSON.stringify(artifact))).length / 1024).toFixed(1)}KB gz`);
  step(`${prog.main} · compile + run artifact`);
  {
    // The VIEWER artifacts — every prebaked app ships its reader too: the
    // highlighted segments the dev server serves as `?segments`, here committed
    // so the static host's viewer (standalone or embedded) shows the same
    // reader. READ BY THE SERVICE WORKER, which builds the key itself
    // (service-worker.js segmentsResponse) rather than going through
    // loadPrewarm — so a grep for loadPrewarm call sites does not find this
    // consumer. Validated against the ONE file the segments derive from — the
    // program's own source. The line metrics are not here: the worker counts
    // them, since the whole-app figure reads every included file.
    const payload = { path: prog.main, segments: highlight(src) };
    writeArtifact(prewarmKey(prog.main, "segments", {}), {
      main: prog.main, kind: "segments", props: {},
      payload,
      closure: { entries: [{ id: prog.main, kind: "file", v: { hash: fnv1a(src) } }], props: {} },
    });
    sizes.push(`segments ${(gzipSync(Buffer.from(JSON.stringify(payload))).length / 1024).toFixed(1)}KB gz`);
  }
  step(`${prog.main} · segments`);
  {
    // The Sizes tab's report — the production build the dev server makes on
    // `?sizes`, which a static host cannot: the same build (the program's own
    // flags, report on, nothing written), committed beside the segments and
    // validated the same way, by the program's own source.
    const name = path.basename(prog.main, ".declare");
    const built = await buildProduction(src, { name, originDir: path.join(ROOT, path.dirname(prog.main)), sizes: true });
    if (!built.ok) throw new Error(`prewarm: ${prog.main} failed the production build\n${built.report}`);
    writeArtifact(prewarmKey(prog.main, "sizes", {}), {
      main: prog.main, kind: "sizes", props: {},
      payload: built.sizesReport,
      closure: { entries: [{ id: prog.main, kind: "file", v: { hash: fnv1a(src) } }], props: {} },
    });
    sizes.push(`sizes ${(gzipSync(Buffer.from(JSON.stringify(built.sizesReport))).length / 1024).toFixed(1)}KB gz`);
  }
  step(`${prog.main} · sizes`);
  // The `crawler` kind was removed 2026-08-12 — the ONLY one that was truly dead.
  // It was unreachable (boot-extract.js asked loadPrewarm for kind "seo"; this
  // wrote "crawler", so the key never matched, and the identity guard would have
  // refused it anyway), redundant, and structurally unfit: it is reachable only
  // through `?extract`, which needs a browser running JS with the service worker
  // installed — which a crawler is not. Crawler content has to be IN THE HTML,
  // and it is: bake-homepage-crawler.mjs injects the homepage's extraction into
  // index.html itself. A second page wanting it is another BAKE, not a kind here.
  console.log(`  ${prog.main.padEnd(38)} ${closureRun.entries.length} dep(s) · ${sizes.join(" · ")}`);
}

// Prune artifacts no longer produced (a program dropped from the curated set, or
// a kind removed) so bundles/cache/ exactly reflects the manifest.
let pruned = 0;
for (const f of readdirSync(CACHE_DIR)) {
  if (f.endsWith(".json") && !generated.has(f)) { unlinkSync(path.join(CACHE_DIR, f)); pruned++; }
}
console.log(`prewarm: ${wrote} written, ${skipped} unchanged${pruned ? `, ${pruned} pruned` : ""} · ${generated.size} artifact(s)`);
