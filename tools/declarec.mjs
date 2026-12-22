#!/usr/bin/env node
// declarec — Declare's production build (the emit half + CLI).
//
//   node tools/declarec.mjs <app.declare> [-o dist] [--render=dom|canvas|gpu] [--crawler=true|false] [--kernel=wasm|js] [--extract] [--debug] [--why] [--sizes [--json]] [--quiet]
//   node tools/declarec.mjs check <file.declare…> [--json]   # compile + report, emit nothing
//
// Precompiles an app (compiler/dist/declarec.js: parse + resolve + typecheck at
// BUILD time → serializable program), bundles the runtime's RUN-PATH ONLY with
// esbuild (minified; the parser + typechecker are tree-shaken out), embeds the
// program, and writes a self-contained, deployable dist/ — the Declare analogue
// of `lzc`. The heavy lifting `buildProduction()` is exported so the dev server
// can produce (and cache) the same artifact on demand.

import { readFile, writeFile, mkdir, cp, rm, readdir } from "node:fs/promises";
import { existsSync, statSync, realpathSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, basename, join, relative, sep, extname, isAbsolute, posix } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { stripSource, HOST_SOURCES } from "./internal/error-codes.mjs";
import * as esbuild from "esbuild";
import { compileProgram } from "../compiler/dist/declarec.js";
import { programFromCompiled } from "../compiler/dist/program-build.js";
import { stripPos } from "../compiler/dist/program-build.js";
import { CAPABILITIES, neededCapabilities, standIn, subsetModule, isBuildTool, triggerSays } from "../compiler/dist/capabilities.js";
import { BLOCK_LABELS, blockOf } from "./internal/runtime-blocks.mjs";
import { REGISTRY_NAMES } from "../runtime/dist/registry.js";

import { parseArgvFlags, FLAG_SPECS, FLAG_NAMES, flagWords } from "../compiler/dist/flags.js";
import { highlight } from "../compiler/dist/highlight.js";
import { compile as compileFull, crawlExtract, diskDataResolver, crawlerDocument } from "../compiler/dist/compile-node.js";
import { parseLibrary } from "../runtime/dist/parser.js";
import { hashValidator } from "../compiler/dist/compile-node.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = resolve(HERE, "../runtime/dist"); // the run-path lives here
const ENGINE = resolve(HERE, "../runtime/engine"); // render=gpu's engine and its faces, prebuilt
const BROWSER = resolve(HERE, "../browser");      // the web host (boot-uniform, host-client) a SITE module carries

/** Minify every `{ }` body in a compiled program in place — comments and
 *  whitespace only (esbuild's minifyWhitespace; never minifySyntax, so the
 *  code that runs is token-identical to what the author wrote and the
 *  compiler validated). Expressions wrap as a var initializer and methods as
 *  a function so esbuild parses them in context; the wrapper is then sliced
 *  back off. A body that fails to transform is kept verbatim. */
async function minifyBodies(program) {
  const jobs = [];
  const expr = (v) => jobs.push(
    esbuild.transform(`var __d=(\n${v.src}\n);`, { minifyWhitespace: true }).then((t) => {
      // slice by the known prefix, never by searching for "=(": esbuild drops
      // the redundant outer parentheses, and `a==(b??c)` holds an "=(" of its own
      let s = t.code.trim();
      if (!s.startsWith("var __d=")) return;
      s = s.slice(8).replace(/;$/, "");
      // a kept outer paren wraps the whole expression: unwrap only if the inside parses
      const parses = (x) => { try { new Function("return (" + x + "\n);"); return true; } catch { return false; } };
      if (s.startsWith("(") && s.endsWith(")") && parses(s.slice(1, -1))) s = s.slice(1, -1);
      if (s && parses(s)) v.src = s;
    }, () => {})
  );
  const method = (m) => jobs.push(
    // a parameter is `{ name, type }`; the wrapper takes its name (the type was checked)
    esbuild.transform(`function __d(${m.params.map((q) => typeof q === "string" ? q : q.name).join(",")}){\n${m.body}\n}`, { minifyWhitespace: true }).then((t) => {
      const a = t.code.indexOf("{");
      const b = t.code.lastIndexOf("}");
      if (a > 0 && b > a) m.body = t.code.slice(a + 1, b);
    }, () => {})
  );
  const walk = (el) => {
    for (const a of el.attrs ?? []) if (a.value?.kind === "code") expr(a.value);
    for (const d of el.decls ?? []) if (d.def?.kind === "code") expr(d.def);
    for (const m of el.methods ?? []) method(m);
    for (const c of el.children ?? []) walk(c);
  };
  walk(program.root);
  for (const c of program.classes) walk(c.body);
  for (const s of [...program.themes, ...program.styles, ...program.fonts]) walk(s.body);
  await Promise.all(jobs);
}

/** The JSON.stringify replacer behind program compaction: drop empty member
 *  arrays (hydrateProgram restores them), `name: null` / `def: null`
 *  (restored), and false flags (readers treat absence as false — `deps` is
 *  NOT here: an empty deps list means "a constant constraint", while absence
 *  means "track at runtime"). */
const ELIDE_EMPTY = new Set(["attrs", "decls", "methods", "children", "params",
  "includes", "includeSpans", "uses", "classes", "stylesheets", "styles", "fonts"]);
const ELIDE_FALSE = new Set(["hex", "many", "prevailing", "readOnly", "external", "entry"]);
// Exported for test/hydrate.test.mjs — the round-trip invariant must exercise
// THIS replacer, never a copy that could drift from it.
export { compactValue, ELIDE_FALSE, minifyBodies, precompileBodies };
function compactValue(key, value) {
  if (value === false && ELIDE_FALSE.has(key)) return undefined;
  if (value === null && (key === "name" || key === "def")) return undefined;
  if (Array.isArray(value) && value.length === 0 && ELIDE_EMPTY.has(key)) return undefined;
  return value;
}

const shortHash = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 8);
const kb = (n) => (n / 1024).toFixed(1) + " KB";
const gz = (s) => gzipSync(Buffer.from(s)).length;

/** THE SHIP BLOCK, with its defaults — what the program declares a package
 *  must carry beyond what its source names (runtime/src/parser.ts Ship). */
const NO_SHIP = { islands: [], files: [], compiler: false, inspector: false };
const shipOf = (program) => ({ ...NO_SHIP, ...(program.ship ?? {}) });

/** The island program names a program mounts: an island whose `program` is
 *  a LITERAL, found in the tree, plus the program's `ship [ islands = [ … ] ]`
 *  for islands whose `program` is computed and so unreadable to a build. */
function islandNames(program) {
  const names = new Set(shipOf(program).islands);
  const bases = new Map(program.classes.map((c) => [c.name, c.base]));
  const isIsland = (tag) => {
    const seen = new Set();
    let t = tag;
    while (t !== null && t !== undefined && !seen.has(t)) { if (t === "AppIsland") return true; seen.add(t); t = bases.get(t) ?? null; }
    return false;
  };
  const walk = (el) => {
    if (isIsland(el.tag)) {
      const a = (el.attrs ?? []).find((x) => x.name === "program");
      // a compiled program carries the name as its value (compiler/src/lower-literals.ts)
      const name = a?.value?.kind === "string" || a?.value?.kind === "value" ? a.value.value : null;
      if (typeof name === "string" && name !== "" && !name.startsWith("__")) names.add(name);
    }
    for (const c of el.children ?? []) walk(c);
  };
  walk(program.root);
  for (const c of program.classes) walk(c.body);
  return names;
}

/** The files a program would carry if it were packaged on its own: every
 *  sibling of its source except sources, generated output, and dev/VCS cruft —
 *  copyAssets' rule, as a list of absolute paths. */
async function assetFilesOf(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const { name } = entry;
    if (name.startsWith(".") || name.endsWith(".declare") || name.startsWith("app.")) continue;
    if (entry.isDirectory() && SKIP_DIRS.has(name)) continue;
    if (entry.isFile() && SKIP_FILES.has(name)) continue;
    const abs = join(dir, name);
    if (entry.isDirectory()) for (const rel of await walkFiles(abs)) out.push(join(abs, rel));
    else out.push(abs);
  }
  return out;
}

/** THE ISLANDS — the programs this app can mount as an `AppIsland`, compiled
 *  AHEAD and shipped beside it (hosting.md, model 1: a build runs what it was
 *  built with, and compiles nothing unless the program says so), each with
 *  everything it would carry if it were packaged alone. TRANSITIVE: an island
 *  program's own islands, `ship` block, and data files come along too, so a
 *  window that hosts a program that hosts another works in the package as it
 *  does on the site. Keyed by resolved file: a program named by several hosts,
 *  or reached through a cycle (a program embedding itself), compiles and ships
 *  ONCE, and the walk terminates.
 *
 *  A name resolves as the runtime resolves it (islands.ts tenantBaseOf): in the
 *  folder of the program that names it — the page's for the page's own islands,
 *  the tenant's for an island inside a tenant, at any depth — or in the class
 *  library for a library path (`declare-library:…`, a `./` a library file
 *  wrote). A tenant is known to the package by its path from the PAGE program
 *  (or its library path), which is how the entry finds it from the address the
 *  runtime works out. Its paths, data included, resolve in its own program's
 *  folder, which is where its files are collected from and what their URL-map
 *  keys are relative to.
 *
 *  Returns the compiled tenants, the files they need (absolute path + the key
 *  the package's URL map answers for), and the run-time facts their `ship`
 *  blocks add to the package's own. */
async function buildIslands(program, originDir, keepPos) {
  const tenants = [], files = [];
  let compiler = false, inspector = false;
  const seen = new Set([originDir === undefined ? "" : resolve(originDir)]);   // the page's own folder ships physically
  const queue = [...islandNames(program)].map((name) => ({ name, from: originDir }));
  const built = new Set();
  const within = (abs) => originDir !== undefined && (abs === resolve(originDir) || abs.startsWith(resolve(originDir) + sep));
  while (queue.length > 0) {
    const { name, from } = queue.shift();
    if (originDir === undefined) throw new Error(`ship: this build has no source directory to resolve the island '${name}' against — build from a file (declarec <app.declare>)`);
    const inLibrary = name.startsWith(LIBRARY_PATH);
    const file = inLibrary ? resolve(LIBRARY, name.slice(LIBRARY_PATH.length) + ".declare") : resolve(from, name + ".declare");
    if (built.has(file)) continue;
    built.add(file);
    if (!existsSync(file)) throw new Error(`ship: the island '${name}' names no program — expected ${relative(originDir, file)} (a path relative to the program that names it, as AppIsland.program spells it)`);
    // the name the package knows it by: its path from the page program, or its library path
    const known = inLibrary ? name : relative(originDir, file).split(sep).join("/").replace(/\.declare$/, "");
    const t = await buildProgramFile(file, name, keepPos);
    tenants.push({ name: known, ...t });
    const own = shipOf(t.program);
    compiler ||= own.compiler;
    inspector ||= own.inspector;
    const dir = dirname(file);
    for (const n of islandNames(t.program)) queue.push({ name: n, from: dir });
    // what the island would have carried alone: its folder's data and assets,
    // the files its own ship block names (relative to ITS program), and the
    // files its `./` paths name outside its folder — unless the folder is the
    // page's, which the package already holds
    const wanted = [];
    if (!seen.has(dir) && !within(dir)) { seen.add(dir); wanted.push(...await assetFilesOf(dir)); }
    for (const f of own.files) {
      const abs = resolve(dir, f);
      if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`ship: the island '${name}' names the file '${f}', which is not there — expected ${abs}`);
      wanted.push(abs);
    }
    for (const abs of await resourceFiles(t.resources, dir)) wanted.push(abs);
    for (const abs of wanted) if (!within(abs)) files.push(abs);
  }
  return { tenants, files, compiler, inspector };
}

/** The class library's folder, and what a path within it starts with in a compiled program. */
const LIBRARY = resolve(HERE, "../library");
const LIBRARY_PATH = "declare-library:";

/** The files a program's `./` paths name (the compile's `resources`: paths.ts) that the copy of
 *  its own folder does not already carry: a file a shared source file or a library class brought
 *  with it. A path whose file name is computed names a folder, and every file in it whose name
 *  begins as written comes along (sources left out, as from the program's own folder). Absolute
 *  paths; one that is not there was reported by the compile, and is left out here. */
async function resourceFiles(resources, dir) {
  const out = new Set();
  for (const r of resources ?? []) {
    // (an island's program is compiled and shipped as a program, not as a file)
    if (r.target.endsWith(".declare")) continue;
    if (!existsSync(r.target)) continue;
    if (!r.folder) { if (statSync(r.target).isFile() && !copiedAlready(dir, r.target)) out.add(r.target); continue; }
    if (!statSync(r.target).isDirectory()) continue;
    for (const abs of await assetFilesOf(r.target)) {
      if (r.stem !== "" && !relative(r.target, abs).split(sep).join("/").startsWith(r.stem)) continue;
      if (!copiedAlready(dir, abs)) out.add(abs);
    }
  }
  return [...out];
}

/** The key the package's URL map answers a file by: its path from the page program, as a request
 *  for it resolves in the package — or, for a class library file, its path in the package's
 *  `library/`, where the entry says the library is (provideLibraryBase). */
function packagePath(originDir, abs) {
  if (abs === LIBRARY || abs.startsWith(LIBRARY + sep)) return "library/" + relative(LIBRARY, abs).split(sep).join("/");
  return relative(originDir, abs).split(sep).join("/");
}

/** One program compiled ahead as a PROGRAM OBJECT — an island's, or the
 *  Inspector's — in the form the runtime instantiates with no parser aboard:
 *  bodies minified, the tree compacted, no source text. */
async function buildProgramFile(file, name, keepPos) {
  const src = await readFile(file, "utf8");
  const built = await compileProgram(src, { originDir: dirname(file), stripPos: !keepPos, mainId: file });
  if (built.program === null) throw new Error(`ship: '${name}' did not compile:\n${built.report}`);
  await minifyBodies(built.program);
  const programJson = JSON.parse(JSON.stringify(built.program, compactValue));
  const contents = JSON.stringify(programJson);
  return { key: shortHash(contents), contents, usedClasses: built.usedClasses, program: built.program, resources: built.compiled?.resources ?? [] };
}

/** THE FILES — what the program declares it reads that no literal names, or
 *  that lives outside its folder (`ship [ files = […] ]`). Each is copied
 *  INTO the package as files/<hash><ext>, and the entry maps the URL the
 *  program will ask for to the copy (runtime asset-base provideUrlMap), so the
 *  program's own text is untouched and the folder is self-contained. */
async function buildFiles(program, originDir, alsoAbs = []) {
  const out = [];
  const byAbs = new Set();
  // `beside`: the folder's copy already carries the bytes at this path, so only
  // what no copy carries is added (a source's segments)
  const add = async (path, abs, beside = false) => {
    if (byAbs.has(abs)) return;
    byAbs.add(abs);
    const contents = await readFile(abs);
    if (!beside) out.push({ path, abs, file: "files/" + shortHash(contents) + extname(abs), contents });
    // A shipped Declare SOURCE answers the two requests every host answers for
    // one (compiler/src/reqtypes.ts): `?file`, the bytes (the entry above — the
    // map drops a query it has no entry for), and `?segments`, the reader's
    // highlighted form, computed here as the dev server and the prewarm tier
    // compute it, since a package has no highlighter to ask
    if (extname(abs) === ".declare") {
      const seg = JSON.stringify({ path, segments: highlight(contents.toString("utf8")) });
      out.push({ path: path + "?segments", abs, file: "files/" + shortHash(seg) + ".segments.json", contents: seg });
    }
  };
  for (const path of shipOf(program).files) {
    if (originDir === undefined) throw new Error(`ship: this build has no source directory to resolve the file '${path}' against — build from a file (declarec <app.declare>)`);
    const abs = resolve(originDir, path);
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`ship: the file '${path}' is not there — expected ${abs} (a path relative to the program, as its url or source would spell it)`);
    // inside the program's folder, the copy beside the app already carries it, at
    // the path the program asks for: shipped once, not again as files/<hash>
    await add(path, abs, copiedAlready(originDir, abs));
  }
  // the islands' files (buildIslands): keyed by their path from THIS program,
  // which is the URL an island's own relative request resolves to in the package
  for (const abs of alsoAbs) if (!copiedAlready(originDir, abs)) await add(packagePath(originDir, abs), abs);
  return out;
}

/** THE INSPECTOR, compiled ahead (`ship [ inspector = true ]`): the Inspector
 *  is a Declare program, and a package that answers questions about itself
 *  carries it as a program object the way it carries an island's — mounted by
 *  browser/inspector-boot.js from the entry's provideInspectorProgram, with no
 *  compiler on the page unless the program ships one too. */
const INSPECTOR_SRC = resolve(HERE, "../library/platform-apps/inspector/inspector.declare");
const buildInspector = (keepPos) => buildProgramFile(INSPECTOR_SRC, "the Inspector", keepPos);

/** THE COMPILER, mirrored into the package (`ship [ compiler = true ]`): the
 *  distro's layout — bundles/declare-compiler.js, bundles/compile-worker.js,
 *  library/ (the auto-include manifest and every class it can reach) —
 *  under the package root, which the entry names once (compiler-client
 *  provideCompilerRoot). The whole library rides: what source typed at run
 *  time will name is not knowable ahead. */
async function compilerFiles() {
  const out = [];
  for (const rel of ["bundles/declare-compiler.js", "bundles/compile-worker.js"]) {
    out.push({ name: rel, contents: await readFile(resolve(HERE, "..", rel)) });
  }
  const lib = resolve(HERE, "../library");
  for (const rel of await walkFiles(lib)) {
    // dotfiles, prose, and a platform app's own test fixtures stay behind
    if (rel.split("/").some((seg) => seg.startsWith(".") || seg === "tests")) continue;
    if (rel.endsWith(".md")) continue;
    out.push({ name: "library/" + rel, contents: await readFile(join(lib, rel)) });
  }
  return out;
}

/** Produce the deployable artifacts (in memory) for one app source.
 *  Returns { ok, errors, files: [{name, contents}], program, sizes }.
 *  `files` are the generated app files (index.html + app.<hash>.js); data
 *  assets are copied separately (CLI) or served from the source dir (server). */
/** PRECOMPILE A PROGRAM'S BODIES (runtime/src/expr.ts, "PRECOMPILED BODIES").
 *  Rewrites `program` in place — each `{ }` body's `src`, each method's `body`
 *  and each script block's `src` becomes a token — and returns the module code
 *  that defines the functions they name, or null to ship the program as text.
 *
 *  Each function is built exactly as the runtime would build it from the text:
 *  the same datapath rewrite (datapath.js), the same parameters, the same
 *  helper and script names in scope — unpacked ONCE by the factory instead of
 *  once per call — and it must parse under the same prelude the runtime uses,
 *  or that one body stays text. Identical bodies share one function, as the
 *  runtime's per-text memo made them do. A program whose scripts import modules
 *  compiles them into a bundled module with no name list, so its script names
 *  are not knowable here: the whole program ships as text, as before. */
async function precompileBodies(program, made = {}) {
  await import(join(RUNTIME, "services.js"));   // the body services, so the helper names are the runtime's full list
  const { bodyScopeNames } = await import(join(RUNTIME, "expr.js"));
  const { rewriteDatapaths } = await import(join(RUNTIME, "datapath.js"));
  const helpers = bodyScopeNames();
  const scripts = program.scripts ?? [];
  const scriptNames = [];
  for (const sc of scripts) {
    if (sc.src.trim() === "") continue;   // an empty block defines nothing
    const m = /\/\*\$b\*\/\s*return\s*\{([^}]*)\}\s*;?\s*$/.exec(sc.src);
    if (m === null) return null;
    for (const part of m[1].split(",")) {
      const id = part.split(":")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(id)) scriptNames.push(id);
    }
  }
  // A program's own `theme Name [ … ]` records and `style` bundles are in body
  // scope BY NAME, through the same script scope (instantiate.ts installs
  // each before any body compiles), so the prelude unpacks them as it does a
  // script's bindings — a body reading `Faces.helvetica` resolves the theme.
  for (const t of program.themes ?? []) if (!scriptNames.includes(t.name)) scriptNames.push(t.name);
  for (const s of program.styles ?? []) if (!scriptNames.includes(s.name)) scriptNames.push(s.name);
  // …and the table of classes a body names as a value (`v instanceof Card` reads `$classes.Card`)
  scriptNames.push("$classes");
  if (scriptNames.some((n) => helpers.includes(n))) return null;   // the runtime's prelude would reject it too
  const prelude = `const { ${helpers.join(", ")} } = $d;` + (scriptNames.length > 0 ? ` const { ${scriptNames.join(", ")} } = $s;` : "");
  const parses = (params, body) => { try { new Function("$d", "$s", ...params, `"use strict"; ${prelude} ${body}`); return true; } catch { return false; } };
  for (const sc of scripts) { try { new Function(`"use strict"; ${sc.src}`); } catch { return null; } }

  const fns = [];
  const slots = new Map();
  const slot = (key, fn) => { let i = slots.get(key); if (i === undefined) { i = fns.length; fns.push(fn); slots.set(key, i); } return i; };
  const seen = new Set();
  const keyed = new Set();   // slots whose body names Keys (expr.ts askingKeys)
  const walk = (v) => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (v.kind === "code" && typeof v.src === "string" && v.src.charCodeAt(0) !== 0) {
      const r = rewriteDatapaths(v.src);
      const body = "error" in r ? null : `return (${r.src}\n);`;
      if (body !== null && parses(["parent", "classroot"], body)) {
        const src = v.src;
        v.src = "\u0000" + slot("e\u0000" + src, `function(parent, classroot) { ${body} }`);
        if (/\bKeyboard\b/.test(r.src)) keyed.add(parseInt(v.src.slice(1), 10));
      }
    }
    if (Array.isArray(v.methods)) for (const m of v.methods) {
      if (m === null || typeof m !== "object" || typeof m.body !== "string" || m.body.charCodeAt(0) === 0) continue;
      const params = (m.params ?? []).map((q) => q.name);
      const r = rewriteDatapaths(m.body);
      const body = "error" in r ? null : `{ ${r.src}\n }`;
      if (body !== null && parses(["parent", "classroot", "$base", ...params], body)) {
        m.body = "\u0000" + slot("m\u0000" + params.join("\u001f") + "\u0000" + m.body, `function(parent, classroot, $base${params.map((q) => ", " + q).join("")}) { ${body} }`);
        if (/\bKeyboard\b/.test(r.src)) keyed.add(parseInt(m.body.slice(1), 10));
      }
    }
    for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(program);
  // a script shares the bodies' runtime scope (expr.ts evalScript), one function in
  const scriptFns = scripts.map((sc) => `function($d) { const { ${helpers.join(", ")} } = $d; return (function () { ${sc.src}\n })(); }`);
  scripts.forEach((sc, i) => { sc.src = "\u0000" + i; sc.compiled = true; });   // each token evaluates alone
  // the functions each token names, for the sizes report to weigh
  made.fns = fns; made.scriptFns = scriptFns;
  return `function $makeBodies($d, $s) {\n${prelude}\nreturn [\n${fns.join(",\n")}\n];\n}\n` +
    `const $scripts = [${scriptFns.join(",\n")}];\n` +
    `providePrecompiled($makeBodies, $scripts, ${JSON.stringify([...keyed].sort((a, b) => a - b))});\n`;
}


/** The web font files the program's first look asks for, as the page would name them: found by building
 *  that look in a process of its own (internal/first-fonts.mjs), which is given a few seconds. They are
 *  a head start and nothing else, so a program that cannot be built there simply has none. */
async function firstFonts(program, shippedFiles) {
  const json = JSON.stringify(program);
  if (!json.includes('"FontFace"')) return [];
  // (deep enough that a path climbing out of the program's folder still names its place)
  const base = "https://program.invalid/1/2/3/4/5/6/7/8/";
  const out = await new Promise((done) => {
    const p = spawn(process.execPath, [join(HERE, "internal/first-fonts.mjs"), base], { stdio: ["pipe", "pipe", "ignore"], timeout: 8000, killSignal: "SIGKILL" });
    let text = "";
    p.stdout.on("data", (d) => { text += d; });
    p.stdin.on("error", () => {});
    p.on("error", () => done("")); p.on("close", (code) => done(code === 0 ? text : ""));
    p.stdin.end(json);
  });
  let urls;
  try { urls = JSON.parse(out.trim().split("\n").at(-1)); } catch { return []; }
  const shipped = new Map(shippedFiles.map((f) => [new URL(f.path, base).href, f.file]));
  const home = new URL(base);
  return urls.filter((u) => /^https?:/.test(u)).map((u) => {
    if (shipped.has(u)) return shipped.get(u);
    const at = new URL(u);
    return at.origin === home.origin ? posix.relative(home.pathname, at.pathname) + at.search : u;
  });
}

export async function buildProduction(source, opts = {}) {
  const name = opts.name ?? "app";
  // The build's closure props: every flag that shapes the ARTIFACT (a change
  // to any invalidates a cache exactly like a file change), plus whatever the
  // caller adds (the server contributes its toolchain fingerprint).
  // Each flag: the value asked for (a --flag, a request's ?flag), else the
  // program's own default (its `defaultFlags [ … ]`, known once it compiles), else the
  // platform's. A build asked for none is keyed as such, so it never stands in
  // for one that was.
  const asked = opts.render === "canvas" || opts.render === "dom" || opts.render === "gpu" ? opts.render : undefined;
  const askedKernel = opts.kernel === "js" || opts.kernel === "wasm" ? opts.kernel : undefined;
  const askedCrawler = typeof opts.crawler === "boolean" ? opts.crawler : undefined;
  const askedAccessibility = typeof opts.accessibility === "boolean" ? opts.accessibility : undefined;
  const props = {
    render: asked ?? "program",
    slim: String(opts.slim !== false),
    // THE KERNEL THE BUILD CARRIES (reactive.ts kernelReady): "wasm", the default,
    // or "js" — the JavaScript kernel with the bundle and no WebAssembly at all
    kernel: askedKernel ?? "program",
    stripPos: String(opts.stripPos ?? true),
    typecheck: "true",   // always on — a mandatory phase of the one compile (docs/system-design/requests.md)
    crawler: askedCrawler === undefined ? "program" : String(askedCrawler),
    accessibility: askedAccessibility === undefined ? "program" : String(askedAccessibility),
    // the corpus gate's build: the `__declare` bridge aboard, nothing else changed
    ...(opts.bridge ? { bridge: "true" } : {}),
    ...(opts.keepAll ? { keepAll: "true" } : {}),
    // a build at another language target (an A/B of what the bundler's target
    // changes). Not a flag.
    ...(opts.esTarget ? { esTarget: opts.esTarget } : {}),
    ...(opts.props ?? {}),
  };
  const mainId = opts.originDir ? join(opts.originDir, `${name}.declare`) : undefined;
  // Positions ride the compile and are stripped AFTER the program's own ship
  // block is read: an inspectable package keeps them (the Inspector's "why"
  // names a line; so does an error), a plain one does not.
  const built = await compileProgram(source, { originDir: opts.originDir, stripPos: false, mainId, props, facts: true, accessibility: askedAccessibility });
  if (built.program === null) {
    return { ok: false, errors: built.errors, warnings: built.warnings, diagnostics: built.diagnostics, report: built.report, closure: built.closure, files: [], sizes: null };
  }

  // The program is embedded as a JSON string parsed at boot — JSON.parse is far
  // faster than the JS parser on a large object literal, and keeps the bundle
  // clean for the minifier. The backend is a build choice: DOM (managed
  // elements) or Canvas (one <canvas>, the app painted by the runtime's own
  // display list). Only the chosen backend is bundled.
  // which file each declaration came from, read while the positions are still on
  const declared_in = opts.sizes ? declarationFiles(built.program) : null;
  const flags = built.program.flags ?? {};
  const render = asked ?? flags.render ?? "dom";
  const kernel = askedKernel ?? flags.kernel ?? "wasm";
  const crawler = askedCrawler ?? flags.crawler ?? false;
  const accessibility = askedAccessibility ?? flags.accessibility ?? true;
  const canvas = render === "canvas";
  // render=gpu (experimental): the program runs in a worker, drawn by the compositor worker
  // with the engine — three bundles and the engine's files, below
  const gpu = render === "gpu";
  const backend = canvas
    ? { cls: "CanvasBackend", file: "canvas-backend.js" }
    : gpu ? { cls: "GpuBackend", file: null }
    : { cls: "DomBackend", file: "dom-backend.js" };
  // Compact the embedded program (production only; --debug ships it verbatim):
  // strip comments and whitespace from every { } body (they are byte-for-byte
  // the author's text otherwise), and elide what a checked tree repeats
  // thousands of times — empty member arrays, null names/defaults, false
  // flags. The entry's hydrateProgram restores the structural fields at boot;
  // the boolean flags need no restoring (absence already reads as false).
  // THE SHIP BLOCK (runtime/src/parser.ts Ship): what this package carries
  // beyond what the source names — each member a fact the program stated.
  const declared = shipOf(built.program);
  const keepPos = !!opts.debug || declared.inspector || (opts.stripPos === false);
  // The islands' programs, compiled ahead (buildIslands): shipped beside the
  // app as programs/<hash>.json, loaded when an island first names one, each
  // with the files it would carry alone. The Inspector, when declared,
  // arrives the same way.
  const isl = await buildIslands(built.program, opts.originDir, keepPos);
  const tenants = isl.tenants;
  // …and what the program's own `./` paths name outside its folder (a shared file's picture,
  // a library class's icon): the same map answers for them
  const ownResources = opts.originDir === undefined ? [] : await resourceFiles(built.compiled?.resources, opts.originDir);
  const shippedFiles = await buildFiles(built.program, opts.originDir, [...isl.files, ...ownResources]);
  // the package's run-time facts: this program's, OR any island's — a hosted
  // program that compiles at run time needs the compiler aboard its host too
  const ship = { ...declared, compiler: declared.compiler || isl.compiler, inspector: declared.inspector || isl.inspector };
  if (!keepPos && !ship.inspector) stripPos(built.program);
  if (gpu && ship.inspector) throw new Error("render=gpu: a package with the Inspector aboard is not built for the GPU renderer yet — build it with render=dom or render=canvas");
  const inspector = ship.inspector ? await buildInspector(keepPos) : null;
  // a page that runs programs it did not compile ahead — its tenants, the
  // Inspector, or whatever its compiler is handed — carries what any of them may need
  const hosts = !!opts.hosts || tenants.length > 0 || ship.inspector || ship.compiler;
  const alsoUses = [...(opts.alsoUses ?? []), ...tenants.flatMap((t) => t.usedClasses), ...(inspector ? inspector.usedClasses : [])];
  if (!opts.debug) await minifyBodies(built.program);
  // PRECOMPILED BODIES (on by default; opts.precompile === false ships text):
  // every `{ }` body, method body and script block leaves as a FUNCTION in the
  // bundle, and the program carries a token naming it (runtime/src/expr.ts,
  // "PRECOMPILED BODIES"). Done on a COPY — built.program stays the compiled
  // program every other consumer of this result reads.
  const shipped = opts.precompile === false ? built.program : JSON.parse(JSON.stringify(built.program));
  const made = {};
  const precompiled = opts.precompile === false ? null : await precompileBodies(shipped, made);
  // the program's `defaultFlags` were for this build, and are spent: a package
  // has its renderer, kernel and layer already, so it does not carry them
  const { flags: _spent, ...carried } = shipped;
  const programJson = JSON.stringify(opts.debug ? shipped : carried, opts.debug ? undefined : compactValue);
  // THE BUILD IS A PAGE: the program in hand, booted on the engine with what a page needs — the
  // app-relative data and asset base, the location↔history mirror (Back, the URL), islands, the
  // page title. Nothing of the distro rides: no compiler unless the program ships it, no service
  // worker, no launcher — a package runs what it was built with (hosting.md, the three models). The
  // module's default export IS the page boot with the program bound; the emitted page calls it as a
  // site stub does. The files map a program ships (asset-base provideUrlMap) is stated once, with
  // `here` the package folder — the program's own directory, since the page boots `./<name>.declare`.
  const urlMapEntry =
    (shippedFiles.length === 0 ? "" :
      `import { provideUrlMap } from ${JSON.stringify(join(RUNTIME, "asset-base.js"))};\n` +
      `{ const here = new URL(".", import.meta.url); const FILES = ${JSON.stringify(Object.fromEntries(shippedFiles.map((f) => [f.path, f.file])))};\n` +
      `  const map = new Map(Object.entries(FILES).map(([k, v]) => [new URL(k, here).href, new URL(v, here).href]));\n` +
      `  provideUrlMap((u) => { const q = u.indexOf("?"); return map.get(u) ?? map.get(q < 0 ? u : u.slice(0, q)) ?? u; }); }\n`);
  let entry;

  // THE ENTRY (engine.md): the program-relative data and asset base, the classes it names
  // (engine/classes.ts: each one's module; Node, View and App are boot's), then the page boot.
  let engineClassImports = "";
  {
    // (render=gpu: the program's worker is the engine's — gpu/engine-worker.ts, below)
    const { CLASS_MODULES } = await import(join(RUNTIME, "engine/classes.js"));
    const used = new Set([...built.usedClasses, ...alsoUses]);
    // (unslimmed — `slim: false` — and a page that compiles programs at run time: every class)
    const every = opts.slim === false || ship.compiler;
    const mods = [...new Set(Object.entries(CLASS_MODULES).filter(([c]) => every || used.has(c)).map(([, m]) => m))];
    engineClassImports = mods.map((m) => `import ${JSON.stringify(join(RUNTIME, m))};\n`).join("");
    entry =
      `import { bootEnginePage } from ${JSON.stringify(join(RUNTIME, "engine/page.js"))};\n` +
      `import { perfStage, perfDone } from ${JSON.stringify(join(BROWSER, "boot-perf.js"))};\n` +
      `import { errorPanel } from ${JSON.stringify(join(BROWSER, "boot-panel.js"))};\n` +
      (canvas ? `import { CanvasBackend } from ${JSON.stringify(join(RUNTIME, "canvas-backend.js"))};\n` : "") +
      mods.map((m) => `import ${JSON.stringify(join(RUNTIME, m))};\n`).join("") +
      `import { hydrateProgram } from ${JSON.stringify(join(RUNTIME, "hydrate.js"))};\n` +
      `import { provideTransport } from ${JSON.stringify(join(RUNTIME, "data.js"))};\n` +
      `import { provideAssetBase, provideLibraryBase, rebaseAsset, mapUrl } from ${JSON.stringify(join(RUNTIME, "asset-base.js"))};\n` +
      (precompiled === null ? "" : `import { providePrecompiled } from ${JSON.stringify(join(RUNTIME, "expr.js"))};\n${precompiled}`) +
      urlMapEntry +
      // (the compiler, shipped: its whereabouts, live editing, and an island's program compiled on the page)
      (!ship.compiler ? "" :
        `import { provideCompilerRoot, loadCompiler, ensureLibrary } from ${JSON.stringify(join(BROWSER, "compiler-client.js"))};\n` +
        `import { installLiveEdit } from ${JSON.stringify(join(BROWSER, "live-edit.js"))};\n` +
        `import { observe } from ${JSON.stringify(join(RUNTIME, "reactive.js"))};\n` +
        `import { remountIsland, onTenantMounted, provideIslandPrograms as provideCompiled } from ${JSON.stringify(join(RUNTIME, "engine/islands.js"))};\n` +
        `import { objectOf as liveObjectOf } from ${JSON.stringify(join(RUNTIME, "engine/objects.js"))};\n` +
        `provideCompilerRoot(new URL(".", import.meta.url));\n`) +
      // (the Inspector, shipped: its program built ahead, the page bridge, the ⌥⌘D toggle)
      (inspector === null ? "" :
        `import { provideInspectorProgram, wireEngineInspector } from ${JSON.stringify(join(BROWSER, "inspector-boot-engine.js"))};\n` +
        `import { engineBridge } from ${JSON.stringify(join(RUNTIME, "engine/bridge.js"))};\n` +
        `import { objectOf as inspectorObjectOf } from ${JSON.stringify(join(RUNTIME, "engine/objects.js"))};\n` +
        `provideInspectorProgram(async () => hydrateProgram(await (await fetch(new URL(${JSON.stringify("programs/" + (inspector?.key ?? "") + ".json")}, import.meta.url))).json()));\n`) +
      `const PROGRAM = hydrateProgram(JSON.parse(${JSON.stringify(programJson)}));\n` +
      // the islands' programs, by the name an island gives: fetched beside this module the first
      // time one is named; its assets beside its own source (an island in a tenant: that
      // tenant's folder)
      (tenants.length === 0 ? "" :
        `import { provideIslandPrograms, tenantBaseOf } from ${JSON.stringify(join(RUNTIME, "engine/islands.js"))};\n` +
        `const ISLANDS = ${JSON.stringify(Object.fromEntries(tenants.map((t) => [t.name, "programs/" + t.key + ".json"])))};\n` +
        // (a program the build never saw: compiled on the page when the package carries the compiler)
        `let LATE = null;\n`) +
      `export default (cfg) => {\n` +
      `  const dir = new URL(".", new URL(cfg.main, location.href));\n` +
      `  provideTransport((url, init) => fetch(mapUrl(new URL(url, dir).href), init));\n` +
      `  provideAssetBase(dir.href);\n` +
      // (the parts of the class library the package carries are answered under library/, through the files map)
      `  provideLibraryBase(new URL("library/", dir).href);\n` +
      // An island's program, found by the ADDRESS the runtime works out for it (the tenant folder
      // rule, islands.ts): the page's own islands and a tenant's resolve the same way, and the
      // program's folder is left to that rule.
      (tenants.length === 0 ? "" :
        `  const BY_ADDRESS = new Map(Object.entries(ISLANDS).map(([k, v]) => [rebaseAsset(k + ".declare", dir.href), v]));\n` +
        `  provideIslandPrograms(async (name, island) => {\n` +
        `    const at = tenantBaseOf(island, name); const rel = at === null ? undefined : BY_ADDRESS.get(at);\n` +
        `    if (rel === undefined) return LATE === null ? null : LATE(name, at);\n` +
        `    const r = await fetch(new URL(rel, import.meta.url)); if (!r.ok) return null;\n` +
        `    return { program: hydrateProgram(await r.json()) };\n` +
        `  });\n`) +
      (!ship.compiler ? "" :
        `  const compile = (src, name, at) => loadCompiler().then(ensureLibrary).then((c) => c.compileProgram(src, { mainId: typeof at === "string" ? at : new URL((name && !name.startsWith("__") ? name : "main") + ".declare", dir).href })).catch(() => null);\n` +
        `  let live = null; const early = [];\n` +
        `  onTenantMounted((child, box, undo) => { if (live === null) early.push([child, box, undo]); else { live.watchChild(child, box, undo); live.watchAll(); } });\n` +
        `  const compiled = async (name, at) => { const url = typeof at === "string" ? at : new URL(name + ".declare", dir).href; const r = await fetch(mapUrl(url)).catch(() => null); if (r === null || !r.ok) return null; const out = await compile(await r.text(), name, url); return out && out.program ? { program: out.program } : null; };\n` +
        (tenants.length === 0
          ? `  provideCompiled(compiled);\n`
          : `  LATE = compiled;\n`) +
        `  const withLive = (root) => { const app = liveObjectOf(root); const host = document.getElementById("host") ?? document.body;\n` +
        `    live = installLiveEdit({ app, host, compile: () => compile, renderChild: (box, r, name) => { void remountIsland(box, r.program, name); }, hasProgram: (r) => r != null && r.program != null, observe, isStopped: () => false, undo: [] });\n` +
        `    for (const [c, b, u] of early.splice(0)) live.watchChild(c, b, u); live.watchAll(); return root; };\n`) +
      // (the render a stage on the timeline, and done at the first painted frame after it: __declarePerf)
      `  const stage = perfStage("render");\n` +
      `  return bootEnginePage(PROGRAM, document.getElementById("host") ?? document.body${canvas ? ", new CanvasBackend()" : ""})` +
      `.then((root) => { stage.end(); requestAnimationFrame(() => requestAnimationFrame(() => perfDone("build"))); return root; })` +
      (ship.compiler ? `.then(withLive)` : "") +
      (inspector === null ? "" : `.then((root) => { const app = inspectorObjectOf(root); window.__declare = engineBridge(app); wireEngineInspector(app); return root; })`) +
      // (a boot that fails gets the panel, never a blank page — as boot-page's; the panel logs the report)
      `.catch((e) => { errorPanel("boot failed — the program compiled but did not come up:\\n\\n" + ((e && e.stack) || e)); return null; })` +
      `;\n` +
      `};\n`;
  }

  const slim = opts.slim !== false;

  // ERROR PROSE → CODES (production only; --debug keeps the sentences). Every
  // `DeclareError` message a shipped app can throw is a string literal in its
  // bundle — esbuild minifies names, never string contents — and most of that
  // prose is developer-facing: read once while building, fixed, never seen
  // again. Here each message becomes `[Declare E42] <its runtime values>`: the
  // throw, the position and every interpolated value survive, so a production
  // failure is still diagnosable on its own, and `declare-help E42` gives the
  // sentence back. (App-RENDERABLE text is untouched — a DataSource's `.error`
  // is a plain Error, never a DeclareError.) The catalog rides out on the
  // build result so a caller can publish it.
  // REGISTERED LAST (see the esbuild call): esbuild gives a file to the FIRST
  // matching onLoad, so a capability's stand-in must claim its module before this
  // broad filter sees it — otherwise the strip hands esbuild the full module the
  // stand-in was about to replace, and the bundle grows.
  const errorCatalog = {};
  const errorCodePlugin = {
    name: "error-codes",
    setup(build) {
      // the runtime (the engine's own modules and classes in their folders), and the web host's own sources (their boot and island
      // reports are Declare diagnostics too, and ship in the same bundle)
      const host = HOST_SOURCES.map((f) => f.replace(/\.js$/, "").replace(/[-]/g, "\\-")).join("|");
      build.onLoad({ filter: new RegExp(`[/\\\\](?:runtime[/\\\\]dist[/\\\\](?:(?:engine|classes)[/\\\\])?[^/\\\\]+|browser[/\\\\](?:${host}))\\.js$`) }, async (args) => {
        const raw = await readFile(args.path, "utf8");
        const { src: out, entries } = stripSource(raw);
        for (const e of entries) errorCatalog[e.code] = { message: e.message, file: args.path.split("/").pop(), line: e.line };
        return { contents: out, loader: "js", resolveDir: dirname(args.path) };
      });
    },
  };
  // ── CAPABILITIES (compiler/src/capabilities.ts) ───────────────────────────
  // What this program reaches, read off it by ONE walk, closed over the
  // manifest's `requires`; every capability left out has its modules replaced by
  // a stand-in GENERATED from the real module's exports (inert where the core
  // calls it regardless, refusing "not aboard" everywhere else). A page that
  // hosts other programs keeps what they may need; --debug keeps everything but
  // another renderer and an unasked-for compiler.
  const facts = built.facts;   // read from the program as written, before its literals became values
  const context = { render, debug: !!opts.debug, inspector: !!ship.inspector, compiler: !!ship.compiler, hosts, bridge: !!opts.bridge };
  const needed = neededCapabilities(facts, context);
  // `keepAll`: every capability aboard — the corpus gate's reference build
  const absent = opts.keepAll ? [] : CAPABILITIES.filter((c) => !needed.has(c.id));
  const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const capabilityPlugin = {
    name: "capabilities",
    setup(build) {
      for (const cap of absent) {
        for (const m of cap.modules) {
          const inBrowser = m.startsWith("browser/");
          const base = inBrowser ? m.slice("browser/".length) : m;
          const file = inBrowser ? join(BROWSER, base + ".js") : join(RUNTIME, base + ".js");
          const filter = new RegExp(`[/\\\\]${inBrowser ? "browser" : "runtime[/\\\\]dist"}[/\\\\]${escapeRe(base)}\\.js$`);
          const helpers = inBrowser ? "../runtime/dist/stand-in.js" : "./stand-in.js";
          build.onLoad({ filter }, async () => {
            const source = await readFile(file, "utf8");
            // a table the program reaches only by name ships the entries it names
            const contents = cap.subset !== undefined
              ? subsetModule(cap, m, source, facts)
              : standIn(cap, m, source, helpers);
            return { contents, loader: "js", resolveDir: inBrowser ? BROWSER : RUNTIME };
          });
        }
      }
    },
  };

  const bundle = (contents, sourcefile) => esbuild.build({
    stdin: { contents, resolveDir: RUNTIME, loader: "js", sourcefile },
    // ES2022, the target every other web bundle in the toolchain uses: class
    // fields stay native (lowered, each field of each view was a helper call),
    // and the floor it implies — Safari 16.4, Chrome 94, Firefox 93 — is the
    // platform's stated one (guide: Packaging § Browsers)
    // (DECLAREC_MINIFY=0: readable, for a profile — names and all; never a shipped build)
    bundle: true, minify: process.env.DECLAREC_MINIFY !== "0", format: "esm", target: opts.esTarget ?? "es2022",
    // the compiler stays a lazy, external fetch (compiler-client) — a live edit's,
    // never on the path to first paint
    external: ["*declare-compiler.js"],
    // no runtime-development switches, no native-kernel binding (build-flags.d.ts)
    define: {
      // `opts.marks` keeps the dev switches so the boot stamps wall-clock marks —
      // a MEASUREMENT build (mac-host/profile/coldload.mjs), never a deploy
      __DECLARE_DEV_SWITCHES__: opts.marks ? "true" : "false", __DECLARE_NATIVE_KERNEL__: "false",
      // THE KERNEL RIDES INSIDE THE BUNDLE (base64). A sibling file saved ~3 KB
      // gzipped but cost a request before first paint — one round trip on a real
      // network (a real iPad over Wi-Fi, 2026-09-18: +50–150 ms on every app's
      // startup, and Safari re-requested the file despite the page's preload).
      // One file, one request; the decode is measured in the boot stages.
      __DECLARE_INLINE_KERNEL__: "true",
      __DECLARE_JS_KERNEL__: "false",   // a production build carries no debug kernel, not even its switch
      __DECLARE_KERNEL__: JSON.stringify(kernel),
      // the developer's checks stay in a --debug build (build-flags.d.ts)
      __DECLARE_PRODUCTION__: opts.debug ? "false" : "true",
      // the accessibility layer, or none of it (build-flags.d.ts)
      __DECLARE_ACCESSIBILITY__: String(accessibility),
      // the renderer this package carries: a page that boots it cannot ask for another
      __DECLARE_RENDERER__: JSON.stringify(backend.cls),
    },
    write: false, legalComments: "none", metafile: true,
    plugins: [capabilityPlugin, ...(opts.debug || ship.inspector ? [] : [errorCodePlugin])],
  });
  // render=gpu: the program, its bodies and the runtime go to the WORKER (the entry a DOM
  // build's page carries, bound to the worker); the compositor draws with the engine; the page
  // carries the shell. Each bundle passes through the same capability, registry and
  // error-code plugins, so a GPU build leaves out what a DOM or canvas build of the program would.
  let result, metafile, gpuOut = null;
  if (!gpu) { result = await bundle(entry, name + ".entry.js"); metafile = result.metafile; }
  else {
    const workerEntry =
      `import { provideProgram } from ${JSON.stringify(join(RUNTIME, "gpu/engine-worker.js"))};\n` + engineClassImports +
      `import { hydrateProgram } from ${JSON.stringify(join(RUNTIME, "hydrate.js"))};\n` +
      (precompiled === null ? "" : `import { providePrecompiled } from ${JSON.stringify(join(RUNTIME, "expr.js"))};\n${precompiled}`) +
      urlMapEntry +
      `provideProgram(hydrateProgram(JSON.parse(${JSON.stringify(programJson)})));\n`;
    const worker = await bundle(workerEntry, name + ".entry.js");
    const compositor = await bundle(`import ${JSON.stringify(join(RUNTIME, "gpu/compositor.js"))};\n`, name + ".compositor.entry.js");
    const workerJs = worker.outputFiles[0].text, compositorJs = compositor.outputFiles[0].text;
    const engine = readFileSync(join(ENGINE, "engine_bg.wasm"));
    const fonts = (await readdir(join(ENGINE, "fonts"))).filter((f) => f !== "fonts.json").sort()
      .map((f) => ({ name: "fonts/" + f, contents: readFileSync(join(ENGINE, "fonts", f)) }));
    const names = { worker: `worker.${shortHash(workerJs)}.js`, compositor: `compositor.${shortHash(compositorJs)}.js`, engine: `engine.${shortHash(engine)}.wasm` };
    // the islands' programs, by the address the worker asks for (worker.ts mountAppIsland)
    const islands = tenants.map((t) => [t.name + ".declare", "programs/" + t.key + ".json"]);
    const pageEntry =
      `import { bootGpu } from ${JSON.stringify(join(RUNTIME, "gpu/shell.js"))};\n` +
      `import { provideLibraryBase } from ${JSON.stringify(join(RUNTIME, "asset-base.js"))};\n` +
      (islands.length === 0 ? "" : `import { hydrateProgram } from ${JSON.stringify(join(RUNTIME, "hydrate.js"))};\n`) +
      (!ship.compiler ? "" :
        `import { provideCompilerRoot, loadCompiler, ensureLibrary } from ${JSON.stringify(join(BROWSER, "compiler-client.js"))};\n` +
        `provideCompilerRoot(new URL(".", import.meta.url));\n`) +
      `const here = new URL(".", import.meta.url);\n` +
      `const parts = { worker: new URL(${JSON.stringify("./" + names.worker)}, here), compositor: new URL(${JSON.stringify("./" + names.compositor)}, here),\n` +
      `  engine: new URL(${JSON.stringify("./" + names.engine)}, here), fonts: new URL("./fonts/", here) };\n` +
      // (the parts of the class library the package carries: answered under library/, by the worker's files map)
      `provideLibraryBase(new URL("library/", here).href);\n` +
      `const ISLANDS = new Map(${JSON.stringify(islands)}.map(([k, v]) => [new URL(k.startsWith(${JSON.stringify(LIBRARY_PATH)}) ? "library/" + k.slice(${LIBRARY_PATH.length}) : k, here).href, v]));\n` +
      `const island = {\n` +
      `  prewarm: async (u) => { const rel = ISLANDS.get(u.href.split(/[?#]/)[0]); if (rel === undefined) return null;\n` +
      `    const r = await fetch(new URL(rel, here)); return r.ok ? { program: ${islands.length === 0 ? "null" : "hydrateProgram(await r.json())"} } : null; },\n` +
      `  serverCompile: () => Promise.reject(new Error("a package has no server")),\n` +
      `  compiler: ${ship.compiler ? "() => loadCompiler().then(ensureLibrary)" : `() => Promise.reject(new Error("this package carries no compiler"))`},\n` +
      `};\n` +
      `export default (cfg) => {\n` +
      `  if (!("gpu" in navigator)) { (cfg.host ?? document.body).textContent = "This page draws with WebGPU, which this browser does not offer."; return Promise.resolve(null); }\n` +
      `  return bootGpu({ program: null, main: cfg.main ?? location.href, host: cfg.host ?? null, provides: cfg.provides, onPost: cfg.onPost, onNavigate: cfg.onNavigate, island, parts,\n` +
      `    onError: (msg) => { (cfg.host ?? document.body).textContent = "This program could not start: " + msg; return null; } });\n` +
      `};\n`;
    result = await bundle(pageEntry, name + ".page.entry.js");
    // one account of the three bundles: each module's bytes in every bundle that carries it
    const inputs = {};
    for (const m of [result.metafile, worker.metafile, compositor.metafile])
      for (const [f, v] of Object.entries(Object.values(m.outputs)[0].inputs)) {
        if (f.endsWith(".page.entry.js") || f.endsWith(".compositor.entry.js")) continue;
        inputs[f] = { bytesInOutput: (inputs[f]?.bytesInOutput ?? 0) + v.bytesInOutput };
      }
    metafile = { inputs: { ...result.metafile.inputs, ...worker.metafile.inputs, ...compositor.metafile.inputs }, outputs: { [name + ".gpu"]: { inputs } } };
    gpuOut = {
      files: [{ name: names.worker, contents: workerJs }, { name: names.compositor, contents: compositorJs }, { name: names.engine, contents: engine }, ...fonts],
      js: [workerJs, compositorJs],
      engine: { raw: engine.length, gzip: gz(engine) },
      fonts: { raw: fonts.reduce((t, f) => t + f.contents.length, 0), gzip: fonts.reduce((t, f) => t + gz(f.contents), 0) },
    };
  }
  // THE COMPILE HINT: Chrome compiles each function on its first call, on the page's own thread, and a
  // boot calls about half the bundle. Said on the first line, it compiles them while the file arrives,
  // on other threads (V8's explicit compile hints; a browser without them reads a comment).
  const appJs = "//# allFunctionsCalledOnLoad\n" + result.outputFiles[0].text;
  const moduleName = `app.${shortHash(appJs)}.js`;

  // `--crawler=true`: the extracted static document (docs/system-design/capabilities.md §5) baked
  // into the host element — content for crawlers and AI readers that never run
  // the script; the entry above clears it before mount. The build's own compile
  // is executed headlessly and extracted. `extract` (the CLI's --extract) runs
  // the same extraction and returns it for a standalone document.
  let staticBlock = "";
  let pageTitle = name;
  let extract = null;
  if (crawler || opts.extract) {
    // The shipped program has dropped its navigation relation; the crawl gets
    // its own program, with links, from the same compile.
    const crawlBuild = await programFromCompiled({ ...built.compiled }, { links: true });
    // The CRAWLED document (location.md §7) — every reachable location's content in
    // the one page. Data resolves from the app's own directory (the build-time rule);
    // a network DataSource fails the build loudly, by design.
    // Deadlined: the crawl runs the APP's code, and an app that never
    // quiesces (a fetch that never settles, an unbounded location family)
    // must fail THIS build with its name on it, not hang it. (A synchronous
    // spin can't be raced from inside the process — derive's per-rule
    // process kill is the backstop for that.)
    const CRAWL_DEADLINE_MS = 120_000;
    const ex = crawlBuild.program === null ? null : await Promise.race([
      crawlExtract(crawlBuild.program, {
        data: opts.originDir ? diskDataResolver(opts.originDir) : undefined,
      }),
      new Promise((_, reject) => {
        const t = setTimeout(() => reject(new Error(
          `--crawler=true: the crawl of ${name} did not finish within ${CRAWL_DEADLINE_MS / 1000}s — ` +
          `the app's own code runs during extraction, so a data source that never settles or an ` +
          `unbounded location set hangs it. Fix the app, or build with --crawler=false (only indexed ` +
          `surfaces need the baked document).`)), CRAWL_DEADLINE_MS);
        t.unref?.(); // the watchdog itself must never hold the process open
      }),
    ]);
    if (opts.extract && ex) extract = { html: ex.html, title: ex.title };
    if (crawler && ex && ex.html) staticBlock = `<div id="declare-static">\n${ex.html}\n</div>`;
    // the settled appName names the deployed page — the <title> SEO reads
    if (crawler && ex && ex.title) pageTitle = ex.title;
  }

  // A crawler block (--crawler=true) is removed BEFORE first paint by a synchronous classic
  // script — so a human never flashes the bare extraction while the async app module
  // loads, while a non-JS crawler still reads it in the served HTML. Not CSS-hidden:
  // same content for every agent, presentation swaps at mount (progressive enhancement,
  // not cloaking). See browser/serve-core.js for the full rationale.
  const clearStatic = staticBlock
    ? `<script>document.getElementById("declare-static")?.remove()</script>\n`
    : "";
  // THE FIRST LOOK'S FONTS, asked for by the page itself: the program asks once it has booted, and the
  // page waits for a face the first look is set in (engine/page.ts holdForFonts). (A worker's fonts —
  // render=gpu — are fetched by the worker, which a page's preload does not serve.)
  const fontUrls = gpuOut !== null ? [] : await firstFonts(built.program, shippedFiles);
  const preloads = fontUrls.map((u) => `<link rel="preload" as="font" crossorigin href="${u.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">\n`).join("");
  const html =
    `<!doctype html><meta charset="utf-8"><title>${pageTitle.replace(/</g, "&lt;")}</title>\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    preloads +
    `<style>html,body{margin:0;padding:0;height:100%}</style>\n` +
    `<div id="host">${staticBlock}</div>\n` +
    clearStatic +
    // the page boots exactly as a site stub does (browser/serve-core.js): `main`
    // names the program's own directory — its assets and data resolve beside
    // it — and the module's boot() has the program in hand
    `<script type="module">\n` +
    `  import boot from "./${moduleName}";\n` +
    `  boot({ main: "./${name}.declare"${canvas ? ', backend: "CanvasBackend"' : ""} });\n` +
    `</script>\n`;

  const sizes = {
    programRaw: programJson.length,
    programGzip: gz(programJson),   // the app ALONE (compiled, pre-bundle) — the runtime's share is the rest of appGzip
    // the script: the one bundle, or render=gpu's three (page, worker, compositor)
    appRaw: appJs.length + (gpuOut?.js.reduce((t, j) => t + j.length, 0) ?? 0),
    appGzip: gz(appJs) + (gpuOut?.js.reduce((t, j) => t + gz(j), 0) ?? 0),
    htmlRaw: html.length,
    htmlGzip: gz(html),
    // render=gpu's engine and the faces it draws with, loaded beside the bundles at boot
    engineRaw: gpuOut?.engine.raw ?? 0, engineGzip: gpuOut?.engine.gzip ?? 0,
    fontsRaw: gpuOut?.fonts.raw ?? 0, fontsGzip: gpuOut?.fonts.gzip ?? 0,
  };
  sizes.totalGzip = sizes.appGzip + sizes.htmlGzip + sizes.engineGzip + sizes.fontsGzip;
  return {
    ok: true, errors: [], warnings: built.warnings, diagnostics: built.diagnostics, report: built.report,
    closure: built.closure, program: built.program, sizes, metafile, extract,
    // what the build is made of and what each part weighs (--sizes, ?sizes)
    ...(opts.sizes ? { sizesReport: await sizesReport({
      name, built, shipped: opts.debug ? shipped : carried, made, declaredIn: declared_in, programJson, precompiled, metafile, appJs, html, sizes,
      needed, absent, settings: { render, kernel, accessibility },
      beside: [...tenants.map((t) => ({ file: "programs/" + t.key + ".json", what: "island " + t.name, gzip: gz(t.contents) })),
               ...(inspector === null ? [] : [{ file: "programs/" + inspector.key + ".json", what: "the Inspector", gzip: gz(inspector.contents) }]),
               ...shippedFiles.map((f) => ({ file: f.file, what: f.path, gzip: gz(f.contents) }))],
    }) } : {}),
    usedClasses: built.usedClasses, slim, kernel, render,
    // what the build carries beyond its core, and why; what it left out
    // `absent`: left out, a stand-in in their place; `cut`: tables shipped with
    // only the entries the program names
    capabilities: { needed: Object.fromEntries(needed), absent: absent.filter((c) => c.subset === undefined).map((c) => c.id),
      cut: absent.filter((c) => c.subset !== undefined).map((c) => c.id) },
    // code → prose for every DeclareError this build coded (empty under
    // --debug, which keeps the sentences). `declare-help E42` reads the
    // committed catalog; this rides out for a caller that wants the build's own.
    errorCodes: errorCatalog,
    files: [{ name: "index.html", contents: html }, { name: moduleName, contents: appJs }, ...(gpuOut?.files ?? []),
            ...tenants.map((t) => ({ name: "programs/" + t.key + ".json", contents: t.contents })),
            ...(inspector === null ? [] : [{ name: "programs/" + inspector.key + ".json", contents: inspector.contents }]),
            ...shippedFiles.map((f) => ({ name: f.file, contents: f.contents })),
            ...(ship.compiler ? await compilerFiles() : [])],
    islands: tenants.map((t) => ({ name: t.name, file: "programs/" + t.key + ".json", gzip: gz(t.contents) })),
    // what the ship block put in the folder, for the CLI's account and the closure
    ship, shipped: {
      files: shippedFiles.map((f) => ({ path: f.path, file: f.file, abs: f.abs, gzip: gz(f.contents) })),
      inspector: inspector === null ? null : { file: "programs/" + inspector.key + ".json", gzip: gz(inspector.contents) },
      compiler: ship.compiler,
    },
  };
}

// ── THE SIZES REPORT (declarec --sizes, the dev server's ?sizes) ─────────────
// What a production build is made of and what each part weighs, compressed.
// The parts are measured: the program, its precompiled bodies, the kernel, the
// page; the runtime is the rest of the bundle. The program is measured as it
// ships: its JSON, and its bodies as functions minified as the bundle minifies
// them. Within a part, each piece's
// share is an ESTIMATE — gzip compresses a piece against its neighbors, so a
// piece has no compressed size of its own. A declaration's share is what the
// program compresses to with it less what it compresses to without it (what
// removing it would save), scaled so the pieces sum to the program; a module's
// is its share of the runtime's bytes.

const DECLARATION_KINDS = [["classes", "class"], ["shapes", "schema"], ["themes", "theme"], ["styles", "style"], ["fonts", "font"], ["scripts", "script"]];

/** Each declaration's file, by kind and index; "" for the program's own. */
function declarationFiles(program) {
  return Object.fromEntries(DECLARATION_KINDS.map(([k]) => [k, (program[k] ?? []).map((d) => d.pos?.file ?? "")]));
}

/** A module's name as the capability table spells it: `view`, `browser/host-client`. */
function moduleName(input) {
  const m = /(?:^|[/\\])(runtime[/\\]dist|runtime[/\\]engine|browser)[/\\](.+)\.js$/.exec(input);
  if (m === null) return input;
  if (/engine$/.test(m[1])) return "gpu/engine-glue";
  return (m[1] === "browser" ? "browser/" : "") + m[2].replace(/\\/g, "/");
}

async function sizesReport({ name, built, shipped, made, declaredIn, programJson, precompiled, metafile, appJs, html, sizes, needed, absent, settings, beside }) {
  const part = (raw, gzip) => ({ raw, gzip });
  // the bodies as the bundle carries them: minified whole, local names and all
  const small = async (code) => (await esbuild.transform(code, { minify: true, target: "es2022" })).code;
  const bodies = precompiled === null ? "" : await small(precompiled);
  const fns = await Promise.all((made.fns ?? []).map((f) => small(`x=${f}`)));
  const scriptFns = await Promise.all((made.scriptFns ?? []).map((f) => small(`x=${f}`)));

  // the program's pieces: every declaration, and its structure — the App's tree
  // with the tables the build writes beside it — each as it ships, with the
  // functions its bodies were precompiled to (a function two pieces share goes
  // to the first)
  const taken = new Set();
  const fnsOf = (x, script) => {
    let out = "";
    const take = (t) => { if (typeof t !== "string" || t.charCodeAt(0) !== 0) return; const i = +t.slice(1); if (script) out += scriptFns[i] ?? ""; else if (!taken.has(i)) { taken.add(i); out += fns[i] ?? ""; } };
    const walk = (v) => {
      if (v === null || typeof v !== "object") return;
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (v.kind === "code") take(v.src);
      if (Array.isArray(v.methods)) for (const m of v.methods) take(m?.body);
      for (const k of Object.keys(v)) walk(v[k]);
    };
    if (script) take(x.src); else walk(x);
    return out;
  };
  const pieces = [];
  for (const [k, kind] of DECLARATION_KINDS)
    (shipped[k] ?? []).forEach((d, i) => pieces.push({ kind, name: d.name ?? (kind === "script" ? "script" : "?"), file: declaredIn[k][i], json: JSON.stringify(d, compactValue) + fnsOf(d, kind === "script") }));
  const rest = Object.fromEntries(Object.entries(shipped).filter(([k]) => k !== "root" && k !== "flags" && !DECLARATION_KINDS.some(([d]) => d === k)));
  pieces.push({ kind: "structure", name: "structure (the compiled tree)", file: "",
    json: JSON.stringify(shipped.root, compactValue) + fnsOf(shipped.root, false) + JSON.stringify(rest, compactValue) + fnsOf(rest, false) });
  const programPart = part(programJson.length + bodies.length, gz(programJson) + (bodies === "" ? 0 : gz(bodies)));
  const rawSum = pieces.reduce((t, p) => t + p.json.length, 0);
  const whole = gz(pieces.map((p) => p.json).join(""));
  const gzOf = pieces.map((_, i) => Math.max(0, whole - gz(pieces.filter((__, j) => j !== i).map((p) => p.json).join(""))));
  const gzSum = gzOf.reduce((t, g) => t + g, 0);
  const shared = pieces.map((p, i) => ({ kind: p.kind, name: p.name, file: p.file,
    raw: Math.round(p.json.length * programPart.raw / rawSum), gzip: Math.round(gzOf[i] * programPart.gzip / gzSum) }));

  // the files the program was made from, each with how it came in and what of it ships
  const files = (built.compiled?.sources ?? [{ file: "", how: "program", by: null }]).map((src) => {
    const mine = shared.filter((p) => p.file === src.file);
    return { file: src.file === "" ? `${name}.declare` : src.file, how: src.how, by: src.by, ...(src.name === undefined ? {} : { name: src.name }),
      raw: mine.reduce((t, p) => t + p.raw, 0), gzip: mine.reduce((t, p) => t + p.gzip, 0),
      pieces: mine.map(({ kind, name, raw, gzip }) => ({ kind, name, raw, gzip })).sort((a, b) => b.gzip - a.gzip) };
  });

  // the runtime: every module in the bundle but the entry (which is the program)
  const inputs = Object.entries(Object.values(metafile.outputs)[0].inputs);
  const entry = `${name}.entry.js`;
  const capOf = new Map(CAPABILITIES.flatMap((c) => c.modules.map((m) => [m, c])));
  const cut = new Set(absent.filter((c) => c.subset !== undefined).map((c) => c.id));
  const left = new Set(absent.map((c) => c.id));
  // (the engine's own modules for a capability it always carries — its list replication, part of every
  // build — are weighed under that capability when the program uses it, else in the core)
  const REPORTED_AS = { "engine/replicate": "replication", "engine/plans": "replication", "engine/list-facts": "replication" };
  const modules = inputs.filter(([f]) => !f.endsWith(entry)).map(([f, v]) => {
    const module = moduleName(f);
    const reportedAs = REPORTED_AS[module] !== undefined && needed.has(REPORTED_AS[module]) ? CAPABILITIES.find((c) => c.id === REPORTED_AS[module]) : undefined;
    const cap = capOf.get(module) ?? reportedAs;
    const status = cap === undefined ? "core" : cut.has(cap.id) ? "cut" : left.has(cap.id) ? "stand-in" : "aboard";
    return { module, raw: v.bytesInOutput, status, ...(cap === undefined ? {} : { capability: cap.id }),
      ...(status === "aboard" ? { reason: needed.get(cap.id) } : {}) };
  });
  // the kernel is a literal of its bytes, which compresses unlike code: measured on its own
  const kernelModule = modules.find((m) => m.module === "kernel-wasm");
  const kernel = kernelModule === undefined ? part(0, 0) : part(kernelModule.raw, gz(readFileSync(join(RUNTIME, "kernel-wasm.js"), "utf8")));
  const page = part(html.length, sizes.htmlGzip);
  const engine = part(sizes.engineRaw, sizes.engineGzip), fonts = part(sizes.fontsRaw, sizes.fontsGzip);
  const runtimeRaw = modules.reduce((t, m) => t + m.raw, 0) - kernel.raw;
  const runtime = part(runtimeRaw, Math.max(0, sizes.appGzip - programPart.gzip - kernel.gzip));
  const runtimeModules = modules.filter((m) => m !== kernelModule);
  for (const m of runtimeModules) m.gzip = Math.round(m.raw * runtime.gzip / Math.max(1, runtimeRaw));
  runtimeModules.sort((a, b) => b.raw - a.raw);

  // The runtime by what a reader can do about it: the core every program carries,
  // in its blocks; each capability this program brought in, with what brought it;
  // each one it left out, with what it would add (its modules minified and gzipped
  // alone, since a build without them cannot weigh them), the development tools
  // apart from the features a program could use.
  const blocks = new Map();
  for (const m of runtimeModules.filter((x) => x.status === "core")) {
    const b = blockOf(m.module);
    const e = blocks.get(b) ?? { block: b, label: BLOCK_LABELS[b], raw: 0, gzip: 0, modules: [] };
    if (b === "backend") e.label = settings.render === "canvas" ? "Canvas renderer" : settings.render === "gpu" ? "GPU renderer (page, worker and compositor)" : "DOM renderer";
    e.raw += m.raw; e.gzip += m.gzip; e.modules.push(m.module);
    blocks.set(b, e);
  }
  const sumOf = (ms, k) => ms.reduce((t, m) => t + m[k], 0);
  const brought = CAPABILITIES.filter((c) => needed.has(c.id) || cut.has(c.id)).map((c) => {
    const ms = runtimeModules.filter((m) => m.capability === c.id);
    return { id: c.id, title: c.title, describe: c.describe, reason: cut.has(c.id) ? "cut to what the program names" : needed.get(c.id),
      raw: sumOf(ms, "raw"), gzip: sumOf(ms, "gzip") };
  }).sort((a, b) => b.gzip - a.gzip);
  const leftOut = await Promise.all(absent.filter((c) => c.subset === undefined).map(async (c) => ({
    id: c.id, title: c.title, describe: c.describe, trigger: triggerSays(c), tool: isBuildTool(c), adds: await aloneGzip(c.modules) })));
  leftOut.sort((a, b) => b.adds - a.adds);
  const standIns = runtimeModules.filter((m) => m.status === "stand-in");

  return {
    program: `${name}.declare`, settings,
    total: part(sizes.appRaw + html.length + engine.raw + fonts.raw, sizes.totalGzip),
    parts: { program: programPart, runtime, kernel, page, engine, fonts },
    files, modules: runtimeModules,
    runtimeParts: {
      core: [...blocks.values()].sort((a, b) => b.gzip - a.gzip),
      included: brought,
      excluded: leftOut,
      standIns: { count: standIns.length, raw: sumOf(standIns, "raw"), gzip: sumOf(standIns, "gzip") },
    },
    capabilities: {
      aboard: Object.fromEntries(needed),
      left: absent.filter((c) => c.subset === undefined).map((c) => ({ id: c.id, describe: c.describe })),
      cut: absent.filter((c) => c.subset !== undefined).map((c) => ({ id: c.id, describe: c.describe })),
    },
    // fetched beside the bundle when needed, never part of the total
    beside,
  };
}

/** A runtime module's weight on its own, minified and gzipped: what a capability
 *  the build left out would add. Measured once per module per process. */
const ALONE = new Map();
async function aloneGzip(modules) {
  let total = 0;
  for (const m of modules) {
    if (!ALONE.has(m)) {
      const file = m.startsWith("browser/") ? join(BROWSER, m.slice("browser/".length) + ".js") : join(RUNTIME, m + ".js");
      const code = existsSync(file) ? (await esbuild.transform(readFileSync(file, "utf8"), { minify: true, format: "esm", target: "es2022" })).code : "";
      ALONE.set(m, code === "" ? 0 : gz(code));
    }
    total += ALONE.get(m);
  }
  return total;
}

/** The sizes report as text, for a terminal. */
export function renderSizes(r) {
  const k = (n) => (n / 1024).toFixed(1).padStart(6) + " KB";
  const why = (f) => f.how === "program" ? "the program"
    : f.how === "provided" ? `provided: ${f.name}`
    : f.how === "auto" ? `for ${f.name}${f.by === null ? "" : `, named in ${f.by}`}`
    : `included by ${f.by ?? "the program"}`;
  const w = Math.max(...r.files.map((f) => f.file.length), ...r.modules.map((m) => m.module.length)) + 2;
  const s = r.settings;
  const out = [
    `${r.program} — ${k(r.total.gzip).trim()} gzip, ${k(r.total.raw).trim()} raw (${s.render}, ${s.kernel} kernel, accessibility ${s.accessibility ? "on" : "off"})`,
    "",
    `  program  ${k(r.parts.program.gzip)}   its declarations, tree and bodies`,
    `  runtime  ${k(r.parts.runtime.gzip)}   ${r.modules.length} modules`,
    `  kernel   ${k(r.parts.kernel.gzip)}`,
    `  page     ${k(r.parts.page.gzip)}   index.html`,
    ...(r.parts.engine.gzip > 0 ? [`  engine   ${k(r.parts.engine.gzip)}   the GPU renderer's engine, WebAssembly`] : []),
    ...(r.parts.fonts.gzip > 0 ? [`  fonts    ${k(r.parts.fonts.gzip)}   the faces the GPU renderer draws with`] : []),
    "",
    "Files — each one's share of the program (estimated)",
  ];
  for (const f of [...r.files].sort((a, b) => b.gzip - a.gzip)) {
    out.push(`  ${f.file.padEnd(w)}${k(f.gzip)}   ${why(f)}`);
    const shown = f.pieces.filter((p) => p.gzip >= 51).slice(0, 10), more = f.pieces.length - shown.length;
    if (shown.length > 0) out.push(`  ${"".padEnd(w)}          ${shown.map((p) => `${p.name} ${(p.gzip / 1024).toFixed(1)}`).join(", ")}${more > 0 ? `, and ${more} smaller` : ""}`);
  }
  out.push("", "Runtime — each module's share (estimated)");
  const say = (m) => m.status === "core" ? "" : m.status === "aboard" ? `${m.capability}: ${m.reason}` : m.status === "cut" ? `${m.capability}: cut to what the program names` : `${m.capability}: left out, a stand-in`;
  for (const m of r.modules) if (m.status !== "stand-in") out.push(`  ${m.module.padEnd(w)}${k(m.gzip)}   ${say(m)}`);
  const stand = r.modules.filter((m) => m.status === "stand-in");
  if (stand.length > 0) out.push(`  ${`${stand.length} stand-ins`.padEnd(w)}${k(stand.reduce((t, m) => t + m.gzip, 0))}   for what was left out: ${r.capabilities.left.map((c) => c.id).join(", ")}`);
  const rp = r.runtimeParts;
  const lw = Math.max(...rp.core.map((b) => b.label.length), ...rp.included.map((c) => c.title.length), ...rp.excluded.map((c) => c.title.length)) + 2;
  out.push("", "Runtime by part — the core every program carries");
  for (const b of rp.core) out.push(`  ${b.label.padEnd(lw)}${k(b.gzip)}`);
  out.push("", "Included — because of the program");
  for (const c of rp.included.filter((x) => x.gzip > 0)) out.push(`  ${c.title.padEnd(lw)}${k(c.gzip)}   ${c.reason}`);
  out.push("", "Excluded — what each would add, if the program used it");
  for (const c of rp.excluded.filter((x) => !x.tool)) out.push(`  ${c.title.padEnd(lw)}${k(c.adds)}   ${c.trigger}`);
  out.push("", "Development tools — never in a production build");
  for (const c of rp.excluded.filter((x) => x.tool)) out.push(`  ${c.title.padEnd(lw)}${k(c.adds)}`);
  if (r.beside.length > 0) {
    out.push("", "Beside the bundle — fetched when needed, not in the total");
    for (const b of r.beside) out.push(`  ${b.file.padEnd(w)}${k(b.gzip)}   ${b.what}`);
  }
  return out.join("\n");
}

// Dev-only siblings that must never land in a production build (they'd clobber
// the generated files or bloat the deploy): the app source, the generated
// files, dev host artifacts, VCS/OS cruft, any dotdir, and declare-cache/ (the
// tools' own caches and scratch, beside a program kept at a project's root).
// `tests/` holds a program's verify fixtures (baselines, assert scripts) —
// read beside the source by `verify`, never by the running program — and
// `scratch/` is the developer's own: notes, probes, experiments, anything that
// stays behind (docs/operational/building.md).
const SKIP_DIRS = new Set(["dist", "prebuilt", "node_modules", "tests", "scratch", "declare-cache"]);
const SKIP_FILES = new Set(["index.html", ".DS_Store"]);

/** A folder that holds a build (its BUILD.json, or an app.<hash>.js) is never an
 *  asset, at any depth: copied, each build beside the source would carry every
 *  earlier one, doubling the output at each step. */
const BUILT_APP = /^app\.[0-9a-f]+\.js$/;
function holdsBuild(names) { return names.includes("BUILD.json") || names.some((n) => BUILT_APP.test(n)); }
function isBuildFolder(abs) {
  try { return holdsBuild(readdirSync(abs)); } catch { return false; }
}

/** Would the build's copy carry this top-level sibling of the source? */
function copiesBeside(name, isDir) {
  if (name.startsWith(".") || name.endsWith(".declare") || name.startsWith("app.")) return false;
  return isDir ? !SKIP_DIRS.has(name) : !SKIP_FILES.has(name);
}

/** Does the build's copy already carry this file (an absolute path)? A file
 *  `ship [ files ]` names inside the program's folder is then shipped once, at
 *  its own path, and not again as files/<hash>. */
function copiedAlready(srcDir, abs) {
  const rel = relative(srcDir, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return false;
  const parts = rel.split(sep);
  if (parts.some((p) => p.startsWith("."))) return false;
  for (let i = 1; i < parts.length; i++) if (isBuildFolder(join(srcDir, ...parts.slice(0, i)))) return false;
  return copiesBeside(parts[0], parts.length > 1);
}

/** Copy the runtime assets the app fetches by relative url (data/, fonts,
 *  images) — every sibling of the source EXCEPT `.declare` sources, the
 *  generated output, `tests/`, `scratch/` and dev/VCS cruft. An output folder
 *  inside the program's own is never copied into itself. */
async function copyAssets(srcDir, outDir) {
  const copied = [];
  const out = resolve(outDir);
  for (const entry of await readdir(srcDir, { withFileTypes: true })) {
    const { name } = entry;
    if (!copiesBeside(name, entry.isDirectory())) continue;
    const from = resolve(srcDir, name);
    if (from === out) continue;
    if (entry.isDirectory() && isBuildFolder(from)) continue;
    await cp(from, join(outDir, name), { recursive: true, filter: (src) => resolve(src) !== out && !isBuildFolder(src) });
    copied.push(name);
  }
  return copied;
}

/** The output folder is emptied before each build: only when it is one — absent,
 *  empty, or holding a previous build (BUILD.json, or an app.<hash>.js) — and
 *  never the program's own folder or one that holds it. Anything else is refused,
 *  so a mistyped -o cannot empty a folder the build did not make. */
async function clearOutput(outDir, srcDir) {
  const out = resolve(outDir);
  if (srcDir !== null) {
    const rel = relative(out, resolve(srcDir));
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) throw new Error(`declarec: the output folder ${out} holds the program itself — choose another -o`);
  }
  if (!existsSync(out)) return;
  const names = await readdir(out);
  if (names.length > 0 && !holdsBuild(names))
    throw new Error(`declarec: ${out} is not empty and holds no earlier build — a build empties its output folder first, so it will only use one it made (choose another -o, or empty it)`);
  await rm(out, { recursive: true, force: true });
}

/** Build an app AND write the deployable tree to `outDir` (generated files +
 *  copied assets). The shared emit used by the CLI and the dev server. Returns
 *  the buildProduction result plus `{ outDir, moduleName, assets }`. On a compile
 *  error, returns `{ ok:false, errors }` and writes nothing. */
export async function writeProduction({ source, name = "app", srcDir = null, outDir, stripPos = true, render, slim = true, crawler, extract = false, kernel, accessibility, props, sizes = false }) {
  const out = await buildProduction(source, { name, originDir: srcDir, stripPos, render, slim, crawler, extract, kernel, accessibility, props, sizes });
  if (!out.ok) return out;
  await clearOutput(outDir, srcDir);
  await mkdir(outDir, { recursive: true });
  for (const f of out.files) { await mkdir(dirname(join(outDir, f.name)), { recursive: true }); await writeFile(join(outDir, f.name), f.contents); }
  const assets = srcDir ? await copyAssets(srcDir, outDir) : [];
  const moduleName = out.files.find((f) => f.name.startsWith("app."))?.name;
  if (srcDir) await writeBuildClosure({ outDir, srcDir, closure: out.closure, assets, metafile: out.metafile, shipped: out.shipped.files.map((f) => f.abs), capabilities: out.capabilities });
  return { ...out, outDir, moduleName, assets };
}

/* ── BUILD.json — what this dist was built from ────────────────────────────
 *
 * The compiler already tracks a dependency CLOSURE for every compile (the OL5
 * DependencyTracker model, `compiler/src/closure.ts`): each file the compile
 * read — source, includes, auto-included libraries, the manifest — with a cheap
 * validator, and `isUpToDate(closure, props, probe)` answers "still fresh?".
 * The dev server asks exactly that question (`toolchain-worker.mjs:54`). A
 * production build computed the same closure and then threw it away, so a
 * COMMITTED dist/ had no way to say what it was built from — and drifted
 * silently: apps/homepage/dist was five days and a redesign behind its source,
 * with no shots/ at all, and nothing anywhere could tell.
 *
 * Persisting it closes that. Two things the compile closure does NOT cover, so
 * they are recorded here alongside it:
 *   - the COPIED ASSETS. `copyAssets` runs after the compile, so a changed
 *     screenshot or data file is invisible to the compiler's closure. Each
 *     copied file gets a validator of its own.
 *   - the PATHS. A closure entry's id is environment-local — absolute on disk.
 *     Committed, that is machine-specific, so ids are stored REPO-RELATIVE and
 *     resolved at check time (the same rewrite `prewarm.mjs` does to make a
 *     disk closure browser-shaped).
 */
async function walkFiles(dir, base = "") {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await walkFiles(join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}

async function writeBuildClosure({ outDir, srcDir, closure, assets, metafile, shipped = [], capabilities }) {
  if (!closure) return;
  const repoRoot = resolve(HERE, "..");
  const rel = (abs) => relative(repoRoot, abs).split(sep).join("/");
  // rewritten to CONTENT validators: this file is committed, so it must be
  // reproducible (an mtime moves on every rebuild) and survive a clone (a fresh
  // checkout moves every mtime). The compile records mtime+size, which is right
  // for the live cache and wrong the moment the closure is written to disk.
  const entries = closure.entries.map((e) => ({ ...e, id: rel(e.id), v: hashValidator(e.id) }));
  // the copied assets, each with its own validator. An asset is a FILE
  // (declare-faq.md, stats.json) or a DIRECTORY (shots/, data/, demos/) — walk
  // the directories so a single changed screenshot invalidates the build.
  for (const name of assets) {
    const at = join(srcDir, name);
    const files = statSync(at).isDirectory() ? await walkFiles(at, name) : [name];
    for (const f of files) {
      const abs = join(srcDir, f);
      entries.push({ id: rel(abs), kind: "file", v: hashValidator(abs) });
    }
  }
  // …and the files the program's ship block named, wherever they live
  for (const abs of shipped) entries.push({ id: rel(abs), kind: "file", v: hashValidator(abs) });
  // …and the PLATFORM this bundle EMBEDS. `app.<hash>.js` is the runtime and the
  // program in one file, so the runtime is as much an input as the source is —
  // but the compile closure only ever knew about what the COMPILER read, and the
  // runtime is what esbuild read. The gap was invisible because it is masked: a
  // runtime change moves the bundle's bytes, which moves its content hash, so a
  // BROWSER can never be served a stale build. What could go stale, silently, is
  // the committed dist relative to the repo — a flawlessly cache-invalidated
  // build of an old runtime. It was caught once, by luck, because the change also
  // moved a figure in stats.json, which IS in the closure.
  //
  // Taken from esbuild's own metafile rather than a hand-kept list, so it cannot
  // drift from what was actually bundled — including the capability stand-ins,
  // which change the input set per app.
  for (const id of Object.keys(metafile?.inputs ?? {})) {
    if (id.startsWith("<")) continue;                       // the stdin entry, not a file
    const abs = resolve(process.cwd(), id);
    if (!existsSync(abs)) continue;
    entries.push({ id: rel(abs), kind: "file", v: hashValidator(abs) });
  }
  await writeFile(join(outDir, "BUILD.json"),
    JSON.stringify({ closure: { entries, props: closure.props }, built: rel(srcDir), capabilities }, null, 1));
}

/** `declarec check <files…> [--json]` — the COMPILE without the build: parse,
 *  resolve, check, typecheck; report; emit nothing. The one door for anything
 *  that needs to know whether a source is legal without wanting a dist/ —
 *  editors, CI, a source-to-source tool verifying its own output.
 *
 *  Two output forms, the dual-form rule every diagnostic already follows: the
 *  default prints each compile's own rendered `report` verbatim (the ONE
 *  renderer, never a hand-rolled projection); `--json` emits the machine form,
 *  one flat record per diagnostic with its file. Exit 1 if any file has an
 *  error, 0 otherwise — warnings never fail the run. */
async function checkFiles(files, { json, quiet }) {
  const records = [];
  let failed = 0, errs = 0, warns = 0;
  for (const f of files) {
    const srcPath = resolve(f);
    let source;
    try {
      source = await readFile(srcPath, "utf8");
    } catch {
      records.push({ file: f, code: "DECLARE5000", severity: "error", phase: "module", message: `cannot read '${f}'` });
      failed++; errs++;
      if (!json) console.error(`declarec check: cannot read '${f}'`);
      continue;
    }
    // A LIBRARY (class/style/font declarations, no root element) is a legitimate
    // check target — until now it could only be checked transitively, by
    // compiling an app that includes it. It goes through the SAME pipeline: a
    // bare `App [ ]` is appended, which forces the real compile without shifting
    // a single position, since the library text stays a prefix of what is
    // parsed. `parseLibrary` is the discriminator (it requires eof after the top
    // declarations, so a program's root element makes it throw) — a decision the
    // grammar makes, not a guess from an error message.
    let isLibrary = false;
    try { parseLibrary(source); isLibrary = true; } catch { /* a program, or broken as both */ }
    const out = await compileFull(isLibrary ? `${source}\nApp [ ]\n` : source, { originDir: dirname(srcPath) });
    for (const d of out.diagnostics) {
      records.push({
        file: f, code: d.code, severity: d.severity, phase: d.phase, message: d.message,
        ...(d.pos ? { line: d.pos.line, col: d.pos.col } : {}),
        ...(d.hint !== undefined ? { hint: d.hint } : {}),
      });
    }
    errs += out.errors.length;
    warns += out.warnings.length;
    if (out.errors.length > 0) failed++;
    if (!json && out.report !== "") {
      console.error(`declarec check: ${f}`);
      console.error(out.report);
    }
  }
  if (json) console.log(JSON.stringify(records, null, 2));
  else if (!quiet) {
    const n = files.length;
    console.log(errs === 0
      ? `declarec check ✓ ${n} file(s) clean${warns > 0 ? ` (${warns} warning(s))` : ""}`
      : `declarec check ✗ ${failed} of ${n} file(s) failed — ${errs} error(s), ${warns} warning(s)`);
  }
  return errs === 0 ? 0 : 1;
}

async function cli(argv) {
  // CLI-only switches (output dir, quiet, and the artifacts --highlight / --extract);
  // the MODIFIERS (--render=…, --crawler=…, --kernel=…) are the one registry (runtime/src/flags.ts),
  // spelled and valued exactly as in a URL and in a program's defaultFlags. A
  // build always slims + strips positions + typechecks (docs/system-design/requests.md §"Removed
  // knobs"); --debug is the one escape hatch, for debugging the emitter — it keeps
  // source positions AND the full registry.
  const passthrough = [];
  let outDir = null, quiet = false, doHighlight = false, doExtract = false, debug = false, json = false, why = false, sizes = false;
  const raw = argv.slice(2);
  // `check` is a SUBCOMMAND (first positional), not a flag: it does a different
  // job — report, emit nothing — and takes many files where a build takes one.
  const isCheck = raw[0] === "check";
  for (let i = isCheck ? 1 : 0; i < raw.length; i++) {
    const a = raw[i];
    if (a === "-o" || a === "--out") outDir = raw[++i];
    else if (a === "--quiet") quiet = true;
    else if (a === "--highlight") doHighlight = true;
    else if (a === "--extract") doExtract = true;
    else if (a === "--debug") debug = true;
    else if (a === "--json") json = true;
    else if (a === "--why") why = true;
    else if (a === "--sizes") sizes = true;
    else passthrough.push(a);
  }
  if (isCheck) {
    const files = passthrough.filter((a) => !a.startsWith("-"));
    if (files.length === 0) {
      console.error("usage: declarec check <file.declare…> [--json] [--quiet]");
      process.exit(2);
    }
    process.exit(await checkFiles(files, { json, quiet }));
  }
  // declarec is always a build; a flag it is not given, the program's own flags decide
  const modifiers = FLAG_SPECS.map((s) => `[--${s.name}=${flagWords(s).join("|")}]`).join(" ");
  let parsed;
  try { parsed = parseArgvFlags(passthrough, Object.fromEntries(FLAG_NAMES.map((n) => [n, undefined]))); }
  catch (e) { console.error(`declarec: ${e.message}`); process.exit(2); }
  const { flags, rest } = parsed;
  const unknown = rest.filter((a) => a.startsWith("-"));
  if (unknown.length > 0) { console.error(`declarec: no switch ${unknown.join(", ")} — ${modifiers} [-o dist] [--extract] [--debug] [--why] [--sizes [--json]] [--quiet]`); process.exit(2); }
  const input = rest.find((a) => !a.startsWith("-")) ?? null;
  if (input === null) {
    console.error(`usage: declarec <app.declare> [-o dist] ${modifiers} [--extract] [--debug] [--why] [--sizes [--json]] [--quiet]`);
    console.error("       declarec check <file.declare…> [--json]            # compile + report, emit nothing");
    console.error("       declarec --highlight <app.declare> [-o out.json]   # the reader's segments (JSON)");
    process.exit(2);
  }
  const srcPath = resolve(input);
  const srcDir = dirname(srcPath);
  const name = basename(srcPath, ".declare");

  // --highlight: emit the compiler's preprocessed form (compiler/src/highlight.ts)
  // — prose (Markdown from /* */ comments) + syntax-highlighted <pre> code — as a
  // JSON segment list the code viewer renders. A lightweight build-time companion
  // to the live server route, for static hosting.
  if (doHighlight) {
    const source = await readFile(srcPath, "utf8");
    const segments = highlight(source);
    const outFile = outDir
      ? (outDir.endsWith(".json") ? resolve(outDir) : join(resolve(outDir), `${name}.highlight.json`))
      : join(srcDir, `${name}.highlight.json`);
    await mkdir(dirname(outFile), { recursive: true });
    await writeFile(outFile, JSON.stringify({ path: input, segments }));
    if (!quiet) {
      const prose = segments.filter((s) => s.kind === "prose").length;
      const code = segments.filter((s) => s.kind === "code").length;
      console.log(`declarec --highlight ✓ ${name} → ${outFile}`);
      console.log(`  ${segments.length} segments (${code} code, ${prose} prose)`);
    }
    return;
  }

  outDir = resolve(outDir ?? join(srcDir, "dist"));

  const source = await readFile(srcPath, "utf8");
  const t0 = Date.now();
  const out = await writeProduction({ source, name, srcDir, outDir, render: flags.render, crawler: flags.crawler, extract: doExtract, stripPos: !debug, slim: !debug, kernel: flags.kernel, accessibility: flags.accessibility, sizes });
  const ms = Date.now() - t0;

  if (!out.ok) {
    // The compile's own rendered report, verbatim — the ONE renderer's output
    // (code, line/col, hint), never a hand-rolled projection of it.
    console.error(`declarec: ${input}`);
    console.error(out.report ?? out.errors.map((e) => e.message).join("\n"));
    process.exit(1);
  }

  // --extract: also emit the static-extraction document as a standalone file — the
  // declarec × extract artifact (a build may legitimately produce more than one file).
  // The build ran the extraction on its own compile (buildProduction `extract`).
  if (doExtract) {
    const ex = out.extract;
    const doc = ex === null ? null : crawlerDocument(ex.html, ex.title || name);
    if (doc !== null) {
      await writeFile(join(outDir, `${name}.extract.html`), doc);
      if (!quiet) console.log(`  ${name}.extract.html   ${kb(doc.length)} raw  (static extraction)`);
    }
  }

  // --sizes --json: the report alone, for a file or another tool
  if (sizes && json) { console.log(JSON.stringify(out.sizesReport, null, 1)); return; }
  const assets = out.assets;
  if (sizes) console.log(renderSizes(out.sizesReport));
  if (!quiet && !sizes) {
    console.log(`declarec ✓ ${name} → ${outDir}  (${ms} ms)`);
    console.log(`  ${out.moduleName}`);
    console.log(`    program JSON   ${kb(out.sizes.programRaw)}  (embedded)`);
    console.log(`    app bundle     ${kb(out.sizes.appRaw)} raw   ${kb(out.sizes.appGzip)} gzip`);
    console.log(`    index.html     ${kb(out.sizes.htmlRaw)} raw   ${kb(out.sizes.htmlGzip)} gzip`);
    console.log(`    ── total over the wire (gzip): ${kb(out.sizes.totalGzip)} ──`);
    console.log(`    kernel: ${out.kernel === "js" ? "JavaScript" : "WebAssembly"}`);
    if (out.slim) {
      // Count only the RUNTIME classes (the registry names) — the used-set also
      // carries the app's own classes (always bundled, never in the registry), so
      // they don't belong in an "N of M runtime classes" figure.
      const builtins = new Set(REGISTRY_NAMES);
      const kept = [...out.usedClasses].filter((n) => builtins.has(n)).sort();
      console.log(`    registry: ${kept.length} of ${builtins.size} runtime classes kept — ${kept.join(", ")}`);
    } else console.log(`    registry: FULL (slimming off)`);
    // what the build carries of the optional runtime (compiler/src/capabilities.ts);
    // --why says what in the program brought each one aboard
    const aboard = Object.entries(out.capabilities.needed);
    const { absent: out_, cut } = out.capabilities;
    console.log(`    capabilities: ${aboard.length} of ${aboard.length + out_.length + cut.length} aboard${cut.length ? `, ${cut.length} cut to what the program names (${cut.join(", ")})` : ""}${out_.length ? ` — left out: ${out_.join(", ")}` : ""}`);
    if (why) for (const [id, reason] of aboard) console.log(`      ${id}: ${reason}`);
    if (assets.length) console.log(`  assets: ${assets.join(", ")}`);
    if (out.islands.length) console.log(`  islands: ${out.islands.map((i) => `${i.name} → ${i.file} (${kb(i.gzip)} gzip)`).join(", ")}`);
    for (const f of out.shipped.files) console.log(`  ship files: ${f.path} → ${f.file} (${kb(f.gzip)} gzip)`);
    if (out.shipped.inspector) console.log(`  ship inspector: ${out.shipped.inspector.file} (${kb(out.shipped.inspector.gzip)} gzip), positions and error prose kept`);
    if (out.shipped.compiler) console.log(`  ship compiler: bundles/declare-compiler.js, bundles/compile-worker.js, library/ (fetched on the first compile)`);
    // the warnings themselves, each piece of advice told once (diagnostics.ts renderReport)
    if (out.warnings.length && out.report) console.log("\n" + out.report.split("\n").map((l) => "  " + l).join("\n"));
  }
}

// Run as CLI when invoked directly (not when imported by the server).
// Exit EXPLICITLY on success: `--crawler`/`--extract` boot the app in-process,
// and an app whose init starts a raw timer (a clock applet's setInterval)
// leaves that handle alive after discard — the runtime cannot know about raw
// JS timers, so relying on event-loop drain hangs the build forever on any
// such app (four derive runs wedged on lzx-dashboard, 2026-08-08). The CLI's
// contract is "files written = done"; termination must not depend on the
// crawled app's timer hygiene. (Imported-as-module callers — the dev server —
// are unaffected: this branch is CLI-only.)
// (run as a command — directly, or through the `declarec` link npx makes, which is
// why the paths are compared after resolving links)
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  // a refusal the build words for the developer (`declarec: …`) is said plainly;
  // anything else is a fault in the build itself, and keeps its stack
  cli(process.argv).then(() => process.exit(0), (e) => { console.error(e instanceof Error && e.message.startsWith("declarec: ") ? e.message : e); process.exit(1); });
}
