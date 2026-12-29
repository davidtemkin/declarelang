// prewarm-worker.mjs — one program's committed artifacts: its run artifact, the Viewer's segments
// and its size report (prewarm.mjs asks, and writes them; pool.mjs runs these).
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { compileTracked, highlight } from "../../compiler/dist/compile-node.js";
import { programFromCompiled } from "../../compiler/dist/program-build.js";
import { fnv1a } from "../../compiler/dist/closure.js";
import { prewarmKey } from "../../browser/prewarm-cache.js";
import { buildProduction, compactValue, minifyBodies } from "../declarec.mjs";
import { calendarParts } from "./site-figures.mjs";
import { serve } from "./pool.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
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

// The program compiles once here, in both currencies: the
// merged text (compileTracked — the closure, the viewer's text fallback) and
// the PROGRAM object (compiler/src/program-build.ts — what the run artifact
// carries as `programJson`, what a site module inlines, and what a hosting
// page unions its registry over).
async function compileEntry(prog) {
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
  return { src, tracked, pb };
}

/** A program's run artifact — the ONE compiled form of it on the distro: the
 *  parsed, checked, deps-applied program object, compacted exactly as a
 *  production build embeds it (hydrateProgram restores the elided fields at
 *  load), plus the dependency closure the tier validates by. What a page's
 *  module fetches for its own program, what an island's mount loads, what the
 *  uniform boot renders. No source text: the Viewer reads a program's source
 *  as its own page (boot-source), never a run page. */
function runArtifact(prog, { tracked, pb }) {
  return {
    main: prog.main, kind: "run", props: prog.props,
    programJson: JSON.parse(JSON.stringify(pb.program, compactValue)),
    closure: browserClosure(tracked.closure, prog.props),
  };
}


serve(async (job) => {
  // (the homepage's figures: what an app's production build weighs, and the calendar's by part)
  if (job.figures !== undefined) {
    const src = readFileSync(path.join(ROOT, job.figures), "utf8");
    const built = await buildProduction(src, { name: path.basename(job.figures, ".declare"), originDir: path.join(ROOT, path.dirname(job.figures)) });
    if (!built.ok) throw new Error(`prewarm stats: ${job.figures} failed the production build\n${built.report}`);
    return { wireGzip: built.sizes.totalGzip, programGzip: built.sizes.programGzip };
  }
  if (job.calendarParts) return calendarParts(readFileSync(path.join(ROOT, "apps/calendar/calendar.declare"), "utf8"), path.join(ROOT, "apps/calendar"));
  const prog = job;
  const files = [];
  const writeArtifact = (key, artifact) => { files.push({ name: key + ".json", json: JSON.stringify(artifact) + "\n" }); };
  const made = await compileEntry(prog), { src } = made;
  const artifact = runArtifact(prog, made);
  const closureRun = artifact.closure;
  const sizes = [];
  writeArtifact(prewarmKey(prog.main, "run", prog.props), artifact);
  sizes.push(`run ${(gzipSync(Buffer.from(JSON.stringify(artifact))).length / 1024).toFixed(1)}KB gz`);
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
  // The `crawler` kind was removed 2026-08-12 — the ONLY one that was truly dead.
  // It was unreachable (boot-extract.js asked loadPrewarm for kind "seo"; this
  // wrote "crawler", so the key never matched, and the identity guard would have
  // refused it anyway), redundant, and structurally unfit: it is reachable only
  // through `?extract`, which needs a browser running JS with the service worker
  // installed — which a crawler is not. Crawler content has to be IN THE HTML,
  // and it is: bake-homepage-crawler.mjs injects the homepage's extraction into
  // index.html itself. A second page wanting it is another BAKE, not a kind here.
  return { files, deps: closureRun.entries.map((e) => e.id), line: `${closureRun.entries.length} dep(s) · ${sizes.join(" · ")}` };
});
