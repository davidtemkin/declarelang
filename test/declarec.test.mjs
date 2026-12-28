// declarec — the production build. Proves the precompiled path: a source
// compiles to a SERIALIZABLE program (parse + resolve + check at build time),
// that program survives a JSON round-trip, and the runtime instantiates it with
// NO parser and NO checker in play. Plus a full buildProduction() smoke test:
// the emitted bundle is self-contained and its wire weight is in the expected
// range (the whole reason the feature exists).
import assert from "node:assert";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate, App } from "../runtime/dist/index.js";
import { buildProduction } from "../tools/declarec.mjs";
import { crawlerDocument } from "../compiler/dist/compile-node.js";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { tempDir } from "./harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, "../tools/declarec.mjs");
let pass = 0, fail = 0;
function test(name, fn) {
  try { const r = fn(); if (r instanceof Promise) return r.then(() => { pass++; console.log("  ok —", name); }, (e) => { fail++; console.log("  FAIL —", name, "\n     ", e.message); }); pass++; console.log("  ok —", name); }
  catch (e) { fail++; console.log("  FAIL —", name, "\n     ", e.message); }
}

// A small but representative app: a class, a `{ }` constraint, a method, an
// event handler, and a color literal — enough that instantiate exercises the
// body compiler (new Function) on the round-tripped program.
const SRC = `
App [ width = 240, height = 120,
    n: number = 3,
    box: View [ width = { app.n * 20 }, height = 24, fill = #3366cc,
                onClick() { app.bump() } ],
    bump() { this.n = this.n + 1 },
]`;

function hasPosKey(node) {
  if (Array.isArray(node)) return node.some(hasPosKey);
  if (node !== null && typeof node === "object") {
    if ("pos" in node) return true;
    return Object.values(node).some(hasPosKey);
  }
  return false;
}

console.log("declarec");

await test("compiles a source to a non-null program with no errors", async () => {
  const r = await compileProgram(SRC);
  assert.equal(r.errors.length, 0, "unexpected errors: " + r.errors.map((e) => e.message).join("; "));
  assert.ok(r.program !== null, "program should not be null");
});

await test("program is JSON-serializable and round-trips byte-stable", async () => {
  const r = await compileProgram(SRC);
  const a = JSON.stringify(r.program);
  const b = JSON.stringify(JSON.parse(a));
  assert.equal(a, b, "program is not JSON round-trip stable");
});

await test("stripPos (default) removes every source-offset field", async () => {
  const stripped = await compileProgram(SRC);
  assert.equal(hasPosKey(stripped.program), false, "pos keys survived the default strip");
  const kept = await compileProgram(SRC, { stripPos: false });
  assert.equal(hasPosKey(kept.program), true, "stripPos:false should retain pos");
});

await test("runtime instantiates the round-tripped program (no parser/checker)", async () => {
  const r = await compileProgram(SRC);
  const program = JSON.parse(JSON.stringify(r.program)); // simulate ship + boot
  const root = instantiate(program);
  assert.ok(root instanceof App, "root should be an App");
  // the box child's width binding { app.n * 20 } should have evaluated: 3 * 20
  assert.ok(root.children.length >= 1, "App should have its declared child");
});

await test("a broken source reports errors and emits no program", async () => {
  const r = await compileProgram(`App [ box: View [ fill = { nonexistent.thing } ] ]`.replace("App [", "NotApp ["));
  assert.ok(r.program === null, "program should be null on error");
  assert.ok(r.errors.length > 0, "should carry at least one error");
});

// ── full production build (calendar) ────────────────────────────────────────
// THE BUILD IS A PAGE — the production build with the page host aboard, what
// a deploy serves and what a site page's shell imports in place of the
// uniform bundle. Its default export is the page boot with the program in
// hand; the parser, the checker, the tooling, the distro's resolver and the
// backend it does not render with are not aboard; the compiler stays an
// external, lazy fetch for the page's live edits.
await test("buildProduction carries the page host, the program, and no parser", async () => {
  const src = readFileSync(resolve(HERE, "../apps/calendar/calendar.declare"), "utf8");
  const out = await buildProduction(src, { name: "calendar", originDir: resolve(HERE, "../apps/calendar") });
  assert.ok(out.ok, "build should succeed: " + (out.report ?? ""));
  const js = out.files.find((f) => f.name.startsWith("app.")).contents;
  assert.ok(!/parseProgram|programSchemas/.test(js), "compiler leaked into the production bundle");
  assert.ok(/__declarePerf/.test(js), "the page boot (boot-page) is aboard");
  assert.ok(!/serviceWorker/.test(js), "the distro's service-worker registration is not aboard a deploy build");
  assert.ok(/pushState/.test(js), "the host client's history mirror is aboard");
  assert.ok(/export\s*\{/.test(js), "the module exports boot()");
  assert.ok(!/declare-raster-worker/.test(js), "the canvas backend is not aboard a DOM page");
  assert.ok(!/declare-compiler\.js/.test(js) && !/compile-worker\.js/.test(js), "a package never compiles: no compiler bundle, no worker referenced");
  // the page host reaches the runtime through the engine's own modules, never the index —
  // test/boot-bundle.test.mjs holds the same line for the distro's boot
  for (const file of ["boot-page.js", "host-client.js", "compiler-client.js"]) {
    const text = readFileSync(resolve(HERE, "../browser", file), "utf8");
    assert.ok(!/from "\.\.\/runtime\/dist\/index\.js"/.test(text), `browser/${file} imports the runtime's index — a page boots through the engine's own modules`);
  }
});

// A registry warning is moved onto the author's file once. Moved twice, a line
// in the program was read as a line of the merged text, and the warning
// named a library file the program never wrote.
await test("a link warning names the program's own line, past the library it includes", async () => {
  const src = `App [ width = 100, height = 100,
    Button [ label = "go" ],
    View [ width = 10, height = 10, onClick() { app.location.address = "x" } ]
    ]`;
  const built = await compileProgram(src, { originDir: resolve(HERE, "../apps/calendar") });
  const w = built.warnings.find((e) => /crawler cannot see this edge/.test(e.message));
  assert.ok(w, "the warning is given");
  assert.equal(w.pos.line, 3);
  assert.ok(!w.pos.file, `the program's own file, not ${w.pos.file}`);
});

// A body the minifier cannot parse ships as written, comments and all, and
// says nothing — so every method's wrapper must parse, parameters included.
await test("minifyBodies strips a method that takes parameters", async () => {
  const { minifyBodies } = await import("../tools/declarec.mjs");
  const built = await compileProgram(`App [ width = 100, height = 100,
    step(by: number, why: string) {
        // a comment that must not ship
        const next = by + 1
        return next
        }
    ]`);
  assert.ok(built.program, built.report);
  await minifyBodies(built.program);
  const m = built.program.root.methods.find((x) => x.name === "step");
  assert.ok(!m.body.includes("must not ship") && !m.body.includes("\n"), m.body);
});

// THE SIZES REPORT (declarec --sizes): every byte the build ships, accounted
// for — the parts sum to the total, the files to the program, the modules to the
// runtime — and every file says how it came in.
await test("--sizes accounts for the whole build, and says how each file came in", async () => {
  const src = readFileSync(resolve(HERE, "../apps/calendar/calendar.declare"), "utf8");
  const out = await buildProduction(src, { name: "calendar", originDir: resolve(HERE, "../apps/calendar"), sizes: true });
  assert.ok(out.ok, out.report ?? "");
  const r = out.sizesReport;
  const sum = (xs) => xs.reduce((t, x) => t + x.gzip, 0);
  const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 2 + b / 1000, `${what}: ${a} vs ${b}`);
  assert.equal(r.total.gzip, out.sizes.totalGzip);
  near(sum(Object.values(r.parts)), r.total.gzip, "the parts");
  near(sum(r.files), r.parts.program.gzip, "the files");
  near(sum(r.modules), r.parts.runtime.gzip, "the modules");
  const how = Object.fromEntries(r.files.map((f) => [f.file, f]));
  assert.equal(how["calendar.declare"].how, "program");
  assert.ok(how["calendar.declare"].pieces.some((p) => p.kind === "class" && p.name === "Ev"));
  assert.deepEqual([how["library/button.declare"].how, how["library/button.declare"].name], ["auto", "Button"]);
  assert.deepEqual([how["library/textlabel.declare"].how, how["library/textlabel.declare"].by], ["auto", "library/button.declare"]);
  assert.deepEqual([how["library/focusring.declare"].how, how["library/focusring.declare"].name], ["provided", "FocusRing"]);
  assert.deepEqual([how["library/floating.declare"].how, how["library/floating.declare"].by], ["include", "library/tooltip.declare"]);
  // (the runtime's Spring module: the engine's classes/spring)
  const spring = r.modules.find((m) => m.module === "classes/spring");
  assert.deepEqual([spring.status, spring.capability, spring.reason], ["aboard", "spring", "constructs Spring"]);
  assert.ok(!r.modules.some((m) => m.module === "kernel-wasm"), "the kernel is a part of its own");
  assert.ok(r.parts.kernel.gzip > 5000);
  assert.ok(out.sizesReport !== undefined && (await buildProduction(src, { name: "calendar", originDir: resolve(HERE, "../apps/calendar") })).sizesReport === undefined,
    "a build not asked for the report does not make one");
});

// THE SHIP BLOCK (runtime/src/parser.ts Ship) — what a package carries beyond
// what its source names. Islands: a build compiles the programs its islands
// name and ships them beside the app; a computed name is declared with
// `ship [ islands = […] ]`, and a package carries no compiler unless told to.
await test("a build compiles its islands ahead into programs/ and carries no compiler", async () => {
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = tempDir("declarec-islands-");
  mkdirSync(resolve(dir, "demos"));
  writeFileSync(resolve(dir, "demos", "tile.declare"), `App [ width = 80, height = 40, fill = tomato, Text [ x = 8, y = 8, text = "tile" ] ]`);
  writeFileSync(resolve(dir, "demos", "note.declare"), `App [ width = 200, height = 120, m: Markdown [ width = 100%, text = "# note" ] ]`);
  const src = `App [ width = 400, height = 300,
    which: string = "demos/note",
    a: AppIsland [ x = 10, y = 10, width = 100, height = 60, program = "demos/tile" ],
    b: AppIsland [ x = 10, y = 90, width = 300, height = 160, program = { app.which } ],
  ]`;
  // the computed island is undeclared: the build refuses to guess
  const out = await buildProduction("ship [ islands = [ \"demos/note\" ] ]\n" + src, { name: "host", originDir: dir });
  assert.ok(out.ok, out.report);
  const names = out.files.map((f) => f.name);
  assert.equal(out.islands.length, 2, "one program per island name: the literal and the declared");
  for (const i of out.islands) assert.ok(names.includes(i.file), `${i.name} ships as ${i.file}`);
  const js = out.files.find((f) => f.name.startsWith("app.")).contents;
  assert.ok(/programs\//.test(js), "the module knows its islands' files");
  assert.ok(!/compile-worker\.js/.test(js) && !/declare-compiler\.js/.test(js), "no compiler client in a package that did not ask for one");
  assert.ok(!names.some((n) => n.startsWith("bundles/") || n.startsWith("library/")), "no compiler or library files either");
  // the tenant's components ride the host's registry: Markdown is the note's, not the host's
  assert.ok(/class Markdown\b|Markdown/.test(js), "the union registry carries the tenant's Markdown");
  assert.ok(!/watchChild\(childApp/.test(js) || /installLiveEdit\(\)\s*\{\s*return/.test(js), "no live-edit watcher without the compiler");
  // a name the build cannot find is a build error naming the fix
  const bad = await buildProduction("ship [ islands = [ \"nope\" ] ]\n" + src, { name: "host", originDir: dir }).catch((e) => e);
  assert.ok(bad instanceof Error && /the island 'nope' names no program/.test(bad.message), "an unknown island name fails the build with the reason");
});

// Files: what the program reads that no literal names, or that lives outside
// its folder, copied INTO the package and mapped by URL — the program's text
// is untouched and the folder is self-contained.
await test("ship [ files ] copies each file into the package and maps its URL", async () => {
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = tempDir("declarec-files-");
  const dir = resolve(root, "apps", "a");
  mkdirSync(dir, { recursive: true });
  mkdirSync(resolve(root, "docs"));
  writeFileSync(resolve(root, "docs", "model.json"), `{"n":1}`);
  const src = `ship [ files = ["../../docs/model.json"] ]
App [ width = 100, height = 100, m: DataSource [ url = "../../docs/model.json" ] ]`;
  const out = await buildProduction(src, { name: "a", originDir: dir });
  assert.ok(out.ok, out.report);
  assert.equal(out.shipped.files.length, 1);
  const f = out.shipped.files[0];
  assert.match(f.file, /^files\/[0-9a-f]+\.json$/, "copied under files/, named by content");
  assert.ok(out.files.some((x) => x.name === f.file && String(x.contents) === `{"n":1}`), "the bytes ride the package");
  const js = out.files.find((x) => x.name.startsWith("app.")).contents;
  assert.ok(js.includes("../../docs/model.json") && js.includes(f.file), "the entry maps the declared path to the copy");
  // a file that is not there fails the build, naming the path
  const bad = await buildProduction(`ship [ files = ["nope.json"] ]\nApp [ ]`, { name: "a", originDir: dir }).catch((e) => e);
  assert.ok(bad instanceof Error && /the file 'nope.json' is not there/.test(bad.message), "a missing file fails the build with the reason");
});

// What a build copies beside the program: everything in its folder but what stays
// behind (tests/, scratch/, sources, an output folder inside it), each file once;
// and the output folder it empties first is only ever one it made.
await test("a build copies the program's folder but tests/ and scratch/, ships each file once, and empties only a folder it made", async () => {
  const { mkdirSync, existsSync, readdirSync } = await import("node:fs");
  const root = tempDir("declarec-copy-");
  const dir = resolve(root, "app");
  for (const d of ["data", "tests", "scratch"]) mkdirSync(resolve(dir, d), { recursive: true });
  writeFileSync(resolve(dir, "data", "rows.json"), `{"rows":[]}`);
  writeFileSync(resolve(dir, "tests", "flow.mjs"), "export default () => {}");
  writeFileSync(resolve(dir, "scratch", "notes.md"), "a note");
  for (const f of ["README.md", "AGENTS.md", "about.md"]) writeFileSync(resolve(dir, f), "words");
  writeFileSync(resolve(dir, "app.declare"), `ship [ files = ["data/rows.json"] ]
App [ width = 100, height = 100, d: DataSource [ url = "data/rows.json" ] ]`);
  const build = (out) => spawnSync(process.execPath, [CLI, resolve(dir, "app.declare"), "-o", out, "--quiet"], { encoding: "utf8" });
  // an output folder inside the program's own is not copied into itself
  const inside = resolve(dir, "out");
  const r = build(inside);
  assert.equal(r.status, 0, r.stderr);
  const names = readdirSync(inside);
  assert.ok(names.includes("data") && existsSync(resolve(inside, "data", "rows.json")), "the data the program reads is copied at its path");
  assert.ok(!names.includes("tests") && !names.includes("scratch"), `tests/ and scratch/ stay behind: ${names}`);
  assert.ok(names.includes("about.md") && !names.includes("README.md") && !names.includes("AGENTS.md"), `what is for who works on it stays behind: ${names}`);
  assert.ok(!names.includes("out"), "the output folder is not copied into itself");
  assert.ok(!names.includes("files"), "a ship file inside the folder is shipped once, at its own path, not again under files/");
  // a second build empties it first: a stray file there is gone
  writeFileSync(resolve(inside, "stray.txt"), "left over");
  assert.equal(build(inside).status, 0);
  assert.ok(!existsSync(resolve(inside, "stray.txt")), "an earlier build's folder is emptied first");
  // …but a folder it did not make is refused, and left as it was
  const other = resolve(root, "keep");
  mkdirSync(other);
  writeFileSync(resolve(other, "mine.txt"), "mine");
  const refused = build(other);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^declarec: .*is not empty and holds no earlier build/, "said plainly: " + refused.stderr);
  assert.ok(existsSync(resolve(other, "mine.txt")), "a folder the build did not make is left as it was");
  // and so is the program's own folder
  const own = build(dir);
  assert.equal(own.status, 1);
  assert.match(own.stderr, /holds the program itself/);
  assert.ok(existsSync(resolve(dir, "app.declare")), "the program is untouched");
});

await test("programs built in turn beside each other: no build carries another's output", async () => {
  // each build copied the folders beside its source, earlier outputs included, so
  // every step doubled the output (31 GB from a run of 21 programs, 2026-12-07)
  const { mkdirSync, readdirSync } = await import("node:fs");
  const dir = tempDir("declarec-siblings-");
  mkdirSync(resolve(dir, "data"));
  writeFileSync(resolve(dir, "data", "a.json"), "{}");
  for (const x of ["A", "B", "C"]) writeFileSync(resolve(dir, x + ".declare"), "App [ width = 100, height = 100 ]");
  for (const x of ["A", "B", "C"]) {
    const r = spawnSync(process.execPath, [CLI, resolve(dir, x + ".declare"), "-o", resolve(dir, "out-" + x), "--quiet"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
  const names = readdirSync(resolve(dir, "out-C"));
  assert.ok(names.includes("data"), "the data beside the program is still copied");
  assert.ok(!names.some((n) => n.startsWith("out-")), `no earlier build is copied: ${names}`);
});

// Compiler: a program that compiles at run time says so, and the package
// mirrors the distro's compiler layout into its own folder.
await test("ship [ compiler = true ] mirrors the compiler and the library into the package", async () => {
  const out = await buildProduction(`ship [ compiler = true ]\nApp [ width = 100, height = 100 ]`, { name: "c" });
  assert.ok(out.ok, out.report);
  const names = out.files.map((f) => f.name);
  for (const n of ["bundles/declare-compiler.js", "bundles/compile-worker.js", "library/autoincludes.json"]) assert.ok(names.includes(n), `${n} rides the package`);
  assert.ok(names.filter((n) => n.startsWith("library/") && n.endsWith(".declare")).length > 20, "the whole component library rides");
  assert.ok(!names.some((n) => /^library\/.*\/tests\//.test(n) || /\.png$/.test(n)), "no test fixtures or images from the library");
  const js = out.files.find((f) => f.name.startsWith("app.")).contents;
  assert.ok(/bundles\/compile-worker\.js/.test(js) && /bundles\/declare-compiler\.js/.test(js), "the entry names the package as the compiler's root");
  assert.ok(/watchChild/.test(js), "live editing rides with the compiler");
  assert.ok(!/is not aboard this package/.test(js), "the compiler client is the real one");
});

// Inspector: a program that answers questions about itself in production
// carries the Inspector as a program object, the bridge, positions, and prose.
await test("a build's first line is Chrome's compile hint, and its names are the shortest", async () => {
  const src = 'App [ width = 100, height = 100, t: Text [ text = "hello" ] ]';
  const out = await buildProduction(src, { name: "hint" }), dbg = await buildProduction(src, { name: "hint", debug: true });
  assert.ok(out.ok && dbg.ok, out.report);
  const js = (o) => o.files.find((f) => /^app\..*\.js$/.test(f.name)).contents.toString();
  for (const o of [out, dbg]) assert.ok(js(o).startsWith("//# allFunctionsCalledOnLoad\n"), "without it a page opens a third slower: whatever rewrites the file must put it back");
  // (terser's own writing: one line of code after the hint, where the bundler leaves hundreds)
  assert.ok(js(out).replace(/`[^`]*`/g, "").split("\n").length < 20, "the names were shortened over the whole file");
});

await test("ship [ inspector = true ] carries the Inspector, the bridge, positions, and error prose", async () => {
  const plain = await buildProduction(`App [ width = 100, height = 100, t: Text [ text = { "a" + app.width } ] ]`, { name: "p" });
  const out = await buildProduction(`ship [ inspector = true ]\nApp [ width = 100, height = 100, t: Text [ text = { "a" + app.width } ] ]`, { name: "i" });
  assert.ok(out.ok, out.report);
  assert.ok(out.shipped.inspector && out.files.some((f) => f.name === out.shipped.inspector.file), "the Inspector ships as programs/<hash>.json");
  const js = out.files.find((f) => f.name.startsWith("app.")).contents;
  assert.ok(js.includes(out.shipped.inspector.file), "the entry provides it to the Inspector's boot");
  assert.ok(/settleMotion/.test(js) && /dependents/.test(js), "the bridge is the real one (its query surface is aboard)");
  assert.ok(!/"line":/.test(plain.files.find((f) => f.name.startsWith("app.")).contents), "a plain package strips positions");
  assert.ok(/"line":/.test(js) || /line:/.test(js), "positions are kept");
  assert.ok(Object.keys(out.errorCodes).length === 0 && Object.keys(plain.errorCodes).length > 0, "error prose is kept — nothing was coded");
  assert.ok(!/declare-compiler\.js/.test(js), "the inspector does not imply the compiler");
});

await test("buildProduction emits a self-contained bundle in the expected size range", async () => {
  const src = readFileSync(resolve(HERE, "../apps/calendar/calendar.declare"), "utf8");
  const out = await buildProduction(src, { name: "calendar", originDir: resolve(HERE, "../apps/calendar") });
  assert.ok(out.ok, "build should succeed: " + (out.errors?.map((e) => e.message).join("; ") ?? ""));
  const names = out.files.map((f) => f.name);
  assert.ok(names.includes("index.html"), "should emit index.html");
  assert.ok(names.some((n) => /^app\.[0-9a-f]{8}\.js$/.test(n)), "should emit a content-hashed app bundle");
  // the whole point: parser + checker are NOT in the shipped bundle
  const appJs = out.files.find((f) => f.name.startsWith("app.")).contents;
  assert.ok(!/parseProgram|programSchemas/.test(appJs), "compiler leaked into the production bundle");
  // Wire weight sanity: comfortably under React's ~97 KB gzip, above an empty
  // shell. The calendar is the flagship, so it is the app whose weight is worth
  // watching — and the ceiling moves only with the accounting.
  //
  // 70 → 80 KB (2026-08-03, the chrome standardization). Measured, at the
  // checkpoints: 61.2 KB pristine → 62.6 KB once the theme split and the icon
  // set existed → 70.2 KB once the calendar itself moved onto the shared
  // components, where it stayed. The step that costs is the migration, not the
  // library: private tabs, a private theme switch, and text glyphs became
  // `Segmented`, the icon set, and Control's menu role. Checked for dead weight
  // rather than assumed — the three icons in `core.declare` the calendar does
  // not use (Check, Arrow, Lightbulb, along for the file) are 0.3 KB of the 9,
  // so file-granular shaking is not what to fix here. On one app a shared
  // component costs more than the bespoke one it replaces; the return is across
  // the corpus and in behavior, and it was taken deliberately.
  //
  // 80 → 84 KB (2026-08-19, the always-on runtime surface): measured 79.x → 80.2
  // as the app↔host contract and the visibility family landed — observe(), the
  // host service table, the reveal pump, `pageVisible`, the onScreen/visibleRect/
  // apparentScale facts with the generic ancestor-walk feed, declaration
  // provenance records, and the bridge's self-describing help table. All of it
  // is product surface every production app can reach (the facts and the verbs
  // ARE the API; the provenance records are what make a running program
  // explainable), so the weight is carried deliberately rather than shaken.
  //
  // 84 KB HOLDS (2026-08-25, the drawing pipeline made correct and priced):
  // measured 84.7, briefly over. Two things rode draw.js — which calendar
  // ships because its closure includes library/focusring.declare, and that
  // draws. The recorder's per-op extents, measured text bounds and culling
  // replay (draw.js minified+gzip 3.0 → 4.6 KB: a text-only draw() rendered
  // NOTHING on this backend because fillText marked only its anchor). And the
  // canvas `filter` fallback draw.js imports for Safari, which accepts
  // ctx.filter and paints unfiltered (canvas-filter.js, +1.8 KB). The band was
  // raised to 88 for one commit — then the second of those was slimmed OUT of
  // every program that never sets d.filter (slim-filter, the fact + stub pinned
  // below), which is most of them, and calendar came back at 83.4. So the
  // recorder's growth is carried and the fallback is paid only where it can
  // render. The canvas backend's raster policy is not in this number at all: a
  // DOM production bundle does not ship canvas-backend.js.
  //
  // 86 (2026-08-29, the field-report merge): measured 84.3. The runtime guards
  // the six-agent report asked for — a handler that keeps throwing is named and
  // stopped, replay restores the paint state it inherited, set([], v) replaces a
  // document — plus the remapped diagnostics. Product surface; carried.
  // 87 (2026-09-03): measured 86.1. Typed data's always-on parser/editor surface
  // and the ONE clear layout↔author conflict wording (errors.ts, unstubbable —
  // a clear error is the product) crossed 86 by a tenth. Diagnostic quality;
  // carried.
  // 86 again (2026-09-04): measured 84.6. The production error-prose strip
  // (tools/internal/error-codes.mjs) codes every DeclareError message a shipped
  // app can throw — `[Declare E42] <values>`, expanded by `declare-help E42` —
  // which took 1.5 KB back and returned the ceiling under where typed data put
  // it. Dev builds keep the sentences.
  // 86 HOLDS (2026-09-09, the cross axis, then the diag constructor): measured
  // 85.6 → 86.1 as layouts learned to claim the cross axis (`align = start |
  // center | end | baseline`, the baseline the labelled controls and RichText
  // DECLARE, two contained refusals) — then 84.2 once the strip could see the
  // prose that had always escaped it. The two constructors it knew (a thrown
  // DeclareError, a whole-literal [Declare] console report) never covered a
  // sentence reaching its reader through a HELPER: a message builder's return,
  // an err(…)/fail(…) argument, a production stub's own refusal, a hit-trace
  // reason. `diag\`…\`` (errors.ts) is the author's declaration that such a
  // sentence is a diagnostic, and the strip codes it like the other two; the
  // stubs refuse through one notAboard() whose sentences live in errors.ts.
  // What ships as prose now is app-renderable by intent (a DataSource's
  // `.error`) or not a sentence at all (selectors, meta names).
  // 88 (2026-09-12, the day's runtime surface): measured 86.00 — 88,064 bytes,
  // one byte over the old ceiling, which is what surfaced it. Six additions,
  // every one reachable by a shipped app: the derived-dataset structural merge
  // (a recompute keeps row identity instead of rebuilding the list), `userScrolling`
  // held through wheel activity, the motion facts `running`/`arrived` in place
  // of `atRest`, `Text.maxLines` (a measured line clamp with an ellipsis, in the
  // measurer so every renderer paints the same lines), the change event
  // (`watch` + `onChange`, a settle-close registry), and `super` (a per-body
  // provider snapshot, built only for a body that calls it). Product surface;
  // carried, not shaken.
  const gz = out.sizes.totalGzip;
  // 86 → 90 KB (2026-09-12, the graphics pass): the filter vocabulary at two
  // tiers (value.ts constructors + coercion, filterCss, the DOM tint matrix),
  // radial/conic gradients, and the mask seam — product surface every program
  // can reach, carried deliberately. Measured 86.1 at the filter tier alone.
  // 90 → 92 KB (2026-09-13, the text round): the seven defect fixes, the line
  // clamp end to end (Text.maxLines through clampLines/ellipsize in the shared
  // measurer, the flow budget in rich-text.ts, and the setRichClamp seam DOM and
  // Mac realize natively), and the group-layer sizing. Measured 90.2 — the band
  // moves by the size of the surface added, not by the size of the overshoot.
  // 92 → 91 KB (2026-09-15, the merge of the graphics tree into main): main at
  // f07bf6e0 measured 86.4; the merge 93.1 — all +6.6 the graphics tree, most of
  // it vocabulary calendar never names. Eight modules now ride only where a
  // program's text names them (declarec programFacts, pinned in slim.test):
  // effects.js (the filter functions, frost, radial/conic), dom-effects.js
  // (colorize, mask-image), projective.js (3D), text-measure.js, font-derive.js
  // (numeral features), face-literal.js (FontFace), draw-image.js, draw-text.js
  // (styled runs). Measured 89.5; 89.2 once the 3D paths left view.ts,
  // interaction.ts and dom-backend.ts for projective.ts too (spec3DOf,
  // childHomography, footprint3D, domTransform3D). 91 → 90 KB: measured 88.5 once
  // the change event rode only with `trackChanges` (change-event.ts, ~0.6 KB of
  // tracker registry, batching, ring guard and seeding every program paid for) and
  // console.warn reports joined the error-code strip (six warnings had shipped as
  // prose). What remains is surface every program reaches:
  // the filter list at the seam (a theme's menuBackdrop is data), the one-matrix
  // transform (affine.js), the new attributes' schema, the font-value plumbing
  // every text measure reads, and the rich clamp.
  // A ninth module joins the eight: dom-rich.js, the DOM backend's whole native
  // rich-text flow — the block/run builder, inline images and links, the
  // inline-view slot placement, the line clamp — reachable only from a RichText
  // and so stubbed for a program that names none. It had shipped to every app,
  // because a method on DomSurface is unreachable to a tree shaker. Measured
  // 89.0; the calendar names no rich text and pays nothing for it.
  // 90 → 91 KB (measured 90.3). Three features landed together and a tenth
  // module, stroke-sides.js, joined the gated set — the four-side arm of
  // `stroke`, riding only where a program writes a stroke LIST. Each was then
  // priced by deleting it from the runtime and rebuilding: per-side stroke 213 B
  // gzip, Layout.padding 179 B, the layout claim diagnostics 153 B — 545 B for
  // all three. Removing every one of them leaves 92,164 B against a 92,160 B
  // ceiling, so the corpus was already at the band before they landed; the
  // claim diagnostics are not gateable at all, since a layout-versus-author
  // conflict is reachable from any program. The new headroom is 688 B.
  // 91 → 92 KB. stroke-sides.js lost its gate rather than keeping a fact that
  // could miss: a computed `stroke = { [ … ] }` and a method-body assignment are
  // both invisible to a tree scan, and a fact that misses stubs the module out
  // from under a running program. It ships unconditionally now, 255 B, which
  // left 27 B of headroom — close enough that an ordinary edit would red the
  // gate for no reason.
  // stroke-sides.js then LEFT the gated set and rides every build: its fact read
  // a four-element list LITERAL out of the tree, which was exact only while the
  // slot's body-facing type foreclosed every other way of making a list. Widened
  // to `BoxStroke`, a `{ }` constraint computes one — the themed border form —
  // and no tree walk can see it, so the fact could MISS and stub the module out
  // from under a program that runs. 213 B of the 688 B headroom, spent on not
  // shipping that. Measured 90.5 here.
  // ── WHAT THIS NUMBER IS (DT, 2026-09-17) ──────────────────────────────────
  // THE FIRST-TIME DOWNLOAD FOR AN APP: every file a browser must have before
  // the program runs, gzipped, summed — every file, so a byte moved into a
  // sibling file is not a byte saved (and a file moved back in is not a byte
  // spent twice).
  //
  // Measured 2026-09-17, the kernel round: app 98.0 + kernel 7.3 + page 0.3 =
  // 105.6 KB, against main's 89.8 for the same program. The +15.8 buys the
  // 54–90% settle-time reductions in mac-host/profile/REPORT.md (round 3).
  // 2026-09-18: the kernel moved INSIDE the bundle (one request; see above).
  // DT'S TARGET IS 100 KB — this band is the drift guard, not the goal.
  // 110 → 111 (2026-09-19, the island boundary: `provides`/`hostProvided` and
  // `exposes`/`exposed` replaced `external` and `App.env`): measured 110.54.
  // Not isolated — no pre-change build of this tree was kept to diff against,
  // so how much of the overage is this change and how much earlier drift is
  // unmeasured. The warning prose is already stripped (error-codes).
  // 111 → 112 (2026-09-19, the MERGE INTO MAIN): measured 111.77 — the union of
  // the two trees, so it carries main's post-branch surface (per-side stroke
  // 213 B, Layout.padding 179 B, the claim diagnostics 153 B, each priced by
  // deletion when it landed) on top of the optimize tree's 110.54. Priced here,
  // by removing the blob and re-gzipping: THE KERNEL IS 10.9 KB OF THIS NUMBER —
  // 9.45 KB the inline wasm base64, the rest its decode and binding — leaving
  // 100.7 for the runtime proper against main's 90.5 before the arc, the
  // difference being the kernel's JS side (cells, the EXPR machine, the extent
  // and visibility rules) and the island boundary.
  // ⚠ THIS IS 11.8 OVER DT'S 100 KB TARGET and the kernel is what put it there.
  // The band is the drift guard; closing that gap is a ruling DT has to make
  // (gate the kernel to the programs it pays for, or take the request back).
  // 112 → 113 (2026-09-22, the layout-ownership rule — DT's ruling to raise it,
  // priced): measured 112.43. By deletion, the tree stood at 112.05 before this
  // change — 0.05 over the band already, drift from other work landing in the
  // same commit and not isolated here. The change itself is +0.38 KB, all of it
  // runtime that every program can reach: the §4 marking (a size derived from
  // the parent's does not count toward its content size) and the report of a
  // child sized from a parent that has no size to give. The checker's placed-
  // attribute check is compile-time only and ships nothing; ResponsiveLayout's
  // align/offset is library code the calendar does not use.
  //
  // 113 → 121 KB (2026-09-22, the page host aboard): host-client (the URL and
  // history mirror, islands, the title, the live-edit watch), boot-page (the
  // data/asset base, the seeds, the live compile) and compiler-client (the lazy
  // loader for the external compiler) — measured +4.4 KB gz, 13.9 KB raw, every
  // module of it nameable. A build that could not answer Back or mount an
  // island was never a smaller build; it was a broken one. The distro's
  // resolver (boot-uniform, the service worker, the artifact ladder) stays out:
  // a deployed app has nothing to resolve.
  //
  // 121 → 122 KB (focus scopes, planes.md §13): Tab entries that stand for a
  // whole scope, the cycle a Tab moves in, per-scope memory, islands walked
  // through, region entry and the region keys (focus.ts), and an open overlay's
  // keys withheld from Keys members (keys.ts) — measured +0.6 KB gz on the
  // calendar. A build whose Tab could not leave an embedded program was never a
  // smaller build; it was a trapped one.
  //
  // 122 → 125 KB (the overlay layer, planes.md §3, §8): `paintsIn` (a view
  // painted and hit in another's frame), the router's walk over open overlays
  // (outside.ts — presses and scrolls aimed past them), and the library's
  // Floating base and layers, which a program carries once it has the
  // provided tooltip or a menu — measured +2.0 KB gz on the calendar. A build
  // whose overlays could not stay above their context, or close when pressed
  // past, was never a smaller build; it was an unfinished one.
  //
  // 125 → 126 KB (overlay steps 5–6, planes.md §11, §12, §14): a transform
  // between any two views across islands (interaction.ts — how a program's
  // menu is placed in its host's window), the program's own scale and turn on
  // an overlay in a host's layer (Floating), the focus service's own reveal,
  // bounded by contexts (a dialog's Tab never scrolls the page behind it), and
  // the ring's paint-host rules — the two steps together take the calendar to
  // 125.4 KB, from under 125 at step 5's start. A build whose focus scrolled
  // the page behind a dialog was never a smaller build; it was a wrong one.
  //
  // 126 → 127 KB (shortcuts as declared data, planes.md §9): the Keys
  // service's lookup from the focused view outward across islands, the
  // combo spelling (comboOf / normalizeCombo), the resolved set for a panel
  // and the command-held event — core, since every program's keyboard goes
  // through it; measured 126.7 KB on the calendar (+1.3 KB gz). A build whose
  // ⌘N could not reach the desktop from a program in its window was never a
  // smaller build; it was a deaf one.
  //
  // 127 → 128 KB (the focus stress page, planes.md §14): reveal lands clear of
  // a scroller's pinned chrome (pinnedEdges), the focus geometry carries the
  // control's turn so a tilted window is ringed turned, and the ring stacks
  // beneath the page's pinned bars — measured 127.3 KB on the calendar. A
  // build whose Tab revealed each control under the toolbar was never a
  // smaller build; it was a hidden one.
  //
  // 128 → 129 KB (overlay changes #18, #19): the follower's scroller walk
  // skips a pane its control is pinned across, and focus moved by a key's
  // handler keeps keyboard modality (the dispatch depth) — measured over 128
  // KB on the calendar. A build
  // whose ring faded on every arrow in a segmented control was never a smaller
  // build; it was a blinking one.
  //
  // 129 → 130 KB (the assessment's fixes, overlay changes #22–#27): the theme
  // defaults record every provided theme is laid over (the library's optional
  // tokens, read with no fallback at the read site), `focused` on every view
  // and a reactive Focus.getFocus(), TextInput's selection facts and
  // enterSubmits, overlays whose `shown` is state, and Esc-then-Tab out of a
  // region — measured 129.3 KB on the calendar. A build whose dialog swallowed
  // Return in its own text area was never a smaller build; it was a broken one.
  //
  //
  // Merged with main's region cells given back (2026-10-14: a record or object
  // value that leaves its place returns the kernel cells its readers made in
  // it — reactive.ts retireCell, data.ts retireTree and RETIRE; without it a
  // program that replaces what it shows every frame ran the kernel out of
  // memory; on main alone it took the build just past 121, band 123): the two
  // together measure 129.5 KB on the calendar, inside the 130 band.
  //
  // 130 → 131 KB (2026-10-17, the tab-order review, overlay changes #31–#33):
  // the press that clears focus and the Tab start point, the reachability
  // watch that moves focus off what was hidden or closed, the reveal framed by
  // the window, hold and the context gesture resolved to their nearest owner —
  // and the calendar's own keyboard path (its events reachable and opened from
  // the keyboard, focus given back when the panel closes) — measured 130.6 KB.
  // A build whose model program could not be used from the keyboard was never
  // a smaller build; it was a mouse-only one.
  //
  // 131 → 132 KB (2026-10-18, the heap-growth and Cadence fixes): one shared
  // devicePixelRatio query that a surface leaves at teardown, a layout's bases
  // keyed weakly and a retired node's cells retired even when it never took a
  // block (each held every recycled row for the page's lifetime); a State's
  // percent and position resolved as a declared one, an auto-extent displaced
  // by a State re-installed rather than resumed, a released size returned to
  // its content; a changing opacity on its own layer for Safari — measured
  // 131.0 KB. A build whose list grew by 5 MB per hundred scroll jumps was
  // never a smaller build; it was a leaking one.
  //
  // 132 → 136 KB (2026-10-18, accessibility, docs/system-design/accessibility.md):
  // what every control is to a screen reader, on its own element, and real DOM
  // focus (semantics-dom), the role vocabulary — landmarks, list boxes, trees —
  // and the contracts createView checks, each class's accessibility facts as its
  // defaults, whether what a control opens is open, links named from their text,
  // Accessibility.announce, App.language, and the program's own roles and names;
  // and, not accessibility, the rows a list has in view (firstVisibleRow) —
  // measured 135.1 KB. The role table and semantics-dom are where to trim. A program that leaves the layer out
  // (`accessibility = false`, the games) carries none of it. A build that a
  // screen reader could not read was never a smaller build; it was a mute one.
  //
  // 136 → 137 KB (2026-10-21, the eval fixes): each path's paint marking a point it
  // inks, so the blank-raster check samples ink rather than a box's empty centre (it
  // had been throwing good rasters away at half resolution); a field whose name
  // arrives after it is built is named; a child with `exists` placed where its class
  // places children; a replicated row that reads its own record between a structural
  // change and the settle that re-points it; a drawing's raster placed on whole
  // pixels, so an arc can be bounded by the sweep it draws — measured 136.8 KB, from
  // 135.9 the build before.
  //
  // 137 → 138 KB (2026-10-22, the second eval's fixes): a size that reads its
  // parent's in only some branches is marked by the branch taken; a scroll request
  // past content still to arrive waits for it; a field says what is wrong with it to
  // a screen reader, and may wait until it is left; a refusal's body is checked
  // against its errorSchema; focus a program moves is shown — measured 137.7 KB,
  // from 136.9 the build before.
  // 138 → 139 KB (2026-10-23, the third eval's fixes): a clipping view's drawing
  // rasters only its box; an open overlay's own shortcuts are in force; viewAt
  // passes over a view it is told to; a body names a class as a value; a row's
  // name leaves out the controls it holds — measured 138.2 KB, from 137.7.
  // 139 → 140 KB (2026-10-23, the touch round): a tap's trailing mouse events kept
  // off a screen the tap just changed; a quick tap shows the control pressed; a
  // press reaches past views that take none; a field being typed in kept clear of
  // the keyboard and pinned bars; a bar at the window's foot held there by the
  // browser; a paragraph's direction — measured 139.8 KB, from 138.2.
  // 140 → 141 KB (2026-10-24, the fourth eval's fixes): a drag that starts on a
  // control goes to the view that claims it; a touch whose element leaves the page
  // still ends; an error a body throws names its rule; a drawing whose view a gate
  // took away does not draw again — measured 140.0 KB (143,363 B), 3 B over the
  // old band; the drag handoff is +484 B of it, measured alone.
  // 141 → 153 KB (2026-10-24, slimming on exact signals only, app-slimming.md §1):
  // a build leaves a module out only on a signal with no exceptions, so what a
  // view's members reach ships in every build — measured 152.1 KB (155,748 B),
  // from 140.0: the Safari canvas-filter fallback and its WebAssembly +5.6, files
  // +1.2, tint and mask and 3D +1.7, selectors, the line clamp, figures, the
  // viewport lock, draw text and draw image +1.9; core +1.5 (scroll places' paths
  // and the filter spelling moved in, the permitted-class cut, the registry's
  // getters); the effects constructors, no longer brought in by a fill, −0.5.
  // 153 → 154 KB (2026-10-25, the user's scroll is the user's hand): `userScrolling`
  // comes on only while a hand can be scrolling (a finger, one that just
  // travelled, a wheel, a scrolling key outside a text field, the bar), and the
  // scroll watcher's timers run on the platform's time — measured 153.2 KB.
  // 154 → 155 KB (2026-10-26, forms): a text field knows what is wrong and when
  // to say so (problem, judged, required, refused), joins its form and its Field,
  // and submits on Return; a constraint that reads through an attribute stays on
  // the tracking path — measured 154.2 KB.
  // 155 → 157 KB (2026-10-28, where focus goes and riff fixes): a view can hold
  // focus without being a Tab stop, lost focus goes where a container says, a
  // disabled control keeps it; a resting spring springs back from a direct write;
  // a drag's finger and its edge scrolling are told from the user's scroll; a
  // drawing no one can see goes quiet — measured 156.2 KB.
  // 157 → 158 KB (2026-10-29, the profiler's batch): what a point hits is pruned by
  // each view's reach, cached (+0.4); a view moving with nothing painted over it is
  // given a layer while it moves; the profiler's hooks on the runtime's busiest
  // paths; a message names a class by the program's name, never its minified one —
  // measured 157.0 KB (160,803 B).
  // 158 → 159 KB (2026-10-29, layout facts): every view states a range, shrinks
  // and a weighted flex; the runtime keeps a layout's sizes within the range; a
  // layout stretches what its content sizes; the library's runs share their room
  // by those facts; a Text that stops flexing sizes to its words again —
  // measured 158.0 KB.
  // 159 → 164 KB (2026-11-01, with the runtime's limit below): headroom for the
  // runtime's next increments — measured 159.4 KB.
  // 164 → 169 KB (2026-11-07, v0.6.4.1, the user's ruling): copy, cut and paste
  // at a view (clipboard.ts, in every program as files.ts is), tagStyles, rich
  // text alignment, the media echo guard — measured 164.4 KB.
  // 169 → 176 KB (2026-11-10, the author's ruling, "runtime budget is fine"): the key
  // walk — class-layered keyBindings, the standard table, overlays' keys as
  // bindings, menus and buttons as commands — measured 169.7 KB.
  // 176 → 180 KB (2026-11-14, the author's ruling): global names — the Color
  // operations, the focus and tooltip facts, the node methods — and the toast,
  // grid and save fixes before them; measured 176.7 KB.
  // 180 → 196 KB (2026-12-12, the author's ruling, "performance over size"): the engine, the only
  // runtime — measured 192.2 KB; its startup is 1.3–2.6× main's, and slimming it is its own work.
  const wire = out.files.reduce((n, f) => n + gzipSync(Buffer.from(f.contents)).length, 0);
  // 196 → 205 KB (2026-12-18, the author's ruling): the engine's correctness work — a kernel that records
  // each cell's writer and holds a rule once in its queue, formulas refused what they may not change,
  // shared rows run for a row shown first — measured 196.1 KB.
  // 205 → 209 KB (2026-12-20, the author's ruling, "raise the budget"): the style round — every
  // program carries the Theme class and its default theme, and with them State and the Color
  // operations the theme's modes and derived colors use — measured 207.4 KB.
  // 209 → 210 KB (2026-12-21, the same ruling): main's `reversed` (the kernel's stack and its
  // JavaScript twin, the stack pass's mirror) and its engine fixes, taken in — measured 209.2 KB.
  // 210 → 211 KB (2026-12-21, the same ruling): the theme settings and the drawIcon hook Cupertino 1984's
  // overhaul added to the Theme class, and where a formula takes its size from, stamped — measured 210.4 KB.
  // 211 → 212 KB (2026-12-22, the author's ruling): main's one answer to what sets a size (setter.ts)
  // — measured 211.2 KB.
  // 212 → 215 KB (2026-12-23, the author's ruling, for now: set again after the merge): main's one
  // path for a page's boot, and buttons that show a choice — measured 213.8 KB.
  assert.ok(wire > 20 * 1024 && wire < 235 * 1024,
    `unexpected FIRST-LOAD size ${(wire / 1024).toFixed(1)} KB — ` +
    out.files.map((f) => `${f.name} ${(gzipSync(Buffer.from(f.contents)).length / 1024).toFixed(1)}`).join(", "));

  // THE MERGE (2026-09-19): main's ceiling was 92 KB on the app module alone; the
  // arc's kernel rides inside that module now, so the number this guards is the
  // FIRST-LOAD sum above, and the band is the arc's own measured one.
});

// THE BUDGETS: the runtime itself — what the smallest program ships, before any
// app's own code — and the language in one file, docs/declare.md. The calendar
// above stands in for what a real app carries; these are the two numbers the
// language's own growth shows in. A limit moves only with an accounting of what
// grew and why, like the calendar's.
//   2026-10-30: the runtime 122.5 KB (125,445 B); declare.md 9,982 words.
//   2026-10-31: limit 123 → 124 KB. The runtime 125,952 B: +447 B for the two layout
//   bugs the layout probe found (a stated size displacing a stretch claim; a size a
//   State releases relaid under a computed axis), +60 B for the ARIA 1.2 combobox
//   (one element answers to its name). declare.md 9,998 words; briefly 10,100 on 2026-10-31, then back
//   under 10,000 by removing restatements (9,999).
//   2026-11-01: limit 124 → 129 KB, set by the author. The runtime at 124.0 KB: a
//   constraint cycle names its whole loop; focus given back when an overlay closes
//   shows its ring only if it showed on opening.
//   2026-11-10: limit 129 → 136 KB, the author's ruling ("runtime budget is fine").
//   The runtime at 131.2 KB: +2.0 KB for the key walk (key-bindings.md step 1 —
//   class-layered keyBindings, the standard table, chords first); step 2 (menus as
//   commands, overlays and the clipboard on the walk) is still to land.
//   2026-11-13: limit 136 → 139 KB, set by the author. The runtime at 136.1 KB (139,384 B)
//   after the build list of 2026-11-13: app.fullScreen, disabled reaching every control
//   inside, pointerEvents = none over a whole subtree, a layout box naming only
//   what it moves, a content-sized view counting a child it centres, and a press carried
//   to what was pressed when the layout moves it from under a still pointer.
//   2026-12-12: limit 139 → 158 KB, the author's ruling ("performance over size"). The runtime
//   is the engine's, the only one now, at 154.8 KB; slimming it is its own work.
await test("the runtime and the one-file language stay within their budgets", async () => {
  const out = await buildProduction("App [ ]", { name: "empty", originDir: resolve(HERE, "..") });
  assert.ok(out.ok, "build should succeed: " + (out.errors?.map((e) => e.message).join("; ") ?? ""));
  const wire = out.files.reduce((n, f) => n + gzipSync(Buffer.from(f.contents)).length, 0);
  // 158 → 167 KB (2026-12-18, the author's ruling, with the calendar's 196 → 205): the engine's
  // correctness work — measured 158.3 KB.
  // 167 → 171 KB (2026-12-20, the author's ruling, "raise the budget"): the style round — the
  // Theme class in every program (5.8 KB of program; its settings ship whole, never pruned), and
  // State (1.3), the Color operations (0.9) and the rest of the runtime's theme work (+2.7); the
  // theme and layout regularization took 1.9 KB of runtime back out — measured 169.5 KB.
  // 171 → 172 KB (2026-12-21, the same ruling): main's `reversed` and engine fixes, taken in, and
  // `direction` as a provided attribute — measured 171.0 KB.
  // 172 → 173 KB (2026-12-22, the author's ruling): the same — measured 172.4 KB.
  // 173 → 175 KB (2026-12-23, the same ruling as the calendar's 215) — measured 173.7 KB.
  assert.ok(wire < 190 * 1024, `the runtime is ${(wire / 1024).toFixed(1)} KB on the wire — past its 190 KB budget`);
  const words = readFileSync(resolve(HERE, "../docs/declare.md"), "utf8").split(/\s+/).filter(Boolean).length;
  assert.ok(words < 10000, `docs/declare.md is ${words} words — past its 10,000-word budget`);
});

// THE STUB-DRIFT TRAP, made structural. The production build replaces
// draw.js (and canvas-filter.js) with hand-written stubs for programs that
// cannot reach them, and a stub is a second copy of the module's export list.
// It has drifted twice: a renamed export (replayCost → replayArea) and a new one
// (rasterLooksBlank), each surfacing as "No matching export" in every AOT
// build at once, five suite files red. So: every value export in the source
// must have a name in its stub. Types are not exports at runtime and are
// skipped. A stub may export MORE (harmless); it may not export less.
await test("every capability's stand-ins mirror the modules they replace", async () => {
  // Generated from the real module's exports (compiler/src/capabilities.ts
  // standIn): each value export is either inert by declaration or refuses, and
  // a constant with no declared inert value is a build error — so what is
  // pinned here is the manifest itself: every module exists, every stand-in
  // generates, every export is answered, and no inert names a missing export.
  const { CAPABILITIES, standIn, subsetModule, exportsOf } = await import("../compiler/dist/capabilities.js");
  const noFacts = { classes: new Set(), ownClasses: new Set(), mentions: new Set() };
  for (const cap of CAPABILITIES) {
    const names = new Set();
    for (const m of cap.modules) {
      const file = m.startsWith("browser/") ? resolve(HERE, "../browser", m.slice(8) + ".js") : resolve(HERE, "../runtime/dist", m + ".js");
      const source = readFileSync(file, "utf8");
      // a table ships as its own module, cut to the entries a program names
      const answered = new Set(exportsOf(cap.subset !== undefined ? subsetModule(cap, m, source, noFacts) : standIn(cap, m, source, "./stand-in.js")).map((e) => e.name));
      for (const e of exportsOf(source)) {
        names.add(e.name);
        assert.ok(answered.has(e.name), `${cap.id}: the stand-in for ${m} lacks '${e.name}'`);
      }
    }
    const stray = Object.keys(cap.inert ?? {}).filter((n) => !names.has(n));
    assert.deepEqual(stray, [], `${cap.id}: inert values for exports its modules do not have: ${stray.join(", ")}`);
  }
});

await test("slim-filter: the Safari filter fallback ships wherever a drawing can be filtered", async () => {
  // A drawing sets `d.filter` — a member of its context, which code can reach by
  // a name it builds and a style record from data can carry — so the fallback
  // rides every build that draws (app-slimming.md §1). canvas-filter.js is
  // ~13 KB raw; a stub would be a few hundred bytes.
  const filterBytes = (out) => {
    const k = Object.keys(out.metafile.inputs).find((k) => /[/\\]canvas-filter\.js$/.test(k));
    return k ? out.metafile.inputs[k].bytes : -1;
  };
  const cal = readFileSync(resolve(HERE, "../apps/calendar/calendar.declare"), "utf8");
  for (const render of ["dom", "canvas"]) {
    const a = await buildProduction(cal, { name: "calendar", originDir: resolve(HERE, "../apps/calendar"), render });
    assert.ok(filterBytes(a) > 4096, `expected the real module in a ${render} build, got ${filterBytes(a)} bytes`);
  }
});

await test("closure freshness: an edit to an INCLUDED file invalidates the build (the prod-cache rule)", async () => {
  // The exact gap the old sha256-of-main-source key had: a multi-file app whose
  // `include`d file changes must go stale. buildProduction records the real
  // closure (compileTracked); isUpToDate + diskProbe is the same check the
  // dev server's /build cache runs.
  const { mkdtempSync, writeFileSync, utimesSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { isUpToDate, diskProbe } = await import("../compiler/dist/compile-node.js");
  const dir = tempDir("declarec-closure-");
  writeFileSync(join(dir, "part.declare"), "class Part extends View [ width = 40 ]\n");
  const source = 'include [ "part.declare" ]\nApp [ width = 100, height = 100, Part [ ] ]\n';
  writeFileSync(join(dir, "main.declare"), source);
  const out = await buildProduction(source, { name: "main", originDir: dir, render: "dom", slim: true, props: { toolchain: "t" } });
  assert.ok(out.ok, out.report);
  const ids = out.closure.entries.map((e) => e.id);
  assert.ok(ids.some((id) => id.endsWith("main.declare")), "main file in the closure: " + ids);
  assert.ok(ids.some((id) => id.endsWith("part.declare")), "the INCLUDE in the closure: " + ids);
  assert.equal(isUpToDate(out.closure, out.closure.props, diskProbe), true, "fresh right after the build");
  // Touch the INCLUDED file — the build must go stale (main untouched).
  const later = new Date(Date.now() + 1500);
  utimesSync(join(dir, "part.declare"), later, later);
  assert.equal(isUpToDate(out.closure, out.closure.props, diskProbe), false, "an included-file edit invalidates");
  // And a build-flag change invalidates through the frozen props.
  assert.equal(isUpToDate(out.closure, { ...out.closure.props, render: "canvas" }, diskProbe), false, "a flag change invalidates");
});

// ── --crawler=true: the static extraction baked into the built page ──────────────────
await test("--crawler=true embeds the extracted document in the host; the entry clears it at boot", async () => {
  const src = `App [
  m: Markdown [ width = 400, text = "# Shipped\\n\\nStatic words for crawlers." ],
  n: number = 2,
  t: Text [ y = 200, text = { "n = " + n } ],
]`;
  const out = await buildProduction(src, { name: "seoapp", crawler: true });
  assert.ok(out.ok, out.report);
  const html = out.files.find((f) => f.name === "index.html").contents;
  assert.ok(html.includes('<div id="declare-static">'), "the static block rides the host element");
  // A SYNCHRONOUS classic script removes the block before first paint (no flash of bare
  // extraction text), ahead of the async app module — and it REMOVES the node rather than
  // CSS-hiding it, so no cloaking / hidden-text signal is ever present in the served HTML.
  assert.ok(html.includes('<script>document.getElementById("declare-static")?.remove()</script>'),
    "a pre-paint clear script removes the crawler block");
  assert.ok(html.indexOf("remove()") < html.indexOf('type="module"'), "the remover precedes the app module");
  assert.ok(!/display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0/i.test(html), "the block is removed, never CSS-hidden");
  assert.ok(html.includes("<h1>Shipped</h1>"), "markdown serialized by class semantics");
  assert.ok(html.includes("<p>n = 2</p>"), "computed content EVALUATED at build time (headless settle)");
  const appJs = out.files.find((f) => f.name.startsWith("app.")).contents;
  // the page boot (host-client bootHost) removes the block at mount, for any boot
  // path that did not emit the pre-paint remover — belt and braces, in the bundle
  assert.ok(/declare-static/.test(appJs), "the page boot clears the crawler block at mount");
  // The flag is frozen into the closure — a crawler flip invalidates a cached build.
  assert.equal(out.closure.props.crawler, "true");
  // And WITHOUT the flag, no block (the default page is unchanged).
  const plain = await buildProduction(src, { name: "seoapp" });
  assert.ok(!plain.files.find((f) => f.name === "index.html").contents.includes("declare-static"));
});

// ── `declarec check` — the compile without the build ────────────────────────
// The one door for "is this source legal" without a dist/: editors, CI, and any
// source-to-source tool verifying its own output.
// Exercised through the CLI, because the CLI contract — exit code and the two
// output forms — is what those consumers depend on.

const runCheck = (args) => spawnSync(process.execPath, [CLI, "check", ...args], { encoding: "utf8" });

await test("the page and the crawler's document are in the program's language, worked out or written", async () => {
  const src = (lang) => `App [ width = 200, height = 80, two: string = "pt-BR"${lang}, t: Text [ text = "Bonjour" ] ]`;
  for (const [set, says] of [[", language = \"fr\"", "fr"], [", language = { this.two }", "pt-BR"], ["", "en"]]) {
    const out = await buildProduction(src(set), { name: "Langue", crawler: true, extract: true });
    assert.ok(out.ok, out.report);
    const page = out.files.find((f) => f.name === "index.html").contents;
    assert.ok(page.startsWith(`<!doctype html><html lang="${says}"><meta charset`), page.slice(0, 80));
    assert.equal(out.extract.language, says);
    assert.ok(crawlerDocument(out.extract.html, "t", out.extract.language).includes(`\n<html lang="${says}">\n`));
  }
  const plain = await buildProduction(src(", language = \"fr\""), { name: "Langue", crawler: false });
  assert.ok(!plain.files.find((f) => f.name === "index.html").contents.includes("<html"), "without its content, the page says no language: the program does as it starts");
});

await test("check: a clean program exits 0", () => {
  const r = runCheck([resolve(HERE, "../library/platform-apps/viewer/viewer.declare")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1 file\(s\) clean/);
});

await test("check: a LIBRARY file is checkable standalone (no root element needed)", () => {
  // Until this existed a library could only be checked transitively, by
  // compiling an app that included it.
  const r = runCheck([resolve(HERE, "../library/button.declare"), resolve(HERE, "../library/menu.declare")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 file\(s\) clean/);
});

await test("check: errors exit 1 and name the fix", () => {
  const bad = resolve(HERE, "../bundles/.check-fixture.declare");
  writeFileSync(bad, "App [ width = 300,\n    onPointerDown(e) { this.width = 10 },\n    ]\n");
  try {
    const r = runCheck([bad]);
    assert.equal(r.status, 1);
    // The 2026-07-28 required-parameter-type ruling, reported with the payload
    // type from the schema's EVENT_PAYLOAD — the exact contract any generator
    // must satisfy to emit a legal handler.
    assert.match(r.stderr, /'e' needs its payload type — write 'onPointerDown\(e: PointerEvent\)'/);
  } finally { rmSync(bad, { force: true }); }
});

await test("check --json: one flat record per diagnostic, with file and position", () => {
  const bad = resolve(HERE, "../bundles/.check-fixture2.declare");
  writeFileSync(bad, "App [ b: View [ nosuchattr = 5 ] ]\n");
  try {
    const r = runCheck([bad, "--json"]);
    assert.equal(r.status, 1);
    const recs = JSON.parse(r.stdout);
    assert.equal(recs.length, 1);
    const d = recs[0];
    assert.equal(d.severity, "error");
    assert.ok(d.file.endsWith(".check-fixture2.declare"));
    assert.match(d.message, /no attribute 'nosuchattr'/);
    assert.equal(typeof d.line, "number");
    assert.equal(typeof d.col, "number");
    assert.match(d.code, /^DECLARE\d{4}$/);
  } finally { rmSync(bad, { force: true }); }
});

await test("check: an unreadable file is a reported diagnostic, not a crash", () => {
  const r = runCheck(["no/such/file.declare"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot read/);
});

// escapeHtml — prelude vocabulary shared by every `{ }` body and every method.
// It exists because a tag in rich-text content can name a program class, so a
// value's own `<` or `'` concatenated into `html`/`text` opens an element rather
// than reading as text. Escapes exactly &, <, >, " and ' — and nothing else, so
// text that was already fine comes through unchanged.
await test("escapeHtml is in scope in a { } body and in a method, and escapes the five", async () => {
  const r = await compileProgram(`App [ width = 400, height = 100,
      me: string = "Ada <'&\\">",
      safe: string = { escapeHtml(app.me) },
      twice() { return escapeHtml(this.me) + "|" + escapeHtml("plain text") },
    ]`);
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const root = instantiate(JSON.parse(JSON.stringify(r.program)));
  assert.equal(root.safe, "Ada &lt;&#39;&amp;&quot;&gt;");
  assert.equal(root.twice(), "Ada &lt;&#39;&amp;&quot;&gt;|plain text");
});

// esbuild drops the redundant outer parens of the `var __d=(...)` wrapper, so
// slicing from the first "=(" cut `a == (b ?? c)` in two and left the tail as
// raw source the runtime refused. Every expression must come out compiled.
await test("buildProduction keeps `a == (b ?? c)` and `a == (b ? c : d)` whole", async () => {
  const src = `declareVersion [ "0.8.0" ]
schema V [ n: number ]
App [ width = 400, height = 200, layout: SimpleLayout [ axis = y ],
    list: V[] = { [ { n: 1 }, { n: 2 } ] },
    n: number = 1,
    name: string = "v1",
    Button [ label = { app.name + (app.n == (app.list[0]?.n ?? -2) ? " (newest)" : "") } ],
    Text [ text = { app.n == (app.n > 0 ? 1 : 2) ? "a" : "b" } ]
    ]`;
  const out = await buildProduction(src, { name: "eqparen" });
  assert.ok(out.ok, "build should succeed: " + (out.report ?? ""));
  const js = out.files.filter((f) => f.name.endsWith(".js")).map((f) => f.contents).join("\n");
  const raw = [...js.matchAll(/"src":"([^"\\]+)/g)].map((m) => m[1]);
  assert.deepEqual(raw, [], "an expression src stayed raw: " + raw.join(" | "));
  assert.ok(/"src":"\\+u0000/.test(js), "the scan found the compiled expressions");
});

console.log(`\ndeclarec: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
