// build-mac — the Mac app's two bundles, written to mac-host/.build/bundles/ for the
// app build (build-mac-app.mjs) to bake in. They are build outputs, never committed.
//
//   declare-mac.js           the runtime + the mac backend + the boot ladder, as ONE
//                            script (JavaScriptCore has no module loader — an IIFE is
//                            the honest delivery, and it is what the Swift shell
//                            evaluates after mac-env.js).
//   declare-compiler-mac.js  the one compiler, bundles/declare-compiler.js, wrapped the
//                            same way, exposing globalThis.__declareCompiler — loaded
//                            ON DEMAND for the client-compile tier, so a
//                            server-compiled boot never pays for it.
//
// Run by build-mac-app.mjs after derive's tsc and bundles steps (it needs runtime/dist
// and bundles/declare-compiler.js).

import { build } from "esbuild";
import { blockOf, BLOCK_LABELS } from "./runtime-blocks.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { macFlags } from "./dev-build.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "mac-host/.build/bundles");     // baked into the app; never committed
mkdirSync(OUT, { recursive: true });

const kb = (n) => (n / 1024).toFixed(0) + " KB";

// MINIFIED, like every other shipped bundle. This was missing, and it cost
// more than whitespace: the compiler entry imports the ALREADY-MINIFIED
// bundles/declare-compiler.js, so esbuild re-parsed it and PRETTY-PRINTED it
// back out — 4.20 MB of input leaving as 5.73 MB. Measured, both bundles:
//
//     declare-mac.js        736 KB → 298 KB   (gz 193 → 96 KB)
//     declare-compiler-mac  5.73 MB → 4.20 MB (gz 1.26 → 1.14 MB)
//
// It is also the ONLY lever on download size. Any container (dmg, zip, pkg)
// compresses in transit, so shipping compressed bytes on disk saves nothing
// there; minification removes content rather than redundancy, so its ~10% off
// the gzipped figure is the part that actually survives the trip.
//
// Safe by precedent: build-boot.mjs and build-compiler.mjs both minify, so
// every browser user already runs this runtime and this compiler mangled.
async function bundle(entry, outfile, globalName, { keepNames = false, define = {}, sizes = null } = {}) {
  const r = await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    globalName,
    platform: "browser",
    target: ["safari17"],
    outfile,
    write: true,
    minify: true,
    // ⚠ KEEP CLASS NAMES IN THE RUNTIME. The runtime labels constraints and
    // diagnostics with `this.constructor.name` (view.ts `.draw`, rich-text.ts
    // `.render`, state.ts's gated-state error, …), and unlike the web — where
    // dev loads runtime/dist unminified and only production ships the bundle —
    // the Mac host ALWAYS runs this bundle. Mangling here would degrade every
    // introspection answer the host can give, permanently. Measured cost: 10 KB.
    // Nothing keys a LOOKUP on a JS name (every `.name` in the runtime is a
    // parsed-program field), so this is legibility, not correctness.
    keepNames,
    define,
    legalComments: "none",
    logLevel: "silent",
    metafile: sizes !== null,
  });
  if (r.errors.length) { console.error(r.errors); process.exit(1); }
  const buf = readFileSync(outfile);
  console.log(`  ${path.basename(outfile)} — ${kb(buf.length)} raw · ${kb(gzipSync(buf).length)} gzipped`);
  if (sizes !== null) writeFileSync(sizes, JSON.stringify(runtimeSizes(r.metafile, buf)));
}

/** What the app's runtime bundle weighs, by module and by block — the Sizes tab's runtime
 *  part on the Mac (CompileService.sizesReport), as declarec's report gives it on the web.
 *  The Mac app carries the whole runtime for every program, so every module is aboard. A
 *  module's gzip is its share of the bundle's, by its minified bytes. */
function runtimeSizes(metafile, buf) {
  const raw = buf.length, gzip = gzipSync(buf).length;
  const name = (input) => {
    const m = /(?:^|[/\\])(runtime[/\\]dist|browser)[/\\](.+)\.js$/.exec(input);
    return m === null ? input : (m[1] === "browser" ? "browser/" : "") + m[2].replace(/\\/g, "/");
  };
  const inputs = Object.values(metafile.outputs)[0].inputs;
  const modules = Object.entries(inputs).map(([f, v]) => ({ module: name(f), raw: v.bytesInOutput }));
  const counted = modules.reduce((t, m) => t + m.raw, 0);
  for (const m of modules) m.gzip = Math.round(m.raw * gzip / Math.max(1, counted));
  modules.sort((a, b) => b.raw - a.raw);
  const blocks = new Map();
  // the Mac's own renderer and boot are a block of their own; the web's renderers, which the
  // bundle still carries, keep theirs under its true name
  const macBlock = (m) => m === "mac-backend" || m.startsWith("browser/mac-") ? "mac" : blockOf(m);
  const label = (b) => b === "mac" ? "Mac renderer and boot" : b === "backend" ? "DOM and canvas renderers (unused here)" : BLOCK_LABELS[b] ?? b;
  for (const m of modules) {
    const b = macBlock(m.module);
    const e = blocks.get(b) ?? { block: b, label: label(b), raw: 0, gzip: 0 };
    e.raw += m.raw; e.gzip += m.gzip;
    blocks.set(b, e);
  }
  return { raw, gzip, modules, core: [...blocks.values()].sort((a, b) => b.gzip - a.gzip) };
}

// The compiler entry: a tiny wrapper so the bundle exposes exactly the calls
// the native host uses — the program compile (the compile thread and the
// in-context fallback), the library registration, and the reader's highlighter
// and the program index (line counts, where each class lives).
const COMPILER_ENTRY = path.join(OUT, ".compiler-mac-entry.js");
writeFileSync(COMPILER_ENTRY, `
import { compileProgram, setDefaultLibrary, highlight, readerAnswer, parseProgram } from "${path.join(ROOT, "bundles/declare-compiler.js").replace(/\\/g, "/")}";
// The Sizes tab's program part on the Mac (CompileService.sizesReport): a compiled program,
// as the compile cache holds it, split the way declarec's report splits a shipped one — each
// declaration by kind, with the file it came from, and the compiled tree with the rest — each
// piece as the exact JSON the cache stores.
const KINDS = [["classes", "class"], ["shapes", "schema"], ["styles", "style"], ["fonts", "font"], ["scripts", "script"]];
function sizePieces(json) {
  const program = JSON.parse(json);
  const pieces = [];
  for (const [k, kind] of KINDS) for (const d of program[k] ?? [])
    pieces.push({ kind, name: d.name ?? (kind === "script" ? "script" : "?"), file: d.pos?.file ?? "", json: JSON.stringify(d) });
  const rest = Object.fromEntries(Object.entries(program).filter(([k]) => !KINDS.some(([d]) => d === k)));
  pieces.push({ kind: "structure", name: "structure (the compiled tree)", file: "", json: JSON.stringify(rest) });
  return JSON.stringify({ pieces });
}
globalThis.__declareCompiler = { compileProgram, setDefaultLibrary, highlight, readerAnswer, sizePieces, parseProgram };
`);

console.log("build-mac:");
// THE KERNEL IS THE ONE LINKED INTO THE APP (build-flags.d.ts __DECLARE_KERNEL__):
// the runtime binds it, keeps the JavaScript kernel for debugging the kernel
// itself, and carries no WebAssembly.
await bundle(path.join(ROOT, "browser/mac-boot.js"), path.join(OUT, "declare-mac.js"), "DeclareMac",
             { keepNames: true, define: macFlags(), sizes: path.join(OUT, "declare-mac-sizes.json") });
// No keepNames for the compiler: its input is the web bundle, already minified
// without them, so there are no original names left to preserve — asking would
// cost 220 KB to pin identifiers esbuild had already mangled upstream.
await bundle(COMPILER_ENTRY, path.join(OUT, "declare-compiler-mac.js"), "DeclareCompilerMac");
console.log("  (mac-env.js is served as-is — it must run BEFORE the bundle)");
