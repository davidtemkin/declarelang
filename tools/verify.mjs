#!/usr/bin/env node
// verify — one command, the whole ladder (docs/system-design/verify-and-evals.md §2).
//
// Climbs the verifiability ladder as far as it can and reports everything at
// the failed rung in the unified diagnostic register. Built through rung 4:
// rungs 1–3 (compile / resolve / static analysis + typecheck) and rung 4
// (headless boot: instantiate + settle in Node under a SYNTHETIC deterministic
// text measurer — structure-grade geometry; typography-accurate verification
// belongs to the browser rungs, §2.8). Rungs 5–6 land per the phase plan.
//
//   node tools/verify.mjs <app.declare> [--json] [--rung N]
//                          [--assert <script.mjs>] [--fixtures <dir>] [--url <address>]
//                          [--states <states.mjs>] [--baselines <dir>] [--bless]
//
// Exit code: 0 = every requested rung passed; 1 = a rung failed; 2 =
// usage/toolchain error.
import { timing } from "./internal/timing.mjs";
import { compileKey, cachedCompile, storeCompile } from "./internal/compile-cache.mjs";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
// The compiler, loaded behind a preflight: on a fresh checkout without
// `npm install`, a static import died with Node's bare "Cannot find package
// 'typescript'" before a line of this tool ran.
let compileTracked, programFromCompiled, isUpToDate, diskProbe;
try {
  ({ compileTracked, isUpToDate, diskProbe } = await import("../compiler/dist/compile-node.js"));
  ({ programFromCompiled } = await import("../compiler/dist/program-build.js"));
} catch (e) {
  const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
  // a missing PACKAGE first: Node names the file that imported it, which is in
  // compiler/dist — so the not-built test below matched it, and a fresh checkout
  // was told to build when it needed only `npm install` (riff run 3 did both)
  const pkg = /Cannot find package '([^']+)'/.exec(String(e?.message))?.[1];
  if (e?.code === "ERR_MODULE_NOT_FOUND" && pkg !== undefined) {
    console.error(`declare-verify: ${pkg} is not installed — run \`npm install\` in ${root}, then try again`);
    process.exit(2);
  }
  if (e?.code === "ERR_MODULE_NOT_FOUND" && /Cannot find module '[^']*compiler\/dist/.test(String(e.message))) {
    console.error(`declare-verify: the compiler is not built — run \`npm run build\` in ${root}`);
    process.exit(2);
  }
  throw e;
}

// ── rung model ────────────────────────────────────────────────────────────
const RUNGS = [
  { n: 1, name: "structure", phases: ["syntax", "structure", "type", "module"], what: "parse, includes, class/attribute shape, value coercion" },
  { n: 2, name: "resolution", phases: ["name"], what: "every bare name resolves" },
  { n: 3, name: "analysis", phases: ["constraint", "typecheck"], what: "constraint deps statically known; { } bodies typecheck" },
  { n: 4, name: "boot", phases: [], what: "headless instantiate + settle (synthetic text metrics)" },
  { n: 5, name: "behavior", phases: [], what: "drive + assert (--assert <script.mjs>)" },
  { n: 6, name: "visual", phases: [], what: "named states vs baselines (give --states <states.mjs>)" },
];
const BUILT_THROUGH = 6;


/** How R5's steps are said: real input, calls into the program (drive.call, a
 *  test program's), or both — a call goes around the controls, so the verdict
 *  doesn't call it input. */
function stepsSaid(log) {
  const calls = log.filter((s) => s.startsWith("call ")).length;
  const input = log.length - calls;
  if (calls === 0) return `${log.length} step${log.length === 1 ? "" : "s"}, real input`;
  const c = `${calls} call${calls === 1 ? "" : "s"} into the program`;
  return input === 0 ? c : `${input} step${input === 1 ? "" : "s"} of real input and ${c}`;
}

function rungOf(phase) {
  const r = RUNGS.find((r) => r.phases.includes(phase));
  return r ? r.n : 1; // an unknown phase is treated as structural — fail early, loudly
}

// ── args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
// the program: the .declare named (a flag's value — `--rung 4`, `--assert s.mjs`
// — is not it), else the first bare word
// (a served address — --url http://…/app.declare — is not the file)
const local = (a) => !/^[a-z]+:\/\//i.test(a);
const file = args.find((a) => a.endsWith(".declare") && local(a)) ?? args.find((a) => !a.startsWith("--") && local(a));
const argVal = (name) => {
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq !== undefined) return eq.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};
const flags = {
  json: args.includes("--json"),
  // --all: every warning and hint, not one line per kind
  all: args.includes("--all"),
  // --lint=false, --devices=desktop|mobile|all: the program's defaultFlags for this
  // run — which findings are quieted (declare.md defaultFlags)
  lint: argVal("lint"),
  devices: argVal("devices"),
  rung: Number(argVal("rung") ?? 6),
  assert: argVal("assert"),
  fixtures: argVal("fixtures"),
  // --url <address>: drive the app where it is served (a dev server) instead of
  // the host's copy — rung 5 only; the file's rungs still check the source
  url: argVal("url"),
  states: argVal("states"),
  baselines: argVal("baselines"),
  bless: args.includes("--bless"),
  wrap: args.includes("--wrap"),
  // --only <file>: verify the whole program, report only the diagnostics in
  // ONE of its files (an include, by the path the author would write it). For
  // an include in a program several people edit at once: "is this red mine?"
  // answered without a scratch harness.
  only: argVal("only"),
  // --boot-budget=ms: how long rung 4 waits for the boot to settle before it
  // stops it and reports what was running (default 15 s)
  bootBudget: Number(argVal("boot-budget") ?? 15000),
  // --samples: print the sample each data source was fed at rung 4
  samples: args.includes("--samples"),
  // --no-boot: go to the browser rungs without the headless boot — for
  // declare-look, which runs the program in a browser at once and is asked
  // again and again while a program is written
  noBoot: args.includes("--no-boot"),
  // --size WxH [--touch]: the window the headless boot fills (default: a
  // laptop's). --phone: a phone held upright, touch, instead; --tablet: a tablet
  // on its side, touch; any of --phone --tablet --desktop together: each of
  // them. --read PATH.ATTR (repeatable), --outline [PATH], --semantics [PATH]:
  // answered from that boot, no browser.
  size: argVal("size"),
  touch: args.includes("--touch"),
  phone: args.includes("--phone"),
  tablet: args.includes("--tablet"),
  desktop: args.includes("--desktop"),
  reads: args.flatMap((a, i) => a === "--read" && args[i + 1] !== undefined ? [args[i + 1]] : a.startsWith("--read=") ? [a.slice(7)] : []),
  outline: optionalVal("outline"),
  semantics: optionalVal("semantics"),
};
/** A flag that may stand alone (true) or name a path (`--outline app.list`). */
function optionalVal(name) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return null;
  const v = args[i + 1];
  return v !== undefined && !v.startsWith("--") && !v.endsWith(".declare") ? v : true;
}
// An option it does not know is refused: run without it, a check would answer another question than the
// one asked (`--render=canvas` ran on the DOM, and passed).
const OPTIONS = ["json", "all", "lint", "devices", "rung", "assert", "fixtures", "url", "states", "baselines", "bless", "wrap", "only", "boot-budget",
  "samples", "no-boot", "size", "touch", "phone", "tablet", "desktop", "read", "outline", "semantics", "help"];
for (const a of args) {
  const name = /^--([^=]+)/.exec(a)?.[1];
  if (name === undefined || OPTIONS.includes(name)) continue;
  console.error(`verify: --${name} is not an option${name === "render" ? " — it runs a program on the DOM; to see one on another renderer, open its address with ?render=canvas" : ""}. The options: ${OPTIONS.map((o) => "--" + o).join(" ")}`);
  process.exit(2);
}
if (!file) {
  console.error("usage: node tools/verify.mjs <app.declare> [--json] [--rung=N] [--only <include>] [--wrap] [--boot-budget=ms] [--samples]");
  process.exit(2);
}

// ── rungs 1–3: compile ────────────────────────────────────────────────────
let source;
try {
  source = readFileSync(resolve(file), "utf8");
} catch (e) {
  console.error(`verify: cannot read ${file}: ${e.message}`);
  process.exit(2);
}

// Class-probe mode: a bare class-library file (classes, no `App` root)
// isn't a runnable program, so it can't climb the ladder on its own — the known
// gap that let library/*.declare drift unverified. `--wrap` synthesizes a
// minimal probe App instantiating each top-level `class … extends` in the file,
// so a class's own source compiles, typechecks, and boots standalone. (An
// abstract base or a child-requiring class may not boot from an empty tag —
// that's rung 4's honest report; rungs 1–3 are the real win here.)
let probeNote = null;
// Both probe decisions below read the SOURCE, so they must not read the doc
// comments: a library file's header block carries runnable examples, and an
// example is not the program. Unstripped, a `App [ … ]` example made the probe
// believe the file was already a whole program (it then parsed a class-only file
// and died at eof), and a `class Spark extends Icon` example would have had the
// probe instantiate a class that exists only inside a comment. Stripped text is
// used for these two regexes ONLY, never for compiling, so the crude strip is safe.
const bare = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const hasApp = /^\s*App\s*\[/m.test(bare);
// A file that declares classes but no App is an INCLUDE, not a program, and the
// parser's honest "expected a class name, got 'eof'" says nothing an author
// can act on. Name the two real moves instead.
if (!flags.wrap && !hasApp && /^\s*class\s+[A-Za-z_]\w*\s*(extends\b|\[)/m.test(bare)) {
  console.error(`verify: ${file} declares classes but no App — it is an include, not a program.`);
  console.error(`  verify the program that includes it (add --only ${file} to see just this file's diagnostics),`);
  console.error(`  or --wrap to probe its classes standalone in a synthesized App.`);
  process.exit(2);
}
if (flags.wrap && !hasApp) {
  // A layout strategy is an ATTRIBUTE, not a child (language §5) — probe it in
  // the `layout:` slot of a view with a couple of children to arrange. The
  // children declare no size: a layout may size what it places (a carousel's
  // pages), and a child that declared its own would then be refused.
  const decls = [...bare.matchAll(/^\s*class\s+([A-Za-z_]\w*)(?:\s+extends\s+([A-Za-z_]\w*))?\s*\[/gm)]
    .map((m) => ({ name: m[1], base: m[2] ?? "View" }));
  if (decls.length === 0) {
    console.error(`verify --wrap: no top-level class found in ${file}`);
    process.exit(2);
  }
  // An item of a choice reads what is chosen from its ChoiceControl, so it is
  // probed as one's child, as it is used.
  const item = (d) => d.name === "ChoiceItem" || d.base === "ChoiceItem";
  const probe = decls.map((d) =>
    /Layout$/.test(d.base)
      ? `    probe${d.name}: View [ width = 400, height = 200,\n        layout: ${d.name} [ ],\n        View [ fill = #888888 ],\n        View [ fill = #888888 ],\n        ],`
      : item(d) ? `    ChoiceControl [ accessibilityLabel = "Probe", ${d.name} [ choice = "a" ] ],`
      : `    ${d.name} [ ],`
  ).join("\n");
  source = `${source}\n\nApp [ width = 480, height = 320,\n${probe}\n    ]\n`;
  probeNote = `class probe: App wrapping ${decls.map((d) => d.name).join(", ")}`;
}

// originDir = the app file's own directory, so `include [ "sibling.declare" ]`
// resolves the way every other surface resolves it (declarec, the dev server,
// boot-static all pass it). Missing here until apps/weather grew an art
// include (2026-08-08) and verify alone could not find a file sitting beside
// the program.
if (flags.lint !== null && flags.lint !== "true" && flags.lint !== "false") { console.error(`declare-verify: --lint is true or false, not '${flags.lint}'`); process.exit(2); }
if (flags.devices !== null && !["all", "desktop", "mobile"].includes(flags.devices)) { console.error(`declare-verify: --devices is all, desktop or mobile, not '${flags.devices}'`); process.exit(2); }
// A compile of the same text, options and files is answered from the last one
// (internal/compile-cache.mjs): most calls follow no edit.
const compileOpts = { ...(flags.lint !== null ? { lint: flags.lint === "true" } : {}), ...(flags.devices !== null ? { devices: flags.devices } : {}) };
// --only <file>, with others' work in progress: every OTHER file of the program is taken as it
// last compiled cleanly (each clean compile records its own files' text), so a sibling someone is
// halfway through editing does not fail this file's check. Nothing recorded yet: the files as they are.
const { scratchDir: verifyScratch } = await import("./internal/scratch.mjs");
const { readFileSync: readClean, writeFileSync: writeClean, existsSync: hasClean } = await import("node:fs");
const cleanRecord = resolve(verifyScratch("verify"), "clean-" + Buffer.from(resolve(file)).toString("base64url").slice(-80) + ".json");
let asCleanNote = null, asClean = null;
if (flags.only !== null && hasClean(cleanRecord)) {
  const kept = JSON.parse(readClean(cleanRecord, "utf8"));
  const mine = resolve(dirname(resolve(file)), flags.only.replace(/^\.\//, ""));
  const isMine = (p) => p === mine || p.endsWith("/" + flags.only.replace(/^\.\//, ""));
  const others = Object.keys(kept).filter((p) => !isMine(p));
  const differs = others.filter((p) => { try { return readClean(p, "utf8") !== kept[p]; } catch { return true; } });
  if (differs.length > 0) {
    const { nodeIncludeHost } = await import("../compiler/dist/include-node.js");
    const inner = nodeIncludeHost(resolve(dirname(new URL(import.meta.url).pathname), "../library"));
    const swap = (r) => (r !== null && !isMine(r.canonical) && Object.hasOwn(kept, r.canonical) ? { ...r, source: kept[r.canonical] } : r);
    const host = { ...inner, resolve: async (dir, path) => swap(await inner.resolve(dir, path)) };
    const main = !isMine(resolve(file)) && Object.hasOwn(kept, resolve(file)) ? kept[resolve(file)] : source;
    asClean = { host, main };
    asCleanNote = `${differs.length} other file(s) taken as they last compiled cleanly: ${differs.map((p) => p.split("/").pop()).join(", ")}`;
  }
}
const cacheKey = compileKey(resolve(file), source, compileOpts);
const hit = asClean !== null ? null : await timing.time("compile (R1–R3): the last compile, if its files are unchanged", () => cachedCompile(cacheKey, { isUpToDate, diskProbe }));
const out = hit !== null ? hit.out
  : await timing.time("compile (R1–R3)", () => compileTracked(asClean?.main ?? source, { originDir: dirname(resolve(file)), mainId: resolve(file), ...compileOpts, ...(asClean !== null ? { host: asClean.host } : {}) }));
// what is stored is the compile as it came, before --only narrows what is shown
const asCompiled = { ...out, diagnostics: out.diagnostics };
if (hit === null && asClean === null) storeCompile(cacheKey, asCompiled);
// a clean compile of the files as they are: record the program's own files (not the library's)
if (asClean === null && !out.diagnostics.some((d) => d.severity === "error")) {
  const libRoot = resolve(dirname(new URL(import.meta.url).pathname), "../library") + "/";
  const own = (out.closure?.entries ?? out.closure ?? []).map((e) => e.id ?? e).filter((p) => typeof p === "string" && p.startsWith("/") && !p.startsWith(libRoot) && p.endsWith(".declare"));
  const rec = {};
  for (const p of own) { try { rec[p] = readClean(p, "utf8"); } catch { /* gone since */ } }
  if (Object.keys(rec).length > 0) writeClean(cleanRecord, JSON.stringify(rec));
}
// --only: keep the diagnostics positioned in the named file. Matched by path
// suffix so `--only rooms/pulse.declare` and `--only pulse.declare` both work;
// the main file itself is `--only <the program file>`. The others are counted,
// not hidden silently — a red run elsewhere still blocks the ladder.
let onlyNote = null;
const allDiagnostics = out.diagnostics;
if (flags.only !== null) {
  const want = flags.only.replace(/^\.\//, "");
  const mainName = resolve(file);
  const inFile = (d) => {
    const f = d.pos?.file;
    if (f === undefined) return mainName.endsWith("/" + want) || mainName === resolve(want);
    return f === want || f.endsWith("/" + want) || resolve(dirname(resolve(file)), f) === resolve(want);
  };
  const hiddenErrs = out.diagnostics.filter((d) => !inFile(d) && d.severity === "error").length;
  const hiddenWarns = out.diagnostics.filter((d) => !inFile(d) && d.severity !== "error").length;
  out.diagnostics = out.diagnostics.filter(inFile);
  onlyNote = `--only ${flags.only}: ${out.diagnostics.length} diagnostic(s) in this file`
    + (asCleanNote !== null ? `; ${asCleanNote}` : "")
    + (hiddenErrs > 0 ? `, ${hiddenErrs} error(s) elsewhere in the program (not shown — they still fail the rung)` : "")
    + (hiddenWarns > 0 ? `, ${hiddenWarns} warning(s) elsewhere (not shown)` : "");
}
const failing = out.diagnostics.filter((d) => d.severity === "error");
const warnings = out.diagnostics.filter((d) => d.severity === "warning");
// Hints are the third tier: the program is correct and the compiler knows a
// shorter way to say it. Shown, never counted against the climb.
const hints = out.diagnostics.filter((d) => d.severity === "hint");
// The rung fails on EVERY error the compile found, shown or not: --only narrows
// what is printed, never what is true (a program with a red sibling room
// cannot boot, and saying R2 ✓ would be a lie the next rung exposes).
const failingAll = allDiagnostics.filter((d) => d.severity === "error");
let failedRung = failingAll.length ? Math.min(...failingAll.map((d) => rungOf(d.phase))) : null;

// The browser rungs boot the PROGRAM form — the parsed, checked, deps-applied
// program every host boots from (host-client's bootHost takes `program`, not a
// source string). Built once, on demand, from the compile the rungs above read;
// rung 4 boots the same program headlessly. Instantiating leaves it untouched.
let builtProgram = null;
async function compiledProgram() {
  if (builtProgram === null && hit?.program != null) builtProgram = hit.program;
  if (builtProgram === null) {
    const r = await timing.time("program: built from the compile", () => programFromCompiled(out, { stripPos: false }));
    if (r.program == null) throw new Error("program build failed: " + (r.report ?? "no report"));
    builtProgram = r.program;
    storeCompile(cacheKey, asCompiled, builtProgram);
  }
  return builtProgram;
}

// ── rung 4: headless boot ─────────────────────────────────────────────────
// The program built and settled in Node, with synthetic text metrics, in a
// worker under a time budget (internal/verify-boot.mjs): a boot that does not
// settle is stopped and reported with what it was running. Typography-sensitive
// assertions are out of scope at Node rung 4 BY DESIGN (verify-and-evals.md §2.8).
const boot = { ran: false, ok: false, nodes: 0, ms: 0, errors: [], notes: [], samples: [] };
// THE WINDOWS ASKED FOR. With no --size, the boot fills a laptop window; --phone
// a phone held upright (touch) instead, --tablet a tablet on its side (touch),
// and any of --phone --tablet --desktop together, each of them. A phone or a
// tablet is checked when the program is for one — nothing here assumes it is.
// (Touch sizing can make a control's label longer than its box: a label cut
// short at a tablet's width is seen only by a boot at that width.)
const sized = (() => {
  const m = /^(\d+)x(\d+)$/.exec(flags.size ?? "");
  return m !== null ? [{ size: [Number(m[1]), Number(m[2])], touch: flags.touch, tag: "" }] : null;
})();
const queries = flags.reads.length > 0 || flags.outline !== null || flags.semantics !== null
  ? { reads: flags.reads, outline: flags.outline, semantics: flags.semantics } : null;
boot.layout = []; boot.unbuilt = []; boot.neverBuilt = []; boot.answers = []; boot.where = null;
// WHERE RUNG 4 BOOTS: in Chrome when there is one — the Chrome kept running
// between checks (tools/internal/chrome.mjs), so a boot there costs about what
// one headless did, with real text where headless measures by a stand-in. With
// no Chrome, or DECLARE_HEADLESS_BOOT=1, it boots headless in Node.
const inChrome = await (async () => {
  if (process.env.DECLARE_HEADLESS_BOOT === "1") return false;
  try { (await import("./internal/chrome.mjs")).findChrome(); return true; } catch { return false; }
})();
if (failedRung === null && flags.rung >= 4 && !flags.noBoot) {
  boot.ran = true;
  boot.where = inChrome ? "chrome" : "headless";
  try {
    const program = await compiledProgram();
    const desk = { size: [1280, 800], touch: false, tag: "" }, phone = { size: [390, 844], touch: true, tag: "" }, tablet = { size: [1180, 820], touch: true, tag: "" };
    // (each named device in turn, the laptop first; alone, a device's findings carry no tag)
    const asked = [flags.desktop ? desk : null, flags.tablet ? { ...tablet, tag: "tablet 1180×820: " } : null, flags.phone ? { ...phone, tag: "phone 390×844: " } : null].filter((w) => w !== null);
    const windows = sized ?? (asked.length === 0 ? [desk] : asked.length === 1 ? [{ ...asked[0], tag: "" }] : asked);
    const own = (program.classes ?? []).filter((c) => !String(c.pos?.file ?? "").startsWith("library/")).map((c) => c.name);
    let results;
    if (inChrome) {
      const { runBootInBrowser } = await import("./internal/verify-behave.mjs");
      const { dirname: dirOf, resolve: resolvePath } = await import("node:path");
      results = await timing.time("R4 boot, in all", () => runBootInBrowser({ compiled: { program }, appDir: dirOf(resolvePath(file)), windows, queries, classes: own, budgetMs: flags.bootBudget }));
    } else {
      const { bootInWorker } = await import("./internal/verify-boot.mjs");
      results = [];
      for (const [i, w] of windows.entries()) results.push(await bootInWorker(program, { budgetMs: flags.bootBudget, size: w.size, touch: w.touch, queries: i === 0 ? queries : null }));
    }
    let first = true;
    for (const [i, r] of results.entries()) {
      const w = windows[i];
      if (first) Object.assign(boot, { ...r, layout: [] });
      else {
        boot.ok = boot.ok && r.ok;
        for (const e of r.errors) if (!boot.errors.includes(e)) boot.errors.push(w.tag + e);
        // the same finding at the other size, with other numbers, is one finding
        const gist = (n) => n.replace(/\([^)]*\)/g, "");
        for (const n of r.notes) if (!boot.notes.some((m) => gist(m) === gist(n))) boot.notes.push(w.tag + n);
        boot.unbuilt = boot.unbuilt.filter((c) => r.unbuilt.includes(c));
        boot.neverBuilt = (boot.neverBuilt ?? boot.unbuilt).filter((c) => (r.neverBuilt ?? r.unbuilt).includes(c));
      }
      for (const l of r.layout ?? []) boot.layout.push(w.tag + l);
      boot.flagged = [...(boot.flagged ?? []), ...(r.flagged ?? [])];
      first = false;
    }
    if (!boot.ok) failedRung = 4;
  } catch (e) {
    boot.errors.push(`boot: ${e?.message ?? e}`);
    failedRung = 4;
  }
}


// The program's own classes (not the library's): which of them a check saw built.
const ownClasses = async () => ((await compiledProgram()).classes ?? []).filter((c) => !String(c.pos?.file ?? "").startsWith("library/")).map((c) => c.name);
// Rung 4's layout questions asked where rungs 5 and 6 drove the program: each
// finding once, where it was first seen; and the classes no check saw built.
const driven = { checks: [], flagged: [] };

// ── rung 5: behavior (drive + assert, real browser) ──────────────────────
const behave = { ran: false, ok: false, failures: [], log: [], writes: [], serviceNote: null, asserted: 0 };
if (failedRung === null && flags.rung >= 5 && flags.assert !== null) {
  behave.ran = true;
  const { runBehavior } = await import("./internal/verify-behave.mjs");
  const { dirname: dirOf, resolve: resolvePath } = await import("node:path");
  try {
    const r = await timing.time("R5 behavior, in all", async () => runBehavior({
      compiled: { program: await compiledProgram() },
      appDir: dirOf(resolvePath(file)),
      assertPath: flags.assert,
      fixturesDir: flags.fixtures,
      budgetMs: flags.bootBudget,
      url: flags.url ?? null,
      classes: await ownClasses(),
      skip: [...boot.flagged ?? [], ...driven.checks.flatMap((c) => c.flagged ?? [])],
    }));
    driven.checks.push(...(r.checks ?? []));
    behave.ok = r.ok;
    behave.failures = r.failures;
    behave.log = r.log;
    behave.asserted = r.asserted ?? 0;
    behave.warned = r.warned ?? [];
    behave.opened = r.opened ?? [];
    behave.waited = r.waited ?? [];
    behave.writes = r.writes ?? [];
    behave.refused = r.refused ?? [];
    behave.intercepted = r.intercepted ?? [];
    // A LIVE SERVICE REMEMBERS. What earlier runs wrote to a service is still
    // there for this one: a script that bought seats meets them sold the next
    // time. Each run's writes are kept by service and time (in the system's temp
    // folder); a run that fails after talking to a service earlier runs wrote to
    // is told so, since its failure may be the service's state, not the program.
    // Earlier runs of THIS program only: the record is the machine's, and another
    // program's writes to the same port (another project, a service since
    // restarted) are no news about this one (Cadence run 23 was told of writes
    // it never made).
    try {
      const { scratchDir } = await import("./internal/scratch.mjs");
      const { readFileSync: rd, writeFileSync: wr, mkdirSync: mk } = await import("node:fs");
      const { join: jn, resolve: rs } = await import("node:path");
      const program = rs(file);
      const dir = scratchDir("verify"), rec = jn(dir, "writes.json");
      let past = [];
      try { past = JSON.parse(rd(rec, "utf8")); } catch { /* none yet */ }
      const now = Date.now(), hour = 3600_000;
      past = past.filter((w) => now - w.at < hour);
      if (!r.ok) {
        const before = past.filter((w) => (r.talked ?? []).includes(w.origin) && w.program === program);
        if (before.length > 0) {
          const n = before.reduce((a, w) => a + w.count, 0), last = Math.max(...before.map((w) => w.at));
          const mins = Math.max(1, Math.round((now - last) / 60_000));
          behave.serviceNote = `this run failed after talking to ${[...new Set(before.map((w) => w.origin))].join(", ")}, which earlier runs of this program wrote to (${n} write${n === 1 ? "" : "s"} in the last hour, the last ${mins} min ago): what they made is still there, so the failure may be the service's state rather than the program — write the script to take what is available now (a free seat, not a fixed one), reset the service if it has a way, or answer from files with --fixtures <dir>`;
        }
      }
      const mine = (r.wrote ?? []).map((origin) => ({ origin, program, count: (r.writes ?? []).length, at: now }));
      if (mine.length > 0) { mk(dir, { recursive: true }); wr(rec, JSON.stringify([...past, ...mine])); }
    } catch { /* the record is a courtesy: never the run's failure */ }
    if (!r.ok) failedRung = 5;
  } catch (e) {
    behave.failures.push(e?.constructor?.name === "VerifyAssertion" ? e.message : `behavior harness: ${e?.message ?? e}`);
    failedRung = 5;
  }
}

// ── rung 6: named visual states vs blessed baselines ─────────────────────
const visual = { ran: false, ok: false, failures: [], results: [] };
if (failedRung === null && flags.rung >= 6 && flags.states !== null) {
  visual.ran = true;
  const { runStates } = await import("./internal/verify-behave.mjs");
  const { dirname: dirOf, resolve: resolvePath, join: joinPath } = await import("node:path");
  try {
    const r = await runStates({
      compiled: { program: await compiledProgram() },
      appDir: dirOf(resolvePath(file)),
      statesPath: flags.states,
      // The default sits beside the STATES file, not the app program: the
      // tests/ convention (operational/verify.md) keeps states.mjs and
      // baselines/ together wherever that folder lives.
      baselinesDir: flags.baselines ?? joinPath(dirOf(resolvePath(flags.states)), "baselines"),
      bless: flags.bless,
      fixturesDir: flags.fixtures,
      budgetMs: flags.bootBudget,
      classes: await ownClasses(),
      skip: [...boot.flagged ?? [], ...driven.checks.flatMap((c) => c.flagged ?? [])],
    });
    driven.checks.push(...(r.checks ?? []));
    visual.ok = r.ok;
    visual.failures = r.failures;
    visual.results = r.results;
    if (!r.ok) failedRung = 6;
  } catch (e) {
    visual.failures.push(e?.constructor?.name === "VerifyAssertion" ? e.message : `visual harness: ${e?.message ?? e}`);
    failedRung = 6;
  }
}

// what the driven checks found that the boot did not: each finding once, where
// first seen; and the program's classes built nowhere — at boot or in any
// state the scripts reached — so never checked
const untagged = (l) => l.replace(/^[a-z]+ \d+×\d+: /, "");
const known = new Set(boot.layout.map(untagged));
const drivenLayout = [];
for (const c of driven.checks) for (const l of c.layout ?? []) {
  if (known.has(untagged(l))) continue;
  known.add(untagged(l));
  drivenLayout.push(`${c.where}: ${l}`);
}
const knownNotes = new Set(boot.notes.map(untagged));
const drivenNotes = [];
for (const c of driven.checks) for (const n of c.notes ?? []) {
  if (knownNotes.has(untagged(n))) continue;
  knownNotes.add(untagged(n));
  drivenNotes.push(`${c.where}: ${n}`);
}
const stillUnbuilt = driven.checks.length === 0 ? boot.unbuilt
  : boot.unbuilt.filter((cls) => driven.checks.every((c) => (c.unbuilt ?? []).includes(cls)));
// of those, the ones the runtime never constructed — at boot or anywhere a
// script went, standing at a check or not — and the ones it built that no check
// happened to find standing
const neverBuilt = stillUnbuilt.filter((cls) => (boot.neverBuilt ?? boot.unbuilt).includes(cls)
  && driven.checks.every((c) => (c.neverBuilt ?? c.unbuilt ?? []).includes(cls)));
const builtUnchecked = stillUnbuilt.filter((cls) => !neverBuilt.includes(cls));
const layoutCount = boot.layout.length + drivenLayout.length;

const effectiveBuilt = flags.states !== null ? 6 : flags.assert !== null ? 5 : 4;
const topRequested = Math.min(flags.rung, effectiveBuilt);
const climbed = failedRung ? failedRung - 1 : topRequested;

// ── report ────────────────────────────────────────────────────────────────
// Diagnostics print their producer-rendered form (`d.rendered`) — one
// renderer, every consumer shows the same bytes.
const show = (d) => d.rendered ?? `${d.message} [${d.code}]`;

if (flags.json) {
  console.log(JSON.stringify({
    file,
    ok: failedRung === null,
    rungClimbed: climbed,
    rungFailed: failedRung,
    builtThrough: BUILT_THROUGH,
    probe: probeNote,
    only: onlyNote,
    stats: { constraints: out.deps?.length ?? 0, bootNodes: boot.nodes, bootMs: boot.ms },
    boot: boot.ran ? { ok: boot.ok, errors: boot.errors, notes: boot.notes, layout: boot.layout, unbuilt: stillUnbuilt, neverBuilt, answers: boot.answers, samples: boot.samples ?? [] } : null,
    driven: driven.checks.length > 0 ? { checks: driven.checks.length, layout: drivenLayout, notes: drivenNotes } : null,
    behavior: behave.ran ? { ok: behave.ok, failures: behave.failures, steps: behave.log } : null,
    visual: visual.ran ? { ok: visual.ok, failures: visual.failures, results: visual.results } : null,
    diagnostics: out.diagnostics,
  }, null, 2));
} else {
  // layout findings never fail a rung (a judgement, not an error), so the rung
  // that found them says how many — a ✓ above them read as "nothing to see"
  const findings = (n) => n === 0 ? "" : ` — ${n} layout finding${n === 1 ? "" : "s"} below`;
  for (const r of RUNGS) {
    if (r.n > flags.rung) break;
    const optionalIdle = (r.n === 5 && !behave.ran) || (r.n === 6 && !visual.ran);
    const mark =
      failedRung != null && r.n === failedRung ? "✗" :
      failedRung != null && r.n > failedRung ? "·" :
      optionalIdle || r.n > effectiveBuilt ? "·" : "✓";
    const note =
      optionalIdle || r.n > effectiveBuilt ? ` — ${r.what}` :
      r.n === 4 && boot.ran && boot.ok ? ` (${boot.nodes} nodes, in ${boot.where === "chrome" ? "Chrome, real text" : "Node, stand-in text"}${sized ? "" : ", " + ([flags.desktop ? "a laptop" : "", flags.tablet ? "a tablet" : "", flags.phone ? "a phone" : ""].filter((x) => x !== "").join(", ").replace(/, ([^,]*)$/, " and $1") || "a laptop") + (!flags.desktop && (flags.phone || flags.tablet) ? ", touch" : "")})${findings(boot.layout.length)}` :
      r.n === 5 && behave.ran && behave.ok ? ` (${stepsSaid(behave.log)}${behave.asserted === 0 ? "; it asserted nothing, so the pass says only that nothing threw and what the layout checks found — end a flow with an expect of what it should have done" : `, ${behave.asserted} assertion${behave.asserted === 1 ? "" : "s"}`})` :
      r.n === 6 && visual.ran && visual.ok ? ` (${visual.results.length} states${flags.bless ? ", blessed" : ""})` : "";
    console.log(`  R${r.n} ${mark} ${r.name}${note}`);
    if (failedRung != null && r.n === failedRung) {
      if (r.n === 4) for (const m of boot.errors) console.log(`       ${m}`);
      else if (r.n === 5) for (const m of behave.failures) console.log(`       ${m}`);
      else if (r.n === 6) for (const m of visual.failures) console.log(`       ${m}`);
      else for (const d of failing.filter((d) => rungOf(d.phase) === r.n)) console.log(`       ${show(d)}`);
    }
  }
  if (probeNote) console.log(`  note ${probeNote}`);
  if (onlyNote) console.log(`  note ${onlyNote}`);
  // Warnings and hints by kind — bugs, then accessibility, devices, lint — and
  // one line per code: the first in full, the rest counted (--all lists them).
  // A program that prints thirty of one kind teaches its reader to stop
  // reading; the one that mattered is then missed.
  const KINDS = ["bugs", "accessibility", "devices", "lint"];
  const kindOf = (d) => d.category ?? "bugs";
  const byCode = new Map();
  for (const d of [...warnings, ...hints].sort((a, b) => KINDS.indexOf(kindOf(a)) - KINDS.indexOf(kindOf(b)))) {
    const k = `${d.severity} ${d.code}`;
    if (!byCode.has(k)) byCode.set(k, []);
    byCode.get(k).push(d);
  }
  for (const ds of byCode.values()) {
    const tag = ds[0].severity === "hint" ? "hint" : "warn";
    if (flags.all || ds.length === 1) for (const d of ds) console.log(`  ${tag} ${kindOf(d)}: ${show(d)}`);
    else {
      // the rest named by place, so one pass can fix them all: a count alone sent
      // an agent back to verify once per site (Cadence run 23)
      const at = (d) => d.pos == null ? null : `${d.pos.file != null && d.pos.file !== ds[0].pos?.file ? d.pos.file + ":" : ""}${d.pos.line}`;
      const rest = [...new Set(ds.slice(1).map(at).filter((x) => x !== null))];
      const where = rest.length === 0 ? "" : `; the others at line${rest.length === 1 ? "" : "s"} ${rest.slice(0, 8).join(", ")}${rest.length > 8 ? `, and ${rest.length - 8} more` : ""}`;
      console.log(`  ${tag} ${kindOf(ds[0])}, ${ds.length} like this (--all lists them${where}): ${show(ds[0])}`);
    }
  }
  if (out.quieted?.length) console.log(`  note ${out.quieted.map((q) => `${q.count} finding${q.count === 1 ? "" : "s"} quieted by ${q.by}`).join(", ")} (the program's defaultFlags, or this run's --lint/--devices)`);
  for (const n of boot.notes) console.log(`  note ${n}`);
  if (behave.serviceNote) console.log(`  note ${behave.serviceNote}`);
  for (const w of behave.warned ?? []) console.log(`  note the runtime said: ${w}`);
  for (const w of behave.opened ?? []) console.log(`  note: ${w}`);
  for (const q of behave.refused ?? []) console.log(`  note the program's request ${q} — what it fetched there is missing from this run (a relative path is read beside the program; a service must be running)`);
  for (const w of behave.waited ?? []) console.log(`  note a settle waited its whole time for ${w}, which never came back — a request open for good (a stream by fetch, a long poll) holds every settle that long`);
  if ((behave.intercepted ?? []).length > 0) {
    const shown = [...new Set(behave.intercepted)];
    console.log(`  note the script intercepted ${behave.intercepted.length} write${behave.intercepted.length === 1 ? "" : "s"} in the page (${shown.slice(0, 4).join(", ")}${shown.length > 4 ? ", …" : ""}) — none reached the service`);
  }
  if (behave.writes.length > 0) {
    const shown = [...new Set(behave.writes)];
    console.log(`  note the script sent ${behave.writes.length} write${behave.writes.length === 1 ? "" : "s"} to the live service (${shown.slice(0, 4).join(", ")}${shown.length > 4 ? ", …" : ""}) — what they made stays there; --fixtures <dir> answers requests from files instead, so a run leaves nothing behind (verify.md)`);
  }
  for (const n of drivenNotes) console.log(`  note ${n}`);
  for (const l of boot.layout) console.log(`  layout ${l}`);
  for (const l of drivenLayout) console.log(`  layout ${l}`);
  const listed = (ns) => `${ns.slice(0, 12).join(", ")}${ns.length > 12 ? ", …" : ""}`;
  if (driven.checks.length > 0) {
    if (neverBuilt.length > 0) console.log(`  note never built — at boot or in any state the scripts reached (${driven.checks.length} checked) — so never checked for layout: ${listed(neverBuilt)}`);
    if (builtUnchecked.length > 0) console.log(`  note built, but never checked for layout — none was standing at boot or at any place the scripts came to rest (${driven.checks.length} checked): ${listed(builtUnchecked)}; a settleData or settleMotion while one is on screen has it checked there`);
  } else if (stillUnbuilt.length > 0) console.log(`  note not built at boot, so not checked here: ${listed(stillUnbuilt)} — they appear once data arrives or the state changes; an assert script (R5) or a states script (R6) that reaches them has them checked there`);
  for (const a of boot.answers) console.log(a);
  if (flags.samples) for (const s of boot.samples ?? []) console.log(`  sample ${s.source}: ${JSON.stringify(s.value)}`);
  if (failedRung === null) {
    // wired = rows with a non-empty dep set; an empty row is a constraint on
    // the runtime-tracking path (a residue, or the alias/closure DYNAMIC class)
    const wired = out.deps ? out.deps.filter((d) => d.length > 0).length : 0;
    console.log(`  verify: ${file} — clean through R${climbed}` +
      (out.deps?.length ? ` (${wired} of ${out.deps.length} constraints statically wired${wired < out.deps.length ? "; the rest find their reads as they run — nothing to do" : ""})` : "") +
      (layoutCount > 0 ? `, with ${layoutCount} layout finding${layoutCount === 1 ? "" : "s"} to look at (the layout lines)` : ""));
    // WHAT R4 CANNOT SEE. Rungs 1–4 run in a synthetic Node backend, so a clean
    // climb is proof the program is well-formed — not that the browser bundle
    // agrees. A field report (2026-09-04) lost more time to this than to every
    // other finding combined: a clean R4, then `Track is not defined` in a real
    // browser. verify.md said so; the verdict line did not, and the verdict is
    // what an author reads. Named here, once, where the good news is delivered.
    if (climbed === 4 && boot.where === "headless") {
      console.log(`  note R4 booted in Node (no Chrome found, or DECLARE_HEADLESS_BOOT=1): the layout is the`);
      console.log(`       runtime's own, but text is measured by a stand-in, so the checks that rest on`);
      console.log(`       text did not run, and nothing was painted.`);
    } else if (climbed === 4) {
      console.log(`  note R4 booted the program as it starts; a screen it reaches only after a press or`);
      console.log(`       data is checked by driving it there: --assert <script.mjs> (R5) asks the same layout`);
      console.log(`       questions wherever the script settles, and --states <states.mjs> (R6) in each state.`);
    }
  } else {
    // the verdict names the first cause, so a view of the output cut to this line
    // (grep, tail) still says what failed and where
    let first = "";
    if (failedRung <= 3) {
      const d = failingAll.find((d) => rungOf(d.phase) === failedRung);
      const m = d ? / \[(DECLARE\d+)\](?: \(([^)]*)\))?\s*$/.exec(show(d)) : null;
      if (m) first = `: ${m[1]}${m[2] ? ` at ${m[2]}` : ""}`;
    } else {
      const m = (failedRung === 4 ? boot.errors : failedRung === 5 ? behave.failures : visual.failures)[0];
      if (m) first = `: ${String(m).replace(/\s+/g, " ").slice(0, 100)}${String(m).length > 100 ? "…" : ""}`;
    }
    console.log(`  verify: ${file} — FAILED at R${failedRung}${first}`);
  }
}
process.exit(failedRung === null ? 0 : 1);
