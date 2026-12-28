// dep-extract — validates the static dependency extractor (docs/system-design/constraints.md,
// Model Y). Three ways: (A) unit — hand-verified read-paths + residue rejection on
// crafted constraints; (B) corpus — 0 residue errors across every real app; (C)
// the gold standard — cross-check the extractor's read-paths against the RUNTIME
// tracker's actually-discovered deps, proving prewiring(extracted) ⊇ track(whole).
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { compile } from "../compiler/dist/compile-node.js";
import { parseProgram } from "../runtime/dist/parser.js";
import { extractProgram, annotateProgram } from "../compiler/dist/dep-extract.js";
import { instantiate, settle } from "../runtime/dist/index.js";
import { Constraint } from "../runtime/dist/reactive.js";
import { ruleReads } from "../runtime/dist/inspect.js";

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
// Every test here is async. The old helper called `fn()` without awaiting it, so a
// test was counted as PASSED the moment it started, the summary printed before any
// of them finished, and a failing assertion surfaced only as an unhandled rejection
// after "N passed, 0 failed". Tests now run one after another on a chain and are
// counted when they actually settle; section headers ride the same chain.
let chain = Promise.resolve();
function test(name, fn) {
  chain = chain.then(async () => {
    try { await fn(); pass++; console.log("  ok —", name); }
    catch (e) { fail++; console.log("  FAIL —", name, "\n     ", e.message); }
  });
}
function section(title) { chain = chain.then(() => console.log(title)); }

// compile a source to its RESOLVED program, then extract. Returns the constraint list.
async function extract(src, originDir = undefined) {
  const r = await compile(src, originDir === undefined ? {} : { originDir });
  if (!r.source) throw new Error("compile failed: " + r.errors.map((e) => e.message).join("; "));
  return extractProgram(parseProgram(r.source));
}
const find = (list, attr, name = undefined) => list.find((c) => c.attr === attr && (name === undefined || c.name === name));
const readsOf = (list, attr, name) => (find(list, attr, name)?.reads ?? []).sort();
const errsOf = (list, attr, name) => (find(list, attr, name)?.errors ?? []);

section("dep-extract\n─ A. unit: extraction + residue ─");

test("direct reads — union of the slots the expression names", async () => {
  const r = await extract(`App [ n: number = 3, m: number = 4, v: View [ width = { app.n * 20 + app.m } ] ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.m", "this.$root.n"]);
});

test("phase-4 half-close: a method's parameter reads wire through the call site (found 2026-07-27)", async () => {
  // `vOf(n){ return n.v }` in `{ app.vOf(app) + app.w }` used to wire only
  // `w` — the constraint went permanently stale on `v`. Params are roots now.
  const r = await extract(`App [ w: number = 2,
    src: View [ width = 40, height = 10 ],
    vOf(n: View): number { return n.width },
    box: View [ width = { app.vOf(app.src) + app.w } ] ]`);
  // the argument node itself rides along (reference read — harmless
  // over-approximation); the CELL that used to go stale is the point:
  assert.deepEqual(readsOf(r, "width", "box"), ["this.$root.src", "this.$root.src.width", "this.$root.w"]);
  assert.deepEqual(errsOf(r, "width", "box"), [], "and nothing refuses");
});

test("phase-4 half-close: an UNNAMEABLE argument degrades to the old silence, never a refusal", async () => {
  const r = await extract(`App [ total: number = 0,
    vOf(n: object): number { return (n as { width: number }).width },
    box: View [ width = 10, height = 10 ],
    sum: View [ width = { app.vOf({ width: app.box.width * 2 }) + app.total } ] ]`);
  // the filter result is unnameable — its read is dropped (pre-close behavior),
  // the nameable read still wires, and the app compiles
  assert.deepEqual(errsOf(r, "width", "sum"), []);
  assert.ok(readsOf(r, "width", "sum").includes("this.$root.total"));
});

test("ternary takes the union of ALL branches (over-subscription, by design)", async () => {
  const r = await extract(`App [ a: boolean = true, b: number = 1, c: number = 2, v: View [ width = { app.a ? app.b : app.c } ] ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.a", "this.$root.b", "this.$root.c"]);
});

test("record projection off an attribute — the read-path resolves to the slot cell", async () => {
  const r = await extract(`schema Palette [ pageBg: number ]
App [ pal: Palette = { { pageBg: 0xFFFFFF } }, v: View [ fill = { app.pal.pageBg } ] ]`);
  // reading a field off a record slot resolves to the SLOT cell — the `.pageBg`
  // projection is a plain (untracked) property access, so the tracked read-path
  // is the `pal` slot itself (verified against the tracker in the cross-check).
  assert.deepEqual(readsOf(r, "fill"), ["this.$root.pal"]);
});

test("interprocedural — reads through a method call into its body", async () => {
  const r = await extract(`App [ n: number = 3, m: number = 4,
      v: View [ width = { app.sum() } ],
      sum() { return this.n + this.m } ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.m", "this.$root.n"]);
});

test("interprocedural — transitive across a call chain", async () => {
  const r = await extract(`App [ n: number = 3,
      v: View [ width = { app.a() } ],
      a() { return this.b() + 1 },
      b() { return this.n * 2 } ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.n"]);
});

test("callback closure — reactive reads inside are found; the loop var is not", async () => {
  const r = await extract(`App [ n: number = 2, rows: number = 5,
      v: View [ width = { app.list().filter(x => x.k > app.n).length } ],
      list() { return [] } ]`);
  const reads = readsOf(r, "width");
  assert.ok(reads.includes("this.$root.n"), "app.n from the closure is a dep: " + reads);
});

test("datapath read is a dependency", async () => {
  const r = await extract(`App [ rec: Dataset { { "title": "hi" } },
      card: View [ datapath = { app.rec.value }, t: Text [ text = { :title } ] ] ]`);
  assert.deepEqual(readsOf(r, "text"), [":title"]);
});

test("recursion terminates (cycle guard) and still extracts", async () => {
  const r = await extract(`App [ n: number = 1,
      v: View [ width = { app.a() } ],
      a() { return this.b() },
      b() { return this.a() + this.n } ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.n"]);
});

// ── residue: the dynamic-target forms + opaque calls are BLOCKING compile errors
// (constraints.md §3 — never a silent runtime-tracking fallback). compile() folds
// dep extraction in and rejects a residue with a DECLARE7001 that NAMES the fix
// (diagnostics.md §4). A legitimate language-method call is analyzable via its
// effect signature (effects.ts), so it compiles — asserted last. ──
async function residueErrors(src) {
  const r = await compile(src, {});
  assert.ok(!r.source, "expected residue to BLOCK compilation, but it compiled");
  return r.errors;
}

test("residue — computed attribute this[<expr>] blocks", async () => {
  const e = await residueErrors(`App [ k: string = "x", v: View [ width = { app[app.k] } ] ]`);
  assert.ok(e.some((x) => /computed attribute/.test(x.message)), JSON.stringify(e.map((x) => x.message)));
  assert.ok(e.some((x) => x.code === "DECLARE7001"), "carries the constraint-residue code");
});

test("residue — dynamic datapath read([<expr>]) blocks", async () => {
  const e = await residueErrors(`App [ k: string = "a", d: Dataset { { "a": 1 } },
      v: View [ width = { app.d.read([app.k]) } ] ]`);
  assert.ok(e.some((x) => /dynamic datapath/.test(x.message)), JSON.stringify(e.map((x) => x.message)));
});

test("residue — aggregation over a reactive node collection blocks", async () => {
  const e = await residueErrors(`App [ v: View [ width = { app.children.map(c => c.width).length } ] ]`);
  assert.ok(e.some((x) => /node collection/.test(x.message)), JSON.stringify(e.map((x) => x.message)));
});

test("residue — opaque call target blocks (not assumed pure)", async () => {
  // The typecheck phase answers first, as a member miss — the same defect,
  // with the more precise message:
  const src = `App [ v: View [ width = { app.mysteryLib() } ] ]`;
  const d = await compile(src);
  assert.ok(!d.source && d.errors.some((x) => /'mysteryLib' is not a member/.test(x.message)), d.report);
});

test("a conditional theme provision wires to its condition and the instances it names (no residue)", async () => {
  // A `{ }` theme provision switched by a boolean between two theme instances the
  // App holds: the constraint COMPILES and its deps — the condition and the two
  // members — are statically WIRED (not tracked, not residue).
  const src = `App [ night: boolean = true,
    theme = { night ? dark : day }, day: SanFrancisco [ ], dark: SanFrancisco [ appearance = "dark" ],
    v: View [ ] ]`;
  const r = await compile(src, {});
  assert.ok(r.source, "should compile: " + r.errors.map((e) => e.message).join("; "));
  const list = extractProgram(parseProgram(r.source));
  assert.deepEqual(readsOf(list, "theme"), ["this.dark", "this.day", "this.night"]);
  assert.deepEqual(errsOf(list, "theme"), []);
});

test("aggregation over DATA is fine (not node) — no error", async () => {
  const r = await extract(`App [ rec: Dataset { { "rows": [1,2] } },
      card: View [ datapath = { app.rec.value }, w: View [ width = { :rows.length } ] ] ]`);
  assert.equal(errsOf(r, "width").length, 0, "data aggregation should be analyzable");
});

// ── A2. `script { }` calls are OPAQUE (the 2026-08-24 ruling) ──
//
// Reactivity lives only in Declare syntax; script is wholly outside the
// reactive system. A script call from a constraint depends on the Declare
// VALUES the call site passes — the argument expressions' own reads — and the
// compiler never reads the function's body (which is what lets a script block
// hold arbitrary TypeScript: state, imports, libraries). The one refusal the
// contract needs: an argument that IS a node — its reference never changes, so
// fields the function reads off it would go permanently stale. Pass values,
// not nodes; a helper that wants analyzed parameter reads is a METHOD.
section("\n─ A2. script { } calls are opaque: values in, value out ─");

/** Compile expecting REFUSAL; returns the error messages. */
async function refusedBy(src) {
  const r = await compile(src, {});
  assert.ok(!r.source, "expected the compile to refuse");
  return r.errors.map((e) => e.message);
}

/** Compile, annotate, instantiate — then move a slot and report whether the
 *  constraint actually re-ran. The extractor can only be trusted about a
 *  dependency if the running program agrees. */
async function rerendersOn(src, mutate, read) {
  const r = await compile(src, {});
  assert.ok(r.source, "should compile: " + r.errors.map((e) => e.message).join("; "));
  const prog = parseProgram(r.source);
  annotateProgram(prog);
  const app = instantiate(prog, true);
  settle();
  const before = read(app);
  mutate(app);
  settle();
  return { before, after: read(app) };
}

test("refused — a script call passed a NODE (the silent-staleness shape)", async () => {
  // `vOf(app)` reads app.v INSIDE the body, invisibly. Wiring only `w` and
  // going stale (the pre-phase-4 failure) and reading through the body (the
  // phase-4 answer) are both retired: the shape is refused, with the fix named.
  const e = await refusedBy(`script { function vOf(node: any) { return node.v } }
App [ v: number = 10, w: number = 2, b: View [ width = { vOf(app) + app.w } ] ]`);
  assert.ok(e.some((x) => /passed the node 'this\.\$root'/.test(x)), JSON.stringify(e));
  assert.ok(e.some((x) => /make it a method/.test(x)), "the fix is named");
});

test("refused — `this` passed to a script call is a node like any other", async () => {
  const e = await refusedBy(`script { function twice(node: any) { return node.n * 2 } }
App [ w: number = 3, b: View [ n: number = 10, width = { twice(this) + app.w } ] ]`);
  assert.ok(e.some((x) => /passed the node 'this'/.test(x)), JSON.stringify(e));
});

test("the SAME helper as a METHOD stays fully analyzed — the named fix works", async () => {
  // The refusal's advice, proven: a method's parameter reads wire through the
  // call site (the phase-4 half-close), so the migration is mechanical.
  const src = `class Tile extends View [ n: number = 10 ]
App [ w: number = 3, vOf(node: Tile) -> number { return node.n },
  b: Tile [ width = { app.vOf(this) + app.w } ] ]`;
  const { before, after } = await rerendersOn(src, (app) => { app.b.n = 50; }, (app) => app.b.width);
  assert.equal(before, 13);
  assert.equal(after, 53, "the method-parameter edge re-runs the constraint");
});

test("a script helper over plain VALUES stays analyzable (nothing to rebase)", async () => {
  // The common case must not be refused: the arguments' own reads are recorded at
  // the call site, and arithmetic on a parameter can't hide an attribute read.
  const r = await extract(`script { function pick(a: number, b: number) { return a > b ? a : b } }
App [ v: number = 10, w: number = 3, b: View [ width = { pick(app.v, app.w) } ] ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.v", "this.$root.w"]);
});

test("refused — a node reaching a script call THROUGH a method's parameter", async () => {
  // calc() hands its caller's node onward; the rebase resolves the argument to
  // the program root, and the node rule fires there — depth does not launder it.
  const e = await refusedBy(`script {
  function inner(node: any) { return node.v }
  function outer(node: any) { return inner(node) + 1 }
}
App [ v: number = 10, b: View [ width = { app.calc() } ], calc() { return outer(app) } ]`);
  assert.ok(e.some((x) => /passed the node/.test(x)), JSON.stringify(e));
});

test("a helper's own module state is INVISIBLE — allowed, and on the author (the opacity contract)", async () => {
  // Before 2026-08-24 a helper reading a module `let` was refused; now the body
  // is never read, so the state is simply outside the reactive world: the
  // constraint re-runs when app.v changes and NOT when bias moves. That is the
  // contract ("if its answer changes without your inputs changing, hold that
  // state in a node"), and it is what lets script hold real, stateful libraries.
  const r = await extract(`script { let bias = 5
function biased(n: number) { return n + bias } }
App [ v: number = 10, b: View [ width = { biased(app.v) } ] ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.v"]);
  assert.equal(errsOf(r, "width").length, 0, JSON.stringify(errsOf(r, "width")));
});

test("still refused — a constraint reading a script `let` DIRECTLY (a snapshot with no wake is a lie)", async () => {
  const e = await refusedBy(`script { let bias = 5 }
App [ v: number = 10, b: View [ width = { app.v + bias } ] ]`);
  assert.ok(e.some((x) => /mutable state in a script/.test(x)), JSON.stringify(e));
});

test("a script body reading a module CONST is fine (a frozen constant)", async () => {
  const r = await extract(`script { const SCALE = 3
function scaled(n: number) { return n * SCALE } }
App [ v: number = 10, b: View [ width = { scaled(app.v) } ] ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.v"]);
  assert.equal(errsOf(r, "width").length, 0);
});

test("an argument that is no nameable path is fine — its own reads are the deps", async () => {
  // pick() is a method; its reads (none) wire through the method summary, and
  // the script call adds nothing. Nothing left to refuse: no body is read.
  const r = await extract(`script { function fmt(v: any) { return "" + v } }
App [ v: number = 10, b: View [ width = { fmt(app.pick()) ? app.v : 0 } ], pick() { return this.v } ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.v"]);
  assert.equal(errsOf(r, "width").length, 0, JSON.stringify(errsOf(r, "width")));
});

test("a helper aliasing its parameter is the author's business now — values in, value out", async () => {
  // `const m = n; return m + 1` was the 7001 aliasing refusal; with the body
  // unread there is nothing to trace and nothing to refuse.
  const r = await extract(`script { function inc(n: number) { const m = n
  return m + 1 } }
App [ v: number = 10, w: number = 2, b: View [ width = { inc(app.v) + app.w } ] ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.v", "this.$root.w"]);
  assert.equal(errsOf(r, "width").length, 0, JSON.stringify(errsOf(r, "width")));
});

test("a script function passed as a VALUE is opaque — the receiver chain's reads are the deps", async () => {
  const r = await extract(`script { function double(n: number) { return n * 2 } }
App [ rows: number[] = [], b: View [ width = { app.rows.map(double).length } ] ]`);
  assert.deepEqual(readsOf(r, "width"), ["this.$root.rows"]);
  assert.equal(errsOf(r, "width").length, 0, JSON.stringify(errsOf(r, "width")));
});

test("refused — nodes passed for the callee to CHOOSE between (the projection shape)", async () => {
  // `pick(cardA, cardB).label` was wired by reading the body's return; with the
  // body unread the arguments are nodes, and the node rule refuses both.
  const e = await refusedBy(`script { function pick(a: any, b: any) { return a.n > b.n ? a : b } }
App [ cardA: View [ n: number = 1, label: string = "a" ], cardB: View [ n: number = 2, label: string = "b" ],
  b: Text [ text = { pick(app.cardA, app.cardB).label } ] ]`);
  assert.ok(e.some((x) => /passed the node 'this\.\$root\.cardA'/.test(x)), JSON.stringify(e));
});

test("a script function that returns a parameter is fine when the result is NOT projected", async () => {
  const r = await extract(`script { function pick(a: number, b: number) { return a > b ? a : b } }
App [ v: number = 4, w: number = 9, b: View [ width = { pick(app.v, app.w) } ] ]`);
  assert.equal(errsOf(r, "width").length, 0, JSON.stringify(errsOf(r, "width")));
});

test("`new` of a script CLASS is opaque — the instance is a value; the arguments carry the deps", async () => {
  // The constructor's reads are invisible by contract, exactly as a function's are.
  const src = `script { class Acc { v: number; constructor(n: number) { this.v = n } } }
App [ v: number = 10, w: number = 2, b: View [ width = { new Acc(app.v).v + app.w } ] ]`;
  const r = await compile(src);
  assert.ok(r.source, "an opaque construction compiles: " + r.errors.map((x) => x.message).join("; "));
});

test("handlers stay UNRESTRICTED — a method never reached from a constraint is not analyzed", async () => {
  // The refusals above are a property of the CONSTRAINT graph, not of script code.
  // A helper that a constraint could never wire is fine in a handler.
  const src = `script { let hits = 0
function bump(node: any) { hits = hits + 1
  return node.v + hits } }
App [ v: number = 10, onClick() { v = bump(this) }, b: View [ width = { app.v } ] ]`;
  const r = await compile(src, {});
  assert.ok(r.source, "a handler may call anything: " + r.errors.map((e) => e.message).join("; "));
});

// ── B. corpus: every real app extracts with zero residue ──
section("─ B. corpus: 0 residue across all apps ─");
test("all five apps: 700 constraints, 0 residue errors", async () => {
  const apps = ["calendar/calendar", "lzx-calendar/lzx-calendar", "lzx-weather/lzx-weather", "homepage/homepage", "docs/docs"];
  let tot = 0, errs = 0;
  for (const a of apps) {
    const r = await extract(readFileSync(resolve(HERE, `../apps/${a}.declare`), "utf8"), dirname(resolve(HERE, `../apps/${a}.declare`)));
    tot += r.length; errs += r.flatMap((c) => c.errors).length;
  }
  assert.equal(errs, 0, `${errs} residue errors across the corpus`);
  assert.ok(tot >= 650, `expected the full corpus, got ${tot} constraints`);
});

// ── C. ground-truth cross-check against the runtime tracker ──
section("─ C. cross-check: prewire(extracted) ⊇ track(whole constraint) ─");

// Resolve a read-path to the runtime cells it touches, by evaluating it under a
// throwaway Constraint (the tracker) — exactly the intended link-time prewiring.
function cellsOf(node, readPath) {
  const expr = readPath.startsWith(":") ? `this.$data(${JSON.stringify(readPath.slice(1))})` : readPath;
  let fn; try { fn = new Function("parent", "classroot", `return (${expr})`); } catch { return []; }
  const probe = new Constraint("probe", () => fn.call(node, node.parent ?? null, node.root ?? null), () => {});
  probe.run();
  const cells = [...probe.deps];
  probe.dispose();
  return cells;
}
const runtimeDeps = (node, attr) => ruleReads(node, attr);

test("static read-paths resolve to a SUPERSET of the runtime-discovered deps", async () => {
  const src = `App [ width = 200, height = 100,
      n: number = 3, a: boolean = true, b: number = 5, c: number = 9,
      rec: Dataset { { "title": "hi", "k": 7 } },
      v1: View [ width = { app.n * 2 } ],
      v2: View [ width = { app.a ? app.b : app.c } ],
      v3: View [ width = { app.sum() } ],
      card: View [ datapath = { app.rec.value }, t: Text [ text = { :title } ], w: View [ width = { :k } ] ],
      sum() { return this.n + this.b } ]`;
  const list = await extract(src);
  const app = instantiate(await compileProgram(src));
  settle();

  const cases = [
    { node: app.v1, attr: "width", name: "v1", exact: true },   // direct
    { node: app.v2, attr: "width", name: "v2", exact: false },  // ternary → static superset of the taken branch
    { node: app.v3, attr: "width", name: "v3", exact: true },   // interprocedural
    { node: app.card.t, attr: "text", name: "t", exact: true }, // datapath
    { node: app.card.w, attr: "width", name: "w", exact: true },// datapath (numeric)
  ];
  for (const { node, attr, name, exact } of cases) {
    const rt = new Set(runtimeDeps(node, attr));
    assert.ok(rt.size > 0, `${name}.${attr}: runtime discovered no deps (test setup)`);
    const staticCells = new Set();
    for (const rp of readsOf(list, attr, name)) for (const cell of cellsOf(node, rp)) staticCells.add(cell);
    // SOUNDNESS: every cell the runtime actually depended on must be covered.
    for (const cell of rt) assert.ok(staticCells.has(cell), `${name}.${attr}: static extraction MISSED a runtime dep (UNSOUND)`);
    // EXACTNESS: for unconditional shapes the sets match; a ternary is a deliberate superset.
    if (exact) assert.equal(staticCells.size, rt.size, `${name}.${attr}: static ${staticCells.size} vs runtime ${rt.size} (want exact)`);
    else assert.ok(staticCells.size >= rt.size, `${name}.${attr}: superset expected`);
  }
});

// helper: compile to a runnable program object
async function compileProgram(src) {
  const r = await compile(src, {});
  if (!r.source) throw new Error("compile: " + r.errors.map((e) => e.message).join("; "));
  return parseProgram(r.source);
}

section("\n─ C2. inlining rebase + path canonicalization (the Radio bug, 2026-07-13) ─");

test("a computed default is read through its SLOT — the reader re-fires when the default's value lands", async () => {
  // Radio's `on` formula reads `(parent as G).value`; the dot's constraint reads
  // bare `on` (→ classroot.on). The default is a standing rule that lands in the
  // slot (kernel.md §10a), so the slot's cell is the dot's one edge: it re-fires
  // when `on` changes, and not on every change to what `on` reads. (Once, the
  // formula was inlined here, and an un-rebased `parent` meant the dot's parent:
  // the constraint never re-fired. Its reads are not the reader's at all now.)
  const r = await extract(`class G extends View [ value: string = "" ]
class R extends View [ choice: string = "",
    on: boolean = { (parent as G).value == choice },
    dot: View [ width = 10, height = 10, opacity = { on ? 1 : 0.4 } ],
    ]
App [ width = 100, height = 100, g: G [ value = "a", R [ choice = "a" ] ] ]`);
  const reads = readsOf(r, "opacity");
  assert.deepEqual(reads, ["classroot.on"], "the slot, and nothing the default reads: " + JSON.stringify(reads));
});

test("a written-to defaulted slot keeps its CELL edge (issue #20)", async () => {
  // `retagFilenames: array = { [] }` is a computed default. The slot is legal to
  // WRITE (`app.retagFilenames = …` — default-until-edited), and that write fires
  // the slot's cell, as the default's rule landing does: the slot is the edge.
  // (When the formula was inlined in its place, the POST body below woke on
  // retagTag but stayed frozen at the first filenames forever.)
  const r = await extract(`App [ width = 400, height = 200,
    retagFilenames: array = { [] },
    retagTag: string = "",
    retagRequest: DataSource [ method = "POST", url = "./x.json",
        body = { { filenames: app.retagFilenames, tag: app.retagTag } } ] ]`);
  const reads = readsOf(r, "body");
  assert.ok(reads.includes("this.$root.retagFilenames"),
    "the defaulted slot's cell is a dep — a handler write must wake the body: " + JSON.stringify(reads));
  assert.ok(reads.includes("this.$root.retagTag"), "the literal-defaulted slot too: " + JSON.stringify(reads));
  assert.deepEqual(errsOf(r, "body"), [], "and nothing refuses");
});

test("a computed default does NOT shadow a same-named app slot (L-17)", async () => {
  // The inline decision used to be made on the bare NAME: an inner view declaring
  // `colA` captured every read of `colA` anywhere, including `app.colA` inside the
  // very default that defines it. It inlined into itself, the recursion guard
  // returned nothing, and the edge to the app's slot was silently dropped — the
  // slot changed and no consumer re-ran (the Inspector's undraggable pane seams).
  // The receiver decides now: `app.colA` is a plain cell on the root and stays a
  // subscribable read; `parent.colA` IS the inner default, read through its slot.
  const r = await extract(`App [ width = 400, height = 300,
    colA: number = 250,
    panes: View [ width = 400, height = 200,
        colA: number = { Math.min(app.colA, parent.width - 40) },
        treeCol: View [ width = { parent.colA }, height = 40 ],
        ],
    ]`);
  const own = readsOf(r, "colA", "panes");
  assert.ok(own.includes("this.$root.colA"), "the default keeps its edge to the app slot: " + JSON.stringify(own));
  assert.ok(!own.some((p) => p === "this.$root.parent.width"),
    "and never inlines itself into an impossible path: " + JSON.stringify(own));

  const consumer = readsOf(r, "width", "treeCol");
  assert.deepEqual(consumer, ["parent.colA"],
    "the consumer reads the default's slot, which follows the app's slot through the default's own rule: " + JSON.stringify(consumer));
});

test("two elements declaring the same default: each reader reads its own parent's slot", async () => {
  // Two different views each declare `k` as a computed default. Each reader
  // depends on its own parent's slot, never on another's formula.
  const r = await extract(`App [ width = 400, height = 300, a: number = 1, b: number = 2,
    one: View [ width = 100, height = 100,
        k: number = { app.a },
        kid: View [ width = { parent.k }, height = 10 ],
        ],
    two: View [ width = 100, height = 100,
        k: number = { app.b },
        kid: View [ width = { parent.k }, height = 10 ],
        ],
    ]`);
  const kids = r.filter((c) => c.name === "kid" && c.attr === "width").map((c) => c.reads.sort());
  assert.equal(kids.length, 2, "two consumers");
  assert.deepEqual(kids, [["parent.k"], ["parent.k"]], "each its parent's slot, and nothing either formula reads: " + JSON.stringify(kids));
});

section("\n─ D. self-dependence: a constraint may not read its own slot ─");

// The check fires inside compile() (annotate → hard constraint-phase error), so
// a self-dep program REFUSES TO COMPILE — assert at that layer.
async function compileRefuses(src, re) {
  const r = await compile(src, {});
  assert.equal(r.source, null, "expected compile to refuse");
  assert.match(r.errors.map((e) => e.message).join("\n"), re);
}

test("self-dep — a set-attribute reading its own slot is refused", async () => {
  await compileRefuses(`App [ width = 100, height = 100,
      v: View [ width = 50, x = { this.x + 1 } ] ]`, /reads itself/);
});
// (A computed DECL default reading itself takes the inliner path, not this
// check — its handling is the inliner's cycle guard, out of scope here.)

test("a same-named computed default ELSEWHERE does not make an App field read itself", async () => {
  // The extractor used to union every `{ }` default of one name into every read
  // of that name, so a library icon's `ink = { textColor }` leaked into an App
  // field `ink`, and `textColor = { app.ink }` on the App was refused as reading
  // itself (found by my-apps/fonts-and-text, 2026-09-14). A read whose receiver
  // resolves now follows that element's own default only.
  const r = await compile(`class Ico extends Text [ ink: Color = { textColor } ]
    App [ textColor = { app.ink }, ink: Color = { 0x111111 },
      Ico [ text = "x" ] ]`, {});
  assert.ok(r.source !== null, "expected it to compile: " + r.errors.map((e) => e.message).join("; "));
});

test("a method in one class never joins the read of a same-named default in another", async () => {
  // A read of a computed default follows the default its receiver reaches (an
  // unresolvable receiver takes the tracking path) — never a METHOD of that
  // name: a carousel's `count()` (whose body reads what the analyzer cannot
  // follow) once refused a segmented control's `count` reads, positioned in
  // the segmented control's source.
  const r = await compile(`class Seg [ count: number = { 3 }, segW: number = { 300 / this.count },
      pill: View [ width = { (parent as Seg).segW } ] ]
    class Car [ layout: SimpleLayout [ ], count() -> number { return this.layout.laid().length } ]
    App [ Seg [ ], Car [ ] ]`, {});
  assert.ok(r.source !== null, "expected it to compile: " + r.errors.map((e) => e.message).join("; "));
});

test("a subtree reskins by adjusting the provided value it overrides — NOT self", async () => {
  // `p` provides a new theme derived from the one it inherits: `@theme`
  // in a `theme` provision's own body resolves UP the chain (the value being
  // overridden), not to the provision being defined — so it is a blessed read,
  // never a self-dependency.
  const r = await extract(`App [ width = 100, height = 100,
      p: View [ theme = { @theme.adjusted({ colorAccent: 0xC2410C }) } ] ]`);
  assert.equal(errsOf(r, "theme", "p").length, 0);
  assert.deepEqual(readsOf(r, "theme", "p"), ['this.$above("theme")'], "the read is the parent's provision");
});

test("self-dep — content intrinsics are not self (`width` reading contentWidth)", async () => {
  const r = await extract(`App [ width = 100, height = 100,
      v: View [ width = { Math.min(this.contentWidth, 480) } ] ]`);
  assert.equal(errsOf(r, "width", null).length, 0);
});

section("\n─ E. name scoping: a name resolves through its receiver, never the program ─");

test("a data field spelled like a node collection is not an aggregation over nodes", async () => {
  // `members` / `views` / `children` name a node's collection only ON a node:
  // a dataset field or a plain attribute spelled the same way is data.
  for (const src of [
    `App [ team: Dataset [ contents = { { members: ["ann","bob"] } } ],
      t: Text [ text = { app.team.value.members.map((m) => m.toUpperCase()).join(", ") } ] ]`,
    `App [ members: string[] = ["ann","bob"], t: Text [ text = { app.members.map((m) => m.toUpperCase()).join(", ") } ] ]`,
  ]) {
    const r = await compile(src, {});
    assert.ok(r.source !== null, "expected it to compile: " + r.errors.map((e) => e.message).join("; "));
  }
  // …while the node's own collection is still refused
  const e = await residueErrors(`App [ v: View [ ], w: View [ width = { app.v.childViews.map((c) => c.width).length } ] ]`);
  assert.ok(e.some((x) => /node collection/.test(x.message)), JSON.stringify(e.map((x) => x.message)));
});

test("a deep receiver without the default reads its own slot — the tail is never dropped", async () => {
  // Splitter declares a computed `active`; `app.card.active` is a named child.
  // The read must wire `card.active.text`, not inline Splitter's formula and
  // drop `.text` (the constraint went silently stale).
  const src = (extra) => `App [ card: View [ active: Text [ text = "A" ] ],
      mirror: Text [ text = { "mirror " + app.card.active.text } ],
      via: Text [ text = { app.peek() } ],
      peek(): string { return app.card.active.text },
      ${extra} ]`;
  for (const extra of ["split: Splitter [ ]", ""]) {
    const r = await extract(src(extra));
    assert.deepEqual(readsOf(r, "text", "mirror"), ["this.$root.card.active.text"], extra);
    assert.deepEqual(readsOf(r, "text", "via"), ["this.$root.card.active.text"], "through a method body too — " + extra);
  }
});

test("a resolved receiver with no default of that name inlines nothing", async () => {
  // Drawer's `open` is a literal; Accordion's AccordionPane has a computed `open` whose
  // chain reaches `label`. `this.caption()` reads THIS drawer's plain slot — the
  // AccordionPane's formula must not join it (it made `label` read itself).
  const r = await compile(`class Drawer extends View [ open: boolean = false, label: string = "",
      caption(): string { return this.open ? "Hide" : "Show" } ]
    App [ d: Drawer [ label = { this.caption() } ], acc: Accordion [ AccordionPane [ label = "One" ] ] ]`, {});
  assert.ok(r.source !== null, "expected it to compile: " + r.errors.map((e) => e.message).join("; "));
  const x = await extract(`class Drawer extends View [ open: boolean = false, label: string = "",
      caption(): string { return this.open ? "Hide" : "Show" } ]
    App [ d: Drawer [ label = { this.caption() } ], acc: Accordion [ AccordionPane [ label = "One" ] ] ]`);
  assert.deepEqual(readsOf(x, "label", "d"), ["this.open"]);
});

test("a call's verdict never depends on a same-named method in an unrelated class", async () => {
  // an object-typed receiver: the tracking path, with or without a class that
  // happens to declare `toggle`
  for (const extra of ["", ", s: Splitter [ ]"]) {
    const src = `App [ stats: object = null, t: Text [ text = { "" + app.stats.toggle() } ]${extra} ]`;
    const r = await compile(src, {});
    assert.ok(r.source !== null, "expected it to compile: " + r.errors.map((e) => e.message).join("; "));
    const x = await extract(src);
    assert.equal(find(x, "text", "t").dynamic, true, "goes dynamic" + extra);
  }
  // a known node with no such method: refused either way (extracted from the
  // resolved form directly — the typecheck would answer first, as a member miss)
  for (const extra of ["", ", z: View [ frob(): number { return 2 } ]"]) {
    const x = extractProgram(parseProgram(`App [ v: View [ ], t: Text [ text = { "" + this.$root.v.frob() } ]${extra} ]`));
    assert.ok(errsOf(x, "text", "t").some((e) => /unresolved call target \.frob\(\)/.test(e.message)),
      "refused" + extra + ": " + JSON.stringify(errsOf(x, "text", "t")));
  }
});

test("a view reached through an unnameable argument stays live", async () => {
  // A method reads through a view parameter; the argument is a `? :` or a local,
  // so no path names the view. The read used to be dropped (verify clean, value
  // stale); it now takes the tracking path. A local's name is no path either.
  const src = `class Tile extends View [ amount: number = 1 ]
    App [ a: Tile [ amount = 1 ], b: Tile [ amount = 2 ], pickA: boolean = true,
      amt(c: Tile) -> number { return c.amount * 10 },
      viaLocal(k: number) -> number { const c = k == 0 ? this.a : this.b; return this.amt(c) },
      ternary: number = { amt(pickA ? a : b) },
      local: number = { viaLocal(pickA ? 0 : 1) } ]`;
  const app = instantiate(await compileProgram(src));
  settle();
  app.a.amount = 5; settle();
  assert.deepEqual([app.ternary, app.local], [50, 50]);
  app.pickA = false; settle();
  app.b.amount = 7; settle();
  assert.deepEqual([app.ternary, app.local], [70, 70]);
});

test("ledger-2: an override written inside another class reads through its own classroot, and stays live", async () => {
  // A class's constraint calls `this.check(…)`; one use site, inside class Ed,
  // overrides it with a call on Ed (its classroot). That was refused as an
  // unresolved call on the receiver, pointing into the base class.
  const src = `class Checked extends View [ text: string = "abcd",
      problem: string = { this.check(this.text) },
      check(v: string) -> string { return "" } ]
    class Ed extends View [ limit: number = 3,
      tooLong(v: string) -> string { return v.length > this.limit ? "long" : "" },
      f: Checked [ check(v: string) -> string { return classroot.tooLong(v) } ] ]
    App [ e: Ed [ ] ]`;
  const app = instantiate(await compileProgram(src));
  settle();
  assert.equal(app.e.f.problem, "long");
  app.e.limit = 10; settle();
  assert.equal(app.e.f.problem, "", "the classroot's limit is read");
});

await chain;
console.log(`\ndep-extract: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
