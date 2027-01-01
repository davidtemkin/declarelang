// Unit tests: parser + typecheck + instantiate + error quality (R0–R2), the
// backends' Node-safe surface (R1), R3's Text/Image/Shape typing plus the
// draw recorder (ops + bounds math + write-only enforcement — all pure, so
// fully unit-testable), R6's user classes + compile-time scope
// resolution (the compile layer is Node-side by design, so it is fully
// unit-testable too), and R7's layout (strategies are model machinery —
// constraints over children geometry — so the whole surface tests in Node).
// Runs against the built dist/ (npm test builds first)
// so it exercises exactly what ships, not a ts-node shim. No DOM here —
// rendering and text/image measurement need a real browser, which is
// perceptual.test.mjs's job.

import assert from "node:assert/strict";
import { test, summarize, tempDir } from "./harness.mjs";
import { compile, compileTracked, isUpToDate, diskProbe, extractStatic, settleHeadless } from "../compiler/dist/compile-node.js";
import { KeysService } from "../runtime/dist/keys.js";
import { wrapLines, wrapEditable, provideMeasurer } from "../runtime/dist/measure.js";
import { stroke } from "../runtime/dist/value.js";
import { Focus, FocusService, deliverKeys, bareScroller } from "../runtime/dist/focus.js";
import { routeInput } from "../runtime/dist/input.js";
import { handOnHold } from "../runtime/dist/pointer-dispatch.js";
import {
  parse,
  parseProgram,
  programSchemas,
  check,
  checkAttr,
  checkMethod,
  instantiate,
  buildProgram,
  DOMIsland,
  Node,
  View,
  App,
  Text,
  Image,
  Layout,
  record,
  validatePathData,
  DeclareError,
  DeclareErrors,
  settle,
  coerce,
  enumType,
  attrType,
  colorToCss,
  colorWithAlpha,
  SCHEMAS,
  CSS_COLORS,
  DomBackend,
  CanvasBackend,
  Dataset,
  DataSource,
  toCursor,
  resolveIncludes,
  parseLibrary,
  headingSlug,
} from "../runtime/dist/index.js";
import { scanDatapaths, rewriteDatapaths, fillDatapaths } from "../runtime/dist/datapath.js";
import { provideTransport } from "../runtime/dist/data.js";
import { explain } from "../runtime/dist/inspect.js";
import { Clock, setClock, sharedClock } from "../runtime/dist/animate.js";
import { sample, motionToken, MOTION_TOKENS } from "../runtime/dist/easing.js";
import { setTimeHost } from "../runtime/dist/wallclock.js";
import { kernelStats } from "../runtime/dist/reactive.js";
import { Animator, AnimatorGroup } from "../runtime/dist/index.js";

const SAMPLE = `App [ width=240, height=160, fill=#1E3A49,
  View [ x=20, y=20, width=80, height=60, fill=#FFFFFF ] ]`;

// Parse a one-attribute element and hand back that Attr — the convenient way
// to feed checkAttr/coerce a positioned literal exactly as the parser makes it.
const attrOf = (src) => parse(src).attrs[0];

// What a test program reports to the test, through a script block (a body
// reaches no host global itself): hit(k) counts one evaluation under
// globalThis[k], note(k, v) appends v to the array globalThis[k].
const TALLY = `script {
  function hit(k: string): number { const g = globalThis as any; g[k] = (g[k] ?? 0) + 1; return 0 }
  function note(k: string, v: unknown): void { const g = globalThis as any; (g[k] ??= []).push(v) }
}
`;

// A data member of its own (a Dataset, a DataSource), declared in a program as one is written:
// the member's object, its program built.
async function dataMember(cls = "Dataset") {
  return buildProgram(await compiled(`App [ width = 1, height = 1, d: ${cls === "Dataset" ? "Dataset { {} }" : `${cls} [ ]`} ]`)).d;
}

// Compile a source and build the program compile() hands over, unrendered and
// unsettled; a compile error throws, carrying every error.
async function build(src) {
  return buildProgram(await compiled(src));
}

// The program compile() hands over for a source; a compile error throws,
// carrying every error. `buildProgram(await compiled(src))` builds in the same
// tick as what follows it, before the runtime's own settle can run.
async function compiled(src) {
  const r = await compile(src);
  if (r.errors.length > 0) throw new DeclareErrors(r.errors);
  return r.program;
}

/** A View holding an Animator the case drives from script (the neutral form of a view and an
 *  animator made with the object model's constructors): built from a program, on any runtime. */
/** A View holding named Animators on one attribute, each driven from script (the neutral form of a
 *  view and animators made with the object model's constructors). */
async function withAnimators(viewAttrs, names, attr) {
  const members = names.map((n) => `${n}: Animator [ attribute = ${attr}, started = false ]`).join(", ");
  const app = buildProgram(await compiled(`App [ width=100, height=100, v: View [ ${viewAttrs}, ${members} ] ]`));
  settle();
  const out = { view: app.v };
  for (const n of names) out[n] = app.v[n];
  return out;
}

async function withAnimator(height, decls = "") {
  const app = buildProgram(await compiled(`${TALLY}App [ width=100, height=100, v: View [ height = ${height}, anim: Animator [ attribute = height, started = false${decls === "" ? "" : ", " + decls} ] ] ]`));
  settle();
  return { view: app.v, anim: app.v.anim };
}

// ── Node / View tree primitives ─────────────────────────────────────────────

/** The program's own part of an emitted source: what follows the library classes the compile
 *  brought in (every App's default theme among them), from the program's first line on. Compiling
 *  that part again brings the library in again; compiling the whole output would meet the library's
 *  classes as the program's own. */
const ownPart = (out, src) => {
  const first = src.trimStart().split("\n")[0].trim().split("{")[0].trimEnd();
  const at = out.lastIndexOf(first);
  assert.ok(at >= 0, "the program's first line is in its output");
  return out.slice(at);
};

await test("a child's parent is the view it is written in, and that view's children list it", async () => {
  const app = buildProgram(await compiled(`App [ width = 10, height = 10, a: View [ b: View [ ] ] ]`));
  assert.equal(app.a.b.parent, app.a);
  assert.deepEqual(app.a.children, [app.a.b]);
});

await test("View and App are Nodes with visual defaults", async () => {
  const app = buildProgram(await compiled(`App [ width = 10, height = 10, v: View [ ] ]`));
  const v = app.v;
  assert.ok(v instanceof Node);
  assert.equal(v.x, 0);
  assert.equal(v.fill, null);
  assert.equal(v.visible, true);
  assert.equal(v.opacity, 1);
  assert.ok(app instanceof View);
});

// ── Parser ──────────────────────────────────────────────────────────────────

await test("parse() reads the R0 sample into an Element tree", () => {
  const el = parse(SAMPLE);
  assert.equal(el.tag, "App");
  assert.equal(el.attrs.length, 3);
  assert.equal(el.children.length, 1);
  assert.equal(el.children[0].tag, "View");
  assert.equal(el.children[0].attrs.length, 5);
});

await test("parse(): a regex literal in a { } body is a lexical island — `//` in it is no comment, a brace in it ends nothing", () => {
  const src = String.raw`App [ s: string = "a/b",
    t: string = { app.s.replace(/\//g, "-") },
    u: string = { app.s.replace(/}/g, "").replace(/'/, "") },
    v: number = { (6 / 2) / 3 },
    f() -> boolean { return /\d+/.test("12") } ]`;
  const el = parseProgram(src).root;
  const code = (n) => el.decls.find((a) => a.name === n).def.src.trim();
  assert.equal(code("t"), String.raw`app.s.replace(/\//g, "-")`);
  assert.equal(code("u"), `app.s.replace(/}/g, "").replace(/'/, "")`);
  assert.equal(code("v"), "(6 / 2) / 3", "a slash after a value is division");
  const p2 = parseProgram(String.raw`App [ n: number? = 8, w: number = { app.n! / 2 }, View [ datapath = :xs[], height = { :@ / 2 } ] ]`).root;
  assert.equal(p2.decls.find((d) => d.name === "w").def.src.trim(), "app.n! / 2", "a non-null `!` keeps a value: then division");
  assert.equal(p2.children[0].attrs.find((a) => a.name === "height").value.src.trim(), ":@ / 2", "a datapath's `@` is a value");
});

await test("parse() accepts an optional trailing comma", () => {
  const el = parse("App [ width=1, height=1, ]");
  assert.equal(el.attrs.length, 2);
});

await test("parse(): the member separator is REQUIRED; the trailing comma is optional (ruled 2026-07-28)", async () => {
  // The grammar COULD delimit by idents alone — that was the rule until
  // 2026-07-28 — but a missing comma is nearly always an editing accident, and
  // the formatter always refused the comma-free form. The parser now agrees.
  for (const src of [
    "App [ View [], View [] ]",          // separated — house style
    "App [ View [], View [], ]",         // …plus a trailing comma, still legal
    "App [ View [],\n  View []\n  ]",     // separated across lines
  ]) assert.equal(parse(src).children.length, 2, src);

  // …and a MISSING separator is a positioned error, one per omission (the
  // parser recovers and keeps going rather than cascading)
  const errs = async (src) => { const r = await compile(src); return (r.errors ?? []).map((e) => e.message); };
  assert.match((await errs("App [ width = 1 height = 2 ]"))[0], /members are separated by commas — add ',' before 'height'/);
  assert.equal((await errs("App [ width = 1 height = 2 fill = white ]")).length, 2, "one error per missing comma");
});

await test("parse() reports a source position on syntax errors", () => {
  assert.throws(() => parse("App [ x= ]"), /line 1, col 10/);
});

await test("parse() reads percent literals and marks hex-written numbers", () => {
  const pct = attrOf("App [ width=50% ]").value;
  assert.deepEqual({ kind: pct.kind, value: pct.value }, { kind: "percent", value: 50 });
  assert.equal(attrOf("App [ width=0xFF ]").value.hex, true);
  assert.equal(attrOf("App [ width=255 ]").value.hex, false);
});

// ── check(): the typecheck pass ─────────────────────────────────────────────

await test("check() passes a well-typed tree (empty error list)", () => {
  assert.deepEqual(check(parse(SAMPLE)), []);
});

await test("check() accepts every literal value type in one program", () => {
  const src = `App [ width=240, height=80, opacity=0.5, visible=true,
    fill=navy,
    View [ fill=#1E3A49, height=50% ],
    View [ fill=0x663399 ],
    View [ fill=null ] ]`;
  assert.deepEqual(check(parse(src)), []);
});

await test("check() reports an unknown class, with its position", () => {
  const errors = check(parse("Widget [ x=1 ]"));
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /unknown class 'Widget' \(line 1, col 1\)/);
});

await test("check() suggests a near-miss component — calibrated (diagnostics.md §4)", () => {
  // A model applies a "did you mean" LITERALLY, so suggestions come only at
  // high confidence: 1 edit (incl. a transposition or a pure casing miss),
  // never for a far name like 'Widget' (asserted suggestion-free above).
  assert.match(check(parse("Txet [ ]"))[0].message, /did you mean 'Text'\?/, "transposition");
  assert.match(check(parse("text [ ]"))[0].message, /did you mean 'Text'\?/, "casing");
  assert.match(check(parse("Vew [ ]"))[0].message, /did you mean 'View'\?/, "one edit");
  assert.doesNotMatch(check(parse("Widget [ ]"))[0].message, /did you mean/, "far names get no guess");
});

await test("check() keeps checking beneath an unknown class", () => {
  const errors = check(parse("Widget [ View [ zap=1 ] ]"));
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /unknown class 'Widget'/);
  assert.match(errors[1].message, /View has no attribute 'zap'/);
});

await test("check() names the component on an unknown attribute", () => {
  const [err] = check(parse("View [ frobnicate=1 ]"));
  assert.match(err.message, /View has no attribute 'frobnicate'/);
});

await test("check(): App inherits View's schema (and says 'App' in messages)", () => {
  assert.deepEqual(check(parse("App [ width=1, fill=navy ]")), []);
  const [err] = check(parse("App [ zap=1 ]"));
  assert.match(err.message, /App has no attribute 'zap'/);
});

await test("check() names attribute, expected type, and found value per type", () => {
  const cases = [
    ["View [ width=\"wide\" ]", /View\.width expects a Length \(a number of pixels, a percent like 50%, or the position literals center \| end on x\/y\), got the string "wide"/],
    ["View [ visible=1 ]", /View\.visible expects a boolean \(true or false\), got the number 1/],
    ["View [ opacity=50% ]", /View\.opacity expects a number, got the percent 50%/],
    ["View [ fill=whit ]", /View\.fill expects a Fill \(a Color, Gradient\.linear\(#F8F8F8, #D8D8D8\), Gradient\.linear\(angle, …stops\), or null\), got 'whit' \(not a CSS color name\)/],
    ["View [ fill=#12 ]", /got '#12' \(a hex color is 3, 4, 6, or 8 hex digits\)/],
    ["View [ fill=255 ]", /got the number 255 \(write a color in hex: 0x… or #…\)/],
    ["View [ fill=0x1000000 ]", /got the number 0x1000000 \(outside 0x000000–0xFFFFFF\)/],
  ];
  for (const [src, want] of cases) {
    const errors = check(parse(src));
    assert.equal(errors.length, 1, src);
    assert.match(errors[0].message, want);
  }
});

await test("a rule reading a declared default depends on the slot, not on what the default reads — it runs when the slot changes", async () => {
  const { startProfile, stopProfile, profileReport } = await import("../runtime/dist/profile.js");
  const rows = Array.from({ length: 20 }, (_, i) => `Row [ n = ${i} ]`).join(", ");
  const app = buildProgram(await compiled(`App [ width = 200, height = 400, picked: number = 0, ${rows} ]
class Row [ height = 10, n: number = 0, lit: boolean = { app.picked == n }, fill = { lit ? 0xffcc00 : 0xeeeeee } ]`));
  settle();
  startProfile({ frames: false });
  app.picked = 7;
  settle();
  stopProfile();
  const fill = profileReport().rules.find((r) => r.label === "Row.fill");
  assert.ok(fill !== undefined, "the fills that changed ran");
  assert.ok(fill.runs <= 2, `only the two rows whose lit changed re-ran their fill, not all twenty: ${fill.runs}`);
});

await test("a paint rule reading a declared default whose input the instance binds settles on the default's final value, even when that equals the slot's starting value", async () => {
  // the class's fill/stroke run before the default's rule installs and before
  // the use-site `a = { … }` lands: they took the default live (m: true), and
  // the rule then landed false — the slot's starting value — waking no one
  // (Ledger run 5: every category chip kept its warning outline)
  const app = buildProgram(await compiled(`App [ width = 300, height = 200, v: string? = "x",
    k: K [ a = { app.v } ], n: N [ a = { "x" } ], j: K [ y = 30 ] ]
class K [ width = 50, height = 20, a: string? = null, m: boolean = { classroot.a == null },
  fill = { classroot.m ? 0xFF0000 : 0x00AA00 }, stroke = { classroot.m ? Stroke(1, 0xFF0000) : null } ]
class N [ width = 50, height = 20, a: string? = null, m: number = { classroot.a == null ? 1 : 0 },
  fill = { classroot.m == 1 ? 0xFF0000 : 0x00AA00 } ]`));
  settle();
  assert.equal(app.k.m, false);
  assert.equal(app.k.fill, 0x00AA00, "fill follows m's settled value");
  assert.equal(app.k.stroke, null, "stroke follows m's settled value");
  assert.equal(app.n.fill, 0x00AA00, "a number default too");
  assert.equal(app.j.fill, 0xFF0000, "an instance that leaves the input unset keeps the default's own value");
  app.v = null;
  settle();
  assert.equal(app.k.fill, 0xFF0000, "and a later change still reaches it");
  app.discard();
});

await test("an afterSettle step finds a view its settle brought into existence settled — a new field holds its text", async () => {
  // the `exists` gate builds the field as its value is pushed, at the settle's
  // close; the rules that build woke ran only after the steps, so a step that
  // focused the field and selected all of it selected the empty text (Ledger run 5)
  const app = buildProgram(await compiled(`App [ width = 300, height = 200, on: boolean = false, s: string = "Original", seen: string = "-",
  go() { on = true; afterSettle(() => { app.seen = app.f!.value + "/" + app.f!.shown + "/" + app.f!.text }) },
  f: TextInput [ exists = { app.on }, accessibilityLabel = "F", value = { app.s }, commit(v: string) { app.s = v } ] ]`));
  settle();
  app.go();
  settle();
  assert.equal(app.seen, "Original/Original/Original");
  app.discard();
});

await test("a handler reading a declared default while other work is pending gets its stored value unless the default's own inputs moved — an object default keeps its identity", async () => {
  // `{ new Map() }` read after a write something else reads: the read was
  // evaluated live — a fresh, empty Map — so the handler's own `.set` was not
  // what it read back (7GUIs run 2: the Cells model computed nothing)
  const app = buildProgram(await compiled(`class Store extends Dataset [ _m: Map<string, number> = { new Map() }, seen: number = -1,
  put(k: string) { _m.set(k, 1); this.set(["n"], 1); seen = _m.size } ]
App [ width = 300, height = 200, s: Store { { "n": 0 } }, Text [ datapath = { app.s.value }, text = { "n = " + :n } ],
  a: number = 1, b: number = { a * 2 }, c: string = { "c" + b }, d: string = { c + "!" }, chain: string = "",
  k: number = 1, m: Map<string, number> = { new Map([["k", k]]) }, same: boolean = false, moved: number = -1,
  v: View [ _m: Map<string, number> = { new Map() }, w: number = 0, seen: number = -1,
    put(k: string) { _m.set(k, 1); w = 1; seen = _m.size }, Text [ text = { "w = " + parent.w + app.d + app.m.size } ] ],
  chained() { a = 5; chain = b + "/" + c + "/" + d },
  kept() { const held = m; v.w = 2; same = held === m; k = 7; moved = m.get("k") ?? -1 } ]`));
  settle();
  app.s.put("a");
  app.v.put("a");
  assert.equal(app.s.seen, 1, "a Dataset's Map default is the one the handler just changed");
  assert.equal(app.v.seen, 1, "a View's too");
  settle();
  app.chained();
  assert.equal(app.chain, "10/c10/c10!", "a default whose inputs moved still reads live, through every default between");
  settle();
  app.kept();
  assert.equal(app.same, true, "unrelated pending work leaves the default's object as it is");
  assert.equal(app.moved, 7, "its own input moving gives its new value");
  settle();
  app.discard();
});

await test("a handler's read after its writes: the program's values are current, the platform's as last worked out, and the writes land in one settle", async () => {
  // declare.md §5. A formula (through another formula, a State the write turns on, a derived dataset)
  // reads current; a place the column's layout gives reads as last laid out, the same before and
  // after a formula's read; nothing settles until the handler returns — a formula over both writes
  // runs once. (A formula that assigns is refused: engine-hostile.test.mjs.)
  const app = buildProgram(await compiled(`script {
  const counter = { n: 0 }
  function seen(v: number): number { counter.n++; return v }
  function runs(): number { return counter.n }
}
schema Item [ k: number ]
App [ width = 300, height = 300, a: number = 1, z: number = 0, got: string = "",
  b: number = { a * 2 }, c: number = { b + 1 }, wide: boolean = { a > 3 },
  both: number = { seen(a + z) },
  tag: View [ width = 10, height = 10, big: State [ applied = { app.wide }, width = 77 ] ],
  items: Dataset [ schema = [ rows[]: Item ], contents = { ({ rows: [...Array(app.a).keys()].map((i) => ({ k: i })) }) } ],
  col: View [ layout: SimpleLayout [ axis = y ],
    first: View [ width = 20, height = { app.a * 10 } ], second: View [ width = 20, height = 10 ] ],
  runCount() -> number { return runs() },
  go() {
    const y0 = app.col.second.y
    a = 5
    const y1 = app.col.second.y
    got = [c, app.col.first.height, app.tag.width, app.items.value.rows.length, y1 === y0, app.col.second.y === y0].join(" ")
    z = 1
  } ]`));
  settle();
  const before = app.runCount();
  app.go();
  assert.equal(app.got, "11 50 77 5 true true", "formulas, a State, a derived dataset current; the layout's place as last laid out");
  settle();
  assert.equal(app.runCount(), before + 1, "a formula over both writes runs once: the handler was not split");
  assert.equal(app.col.second.y, 50, "and once the writes land, the layout has placed it");
  app.discard();
});

await test("a handler that runs as a settle closes reads its own writes as any handler does: onReady, onChange, a program's afterSettle", async () => {
  // (the same reads in each: a formula through a formula, a State the write turns on, a derived dataset,
  // a view's own formula; and the layout's place as last laid out)
  const program = (members) => `script {
  const counter = { n: 0 }
  function seen(v: number): number { counter.n++; return v }
  function runs(): number { return counter.n }
}
schema Item [ k: number ]
App [ width = 300, height = 300, a: number = 1, z: number = 0, k: number = 0, got: string = "", ran: number = 0,
  b: number = { a * 2 }, c: number = { b + 1 }, wide: boolean = { a > 3 }, both: number = { seen(a + z) },
  tag: View [ width = 10, height = 10, visible = { app.wide }, big: State [ applied = { app.wide }, width = 77 ] ],
  items: Dataset [ schema = [ rows[]: Item ], contents = { ({ rows: [...Array(app.a).keys()].map((i) => ({ k: i })) }) } ],
  col: View [ layout: SimpleLayout [ axis = y ],
    first: View [ width = 20, height = { app.a * 10 } ], second: View [ width = 20, height = 10 ] ],
  runCount() -> number { return runs() },
  look() -> string { return [c, col.first.height, tag.width, tag.visible, items.value.rows.length, col.second.y].join(" ") },
  turn() { ran = runs(); a = 5; got = look(); a = 6; got = got + " | " + look(); z = 1 }, ${members} ]`;
  const WANT = "11 50 77 true 5 10 | 13 60 77 true 6 10";
  for (const [what, members, go] of [
    ["onReady", "onReady() { this.turn() }", () => {}],
    ["onChange", `trackChanges = ["k"], onChange(e: ChangeEvent) { this.turn() }`, (app) => { app.k = 1; }],
    ["afterSettle", "go() { afterSettle(() => this.turn()) }", (app) => { app.go(); }],
    ["a handler outside a settle", "go() { this.turn() }", (app) => { app.go(); }],
  ]) {
    const app = await build(program(members));
    settle();
    go(app);
    settle();
    assert.equal(app.got, WANT, what);
    assert.equal(app.runCount(), app.ran + 1, `${what}: a formula over all it wrote runs once, when it is done`);
    assert.equal(app.look(), "13 60 77 true 6 60", `${what}: settled, everything is where it ended up`);
    app.discard();
  }
});

await test("a place a handler reads and then assigns is not warned of as one the platform moved", async () => {
  const said = [], was = console.warn;
  console.warn = (...a) => { said.push(String(a[0])); };
  try {
    // (warned of once per class and attribute: a class of its own for each)
    for (const [cls, members, go] of [["Mover", "go() { this.turn() }", (app) => app.go()], ["Follower", `trackChanges = ["k"], onChange(e: ChangeEvent) { this.turn() }`, (app) => { app.k = 1; }]]) {
      const app = await build(`class ${cls} extends View [ ] App [ width = 100, height = 100, k: number = 0, n: number = 0, v: ${cls} [ width = 5, height = { app.n + 5 } ],
        turn() { n = 1; if (this.v.x < 40) this.v.x = 40 }, ${members} ]`);
      settle(); go(app); settle();
      assert.equal(app.v.x, 40);
      assert.deepEqual(said, []);
      app.discard();
    }
  } finally { console.warn = was; }
});

await test("what the runtime writes as a value lands is not taken for the write of a formula running then", async () => {
  // (a row's first read of `pressed`, inside its formula, hands over what landed before it: here the
  // bound that lifts the scale)
  const said = [], was = console.error;
  console.error = (...a) => { said.push(String(a[0])); };
  try {
    const app = await build(`App [ width = 300, height = 300, on: boolean = true, rows: Dataset { { "list": [ { "id": 1 }, { "id": 2 } ] } },
      p: View [ width = 10, height = 10, scale = 1, minScale = { app.on ? 2 : 1 } ],
      list: View [ datapath = { app.rows.value }, View [ datapath = :list[], width = 20, height = 20, fill = { this.pressed ? 0xff0000 : 0x0000ff } ] ] ]`);
    settle();
    assert.deepEqual(said, []);
    assert.equal(app.p.scale, 2);
    app.discard();
  } finally { console.error = was; }
});

await test("a formula that names what a buildWhenShown view holds is current once it is built, however the view arrives", async () => {
  const app = await build(`class Late extends View [ width = 20, height = 20, buildWhenShown = true, inner: View [ width = 7, height = 7 ] ]
    App [ width = 100, height = 100, on: boolean = false, st: boolean = false,
      a: Late [ exists = { app.on } ], box: View [ State [ applied = { app.st }, b: Late [ ] ] ],
      byExists: number = { app.a?.inner?.width ?? -1 }, byState: number = { (app.box as any).b?.inner?.width ?? -1 } ]`);
  settle();
  for (let i = 0; i < 2; i++) {
    app.on = true; app.st = true; settle();
    assert.deepEqual([app.byExists, app.byState], [7, 7]);
    app.on = false; app.st = false; settle();
    assert.deepEqual([app.byExists, app.byState], [-1, -1]);
  }
  app.discard();
});

await test("a discarded node's trackChanges goes with it: no rule stays, however often it is made and discarded", async () => {
  const app = await build(`App [ width = 100, height = 100, on: boolean = false,
    v: View [ exists = { app.on }, n: Node [ open: boolean = false, trackChanges = ["open"], onChange(e: ChangeEvent) { } ], field: TextInput [ ], Button [ label = "Go" ] ] ]`);
  const turn = (times) => { for (let i = 0; i < times; i++) { app.on = true; settle(); app.on = false; settle(); } };
  turn(10);
  const before = kernelStats().live;
  turn(50);
  assert.equal(kernelStats().live, before);
  app.discard();
});

await test("a list's datapath where a class is used replaces the class's own: each row shows its record, and is kept as the list changes", async () => {
  // (the class's own, left standing, had each row show another record than the list gave it: a list
  // knows its rows by what they show, and made them all again at every change)
  for (const own of ["datapath = { app.other.value }", "datapath = :sub"]) for (const policy of ["", ", identityKey = :k"]) {
    const app = await build(`class Line extends View [ height = 20, width = 100%, ${own}, open: boolean = false, says: string = { "" + :k } ]
      App [ width = 200, height = 200, other: Dataset { { "k": "other" } },
        d: Dataset { { "rows": [ { "k": "a", "sub": { "k": "sub a" } }, { "k": "b", "sub": { "k": "sub b" } } ] } },
        list: View [ width = 100%, datapath = { app.d.value }, layout: SimpleLayout [ axis = y ], Line [ datapath = :rows[]${policy} ] ],
        lone: Line [ ] ]`);
    settle();
    const [a, b] = app.list.children;
    assert.deepEqual([a.says, b.says], ["a", "b"], own);
    b.open = true;
    app.d.insert(["rows"], 0, { k: "c" }); settle();
    app.d.set(["rows", 2, "k"], "b2"); settle();
    assert.deepEqual(app.list.children.map((r) => r.says), ["c", "a", "b2"]);
    assert.ok(app.list.children[1] === a && app.list.children[2] === b && b.open, `${own}${policy}: the same views, with their state`);
    app.discard();
  }
  // …and one that windows a list of its own, which looped at boot
  const app = await build(`class Pane extends View [ height = 100, width = 300, scrolls = y, datapath = { app.big.value }, layout: SimpleLayout [ axis = y ],
      View [ datapath = :rows[], virtualize = true, height = 20, width = 100% ] ]
    App [ width = 400, height = 400, big: Dataset { { "rows": [] } },
      d: Dataset [ contents = { ({ panes: [0, 1].map((p) => ({ rows: [...Array(60).keys()].map((i) => ({ n: i })) })) }) } ],
      list: View [ width = 100%, datapath = { app.d.value }, layout: SimpleLayout [ axis = y ], Pane [ datapath = :panes[] ] ] ]`);
  settle();
  const held = app.list.children.map((p) => p.children.length);
  assert.ok(held.length === 2 && held.every((n) => n > 4 && n < 60), `each windows its record's rows (${held})`);
  app.discard();
});

await test("every pointer event carries both frames — local x/y through the view's transform, rootX/rootY, and deltaX/deltaY since the press", async () => {
  const app = buildProgram(await compiled(`App [ width = 400, height = 300,
    got: object = null,
    plain: View [ x = 100, y = 50, width = 80, height = 40,
      onPointerMove(e: PointerEvent) { parent.got = e }, onPointerDown(e: PointerEvent) { parent.got = e } ],
    turned: View [ x = 200, y = 100, width = 100, height = 100, scale = 2, rotation = 90,
      onPointerMove(e: PointerEvent) { parent.got = e } ] ]`));
  settle();
  const sinkOf = (v) => v.$inputSink();
  sinkOf(app.plain)("pointerDown", 120, 60, { deltaX: 0, deltaY: 0 });
  assert.deepEqual([app.got.x, app.got.y, app.got.rootX, app.got.rootY, app.got.deltaX, app.got.deltaY], [20, 10, 120, 60, 0, 0], "a press: local and root");
  sinkOf(app.plain)("pointerMove", 150, 90, { deltaX: 30, deltaY: 30 });
  assert.deepEqual([app.got.x, app.got.y, app.got.rootX, app.got.rootY, app.got.deltaX, app.got.deltaY], [50, 40, 150, 90, 30, 30],
    "a move is LOCAL now, beside its root point and its movement since the press");
  // the centre of a scaled, rotated view is still its local centre; a point
  // 20 root px to the right of it is 10 local px along the view's own y (rotated 90°)
  const c = app.turned.rootBounds();
  const cx = c.x + c.width / 2, cy = c.y + c.height / 2;
  sinkOf(app.turned)("pointerMove", cx, cy);
  assert.ok(Math.abs(app.got.x - 50) < 1e-6 && Math.abs(app.got.y - 50) < 1e-6, `the centre is local (50, 50), got (${app.got.x}, ${app.got.y})`);
  sinkOf(app.turned)("pointerMove", cx + 20, cy);
  assert.ok(Math.abs(app.got.x - 50) < 1e-6 && Math.abs(app.got.y - 40) < 1e-6, `through the whole transform, got (${app.got.x}, ${app.got.y})`);
  assert.equal(app.got.deltaX, 0, "no press, no movement");
  app.discard();
});

await test("a dragged view sizes its container from where it was picked up — no growth, no collapse — until the release", async () => {
  const app = buildProgram(await compiled(`App [ width = 400, height = 300,
    box: View [ width = 200,
      View [ width = 200, height = 100 ],
      card: View [ y = 100, width = 80, height = 50,
        sy: number = 0,
        onDragStart(e: PointerEvent) { this.sy = this.y },
        onDrag(e: PointerEvent) { this.y = this.sy + e.deltaY },
        onDragEnd(e: DragEndEvent) { this.y = 60 } ] ] ]`));
  settle();
  const sink = app.box.card.$inputSink();
  assert.equal(app.box.contentHeight, 150, "before: the card's bottom");
  sink("dragStart", 10, 110, { deltaX: 0, deltaY: 0 });
  sink("drag", 10, 410, { deltaX: 0, deltaY: 300 }); settle();
  assert.equal(app.box.card.y, 400, "the card follows the hand");
  assert.equal(app.box.contentHeight, 150, "dragged far below: the box does not grow after it");
  sink("drag", 10, 10, { deltaX: 0, deltaY: -100 }); settle();
  assert.equal(app.box.contentHeight, 150, "dragged up: the box does not collapse under it");
  sink("dragEnd", 10, 10, { canceled: false, deltaX: 0, deltaY: -100 }); settle();
  assert.equal(app.box.contentHeight, 110, "the drop counts: the card's new bottom");
  app.discard();
});

await test("a datapath { } that is a literal is refused in the source — no Dataset holds a fresh value", async () => {
  for (const lit of ["[1, 2, 3]", "{ rows: [] }", "[]"]) {
    const r = await compile(`App [ row: View [ datapath = { ${lit} }, Text [ text = "x" ] ] ]`);
    const e = (r.errors ?? []).find((x) => x.code === "DECLARE3006");
    assert.ok(e, lit);
    assert.match(e.message, /this value is in none/);
  }
  const ok = await compile(`App [ d: Dataset { { "rows": [ { "n": 1 } ] } }, row: View [ datapath = { [app.d.value][0] }, View [ datapath = :rows[], width = { :n } ] ] ]`);
  assert.equal((ok.errors ?? []).filter((x) => x.code === "DECLARE3006").length, 0, "an expression that starts with [ is not a literal");
});

await test("a word kept in a local before it is passed is said plainly, with the language's two fixes", async () => {
  const style = await compile(`App [ width = 100, height = 100, v: View [ width = 100, height = 100,
    draw(d: DrawContext) { const tag = { fontSize: 12, fontWeight: "semibold" }; d.fillText("x", 0, 10, tag) } ] ]`);
  const e = (style.errors ?? []).find((x) => x.code === "DECLARE6001");
  assert.ok(e, "refused");
  assert.match(e.message, /a FontWeight is one of a fixed set of words/);
  assert.match(e.message, /class Tag extends Style \[ fontWeight = semibold \]/, "names a style class");
  const word = await compile(`App [ width = 100, height = 100, turn(a: LayoutAxis) { }, onClick() { const o = { a: "x" }; turn(o.a) } ]`);
  const w = (word.errors ?? []).find((x) => x.code === "DECLARE6001");
  assert.match(w.message, /a LayoutAxis is one of a fixed set of words/);
  assert.ok(!/style Tag/.test(w.message), "the style advice only where a text style is meant");
  const fine = await compile(`class Tag extends Style [ fontSize = 12, fontWeight = semibold ]
    App [ width = 100, height = 100, tag: Tag [ ], v: View [ width = 100, height = 100,
      draw(d: DrawContext) { d.fillText("x", 0, 10, app.tag); d.fillText("y", 0, 30, { fontWeight: "semibold" }) } ] ]`);
  assert.deepEqual((fine.errors ?? []).map((x) => x.message), [], "both fixes check");
});

await test("a declared name TypeScript's standard library holds as a value is said plainly, at the declaration, with a rename", async () => {
  for (const [src, kind, name] of [
    [`class Map extends View [ n: number = 0 ]\nApp [ m: Map [ ], onClick() { m.n = 1 } ]`, "class", "Map"],
    [`schema Date [ id: string ]\nApp [ onClick() { const n = 1 } ]`, "schema", "Date"],
  ]) {
    const r = await compile(src);
    const e = (r.errors ?? []).find((x) => x.code === "DECLARE4015");
    assert.ok(e, `${kind} ${name} is reported`);
    assert.match(e.message, new RegExp(`${kind} ${name} takes a name TypeScript's standard library already declares \\(lib\\.[a-z0-9.]+\\.d\\.ts\\) — in a \\{ \\} body '${name}' is that built-in`));
    assert.match(e.message, new RegExp(`Rename yours, as 'My${name}'`));
    assert.equal(e.pos?.line, 1, "at the declaration");
  }
  const clean = await compile(`class Choice extends View [ on: boolean = false ]\nApp [ c: Choice [ ], flip(v: Choice) { v.on = !v.on }, onClick() { flip(c) } ]`);
  assert.deepEqual((clean.errors ?? []).map((x) => x.message), [], "a free name");
});

await test("a declared name TypeScript's standard library holds only as a type (Pick, Record) is the program's", async () => {
  // Cadence runs 30 and 32 met `class Pick` refused: the program's classes
  // shared one scope with the library. They are declared in their own now, so
  // the program's name shadows the library's type, in bodies and signatures.
  const r = await compile(`class Pick extends View [ on: boolean = false, label: string = "",
    opacity = { label == "" ? 0.5 : 1 } ]
schema Record [ id: string ]
App [ width = 100, height = 100, p: Pick [ label = "a" ], rec: Record? = null,
  flip(v: Pick) { v.on = !v.on; if (v instanceof Pick) v.label = "b" },
  onClick() { flip(p); const o: Partial<{ a: number }> = {} } ]`);
  assert.deepEqual((r.errors ?? []).map((x) => x.message), [], "compiles");
  const app = settleHeadless(r.program);
  assert.equal(app.p.opacity, 1, "the class's body runs");
  app.flip(app.p); settle();
  assert.equal(app.p.on, true);
  assert.equal(app.p.label, "b", "instanceof the program's Pick");
  // still checked against the program's class, and said in its name (no `$P.`)
  const bad = await compile(`class Pick extends View [ on: boolean = false ]\nApp [ p: Pick [ ], onClick() {\n    p.onn = true } ]`);
  const e = (bad.errors ?? []).find((x) => x.code === "DECLARE6001");
  assert.match(e?.message ?? "", /'onn' is not a member of Pick/);
  assert.ok(!/\$P/.test(e.message), "the namespace stays the scaffold's");
  assert.equal(e.pos?.line, 3); assert.equal(e.pos?.col, 7, "at the member");
});

await test("a declared attribute whose name is held offers both repairs: set it, or a name of one's own", async () => {
  // Cadence run 32: `scale: number = 1` on a class was told only to set View's scale
  const r = await compile(`class DayBar extends View [ scale: number = 1 ]\nApp [ DayBar [ ] ]`);
  const e = (r.errors ?? []).find((x) => /already has an attribute 'scale'/.test(x.message));
  assert.match(e?.message ?? "", /write 'scale = …' to set the existing one, or, for one of your own, name it otherwise, e\.g\. 'barScale'/);
});

await test("a declared name one of Declare's own types already holds is said plainly, at the declaration, with the app's rename", async () => {
  // (the rename pass freed the broad names these cases first hit — Backdrop,
  // Outline, Process; the collision is the same with the names now held)
  for (const [src, kind, name] of [
    [`class VisualFilter extends View [ height = { this.$root.height }, tint: number = 1 ]\nApp [ b: VisualFilter [ ] ]`, "class", "VisualFilter"],
    [`schema BoxStroke [ wide: number ]\nApp [ onClick() { const n = 1 } ]`, "schema", "BoxStroke"],
    [`class Color extends View [ tint: number = 1 ]\nApp [ c: Color [ ], onClick() { c.tint = 2 } ]`, "class", "Color"],
    // a word list
    [`class AnimatorOrder extends View [ tint: number = 1 ]\nApp [ p: AnimatorOrder [ ], onClick() { p.tint = 2 } ]`, "class", "AnimatorOrder"],
    // a value enum the library's own attributes are typed by: refused at the
    // declaration, not as "SimpleLayout.axis expects a LayoutAxis" inside library files
    [`class LayoutAxis extends View [ tint: number = 1 ]\nApp [ layout: SimpleLayout [ axis = y ], p: LayoutAxis [ ], onClick() { p.tint = 2 } ]`, "class", "LayoutAxis"],
  ]) {
    const r = await compile(src, { mainId: "apps/cadence.declare" });
    const e = (r.errors ?? []).find((x) => x.code === "DECLARE4015");
    assert.ok(e, `${kind} ${name} is reported`);
    assert.match(e.message, new RegExp(`${kind} ${name} takes the name of (one of Declare's own types|Declare's ${name} [a-z ]+).* \\(npx declare-help ${name} says what it is\\)`));
    assert.match(e.message, new RegExp(`Rename yours, as 'Cadence${name}'`), "the app's name as the prefix");
    assert.equal(e.pos?.line, 1, "at the declaration");
    assert.ok(!(r.errors ?? []).some((x) => /expects a/.test(x.message)), `${name}: nothing reported against the library's own attributes`);
  }
});

await test("a constraint whose decisions tangle is warned of (DECLARE4025); the guide's own shapes are not", async () => {
  const warned = async (body) => {
    const r = await compile(`App [ width = 100, height = 100, a: boolean = true, b: boolean = false, c: boolean = true, d: boolean = false,
      k: string = "x", n: number = { ${body} } ]`);
    return (r.warnings ?? []).some((w) => w.code === "DECLARE4025");
  };
  assert.equal(await warned(`app.k == "x" ? 1 : app.k == "y" ? 2 : app.k == "z" ? 3 : 4`), true, "three nested choices");
  assert.equal(await warned(`app.k != "a" && app.k != "b" && app.k != "c" && app.k != "d" ? 1 : 0`), true, "one condition of four parts");
  assert.equal(await warned(`app.a && app.b && !app.c && app.d ? 1 : 0`), false, "four parts already named facts: naming them is done");
  assert.equal(await warned(`app.a ? 1 : app.b ? 2 : 3`), false, "two levels — the pressed/hovered idiom");
  assert.equal(await warned(`app.a && app.b && (app.c || app.d) ? 1 : 0`), false, "three parts, one of them a bracketed either");
  assert.equal(await warned(`({ x: 1, y: 2, z: 3 } as Record<string, number>)[app.k] ?? 4`), false, "a lookup");
  assert.equal(await warned(`[1, 2].map((v) => v == 1 ? 1 : v == 2 ? 2 : v == 3 ? 3 : 4)[0]`), false, "a callback inside the body is its own matter");
});

await test("an App mounting into a known host reads its width from the first evaluation — and keeps a size of its own", async () => {
  const { withStartingHost } = await import("../runtime/dist/starting-host.js");
  const host = { width: 1440, height: 900 };
  const follow = await compiled(`${TALLY}App [ seen: number = { (note("__w", app.width), app.width) }, Text [ text = "x" ] ]`);
  const lit = await compiled(`App [ width = 800, Text [ text = "x" ] ]`);
  const bnd = await compiled(`App [ k: number = 320, width = { app.k * 2 }, Text [ text = "x" ] ]`);
  globalThis.__w = [];
  const follows = withStartingHost(host, () => buildProgram(follow));
  assert.deepEqual(globalThis.__w, [1440], "the first evaluation saw the host's width, not 0");
  assert.deepEqual([follows.width, follows.height], [1440, 900]);
  assert.equal(withStartingHost(host, () => buildProgram(lit)).width, 800, "a literal width is the App's own");
  assert.equal(withStartingHost(host, () => buildProgram(bnd)).width, 640, "a bound width is the App's own");
});

await test("an App's unset height is its host's, not its children's: a row's stretch fills the window (Ledger run 9)", async () => {
  const { withStartingHost } = await import("../runtime/dist/starting-host.js");
  const host = { width: 390, height: 844 };
  const p = await compiled(`App [ layout: SimpleLayout [ axis = x, align = stretch ], scrolls = none,
    main: View [ flexes = true, layout: SimpleLayout [ axis = y, align = stretch ],
        head: View [ height = 50 ],
        body: View [ flexes = true ] ] ]`);
  const app = withStartingHost(host, () => buildProgram(p));
  assert.equal(app.height, 844);
  assert.equal(app.main.height, 844, "the pane stretches to the App, not to its own tallest child");
  assert.equal(app.main.body.height, 794, "…so its flexing body takes the rest");
});

await test("a paint written by name in a signature may be none: -> Stroke and -> Shadow return null, as Color does", async () => {
  const r = await compile(`App [ width = 100, height = 100, on: boolean = false,
    outline(w: number) -> Stroke { return w <= 0 ? null : Stroke(w, 0x112233) },
    lift() -> Shadow { return app.on ? Shadow(0, 2, 4, 0x00000033) : null },
    tint() -> Color { return app.on ? 0x112233 : null },
    View [ width = 10, height = 10, stroke = { app.outline(1) }, shadow = { app.lift() } ] ]`);
  assert.deepEqual(r.errors, [], r.report);
});

await test("`T?` in a body is Declare's \"a T, or null\", as in a declaration — checked, stripped, and run", async () => {
  const src = `schema Choice [ id: string ]
  App [ width = 100, height = 100, n: number = -1, got: string = "",
    pick(v: object) {
      const c = v as Choice?;
      let k: number? = null
      if (c != null) k = c.id.length
      const t = (v as boolean) ? 1 : 2
      const pair: [string, number?] = ["x"]
      app.n = (k ?? 0) * 10 + t + pair.length
      app.got = c?.id ?? ""
      } ]`;
  const r = await compile(src);
  assert.deepEqual(r.errors, [], r.report);
  const app = buildProgram(await compiled(src));
  app.pick({ id: "abc" });
  assert.deepEqual([app.n, app.got], [32, "abc"], "the cast and the local ran as JavaScript, their types stripped with the '?'");
  // still checked: a T? may be null, and undefined is not null
  const absent = await compile(`schema Choice [ id: string ]
  App [ width = 100, height = 100, s: string = "",
    a(v: object) { const c = v as Choice?; app.s = c.id },
    b(v: object) { const c = v as Choice?; const k: string? = c?.id; app.s = k ?? "" } ]`);
  assert.match(absent.report, /'c' may be absent here/, absent.report);
  assert.match(absent.report, /gives undefined \(as \?\. and a missing field do\)[^\n]*\?\? null/, absent.report);
  // TypeScript's own parse: `as T?` ending a line, the next beginning with a name,
  // reads as the start of a ? : — said exactly, with the two ways to write it
  const lineEnd = await compile(`schema Choice [ id: string ]
  App [ width = 100, height = 100, s: string = "",
    a(v: object) {
      const c = v as Choice?
      app.s = c?.id ?? ""
      } ]`);
  assert.match(lineEnd.report, /'as T\?' at the end of a line reads as the start of a \? :[^\n]*end that line with ;/, lineEnd.report);
});

await test("the report tells one code's advice once: a later site keeps what is particular to it and points back", async () => {
  const r = await compile(`App [ width = 100, height = 100, a: boolean = true, b: boolean = false, c: boolean = true, d: boolean = false,
    k: string = "x",
    n: number = { app.k != "a" && app.k != "b" && app.k != "c" && app.k != "d" ? 1 : 0 },
    m: number = { app.k != "d" && app.k != "c" && app.k != "b" && app.k != "a" ? 1 : 0 } ]`);
  const lines = r.report.split("\n").filter((l) => l.includes("[DECLARE4025]"));
  assert.equal(lines.length, 2, r.report);
  assert.match(lines[0], /n decides on one condition of 4 parts — give the facts it decides on names of their own/, "the first is told in full");
  assert.match(lines[1], /^warning: m decides on one condition of 4 parts — the same advice as above \[DECLARE4025\]/, "the second points back");
  assert.equal((r.warnings ?? []).filter((w) => w.code === "DECLARE4025").every((w) => /give the facts/.test(w.message)), true, "the diagnostics themselves keep their advice");
});

await test("check(): a child may not take the name of one of the runtime's own members — a field or a method", () => {
  for (const name of ["demoSources", "viewAt", "scrollTo"]) {
    const errs = check(parse(`App [ ${name}: View [ width = 10 ] ]`));
    assert.equal(errs.length, 1, name);
    assert.match(errs[0].message, new RegExp(`'${name}' is a member of the running App \\(the runtime's own\\)`));
  }
  // the runtime's plumbing wears `$` names, so the plain words stay the author's
  for (const name of ["surface", "backend", "attach", "drawing", "flush", "travelHost", "maskUsers", "pendingNav", "visX"]) {
    assert.deepEqual(check(parse(`App [ ${name}: View [ width = 10 ] ]`)), [], name);
  }
  assert.deepEqual(check(parse(`App [ strip: View [ width = 10 ] ]`)), [], "a free name");
  assert.match(check(parse(`App [ parent: View [ width = 10 ] ]`))[0].message, /reserved word \(language §3/, "the sharper message still wins for a reserved word");
});

await test("check(): a Spring on a slot its view binds is refused, naming 'to'; an Animator's slide over a bound slot is not", () => {
  for (const [bound, form] of [["{ parent.w }", "a { }"], ["50%", "a percent"]]) {
    const errs = check(parse(`App [ w: number = 5, v: View [ x = ${bound}, Spring [ attribute = x ] ] ]`));
    assert.equal(errs.length, 1, form);
    assert.equal(errs[0].code, "DECLARE2005");
    assert.match(errs[0].message, /v\.x is bound by a constraint, so this Spring cannot drive it/);
    assert.match(errs[0].message, /Spring \[ attribute = x, to = \{ … \} \]/, "the fix is named");
  }
  assert.equal(check(parse(`App [ w: number = 5, v: View [ x = { parent.w }, Spring [ attribute = x, to = { parent.w * 2 } ] ] ]`)).length, 1, "a Spring's own `to` does not release the bound slot");
  assert.deepEqual(check(parse(`App [ w: number = 5, v: View [ x = 0, Spring [ attribute = x, to = { parent.w } ] ] ]`)), [], "the working form");
  assert.deepEqual(check(parse(`App [ w: number = 5, v: View [ x = { parent.w }, a: Animator [ attribute = x, to = 80, duration = 200 ] ] ]`)), [],
    "an Animator takes a bound slot for its run and the constraint takes it back — the LZX slide");
});

await test("check(): a state overrides its view's declared slots, never a provided value", () => {
  const errs = check(parse(`App [ on: boolean = false, v: View [ width = 10, State [ applied = { app.on }, fontWeight = bold ] ] ]`));
  assert.equal(errs.length, 1);
  assert.match(errs[0].message, /State\.fontWeight: a state override sets a declared attribute of the view, not a provided value/);
  assert.deepEqual(check(parse(`App [ on: boolean = false, v: View [ width = 10, State [ applied = { app.on }, width = 20 ] ] ]`)), [], "a declared slot");
  assert.deepEqual(check(parse(`App [ on: boolean = false, t: Text [ text = "a", State [ applied = { app.on }, fontWeight = bold ] ] ]`)), [], "a slot the view declares itself");
});

await test("check() reports EVERY error, in source order, each positioned", () => {
  const src = `App [ width="wide", zap=1,
  Widget [ x=1 ],
  View [ fill=whit, visible=maybe ] ]`;
  const errors = check(parse(src));
  assert.equal(errors.length, 5);
  assert.match(errors[0].message, /App\.width expects a Length/);
  assert.match(errors[1].message, /App has no attribute 'zap'/);
  assert.match(errors[2].message, /unknown class 'Widget'/);
  assert.match(errors[3].message, /not a CSS color name/);
  assert.match(errors[4].message, /View\.visible expects a boolean \(true or false\), got 'maybe'/);
  assert.deepEqual(errors.map((e) => e.pos.line), [1, 1, 2, 3, 3]);
  assert.equal(errors[2].pos.col, 3);
});

await test("check() flags a duplicate attribute, pointing at both sets", () => {
  const [err] = check(parse("View [ width=1, width=2 ]"));
  assert.match(err.message, /View\.width is set twice \(first set at line 1, col 8\)/);
  assert.equal(err.pos.col, 17);
});

await test("check() is immune to Object.prototype name collisions", () => {
  // `toString`/`constructor` must not resolve through the schema/table
  // prototypes — a latent R0 bug, pinned here.
  const [attrErr] = check(parse("View [ toString=1 ]"));
  assert.match(attrErr.message, /View has no attribute 'toString'/);
  const [tagErr] = check(parse("constructor [ ]"));
  assert.match(tagErr.message, /unknown class 'constructor'/);
  const [colorErr] = check(parse("View [ fill=constructor ]"));
  assert.match(colorErr.message, /'constructor' \(not a CSS color name\)/);
});

// ── schemas: inheritance + the R6 plug-in shape ─────────────────────────────

// A hand-built two-level schema — schemas are pure data, so a user class at
// R6 is exactly this: a new record whose `base` points at its parent's.
const BaseSchema = {
  name: "Base",
  base: null,
  attrs: { title: { kind: "string" }, align: enumType("Align", "left", "center", "right") },
};
const DerivedSchema = { name: "Derived", base: BaseSchema, attrs: { pad: { kind: "number" } } };

await test("attrType() walks the inheritance chain", () => {
  assert.equal(attrType(DerivedSchema, "pad").kind, "number");
  assert.equal(attrType(DerivedSchema, "title").kind, "string");
  assert.equal(attrType(DerivedSchema, "align").kind, "enum");
  assert.equal(attrType(DerivedSchema, "nope"), null);
});

await test("checkAttr() covers string and enum types through a schema", () => {
  const ok = checkAttr(DerivedSchema, attrOf('X [ align=center ]'));
  assert.deepEqual(ok, { ok: true, value: "center" });
  const str = checkAttr(DerivedSchema, attrOf('X [ title="hi" ]'));
  assert.deepEqual(str, { ok: true, value: "hi" });

  const bad = checkAttr(DerivedSchema, attrOf("X [ align=middle ]"));
  assert.match(bad.error.message, /Derived\.align expects an? Align \(one of left \| center \| right\), got 'middle'/);
  const badStr = checkAttr(DerivedSchema, attrOf("X [ title=42 ]"));
  assert.match(badStr.error.message, /Derived\.title expects a string, got the number 42/);
});

await test("coerce() maps each literal to its typed value", () => {
  const lit = (src) => attrOf(`X [ a=${src} ]`).value;
  assert.deepEqual(coerce({ kind: "length" }, lit("80")), { ok: true, value: 80 });
  assert.deepEqual(coerce({ kind: "length" }, lit("50%")), { ok: true, value: { percent: 50 } });
  assert.deepEqual(coerce({ kind: "number" }, lit("0.5")), { ok: true, value: 0.5 });
  assert.deepEqual(coerce({ kind: "boolean" }, lit("false")), { ok: true, value: false });
  assert.deepEqual(coerce({ kind: "string" }, lit('"hi"')), { ok: true, value: "hi" });
  assert.deepEqual(coerce({ kind: "color" }, lit("#0f0")), { ok: true, value: 0x00ff00 });
  assert.deepEqual(coerce({ kind: "color" }, lit("0xFF0000")), { ok: true, value: 0xff0000 });
  assert.deepEqual(coerce({ kind: "color" }, lit("null")), { ok: true, value: null });
});

// ── compile, then buildProgram(): end to end ────────────────────────────────

await test("buildProgram() makes a typed tree with coerced attributes", async () => {
  const app = buildProgram(await compiled(SAMPLE));
  assert.ok(app instanceof App);
  assert.equal(app.width, 240);
  assert.equal(app.height, 160);
  assert.equal(app.fill, 0x1e3a49);
  assert.equal(app.children.length, 1);

  const child = app.children[0];
  assert.ok(child instanceof View);
  assert.equal(child.x, 20);
  assert.equal(child.y, 20);
  assert.equal(child.width, 80);
  assert.equal(child.height, 60);
  assert.equal(child.fill, 0xffffff);
  assert.equal(child.parent, app);
});

await test("DOMIsland — a foreign-content island: a View sized by constraints, carrying a slot", async () => {
  const app = buildProgram(await compiled(`App [ w: number = 200,
    island: DOMIsland [ x = 20, y = 10, width = { parent.w }, height = 120, slot = "edit:reactivity" ] ]`));
  const island = app.children[0];
  assert.ok(island instanceof DOMIsland);
  assert.ok(island instanceof View);          // it lays out and constrains like any view
  assert.equal(island.slot, "edit:reactivity");
  assert.equal(island.width, 200);            // driven by the constraint on parent.w
  assert.equal(island.height, 120);
  app.w = 340;                                 // the box follows Declare's constraints
  settle();
  assert.equal(island.width, 340);
});

await test("App fills its host by default: unset width/height follow hostWidth/hostHeight, reactively", async () => {
  // A child would make a plain view auto-size to CONTENT (40+10); the App
  // retargets auto-extent to its host instead. (hostWidth is the runtime-fed
  // enclosing extent — read-only to user code, but the runtime writes it here
  // exactly as index.ts does.)
  const app = buildProgram(await compiled(`App [ View [ x = 10, y = 10, width = 40, height = 20 ] ]`));
  app.$attach(mockBackend([]), null);           // installs App.bindExtent (host-tracking derive)
  app.hostWidth = 500; app.hostHeight = 360;
  settle();
  assert.equal(app.width, 500, "unset width follows hostWidth, not content (50)");
  assert.equal(app.height, 360, "unset height follows hostHeight");
  app.hostWidth = 720;                          // reactive: a resize moves it
  settle();
  assert.equal(app.width, 720, "width tracks hostWidth on resize");

  // An explicit size still wins — the derive is skipped for a set slot.
  const fixed = buildProgram(await compiled(`App [ width = 480, height = 320, View [ width = 40 ] ]`));
  fixed.$attach(mockBackend([]), null);
  fixed.hostWidth = 500; fixed.hostHeight = 500;
  settle();
  assert.equal(fixed.width, 480, "an explicit width overrides the host default");
  assert.equal(fixed.height, 320, "an explicit height overrides the host default");
});

await test("App minWidth/minHeight floor the auto-extent; the host can go narrower, the app holds", async () => {
  const app = buildProgram(await compiled(`App [ minWidth = 600, minHeight = 400 ]`));
  app.$attach(mockBackend([]), null);
  app.hostWidth = 900; app.hostHeight = 700;    // roomy host: floors are moot
  settle();
  assert.equal(app.width, 900, "above the floor, width follows the host");
  assert.equal(app.height, 700, "above the floor, height follows the host");
  app.hostWidth = 420; app.hostHeight = 300;    // narrow host: the app holds its floor
  settle();
  assert.equal(app.width, 600, "below the floor, width holds minWidth");
  assert.equal(app.height, 400, "below the floor, height holds minHeight");
  app.hostWidth = 800;                          // back out: follows the host again
  settle();
  assert.equal(app.width, 800, "the floor releases as the host widens");
  assert.equal(app.height, 400, "the other axis stays floored independently");
});

await test("buildProgram() coerces every color literal form (case-insensitive names)", async () => {
  const app = buildProgram(await compiled(`App [ fill=Navy,
    View [ fill=#0f0 ], View [ fill=0xff0000 ], View [ fill=null ] ]`));
  assert.equal(app.fill, 0x000080);
  assert.deepEqual(app.children.map((c) => c.fill), [0x00ff00, 0xff0000, null]);
});

await test("buildProgram() raises every check error as one DeclareErrors", async () => {
  await assert.rejects(async () => build('App [ width="wide", View [ visible=1 ] ]'), (e) => {
    assert.ok(e instanceof DeclareErrors);
    assert.ok(e instanceof DeclareError); // catchable as the base type
    assert.equal(e.errors.length, 2);
    assert.match(e.message, /^2 errors:\n/);
    assert.match(e.message, /App\.width expects a Length/);
    assert.match(e.message, /View\.visible expects a boolean/);
    return true;
  });
});

await test("buildProgram() with a single error reads as that error", async () => {
  await assert.rejects(async () => build("App [ zap=1 ]"), (e) => {
    assert.ok(e instanceof DeclareErrors);
    assert.match(e.message, /^App has no attribute 'zap' \(line 1, col 7\)$/);
    return true;
  });
});

await test("buildProgram() requires the root to be App", async () => {
  await assert.rejects(async () => build("View [ width=1 ]"), /root must be 'App/);
});

await test("a percent resolves against the parent; the root has none (R4)", async () => {
  // an App is always the root, so the checker says it, before the program is started
  assert.match(check(parse("App [ width=50% ]"))[0].message, /App\.width = 50%: the App has no parent to be a part of — leave width out, and the App fills the window \(line 1, col 13\)/);
  const app = buildProgram(await compiled("App [ width=200, height=80, View [ width=50%, height=25%, x=10% ] ]"));
  const child = app.children[0];
  assert.equal(child.width, 100, "50% of parent width");
  assert.equal(child.height, 20, "25% of parent height");
  assert.equal(child.x, 20, "x resolves against the parent's width axis");
});

await test("instantiate() on an unchecked tree still fails soundly (first error)", () => {
  assert.throws(() => instantiate(parse("Widget [ ]")), /unknown class 'Widget'/);
  assert.throws(() => instantiate(parse("View [ visible=1 ]")), /View\.visible expects a boolean/);
});

// ── the Color vocabulary ────────────────────────────────────────────────────

await test("CSS_COLORS is the full 148-keyword CSS named-color set", () => {
  assert.equal(Object.keys(CSS_COLORS).length, 148);
  assert.equal(CSS_COLORS.aliceblue, 0xf0f8ff);
  assert.equal(CSS_COLORS.rebeccapurple, 0x663399);
  assert.equal(CSS_COLORS.yellowgreen, 0x9acd32);
  assert.equal(CSS_COLORS.grey, CSS_COLORS.gray);
  assert.equal(CSS_COLORS.transparent, undefined); // "no color" is `null`
});

await test("colorToCss reads a hex string and refuses any other string LOUDLY, not silently", () => {
  // A string reaching the paint seam with no color slot's write in between: a
  // hex string is read; anything else would be CSS the browser discards with no
  // error anywhere, so it paints nothing and says so once.
  const said = [];
  const orig = console.error;
  console.error = (...a) => said.push(a.join(" "));
  try {
    assert.equal(colorToCss("#87CEEB"), "#87ceeb");
    assert.equal(colorToCss("tomato"), "transparent");
    assert.equal(colorToCss("tomato"), "transparent");   // second time stays quiet
  } finally { console.error = orig; }
  assert.equal(said.length, 1, "one warning per distinct bad value");
  assert.ok(said[0].includes("#RRGGBB"), "the fix is named: " + said[0]);
});

await test("colorToCss renders a Color as CSS", () => {
  assert.equal(colorToCss(0x1e3a49), "#1e3a49");
  assert.equal(colorToCss(null), "transparent");
});

// ── R3: Text and Image, typed and instantiated ──────────────────────────────

await test("check() accepts Text and Image with all their attributes", () => {
  const src = `App [ width=240, height=160,
    Text [ x=10, y=10, text="hi", textColor=navy, fontSize=20, fontFamily="Arial", fontWeight=bold ],
    Image [ x=10, y=40, width=40, height=24, source="a.png", fit=both ] ]`;
  assert.deepEqual(check(parse(src)), []);
});

await test("Text and Image inherit View's schema (x/y/clip/…)", () => {
  assert.deepEqual(check(parse('Text [ x=1, opacity=0.5, clip="M0 0 L9 0 L9 9 Z" ]')), []);
  assert.deepEqual(check(parse("Image [ visible=false, fill=teal ]")), []);
});

await test("Image: cover/contain accepted, natural dimensions read-only (assessment 1.1, 2026-08-06)", async () => {
  const r = await compile(`App [ width = 200, height = 200,
    pic: Image [ width = 100, height = 60, fit = cover, source = "x.png" ],
    ratio: number = { app.pic.naturalWidth > 0 ? app.pic.naturalHeight / app.pic.naturalWidth : 0 },
  ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.pic.fit, "cover");
    assert.equal(app.pic.naturalWidth, 0, "0 until loaded (headless never loads)");
    assert.equal(app.ratio, 0, "derives read the honest zero");
  } finally {
    app.discard();
  }
  const bad = await compile("App [ width = 10, p: Image [ naturalWidth = 5 ] ]", {});
  assert.match(bad.errors.map((e) => e.message).join("; "), /naturalWidth.*read-only|read-only.*naturalWidth/i);
});

await test("check() rejects bad Text/Image values with pointed messages", () => {
  const cases = [
    ["Text [ fontWeight=heavy ]", /Text\.fontWeight expects a FontWeight \(one of .*\bmedium\b.*\bbold\b.*\), got 'heavy'/],
    ["Text [ text=42 ]", /Text\.text expects a string, got the number 42/],
    ['Text [ fontSize="big" ]', /Text\.fontSize expects a number, got the string "big"/],
    ["Image [ fit=sideways ]", /Image\.fit expects an ImageFit \(one of none \| width \| height \| both \| cover \| contain\), got 'sideways'/],
    ["Image [ source=7 ]", /Image\.source expects a string, got the number 7/],
  ];
  for (const [src, want] of cases) {
    const errors = check(parse(src));
    assert.equal(errors.length, 1, src);
    assert.match(errors[0].message, want);
  }
});

await test("buildProgram() instantiates Text/Image with coerced fields and defaults", async () => {
  const app = buildProgram(await compiled(`App [ width=800, height=10,
    Text [ text="hello", textColor=#FFE28A, fontSize=20, fontWeight=bold, fontFamily="Arial" ],
    Image [ source="a.png", fit=width ],
    Text [ ], Image [ ] ]`));
  const [t, i, t2, i2] = app.children;
  assert.ok(t instanceof Text && t instanceof View);
  assert.equal(t.text, "hello");
  assert.equal(t.textColor, 0xffe28a);
  assert.equal(t.fontSize, 20);
  assert.equal(t.fontWeight, "bold");
  assert.ok(i instanceof Image && i instanceof View);
  assert.equal(i.source, "a.png");
  assert.equal(i.fit, "width");
  assert.equal(i.loaded, false);
  // Defaults: the theme's body text (the house look's: 13, its interface face, its text color,
  // regular), and an unstretched image.
  assert.deepEqual(
    [t2.text, t2.textColor, t2.fontSize, t2.fontFamily, t2.fontWeight],
    ["", 0x1B2733, 13, "system-ui, -apple-system, Segoe UI, Roboto, sans-serif", "regular"]
  );
  assert.deepEqual([i2.source, i2.fit], ["", "none"]);
});

// ── R3: the ClipPath value type (clip) ─────────────────────────────────────────

await test("check() accepts clip path data on any view, and null", () => {
  assert.deepEqual(check(parse('View [ clip="M0 0 L80 0 L40 60 Z" ]')), []);
  assert.deepEqual(check(parse('App [ clip="m 10,5 h60 v50 c1 2 3 4 5 6 z" ]')), []);
  assert.deepEqual(check(parse("View [ clip=null ]")), []);
});

await test("check() rejects malformed path data, saying what is wrong", () => {
  const cases = [
    ["View [ clip=42 ]", /View\.clip expects a ClipPath \(SVG path data in a string, like "M0 0 L80 0 L40 60 Z", or null\), got the number 42/],
    ['View [ clip="" ]', /got the string "" \(an empty path\)/],
    ['View [ clip="L10 10" ]', /\(a path starts with M or m, not 'L'\)/],
    ['View [ clip="M0 0 L10" ]', /\('L' expects 2 numbers per segment \(character 9\)\)/],
    ['View [ clip="M0 0 X10 10" ]', /\('X' is not a path command \(character 6\)\)/],
  ];
  for (const [src, want] of cases) {
    const errors = check(parse(src));
    assert.equal(errors.length, 1, src);
    assert.match(errors[0].message, want);
  }
});

await test("validatePathData handles repeats, signs, decimals, exponents", () => {
  assert.equal(validatePathData("M0 0 L10 0 20 10 30 0 Z"), null); // implicit repeat
  assert.equal(validatePathData("M-1.5,.5 a25,25 -30 0,1 50,-25"), null);
  assert.equal(validatePathData("M1e2 1E-2 L3 4"), null);
  assert.match(validatePathData("M0 0 Z 5"), /'5' is not a path command/);
});

await test("buildProgram() lands clip on the view; null clip stays null", async () => {
  const app = buildProgram(await compiled('App [ width=1, height=1, View [ clip="M0 0 L9 0 L9 9 Z" ], View [ ] ]'));
  assert.equal(app.children[0].clip, "M0 0 L9 0 L9 9 Z");
  assert.equal(app.children[1].clip, null);
});

// ── R3: the draw recorder — ops, bounds math, write-only ───────────────────

await test("record() captures ops as plain, structured-cloneable data", () => {
  const list = record((d) => {
    d.fillStyle = "#ff0000";
    d.fillRect(10, 20, 30, 40);
  });
  assert.deepEqual(list.ops, [
    { op: "fillStyle", v: "#ff0000" },
    { op: "fillRect", x: 10, y: 20, w: 30, h: 40 },
  ]);
  // The rendering model requires recordings to cross a worker boundary.
  assert.deepEqual(structuredClone(list), list);
});

await test("fillStyle/strokeStyle accept a Declare Color, recorded as a css string", () => {
  const list = record((d) => {
    d.fillStyle = 0xbcc4e2;        // an opaque Color (number), not a string
    d.fillRect(0, 0, 1, 1);
    d.strokeStyle = "#123456";     // strings still pass through unchanged
  });
  assert.deepEqual(list.ops, [
    { op: "fillStyle", v: "#bcc4e2" },
    { op: "fillRect", x: 0, y: 0, w: 1, h: 1 },
    { op: "strokeStyle", v: "#123456" },
  ]);
});

await test("bounds: fillRect is exact", () => {
  const { bounds } = record((d) => d.fillRect(10, 20, 30, 40));
  assert.deepEqual(bounds, { x: 10, y: 20, w: 30, h: 40 });
});

await test("bounds: a filled path is its point extent", () => {
  const { bounds } = record((d) => {
    d.beginPath();
    d.moveTo(0, 30);
    d.lineTo(30, 0);
    d.lineTo(60, 30);
    d.closePath();
    d.fill();
  });
  assert.deepEqual(bounds, { x: 0, y: 0, w: 60, h: 30 });
});

await test("bounds: a stroke expands by half the line width", () => {
  const { bounds } = record((d) => {
    d.lineWidth = 4;
    d.beginPath();
    d.moveTo(5, 25);
    d.lineTo(55, 25);
    d.stroke();
  });
  assert.deepEqual(bounds, { x: 3, y: 23, w: 54, h: 4 });
});

await test("bounds: an arc takes the full circle's box; ops union", () => {
  const { bounds } = record((d) => {
    d.beginPath();
    d.arc(50, 50, 10, 0, Math.PI); // half arc, conservative full box
    d.fill();
    d.fillRect(0, 0, 5, 5);
  });
  assert.deepEqual(bounds, { x: 0, y: 0, w: 60, h: 60 });
});

await test("bounds: text OVERSTATES around its anchor — every textAlign stays inside (field report 2026-08-21)", () => {
  // right-aligned ink lies wholly LEFT of the anchor; the old anchor-point
  // floor clipped it to nothing on the DOM backend's bounds-sized raster.
  const r = record((d) => {
    d.font = "20px sans-serif";
    d.textAlign = "right";
    d.fillText("HELLO", 100, 35);
  });
  assert.equal(r.exact, false, "text bounds are declared inexact");
  // MEASURED, not estimated (2026-08-25 the recorder asks the shared measurer;
  // the field-report fix had bounded 1em per glyph): the box starts where the
  // measured run starts — left of the anchor by the run's advance, which for
  // five 20px glyphs is at least 40px under any measurer.
  assert.ok(r.bounds.x <= 100 - 40, `covers the measured run left of the anchor, got x=${r.bounds.x}`);
  assert.ok(r.bounds.x + r.bounds.w >= 100, "reaches the anchor");
  assert.ok(r.bounds.y < 35 && r.bounds.y + r.bounds.h > 35, "covers ascent and descent");
});

await test("bounds: an unpainted path contributes nothing; empty list is null", () => {
  const traced = record((d) => {
    d.beginPath();
    d.moveTo(0, 0);
    d.lineTo(100, 100); // never filled or stroked
  });
  assert.equal(traced.bounds, null);
  assert.equal(record(() => {}).bounds, null);
});

await test("the draw context is write-only: style reads throw", () => {
  record((d) => {
    d.fillStyle = "#123456";
    for (const prop of ["fillStyle", "strokeStyle", "lineWidth"]) {
      assert.throws(() => d[prop], (e) => {
        assert.ok(e instanceof DeclareError);
        assert.match(e.message, /write-only/);
        return true;
      }, prop);
    }
  });
});

// ── R3: the seam, exercised through a mock backend (no browser needed) ─────

/** A Surface that logs every call — enough to pin what View.attach pushes. */
function mockBackend(log) {
  const methods = [
    "setX", "setY", "setWidth", "setHeight", "setFill", "setCornerRadius",
    "setStroke", "setShadow", "setVisible",
    "setOpacity", "setClip", "setBoxClip", "setDrawing", "setText", "setTextStyle",
    "setImage", "setImageStretch", "setInput", "setEditable", "activateEditable", "setPointerEvents",
    "insertChild", "destroy",
  ];
  const surface = () => {
    const s = {};
    for (const m of methods) s[m] = (...args) => log.push([m, ...args]);
    return s;
  };
  return { createSurface: surface, attachRoot: () => {} };
}


await test("a draw method records when shown, not per frame; what it read changing records it again", async () => {
  globalThis.__runs = 0;
  const r = await compile(`${TALLY}App [ width = 100, height = 60, k: number = 8,
    v: View [ width = 20, height = 10, draw(d: DrawContext) { hit("__runs"); d.fillStyle = "#0f0"; d.fillRect(0, 0, app.k, 4) } ] ]`, {});
  assert.deepEqual(r.errors, []);
  const app = settleHeadless(r.program);
  assert.equal(globalThis.__runs, 1, "draw runs as the view is shown, not per frame");
  settle();
  assert.equal(globalThis.__runs, 1, "a settle with nothing it read changed records nothing");
  app.k = 9; settle();
  assert.equal(globalThis.__runs, 2, "a value it read changed: it records again");
  delete globalThis.__runs;
});

// ── render backends: what can be checked without a browser ─────────────────

await test("both backends are exported and are Node-import-safe until attach", () => {
  // Neither module may touch the DOM at import time or before attachRoot —
  // surfaces retain state and invalidation is a no-op with no canvas yet.
  assert.equal(typeof DomBackend, "function");
  assert.equal(typeof CanvasBackend, "function");
  const backend = new CanvasBackend();
  const parent = backend.createSurface();
  const child = backend.createSurface();
  parent.setWidth(240);
  parent.setFill(0x1e3a49);
  parent.insertChild(child, null);
  child.destroy(); // unlinks and requests a repaint — still no DOM needed
});

// ── R4: `{ }` grammar — the balanced body scan ─────────────────────────────

await test("parse() captures a { } body as raw source, positioned", () => {
  const attr = attrOf("View [ x={ (parent.width - this.width) / 2 } ]");
  assert.equal(attr.value.kind, "code");
  assert.equal(attr.value.src, " (parent.width - this.width) / 2 ");
  assert.deepEqual({ line: attr.value.pos.line, col: attr.value.pos.col }, { line: 1, col: 10 });
});

await test("the body scan respects TS lexical islands (nesting, strings, templates, comments)", () => {
  const cases = [
    ["{ { a: 1 }.a + [1, 2].length }", " { a: 1 }.a + [1, 2].length "],
    ['{ "}" + \'{\' }', ' "}" + \'{\' '],
    ["{ `w ${ { n: 1 }.n } }` }", " `w ${ { n: 1 }.n } }` "], // ${ } nests; `}` in text is text
    ["{ 1 /* } */ + 2 // }\n }", " 1 /* } */ + 2 // }\n "],
  ];
  for (const [body, want] of cases) {
    assert.equal(attrOf(`View [ x=${body} ]`).value.src, want, body);
  }
});

await test("an unterminated { } is a positioned syntax error", () => {
  assert.throws(() => parse("View [ x={ 1 + ]"), /unterminated \{ \} expression \(line 1, col 10\)/);
  assert.throws(() => parse('View [ x={ "a ]'), /unterminated string in \{ \} expression/);
});

// ── R4: check() over constraints ────────────────────────────────────────────

await test("check() accepts a { } on any attribute type; unknown attrs still fail", () => {
  const src = `App [ width=100, height=100,
    View [ x={ parent.width / 2 }, visible={ parent.width > 50 }, clip={ null } ],
    Text [ text={ "n=" + parent.width } ] ]`;
  assert.deepEqual(check(parse(src)), []);
  const [err] = check(parse("View [ zap={ 1 } ]"));
  assert.match(err.message, /View has no attribute 'zap'/);
});

await test("check() reports { } syntax errors with the slot and position", () => {
  const errors = check(parse("View [ x={ 1 +++ * 2 } ]"));
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /View\.x = \{ … \} is not a valid expression — /);
  assert.match(errors[0].message, /line 1, col 10/);
});

// ── R4: the reactive core, driven through real views ───────────────────────

await test("buildProgram() evaluates constraints once the tree is linked", async () => {
  const app = buildProgram(await compiled("App [ width=100, height=60, View [ x={ parent.width - 10 }, y={ this.x / 2 } ] ]"));
  const v = app.children[0];
  assert.equal(v.x, 90);
  assert.equal(v.y, 45);
});

await test("precision: a write re-evaluates only what actually read it", async () => {
  globalThis.__rw = 0;
  globalThis.__rh = 0;
  const app = buildProgram(await compiled(`${TALLY}App [ width=100, height=60,
    View [ width={ hit("__rw"), parent.width - 10 } ],
    View [ height={ hit("__rh"), parent.height - 10 } ] ]`));
  settle();
  assert.deepEqual([globalThis.__rw, globalThis.__rh], [1, 1], "one initial evaluation each");
  app.width = 200;
  settle();
  assert.deepEqual([globalThis.__rw, globalThis.__rh], [2, 1], "only the width reader re-ran");
  assert.equal(app.children[0].width, 190);
});

await test("batching: a burst of writes settles into one re-evaluation", async () => {
  globalThis.__rb = 0;
  const app = buildProgram(await compiled(`${TALLY}App [ width=100, height=60, View [ width={ hit("__rb"), parent.width - 10 } ] ]`));
  settle();
  app.width = 120;
  app.width = 140;
  app.width = 160;
  assert.equal(globalThis.__rb, 1, "the value updates immediately; dependents wait for the settle");
  assert.equal(app.width, 160);
  settle();
  assert.equal(globalThis.__rb, 2, "N writes, one cascade");
  assert.equal(app.children[0].width, 150);
});

await test("a diamond evaluates its join once per settle", async () => {
  globalThis.__rj = 0;
  // width feeds both mids; the join reads both mids' outputs.
  const app = buildProgram(await compiled(`${TALLY}App [ width=100, height=60,
    View [ width={ parent.width - 10 } ],
    View [ width={ parent.width - 20 } ],
    View [ x={ hit("__rj"), parent.children[0].width + parent.children[1].width } ] ]`));
  settle();
  assert.equal(globalThis.__rj, 1);
  app.width = 200;
  settle();
  assert.equal(globalThis.__rj, 2, "both inputs changed, the join ran once");
  assert.equal(app.children[2].x, 190 + 180);
});

await test("writes are equality-gated: re-producing a value stops the cascade", async () => {
  globalThis.__re = 0;
  const app = buildProgram(await compiled(`${TALLY}App [ width=100, height=60,
    View [ height=40, width={ hit("__re"), this.height * 2 } ] ]`));
  const log = [];
  app.$attach(mockBackend(log), null);
  settle();
  const evals = globalThis.__re;
  log.length = 0;
  app.children[0].height = 40; // unchanged value
  settle();
  assert.equal(globalThis.__re, evals, "no dependent woke");
  assert.deepEqual(log, [], "no Surface call was pushed");
});

await test("a live attribute pushes exactly its own Surface call", async () => {
  const app = buildProgram(await compiled("App [ width=100, height=60, View [ x=1, y=2 ] ]"));
  const log = [];
  app.$attach(mockBackend(log), null);
  settle();
  log.length = 0;
  app.children[0].x = 33;
  settle();
  assert.deepEqual(log, [["setX", 33]], "one write, one Surface mutation — nothing re-flushed");
});

await test("a direct write to a constrained attribute is an error", async () => {
  const app = buildProgram(await compiled("App [ width=100, height=60, View [ width={ parent.width / 2 } ] ]"));
  assert.throws(
    () => { app.children[0].width = 7; },
    (e) => {
      assert.ok(e instanceof DeclareError);
      assert.match(e.message, /View\.width is bound by a constraint/);
      return true;
    }
  );
  assert.equal(app.children[0].width, 50, "the binding still owns the slot");
});

await test("a constraint cycle is detected and named, not spun forever", async () => {
  // (`theme = null`: a program whose build throws leaves state behind in the kernel when it holds a
  // Color-typed rule, as every theme does, and a later program's hit test then misroutes — an engine
  // bug of its own, reproduced in declare-cache/tmp/agent/repro/aborted-build-color-rule.test.mjs)
  const p = await compiled("App [ width=100, height=60, theme = null, View [ x={ this.y + 1 }, y={ this.x + 1 } ] ]");
  // (found as the program is built and first settled — whichever of the two runs its rules)
  assert.throws(() => { buildProgram(p); settle(); }, /constraint cycle: View\.[xy] .*depends on its own output/);
  settle(); // the aborted queue was cleared; the scheduler is reusable
});

await test("percent lengths re-resolve reactively when the parent resizes", async () => {
  const app = buildProgram(await compiled("App [ width=200, height=80, View [ width=50%, height=25% ] ]"));
  const log = [];
  app.$attach(mockBackend(log), null);
  settle();
  log.length = 0;
  app.width = 300;
  settle();
  assert.equal(app.children[0].width, 150, "50% re-resolved");
  assert.ok(log.some(([m, v]) => m === "setWidth" && v === 150), "and pushed to the surface");
  assert.ok(!log.some(([m]) => m === "setHeight"), "the height axis did not stir");
});

await test("a draw body re-records when an attribute it read changes — after values settle", async () => {
  globalThis.__w = [];
  const r = await compile(`${TALLY}App [ width = 100, height = 60,
    v: View [ width = { parent.width - 40 }, height = 10, draw(d: DrawContext) { note("__w", this.width); d.fillRect(0, 0, this.width, this.height) } ] ]`, {});
  assert.deepEqual(r.errors, []);
  const app = settleHeadless(r.program);
  assert.deepEqual(globalThis.__w, [60]);
  app.width = 140; // → v.width 100 → the recording is stale
  settle();
  assert.deepEqual(globalThis.__w, [60, 100], "re-recorded once, after values settled, against the settled width");
  delete globalThis.__w;
});

await test("attribute declaration order is inert (ruled): permuted members, identical results", async () => {
  // In A the width binding evaluates before x is even bound; in B the other
  // way round. Quiescence must erase the difference — and keep erasing it
  // through a mutation cascade.
  const a = buildProgram(await compiled("App [ width=100, height=50, View [ width={ parent.width - this.x }, x={ parent.height / 5 } ] ]"));
  const b = buildProgram(await compiled("App [ width=100, height=50, View [ x={ parent.height / 5 }, width={ parent.width - this.x } ] ]"));
  settle();
  const shape = (app) => [app.children[0].x, app.children[0].width];
  assert.deepEqual(shape(a), shape(b));
  assert.deepEqual(shape(a), [10, 90]);
  a.width = 220; a.height = 100;
  b.height = 100; b.width = 220; // permuted writes, too
  settle();
  assert.deepEqual(shape(a), shape(b));
  assert.deepEqual(shape(a), [20, 200]);
});

await test("settle() with nothing pending is a no-op", () => {
  settle();
  settle();
});

// ── R5: method members — grammar ───────────────────────────────────────────

await test("parse() reads a method member: name, params, raw body, positions", () => {
  const el = parse("View [ onClick() { this.x = 1 } ]");
  assert.equal(el.methods.length, 1);
  const m = el.methods[0];
  assert.equal(m.name, "onClick");
  assert.deepEqual(m.params, []);
  assert.equal(m.body, " this.x = 1 ");
  assert.deepEqual({ line: m.pos.line, col: m.pos.col }, { line: 1, col: 8 });
  assert.equal(m.bodyPos.col, 18, "bodyPos points at the opening brace");
});

await test("parse() reads parameter lists (incl. a trailing comma)", () => {
  const el = parse("View [ f(a, b,) { a + b }, draw(d) { d.fill() }, g() { } ]");
  assert.deepEqual(el.methods.map((m) => [m.name, m.params]), [
    ["f", [{ name: "a" }, { name: "b" }]],
    ["draw", [{ name: "d" }]],
    ["g", []],
  ]);
});

await test("a customized instance is a SINGLETON SUBCLASS — add freely, override compatibly", async () => {
  // The OpenLaszlo property this preserves: an instance declaration may define
  // its own attributes, methods and children with no new class — "no need for
  // thousands of tiny subclasses, just tweak the instance". The compiler models
  // that as `declare class _E7 extends B`, so it IS a subclass, and the
  // ordinary subclass rule follows: adding is free, REPLACING must stay
  // compatible or a caller holding the class type is wrong.
  //
  // That check existed in tsc all along (TS2416) and was being DISCARDED: it
  // lands on a synthesized line, outside any body unit, and the mapper dropped
  // anything it could not place. Synthesized members now carry the author's
  // position.
  const ok = async (src) => { const r = await compile(src, {}); assert.ok(r.source, (r.errors?.[0]?.rawMessage) ?? "expected it to compile"); };
  const errs = async (src) => {
    try { const r = await compile(src); return (r.errors ?? []).map((e) => e.message ?? String(e)).join("\n"); }
    catch (e) { return String(e?.message ?? e); }
  };

  // ADDING stays completely free — this is the property, not a concession
  await ok(`App [ width=1, height=1, a: View [ alpha: number = 1, ping() { } ], b: View [ beta: string = "s" ] ]`);
  await ok(`class B extends View [ say(a: number) { } ]\nApp [ width=1, height=1, btn: B [ zap(k: string) { }, extra: number = 1 ] ]`);
  await ok(`App [ width=1, height=1, v: View [ bump(by: number) -> number { return by } ] ]`);
  // one instance's members do not leak to another of the same tag
  assert.match(await errs(`App [ width=1, height=1, a: View [ alpha: number = 1 ], b: View [ ], t: Text [ text = { "" + app.b.alpha } ] ]`),
    /'alpha' is not a member of/);

  // OVERRIDING is bound by the base's signature…
  assert.match(await errs(`class B extends View [ say(a: number) { } ]\nApp [ width=1, height=1, btn: B [ say(a: string) { } ] ]`),
    /'say' overrides B's 'say' with an incompatible signature/);
  // …unless the base has no contract to break, and a matching one is fine
  await ok(`class B extends View [ say(a: number) { } ]\nApp [ width=1, height=1, btn: B [ say(a: number) { } ] ]`);
  await ok(`class B extends View [ say(a: object) { } ]\nApp [ width=1, height=1, btn: B [ say(a: string) { } ] ]`);
});

await test("a quoted string ends at its line — multi-line text is a \"\"\" block (H)", async () => {
  const errs = async (src) => { const r = await compile(src); return (r.errors ?? []).map((e) => e.message).join("\n"); };
  assert.match(await errs('App [ width=1, height=1, t: Text [ text = "line one\nline two" ] ]'),
    /a quoted string ends at its line — for multi-line text use a """…""" block/);
  const r = await compile('App [ width=1, height=1, t: Text [ text = """\na\nb\n""" ] ]');
  assert.ok(r.source, "the text block is the sanctioned form");
});

await test(":path truncation is a positioned error, never a silent prefix (data-paths.md §2)", async () => {
  // The scanner used to consume the longest identifier run and hand the rest
  // to TypeScript: ':my-key' COMPILED — as `$data("my") - key`, a subtraction.
  // Every refusal names the rewrite that works today.
  const errs = async (src) => { const r = await compile(`App [ width=1, height=1, t: Text [ text = { "" + ${src} } ] ]`); return (r.errors ?? []).map((e) => e.message).join("\n"); };
  assert.match(await errs(":my-key"),      /ambiguous — for subtraction write ':my - …' \(spaced\); for a dashed KEY write a quoted-name selector/);
  assert.match(await errs(":$.store.book"),/no JSONPath root/);
  assert.match(await errs(":rows.2"),      /a numeric segment is written as an index selector: ':rows\[2…\]'/);
  assert.match(await errs(":a..b"),        /descendant search \('\.\.'\) is not in the path subset/);
  // The B3 gates refuse with the feature and the idiom named (jsonpath-spelling.md §5).
  assert.match(await errs(":rows[?(@.n>1)]"), /filter selectors \(\[\?…\]\) are not in the path subset yet/);
  assert.match(await errs(":rows[0,2]"),      /union selectors \(\[a, b\]\) are not in the path subset/);
  assert.match(await errs(":rows[zap]"),      /a path selector is \[index\], \[start:end:step\], \[\*\], or \['name'\]/);
  // the legitimate neighbors stay legal — including the B3 selector subset
  const ok = async (src) => { const r = await compile(`App [ width=1, height=1, d: Dataset { {"rows":[{"n":1}]} }, v: View [ datapath = { d.value }, t: Text [ text = { "" + ${src} } ] ] ]`); assert.ok(r.source, (r.errors?.[0]?.rawMessage) ?? "expected ok"); };
  await ok("(:n - 1)");
  await ok(":location.city");
  await ok(":rows[0]");
  await ok(":rows[-1].n");
  await ok(":rows[1:3]");
  await ok(":rows[*].n");
  await ok(':rows[0]["my-key"]');
});

await test("the State verbs are reachable from source — gate XOR verbs", async () => {
  // Implemented in state.ts and advertised by the model since the start, but
  // unreachable from a { } body until 2026-07-28: the scaffold's LANGUAGE_API
  // table simply lacked the State entry, so member resolution refused them.
  // ("The lack of State.apply is a language gap, not a docs gap.")
  const app = buildProgram(await compiled(`App [ width=100, height=60,
    v: View [ width = 10, big: State [ width = 99 ] ],
    go() { this.v.big.toggle() },
    gated: State [ applied = { this.$root.width > 50 } ],
    bad() { this.gated.apply() } ]`));
  assert.equal(app.v.width, 10);
  app.go(); assert.equal(app.v.width, 99, "toggle applies the override");
  app.go(); assert.equal(app.v.width, 10, "toggle removes it");
  // the other half of the rule: a GATED state refuses the verbs, with the rule named
  assert.throws(() => app.bad(), /gated by \{ \} OR driven by the verbs/);
  // and a typo still gets the near-miss
  const errs = await (async () => {
    try {
      const r = await compile("App [ width=1, height=1, s: State [ x = 1 ], go() { this.s.togle() } ]");
      return (r.errors ?? []).map((e) => e.message).join("\n");
    } catch (e) { return String(e); }
  })();
  assert.match(errs, /did you mean 'toggle'/);
});

await test("a constraint a State or an Animator took over follows its inputs again once handed back", async () => {
  // The base a take-over suspends is RESUMED, not reinstated with a stale
  // output: after the State lifts (or the Animator finishes) the slot's formula
  // must keep answering its inputs. It stopped doing so for table slots
  // (numbers, booleans): suspending a static rule unlinked the edges the
  // compile gave it (kernel.c kernel_suspend), and a State's claim on the cell
  // let the kernel dispose a suspended yielding default (state.ts pushOverride).
  const run = async (decl, over, read, after) => {
    const r = await compile(`App [ width = 10, height = 10, t: number = 5, on: boolean = false,
      box: View [ ${decl}, State [ applied = { app.on }, ${over} ] ] ]`, {});
    assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
    const app = settleHeadless(r.program);
    app.on = true; settle(); app.on = false; settle(); app.t = 8; settle();
    assert.deepEqual(read(app.box), after, decl);
  };
  await run("s: number = { app.t * 2 }", "s = 7", (b) => b.s, 16);
  await run("s: boolean = { app.t > 6 }", "s = false", (b) => b.s, true);
  await run("s: string = { 'v' + app.t }", "s = 'x'", (b) => b.s, "v8");
  await run("width = { app.t * 2 }", "width = 7", (b) => b.width, 16);
  // an Animator's slide over a bound slot hands it back, and the formula stays live
  let tNow = 0, pending = null;
  setClock(new Clock({ now: () => tNow, request: (cb) => { pending = cb; return 1; }, cancel: () => { pending = null; } }));
  try {
    const r = await compile(`App [ width = 10, height = 10, t: number = 5,
      box: View [ width = { app.t * 2 }, an: Animator [ attribute = width, to = 100, duration = 100 ] ] ]`, {});
    const app = settleHeadless(r.program);
    app.box.an.start(); settle();
    for (let i = 0; i < 40; i++) { tNow += 16.7; const cb = pending; pending = null; if (cb) cb(tNow); }
    assert.equal(app.box.width, 10, "handed back to the formula");
    app.t = 8; settle();
    assert.equal(app.box.width, 16, "…which still follows its input");
  } finally { setClock(new Clock()); }
});

await test("element-typed arrays (`Tile[]`) and the literal-tag createView", async () => {
  // Both were mislabeled "gaps needing a ruling". TS has element-typed arrays;
  // only the WRITTEN-type grammar had to admit the spelling (same story as
  // function types). And createView's tag is a string literal at nearly every
  // call site, with the class table in the scaffold's hands — so the return is
  // the class the tag names, and `child = createView("Flyout", …)` needs no cast.
  const ok = async (src) => { const r = await compile(src, {}); assert.ok(r.source, (r.errors?.[0]?.rawMessage) ?? "expected it to compile"); };
  const errs = async (src) => {
    try { const r = await compile(src); return (r.errors ?? []).map((e) => e.message ?? String(e)).join("\n"); }
    catch (e) { return String(e?.message ?? e); }
  };
  const W = `class Tile extends View [ dockSlot: number = -1 ]\n`;

  await ok(W + `App [ width=1, height=1, n: number = 0, f(ws: Tile[]) { for (const w of ws) this.n = w.dockSlot } ]`);
  await ok(W + `App [ width=1, height=1, mk() -> Tile[] { return [] } ]`);
  await ok(`App [ width=1, height=1, xs: number[] = null, grid: number[][] = null ]`);
  assert.match(await errs(W + `App [ width=1, height=1, n: number = 0, f(ws: Tile[]) { for (const w of ws) this.n = w.dockSlott } ]`),
    /did you mean 'dockSlot'/);
  assert.match(await errs(`App [ width=1, height=1, f(xs: Nonsense[]) { } ]`), /unknown type 'Nonsense'/);
  // adjacency is the grammar: `Flyout[]` glued is a type; `Flyout [ ]` spaced is a
  // named CHILD with an empty body — both must keep working
  await ok(`class Flyout extends View [ n: number = 0 ]\nApp [ width=1, height=1, m: Flyout [ ] ]`);

  // createView: a literal tag returns that class; a dynamic tag honestly View
  await ok(`class Flyout extends View [ shown: boolean = false ]\nApp [ width=1, height=1, n: number = 0, go() { const m = app.createView("Flyout", ({ })); this.n = m.shown ? 1 : 0 } ]`);
  assert.match(await errs(`class Flyout extends View [ shown: boolean = false ]\nApp [ width=1, height=1, n: number = 0, go() { const m = app.createView("Flyout", ({ })); this.n = m.showwn ? 1 : 0 } ]`),
    /did you mean 'shown'/);
  await ok(`App [ width=1, height=1, k: string = "Text", go() { const v = app.createView(this.k, ({ })); v.x = 1 } ]`);
});

await test("function types — `(id: string) -> void`, the type a method IS", async () => {
  // language §4: "A method is a named field of function type — `name: (params)
  // -> Ret { body }`". Only the SUGAR (`f(v: object) { }`) had been implemented, so a
  // callback could not be typed at all: library/dialog.declare wrote
  // `cb: object = null` because `object` was the closest thing sayable.
  const ok = async (src) => { const r = await compile(src, {}); assert.ok(r.source, (r.errors?.[0]?.rawMessage) ?? "expected it to compile"); };
  const errs = async (src) => {
    try { const r = await compile(src); return (r.errors ?? []).map((e) => e.message ?? String(e)).join("\n"); }
    catch (e) { return String(e?.message ?? e); }
  };
  // as a parameter, a return, an attribute — the three type positions
  await ok(`App [ width=1, height=1, callCb(f: (id: string) -> void, id: string) { f(id) } ]`);
  await ok(`App [ width=1, height=1, mk() -> (id: string) -> void { return (s) => { } } ]`);
  await ok(`App [ width=1, height=1, cb: (id: string) -> void = null ]`);
  await ok(`App [ width=1, height=1, g(h: (k: (x: number) -> void) -> void) { } ]`);   // nested
  await ok(`App [ width=1, height=1, callCb(f: (id: string), id: string) { f(id) } ]`); // `-> void` implied

  // it CHECKS, through the callback and into the slot
  assert.match(await errs(`App [ width=1, height=1, callCb(f: (id: string) -> void, id: string) { f(7) } ]`),
    /Argument of type 'number' is not assignable to parameter of type 'string'/);
  assert.match(await errs(`App [ width=1, height=1, cb: (id: string) -> void = null, arm(f: (n: number) -> void) { this.cb = f } ]`),
    /not assignable/);
  // a nullable function type parenthesises, or `=> void | null` would read as
  // a function RETURNING `void | null`
  await ok(`App [ width=1, height=1, cb: (id: string) -> void? = null,
    fire(id: string) { if (this.cb != null) this.cb(id) },
    arm(f: (id: string) -> void?) { this.cb = f } ]`);
  // an unknown name INSIDE the type is named, not the whole type
  assert.match(await errs(`App [ width=1, height=1, callCb(f: (id: Nonsense) -> void) { } ]`),
    /unknown type 'Nonsense' in '\(id: Nonsense\) -> void'/);
  // only `null` is a literal for a function slot
  assert.match(await errs(`App [ width=1, height=1, cb: (id: string) -> void = 5 ]`),
    /expects a function \(id: string\) -> void, or null for none/);
});

await test("a signature type may be NULLABLE — `c: Flyout?` — and TS narrowing does the rest", async () => {
  // The measured problem this solves: a component SLOT is null-defaulted, so a
  // non-null parameter rejects it, and making every parameter nullable makes
  // every unchecked body read an error. Neither is right for all methods —
  // which method wants which depends on who holds the knowledge. The `?` lets
  // each say so, and TypeScript's narrowing then makes a checking body clean.
  const ok = async (src) => { const r = await compile(src, {}); assert.ok(r.source, (r.errors?.[0]?.rawMessage) ?? "expected it to compile"); };
  const errs = async (src) => {
    try { const r = await compile(src); return (r.errors ?? []).map((e) => e.message ?? String(e)).join("\n"); }
    catch (e) { return String(e?.message ?? e); }
  };
  const M = `class Flyout extends View [ shown: boolean = false, child: Flyout? = null, closeSelf() { } ]\n`;

  await ok(M + `App [ width=1, height=1, m: Flyout [ ], f(c: Flyout?) -> boolean { return c != null && c.shown } ]`);
  await ok(M + `App [ width=1, height=1, m: Flyout [ ], f(c: Flyout?) { if (c != null) c.closeSelf() } ]`);
  await ok(M + `App [ width=1, height=1, m: Flyout [ ], f() -> Flyout? { return null } ]`);
  // a nullable slot reaches a nullable parameter…
  await ok(M + `App [ width=1, height=1, m: Flyout [ ], f(c: Flyout?) { if (c != null) c.closeSelf() }, go() { this.f(this.m.child) } ]`);
  // …but not a non-null one: the caller must guarantee it
  assert.match(await errs(M + `App [ width=1, height=1, m: Flyout [ ], f(c: Flyout) { c.closeSelf() }, go() { this.f(this.m.child) } ]`),
    /not assignable/);
  // an unchecked read of a nullable value names BOTH repairs
  assert.match(await errs(M + `App [ width=1, height=1, m: Flyout [ ], f(c: Flyout?) { c.closeSelf() } ]`),
    /'c' may be absent here — check it .*declare its type without '\?'/);
});

await test("a declared attribute may be typed by a CLASS", async () => {
  // The irregularity this closes: the `component` AttrType and its coercion
  // already existed for built-in slots (`layout: Layout`), but a DECLARATION
  // could name only `View`. A slot could therefore never say what it held, and
  // no parameter could be typed more precisely than the slot feeding it.
  const ok = async (src) => { const r = await compile(src, {}); assert.ok(r.source, (r.errors?.[0]?.rawMessage) ?? "expected it to compile"); };
  const errs = async (src) => {
    try { const r = await compile(src); return (r.errors ?? []).map((e) => e.message ?? String(e)).join("\n"); }
    catch (e) { return String(e?.message ?? e); }
  };
  const no = async (src, re) => assert.match(await errs(src), re);

  await ok(`class W extends View [ tag: string = "" ]\nApp [ width=1, height=1, w: W? = null ]`);
  await ok(`App [ width=1, height=1, m: Text? = null ]`);                       // built-in class too
  // self- and forward references: a component AttrType stores only the NAME,
  // so no schema need exist yet (the submenu-chain shape).
  await ok(`class Flyout extends View [ child: Flyout? = null, n: number = 0 ]\nApp [ width=1, height=1, m: Flyout [ ] ]`);
  await ok(`class A extends View [ b: B? = null ]\nclass B extends View [ n: number = 0 ]\nApp [ width=1, height=1, a: A [ ] ]`);
  // it maps to the SAME TS class every other reference does — members resolve,
  // typos are caught, and a foreign class is rejected.
  await ok(`class W extends View [ tag: string = "" ]\nApp [ width=1, height=1, w: W? = null, t: Text [ text = { app.w != null ? app.w.tag : "" } ] ]`);
  await no(`class W extends View [ tag: string = "" ]\nApp [ width=1, height=1, w: W? = null, t: Text [ text = { app.w != null ? app.w.tagg : "" } ] ]`,
     /'tagg' is not a member of W/);
  await no(`class W extends View [ tag: string = "" ]\nclass Z extends View [ zed: number = 0 ]\nApp [ width=1, height=1, w: W? = null, z: Z? = null, go() { this.w = this.z } ]`,
     /not assignable/);
  await no(`App [ width=1, height=1, w: Nonsense = null ]`, /unknown type 'Nonsense'/);
  // Nullability follows what is written: `W` is never empty, `W?` may be.
  await no(`class W extends View [ tag: string = "" ]\nApp [ width=1, height=1, w: W = null ]`, /declared without '\?'.*'W\?'/);
  await ok(`class W extends View [ tag: string = "" ]\nclass H extends View [ w: W, t: Text [ text = { classroot.w.tag } ] ]\nApp [ width=1, height=1, k: W [ ], h: H [ w = { app.k } ] ]`);
  // The handle afterDelay returns is a reference too: a node keeps the pending
  // call and a later handler cancels it.
  await ok(`App [ width=1, height=1, t: DelayHandle? = null, go() { t?.cancel(); t = afterDelay(10, () => { }) } ]`);
  await no(`App [ width=1, height=1, t: DelayHandle = null ]`, /declared without '\?'.*'DelayHandle\?'/);
  await no(`App [ width=1, height=1, t: DelayHandle? = null, go() { t?.cancell() } ]`, /cancell/);
});

await test("scaffold: the DrawContext surface mirrors draw.ts — every member, no drift", async () => {
  // `draw(d: DrawContext)` is only as good as this mirror. The prelude is a hand-written
  // string (the scaffold runs in the browser and cannot read the filesystem), so
  // it can drift from the runtime in EITHER direction, and the two fail differently:
  //
  //   draw.ts has it, the scaffold does not  → a correct program is a type error.
  //     Loud, and what this test originally checked.
  //   the scaffold has it, draw.ts does not  → the program COMPILES, reads
  //     `undefined` at runtime, and the arithmetic goes NaN. Silent.
  //
  // Only the first was asserted, which is exactly how `d.x`/`d.y`/`d.w`/`d.h` came
  // to be typed here and absent from the runtime for as long as draw() has been
  // typed: `d.w - 20` compiled, went NaN, bounded the recording to nothing, and the
  // drawing vanished with no error at any rung (found by a cold agent run,
  // 2026-08-05). The silent direction is the one worth gating; both are gated now.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../runtime/src/draw.ts", import.meta.url), "utf8");
  // …and only the CLASS BODY. Slicing to end-of-file also swept module-level
  // code below it, where the second pattern below matches any two-space-indented
  // CALL as if it were a member — so adding a private helper to draw.ts and
  // calling it from a top-level function reported a phantom drift (replayDirect,
  // 2026-08-24). Bounded here; verified to change nothing else, the same 56
  // members either way.
  const fromClass = src.slice(src.indexOf("export class DrawContext {"));
  const body = fromClass.slice(0, fromClass.indexOf("\n}") + 2);
  const real = new Set();
  for (const m of body.matchAll(/^  (?:get|set) ([a-zA-Z]\w*)\(/gm)) real.add(m[1]);
  for (const m of body.matchAll(/^  ([a-z]\w*)\(/gm)) real.add(m[1]);
  // Internal to the recording, not author surface. Applied to BOTH sides: these
  // are excluded from the comparison, not absent from the runtime, so the reverse
  // check must not read them as phantoms.
  const INTERNAL = ["constructor", "readOnly", "extend", "fn", "list"];
  for (const skip of INTERNAL) real.delete(skip);

  const { generateScaffold } = await import("../compiler/dist/scaffold.js");
  const { parseProgram } = await import("../runtime/dist/parser.js");
  const { programSchemas } = await import("../runtime/dist/program-schema.js");
  const prog = parseProgram("App [ ]");
  const scaffold = generateScaffold(programSchemas(prog.classes).schemas, prog.classes, "App");
  const iface = scaffold.slice(scaffold.indexOf("interface DrawContext {"));
  const declared = new Set([...iface.slice(0, iface.indexOf("\n}")).matchAll(/^  ([a-zA-Z]\w*)[(:]/gm)].map((m) => m[1]));

  const missing = [...real].filter((n) => !declared.has(n));
  assert.deepEqual(missing, [], `draw.ts members absent from the scaffold prelude: ${missing.join(", ")}`);

  // …and the silent direction. A scaffold member the runtime does not supply reads
  // `undefined` in every program that touches it.
  const phantom = [...declared].filter((n) => !real.has(n) && !INTERNAL.includes(n));
  assert.deepEqual(phantom, [],
    `the scaffold prelude declares DrawContext members the runtime does not supply: ${phantom.join(", ")}\n` +
    `      A program can reference these, typecheck, and read undefined at runtime.\n` +
    `      Either implement them on class DrawContext (runtime/src/draw.ts) or delete them from the prelude.`);
});

await test("parse() reads a TYPED signature — language §4's canonical form", () => {
  // Both annotations were parsed and thrown away until 2026-07-28 (with an
  // error insisting they were illegal); they are the spec, and the type is
  // now carried on the AST. `-> Ret` is house style; `: Ret` also parses.
  const el = parse("View [ f(w: Window, n: number) -> string { return \"\" }, g(v): number { return v }, h(x) { } ]");
  const shape = (m) => [m.name, m.params.map((p) => [p.name, p.type]), m.returns];
  assert.deepEqual(el.methods.map(shape), [
    ["f", [["w", "Window"], ["n", "number"]], "string"],
    ["g", [["v", undefined]], "number"],
    ["h", [["x", undefined]], undefined],
  ]);
});

await test("parse() positions a signature type, for a positioned unknown-type error", () => {
  const el = parse("View [ f(w: Window) { } ]");
  assert.equal(el.methods[0].params[0].typePos.offset > 0, true);
  assert.equal(el.methods[0].params[0].type, "Window");
});

await test("methods mix with attributes and children", () => {
  const el = parse("App [ width=1, onInit() { }, View [ x=2, m() { } ] ]");
  assert.equal(el.attrs.length, 1);
  assert.equal(el.methods.length, 1);
  assert.equal(el.children[0].methods.length, 1);
  // a method body needs its separator too — nothing about `}` ends a member
  const sep = parse("App [ onInit() { }, View [] ]");
  assert.equal(sep.methods.length, 1);
  assert.equal(sep.children.length, 1);
});

await test("a method body is the same lexical-island scan as a { } value", () => {
  const m = parse('View [ m() { "}" + `${ { a: 1 } }` } ]').methods[0];
  assert.equal(m.body, ' "}" + `${ { a: 1 } }` ');
});

await test("method syntax errors are positioned", () => {
  assert.throws(() => parse("View [ m( ]"), /expected '\)'/);
  assert.throws(() => parse("View [ m() 5 ]"), /expected the method body '\{ … \}', got '5'/);
  assert.throws(() => parse("View [ m() { ]"), /unterminated \{ \} expression/);
});

// ── R5: check() over methods ────────────────────────────────────────────────

await test("check() accepts handlers for View's declared events, incl. inherited", () => {
  const src = `App [ width=1, height=1, onInit() { },
    View [ onClick() { this.x = 1 }, onPointerDown() { }, onPointerUp() { } ],
    Text [ onClick() { } ], Image [ onPointerUp() { } ] ]`;
  assert.deepEqual(check(parse(src)), []);
});

await test("check(): a method named on… that answers no event is an ordinary method", () => {
  // the prefix is a convention (language §8); the compiler warns (DECLARE4019)
  assert.deepEqual(check(parse("View [ onClik() { } ]")), []);
  assert.deepEqual(check(parse("App [ onDay(n: number) -> number { return n } ]")), []);
  const [err] = check(parse("View [ onMouseDown(e: PointerEvent) { } ]"));
  assert.match(err.message, /'onMouseDown' is 'onPointerDown' here/);
});

await test("compile: an on… method that answers no event warns, naming the handler one slip away", async () => {
  // the same letters in other capitals can only be the handler: refused, not warned about
  const slip = await compile(`App [ width = 100, height = 100, onPointerdown(e: PointerEvent) { } ]`, {});
  assert.ok(slip.errors.some((e) => /Rename it to 'onPointerDown/.test(e.message)), slip.errors.map((e) => e.message).join("\n"));
  const r = await compile(`App [ width = 100, height = 100, onPointrDown(e: PointerEvent) { }, onTally(n: number) -> number { return n } ]`, {});
  assert.notEqual(r.source, null, r.errors.map((e) => e.message).join("; "));
  const w = r.warnings.map((e) => e.message);
  assert.ok(w.some((m) => /'onPointerDown' is the handler, so 'onPointrDown' never fires/.test(m)), w.join("\n"));
  assert.ok(w.some((m) => /'onTally' is an ordinary method/.test(m)), w.join("\n"));
});

await test("compile: onChange on a node that tracks nothing warns that it never runs (DECLARE4041); one that tracks is quiet", async () => {
  const r = await compile(`App [ width = 100, height = 100, n: number = 0,
    a: TextInput [ accessibilityLabel = "A", onChange() { app.n = 1 } ],
    b: TextInput [ accessibilityLabel = "B", trackChanges = ["value"], onChange() { app.n = 2 } ] ]`, {});
  const w = r.warnings.filter((e) => /DECLARE4041|never runs: it fires for the values named in trackChanges/.test(e.message));
  assert.equal(w.length, 1, r.warnings.map((e) => e.message).join("\n"));
});

await test("compile: onHold beside onPointerMove with no drag event warns that a finger's carry scrolls instead (DECLARE4044); onDrag is quiet", async () => {
  const r = await compile(`class Card extends View [ width = 80, height = 40, onHold(e: PointerEvent) { } ]
App [ width = 300, height = 300, n: number = 0,
    a: Card [ onPointerMove(e: PointerEvent) { app.n = e.x } ],
    b: Card [ onPointerMove(e: PointerEvent) { app.n = e.x }, onDrag(e: PointerEvent) { app.n = e.deltaX } ],
    c: View [ width = 80, height = 40, onPointerMove(e: PointerEvent) { app.n = e.x } ] ]`, {});
  const w = r.warnings.filter((e) => /DECLARE4044|onHold and onPointerMove but no drag event/.test(e.message));
  assert.equal(w.length, 1, r.warnings.map((e) => e.message).join("\n"));
});

await test("compile: a text face declared on a container with another type is refused; with its own type it provides", async () => {
  const bad = await compile(`App [ width = 100, height = 100, v: View [ textColor: string = "mixed", Text [ text = "a" ] ] ]`, {});
  assert.ok(bad.errors.some((e) => /'textColor' declared here provides it to every text inside/.test(e.message)), bad.errors.map((e) => e.message).join("; "));
  const good = await compile(`App [ width = 100, height = 100, v: View [ textColor: Color = 0x336699, Text [ text = "a" ] ] ]`, {});
  assert.deepEqual(good.errors.map((e) => e.message), []);
});

await test("compile: an on… name the hint table knows is answered from it, before any handler a slip away", async () => {
  // onInput is two edits from onInit; what its author meant is a value control's commit
  const r = await compile(`App [ width = 100, height = 100, s: string = "", TextInput [ accessibilityLabel = "Name", onInput(v: string) { app.s = v } ] ]`, {});
  const w = r.warnings.map((e) => e.message).filter((m) => /'onInput'/.test(m));
  assert.equal(w.length, 1, w.join("\n"));
  assert.match(w[0], /commit\(v\)/);
  assert.doesNotMatch(w[0], /onInit/);
});

await test("compile: a class's child named like a method of its base is refused, as at a use site", async () => {
  // Cadence run 23: a Form subclass's DataSource named 'send' passed every check and
  // failed only when its sheet first built the form (instantiate's backstop)
  const bad = await compile(`class Entry extends Form [ send: DataSource [ url = "/x" ] ]\nApp [ width = 100, height = 100, Entry [ ] ]`, {});
  assert.ok(bad.errors.some((e) => /'send' is a method of Form, which Entry extends/.test(e.message)), bad.errors.map((e) => e.message).join("\n"));
  const ok = await compile(`class Entry extends Form [ request: DataSource [ url = "/x" ] ]\nApp [ width = 100, height = 100, Entry [ ] ]`, {});
  assert.equal(ok.errors.some((e) => /is a method of/.test(e.message)), false, ok.errors.map((e) => e.message).join("\n"));
});

await test("compile: a :path inside { } is checked against the schema, as the bare form is", async () => {
  // Murmur run 13: { :reactions ?? "" } on a record whose schema has no reactions read
  // nothing, silently, where the bare :reactions was refused
  const src = (read) => `schema T [ id: string, count: number ]
App [ width = 10, height = 10, d: Dataset [ schema = [ rows[]: T ] ] { { "rows": [] } },
  l: View [ datapath = { app.d.value }, View [ datapath = :rows[], Text [ text = { ${read} } ] ] ] ]`;
  const bad = await compile(src(`"" + (:reactions ?? "none")`), {});
  assert.ok(bad.errors.some((e) => /':reactions' — 'reactions' is not in the schema here; fields: id, count/.test(e.message)), bad.errors.map((e) => e.message).join("\n"));
  const ok = await compile(src(`"" + :count`), {});
  assert.equal(ok.errors.length, 0, ok.errors.map((e) => e.message).join("\n"));
});

await test("compile: a :path a method reads or writes is checked against the schema, as one in { } is", async () => {
  const src = (body) => `schema T [ id: string, count: number ]
App [ width = 10, height = 10, d: Dataset [ schema = [ rows[]: T ] ] { { "rows": [] } },
  l: View [ datapath = { app.d.value }, View [ datapath = :rows[], Text [ text = "", ${body} ] ] ] ]`;
  const read = await compile(src(`label() -> string { return "" + (:reactions ?? "") }`), {});
  assert.ok(read.errors.some((e) => /':reactions' — 'reactions' is not in the schema here; fields: id, count/.test(e.message)), read.errors.map((e) => e.message).join("\n"));
  const write = await compile(src(`onClick(e: PointerEvent) { :cuont = 2 }`), {});
  assert.ok(write.errors.some((e) => /':cuont' — 'cuont' is not in the schema here/.test(e.message)), write.errors.map((e) => e.message).join("\n"));
  const ok = await compile(src(`onClick(e: PointerEvent) { :count = :count + 1 }`), {});
  assert.equal(ok.errors.length, 0, ok.errors.map((e) => e.message).join("\n"));
});

await test("compile: one message at sites in two files names the other file with its line", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = tempDir("declare-collapse-");
  writeFileSync(join(dir, "a.declare"), `class A [ Checkbox [ label = "A", checked = { app.m } ] ]\n`);
  writeFileSync(join(dir, "b.declare"), `\n\nclass B [ Checkbox [ label = "B", checked = { app.m } ] ]\n`);
  const r = await compile(`include [ "a.declare", "b.declare" ]\nApp [ width = 100, height = 100, m: boolean = false, A [ ], B [ ] ]`, { originDir: dir, mainId: "app.declare" });
  const m = (r.diagnostics ?? []).map((d) => d.message).find((x) => /2 sites/.test(x));
  assert.ok(m !== undefined, (r.diagnostics ?? []).map((d) => d.message).join("\n"));
  assert.match(m, /also on line b\.declare:3/);
});

await test("compile: a library control's own onKeyDown (Table's) is no warning of the program's; the program's own still is", async () => {
  const lib = await compile(`App [ width = 300, height = 200, Table [ accessibilityLabel = "Rows" ] ]`, {});
  assert.equal(lib.warnings.some((e) => e.code === "DECLARE4031"), false, lib.warnings.map((e) => e.message).join("\n"));
  const own = await compile(`App [ width = 300, height = 200, Button [ label = "Go", onKeyDown(e: KeyEvent) { } ] ]`, {});
  assert.ok(own.warnings.some((e) => e.code === "DECLARE4031"), own.warnings.map((e) => e.message).join("\n"));
});

await test("check(): plain methods take any free name; attribute names are taken", () => {
  assert.deepEqual(check(parse("View [ nudge(dx: number) { this.x = this.x + dx } ]")), []);
  assert.deepEqual(check(parse("View [ once() { } ]")), [], "'once' is not handler-shaped");
  const [err] = check(parse("View [ width() { } ]"));
  assert.match(err.message, /View\.width is an attribute — a method may not take an attribute's name/);
});

await test("check() flags a method declared twice", () => {
  const [err] = check(parse("View [ m() { }, m() { } ]"));
  assert.match(err.message, /View\.m is declared twice \(first at line 1, col 8\)/);
});

await test("check() reports method-body syntax errors at the body, one per method", () => {
  const errors = check(parse("View [ m() { 1 +++ * 2 } ]"));
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /View\.m\(…\) is not a valid method body — /);
  assert.equal(errors[0].pos.col, 12);
});

await test("check(): a parameter may not shadow the reserved word 'parent'", () => {
  const [err] = check(parse("View [ m(parent) { } ]"));
  assert.match(err.message, /a parameter may not be named 'parent'/);
});

await test("check() on a schema with no events: on… and plain methods are both ordinary methods", () => {
  assert.equal(checkMethod(BaseSchema, parse("X [ onZap() { } ]").methods[0]).ok, true);
  const ok = checkMethod(BaseSchema, parse("X [ zap() { } ]").methods[0]);
  assert.equal(ok.ok, true, "a plain method needs no event declaration");
});

await test("check() errors come out in source order across member kinds", () => {
  const errors = check(parse("View [ width() { }, zap=1 ]"));
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /View\.width is an attribute/);
  assert.match(errors[1].message, /zap/);
});

// ── R5: instantiate — methods, scope, init ──────────────────────────────────

await test("buildProgram() installs methods: callable, this/parent scope, extraction-safe", async () => {
  const app = buildProgram(await compiled("App [ width=100, height=60, View [ nudge(dx: number) { this.x = this.x + dx }, center() { this.x = (parent.width - this.width) / 2 } ] ]"));
  const v = app.children[0];
  v.nudge(5);
  assert.equal(v.x, 5, "writes are immediate (the R4 write path)");
  v.width = 20;
  v.center();
  assert.equal(v.x, 40, "parent resolves to the view-tree parent");
  const f = v.nudge;
  f(3);
  assert.equal(v.x, 43, "methods close over their instance");
});

await test("a method may return a value (statement body, not an expression wrap)", async () => {
  const app = buildProgram(await compiled("App [ width=100, height=60, View [ twice(n: number) -> number { return n * 2 } ] ]"));
  assert.equal(app.children[0].twice(21), 42);
});

await test("a method may replace a runtime METHOD, not a runtime field (instantiation-context fact)", async () => {
  // check() passes all three — the checker is runtime-free by design. The
  // runtime installs an override of one of its own METHODS (a method is a
  // method; super reaches the runtime's) and refuses a name that is a FIELD
  // or a member of every object, like percent-on-root.
  assert.deepEqual(check(parse("View [ exposes() { } ]")), []);
  const app = buildProgram(await compiled("App [ width=1, height=1, v: View [ hits: number = 0, scrollTo(y: number) { this.hits = this.hits + 1 } ] ]"));
  app.v.scrollTo(10);
  assert.equal(app.v.hits, 1, "the declared scrollTo replaced the runtime's");
  await assert.rejects(
    async () => build("App [ width=1, height=1, View [ exposes() { } ] ]"),
    /View\.exposes: 'exposes' is a built-in field of the runtime View, not a method/
  );
  await assert.rejects(
    async () => build("App [ width=1, height=1, View [ toString() { } ] ]"),
    /'toString' is a member of every object/
  );
});

await test("onInit fires once construction completes, children before parents", async () => {
  globalThis.__init = [];
  buildProgram(await compiled(`${TALLY}App [ width=100, height=60,
    onInit() { note("__init", ["app", this.children[0].width]) },
    View [ onInit() { note("__init", ["outer", this.width]) },
      View [ onInit() { note("__init", ["inner", 0]) } ] ],
    View [ width={ parent.width / 2 }, onInit() { note("__init", ["bound", this.width]) } ] ]`));
  assert.deepEqual(globalThis.__init.map(([n]) => n), ["inner", "outer", "bound", "app"]);
  assert.equal(globalThis.__init[2][1], 50, "bindings evaluated before init");
  assert.equal(globalThis.__init[3][1], 0, "init sees the settled tree (app reads its child)");
});

await test("a view with a pointer handler gets an input sink; one without gets none", async () => {
  const app = buildProgram(await compiled(`App [ width=100, height=60,
    View [ onPointerUp() { } ],
    View [ x=1 ],
    View [ onInit() { } ] ]`));
  const logs = [[], [], [], []];
  const backend = {
    createSurface: (() => {
      let i = 0;
      return () => mockBackend(logs[i++]).createSurface();
    })(),
    attachRoot: () => {},
  };
  app.$attach(backend, null);
  const sinks = logs.map((log) => log.some(([m]) => m === "setInput"));
  assert.deepEqual(sinks, [true, true, false, false],
    "the App is wired because it scrolls; among plain views only the pointer-handling one is (init alone does not make a view interactive)");
});

await test("a scroller takes the pointer with no handler of its own", async () => {
  // `scrolls` declares that this view answers drags and wheels over its box —
  // the platform's scroll process is the handler — so it is wired like any
  // other interactive view, and content behind it is not reachable through it.
  const app = buildProgram(await compiled(`App [ width=100, height=60,
    View [ scrolls = y ],
    View [ x=1 ] ]`));
  const logs = [[], [], []];
  const backend = {
    createSurface: (() => { let i = 0; return () => mockBackend(logs[i++]).createSurface(); })(),
    attachRoot: () => {},
  };
  app.$attach(backend, null);
  assert.deepEqual(logs.map((log) => log.some(([m]) => m === "setInput")), [true, true, false],
                   "the scrolling view is wired; its plain sibling is not");
});

await test("dispatch: the sink calls the right handler with view-local {x,y}", async () => {
  globalThis.__ev = [];
  const app = buildProgram(await compiled(`${TALLY}App [ width=100, height=60,
    View [ onClick(e: PointerEvent) { note("__ev", ["click", e.x, e.y]); this.x = e.x },
           onPointerDown(e: PointerEvent) { note("__ev", ["down", e.x, e.y]) } ] ]`));
  const log = [];
  app.$attach(mockBackend(log), null);
  // the App is wired too (it scrolls), so the CHILD's sink is the later one
  const childSink = log.filter(([m]) => m === "setInput").at(-1)[1];
  childSink("pointerDown", 7, 8);
  childSink("pointerUp", 7, 8); // no handler — must be silently ignored
  childSink("click", 3, 4);
  assert.deepEqual(globalThis.__ev, [["down", 7, 8], ["click", 3, 4]]);
  assert.equal(app.children[0].x, 3, "handler writes land through the reactive setter");
  assert.ok(log.some(([m, v]) => m === "setX" && v === 3), "and push their Surface call");
});

await test("routeInput: POINTER events drive the sink protocol (down/up/click; cancel = no click)", () => {
  // Mock window so the router's listeners can be driven with synthetic pointer
  // events — this locks the touch-capable wire (a tap is pointerdown+pointerup,
  // not a synthesized mouse pair) without a browser.
  const handlers = {};
  const realWindow = globalThis.window;
  globalThis.window = {
    addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); },
    removeEventListener: (type, fn) => { handlers[type] = (handlers[type] ?? []).filter((h) => h !== fn); },
  };
  try {
    const log = [];
    const mk = (name) => ({ key: { name }, sink: (type) => log.push([name, type]), x: 1, y: 2 });
    const targets = { A: mk("A"), B: mk("B") };
    routeInput(() => true, (e) => targets[e.k] ?? null, (e) => ({ x: e.clientX, y: e.clientY }));
    const fire = (type, k, pointerType = "touch", clientX = 10) =>
      (handlers[type] ?? []).forEach((h) => h({ k, clientX, clientY: 20, pointerType }));

    fire("pointerdown", "A"); fire("pointerup", "A");
    assert.deepEqual(log.map((e) => e[1]), ["pointerDown", "pointerUp", "click"], "a tap fires down, up, then click");
    assert.equal(log[2][0], "A", "click resolves to the pressed view");

    log.length = 0;
    fire("pointerdown", "A"); fire("pointermove", "B", "touch", 60); fire("pointerup", "B", "touch", 60);
    assert.deepEqual(log.filter((e) => ["pointerDown", "pointerUp", "click", "doubleClick"].includes(e[1])).map((e) => e[1]), ["pointerDown", "pointerUp"], "moved off onto another view: clicks nothing");

    log.length = 0;
    fire("pointerdown", "A"); fire("pointercancel", "A");
    assert.deepEqual(log.map((e) => e[1]), ["pointerDown", "pointerUp"], "a canceled press releases without a click (drag can finalize)");
  } finally {
    globalThis.window = realWindow;
  }
});

// ── the click RULE: slop, cancellation, and double-click arbitration ─────────
// The router decides what a gesture MEANT; these lock the decision, backend-free.

/** Drive routeInput with synthetic pointer events over a mock window. */
function inputHarness(targets) {
  const handlers = {};
  const realWindow = globalThis.window;
  globalThis.window = {
    addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); },
    removeEventListener: (type, fn) => { handlers[type] = (handlers[type] ?? []).filter((h) => h !== fn); },
  };
  const log = [];
  const mk = (name, wants = {}) => ({
    key: { name }, x: 1, y: 2, ...wants,
    sink: (type, x, y, extra) => { log.push([name, type, extra]); wants.onSink?.(type); },
  });
  const T = {};
  for (const [name, wants] of Object.entries(targets)) T[name] = mk(name, wants);
  routeInput(() => true, (e) => T[e.k] ?? null, (e) => ({ x: e.clientX, y: e.clientY }));
  return {
    log,
    types: () => log.map((e) => e[1]),
    fire: (type, k, { x = 10, y = 20, pointerType = "touch", pointerId = 1 } = {}) =>
      (handlers[type] ?? []).forEach((h) => h({ k, clientX: x, clientY: y, pointerType, pointerId, target: null })),
    done: () => { globalThis.window = realWindow; },
  };
}

await test("click slop: a moved FINGER does not click (it was swiping), a still one does", () => {
  const h = inputHarness({ A: {} });
  try {
    h.fire("pointerdown", "A", { x: 100, y: 100 });
    h.fire("pointermove", "A", { x: 100, y: 130 });   // 30px — past the 10px touch slop
    h.fire("pointerup", "A", { x: 100, y: 130 });
    assert.ok(!h.types().includes("click"), "a swipe that began on a view clicks nothing");

    h.log.length = 0;
    h.fire("pointerdown", "A", { x: 100, y: 100 });
    h.fire("pointermove", "A", { x: 103, y: 100 });   // 3px — finger jitter
    h.fire("pointerup", "A", { x: 103, y: 100 });
    assert.ok(h.types().includes("click"), "jitter inside slop still taps");
  } finally { h.done(); }
});

await test("click carried: the layout moves the pressed view from under a still pointer — the click is the pressed view's", () => {
  const h = inputHarness({ A: {}, B: {}, D: { wantsDoubleClick: true } });
  try {
    h.fire("pointerdown", "A", { x: 100, y: 100, pointerType: "mouse" });
    h.fire("pointerup", "B", { x: 100, y: 100, pointerType: "mouse" });       // B slid in under the pointer
    const clicks = h.log.filter((e) => e[1] === "click");
    assert.deepEqual(clicks.map((e) => e[0]), ["A"], "A clicked, B did not");
    assert.equal(clicks[0][2].carried, true, "and the click says it was carried (the view takes it only while shown)");

    h.log.length = 0;
    h.fire("pointerdown", "D", { x: 300, y: 100, pointerType: "mouse" });
    h.fire("pointerup", "B", { x: 300, y: 100, pointerType: "mouse" });
    assert.ok(!h.types().includes("click"), "a view that answers double-clicks is not carried a click (its pair would mislead)");
  } finally { h.done(); }
});

await test("click slop: a MOUSE tracks inside its target (4px), unlike a finger", () => {
  const h = inputHarness({ A: {} });
  try {
    h.fire("pointerdown", "A", { x: 100, y: 100, pointerType: "mouse" });
    h.fire("pointermove", "A", { x: 106, y: 100, pointerType: "mouse" });  // 6px — past mouse slop
    h.fire("pointerup", "A", { x: 106, y: 100, pointerType: "mouse" });
    assert.ok(!h.types().includes("click"), "a 6px mouse drag is a drag, not a click");

    h.log.length = 0;
    h.fire("pointerdown", "A", { x: 100, y: 100, pointerType: "mouse" });
    h.fire("pointermove", "A", { x: 102, y: 100, pointerType: "mouse" });  // 2px — hand tremor
    h.fire("pointerup", "A", { x: 102, y: 100, pointerType: "mouse" });
    assert.ok(h.types().includes("click"), "2px of tremor still clicks");
  } finally { h.done(); }
});

await test("a canceled gesture says so: the release carries canceled: true", () => {
  const h = inputHarness({ A: {} });
  try {
    h.fire("pointerdown", "A");
    h.fire("pointercancel", "A");
    const up = h.log.find((e) => e[1] === "pointerUp");
    assert.equal(up[2].canceled, true, "an interrupted gesture is distinguishable from a drop");

    h.log.length = 0;
    h.fire("pointerdown", "A");
    h.fire("pointerup", "A");
    assert.equal(h.log.find((e) => e[1] === "pointerUp")[2].canceled, false, "a real release is not canceled");
  } finally { h.done(); }
});

await test("doubleClick: two taps pair; the first click arrives at once, and a view declaring onDoubleClick hears the pair as doubleClick alone", async () => {
  const h = inputHarness({ A: {}, D: { wantsDoubleClick: true } });
  try {
    // a plain view: click fires immediately, the pair adds doubleClick
    h.fire("pointerdown", "A"); h.fire("pointerup", "A");
    h.fire("pointerdown", "A"); h.fire("pointerup", "A");
    assert.deepEqual(h.types().filter((t) => t === "click" || t === "doubleClick"),
      ["click", "click", "doubleClick"], "no arbitration where none was asked for");

    // a view that answers double-clicks: its first click is not held back
    h.log.length = 0;
    h.fire("pointerdown", "D"); h.fire("pointerup", "D");
    assert.deepEqual(h.types().filter((t) => t === "click"), ["click"], "the single click arrives at once, as the platforms deliver it");
    h.fire("pointerdown", "D"); h.fire("pointerup", "D");
    assert.deepEqual(h.types().filter((t) => t === "click" || t === "doubleClick"),
      ["click", "doubleClick"], "the second click is the pair: doubleClick, not a second click");
  } finally { h.done(); }
});

await test("doubleClick proximity: two taps far apart on one big view are not a pair", () => {
  const h = inputHarness({ A: {} });
  try {
    h.fire("pointerdown", "A", { x: 10, y: 10 }); h.fire("pointerup", "A", { x: 10, y: 10 });
    h.fire("pointerdown", "A", { x: 200, y: 200 }); h.fire("pointerup", "A", { x: 200, y: 200 });
    assert.ok(!h.types().includes("doubleClick"), "opposite corners of a large view are two singles");
  } finally { h.done(); }
});

await test("iOS's swipe a pane scrolls: its finger leaves the pinch recognizer, so the next finger is no pinch", () => {
  // iOS sends no pointercancel when a pane takes the gesture: a scroll arrives, the
  // press is resolved as canceled, and the finger's clean pointerup is swallowed
  const heard = [];
  const h = inputHarness({ G: { pinch: { key: { name: "G" }, sink: (type) => heard.push(type) } } });
  try {
    h.fire("pointerdown", "G", { x: 100, y: 100, pointerId: 7 });
    h.fire("pointermove", "G", { x: 100, y: 160, pointerId: 7 });
    h.fire("scroll", "G");
    h.fire("pointerup", "G", { x: 100, y: 260, pointerId: 7 });
    heard.length = 0;
    h.fire("pointerdown", "G", { x: 120, y: 300, pointerId: 8 });
    h.fire("pointermove", "G", { x: 120, y: 360, pointerId: 8 });
    assert.ok(!heard.includes("pinchStart"), "one finger down: no pinch (the pinch heard " + heard.join(", ") + ")");
    h.fire("pointerup", "G", { x: 120, y: 360, pointerId: 8 });
  } finally { h.done(); }
});

await test("onHold: a press held in place fires hold, and the hold takes the press unless handed on", async () => {
  let handOn = false;
  const h = inputHarness({ H: { wantsHold: true, onSink: (t) => { if (t === "hold" && handOn) handOnHold(); } } });
  try {
    h.fire("pointerdown", "H");
    await new Promise((r) => setTimeout(r, 560));
    assert.ok(h.types().includes("hold"), "held in place → hold");
    h.fire("pointerup", "H");
    assert.ok(!h.types().includes("click"), "the hold was the gesture: its release does not also click");

    // a hold handler that returns false hands the press on: the release clicks
    h.log.length = 0;
    handOn = true;
    h.fire("pointerdown", "H");
    await new Promise((r) => setTimeout(r, 560));
    h.fire("pointerup", "H");
    assert.ok(h.types().includes("hold") && h.types().includes("click"), "handed on: hold, then the release's click");
    handOn = false;

    // a press that WANDERS is a drag, never a hold
    h.log.length = 0;
    h.fire("pointerdown", "H", { x: 100, y: 100 });
    h.fire("pointermove", "H", { x: 100, y: 140 });
    await new Promise((r) => setTimeout(r, 560));
    h.fire("pointerup", "H", { x: 100, y: 140 });
    assert.ok(!h.types().includes("hold"), "a moved press is a drag, not a hold");
  } finally { h.done(); }
});

await test("paintsIn: a view paints and is hit in another view's frame, above its children, and leaves its parent's layout", async () => {
  const app = buildProgram(await compiled(`App [ width = 300, height = 300,
    on: boolean = true,
    home: View [ x = 0, y = 0, width = 100,
        layout: SimpleLayout [ axis = y ],
        a: View [ width = 100, height = 20 ],
        guest: View [ width = 40, height = 40, x = 10, y = 10, paintsIn = { app.on ? app.dock : null } ],
        b: View [ width = 100, height = 20 ] ],
    dock: View [ x = 150, y = 150, width = 100, height = 100,
        plate: View [ width = 100, height = 100 ] ],
    ]`));
  settle();
  assert.equal(app.viewAt(165, 165), app.home.guest, "hit at the host's origin plus its own x/y — above the host's own child");
  assert.equal(app.viewAt(240, 240), app.dock.plate, "the rest of the host is the host's");
  assert.equal(app.home.b.y, 20, "the declared parent's layout leaves it out");
  assert.equal(app.home.contentHeight, 40, "…and so does the extent its auto-size reads");
  const o = app.home.guest.rootOrigin();
  assert.deepEqual([o.x, o.y], [160, 160], "its root origin is through the host");
  app.on = false;
  settle();
  assert.equal(app.home.b.y, 60, "home again: laid out in its parent");
  assert.equal(app.home.contentHeight, 80, "…and measured in it");
  assert.equal(app.viewAt(165, 165), app.dock.plate, "and no longer hit in the dock");
});

await test("the hit test: app.viewAt answers with the SAME walk the pointer is routed by", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    a: View [ x = 10, y = 10, width = 80, height = 80,
        inner: View [ x = 10, y = 10, width = 20, height = 20 ] ],
    glass: View [ x = 100, y = 10, width = 60, height = 60, pointerEvents = none ],
    ]`));
  settle();
  assert.equal(app.viewAt(25, 25), app.a.inner, "topmost (deepest) view wins");
  assert.equal(app.viewAt(80, 80), app.a, "a point in the parent only");
  assert.equal(app.viewAt(5, 5), app, "the root itself");
  assert.equal(app.viewAt(120, 30), app, "pointer-transparent views are skipped, exactly as a press would");
  assert.equal(app.viewAt(500, 500), null, "outside everything");
  // and the view-local companion
  assert.ok(app.a.containsPoint(50, 50), "containsPoint: root-space point inside a's box");
  assert.ok(!app.a.containsPoint(150, 50), "…and outside it");
});

await test("a drag asks past its ghost, children and all; a class name is a value, so the walk up stops at the tile", async () => {
  const app = buildProgram(await compiled(`class Tile extends View [ width = 100, height = 40, cardId: string = "",
    label: Text [ x = 4, y = 4, text = { classroot.cardId } ] ]
App [ width = 300, height = 200,
    found: string = "",
    find(x: number, y: number) {
        let t = app.viewAt(x, y, app.ghost)
        while (t != null && !(t instanceof Tile)) t = t.parent
        app.found = t != null ? t.cardId : "none"
        },
    a: Tile [ x = 20, y = 20, cardId = "a" ],
    ghost: View [ x = 20, y = 20, width = 100, height = 40, pointerEvents = none,
        chip: View [ x = 4, y = 4, width = 60, height = 20, fill = #DDDDDD ] ] ]`));
  settle();
  const under = app.viewAt(30, 30);
  assert.ok(under === app.a || under?.parent === app.a, "pointerEvents = none on the ghost switches its chip off too");
  const past = app.viewAt(30, 30, app.ghost);
  assert.ok(past === app.a || past?.parent === app.a, "passed as except, the ghost and all it holds are gone");
  app.find(30, 30);
  assert.equal(app.found, "a", "instanceof Tile walks up from the label to the card");
  app.find(250, 150);
  assert.equal(app.found, "none");
});

await test("the hit test honours CLIP, which the old inspector walk did not", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    box: View [ x = 10, y = 10, width = 50, height = 50, clip = true,
        over: View [ x = 40, y = 40, width = 60, height = 60 ] ],
    ]`));
  settle();
  assert.equal(app.viewAt(55, 55), app.box.over, "inside the clip, the child is hit");
  assert.equal(app.viewAt(90, 90), app, "the overflowing part is clipped away — not hit");
});

await test("raw touch: a view declaring the family gets the finger list, ids stable", () => {
  const h = inputHarness({ T: { wantsTouch: true } });
  try {
    h.fire("pointerdown", "T", { x: 30, y: 40 });
    const start = h.log.find((e) => e[1] === "touchStart");
    assert.deepEqual(start[2].touches, [{ id: 1, x: 30, y: 40 }], "the live finger list rides the event");
    h.fire("pointermove", "T", { x: 35, y: 44 });
    const move = h.log.find((e) => e[1] === "touchMove");
    assert.equal(move[2].touches[0].id, 1, "the same finger keeps its id across the gesture");
    assert.equal(move[2].touches[0].y, 44);
    h.fire("pointerup", "T", { x: 35, y: 44 });
    assert.ok(h.types().includes("touchEnd"), "and the lift is reported");
    assert.deepEqual(h.log.find((e) => e[1] === "touchEnd")[2].touches, [], "with the finger gone from the list");
  } finally { h.done(); }
});

await test("draw(d) { … } — the language surface — rides the recorded-draw machinery", async () => {
  const app = buildProgram(await compiled("App [ width=100, height=60, View [ width=8, height=10, draw(d: DrawContext) { d.fillRect(0, 0, this.width, 5) } ] ]"));
  const log = [];
  app.$attach(mockBackend(log), null);
  settle();
  const pushes = () => log.filter(([m]) => m === "setDrawing");
  assert.equal(pushes().length, 1, "recorded once at attach");
  assert.deepEqual(pushes()[0][1].bounds, { x: 0, y: 0, w: 8, h: 5 });
  app.children[0].width = 30; // the body read this.width — the recording is stale
  settle();
  assert.deepEqual(pushes()[1][1].bounds, { x: 0, y: 0, w: 30, h: 5 }, "re-recorded against the new width");
});

// ── #15: plain .value.<field> reads are reactive (the tracked view) ─────────

await test("a { } reading db.value.issues wakes on region writes; null guards keep their meaning; handlers get the raw tree", async () => {
  const r = await compile(`App [ width = 200, height = 80,
    db: Dataset { { "issues": [] } },
    shown: Dataset [ contents = { { total: ((app.db.value.issues ?? []).length) } } ],
    src: DataSource [ url = "never.json" ],
    guard: View [ width = { app.src.value != null ? 50 : 7 }, height = 5 ],
    derived: View [ width = { (app.shown.value.total ?? 0) + 1 }, height = 5 ],
    plain: View [ width = { ((app.db.value.issues ?? []).length) + 1 }, height = 5 ],
    grab() -> object { return app.db.value },
  ]`, { originDir: process.cwd() });
  assert.deepEqual(r.errors.map((e) => e.message), []);
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.plain.width, 1);
    assert.equal(app.derived.width, 1);
    assert.equal(app.guard.width, 7, "a null-guarded read keeps its null branch");
    app.db.insert(["issues"], 0, { t: "a" }); settle();
    assert.equal(app.plain.width, 2, "the plain .value.<field> read woke");
    assert.equal(app.derived.width, 2, "…and the reader of a derived dataset's value woke too");
    app.db.insert(["issues"], 1, { t: "b" }); settle();
    assert.equal(app.plain.width, 3);
    assert.equal(app.derived.width, 3);
    app.db.removeAt(["issues"], 0); settle();
    assert.equal(app.plain.width, 2);
    const got = app.grab();
    assert.doesNotThrow(() => structuredClone(got), "a handler's read is the raw tree — clonable");
  } finally { app.discard(); }
});

await test("datapath = { d.value.<branch> } still resolves through the tracked view", async () => {
  const r = await compile(`App [ width = 200, height = 80,
    d: Dataset { { "rss": { "channel": { "items": [ { "n": 3 }, { "n": 4 } ] } } } },
    list: View [ width = 100, height = 50, datapath = { app.d.value.rss.channel },
      View [ datapath = :items[], width = :n, height = 2 ] ],
  ]`, { originDir: process.cwd() });
  assert.deepEqual(r.errors.map((e) => e.message), []);
  const app = settleHeadless(r.program);
  try {
    assert.deepEqual(app.list.children.map((v) => v.width), [3, 4]);
    app.d.insert(["rss", "channel", "items"], 2, { n: 5 }); settle();
    assert.deepEqual(app.list.children.map((v) => v.width), [3, 4, 5], "replication follows a region write under the same cursor");
  } finally { app.discard(); }
});

// ── markdown code blocks: the overlay scrollbar's seat (#25) ────────────────

await test("a code block's scroller carries its bottom padding — the scrollbar sits there, the height never changes", async () => {
  const mk = async (line) => {
    const app = buildProgram(await compiled(`App [ width = 300, height = 200, md: Markdown [ x = 10, y = 10, width = 260 ] ]`));
    app.$attach(new CanvasBackend(), null);   // blocks build only against a surface (render() needs one)
    app.md.text = "\`\`\`\n" + line + "\n\`\`\`";
    settle();
    let hit = null;
    const walk = (v) => { for (const c of v.children ?? []) { if (c.scrolls === "x") hit = { scroller: c, box: c.parent }; walk(c); } };
    walk(app);
    return { app, hit };
  };
  const short = await mk("x = 1");
  assert.ok(short.hit, "found the code scroller");
  const long = await mk("a single very long line of code that overflows the fenced block width by a lot, forcing horizontal scrolling");
  assert.ok(long.hit, "found the overflowing scroller");
  assert.equal(long.hit.box.height, short.hit.box.height, "an overflowing line does not change the block's height");
  for (const h of [short.hit, long.hit]) {
    assert.equal(h.scroller.y + h.scroller.height, h.box.height, "the scroller reaches the box's bottom edge: an overlay bar draws on the padding, not on a line");
  }
  short.app.discard(); long.app.discard();
});

// ── the canvas HORIZONTAL scroll regime (setScrollX / scrollToX / scrollBy dx) ──
// Found live in the Files browser (2026-08-29): the strip's reveal animator wrote
// scrollX, the canvas surface had no write half, and the hit walk (which the
// View side shifts by scrollX) disagreed with the paint. Pure geometry, no browser.

await test("canvas horizontal scroll: scrollToX shifts paint-space hits, clamps to the content, mirrors into scrollX; a wheel's dx drives it", () => {
  const backend = new CanvasBackend();
  const surf = (x, y, w, h, sink = null) => {
    const s = backend.createSurface();
    s.setX(x); s.setY(y); s.setWidth(w); s.setHeight(h);
    if (sink) s.setInput(sink);
    return s;
  };
  const sink = (name) => (type, x, y) => name;
  const root = surf(0, 0, 200, 100);
  const strip = surf(0, 0, 200, 100);                       // the scroller: three 150-wide columns in a 200 box
  const a = surf(0, 0, 150, 100, sink("a")), b = surf(150, 0, 150, 100, sink("b")), c = surf(300, 0, 150, 100, sink("c"));
  root.insertChild(strip, null); strip.insertChild(a, null); strip.insertChild(b, null); strip.insertChild(c, null);
  let mirrored = -1;
  strip.setScrollX(true, (x) => { mirrored = x; });
  assert.equal(root.hit(160, 50).key, b, "unscrolled: b under x=160");
  strip.scrollToX(150);
  assert.equal(mirrored, 150, "the write half mirrors into the read half (scrollX)");
  assert.equal(root.hit(160, 50).key, c, "scrolled by 150: c now sits under x=160 — hit follows paint");
  assert.equal(root.hit(10, 50).key, b, "…and b under x=10");
  strip.scrollToX(10_000);
  assert.equal(mirrored, 250, "clamped to content extent − width (450 − 200), like a user pan");
  assert.equal(root.hit(199, 50).key, c, "the right edge shows c's end");
  assert.equal(root.hit(40, 50).key, b, "b's tail (150..300 → −100..50) still hittable");
  strip.scrollToX(-5);
  assert.equal(mirrored, 0, "clamped at 0");
  // the wheel: a horizontal delta is this pane's; a vertical one is not (it passes to whatever scrolls y).
  // A delta is QUEUED on the scroll loop — applied and reported on the next
  // frame (scrolling.md "The scroll process"), so step the loop by hand here.
  const frame = () => { root.compositor.scrollLoop.step(performance.now()); root.compositor.scrollLoop.flushFacts(); };
  assert.equal(root.scrollBy(100, 50, 30, 0), true, "dx is consumed");
  assert.equal(mirrored, 0, "…but not applied in the event: the loop applies it next frame");
  frame();
  assert.equal(mirrored, 30);
  assert.equal(root.scrollBy(100, 50, 0, 40), false, "dy alone is not a horizontal pane's");
  frame();
  assert.equal(mirrored, 30, "…and moves nothing");
  strip.setScrollX(false);
  assert.equal(root.hit(160, 50).key, b, "off: the offset resets, b back under x=160");
});

// ── R5: the canvas hit walk (pure geometry — no browser needed) ────────────

await test("canvas hit walk: topmost wins, transparency falls through, pruning", () => {
  const backend = new CanvasBackend();
  const surf = (x, y, w, h, sink = null) => {
    const s = backend.createSurface();
    s.setX(x); s.setY(y); s.setWidth(w); s.setHeight(h);
    if (sink) s.setInput(sink);
    return s;
  };
  const sink = (name) => (type, x, y) => name; // identity is what the walk returns
  const root = surf(0, 0, 200, 100);
  const a = surf(10, 10, 80, 60, sink("a"));
  const b = surf(50, 10, 80, 60, sink("b")); // later sibling — paints (and hits) on top
  const deco = surf(5, 5, 40, 20); // sink-less child of b: transparent to input
  root.insertChild(a, null);
  root.insertChild(b, null);
  b.insertChild(deco, null);

  assert.equal(root.hit(20, 20).key, a, "point only over a");
  assert.equal(root.hit(60, 20).key, b, "overlap: the topmost (later) sibling wins");
  const local = root.hit(60, 20);
  assert.deepEqual([local.x, local.y], [10, 10], "coordinates arrive in the hit view's space");
  assert.equal(root.hit(58, 18).key, b, "a sink-less child is transparent — falls through to b");
  assert.equal(root.hit(150, 90), null, "background: nothing interactive under the point");

  b.setVisible(false);
  assert.equal(root.hit(60, 20).key, a, "invisible prunes the subtree");
  b.setVisible(true);
  // OPACITY IS PAINT, NOT PRESENCE (canvas-backend.ts `hit`): a fully
  // transparent view is still hittable. The DOM inherits this from CSS, where
  // only visibility/display/pointer-events remove an element from hit testing —
  // so pruning here would make the two renderers disagree on input routing, and
  // would put `viewAt()` at odds with the `hovered` intrinsic, which consults
  // `visible` alone. The transparent press-catcher (the activation-glass idiom)
  // depends on it. An author who wants a fade to become absence writes
  // `visible = { opacity > 0 }`.
  b.setOpacity(0);
  assert.equal(root.hit(60, 20).key, b, "opacity 0 still hits — opacity is paint, not presence");
  b.setOpacity(0.5);
  assert.equal(root.hit(60, 20).key, b, "translucent still hits");
  // The WHEEL arm obeys the same rule: a wheel is input, routed by position, so
  // it reaches a transparent scroller exactly as a click reaches a transparent
  // sink. (scrollBy used to prune on opacity, which left the two input paths
  // disagreeing with each other inside the SAME renderer.)
  b.scrolls = true;
  b.setOpacity(0);
  assert.equal(root.scrollBy(60, 20, 10), true, "a transparent scroller still takes the wheel");
  b.setVisible(false);
  assert.equal(root.scrollBy(60, 20, 10), false, "but `visible = false` does prune the wheel");
  b.setVisible(true);
  b.scrolls = false;
  b.setOpacity(0.5);

  // a child outside its parent's box is still hittable (no implicit clip)
  const out = surf(150, 80, 30, 30, sink("out"));
  a.insertChild(out, null); // abs 160..190 × 90..120
  assert.equal(root.hit(170, 95).key, out);
});

// ── R6: grammar — classes, attribute declarations, named children ───────────

await test("parseProgram() reads class declarations and the root", () => {
  const p = parseProgram(`class Tally extends View [
    count: number = 0,
    label: string,
    bump(n: object) { },
    hit: View [ x = 1 ],
    View [ ],
    ]
  App [ width = 1 ]`);
  assert.equal(p.classes.length, 1);
  const c = p.classes[0];
  assert.equal(c.name, "Tally");
  assert.equal(c.base, "View");
  assert.equal(c.body.tag, "Tally", "the body is an Element tagged with the class's own name");
  assert.deepEqual(c.body.decls.map((d) => [d.name, d.type, d.def?.value ?? null]), [
    ["count", "number", 0],
    ["label", "string", null], // no default — starts undefined until set
  ]);
  assert.deepEqual(c.body.methods.map((m) => m.name), ["bump"]);
  assert.deepEqual(c.body.children.map((ch) => [ch.name, ch.tag]), [["hit", "View"], [null, "View"]]);
  assert.equal(p.root.tag, "App");
});

await test("parseProgram(): `name: Type` without brackets is a declaration, with them a named child", () => {
  const el = parseProgram("App [ lay: Grid, box: View [ ] ]").root;
  assert.deepEqual(el.decls.map((d) => [d.name, d.type]), [["lay", "Grid"]]);
  assert.deepEqual(el.children.map((c) => [c.name, c.tag]), [["box", "View"]]);
});

await test("comments are trivia: `//` lines and `/* */` blocks (literate Markdown)", () => {
  // Block comments are valid anywhere a line comment is — they carry the literate
  // Markdown the code viewer renders (highlight.ts). Both are skipped by the lexer.
  const p = parseProgram(`/* # Title\nsome **markdown** */\n// a line comment\nApp [ /* inline */ width = 40 ]`);
  assert.equal(p.root.tag, "App");
  assert.deepEqual(p.root.attrs.map((a) => a.name), ["width"]);
  assert.throws(() => parseProgram("/* never closed\nApp [ ]"), /unterminated block comment/);
});

await test("parseProgram() positions class syntax errors", () => {
  // A class with no base is a View.
  assert.equal(parseProgram("class Tally [ ]\nApp [ ]").classes[0].base, "View");
  assert.throws(() => parseProgram("class Tally extends [ ]"), /base class's name.*line 1, col 21/s);
  assert.throws(() => parseProgram("class Tally extends View [ ]"), /expected a class name/, "a program still needs its root");
});

await test("a Node class is non-visual — a reactive node reached from a view", async () => {
  // `extends Node`: reactive state + methods in the object graph, never drawn.
  // A view reaches it by name (App.store) and binds to it, reactively.
  const r = await compile(`
class Store extends Node [ n: number = 0, tag: string = "a", bump() { this.n = this.n + 1; this.tag = "b" } ]
App [ store: Store [ ], out: Text [ text = { App.store.tag + App.store.n } ] ]`);
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === "error"), []);
  const app = buildProgram(r.program);
  assert.ok(app.store instanceof Node && !(app.store instanceof View), "the model is a Node, not a View");
  assert.ok(!app.children.some((c) => c === app.store && c instanceof View), "excluded from the visual child set");
  assert.equal(app.out.text, "a0", "a view reads the model's reactive state");
  app.store.bump();
  settle();
  assert.equal(app.out.text, "b1", "the view reacts to the model — no rebuild");
});

await test("a Node subclass owns a Dataset — a view reads it by datapath, reactively", async () => {
  // The controller pattern: a node owns its data (like the calendar's `cal`),
  // and a view binds through it. `App.store.items.value…` resolves App→node→
  // dataset, and a node attribute change re-selects the record, live.
  const r = await compile(`
class Store extends Node [
    items: Dataset { { "rows": [ { "label": "alpha" }, { "label": "beta" } ] } },
    pick: number = 0,
    next() { this.pick = 1 }
]
App [ store: Store [ ],
    row: View [ datapath = { App.store.items.value.rows[App.store.pick] },
        out: Text [ text = :label ] ] ]`);
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === "error"), []);
  const app = buildProgram(r.program);
  assert.ok(app.store.items instanceof Dataset, "the model owns the Dataset node");
  assert.equal(app.row.out.text, "alpha", "a view reads through the model's dataset");
  app.store.next();
  settle();
  assert.equal(app.row.out.text, "beta", "a model attr change re-selects the record, live");
});

// ── R6: registration in both twin tables ────────────────────────────────────

await test("programSchemas() registers the schema twin; inheritance chains through user classes", () => {
  const p = parseProgram(`class A extends Text [ tone: number = 3 ]
class B extends A [ deep: boolean = true ]
App [ width = 1 ]`);
  const { infos, schemas, errors } = programSchemas(p.classes);
  assert.deepEqual(errors, []);
  assert.equal(schemas.B.base, schemas.A, "B chains to A's schema, A to Text's");
  assert.equal(schemas.A.base.name, "Text");
  assert.deepEqual(attrType(schemas.B, "deep"), { kind: "boolean" }, "own declaration");
  assert.deepEqual(attrType(schemas.B, "tone"), { kind: "number" }, "inherited user declaration");
  assert.deepEqual(attrType(schemas.B, "fontSize"), { kind: "number" }, "inherited built-in (Text)");
  assert.deepEqual(attrType(schemas.B, "width"), { kind: "length" }, "inherited built-in (View)");
  assert.deepEqual(infos.map((i) => i.defaults), [{ tone: 3 }, { deep: true }]);
});

await test("buildProgram() registers the runtime twin: real subclasses, named after the class", async () => {
  const app = buildProgram(await compiled(`class A extends Text [ tone: number = 3 ]
class B extends A [ ]
App [ width = 800, height = 1, B [ ] ]`));
  const b = app.children[0];
  assert.equal(b.constructor.name, "B");
  assert.ok(b instanceof Text, "a user class IS its base at runtime");
  assert.equal(b.tone, 3, "declared default through the prototype chain");
  assert.equal(b.fontSize, 13, "built-in defaults still chain beneath: the theme's body size");
});

// ── R6: check() over classes and declarations ────────────────────────────────

await test("3.2: settleMotion waits for transitions, not for life (perpetual tickers — ruled 2026-08-06)", async () => {
  const clock = new Clock({ now: () => tNow, request: (cb) => { pending = cb; return 1; }, cancel: () => { pending = null; } });
  let tNow = 0; let pending = null;
  setClock(clock);
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100,
      v: number = 0, target: number = 0,
      beat: Time [ tick = frame, onTick(dt: number) { this.parent.v = this.parent.v + dt } ],
      box: View [ x = 0, width = 10, height = 10,
        s: Spring [ attribute = x, to = { app.target } ] ],
    ]`));
    try {
      assert.equal(clock.busy, true, "the Time ticks (life paints)");
      app.target = 50;
      await new Promise((r) => setTimeout(r, 0));   // the settle that retargets it
      { tNow += 16.7; const cb = pending; pending = null; if (cb) cb(tNow); }
      assert.equal(clock.settling, true, "the spring moves");
      // drive frames until the spring rests: settling must FALL even though
      // the Time never stops
      let steps = 0;
      while (clock.settling && steps < 600) { tNow += 16.7; const cb = pending; pending = null; if (cb) cb(tNow); steps++; }
      assert.equal(clock.settling, false, "the spring's transition settled");
      assert.equal(clock.busy, true, "…while the Time keeps the clock alive");
      assert.ok(steps < 600, "settled by convergence, not by cap");
    } finally { app.discard(); }
  } finally { setClock(new Clock()); }
});

await test("exists = { … }: a child built while true, discarded while false, in its declared place", async () => {
  const app = buildProgram(await compiled(`App [ width = 100, height = 100, on: boolean = false,
    h: number = { 10 + (this.col.b?.height ?? 0) },
    col: View [ width = 100,
      a: View [ width = 10, height = 10 ],
      b: View [ width = 10, height = 20, exists = { parent.parent.on } ],
      c: View [ width = 10, height = 10 ] ] ]`));
  try {
    settle();
    assert.equal(app.col.b, undefined, "absent while false");
    assert.equal(app.h, 10, "a reader sees it absent");
    app.on = true;
    settle();
    assert.equal(app.h, 30, "the reader hears it arrive");
    const kids = app.col.children;
    assert.ok(app.col.b !== undefined, "built when true");
    assert.ok(kids.indexOf(app.col.a) < kids.indexOf(app.col.b) && kids.indexOf(app.col.b) < kids.indexOf(app.col.c), "in its declared place: between a and c");
    app.on = false;
    settle();
    assert.equal(app.col.b, undefined, "discarded when false again");
    assert.equal(app.h, 10, "and hears it leave");
  } finally { app.discard(); }
});

await test("exists on a member that is not a view: built, initialised and started while true, discarded while false", async () => {
  const app = buildProgram(await compiled(`App [ width = 100, height = 100, on: boolean = false, inits: number = 0, level: number = 0,
    probe: Node [ exists = { parent.on }, onInit() { this.parent.inits = this.parent.inits + 1 } ],
    lift: Spring [ exists = { this.parent.on }, attribute = level, to = 5 ] ]`));
  try {
    settle();
    assert.equal(app.probe, undefined, "absent while false");
    app.on = true;
    settle();
    assert.ok(app.probe !== undefined && app.lift !== undefined, "built when true — no refusal for a non-view");
    assert.equal(app.inits, 1, "its init fired");
    assert.equal(app.level, 5, "a Spring built late is primed like one built at boot: its first target lands outright");
    app.on = false;
    settle();
    assert.equal(app.probe, undefined, "discarded when false again");
  } finally { app.discard(); }
});

await test("exists: a drawing in the subtree it takes away does not draw again", async () => {
  // the drawing reads what the gate reads, so both are due in one settle; the
  // gate's landing retires the view, and its drawing must not then run against
  // a subtree no longer in the App
  const app = buildProgram(await compiled(`class Holder extends Node [ n: number = 3 ]
    App [ width = 300, height = 200, show: boolean = true, holder: Holder [ ],
      screen: View [ width = 300, height = 200, exists = { app.show },
        View [ width = 300, height = 200, draw(d: DrawContext) { const k = app.show ? app.holder.n : app.holder.n * 2; d.fillRect(0, 0, k, 20) } ] ] ]`));
  try {
    app.$attach(mockBackend([]), null);
    settle();
    app.show = false;
    settle();
    assert.equal(app.screen, undefined);
  } finally { app.discard(); }
});

await test("exists: a named child that may be absent is typed so — its reader must check", async () => {
  const bad = await compile(`App [ width = 100, height = 100, on: boolean = false,
    b: View [ width = 10, height = 20, exists = { app.on } ],
    t: Text [ text = { "" + app.b.height } ] ]`);
  assert.match(bad.errors.map((e) => e.message).join("\\n"), /possibly 'null'|may be absent/);
  const good = await compile(`App [ width = 100, height = 100, on: boolean = false,
    b: View [ width = 10, height = 20, exists = { app.on } ],
    t: Text [ text = { "" + (app.b?.height ?? 0) } ] ]`);
  assert.deepEqual(good.errors.map((e) => e.message), []);
});

await test("defaultPlacement: a subclass's and a use site's children go into the child the class names", async () => {
  const app = buildProgram(await compiled(`class Panel [ width = 200, height = 200, defaultPlacement = body,
      head: View [ width = 200, height = 20 ],
      body: View [ y = 20, width = 200, height = 180 ] ]
    class DetailPanel extends Panel [ figs: View [ width = 10, height = 10 ], acts: View [ width = 10, height = 10 ] ]
    App [ width = 300, height = 300, d: DetailPanel [ extra: View [ width = 10, height = 10 ] ] ]`));
  try {
    settle();
    const d = app.d;
    assert.deepEqual(d.children.map((c) => c === d.head ? "head" : c === d.body ? "body" : "?"), ["head", "body"], "the class's own children stay where they are");
    assert.deepEqual(d.body.children.map((c) => c === d.figs ? "figs" : c === d.acts ? "acts" : c === d.extra ? "extra" : "?"), ["figs", "acts", "extra"], "later sources land in body, in order");
    assert.equal(d.figs.parent, d.body, "a placed child's parent is the placement");
    assert.equal(d.body.figs, d.figs, "…and it is a member of both");
  } finally { app.discard(); }
});

await test("defaultPlacement: the checker names a missing child, and a use of it outside a class", () => {
  assert.match(check(parseProgram(`class Panel [ defaultPlacement = bodie, body: View [ ] ]\nApp [ ]`)).map((e) => e.message).join("\\n"), /declares no child named 'bodie'/);
  assert.match(check(parseProgram(`App [ v: View [ defaultPlacement = x, x: View [ ] ] ]`)).map((e) => e.message).join("\\n"), /defaultPlacement belongs on a class/);
});

await test("Spring: a write that moves its attribute off a resting target wakes it, and it springs back from there", async () => {
  let tNow = 0; let pending = null;
  setClock(new Clock({ now: () => tNow, request: (cb) => { pending = cb; return 1; }, cancel: () => { pending = null; } }));
  const frames = (n) => { for (let i = 0; i < n; i++) { tNow += 16.7; const cb = pending; pending = null; if (cb) cb(tNow); settle(); } };
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100,
      shift: number = 0,
      Spring [ attribute = shift, to = 0, duration = 363, bounce = 0.13 ] ]`));
    try {
      app.shift = 90; settle();
      frames(5);
      assert.ok(app.shift > 0 && app.shift < 90, `on its way back (shift ${app.shift})`);
      frames(120);
      assert.equal(app.shift, 0, "at rest on its target again");
    } finally { app.discard(); }
  } finally { setClock(new Clock()); }
});

await test("Spring.arrive(): the next target is taken outright; a later change still travels", async () => {
  const clock = new Clock({ now: () => tNow, request: (cb) => { pending = cb; return 1; }, cancel: () => { pending = null; } });
  let tNow = 0; let pending = null;
  setClock(clock);
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100,
      count: number = 0,
      shown: number = 0,
      tally: Spring [ attribute = shown, to = { parent.count }, duration = 531, bounce = 0.07 ],
      land(n: number) { this.tally.arrive(); this.count = n },
    ]`));
    try {
      app.land(50);
      settle();
      assert.equal(app.shown, 50, "the arriving value appears — no count-up from 0");
      // the arming expires within a frame; a genuine change then travels
      tNow += 16.7; { const cb = pending; pending = null; if (cb) cb(tNow); }
      app.count = 80;
      settle();
      assert.ok(app.shown < 80, `a later change travels (shown ${app.shown})`);
    } finally { app.discard(); }
  } finally { setClock(new Clock()); }
});

await test("P1-2: set-then-fetch in one handler requests the NEW address (settle-at-fetch)", async () => {
  const r12 = await compile(`App [ width = 10,
    q: string = "a",
    d: DataSource [ url = { "https://x.test/" + app.q } ],
  ]`, {});
  assert.equal(r12.errors.length, 0, r12.errors.map((e) => e.message).join("; "));
  const app = buildProgram(r12.program);
  const seen = [];
  const prev = provideTransport((url) => { seen.push(url); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) }); });
  try {
    app.q = "b";           // same-breath write…
    await app.d.fetch();   // …then fetch: must see the settled url
    assert.equal(seen[0], "https://x.test/b", "fetch read the settled address, not the stale one");
  } finally {
    provideTransport(prev);
    app.discard();
  }
});

// ── the cross axis: `align` on SimpleLayout and WrappingLayout (2026-09-09) ──
// A layout's cross axis was the children's own (`y = center` per child); now
// a strategy may claim it — start | center | end within the LINE (the largest
// laid extent, never the container's, which may derive from these children),
// or `baseline`, which sits every child on the deepest DECLARED baseline. A
// baseline is claimed, never discovered: Text reports its own, a composite
// declares which part carries it, and a laid child with none is refused — by
// the checker where the tree is static, by the runtime (contained, once) where
// only a run can know. WrappingLayout's old `align` (row justification) is
// `justify` now, so `align` means the cross axis on every layout.

await test("align: center / end / baseline on a row; center on a stack — the geometry", async () => {
  const r = await compile(`
    class Chip extends View [ height = 24, width = 60,
        baseline: number = { this.lbl.y + this.lbl.baseline },
        lbl: Text [ x = 8, y = 5, fontSize = 13, text = "chip" ]
        ]
    App [ width = 600, height = 300,
      row: View [ width = 500, layout: SimpleLayout [ axis = x, spacing = 8, align = baseline ],
        big: Text [ fontSize = 24, text = "height" ], sm: Text [ fontSize = 13, text = "from" ],
        chip: Chip [ ], btn: Button [ label = "View.height" ] ],
      c: View [ width = 500, layout: SimpleLayout [ axis = x, align = center ],
        a: View [ width = 10, height = 40 ], b: View [ width = 10, height = 20 ] ],
      e: View [ width = 500, layout: SimpleLayout [ axis = x, align = end ],
        a: View [ width = 10, height = 40 ], b: View [ width = 10, height = 20 ] ],
      s: View [ height = 300, layout: SimpleLayout [ axis = y, align = center ],
        a: View [ width = 100, height = 10 ], b: View [ width = 40, height = 10 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);   // headless boot: real metrics, the library's theme
  try {
    const bl = (v) => +(v.y + v.baseline).toFixed(3);
    const row = app.row;
    assert.equal(new Set([bl(row.big), bl(row.sm), bl(row.chip), bl(row.btn)]).size, 1,
      "a 24px Text, a 13px Text, a declaring composite, and a library Button share one baseline");
    assert.ok(row.big.y < row.sm.y, "the bigger face sits higher, so its baseline meets the line");
    assert.equal(app.c.b.y, 10, "center: the 20px child centres in the 40px line");
    assert.equal(app.e.b.y, 20, "end: the 20px child ends with the 40px line");
    assert.equal(app.s.b.x, 30, "a stack's cross axis is x: the 40-wide child centres in the 100 line");
    assert.equal(app.s.a.x, 0);
    const p = explain(app.row.chip, "y");
    assert.equal(p.constraint?.writer, "SimpleLayout", "the cross slot is OWNED by the layout once align claims it");
  } finally { app.discard(); }
});

await test("align: WrappingLayout rows align per row; justify is the renamed row justification", async () => {
  const r = await compile(`App [ width = 600, height = 300,
      w: View [ width = 200, layout: WrappingLayout [ spacing = 8, rowSpacing = 6, align = baseline, justify = start ],
        a: Text [ fontSize = 24, text = "Big" ], b: Text [ fontSize = 12, text = "small" ],
        c: Text [ fontSize = 12, text = "a-second-row-wraps-here" ], d: Text [ fontSize = 30, text = "Huge" ] ],
      j: View [ width = 200, layout: WrappingLayout [ spacing = 0, justify = center ],
        a: View [ width = 100, height = 10 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    const bl = (v) => +(v.y + v.baseline).toFixed(3);
    assert.equal(bl(app.w.a), bl(app.w.b), "row one: the 24px and 12px runs share a baseline");
    assert.ok(app.w.c.y > app.w.a.y + app.w.a.height - 1, "row two starts below row one's grown line");
    assert.equal(app.j.a.x, 50, "justify = center centres a short row (the old `align`)");
  } finally { app.discard(); }
});

// rowSpacing defaults to spacing (2026-11-04): a wrapped flow keeps one gap both ways
// unless it says otherwise — 39 of the corpus's 41 flows wrote it, most equal to spacing
await test("WrappingLayout: rowSpacing follows spacing unless it is said", async () => {
  const r = await compile(`App [ width = 600, height = 300,
      d: View [ width = 100, layout: WrappingLayout [ spacing = 8 ],
        a: View [ width = 60, height = 10 ], b: View [ width = 60, height = 10 ] ],
      z: View [ width = 100, layout: WrappingLayout [ spacing = 8, rowSpacing = 0 ],
        a: View [ width = 60, height = 10 ], b: View [ width = 60, height = 10 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.d.b.y, 18, "the second row sits spacing below the first");
    assert.equal(app.z.b.y, 10, "an explicit rowSpacing wins, 0 included");
  } finally { app.discard(); }
});

// ── the BAND: what center/end align WITHIN (2026-09-17) ───────────────────
// The line — the largest laid cross extent — was the whole story, and that is
// wrong the moment a child's cross size DERIVES FROM THE PARENT: such a child
// IS the line, so it aligned to offset 0 and its siblings centred on IT rather
// than on the container. A column of `width = { parent.width - 32 }` children
// under `align = center` lost its left inset entirely, 32px of gap all landing
// on the right. The band is the
// VIEW's own cross extent now (`Layout.viewExtent`), with the line kept as the
// fallback on a view that measures these very children — where reading the
// extent would be the one-pass discipline's forbidden cycle, and where the two
// answer the same number anyway.

await test("align: center/end place within the VIEW's cross extent — a parent-derived child's inset is kept", async () => {
  const r = await compile(`App [ width = 320, height = 420,
      card: View [ x = 20, y = 20, width = 260, height = 120,
        layout: SimpleLayout [ axis = y, spacing = 8, align = center ],
        a: View [ width = { parent.width - 32 }, height = 30 ],
        b: View [ width = 100, height = 30 ] ],
      row: View [ x = 20, y = 150, width = 260, height = 120,
        layout: SimpleLayout [ axis = x, spacing = 8, align = center ],
        a: View [ width = 30, height = { parent.height - 32 } ],
        b: View [ width = 30, height = 40 ] ],
      ec: View [ x = 20, y = 280, width = 260, height = 120,
        layout: SimpleLayout [ axis = y, spacing = 8, align = end ],
        a: View [ width = { parent.width - 32 }, height = 30 ],
        b: View [ width = 100, height = 30 ] ],
      sc: View [ x = 20, y = 400, width = 260, height = 120,
        layout: SimpleLayout [ axis = y, spacing = 8, align = start ],
        a: View [ width = { parent.width - 32 }, height = 30 ],
        b: View [ width = 100, height = 30 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.card.a.width, 228, "the constraint resolved against the parent");
    assert.equal(app.card.a.x, 16, "center on a stack: the 228-wide child splits the card's 32 of slack");
    assert.equal(app.card.b.x, 80, "…and its literal-width sibling centres on the CARD, not on it");
    assert.equal(app.card.a.y, 0, "the main axis is untouched");
    assert.equal(app.card.b.y, 38);
    assert.equal(app.row.a.y, 16, "center on a row: the same, cross = y");
    assert.equal(app.row.b.y, 40);
    assert.equal(app.ec.a.x, 32, "end: the derived child ends with the card's right edge");
    assert.equal(app.ec.b.x, 160);
    assert.equal(app.sc.a.x, 0, "start is the band's origin — band-independent, unchanged");
    assert.equal(app.sc.b.x, 0);
  } finally { app.discard(); }
});

await test("align: the band is the view's own size, though it is made from its content; a view sized by these children alone has the line", async () => {
  const r = await compile(`App [ width = 600, height = 300,
      auto: View [ x = 0, y = 0,
        layout: SimpleLayout [ axis = y, spacing = 4, align = center ],
        a: View [ width = 120, height = 20 ], b: View [ width = 60, height = 20 ] ],
      pad: View [ x = 200, y = 0, width = { this.contentWidth + 32 },
        layout: SimpleLayout [ axis = y, spacing = 4, align = center ],
        a: View [ width = 120, height = 20 ], b: View [ width = 60, height = 20 ] ],
      wide: View [ x = 400, y = 0, width = 200,
        layout: SimpleLayout [ axis = x, spacing = 4, align = center ],
        a: View [ width = 20, height = 40 ], b: View [ width = 20, height = 20 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.auto.width, 120, "auto-extent still wraps the run");
    assert.equal(app.auto.a.x, 0, "the widest child owns the line");
    assert.equal(app.auto.b.x, 30, "…and the short one centres in it — the band is the line here");
    assert.equal(app.pad.width, 152, "`{ this.contentWidth + 32 }` measures the children too");
    assert.equal(app.pad.contentWidth, 120, "a centered child counts at its size, not where it was put");
    assert.equal(app.pad.a.x, 16, "so the children center in the size it makes");
    assert.equal(app.pad.b.x, 46);
    app.pad.a.width = 40; settle();
    assert.deepEqual([app.pad.width, app.pad.a.x, app.pad.b.x], [92, 26, 16], "and it shrinks again with them");
    assert.equal(app.wide.a.y, 0, "a row's cross is HEIGHT — an authored WIDTH is the main axis, not the band");
    assert.equal(app.wide.b.y, 10, "…and the auto height still measures the children, so the line stands");
  } finally { app.discard(); }
});

// A band of 0 is still a band. A column `width = 100%` of a window not yet
// measured is 0 wide; stretch took that 0 for "no band" and fell back to the
// line, the widest child's content — and a pane re-centring what it holds
// (`x = { (parent.width - this.width) / 2 }`) has a content that follows its own
// stretched width, so the line halved itself towards 0 and never landed: a
// constraint cycle at boot once a sibling's `{ }` visible took its 100 away
// (Venue 30). Stretch now asks `sizedByChildren`, not the number.
await test("align: at least this big — `Math.max(104, this.contentWidth)` centers and ends its children in the whole view, on either axis", async () => {
  const kids = "a: View [ width = 20, height = 20 ], b: View [ width = 36, height = 36 ]";
  const r = await compile(`App [ width = 600, height = 300,
      c: View [ width = { Math.max(104, this.contentWidth) }, padding = 8, layout: SimpleLayout [ axis = y, align = center ], ${kids} ],
      e: View [ width = { Math.max(104, this.contentWidth) }, padding = 8, layout: SimpleLayout [ axis = y, align = end ], ${kids} ],
      r: View [ height = { Math.max(104, this.contentHeight) }, padding = 8, layout: SimpleLayout [ axis = x, align = center ], ${kids} ],
      fixed: View [ width = 200, layout: SimpleLayout [ axis = y, align = center ], ${kids} ] ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.deepEqual([app.c.width, app.c.a.x, app.c.b.x], [104, 34, 26]);
    assert.deepEqual([app.e.a.x, app.e.b.x], [68, 52]);
    assert.deepEqual([app.r.height, app.r.a.y, app.r.b.y], [104, 34, 26]);
    app.c.b.width = 200; settle();
    assert.deepEqual([app.c.width, app.c.a.x, app.c.b.x], [216, 90, 0], "it grows with them");
    app.c.b.width = 36; settle();
    assert.deepEqual([app.c.width, app.c.a.x, app.c.b.x], [104, 34, 26], "and comes back");
    assert.equal(app.fixed.contentWidth, 36, "what a wider view holds is as wide as its widest child");
  } finally { app.discard(); }
});

await test("a color attribute bound to text in the data takes the color it names; text that names none is said, and the default stands", async () => {
  const r = await compile(`class Chip extends View [ tint: Color = black ] App [ width = 100, height = 100,
    d: Dataset { { "c": "#2E6FE0", "name": "crimson", "n": 255, "alpha": "#0000FF80", "bad": "no such" } }, datapath = { app.d.value },
    a: View [ fill = :c ], b: Text [ textColor = :c, text = "x" ], c: View [ fill = :name ], e: View [ fill = :n ],
    f: Chip [ tint = :c ], g: View [ fill = :alpha ], g2: View [ fill = { :alpha } ], h: View [ fill = :bad ], i: View [ fill = :missing ] ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const said = [], was = console.error;
  console.error = (m) => said.push(String(m));
  const app = settleHeadless(r.program);
  try {
    assert.deepEqual([app.a.fill, app.b.textColor, app.c.fill, app.e.fill, app.f.tint], [0x2E6FE0, 0x2E6FE0, 0xDC143C, 255, 0x2E6FE0]);
    assert.equal(app.g.fill, app.g2.fill, "with its alpha, as a { } gives it");
    assert.deepEqual([app.h.fill, app.i.fill], [null, null]);
    assert.equal(said.filter((m) => m.includes("no such")).length, 1);
    app.d.set(["c"], "gold"); settle();
    assert.equal(app.a.fill, 0xFFD700, "and follows the data");
  } finally { console.error = was; app.discard(); }
});

await test("a drag whose view goes away ends once, canceled, while its handler can still hear", async () => {
  const src = (how) => `App [ width = 400, height = 300, log: string = "", d: Dataset { { "a": [ { "id": 1 }, { "id": 2 } ] } },
    list: View [ datapath = { app.d.value }, View [ datapath = :a[], identityKey = :id, width = 100, height = 30, n: number = { :id },
      onDragStart(e: PointerEvent) { app.log += "s" + this.n }, onDrag(e: PointerEvent) { app.log += "d"; ${how} },
      onDragEnd(e: DragEndEvent) { app.log += (e.canceled ? "[canceled " : "[end ") + this.n + "]" } ] ] ]`;
  for (const [how, want] of [["app.d.removeAt(['a'], 0)", "s1d[canceled 1]"], ["app.d.removeAt(['a'], 1)", "s1dd[end 1]"], ["", "s1dd[end 1]"]]) {
    const r = await compile(src(how), {});
    assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
    const app = settleHeadless(r.program);
    try {
      const sink = app.list.children[0].$inputSink();
      sink("dragStart", 5, 5, {}); sink("drag", 9, 9, {}); settle();
      sink("drag", 12, 12, {}); settle();
      sink("dragEnd", 12, 12, { canceled: false }); settle();
      assert.equal(app.log, want, how || "no change");
    } finally { app.discard(); }
  }
});

await test("align = stretch: a view given a size of 0 stretches to 0 — a hidden sibling and a re-centring pane do not cycle", async () => {
  const r = await compile(`App [ width = 800, height = 600, show: boolean = true, hw: number = 0,
      hall: View [ width = { app.hw }, height = 400,
        layout: SimpleLayout [ axis = y, align = stretch ],
        pane: View [ flexes = true,
          map: View [ x = { Math.max(0, (parent.width - this.width) / 2) }, width = 0, height = 600 ] ],
        bar: View [ visible = { app.show }, width = 100, height = 60 ] ],
      col: View [ x = 0, y = 450, layout: SimpleLayout [ axis = y, align = stretch ],
        a: View [ height = 20, View [ width = 90, height = 10 ] ], b: View [ width = 40, height = 20 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.hall.layout.sizedByChildren("width"), false, "a `{ }` reading no laid child gives the column its size");
    assert.equal(app.hall.pane.width, 0, "the band is 0, and stretch fills it");
    app.show = false; settle();
    assert.equal(app.hall.pane.width, 0, "the sibling hides: still the band, no cycle");
    app.hw = 300; settle();
    assert.equal(app.hall.pane.width, 300, "the band grows and the pane follows it");
    assert.equal(app.hall.pane.map.x, 150);
    assert.equal(app.col.layout.sizedByChildren("width"), true, "a column with no width measures its children");
    assert.equal(app.col.a.width, 90, "…so its line stands: the content-sized child stretches to the widest");
  } finally { app.discard(); }
});

await test("a constraint cycle through a layout's stretch names the stretched size in its loop", async () => {
  // a column sized from its children, stretching a pane whose content follows
  // the pane's own width: the author's loop (layout-ownership.md §4 — a read
  // through another attribute is not seen), so the message must say where it is
  const r = await compile(`App [ width = 800, height = 600, show: boolean = true,
      hall: View [ height = 400, layout: SimpleLayout [ axis = y, align = stretch ],
        pane: View [ flexes = true,
          map: View [ x = { Math.max(0, (parent.width - this.width) / 2) }, width = 0, height = 600 ] ],
        bar: View [ visible = { app.show }, width = 100, height = 60 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    app.show = false;
    assert.throws(() => settle(), (e) => /constraint cycle/.test(e.message)
      && /The loop: .*View\.width \(stretched by View's SimpleLayout\[y\]\) \(at app\.hall\.pane\)/.test(e.message), "the loop names the pane's width");
  } finally { app.discard(); }
});

// A size that measures its children in only one branch measures them only while
// that branch is taken. Wired, `{ app.phone ? this.contentHeight : 600 }` carried
// the edges of both branches, so the row was judged sized by its children and
// stretched its scroller to the scroller's content (1000) instead of to the 600
// band: nothing scrolled (Venue 31's checkout pane). Both axes.
await test("align = stretch: a size that reads its content only in a branch not taken is the band", async () => {
  const r = await compile(`App [ width = 1000, height = 800, phone: boolean = false,
      row: View [ width = 100%, height = { app.phone ? this.contentHeight : 600 },
        layout: SimpleLayout [ axis = x, align = stretch ],
        main: View [ flexes = true, scrolls = y, View [ width = 300, height = 1000 ] ],
        side: View [ width = 200 ] ],
      col: View [ y = 700, height = 100, width = { app.phone ? this.contentWidth : 500 },
        layout: SimpleLayout [ axis = y, align = stretch ],
        main: View [ flexes = true, scrolls = x, View [ width = 900, height = 30 ] ],
        side: View [ height = 20 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.deepEqual([app.row.height, app.row.main.height, app.row.side.height], [600, 600, 600], "a row: stretched to its 600");
    assert.deepEqual([app.col.width, app.col.main.width, app.col.side.width], [500, 500, 500], "a column: stretched to its 500");
    app.phone = true; settle();
    assert.equal(app.row.layout.sizedByChildren("height"), true, "the branch taken now measures the children");
    assert.equal(app.row.main.height, 1000, "…and the line stands: the tallest content");
    assert.equal(app.col.main.width, 900);
    app.phone = false; settle();
    assert.deepEqual([app.row.main.height, app.col.main.width], [600, 500], "and back to the band");
  } finally { app.discard(); }
});

await test("align: a child sized wider than the band keeps the line — it never hangs out both sides", async () => {
  const r = await compile(`App [ width = 400, height = 200,
      narrow: View [ x = 0, y = 0, width = 80, height = 100,
        layout: SimpleLayout [ axis = y, spacing = 0, align = center ],
        wide: View [ width = 200, height = 20 ], small: View [ width = 40, height = 20 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.narrow.wide.x, 0, "the over-wide child starts at the origin, not at -60");
    assert.equal(app.narrow.small.x, 80, "its siblings centre on the line it set");
  } finally { app.discard(); }
});

await test("align: a size that ARRIVES — a measured Text centres in the band it lands in", async () => {
  const r = await compile(`App [ width = 400, height = 200,
      col: View [ x = 0, y = 0, width = 300, height = 100,
        layout: SimpleLayout [ axis = y, spacing = 4, align = center ],
        long: Text [ fontSize = 14, wrap = false, text = "a much longer measured line" ],
        short: Text [ fontSize = 14, wrap = false, text = "short" ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    const mid = (v) => +(v.x + v.width / 2).toFixed(3);
    assert.ok(app.col.long.width > 0 && app.col.long.width < 300, "the measurement arrived and is the widest");
    assert.ok(app.col.long.width > app.col.short.width);
    assert.equal(mid(app.col.long), 150, "the WIDEST measured run centres in the 300 band (it was pinned at 0)");
    assert.equal(mid(app.col.short), 150, "…and so does the short one — on the view, not on its sibling");
  } finally { app.discard(); }
});

await test("align: WrappingLayout — one row aligns in the view, two or more align per row", async () => {
  const r = await compile(`App [ width = 600, height = 500,
      one: View [ x = 0, y = 0, width = 380, height = 90,
        layout: WrappingLayout [ spacing = 8, align = center ],
        a: View [ width = 80, height = { parent.height - 40 } ], b: View [ width = 80, height = 20 ] ],
      endr: View [ x = 0, y = 100, width = 380, height = 90,
        layout: WrappingLayout [ spacing = 8, align = end ],
        a: View [ width = 80, height = 30 ] ],
      many: View [ x = 0, y = 200, width = 180, height = 300,
        layout: WrappingLayout [ spacing = 8, rowSpacing = 8, align = center ],
        a: View [ width = 100, height = 40 ], b: View [ width = 100, height = 20 ],
        c: View [ width = 60, height = 30 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.one.a.height, 50, "the constraint resolved against the flow's view");
    assert.equal(app.one.a.y, 20, "a flow that never wrapped IS the content: centre it in the view's height");
    assert.equal(app.one.b.y, 35);
    assert.equal(app.endr.a.y, 60, "end, same band");
    assert.equal(app.many.a.y, 0, "three children, two rows: the band is the ROW again…");
    assert.equal(app.many.b.y, 53, "…so the tall box's 300 never enters it");
    assert.equal(app.many.c.y, 48);
  } finally { app.discard(); }
});

await test("align = baseline: the shared line, not the band — a tall box does not move it", async () => {
  const r = await compile(`App [ width = 600, height = 300,
      r: View [ x = 0, y = 0, width = 500, height = 200,
        layout: SimpleLayout [ axis = x, spacing = 8, align = baseline ],
        big: Text [ fontSize = 24, text = "height" ], sm: Text [ fontSize = 13, text = "from" ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    const bl = (v) => +(v.y + v.baseline).toFixed(3);
    assert.equal(bl(app.r.big), bl(app.r.sm), "one baseline");
    assert.equal(app.r.big.y, 0, "the deepest baseline sits at the row's top — the 200 height is not a band");
  } finally { app.discard(); }
});

await test("a layout written in a class body reads that class's instance as `classroot`", async () => {
  // It read the enclosing scope instead: `spacing = { classroot.gap }` was NaN and
  // every child after the first sat at y = NaN, with no error (2026-09-14).
  const r = await compile(`
    class Stack extends View [ gap: number = 14,
        layout: SimpleLayout [ axis = y, spacing = { classroot.gap } ] ]
    class Panel extends View [ n: number = 5,
        box: View [ layout: SimpleLayout [ axis = y, spacing = { classroot.n } ],
            p: View [ width = 10, height = 10 ], q: View [ width = 10, height = 10 ] ] ]
    App [ width = 400, height = 400,
        outer: Stack [ gap = 30, a: View [ width = 10, height = 10 ],
            inner: Stack [ gap = 2, b: View [ width = 10, height = 10 ], c: View [ width = 10, height = 10 ] ] ],
        pn: Panel [ n = 7 ] ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.outer.inner.y, 40, "the outer Stack's own gap");
    assert.equal(app.outer.inner.c.y, 12, "the nested Stack's own gap, not its parent's");
    assert.equal(app.pn.box.q.y, 17, "a layout at a use site inside a class still reads that class");
  } finally { app.discard(); }
});

await test("WrappingLayout: indent / hangingIndent inset the first row and the rest; justify end and fill", async () => {
  const r = await compile(`App [ width = 600, height = 400,
      p: View [ width = 200, layout: WrappingLayout [ spacing = 10, rowSpacing = 0, indent = 30, hangingIndent = 12 ],
        a: View [ width = 80, height = 10 ], b: View [ width = 80, height = 10 ],
        c: View [ width = 80, height = 10 ], d: View [ width = 80, height = 10 ], e: View [ width = 80, height = 10 ] ],
      e: View [ width = 200, layout: WrappingLayout [ spacing = 0, justify = end ],
        a: View [ width = 50, height = 10 ], b: View [ width = 50, height = 10 ] ],
      f: View [ width = 200, layout: WrappingLayout [ spacing = 10, rowSpacing = 0, justify = fill ],
        a: View [ width = 50, height = 10 ], b: View [ width = 50, height = 10 ], c: View [ width = 50, height = 10 ],
        d: View [ width = 50, height = 10 ], e: View [ width = 50, height = 10 ] ],
    ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    // indent 30: a at 30, b at 120; c would end at 210 > 200 → row two at the hanging indent 12
    assert.deepEqual([app.p.a.x, app.p.b.x], [30, 120], "the first row starts at indent");
    assert.deepEqual([app.p.c.x, app.p.d.x, app.p.c.y], [12, 102, 10], "later rows start at hangingIndent");
    assert.deepEqual([app.p.e.x, app.p.e.y], [12, 20], "and every row after, too");
    assert.deepEqual([app.e.a.x, app.e.b.x], [100, 150], "justify = end sits the row against the right edge");
    // fill: row one holds a b c (50+10+50+10+50 = 170, slack 30 → 15 into each of two gaps); the
    // LAST row (d e) is left ragged at start, as justified text leaves its last line
    assert.deepEqual([app.f.a.x, app.f.b.x, app.f.c.x], [0, 75, 150], "justify = fill spreads a full row's slack into its gaps");
    assert.deepEqual([app.f.d.x, app.f.e.x, app.f.d.y], [0, 60, 10], "the last row stays ragged");
  } finally { app.discard(); }
});

await test("align = baseline: the checker refuses a stack, and a laid child that declares none — naming the rewrite", async () => {
  const stack = await compile(`App [ width = 100, height = 100, s: View [ layout: SimpleLayout [ axis = y, align = baseline ], Text [ text = "a" ] ] ]`, {});
  assert.match(stack.errors[0]?.message ?? "", /a stack has no line.*start \| center \| end/);
  const bare = await compile(`App [ width = 100, height = 100, r: View [ layout: SimpleLayout [ axis = x, align = baseline ], Text [ text = "a" ], box: View [ width = 10, height = 10 ] ] ]`, {});
  assert.match(bare.errors[0]?.message ?? "", /View declares no baseline.*declare 'baseline: number = \{ <label>\.y \+ <label>\.baseline \}' on View/);
  // …and the two ways a child answers: a use-site declaration, or leaving the arrangement
  const decl = await compile(`App [ width = 100, height = 100, r: View [ layout: SimpleLayout [ axis = x, align = baseline ], Text [ text = "a" ], box: View [ width = 10, height = 10, baseline: number = 8 ] ] ]`, {});
  assert.equal(decl.errors.length, 0, decl.errors.map((e) => e.message).join("; "));
  // a Spacer is a flow-axis thing: never aligned, so a baseline row asks it for nothing
  const spaced = await compile(`App [ width = 100, height = 100, r: View [ width = 100, layout: SimpleLayout [ axis = x, align = baseline ], Text [ text = "a" ], Spacer [ ], Text [ fontSize = 20, text = "b" ] ] ]`, {});
  assert.equal(spaced.errors.length, 0, spaced.errors.map((e) => e.message).join("; "));
  const out = await compile(`App [ width = 100, height = 100, r: View [ layout: SimpleLayout [ axis = x, align = baseline ], Text [ text = "a" ], box: View [ width = 10, height = 10, ignoreLayout = true ] ] ]`, {});
  assert.equal(out.errors.length, 0, out.errors.map((e) => e.message).join("; "));
});

await test("align = baseline: a Markdown claims its FIRST line's baseline; a document opening with a list claims none", async () => {
  const r = await compile(`App [ width = 600, height = 400,
    row: View [ width = 560, layout: SimpleLayout [ axis = x, spacing = 12, align = baseline ],
      t:  Text [ fontSize = 16, text = "label" ],
      md: Markdown [ width = 300, text = "A first line of prose long enough to wrap onto a second line inside three hundred pixels of measure" ] ],
    list: View [ width = 560, layout: SimpleLayout [ axis = x, spacing = 12, align = baseline ],
      t:  Text [ text = "x" ],
      md: Markdown [ width = 300, text = "- an item" ] ],
  ]`, {});
  assert.equal(r.errors.length, 0, "the checker accepts a Markdown under align = baseline (its schema claims one): " + r.errors.map((e) => e.message).join("; "));
  const errs = []; const orig = console.error; console.error = (m) => errs.push(String(m));
  const app = settleHeadless(r.program);
  try {
    console.error = orig;
    const bl = (v) => +(v.y + v.baseline).toFixed(3);
    assert.equal(typeof app.row.md.baseline, "number", "a prose-first Markdown claims a baseline");
    assert.ok(app.row.md.baseline > 0 && app.row.md.baseline < app.row.md.height, "…inside its own box, on its first line");
    assert.equal(bl(app.row.t), bl(app.row.md), "the label and the Markdown's first line share the row's baseline");
    assert.equal(app.list.md.baseline, null, "a list-first document declares none");
    assert.equal(errs.filter((m) => /Markdown declares no baseline/.test(m)).length, 1, "…and the row refuses it once, by name: " + errs.join(" | "));
    assert.equal(app.list.md.y, 0, "…placing it at the line's start");
  } finally { console.error = orig; app.discard(); }
});

await test("align = baseline BOUND: the runtime refuses a baseline-less child once, contained, and keeps arranging", async () => {
  const r = await compile(`App [ width = 100, height = 100, mode: string = "baseline",
    r: View [ layout: SimpleLayout [ axis = x, align = { app.mode == "baseline" ? "baseline" : "start" } ],
      t: Text [ text = "a" ], box: View [ width = 10, height = 10 ] ] ]`, {});
  assert.equal(r.errors.length, 0, "a bound align is beyond the checker; it compiles");
  const errs = []; const orig = console.error; console.error = (m) => errs.push(String(m));
  const app = settleHeadless(r.program);   // attached: a refusal is judged only on an attached child
  try {
    app.r.width = 90; settle(); app.r.width = 80; settle();   // re-lays twice more
    console.error = orig;
    assert.equal(errs.length, 1, "reported once, not per re-lay");
    assert.match(errs[0], /View declares no baseline/);
    assert.equal(app.r.box.y, 0, "the child sits at the line's start; the row still lays out");
  } finally { console.error = orig; app.discard(); }
});

await test("P2-2: explain() names the layout that owns a child's geometry", async () => {
  const r22 = await compile(`App [ width = 200, height = 200,
    col: View [ width = 100,
      layout: SimpleLayout [ axis = y, spacing = 4 ],
      a: View [ width = 10, height = 10 ],
      b: View [ width = 10, height = 10 ],
    ],
  ]`, {});
  assert.equal(r22.errors.length, 0, r22.errors.map((e) => e.message).join("; "));
  const app = buildProgram(r22.program);
  try {
    const p = explain(app.col.b, "y");
    assert.ok(p.constraint !== null, "layout ownership reports as a constraint");
    assert.equal(p.constraint.writer, "SimpleLayout", "…and the WRITER is named");
    const own = explain(app.col, "width");
    assert.ok(own.constraint === null || own.constraint.writer === null, "authored slots name no machinery writer");
  } finally {
    app.discard();
  }
});

await test("declaration order is the author's business — decls after the App, forward extends, and the two unbuildable shapes (ruled 2026-08-06)", async () => {
  // The parser accepts declarations on either side of the root instance, and
  // programSchemas builds in dependency order regardless of source order —
  // the natural writing motion (a class extracted and pasted at the bottom)
  // compiles. What still refuses, loudly: an inheritance cycle, and a second
  // root instance.
  const errs = (src) => check(parseProgram(src)).map((e) => e.message);
  assert.deepEqual(errs("App [ width = 10, height = 10, k: K [ ] ]\nclass K extends View [ f: number = 7 ]"), [],
    "a class after the App compiles");
  assert.deepEqual(errs("class A extends B [ g: number = 2 ]\nclass B extends View [ f: number = 1 ]\nApp [ width = 10, a: A [ ] ]"), [],
    "extends reaches a class declared below");
  assert.match(errs("class A extends B [ ]\nclass B extends A [ ]\nApp [ width = 10 ]").join("; "),
    /extend each other \(an inheritance cycle\).*break the loop/s);
  assert.equal(errs("class A extends B [ ]\nclass B extends A [ ]\nApp [ width = 10 ]").length, 1,
    "the cycle reports ONCE — no unknown-base echo for the partner");
  assert.throws(() => parseProgram("App [ width = 10 ]\nApp [ width = 5 ]"), /expected end of input/,
    "one root instance, still");
  // and the late class is a full citizen at runtime
  const app = buildProgram(await compiled("App [ width = 10, height = 10, k: K [ ] ]\nclass K extends View [ f: number = 7 ]"));
  assert.equal(app.k.f, 7, "a class declared below the App instantiates");
});

await test("a declared type is TypeScript's — an unknown name in it is reported at the declaration", async () => {
  const r = await compile("class A extends View [ k: Widget ]\nApp [ width=1, A [ ] ]");
  assert.match(r.errors[0]?.message ?? "", /unknown type 'Widget' in 'Widget' — a declared type is TypeScript's/);
  assert.equal(r.errors[0].pos.line, 1, "at the declaration");
});

await test("declarations and signatures take TypeScript's types, and keep Declare's member syntax beside them", async () => {
  const pre = `schema Session [ id: number ]\nclass Panel extends View [ ]\nscript { type Pick2 = "a" | "b" }\n`;
  const run = async (decl) => {
    const r = await compile(pre + `App [ width=1, height=1, ${decl} ]`);
    assert.deepEqual(r.errors.map((e) => e.message), [], decl);
    const app = instantiate(parseProgram(r.source)); settle();
    const v = app.v; app.discard(); return v;
  };
  assert.deepEqual(await run(`v: Array<number> = [1, 2]`), [1, 2]);
  assert.deepEqual(await run(`v: Record<string, number> = { { a: 1 } }`), { a: 1 });
  assert.ok((await run(`v: Map<string, number> = { new Map() }`)) instanceof Map);
  assert.equal(await run(`v: 1 | 2 | 3 = 2`), 2);
  assert.equal(await run(`v: string | null = null`), null);
  assert.equal(await run(`v: string? = "x"`), "x");
  assert.equal(await run(`v: Panel | null = null`), null);
  assert.deepEqual(await run(`v: { a: number; b: string } = { { a: 1, b: "x" } }`), { a: 1, b: "x" });
  assert.deepEqual(await run(`v: [number, number] = [3, 4]`), [3, 4]);
  assert.equal(typeof await run(`v: (x: number) => number = { (x: number) => x * 2 }`), "function");
  assert.equal(await run(`v: Pick2 = "b"`), "b");
  assert.equal(await run(`v: Session["id"] = 5`), 5);
  assert.deepEqual(await run(`v: (string | number)[] = [1, "a"]`), [1, "a"]);
  // TypeScript judges the names and the defaults, at the declaration
  const refuse = async (decl, re) => { const r = await compile(pre + `App [ width=1, height=1, ${decl} ]`); assert.match(r.errors[0]?.message ?? "clean", re, decl); };
  await refuse(`v: Map<string, Nmber> = { new Map() }`, /unknown type 'Nmber' in 'Map<string, Nmber>'/);
  await refuse(`v: number[] = ["x"]`, /this default is not a number\[\]/);
  await refuse(`v: Record<string, number> = { { a: "x" } }`, /does not fit 'v', typed Record<string, number> — Type 'string' is not assignable to type 'number'/);
  // a value written object-style is named as one, not taken for a type
  await refuse(`v: { a: 1 }`, /declares an object TYPE with no value — to set 'v' to a value, write 'v = \{ \{ … \} \}'/);
  await refuse(`v: [1, 2]`, /declares a tuple TYPE with no value/);
  // the member syntax keeps its meaning: a spaced `[` opens a named child
  const child = await compile(`App [ width=1, height=1, w: View [ width = 4 ] ]`);
  assert.deepEqual(child.errors.map((e) => e.message), []);
  // signatures: TypeScript's types and its optional parameter
  const sig = await compile(pre + `App [ width=1, height=1, n: number = 0,
    f(m: Map<string, number>, c?: number): number { return m.size + (c ?? 0) },
    onInit() { n = f(new Map([["a", 1]]), 2) } ]`);
  assert.deepEqual(sig.errors.map((e) => e.message), []);
  const app = instantiate(parseProgram(sig.source)); settle();
  assert.equal(app.n, 3);
  app.discard();
});

await test("check() validates class declarations, every error positioned", () => {
  const errs = (src) => check(parseProgram(src)).map((e) => e.message);
  assert.match(errs("class A extends Widget [ ]\nApp [ width=1 ]")[0], /unknown base 'Widget'.*line 1, col 17/s);
  assert.match(errs("class View extends View [ ]\nApp [ width=1 ]")[0], /'View' is a built-in class — a class of the program can't take its name/);
  assert.match(errs("class A extends View [ x: number = 1 ]\nApp [ width=1 ]")[0],
    /View already has an attribute 'x' — a declaration introduces a new one/);
  assert.match(errs("class A extends View [ k: string = 5 ]\nApp [ width=1 ]")[0],
    /A\.k's default expects a string, got the number 5/);
  assert.match(errs("class A extends View [ k: Length = 50% ]\nApp [ width=1 ]")[0],
    /percent default would resolve against each instance's parent/);
  // The styling rung's ruled R6 unlock: a declaration default MAY be a
  // binding (`labelColor: Color = { theme.buttonText }` — the live rank-1
  // fallback below every provision); its syntax still checks, positioned.
  assert.equal(errs("class A extends View [ k: number = { 1 } ]\nApp [ width=1 ]").length, 0,
    "a declaration default may be a { } binding (ruled)");
  assert.match(errs("class A extends View [ k: number = { 1 + } ]\nApp [ width=1 ]")[0],
    /A\.k's default = \{ … \} is not a valid expression/);
});

await test("check(): a class body checks as an instance of the class itself", () => {
  const errs = check(parseProgram(`class A extends View [ zap = 1, onClik() { } ]\nApp [ width=1 ]`));
  assert.equal(errs.length, 1, "onClik is an ordinary method (a warning, at compile)");
  assert.match(errs[0].message, /A has no attribute 'zap'/);
});

await test("check() flags a class that contains itself, directly or transitively", () => {
  const direct = check(parseProgram("class A extends View [ A [ ] ]\nApp [ width=1 ]"));
  assert.match(direct[0].message, /class A contains itself/);
  const mutual = check(parseProgram("class A extends View [ B [ ] ]\nclass B extends View [ A [ ] ]\nApp [ width=1 ]"));
  assert.equal(mutual.filter((e) => /contains itself/.test(e.message)).length, 2);
});

await test("check(): declarations, methods, and named children share one member namespace", () => {
  const msgs = check(parseProgram("App [ width=1, n: number = 1, n() { }, k: View [ ], k: number = 2 ]"))
    .map((e) => e.message);
  assert.ok(msgs.some((m) => /App\.n: 'n' is already declared .* members share one namespace/.test(m)), msgs.join("\n"));
  assert.ok(msgs.some((m) => /App\.k: 'k' is already a child/.test(m)));
});

await test("check(): reserved words cannot be declared, named, or shadowed by parameters", () => {
  const msgs = check(parseProgram("App [ width=1, parent: number = 1, classroot: View [ ], m(classroot) { } ]"))
    .map((e) => e.message);
  assert.match(msgs[0], /'parent' is a reserved word \(language §3.* cannot be declared; choose another name/);
  assert.match(msgs[1], /'classroot' is a reserved word \(language §3.* a child cannot take its name; rename the child \(e\.g\. 'classroot/);
  assert.match(msgs[2], /a parameter may not be named 'classroot'/);
});

await test("compile(): 'classroot' is valid only inside a class body — App / style bundle reject it", async () => {
  // classroot names the root of the component you are defining — meaningful only
  // inside a class body. Every other { } context rejects it (DECLARE4003).
  const inApp = await compile(`App [ count: number = 0, Text [ text = { "" + classroot.count } ] ]`, {});
  assert.equal(inApp.source, null, "classroot in the App body must not compile");
  assert.match(inApp.errors[0].message, /'classroot' is the root of a class you define — valid only inside a class body.*in the App/);
  // a use-site classroot inside the App is equally rejected
  const useSite = await compile(`class Chip extends View [ n: number = 0 ]\nApp [ v: number = 1, Chip [ n = { classroot.v } ] ]`, {});
  assert.equal(useSite.source, null, "classroot at an App use-site must not compile");
  // a style bundle body (the prose run vehicle) is not a class definition either
  const inBundle = await compile(`style B [ textColor = { classroot.y } ]\nApp [ width = 10, height = 10, HTMLText [ html = "<span class='B'>x</span>" ] ]`, {});
  assert.equal(inBundle.source, null, "classroot in a style bundle must not compile");
  // inside a class body it is fine, at any depth
  const inClass = await compile(`class Row extends View [ label: string = "", sel: boolean = false,\n  hdr: View [ onClick() { classroot.sel = true }, Text [ text = { classroot.label } ] ] ]\nApp [ Row [ label = "hi" ] ]`, {});
  assert.deepEqual(inClass.errors, [], "classroot in a class body compiles");
  // bare names and app. reach App attributes without classroot
  assert.deepEqual((await compile(`App [ count: number = 0, Text [ text = { "" + count } ] ]`, {})).errors, []);
  assert.deepEqual((await compile(`App [ count: number = 0, Text [ text = { "" + app.count } ] ]`, {})).errors, []);
  // and a bare App-name rewrite stays idempotent (no classroot leaks into App output)
  const zipSrc = `App [ zip: number = 2, Text [ text = { "" + zip } ] ]`;
  const own = ownPart((await compile(zipSrc, {})).source, zipSrc);
  assert.ok(own.includes("this.$root.zip") && !own.includes("classroot"),
    "App bodies resolve to this.$root, never classroot");
  assert.equal(ownPart((await compile(own, {})).source, zipSrc), own, "resolve twice = resolve once");
});

await test("compile(): bare-slot forms inside { } name their fix — colors and statements (field report A3/A4)", async () => {
  // A3 — a bare `#`-hex color inside { }: the generic "Invalid character" names the quoted form.
  const hex = await compile(`App [ Text [ text = "hi", textColor = { #334455 } ] ]`, {});
  assert.equal(hex.source, null);
  assert.match(hex.errors[0].message, /inside \{ \} a color is a string or a number: write "#334455" \(or 0x334455\)/);
  // shorthand is expanded so the suggestion is exact
  assert.match((await compile(`App [ Text [ textColor = { #f00 } ] ]`, {})).errors[0].message, /0xff0000/);
  // 8-hex (alpha) passes straight through
  assert.match((await compile(`App [ Text [ textColor = { #33445566 } ] ]`, {})).errors[0].message, /0x33445566/);
  // A3c — a NAMED color inside { } resolves to a targeted diagnostic, not flat "unresolved"
  const named = await compile(`App [ Text [ textColor = { navy } ] ]`, {});
  assert.equal(named.source, null);
  assert.match(named.errors[0].message, /'navy' is a named color .* write "navy" \(or 0x000080\)/);
  assert.equal(named.diagnostics.find((d) => d.message.includes("named color")).code, "DECLARE4004");
  // a DECLARED attribute that happens to share a color's name still resolves normally
  assert.deepEqual((await compile(`App [ teal: number = 1, Text [ text = { "" + teal } ] ]`, {})).errors, []);
  // A4 — statements where an attribute value must be one expression
  const stmts = await compile(`App [ n: number = { let x = 1; x + 2 } ]`, {});
  assert.equal(stmts.source, null);
  assert.match(stmts.errors[0].message, /an attribute value is one expression, not statements; move the logic into a method/);
  // a valid single expression is untouched
  assert.deepEqual((await compile(`App [ n: number = { 1 + 2 } ]`, {})).errors, []);
});

await test("check(): 'app' is a reserved word — not declarable, nameable, or a parameter", () => {
  const msgs = check(parseProgram("App [ width=1, app: number = 1, k: View [ ], m(app) { } ]"))
    .map((e) => e.message);
  assert.match(msgs[0], /'app' is a reserved word \(language §3.* cannot be declared/);
  assert.match(msgs[1], /a parameter may not be named 'app'/);
});

await test("check(): a named child may not take an attribute's name", () => {
  const [err] = check(parse("View [ clip: View [ ] ]"));
  assert.match(err.message, /View\.clip is an attribute — a child may not take an attribute's name/);
});

// ── R6: instantiate — user components, classroot, named children ────────────

await test("a user component instantiates many times with per-instance state", async () => {
  const app = buildProgram(await compiled(`class Box extends View [ tone: number = 7, width = 100, height = { this.width / 2 } ]
App [ width=500, height=100, Box [ ], Box [ tone = 9, width = 200 ], Box [ height = 33 ] ]`));
  settle();
  const [b0, b1, b2] = app.children;
  assert.deepEqual([b0.tone, b0.width, b0.height], [7, 100, 50], "class-body defaults + constraint");
  assert.deepEqual([b1.tone, b1.width, b1.height], [9, 200, 100], "instance values; the class constraint re-ran");
  assert.equal(b2.height, 33, "an instance literal overrides the class-body constraint (nearest wins, no ownership fight)");
  b0.tone = 8;
  assert.deepEqual([b0.tone, b1.tone], [8, 9], "declared attributes are per-instance state");
  assert.equal(b0.constructor, b1.constructor, "instances share one synthesized class");
});

await test("declared attributes are fully reactive: constraints re-run, writes are equality-gated", async () => {
  const app = buildProgram(await compiled(`class Box extends View [ n: number = 2, width = { this.n * 10 } ]
App [ width=1, height=1, Box [ ] ]`));
  settle();
  const box = app.children[0];
  assert.equal(box.width, 20);
  box.n = 5;
  settle();
  assert.equal(box.width, 50, "a constraint reading a declared attribute re-runs on its write");
});

await test("classroot wires per member origin: body children point at the instance, the instance outward", async () => {
  const app = buildProgram(await compiled(`class W extends View [ inner: View [ deep: View [ ] ] ]
App [ width=1, height=1, w: W [ site: View [ ] ] ]`));
  const w = app.w;
  assert.equal(w.classroot, app, "the instance is written in App's body");
  assert.equal(w.inner.classroot, w, "a class-body child belongs to the class instance");
  assert.equal(w.inner.children[0].classroot, w, "…at any depth");
  assert.equal(w.site.classroot, app, "a use-site child is written in App's body");
  assert.equal(app.classroot, null, "nothing encloses the root");
});

await test("named children are members: real properties, on the parent, collision-guarded", async () => {
  const app = buildProgram(await compiled("App [ width=1, height=1, box: View [ cap: Text [ ] ] ]"));
  assert.equal(app.box, app.children[0]);
  assert.equal(app.box.cap, app.box.children[0], "the name lives on the child's parent");
  assert.equal(app.cap, undefined);
  await assert.rejects(
    async () => build("App [ width=1, height=1, demoSources: View [ ] ]"),
    /'demoSources' is a member of the running App \(the runtime's own\)/,
    "refused in the source (the instantiate backstop still stands for a direct instantiate)"
  );
});

await test("a declared attribute may not shadow a runtime built-in (instantiation-context fact)", () => {
  const src = "class Bad extends View [ exposes: number = 1 ]\nApp [ width=1, height=1, Bad [ ] ]";
  const errs = check(parseProgram(src));
  assert.equal(errs.length, 1, "refused in the source, from the pinned runtime tables (the checker stays runtime-free)");
  assert.match(errs[0].message, /'exposes' is a member of the running View \(the runtime's own\) — a declared attribute cannot take its name/);
});

await test("class methods and handlers: per-instance, extraction-safe, overridable at the use site", async () => {
  const app = buildProgram(await compiled(`class Box extends View [ n: number = 1, twice() { return this.n * 2 } ]
App [ width=1, height=1, Box [ n = 21 ], Box [ twice() { return -1 } ] ]`));
  const f = app.children[0].twice;
  assert.equal(f(), 42, "extraction-safe (the R5 rule holds for class members)");
  assert.equal(app.children[1].twice(), -1, "a use-site method overrides the class's");
});

await test("onInit fires on user classes; a direct instantiate of a self-containing class still dies soundly", async () => {
  globalThis.__r6init = [];
  buildProgram(await compiled(`${TALLY}class W extends View [ onInit() { note("__r6init", this.constructor.name) }, View [ ] ]
App [ width=1, height=1, W [ ] ]`));
  assert.deepEqual(globalThis.__r6init, ["W"]);
  // instantiate(parseProgram(...)) without check: programSchemas throws its first error.
  assert.throws(
    () => instantiate(parseProgram("class A extends View [ A [ ] ]\nApp [ width=1 ]")),
    /class A contains itself/
  );
});

// ── R6: compile() — bare-name scope resolution ──────────────────────────────

const resolved = async (src) => {
  const r = await compile(src);
  assert.deepEqual(r.errors.map((e) => e.message), [], "compile expected clean");
  return r.source;
};

await test("compile() rewrites bare names to explicit reads: this / classroot / parent chains", async () => {
  const out = await resolved(`class W extends View [
    count: number = 1,
    grow() { count = count + 1 },
    clock: View [ now: number = 2,
      Text [ text = { \`\${now}/\${count}\` } ] ] ]
App [ width=1, height=1, W [ ] ]`);
  assert.match(out, /grow\(\) \{ this\.count = this\.count \+ 1 \}/, "level 0 (the class root's own member) is this");
  assert.match(out, /\$\{parent\.now\}/, "an intermediate member-carrying ancestor is a parent chain");
  assert.match(out, /\$\{classroot\.count\}/, "the body root is classroot, depth-independent");
});

await test("compile(): the 'app' noun rewrites to this.$root anywhere in the tree", async () => {
  // hostWidth is a built-in App attribute and `editing` is one the root declares
  // — `app` reaches both from any depth without a parent chain or a classroot
  // that happens to be the App.
  const src = `App [ width=1, height=1, editing: boolean = false,
    deep: View [ mid: View [ leaf: View [
      width = { app.hostWidth / 2 },
      onClick() { app.editing = true } ] ] ] ]`;
  const out = ownPart(await resolved(src), src);
  assert.match(out, /width = \{ this\.\$root\.hostWidth \/ 2 \}/, "app.X → this.$root.X regardless of depth");
  assert.match(out, /this\.\$root\.editing = true/, "app in a handler resolves too");
  assert.doesNotMatch(out, /\bapp\./, "no bare 'app' survives the rewrite");
});

await test("compile(): the anonymous-App top level — bare names in app-level bodies, App.zip lexically", async () => {
  const out = await resolved(`App [ width=1, height=1, zip: number = 9,
    total() { return zip },
    box: View [ zip: number = 2, Text [ text = { "" + zip + "/" + App.zip } ] ] ]`);
  assert.match(out, /total\(\) \{ return this\.zip \}/, "on the App root itself, bare = this (App IS the anonymous class)");
  assert.match(out, /parent\.zip/, "the nearer declaration wins");
  assert.match(out, /this\.\$root\.zip/, "App.zip resolves lexically to the App (this.$root, i.e. app) — the �11 qualified form; classroot is component-only");
});

await test("compile(): locals, parameters, and TS globals are never rewritten; shorthand stays an object literal", async () => {
  const out = await resolved(`App [ width=1, height=1, n: number = 3,
    m(n: number) { return n + Math.min(1, 2) },
    agg() { const k = [1].map(n => n * 2); return k[0] + n },
    obj() { return { n } } ]`);
  assert.match(out, /m\(n: number\) \{ return n \+ Math\.min\(1, 2\) \}/, "a parameter shadows the member; Math is a global");
  assert.match(out, /return k\[0\] \+ this\.n/, "an arrow's parameter shadows only inside it");
  assert.match(out, /return \{ n: this\.n \}/, "shorthand rewrites to a full property");
});

await test("compile(): an unresolvable bare name is a positioned error naming the scope chain", async () => {
  const r = await compile(`App [ width=1, height=1, count: number = 0,\n  Text [ text = { "" + coutn } ] ]`);
  assert.equal(r.source, null);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /cannot resolve 'coutn' — not a member of Text → App, a parameter, or one of the globals a body may use \(Math, JSON, Date, URL, console, …\) \(line 2, col 24\)/);
});

await test("compile(): shadowing a user-declared outer member warns, with the qualified spelling", async () => {
  const r = await compile(`class W extends View [ tone: number = 1,
    box: View [ tone: number = 2, Text [ text = { "" + tone } ] ] ]
App [ width=1, height=1, W [ ] ]`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].message,
    /bare 'tone' means box: View's here, shadowing W's 'tone' — write classroot\.tone to reach the outer one \(line 2, col \d+\)/);
  assert.match(r.source, /"" \+ parent\.tone/, "a warning never blocks — the nearer resolution stands");
});

await test("compile(): a sub-16px text field warns with the 16px rule and the fix named (DECLARE3005)", async () => {
  const r = await compile(`App [ width=400, height=300,\n  TextInput [ width=200, height=30, fontSize = 12, accessibilityLabel = "Name" ] ]`);
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].message, /a text field at 12px: iOS zooms the whole page toward any focused field smaller than 16px/);
  assert.match(r.warnings[0].message, /set fontSize = 16/, "the fix is named (AREPO-5)");
  const d = r.diagnostics.find((d) => d.code === "DECLARE3005");
  assert.equal(d?.severity, "warning", "a small field never blocks");
  assert.ok(r.source !== null, "the program still compiles");
});

await test("compile(): the 16px warning follows the nearest written size — inherited literals count, { } sizes stay silent", async () => {
  const inherited = await compile(`App [ width=400, height=300, fontSize = 12,\n  TextInput [ width=200, height=30, accessibilityLabel = "Name" ] ]`);
  assert.equal(inherited.warnings.length, 1, "a field inheriting a written 12px warns");
  const computed = await compile(`App [ width=400, height=300,\n  TextInput [ width=200, height=30, fontSize = { app.width > 500 ? 12 : 16 }, accessibilityLabel = "Name" ] ]`);
  assert.deepEqual(computed.warnings, [], "a computed size is unknowable — no guess, no warning");
  const fine = await compile(`App [ width=400, height=300, fontSize = 12,\n  TextInput [ width=200, height=30, fontSize = 16, accessibilityLabel = "Name" ] ]`);
  assert.deepEqual(fine.warnings, [], "the field's own 16 overrides the inherited 12");
});

await test("compile(): full gesture control (raw touch on the App) exempts the 16px warning — the runtime locks the zoom instead", async () => {
  const r = await compile(`App [ width=400, height=300, onTouchStart(e: TouchEvent) { },\n  TextInput [ width=200, height=30, fontSize = 12, accessibilityLabel = "Name" ] ]`);
  assert.deepEqual([r.errors, r.warnings], [[], []]);
});

// `scrollsX` was removed with the rename tables: a suggestion keys on the priors
// a newcomer ARRIVES with — CSS and React names — never on our own rolling
// deprecations, which serve a population that does not exist and leak history
// into a surface that should read as one current design. What remains is not
// deprecation: an inner-cap miss is an ordinary typo.
await test("compile(): an inner-cap miss names its exact rewrite", async () => {
  const cases = [
    [`App [ width=100, height=100, View [ ignorelayout = true ] ]`, /ignoreLayout/],
    [`App [ width=100, height=100, View [ ignoreclip = true ] ]`, /ignoreClip/],
    [`App [ width=100, height=100, View [ focusscope = stop ] ]`, /focusScope/],
  ];
  for (const [src, rx] of cases) {
    const r = await compile(src);
    assert.ok(r.errors.length >= 1, `should refuse: ${src}`);
    assert.match(r.errors[0].message, rx, `the rewrite is named for: ${src}`);
  }
  const ok = await compile(`App [ width=100, height=100, View [ scrolls = both, width=50, height=50 ] ]`);
  assert.deepEqual(ok.errors, [], "the axis tokens themselves are legal");
});

await test("compile(): an App is clipped by definition — clip = false is refused with the rule named", async () => {
  const r = await compile(`App [ width=100, height=100, clip = false ]`);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /clipped by definition/);
  const ok = await compile(`App [ width=100, height=100, clip = true ]`); // legal, redundant
  assert.deepEqual(ok.errors, []);
});

await test("compile(): bare built-ins resolve to this (never a silent outer hop); no shadow noise", async () => {
  const r = await compile(`class Screen extends View [ shown: boolean = false,
    opacity = { shown ? 1 : 0 },
    visible = { opacity > 0 } ]
App [ width=1, height=1, Screen [ ] ]`);
  assert.deepEqual([r.errors, r.warnings], [[], []], "built-in-over-built-in shadowing must not warn");
  assert.match(r.source, /opacity = \{ this\.shown \? 1 : 0 \}/);
  assert.match(r.source, /visible = \{ this\.opacity > 0 \}/, "the Appendix-A Screen idiom");
});

await test("compile() phases diagnostics: check errors first (with null source), resolution after", async () => {
  const bad = await compile("App [ width=1, zap=1, Text [ text = { mystery } ] ]");
  assert.equal(bad.source, null);
  assert.deepEqual(bad.errors.map((e) => /zap/.test(e.message)), [true], "resolution waits for a check-clean tree");
  const syntax = await compile("App [ width=1, x= ]");
  assert.equal(syntax.errors.length, 1);
  assert.match(syntax.errors[0].message, /expected a value/);
});

await test("compile() output is a fixpoint: resolving resolved source changes nothing", async () => {
  const src = `class W extends View [ count: number = 0,
    hit: View [ onClick() { count = count + 1 } ],
    cap: Text [ text = { "n" + count } ] ]
App [ width=1, height=1, W [ ] ]`;
  const once = ownPart(await resolved(src), src);
  assert.equal(ownPart(await resolved(once), src), once, "explicit paths resolve to themselves");
});

await test("the resolved counter idiom runs: a class handler mutates classroot state", async () => {
  const app = buildProgram(await compiled(`class Tally extends View [ count: number = 0,
    hit: View [ onClick() { count = count + 1 } ],
    cap: Text [ text = { "n" + count } ] ]
App [ width=1, height=1, a: Tally [ ], b: Tally [ count = 5 ] ]`));
  settle();
  app.a.hit.onClick({ x: 1, y: 1 });
  app.a.hit.onClick({ x: 1, y: 1 });
  app.b.hit.onClick({ x: 1, y: 1 });
  settle();
  assert.deepEqual([app.a.count, app.b.count], [2, 6], "each handler reached its own classroot");
  assert.deepEqual([app.a.cap.text, app.b.cap.text], ["n2", "n6"], "and the bound Text followed");
});

// ── auto-include: a bare component tag pulls its library (composition.md §1a) ─

await test("compile(): a bare component tag auto-includes its library — no include, no inline class", async () => {
  const r = await compile(`App [ width = 360, height = 80, Gauge [ x = 20, y = 20, width = 300, value = 62 ] ]`);
  assert.equal(r.errors.length, 0, "Gauge resolves from the bundled library (library/autoincludes.json)");
  assert.ok(r.source, "compiled to a self-contained source");
  assert.match(r.source, /class Gauge \[/, "the library's source is spliced into the merged program");
  assert.doesNotThrow(() => { const app = buildProgram(r.program); settle(); void app; }, "the merged source is hostless and instantiates");
});

await test("compile(): a tag absent from the manifest stays a genuine unknown-component error", async () => {
  const r = await compile(`App [ width = 8, height = 8, Nonesuch [ ] ]`);
  assert.equal(r.source, null, "auto-include leaves real unknowns to the checker");
  assert.match(r.errors.map((e) => e.message).join(" "), /Nonesuch/);
});

await test("compile(): a program with no magic tags splices nothing (auto-include is a no-op)", async () => {
  const out = (await compile(`App [ width = 8, height = 8, Text [ text = "hi" ] ]`)).source;
  assert.ok(out);
  assert.doesNotMatch(out, /class Gauge/, "nothing is auto-included when nothing references a magic tag");
});

await test("compileTracked(): the closure captures the auto-included library + manifest; isUpToDate detects change", async () => {
  const r = await compileTracked(`App [ width = 40, height = 40, Gauge [ width = 30, value = 50 ] ]`, { props: { render: "dom" } });
  assert.ok(r.source, "compiled");
  const ids = r.closure.entries.map((e) => e.id);
  assert.ok(ids.some((i) => i.endsWith("/library/gauge.declare")), "the auto-included Gauge library is a tracked dependency");
  assert.ok(ids.some((i) => i.endsWith("/library/autoincludes.json")), "the manifest is a tracked dependency");
  assert.equal(isUpToDate(r.closure, { render: "dom" }, diskProbe), true, "unchanged → fresh");
  assert.equal(isUpToDate(r.closure, { render: "canvas" }, diskProbe), false, "a compiler-prop change → stale");
  const bumped = (e) => ({ ...diskProbe(e), mtime: (diskProbe(e).mtime || 0) + 1 });
  assert.equal(isUpToDate(r.closure, { render: "dom" }, bumped), false, "a dependency change → stale");
});

// ── R7: layout — the attribute, the stacking strategy, ownership, precision ─

// The whole R7 surface is Node-testable: strategies are model machinery
// (constraints over children geometry), no browser measurement involved.


// ── Layout strategies live in the LIBRARY now (library/simplelayout.declare,
// wrappinglayout.declare, responsive.declare, spacer.declare) — these tests
// compile through the Node host (auto-include pulls the library classes in),
// then boot the self-contained output on the runtime, exactly as every real
// caller does. checkL surfaces the same post-merge check errors.
const checkL = async (src) => (await compile(src, {})).errors;
const buildL = async (src) => {
  const r = await compile(src, {});
  if (r.errors.length > 0) throw new DeclareErrors(r.errors);
  return buildProgram(r.program);
};

await test("the layout member checks: axis is an enum, spacing a number, null legal", async () => {
  assert.deepEqual(await checkL((
    "App [ width=1, height=1, layout: SimpleLayout [ axis = x, spacing = -10 ] ]")), []);
  assert.deepEqual(await checkL(("App [ width=1, height=1, layout = null ]")), []);
  const errs = await checkL((
    "App [ width=1, height=1, layout: SimpleLayout [ axis = up, spacing = \"wide\" ] ]"));
  assert.equal(errs.length, 2);
  assert.match(errs[0].message, /SimpleLayout\.axis expects a LayoutAxis \(one of x \| y\), got 'up'/);
  assert.match(errs[1].message, /SimpleLayout\.spacing expects a number/);
  assert.ok(errs[0].pos, "layout-attr errors are positioned");
});

await test("a layout is an attribute, not a child — every misplacement is a pointed error", async () => {
  // Anonymous child, mis-named child, the root, a non-Layout value, a literal.
  const cases = [
    ["App [ width=1, height=1, SimpleLayout [ axis = y ] ]",
      /'SimpleLayout' is a layout — a layout is an attribute, not a child: write 'layout: SimpleLayout \[ … \]'/],
    ["App [ width=1, height=1, lay: SimpleLayout [ ] ]",
      /'SimpleLayout' is a layout — a layout is an attribute, not a child/],
    ["App [ width=1, height=1, layout: View [ ] ]",
      /App\.layout expects a Layout — 'View' is not one/],
    ["App [ width=1, height=1, layout = 5 ]",
      /App\.layout expects a Layout \(a member like 'layout: SimpleLayout \[ … \]'\), or null for none, got the number 5/],
    // L-20 opened every OTHER component slot to constraints; layout alone
    // stays member-or-null (a layout attaches — lifecycle, not a pointer).
    ["App [ width=1, height=1, layout = { pick() } ]",
      /App\.layout = \{ … \}: the layout attribute takes a member .* a layout attaches/],
  ];
  for (const [src, re] of cases) {
    const errs = await checkL((src));
    assert.ok(errs.length >= 1, src);
    assert.match(errs[0].message, re, src);
  }
  // The root itself cannot be a layout.
  assert.match((await checkL("SimpleLayout [ ]"))[0].message, /a layout is an attribute, not a child/);
});

await test("a layout element takes no decls, methods, or children; { } constraints ARE legal", async () => {
  const errs = await checkL((`App [ width=1, height=1,
    layout: SimpleLayout [ gap: number = 2, poke() { 1 }, View [ ], spacing = { g } ] ]`));
  assert.equal(errs.length, 3);
  assert.match(errs[0].message, /SimpleLayout\.gap: a layout declares no new attributes/);
  assert.match(errs[1].message, /SimpleLayout\.poke: a layout has no methods/);
  assert.match(errs[2].message, /a layout has no children — it arranges its view's/);
  // A layout attribute is reactive like any other: `{ }` binds a constraint
  // (the responsive stacking idiom), `:path` alone is refused.
  const ok = await checkL((`App [ width=1, height=1,
    layout: SimpleLayout [ axis = { parent.width < 500 ? "y" : "x" }, spacing = { parent.width < 500 ? 6 : 12 } ] ]`));
  assert.deepEqual(ok, [], "axis/spacing take { } constraints");
  const path = await checkL((`App [ width=1, height=1,
    layout: SimpleLayout [ spacing = :gap ] ]`));
  assert.equal(path.length, 1);
  assert.match(path[0].message, /a layout attribute takes a literal or \{ \}/);
});

await test("a class may extend a layout strategy — custom layouts (class X extends Layout)", () => {
  const ok = check(parseProgram(
    "class Grid extends Layout [\n" +
    "    place() { return this.view.children.map(c => ({ x: 0, y: 0, w: 10, h: 10 })) },\n" +
    "]\nApp [ width=1, height=1, layout: Grid [ ] ]"));
  assert.deepEqual(ok, [], "a custom Layout subclass checks clean");
  // Every other family is a base too: a class extends any built-in component.
  const data = check(parseProgram("class D extends Dataset [ ]\nApp [ width=1, height=1 ]"));
  assert.deepEqual(data, [], "a Dataset subclass checks clean");
  // The one refusal: an abstract base — a schema no runtime class implements.
  const abstract = check(parseProgram("class S extends Stream [ ]\nApp [ width=1, height=1 ]"));
  assert.equal(abstract.length, 1);
  assert.match(abstract[0].message, /'Stream' is an abstract base — .*extend one of its concrete members \(EventStream, Socket\)/);
});

await test("SimpleLayout stacks visible children in child order — the sanctioned semantic order", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y, spacing = 4 ],
    View [ width=10, height=10 ],
    View [ width=10, height=20 ],
    View [ width=10, height=30 ] ]`);
  assert.deepEqual(app.children.map((c) => c.y), [0, 14, 38], "cursor = prev y + prev height + spacing");
  assert.deepEqual(app.children.map((c) => c.x), [0, 0, 0], "the cross axis is untouched");
  assert.equal(app.layout.constructor.name, "SimpleLayout", "the strategy IS the attribute's value");
  assert.ok(app.layout instanceof Layout);
  assert.equal(app.children.length, 3, "the layout member is not a child");
});

await test("axis = x stacks horizontally; negative spacing overlaps (the weather app's -10)", async () => {
  const app = await buildL(`App [ width=200, height=100,
    layout: SimpleLayout [ axis = x, spacing = -10 ],
    View [ width=50, height=10 ], View [ width=50, height=10 ] ]`);
  assert.deepEqual(app.children.map((c) => c.x), [0, 40]);
  assert.deepEqual(app.children.map((c) => c.y), [0, 0]);
});

await test("a child's size change re-flows exactly the children after it", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y ],
    View [ width=10, height=10 ], View [ width=10, height=20 ], View [ width=10, height=30 ] ]`);
  app.children[0].height = 15;
  settle();
  assert.deepEqual(app.children.map((c) => c.y), [0, 15, 35], "successors moved");
});

await test("re-layout: equality-gated fan-out — a change moves only the children after it; a no-op write wakes nothing", async () => {
  for (const k of ["__a", "__b", "__c", "__d"]) globalThis[k] = 0;
  const app = await buildL(`${TALLY}App [ width=100, height=200,
    layout: SimpleLayout [ axis = y, spacing = 2 ],
    a: View [ width=10, height=10, seen: number = { hit("__a") + this.y } ], b: View [ width=10, height=10, seen: number = { hit("__b") + this.y } ],
    c: View [ width=10, height=10, seen: number = { hit("__c") + this.y } ], d: View [ width=10, height=10, seen: number = { hit("__d") + this.y } ] ]`);
  settle();
  const runs = () => [globalThis.__a, globalThis.__b, globalThis.__c, globalThis.__d];
  const before = runs();
  app.b.height = 25;   // c and d move
  settle();
  assert.deepEqual([app.a.y, app.b.y, app.c.y, app.d.y], [0, 12, 39, 51]);
  assert.deepEqual(runs().map((n, i) => n - before[i]), [0, 0, 1, 1], "only the children that moved woke their readers");
  const at = runs();
  app.a.height = 10;   // unchanged: equality-gated at the slot
  settle();
  assert.deepEqual(runs(), at, "a no-op write wakes nothing");
});
await test("a plain SimpleLayout places by its run: heights, hidden children and spacing, live", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y, spacing = 2 ],
    View [ width=10, height=10 ], View [ width=10, height=10 ],
    View [ width=10, height=10 ], View [ width=10, height=10 ] ]`);
  settle();
  app.children[1].height = 25; settle();
  assert.deepEqual(app.children.map((c) => c.y), [0, 12, 39, 51]);
  app.children[1].visible = false; settle();
  assert.deepEqual(app.children.map((c) => c.y), [0, 12, 12, 24], "a hidden child keeps its slot's place and gives back its room");
  app.layout.spacing = 5; settle();
  assert.deepEqual(app.children.map((c) => c.y), [0, 15, 15, 30], "spacing is live");
  app.discard();
});

await test("an unmodified SimpleLayout's arrangement is the one its place() returns", async () => {
  // place() answers its boxes, or { boxes, contentWidth } when it sizes a child along its run
  const sig = (r) => (Array.isArray(r) ? r : r.boxes).map((b) => ["x", "y", "w", "h", "vis"].filter((k) => b[k] !== undefined).join()).join("|");
  for (const axis of ["x", "y"]) for (const align of ["none", "start", "center", "end", "baseline"]) {
    if (align === "baseline" && axis === "y") continue;      // a stack has no baseline line (refused at compile time)
    const b = align === "baseline" ? ", baseline: number = 8" : "";
    const app = await buildL(`App [ width=300, height=300,
      layout: SimpleLayout [ axis = ${axis}, align = ${align}, spacing = 3 ],
      View [ width=10, height=10${b} ], Spacer [ ], View [ width=10, height=20, visible = false${b} ],
      Spacer [ visible = false ], View [ ${axis === "x" ? "height=10" : "width=10"}, flexes = true${b} ], View [ width=12, height=8, flexes = false${b} ] ]`);
    settle();
    const L = app.layout;
    // the runtime's arrangement (its own core for the library's class) is what place() answers
    const agrees = (what) => {
      const r = L.place(), boxes = Array.isArray(r) ? r : r.boxes;
      L.laid().forEach((c, i) => { for (const k of ["x", "y"]) if (boxes[i][k] !== undefined) assert.equal(c[k], boxes[i][k], `${what}: child ${i}'s ${k}`); });
      return sig(r);
    };
    agrees(`axis ${axis}, align ${align}`);
    app.children[2].visible = true; app.children[3].visible = true; settle();
    agrees(`axis ${axis}, align ${align}, all shown`);
    app.discard();
  }
  const custom = await buildL(`App [ width=300, height=300,
    layout: Indented [ axis = y ],
    View [ width=10, height=10 ] ]
    class Indented extends SimpleLayout [ place() { return this.laid().map((c) => ({ x: 5 })) } ]`);
  settle();
  assert.equal(custom.children[0].x, 5, "a subclass runs as written");
  custom.discard();
});

await test("invisible children are skipped and their space reclaimed; re-showing restores it", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y ],
    View [ width=10, height=10 ], View [ width=10, height=20 ], View [ width=10, height=30 ] ]`);
  app.children[1].visible = false;
  settle();
  assert.equal(app.children[2].y, 10, "the hidden child's space is reclaimed");
  assert.equal(app.children[1].y, 10, "its own in-flow slot still computes (no special case)");
  app.children[1].visible = true;
  settle();
  assert.deepEqual(app.children.map((c) => c.y), [0, 10, 30]);
});

await test("spacing is live: a write re-flows the stack through the ordinary wake", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y ],
    View [ width=10, height=10 ], View [ width=10, height=10 ] ]`);
  app.layout.spacing = 8;
  settle();
  assert.equal(app.children[1].y, 18);
});

await test("axis is structural: changing it re-installs, releasing the old axis", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y ],
    View [ width=10, height=20 ], View [ width=30, height=20 ] ]`);
  app.layout.axis = "x";
  settle();
  assert.deepEqual(app.children.map((c) => c.x), [0, 10], "now stacked on x");
  app.children[1].y = 77; // y is no longer owned…
  assert.equal(app.children[1].y, 77);
  assert.throws(() => { app.children[1].x = 0; }, /View\.x — App's SimpleLayout places its children, so this child cannot set its x while the layout arranges it/);
});

await test("a layout places laid positions: a declared one is refused at its line; a handler's write is refused while it arranges", async () => {
  // THE RULE (docs/system-design/layout-ownership.md §1–§2): what a layout
  // places a child does not declare, in any spelling. The checker knows what a
  // SimpleLayout places from its literal axis, so the declaration is refused
  // before anything runs — naming the child, the layout, and the ways out.
  await assert.rejects(
    async () => await buildL(`App [ width=100, height=200,
      layout: SimpleLayout [ axis = y ],
      View [ width=10, height=10 ], View [ width=10, height=10, y=99 ] ]`),
    (e) => {
      assert.match(e.message, /View\.y — App's SimpleLayout places its children, so this child does not declare its y/);
      assert.match(e.message, /ignoreLayout = true/, "and the way out");
      return true;
    }
  );
  // A WRITE at run time is the momentary form of the same refusal (§2).
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y ],
    View [ width=10, height=10 ], View [ width=10, height=10 ] ]`);
  assert.equal(app.children[1].y, 10, "the column placed it");
  assert.throws(
    () => { app.children[1].y = 99; },
    (e) => {
      assert.ok(e instanceof DeclareError);
      assert.match(e.message, /View\.y — App's SimpleLayout places its children, so this child cannot set its y while the layout arranges it; .*ignoreLayout/);
      return true;
    }
  );
  app.children[1].x = 5; // a plain column leaves the cross axis to the child
  assert.equal(app.children[1].x, 5);
});

await test("a laid axis declared by the child is one refusal in every spelling — two owners, one slot", async () => {
  // Spelling never decides the answer: a literal, a formula, a percent and
  // `center` are the same declaration, refused in the same words, at the line.
  for (const declared of ["y=99", "y={ parent.height - 10 }", "y=50%", "y=center"]) {
    await assert.rejects(
      async () => await buildL(`App [ width=100, height=200,
        layout: SimpleLayout [ axis = y ],
        View [ width=10, height=10, ${declared} ] ]`),
      /View\.y — App's SimpleLayout places its children, so this child does not declare its y[\s\S]*\(line \d+, col \d+\)/,
      declared
    );
  }
});

await test("a size-claiming layout displaces the yielding auto-derive (issue #16)", async () => {
  // Children with NO authored size carry the auto-extent runtime derive on
  // width/height — the default for every templated/data-driven child. A
  // place() that returns w/h must displace that derive (a yielding owner
  // yields to ANY newcomer, attributes.ts own()), never die on "already
  // bound": that refusal was issue #16, where a treemap's provably-correct
  // geometry was computed and thrown away on every arrangement pass.
  const HALVES = `class Halves extends Layout [
    place() { const w = this.view.width / this.laid().length; return this.laid().map((c, i) => ({ x: i * w, y: 0, w, h: this.view.height })) } ]`;
  const app = await buildL(`${HALVES}
  App [ width=100, height=80, layout: Halves [ ],
    View [ Text [ text = "a" ] ], View [ Text [ text = "b" ] ] ]`);
  settle();
  assert.deepEqual(
    app.children.map((c) => [c.x, c.width, c.height]),
    [[0, 50, 80], [50, 50, 80]],
    "auto-derived sizes yielded to the arrangement"
  );
  // …while an AUTHORED size on a slot it claims is refused where it is written: the checker reads
  // what a layout of the program's own places from its place() (layout-ownership.md §1)
  await assert.rejects(async () => await buildL(`${HALVES}
    App [ width=100, height=80, layout: Halves [ ],
      View [ width = { parent.width / 2 } ], View [ ] ]`), /View\.width \(line \d+, col \d+\) — App's Halves sizes its children, so this child does not declare its width/);
});

await test("the layout slot is cancellable at runtime (the doc's reactive slot)", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y, spacing = 5 ],
    View [ width=10, height=10 ], View [ width=10, height=10 ] ]`);
  assert.equal(app.children[1].y, 15, "the arrangement placed it");
  app.layout = null;
  settle();
  assert.equal(app.layout, null, "the view has no layout now");
  assert.equal(app.children[1].y, 15, "positions keep their last values");
  app.children[1].y = 3; // …and the slots are the author's again
  assert.equal(app.children[1].y, 3);
});

await test("one strategy arranges one view", async () => {
  const a = buildProgram(await compiled("App [ width=1, height=1, layout: SimpleLayout [ axis = y ], View [ width=1, height=1 ] ]"));
  const b = buildProgram(await compiled("App [ width=1, height=1 ]"));
  assert.throws(() => { b.layout = a.layout; }, /already arranges a App — one strategy per view/);
});

await test("a class-body layout expands per instance; the use site overrides or cancels it", async () => {
  const src = (use) => `class Stack extends View [
      layout: SimpleLayout [ axis = y, spacing = 2 ],
      View [ width=10, height=10 ], View [ width=10, height=10 ] ]
    App [ width=100, height=100, s: Stack [ ${use} ] ]`;
  const plain = await buildL(src(""));
  assert.equal(plain.s.children[1].y, 12, "the class body's arrangement runs on the instance");
  const overridden = await buildL(src("layout: SimpleLayout [ axis = y, spacing = 9 ]"));
  assert.equal(overridden.s.children[1].y, 19, "nearest provider wins — the use site's layout");
  const cancelled = await buildL(src("layout = null"));
  assert.equal(cancelled.s.children[1].y, 0, "layout = null turns the inherited arrangement off");
  assert.equal(cancelled.s.layout, null);
  // ledger-2: another class-typed attribute set at the use site is not a cancel
  const other = await buildL(src("restoresFocusTo = null"));
  assert.equal(other.s.children[1].y, 12, "restoresFocusTo = null leaves the layout alone");
});

await test("two instances of one class stack independently", async () => {
  const app = await buildL(`class Stack extends View [
      layout: SimpleLayout [ axis = y ],
      View [ width=10, height=10 ], View [ width=10, height=10 ] ]
    App [ width=100, height=100, a: Stack [ ], b: Stack [ ] ]`);
  app.a.children[0].height = 25;
  settle();
  assert.equal(app.a.children[1].y, 25, "a re-flowed");
  assert.equal(app.b.children[1].y, 10, "b did not stir");
});

await test("the layout member's position among members is inert; CHILD order is semantic", async () => {
  const first = await buildL(`App [ width=100, height=100, layout: SimpleLayout [ axis = y ],
    View [ width=10, height=10 ], View [ width=10, height=20 ] ]`);
  const last = await buildL(`App [ width=100, height=100,
    View [ width=10, height=10 ], View [ width=10, height=20 ],
    layout: SimpleLayout [ axis = y ] ]`);
  assert.deepEqual(first.children.map((c) => c.y), last.children.map((c) => c.y),
    "an attribute's position never matters — even this one's");
  const swapped = await buildL(`App [ width=100, height=100, layout: SimpleLayout [ axis = y ],
    View [ width=10, height=20 ], View [ width=10, height=10 ] ]`);
  assert.deepEqual(swapped.children.map((c) => c.y), [0, 20],
    "reordering children reorders the stack — tree order is the meaning");
});

await test("onInit sees laid positions (arrangement is part of construction)", async () => {
  const app = await buildL(`App [ width=100, height=100, laidY: number = -1,
    onInit() { laidY = this.children[1].y },
    layout: SimpleLayout [ axis = y, spacing = 1 ],
    View [ width=10, height=10 ], View [ width=10, height=10 ] ]`);
  assert.equal(app.laidY, 11);
});

await test("a laid tree pushes positions across the seam like any other write", async () => {
  const app = await buildL(`App [ width=100, height=200,
    layout: SimpleLayout [ axis = y ],
    View [ width=10, height=10 ], View [ width=10, height=10 ] ]`);
  const log = [];
  app.$attach(mockBackend(log), null);
  settle();
  log.length = 0;
  app.children[0].height = 30;
  settle();
  assert.ok(log.some(([m, v]) => m === "setHeight" && v === 30), "the size write itself");
  assert.ok(log.some(([m, v]) => m === "setY" && v === 30), "…and exactly the successor's move");
  assert.ok(!log.some(([m]) => m === "setX"), "nothing else stirred");
});

// ── R8: JSON data — `:path` grammar, the region store, cursors ─────────────

await test("parse(): the :path literal — single, dotted, and the many form", () => {
  const single = attrOf(`Text [ text = :title ]`);
  assert.deepEqual(
    { kind: single.value.kind, path: single.value.path, many: single.value.many },
    { kind: "path", path: "title", many: false }
  );
  const dotted = attrOf(`Text [ text = :item.condition.temp ]`);
  assert.equal(dotted.value.path, "item.condition.temp");
  const many = attrOf(`View [ datapath = :item.forecast[] ]`);
  assert.deepEqual({ path: many.value.path, many: many.value.many }, { path: "item.forecast", many: true });
  assert.throws(() => parse(`Text [ text = : ]`), /a field name after ':'/);
  assert.throws(() => parse(`Text [ text = :a. ]`), /a field name after '\.'/);
});

await test("parse(): `[]` binds to the path only when glued (like `%`)", () => {
  // Spaced, `[ ]` is not part of the value. The member ends at the literal, and
  // the next member must begin with a name — so the parser points at the stray
  // bracket. (Glued, `:rows[]` is one many-path literal; see below.)
  assert.throws(() => parse(`View [ datapath = :rows [ ] ]`), /expected a member name, got '\['/);
  assert.equal(parse(`View [ datapath = :rows[] ]`).attrs[0].value.many, true);
});

await test("parse(): the embedded Dataset body is captured raw", () => {
  const el = parse(`App [ events: Dataset { [ { "time": "9:00" } ] } ]`);
  const d = el.children[0];
  assert.deepEqual([d.tag, d.name], ["Dataset", "events"]);
  assert.equal(d.raw.src, ` [ { "time": "9:00" } ] `);
  assert.equal(typeof d.raw.pos.offset, "number");
});

await test("scanDatapaths: islands vs ternaries, keys, strings, templates", () => {
  const paths = (src) => scanDatapaths(src).map((p) => p.path + (p.many ? "[]" : ""));
  assert.deepEqual(paths(` :a + :b.c `), ["a", "b.c"]);
  assert.deepEqual(paths(` x ? y : z `), [], "a ternary colon is not a datapath");
  assert.deepEqual(paths(` x ? :hi : :lo `), ["hi", "lo"], "datapaths as ternary branches");
  assert.deepEqual(paths(` ({ time: "9:00" }) `), [], "object keys and string colons are not datapaths");
  assert.deepEqual(paths(" `zip ${ :zip }` "), ["zip"], "islands live inside template substitutions");
  assert.deepEqual(paths(` ":not.one" + ':nor' `), [], "string content is opaque");
  assert.deepEqual(paths(` f(:rows[]) `), ["rows[]"], "the many form scans");
  assert.deepEqual(paths(` return :x `), ["x"], "after a non-ending keyword, an expression is expected");
  assert.deepEqual(paths(` let t: number = 1 `), [], "a type annotation colon follows a name");
  // a line that begins with a path is a new statement (RealWorld run 3: two writes, no semicolon)
  assert.deepEqual(paths(":a = this.x.y\n:b = 2"), ["a", "b"], "a path at a line's start, after an operand, is a new statement");
  assert.deepEqual(paths("const v = ok ? 1\n  : 2"), [], "a ternary's colon on the next line stays the ternary's");
  assert.deepEqual(paths("const v = ok ? :a\n  : :b"), ["a", "b"], "a ternary over paths, across lines");
  assert.deepEqual(paths("const v = a ?? :b"), ["b"], "?? is not a ternary waiting for a colon");
});

await test("rewriteDatapaths: islands become this.$data(…); many is refused", () => {
  const r = rewriteDatapaths(` "Hi " + :high `); // islands rewrite to the PLAN form (pre-parsed segments)
  assert.equal(r.src, ` "Hi " + this.$data(["high"]) `);
  const bad = rewriteDatapaths(` :rows[] `);
  assert.match(bad.error, /many-path replicates/);
});

await test("fillDatapaths: same length, no identifiers left behind", () => {
  const src = ` weatherIcon(:item.condition.code) + :t `;
  const filled = fillDatapaths(src);
  assert.equal(filled.length, src.length, "offsets must survive");
  assert.ok(!filled.includes(":"), "no island text remains");
  assert.equal(filled, ` weatherIcon(0` + " ".repeat(19) + `) + 0  `);
});

await test("check: a :path binds any value slot; a many-path only a datapath", () => {
  assert.deepEqual(check(parse(`Text [ text = :title, width = :w ]`)), []);
  const errs = check(parse(`Text [ text = :rows[] ]`));
  assert.equal(errs.length, 1);
  assert.match(errs[0].message, /many-path replicates/);
});

await test("check: datapath takes :path, { }, or null — and says so otherwise", () => {
  assert.deepEqual(check(parse(`View [ datapath = :item ]`)), []);
  assert.deepEqual(check(parse(`View [ datapath = { this.parent } ]`)), []);
  assert.deepEqual(check(parse(`View [ datapath = null ]`)), []);
  const errs = check(parse(`View [ datapath = 5 ]`));
  assert.match(errs[0].message, /a datapath \(':field\.path'/);
});

await test("check: replication legality — named children and body roots refuse", () => {
  const named = check(parse(`App [ row: View [ datapath = :rows[] ] ]`));
  assert.match(named[0].message, /replicated child cannot be named/);
  const root = check(parseProgram(`App [ datapath = :rows[] ]`));
  assert.match(root[0].message, /the program root cannot replicate/);
  const cls = check(parseProgram(`class Row extends View [ datapath = :rows[] ]\nApp [ Row [ ] ]`));
  assert.match(cls[0].message, /class Row's own body cannot replicate/);
});

await test("check: data nodes — named, attribute-only, JSON-validated", () => {
  const anon = check(parse(`App [ Dataset { [1] } ]`));
  assert.match(anon[0].message, /a Dataset needs a name/);
  const badJson = check(parse(`App [ d: Dataset { [1,] } ]`));
  assert.match(badJson[0].message, /not valid JSON/);
  const noBody = check(parse(`App [ d: Dataset [ ] ]`));
  assert.match(noBody[0].message, /a Dataset needs data/);
  const srcRaw = check(parse(`App [ s: DataSource { [1] } ]`));
  assert.match(srcRaw[0].message, /data arrives from its url/);
  // A data node's members are a component's — a declaration and a method are
  // as legal as on a view (the same one-off subclass), and so is a non-visual
  // member (a derived Dataset over its records); only a view is not.
  const members = check(parse(`App [ s: DataSource [ url = "/d.json", n: number, go() { 1 }, View [ ] ] ]`));
  assert.deepEqual(
    members.map((e) => e.message.split(" (line")[0]),
    ["a data node holds no views — its structure is its data; a non-visual member (a derived Dataset over its records, a Time) is welcome"]
  );
  assert.deepEqual(check(parse(`App [ s: DataSource [ url = "/d.json", top: Dataset [ contents = { 1 } ] ] ]`)), []);
  assert.deepEqual(check(parse(`App [ s: DataSource [ url = "/d.json", onWiggle() { 1 } ] ]`)), [], "an on… method that answers no event is an ordinary method");
  const unknown = check(parse(`App [ d: Dataset { [1] }, e: Dataset [ url = "x" ] ]`));
  assert.ok(unknown.some((e) => /Dataset has no attribute 'url'/.test(e.message)));
  const rawElsewhere = check(parse(`App [ v: View { [1] } ]`));
  assert.match(rawElsewhere[0].message, /only a Dataset carries a { } body/);
});

await test("check: a derived Dataset takes `contents = { }` INSTEAD of a body", () => {
  // valid: a derived dataset, no body
  assert.deepEqual(check(parse(`App [ d: Dataset [ contents = { this.parent.width } ] ]`)), []);
  // contents must be a { } — not a literal, not a :path
  const lit = check(parse(`App [ d: Dataset [ contents = 5 ] ]`));
  assert.match(lit[0].message, /contents is a derived value — write 'contents = \{/);
  const path = check(parse(`App [ d: Dataset [ contents = :items ] ]`));
  assert.match(path[0].message, /contents is a derived value/);
});

await test("check: identityKey — a field or an expression on a template, any value on a single view", () => {
  // a field, or an expression of the record's fields, on a replicated child
  assert.deepEqual(
    check(parse(`App [ d: Dataset { {"rows":[]} }, list: View [ datapath = { classroot.d.value }, View [ datapath = :rows[], identityKey = :id ] ] ]`)),
    []
  );
  assert.deepEqual(
    check(parse(`App [ d: Dataset { {"rows":[]} }, list: View [ datapath = { classroot.d.value }, View [ datapath = :rows[], identityKey = { :last + "," + :first } ] ] ]`)),
    []
  );
  // not a many-path
  const many = check(parse(`App [ d: Dataset { {"rows":[]} }, list: View [ datapath = { classroot.d.value }, View [ datapath = :rows[], identityKey = :id[] ] ] ]`));
  assert.match(many.find((e) => /identityKey/.test(e.message)).message, /names each record's identity/);
  // on a single view: the value it stands for (a new value is a new view)
  assert.deepEqual(check(parse(`App [ status: string = "a", v: Text [ text = { app.status }, identityKey = { app.status } ] ]`)), []);
});

await test("check: `key = :field` on a replicated node names identityKey, with the field", () => {
  const errs = check(parse(`App [ d: Dataset { {"rows":[]} }, list: View [ datapath = { classroot.d.value }, View [ datapath = :rows[], key = :sku ] ] ]`));
  assert.equal(errs.length, 1, errs.map((e) => e.message).join(" | "));
  assert.match(errs[0].message, /has no attribute 'key' — use 'identityKey = :sku'/);
  // off a template it is an unknown attribute, answered with identityKey
  const plain = check(parse(`App [ v: View [ key = "x" ] ]`));
  assert.match(plain[0].message, /has no attribute 'key' — .*identityKey = :field/);
});

await test("`key` is an ordinary name — a class declares it, a replicated use sets it, no hint", async () => {
  const src = `class Chip [ key: string = "", t: Text [ text = { classroot.key } ] ]
App [ width = 10, height = 10,
    d: Dataset { {"rows": [{"sku":"a","key":"Ctrl+A"},{"sku":"b","key":"Ctrl+B"}]} },
    list: View [ datapath = { app.d.value }, Chip [ datapath = :rows[], key = :key, identityKey = :sku ] ],
    one: Chip [ key = "Ctrl+S" ] ]`;
  assert.deepEqual(check(parseProgram(src)).map((e) => e.message), []);
  const app = buildProgram(await compiled(src));
  const rows = () => app.list.children.filter((c) => c.constructor.name === "Chip");
  assert.deepEqual(rows().map((r) => r.key), ["Ctrl+A", "Ctrl+B"], "each instance's own key, bound per record");
  assert.equal(app.one.key, "Ctrl+S");
  const before = new Map(rows().map((r) => [r.key, r]));
  // fresh record objects, reordered and one field changed: only identityKey can match them
  app.d.set(["rows"], app.d.value.rows.slice().reverse().map((r) => ({ ...r, key: r.key + "!" })));
  settle();
  assert.equal(rows().length, 2);
  assert.equal(before.get("Ctrl+A").key, "Ctrl+A!", "the instance for sku 'a' followed its record");
  assert.equal(before.get("Ctrl+B").key, "Ctrl+B!", "the instance for sku 'b' followed its record");
  assert.deepEqual(new Set(rows()), new Set(before.values()), "identityKey reconciled fresh records onto the same instances");
});

await test("check: `virtualize` is replication metadata too — same gate as `identityKey`", () => {
  // legal on a replicated child, as a literal and as a constraint
  assert.deepEqual(
    check(parse(`App [ d: Dataset { {"rows":[]} }, list: View [ datapath = { classroot.d.value }, View [ datapath = :rows[], virtualize = true ] ] ]`)),
    []
  );
  assert.deepEqual(
    check(parse(`App [ big: boolean = false, d: Dataset { {"rows":[]} }, list: View [ datapath = { classroot.d.value }, View [ datapath = :rows[], virtualize = { app.big } ] ] ]`)),
    []
  );
  // the retired enum spellings are refused by name
  const old = check(parse(`App [ d: Dataset { {"rows":[]} }, list: View [ datapath = { classroot.d.value }, View [ datapath = :rows[], virtualize = always ] ] ]`));
  assert.ok(old.some((e) => /virtualize = true \| false/.test(e.message)),
    `expected the boolean vocabulary named, got: ${old.map((e) => e.message).join(" | ")}`);
  // and off a template it is refused BY NAME, not silently accepted because it
  // is in View's schema
  const plain = check(parse(`App [ v: View [ virtualize = true ] ]`));
  assert.ok(plain.some((e) => /replication metadata/.test(e.message)),
    `expected a replication-metadata refusal, got: ${plain.map((e) => e.message).join(" | ")}`);
});

await test("run: a derived Dataset recomputes, keyed replication reuses instances", async () => {
  const app = buildProgram(await compiled(`App [ width = 10, height = 10,
    n: number = 1,
    src: Dataset { {"rows": [{"id":"a"},{"id":"b"}]} },
    grid: Dataset [ contents = { app.make() } ],
    list: View [ datapath = { app.grid.value },
      View [ datapath = :rows[], identityKey = :id ] ],
    make() { const r = this.src.read(["rows"]) ?? []; return { rows: r.map((x) => ({ id: x.id, v: this.n })) }; },
  ]`));
  const rows = () => app.list.children.filter((c) => c.constructor.name === "View");
  assert.equal(rows().length, 2, "derived collection produced two instances");
  const before = rows();
  app.n = 2;
  assert.deepEqual(rows(), before, "keyed reconcile reused the SAME instances across a recompute");
  // a granular in-place edit to the source retriggers the derivation
  app.src.set(["rows", 0, "id"], "a2");
  assert.equal(rows().length, 2, "still two instances after a keyed edit");
});

await test("check: a data node may bind url with { } — and a class may extend one", () => {
  assert.deepEqual(check(parse(`App [ s: DataSource [ url = { "/d/" + this.parent.width } ] ]`)), []);
  assert.deepEqual(check(parseProgram(`class Feed extends DataSource [ url = "/d.json" ]\nApp [ feed: Feed [ ] ]`)), []);
});

// A small data-backed tree, reporting through the tally.
const dataApp = async (extra = "") => buildProgram(await compiled(`${TALLY}App [ width=10, height=10,
  d: Dataset { {"a": {"x": 1, "y": 2}, "user": {"name": "Ada", "age": 36}, "rows": [1, 2]} },
  box: View [ datapath = { app.d.value }, width = 4, height = 4${extra} ],
  ]`));

await test("a :path value binding reads through the inherited cursor (and coerces)", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"user": {"name": "Ada", "age": 36}} },
    box: View [ datapath = { app.d.value },
      t: Text [ text = :user.name ],
      age: Text [ text = :user.age ],
      w: View [ width = :user.age ],
    ],
  ]`));
  assert.equal(app.box.t.text, "Ada");
  assert.equal(app.box.age.text, "36", "a number renders into a string slot");
  assert.equal(app.box.w.width, 36);
});

await test("an unresolved :path lands the slot's default (the doc's rule)", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"a": 1} },
    box: View [ datapath = { app.d.value },
      t: Text [ text = :missing.field ],
      v: View [ width = :nope ],
    ],
    lost: Text [ text = :anything ],
  ]`));
  assert.equal(app.box.t.text, "", "missing region → the default");
  assert.equal(app.box.v.width, 0);
  assert.equal(app.lost.text, "", "no cursor anywhere → null → the default");
});

await test("$data is the runtime form; islands in bodies read it", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"user": {"name": "Ada"}, "hi": 5} },
    box: View [ datapath = { app.d.value },
      t: Text [ text = { "Hi " + :user.name } ],
      v: View [ width = { :hi * 2 } ],
    ],
  ]`));
  assert.equal(app.box.t.text, "Hi Ada");
  assert.equal(app.box.v.width, 10);
  assert.equal(app.box.$data("user.name"), "Ada");
  assert.equal(app.box.$data("user.zip"), null, "unresolved yields null");
  assert.equal(app.$data("user.name"), null, "no cursor above the App");
});

await test("datapath = :rel.path extends the INHERITED cursor", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"a": {"deep": {"x": 7}}} },
    box: View [ datapath = { app.d.value },
      inner: View [ datapath = :a.deep,
        t: Text [ text = { "" + :x } ],
      ],
    ],
  ]`));
  assert.equal(app.box.inner.t.text, "7");
});

await test("wake precision: a one-field set wakes exactly that region's readers", async () => {
  globalThis.__wx = 0; globalThis.__wy = 0; globalThis.__wa = 0;
  const app = await dataApp(`,
      wx: View [ width = { hit("__wx"), :a.x } ],
      wy: View [ width = { hit("__wy"), :a.y } ],
      wa: View [ opacity = { hit("__wa"), (:a ? 1 : 1) } ]`);
  settle();
  const [x0, y0, a0] = [globalThis.__wx, globalThis.__wy, globalThis.__wa];
  app.d.set(["a", "x"], 5);
  settle();
  assert.equal(app.box.wx.width, 5);
  assert.equal(globalThis.__wx, x0 + 1, "the x reader re-ran");
  assert.equal(globalThis.__wy, y0, "the sibling-field reader did NOT");
  assert.equal(globalThis.__wa, a0 + 1, "the ancestor-object reader did (it can observe the deep change)");
  app.d.set(["a", "x"], 5); // equal write
  settle();
  assert.equal(globalThis.__wx, x0 + 1, "an equal write wakes nothing");
  app.d.set(["user", "name"], "Lin"); // a sibling region entirely
  settle();
  assert.equal(globalThis.__wx, x0 + 1);
  assert.equal(globalThis.__wy, y0);
});

await test("replacing a container wakes the readers inside the old region", async () => {
  globalThis.__wx = 0;
  const app = await dataApp(`,
      wx: View [ width = { hit("__wx"), :a.x } ]`);
  const before = globalThis.__wx;
  app.d.set(["a"], { x: 9, y: 9 });
  settle();
  assert.equal(app.box.wx.width, 9);
  assert.equal(globalThis.__wx, before + 1);
});

await test("replacing the whole value wakes every reader; a cursor gained later re-anchors", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10, on: boolean = false,
    d: Dataset { {"n": 1} },
    box: View [ datapath = { app.on ? app.d.value : null }, t: Text [ text = { "" + (:n ?? "none") } ] ],
  ]`));
  assert.equal(app.box.t.text, "none", "no cursor yet");
  app.on = true;   // (the box's datapath now answers a place: the document's root)
  settle();
  assert.equal(app.box.t.text, "1", "an ancestor gaining a datapath re-anchors the reads below");
  app.d.value = { n: 42 };
  settle();
  assert.equal(app.box.t.text, "42", "whole-value replacement rides the value slot");
});

await test("mutation API errors are pointed; paths address strictly", async () => {
  const d = await dataMember();
  d.value = { a: { b: 1 }, list: [1] };
  // "" and [] address the WHOLE document (RFC 6901): set replaces it — the
  // guide's draft-lands spelling — while a structural verb has no array to work on
  d.set("", { a: { b: 2 }, list: [1] });
  assert.equal(d.read(["a", "b"]), 2, "the empty path replaced the document");
  assert.throws(() => d.insert([], 0, 1), /set\(\[\], v\) replaces it/);
  assert.throws(() => d.set(["a", "zip", "deep"], 1), /'\/a\/zip\/deep' addresses nothing — '\/a\/zip' is missing/);
  assert.throws(() => d.insert(["a"], 0, 1), /'\/a' is not an array/);
  d.set(["a", "c"], 3); // the FINAL field may be new
  assert.equal(d.read(["a", "c"]), 3);
});

await test("RFC 6901: the spec's own document reads through pointer strings (B2, data-paths.md §11)", async () => {
  // RFC 6901 §5 — the example document and every pointer it defines, verbatim.
  const d = await dataMember();
  d.value = {
    "foo": ["bar", "baz"], "": 0, "a/b": 1, "c%d": 2, "e^f": 3,
    "g|h": 4, "i\\j": 5, "k\"l": 6, " ": 7, "m~n": 8,
  };
  assert.deepEqual(d.read("/foo"), ["bar", "baz"]);
  assert.equal(d.read("/foo/0"), "bar");
  assert.equal(d.read("/"), 0, "the pointer '/' addresses the empty key");
  assert.equal(d.read("/a~1b"), 1, "~1 unescapes to '/'");
  assert.equal(d.read("/c%d"), 2);
  assert.equal(d.read("/e^f"), 3);
  assert.equal(d.read("/g|h"), 4);
  assert.equal(d.read("/i\\j"), 5);
  assert.equal(d.read('/k"l'), 6);
  assert.equal(d.read("/ "), 7);
  assert.equal(d.read("/m~0n"), 8, "~0 unescapes to '~'");
  assert.equal(d.read("/m~01"), undefined, "'~01' is the key '~1', not '/' — unescape order per §4");
  assert.throws(() => d.read("/bad~2"), /escapes only as ~0 .* or ~1/);
  // Segments are the no-escaping twin: every key addressable verbatim.
  assert.equal(d.read(["a/b"]), 1);
  assert.equal(d.read(["m~n"]), 8);
  assert.equal(d.read([""]), 0);
});

await test("B2 writes: pointer + segments intake, /- append, dot-strings refused with the rewrite named", async () => {
  const d = await dataMember();
  d.value = { rows: [{ n: 1 }], "a.b": { deep: true }, obj: {} };
  // The two living spellings write identically; numbers are segments.
  d.set("/rows/0/n", 2);
  assert.equal(d.read(["rows", 0, "n"]), 2);
  d.set(["rows", 0, "n"], 3);
  assert.equal(d.read("/rows/0/n"), 3);
  // `/-` appends against an array (RFC 6901's after-last, given meaning by 6902 add)…
  d.set("/rows/-", { n: 99 });
  assert.equal(d.read(["rows", 1, "n"]), 99, "append landed at the real index");
  d.set(["rows", "-"], { n: 100 });
  assert.equal(d.read(["rows", 2, "n"]), 100, "segments spell append too");
  // …and is just the key "-" against an object.
  d.set(["obj", "-"], 7);
  assert.equal(d.read(["obj", "-"]), 7);
  // The dotted-key hole is closed: segments address it verbatim, pointers by escape-freedom.
  d.set(["a.b", "deep"], false);
  assert.equal(d.read(["a.b", "deep"]), false);
  // A dot string refuses, naming both forms a path takes.
  assert.throws(() => d.set("rows.0.n", 5), /paths are segments \(\["rows", "0", "n"\]\) or an RFC 6901 pointer \("\/rows\/0\/n"\)$/);
  assert.throws(() => d.insert("rows", 0, {}), /paths are segments/);
  assert.equal(d.read(["rows", 0, "n"]), 3, "the refused write wrote nothing");
});

await test("B2 reactivity: an append wakes order readers; a pointer write wakes the region (replication end to end)", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"rows": [ {"n": "a"}, {"n": "b"} ]} },
    list: View [ datapath = { parent.d.value },
      View [ datapath = :rows[], t: Text [ text = :n ] ],
    ],
    go() { this.d.set("/rows/-", { n: "c" }) },
    fix() { this.d.set(["rows", 0, "n"], "A") },
  ]`));
  const texts = () => app.list.children.filter((c) => c.t).map((c) => c.t.text);
  assert.deepEqual(texts(), ["a", "b"]);
  app.go(); settle();
  assert.deepEqual(texts(), ["a", "b", "c"], "the append replicated one instance in the settle");
  app.fix(); settle();
  assert.deepEqual(texts(), ["A", "b", "c"], "the pointer write woke exactly its region");
});

await test("RFC 9535 semantics: the strict evaluator over the v1 subset (B3, jsonpath-spelling.md)", async () => {
  const { evaluatePlan } = await import("../runtime/dist/select.js");
  const vals = (value, plan) => evaluatePlan(value, plan).map((n) => n.value);
  const paths = (value, plan) => evaluatePlan(value, plan).map((n) => n.path.join("/"));
  const doc = { rows: [1, 2, 3, 4, 5], rec: { a: 1, b: 2 }, "my-key": 9 };
  // index — negative from the end, out-of-bounds selects nothing
  assert.deepEqual(vals(doc, ["rows", { i: 2 }]), [3]);
  assert.deepEqual(vals(doc, ["rows", { i: -1 }]), [5]);
  assert.deepEqual(vals(doc, ["rows", { i: 9 }]), []);
  assert.deepEqual(vals(doc, ["rec", { i: 0 }]), [], "an index selects from arrays only");
  // slice — RFC bounds: defaults, negatives, step, step 0, negative step
  assert.deepEqual(vals(doc, ["rows", { s: [1, 3, null] }]), [2, 3]);
  assert.deepEqual(vals(doc, ["rows", { s: [null, null, 2] }]), [1, 3, 5]);
  assert.deepEqual(vals(doc, ["rows", { s: [-2, null, null] }]), [4, 5]);
  assert.deepEqual(vals(doc, ["rows", { s: [null, null, 0] }]), [], "step 0 selects nothing (RFC)");
  assert.deepEqual(vals(doc, ["rows", { s: [null, null, -1] }]), [5, 4, 3, 2, 1], "negative step reverses");
  assert.deepEqual(vals(doc, ["rows", { s: [3, 0, -1] }]), [4, 3, 2]);
  // wildcard — array elements; object member values; nothing on scalars
  assert.deepEqual(vals(doc, ["rows", { w: 1 }]), [1, 2, 3, 4, 5]);
  assert.deepEqual(vals(doc, ["rec", { w: 1 }]), [1, 2]);
  assert.deepEqual(vals(doc, ["my-key", { w: 1 }]), []);
  // names select object members only (strict past the currency seam); quoted names are plain strings
  assert.deepEqual(vals(doc, ["my-key"]), [9]);
  assert.deepEqual(vals(doc, ["rows", "length"]), [], "a name selects nothing on an array (RFC)");
  // locations are REAL — the replication contract
  assert.deepEqual(paths(doc, ["rows", { s: [2, 4, null] }]), ["rows/2", "rows/3"]);
  assert.deepEqual(paths(doc, ["rec", { w: 1 }]), ["rec/a", "rec/b"]);
  // nested selection flattens in document order (RFC nodelist semantics)
  const deep = { g: [{ t: [1, 2] }, { t: [3] }] };
  assert.deepEqual(vals(deep, ["g", { w: 1 }, "t", { w: 1 }]), [1, 2, 3]);
});

await test("selector plans evaluate and TRACK end to end: $data slices/wildcards re-derive on edits (§9)", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"rows": [ {"n": 1}, {"n": 2}, {"n": 3}, {"n": 4} ]} },
    box: View [ datapath = { parent.d.value },
      mid: Text [ text = { (:rows[1:3]).map(r => r.n).join("+") } ],
      all: Text [ text = { (:rows[*].n).join(",") } ],
      last: Text [ text = { "" + (:rows[-1].n) } ],
    ],
    bump() { this.d.set(["rows", 1, "n"], 20) },
    grow() { this.d.set("/rows/-", { n: 5 }) },
    cut() { this.d.removeAt(["rows"], 0) },
  ]`));
  assert.equal(app.box.mid.text, "2+3");
  assert.equal(app.box.all.text, "1,2,3,4");
  assert.equal(app.box.last.text, "4");
  app.bump(); settle();
  assert.equal(app.box.mid.text, "20+3", "a member edit inside the slice re-derives");
  app.grow(); settle();
  assert.equal(app.box.all.text, "1,20,3,4,5", "an append re-derives the wildcard");
  assert.equal(app.box.last.text, "5", "a negative index follows the new end");
  app.cut(); settle();
  assert.equal(app.box.mid.text, "3+4", "membership shifts re-derive the slice");
});

await test("slice replication: datapath = :rows[2:5][] instances the selection at its TRUE indices", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"rows": [ {"n": "a"}, {"n": "b"}, {"n": "c"}, {"n": "d"}, {"n": "e"}, {"n": "f"} ]} },
    list: View [ datapath = { parent.d.value },
      View [ datapath = :rows[2:5][], t: Text [ text = :n ] ],
    ],
    fix() { this.d.set(["rows", 3, "n"], "D") },
    cut() { this.d.removeAt(["rows"], 0) },
  ]`));
  const texts = () => app.list.children.filter((c) => c.t).map((c) => c.t.text);
  assert.deepEqual(texts(), ["c", "d", "e"], "the window is rows 2..4");
  // The cursors point at the REAL places — the materialization contract (§3.1).
  const cursors = app.list.children.filter((c) => c.t).map((c) => c.datapath.path.join("/"));
  assert.deepEqual(cursors, ["rows/2", "rows/3", "rows/4"]);
  app.fix(); settle();
  assert.deepEqual(texts(), ["c", "D", "e"], "an in-window edit lands in the right instance");
  app.cut(); settle();
  assert.deepEqual(texts(), ["D", "e", "f"], "membership shift slides the window");
});

await test("compiled selector plans round-trip: emitted program instantiates and evaluates", async () => {
  const src = `App [ width=10, height=10,
    d: Dataset { {"rows": [ {"n": 1}, {"n": 2}, {"n": 3} ]} },
    box: View [ datapath = { d.value },
      t: Text [ text = { (:rows[0:2].map(r => r.n)).join("|") } ],
    ],
  ]`;
  const compiled = await compile(src);
  assert.deepEqual(compiled.errors, []);
  assert.ok(compiled.source.includes(`this.$data(["rows",{"s":[0,2,null]}])`), "the plan is emitted pre-parsed");
  const again = await compile(ownPart(compiled.source, src));
  assert.deepEqual(again.errors, []);
  assert.equal(ownPart(again.source, src), ownPart(compiled.source, src), "resolve twice = resolve once, selectors included");
  assert.ok(compiled.deps.some((d) => d.some((rp) => rp.startsWith(":rows["))), "the dep currency carries the selective read");
  const app = buildProgram(compiled.program);
  assert.equal(app.box.t.text, "1|2");
});

await test("toCursor: tagged values come back as places; foreign values refuse", async () => {
  const d = await dataMember();
  d.value = { rss: { channel: { city: "SF" } } };
  const cur = toCursor(d.value.rss.channel, "test");
  assert.deepEqual([...cur.path], ["rss", "channel"]);
  assert.equal(toCursor(d.value.rss.channel, "test"), cur, "cursors intern");
  assert.equal(toCursor(null, "test"), null);
  assert.throws(() => toCursor(5, "test"), /a place in a dataset/);
  assert.throws(() => toCursor({ loose: true }, "test"), /belongs to no Dataset/);
});

await test("toCursor heals a place whose structure shifted underneath it", async () => {
  const d = await dataMember();
  d.value = { list: [{ n: "a" }, { n: "b" }] };
  const b = d.value.list[1];
  toCursor(b, "test");
  d.move(["list"], 1, 0); // b is now at index 0; its tag says 1
  assert.deepEqual([...toCursor(b, "test").path], ["list", "0"]);
});

await test("DataSource lifecycle: loading → loaded, one arrival burst", async () => {
  const realFetch = globalThis.fetch;
  try {
    let release;
    globalThis.fetch = () =>
      new Promise((res) => { release = () => res({ ok: true, json: async () => ({ rows: [1, 2, 3] }) }); });
    // a rule over the lifecycle, in the program: all four booleans derive from status
    globalThis.__seen = [];
    const app = buildProgram(await compiled(`${TALLY}App [ width=10, height=10, src: DataSource [ url = "/data/rows.json" ],
      st: string = { app.src.loading ? "loading" : app.src.loaded ? "loaded" : app.src.failed ? "failed" : "idle" },
      trackChanges = ["st"], onChange() { note("__seen", app.st) } ]`));
    const src = app.src;
    settle();
    const seen = globalThis.__seen;
    seen.unshift(app.st);
    assert.deepEqual(seen, ["idle"]);
    const done = src.fetch();
    settle();
    assert.deepEqual(seen, ["idle", "loading"]);
    release();
    await done;
    settle();
    assert.deepEqual(seen, ["idle", "loading", "loaded"]);
    assert.deepEqual(src.value, { rows: [1, 2, 3] });
    assert.deepEqual([...toCursor(src.value.rows, "test").path], ["rows"], "arrived data is tagged to its source: a place in it");
    src.clear();
    settle();
    assert.equal(seen[seen.length - 1], "idle");
    assert.equal(src.value, null);
    delete globalThis.__seen;
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test('DataSource format = "text": the raw string lands in value (an .md fetched directly)', async () => {
  const realFetch = globalThis.fetch;
  try {
    const md = "# Title\n\n<!-- generated:x -->\nbody\n<!-- /generated:x -->\n";
    globalThis.fetch = async () => ({ ok: true, text: async () => md, json: async () => { throw new Error("json() must not be called for text"); } });
    const src = await dataMember("DataSource");
    src.url = "article.md";
    src.format = "text";
    await src.fetch();
    assert.equal(src.loaded, true);
    assert.equal(src.value, md, "the bytes, as one string — no parsing, no wrapping");
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("DataSource A9: a non-GET method sends body (object→JSON, string verbatim); GET sends none", async () => {
  const realFetch = globalThis.fetch;
  try {
    let captured;
    globalThis.fetch = async (url, init) => { captured = { url, init }; return { ok: true, json: async () => ({ ok: 1 }) }; };
    // POST with an object body → JSON-encoded + a JSON Content-Type
    const post = await dataMember("DataSource");
    post.url = "/api/intent"; post.method = "POST"; post.body = { q: "night", size: 3 };
    await post.fetch();
    assert.equal(captured.url, "/api/intent");
    assert.equal(captured.init.method, "POST");
    assert.equal(captured.init.body, JSON.stringify({ q: "night", size: 3 }));
    assert.equal(captured.init.headers["Content-Type"], "application/json");
    // a string body is sent verbatim — the caller owns the encoding, no header imposed
    const put = await dataMember("DataSource");
    put.url = "/api/raw"; put.method = "PUT"; put.body = "already-encoded";
    await put.fetch();
    assert.equal(captured.init.method, "PUT");
    assert.equal(captured.init.body, "already-encoded");
    assert.equal(captured.init.headers, undefined);
    // the default GET sends nothing but the signal that lets a newer fetch stop it
    const get = await dataMember("DataSource");
    get.url = "/data.json";
    await get.fetch();
    const { signal, ...rest } = captured.init;
    assert.ok(signal instanceof AbortSignal, "every request can be stopped");
    assert.deepEqual(rest, {}, "GET passes no method, body or headers");
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("Image.loaded/.failed are readable surface, and read-only (ruled 2026-07-30)", async () => {
  assert.deepEqual(
    (await compile(`App [ pic: Image [ source = "a.png" ],
      t: Text [ text = { pic.loaded ? "y" : pic.failed ? "x" : "n" } ] ]`, {})).errors,
    [], "constraints may read both lifecycle facts");
  for (const attr of [`loaded = true`, `failed = true`]) {
    const errs = (await compile(`App [ pic: Image [ source = "a.png", ${attr} ] ]`, {})).errors;
    assert.notEqual(errs.length, 0);
    assert.match(errs[0].message, /read-only/, attr);
  }
});

await test("DataSource A9: the compiler accepts method/body attributes", async () => {
  assert.deepEqual(
    (await compile(`App [ s: DataSource [ url = "/x", method = "POST", body = { { a: 1 } } ] ]`, {})).errors,
    [],
    "method and body are schema'd attributes");
});

await test("DataSource failure surfaces as .failed + .error; stale arrivals are discarded", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    const src = await dataMember("DataSource");
    src.url = "/gone.json";
    await src.fetch();
    assert.equal(src.failed, true);
    assert.match(src.error, /HTTP 404 for \/gone\.json/);

    // A slow first fetch superseded by clear(): its arrival must not land.
    let releaseSlow;
    globalThis.fetch = () => new Promise((res) => { releaseSlow = () => res({ ok: true, json: async () => ({ stale: true }) }); });
    const p = src.fetch();
    src.clear();
    releaseSlow();
    await p;
    assert.equal(src.loaded, false, "the superseded arrival was discarded");
    assert.equal(src.value, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("DataSource auto: fetches once per distinct address, never for a re-derive", async () => {
  const realFetch = globalThis.fetch;
  try {
    const hits = [];
    globalThis.fetch = async (url) => { hits.push(url); return { ok: true, json: async () => ({ from: url }) }; };
    const app = buildProgram(await compiled(`App [ width=10, height=10,
      zip: string = "",
      s: DataSource [ url = { parent.zip != "" ? "/w/" + parent.zip : "" }, autoFetch = true ],
      ]`));
    settle();
    assert.deepEqual(hits, [], "an empty url is not an address — nothing fetches");
    app.zip = "94110";
    settle();
    assert.deepEqual(hits, ["/w/94110"], "the address arriving fetches, without a handler");
    app.zip = "94110"; // same address re-derived
    settle();
    assert.deepEqual(hits, ["/w/94110"], "a re-derive to the SAME address never refetches");
    app.zip = "10014";
    settle();
    assert.deepEqual(hits, ["/w/94110", "/w/10014"], "a new address fetches exactly once");
    app.discard();
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("DataSource auto: a source whose view leaves in the same assignment that changes its url does not fetch", async () => {
  const realFetch = globalThis.fetch;
  try {
    const hits = [];
    globalThis.fetch = async (url) => { hits.push(url); return { ok: true, json: async () => ({ from: url }) }; };
    const app = buildProgram(await compiled(`class ThingPage [ slug: string = "",
      src: DataSource [ autoFetch = true, url = { "/things/" + classroot.slug } ]
      ]
      App [ width=10, height=10,
      at: string = "/thing/abc",
      thing: ThingPage [ exists = { app.at.split("/")[1] == "thing" }, slug = { app.at.split("/")[2] ?? "" } ]
      ]`));
    settle();
    assert.deepEqual(hits, ["/things/abc"], "the page's own address fetches");
    app.at = "/";
    settle();
    assert.deepEqual(hits, ["/things/abc"], "the page leaving fetches nothing on its way out");
    app.at = "/thing/xyz";
    settle();
    assert.deepEqual(hits, ["/things/abc", "/things/xyz"], "the page built again fetches its address");
    app.discard();
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("DataSource onLoad fires after value+status settle (the declared handler path)", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ msg: "hi" }) });
    const app = buildProgram(await compiled(`App [ width=10, height=10,
      seen: string = "",
      s: DataSource [ url = "/d.json",
        onLoad() { parent.seen = \`\${this.loaded}:\${this.loading}:\${this.value.msg}\` },
        ],
      ]`));
    await app.s.fetch();
    settle();
    assert.equal(app.seen, "true:false:hi", "the handler observes the settled arrival, not a half-state");
    app.discard();
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ── R8: replication — instances per record, in data order, full citizens ───

const listApp = async () => buildProgram(await compiled(`${TALLY}App [ width=100, height=100,
  d: Dataset { {"rows": [ {"n": "a", "w": 10}, {"n": "b", "w": 20}, {"n": "c", "w": 30} ]} },
  list: View [ width = 100, height = 90, datapath = { app.d.value },
    View [ datapath = :rows[], height = 5, width = { hit("__runs"), :w },
      onInit() { hit("__inits"); note("__names", "" + :n) },
    ],
    foot: View [ width = 1, height = 1 ],
  ],
]`));

const resetCounters = () => { globalThis.__runs = 0; globalThis.__inits = 0; globalThis.__names = []; };

await test("replication: one instance per record, in data order, before static siblings", async () => {
  resetCounters();
  const app = await listApp();
  const kids = app.list.children;
  assert.equal(kids.length, 4, "3 instances + the static foot");
  assert.deepEqual(kids.slice(0, 3).map((v) => v.width), [10, 20, 30]);
  assert.equal(kids[3], app.list.foot, "the block occupies the template's slot");
  assert.equal(globalThis.__inits, 3, "onInit fired once per instance");
  assert.deepEqual(globalThis.__names, ["a", "b", "c"], "instance bodies read their own record");
});

await test("replication: insert makes exactly one instance; existing ones are reused", async () => {
  resetCounters();
  const app = await listApp();
  const [i0, i1, i2] = app.list.children;
  app.d.insert(["rows"], 1, { n: "x", w: 15 });
  settle();
  const kids = app.list.children;
  assert.equal(kids.length, 5);
  assert.deepEqual(kids.slice(0, 4).map((v) => v.width), [10, 15, 20, 30]);
  assert.equal(kids[0], i0, "kept instances are the same objects");
  assert.equal(kids[2], i1);
  assert.equal(kids[3], i2);
  assert.equal(globalThis.__inits, 4, "exactly one new init");
  assert.equal(globalThis.__names[3], "x");
});

await test("replication: between a removal and the settle, each row still reads its own record", async () => {
  const app = buildProgram(await compiled(`
class Row [ height = 10,
    id: string = { "" + (:id ?? "") },
    gone() { const i = app.d.value.rows.findIndex((r) => r.id == this.id); if (i >= 0) app.d.removeAt(["rows"], i) } ]
App [ width = 100, height = 100,
    d: Dataset { { "rows": [ { "id": "a" }, { "id": "b" }, { "id": "c" }, { "id": "d" } ] } },
    list: View [ datapath = { app.d.value }, Row [ datapath = :rows[] ] ] ]`));
  settle();
  const [ra, , rc] = app.list.children;
  ra.gone();                                   // "a" leaves; "c" moves from 2 to 1
  assert.equal(rc.id, "c", "a moved row reads its own record before the settle");
  assert.equal(ra.id, "a", "a removed row reads as it last was");
  rc.gone();                                   // two removals in one handler
  settle();
  assert.deepEqual(app.d.value.rows.map((r) => r.id), ["b", "d"], "each row removed itself, not a neighbour");
  assert.deepEqual(app.list.children.map((v) => v.id), ["b", "d"]);
});

await test("replication: removal discards the instance and retires its machinery", async () => {
  resetCounters();
  const app = await listApp();
  const removed = app.list.children[1]; // "b"
  const record = app.d.value.rows[1];
  app.d.removeAt(["rows"], 1);
  settle();
  assert.equal(app.list.children.length, 3);
  assert.deepEqual(app.list.children.slice(0, 2).map((v) => v.width), [10, 30]);
  assert.equal(removed.parent, null);
  const runsAfter = globalThis.__runs;
  // The removed record's region can still be written (it is gone from the
  // tree, not the heap) — nothing may wake for the dead instance.
  record.w = 99; // a raw edit; and through the API on live data:
  app.d.set(["rows", 0, "w"], 11);
  settle();
  assert.equal(removed.width, 20, "the discarded instance's binding is dead");
  assert.equal(app.list.children[0].width, 11);
  assert.equal(globalThis.__runs, runsAfter + 1, "exactly the live reader re-ran");
});

await test("replication: a move reorders the SAME instances to data order", async () => {
  resetCounters();
  const app = await listApp();
  const [a, b, c] = app.list.children;
  app.d.move(["rows"], 0, 2); // a b c → b c a
  settle();
  const kids = app.list.children;
  assert.deepEqual(kids.slice(0, 3), [b, c, a], "instances moved, none rebuilt");
  assert.deepEqual(kids.slice(0, 3).map((v) => v.width), [20, 30, 10]);
  assert.equal(globalThis.__inits, 3, "no lifecycle re-fired");
});

await test("replication: a field write re-runs exactly that instance's binding", async () => {
  resetCounters();
  const app = await listApp();
  settle();
  const before = globalThis.__runs;
  app.d.set(["rows", 2, "w"], 33);
  settle();
  assert.equal(app.list.children[2].width, 33);
  assert.equal(globalThis.__runs, before + 1, "one region, one reader, one run");
});

await test("replication: an unresolved match is zero instances — until the region becomes an array", async () => {
  const app = buildProgram(await compiled(`App [ width=10, height=10,
    d: Dataset { {"other": 1} },
    list: View [ datapath = { app.d.value },
      View [ width = 1, height = 1, datapath = :rows[] ],
    ],
  ]`));
  assert.equal(app.list.children.length, 0);
  app.d.set(["rows"], [1, 2]);
  settle();
  assert.equal(app.list.children.length, 2, "the match re-resolved when the region appeared");
  app.d.value = null;
  settle();
  assert.equal(app.list.children.length, 0, "clearing the data clears the block");
});

await test("replication: a burst of edits reconciles once, to the final data", async () => {
  resetCounters();
  const app = await listApp();
  app.d.set(["rows", 0, "w"], 12);
  app.d.insert(["rows"], 3, { n: "z", w: 40 });
  app.d.removeAt(["rows"], 1);
  settle();
  assert.deepEqual(app.list.children.slice(0, 3).map((v) => v.width), [12, 30, 40]);
  assert.equal(globalThis.__inits, 4, "one new instance across the whole burst");
});

await test("replication + layout: the arrangement re-arms on tree mutation", async () => {
  const app = await buildL(`App [ width=100, height=100,
    d: Dataset { {"rows": [ {"h": 10}, {"h": 20}, {"h": 30} ]} },
    list: View [ width = 50, height = 90, datapath = { app.d.value },
      layout: SimpleLayout [ axis = y, spacing = 2 ],
      View [ width = 5, height = :h, datapath = :rows[] ],
      foot: View [ width = 5, height = 5 ],
    ],
  ]`);
  const ys = () => app.list.children.map((v) => v.y);
  assert.deepEqual(ys(), [0, 12, 34, 66], "initial stack includes the replicated block + foot");
  app.d.insert(["rows"], 1, { h: 4 });
  settle();
  assert.deepEqual(ys(), [0, 12, 18, 40, 72], "insertion re-arms the arrangement");
  app.d.removeAt(["rows"], 0);
  settle();
  assert.deepEqual(ys(), [0, 6, 28, 60], "removal reclaims the space");
  app.d.move(["rows"], 0, 2);
  settle();
  assert.deepEqual(app.list.children.map((v) => v.height), [20, 30, 4, 5], "order follows the data");
  assert.deepEqual(ys(), [0, 22, 54, 60], "…and the stack follows the order");
  app.d.set(["rows", 0, "h"], 8);
  settle();
  assert.deepEqual(ys(), [0, 10, 42, 48], "a field write re-flows through the ordinary wave");
});

await test("ignoreLayout: a marked child keeps its own position; the arrangement skips it", async () => {
  const app = await buildL(`App [ width=200, height=200,
    row: View [ width = 200, height = 40,
      layout: SimpleLayout [ axis = x, spacing = 4 ],
      View [ width = 30, height = 10 ],
      badge: View [ ignoreLayout = true, x = 150, y = 5, width = 12, height = 12 ],
      View [ width = 30, height = 10 ],
      ],
  ]`);
  settle();
  assert.equal(app.row.children[1].x, 150, "the opted-out child holds its authored x");
  assert.deepEqual([app.row.children[0].x, app.row.children[2].x], [0, 34], "the flow strings the others as if it were absent");
});

await test("replication: surfaces mirror the reconciled order (canvas, Node-safe)", async () => {
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    d: Dataset { {"rows": [ {"w": 1}, {"w": 2}, {"w": 3} ]} },
    list: View [ width = 50, height = 90, datapath = { app.d.value },
      View [ height = 5, width = :w, datapath = :rows[] ],
      foot: View [ width = 9, height = 9 ],
    ],
  ]`));
  const backend = new CanvasBackend();
  app.$attach(backend, null);
  const order = () => app.list.$surface.children.map((s) => s.width);
  assert.deepEqual(order(), [1, 2, 3, 9]);
  app.d.move(["rows"], 2, 0);
  settle();
  assert.deepEqual(app.list.children.slice(0, 3).map((v) => v.width), [3, 1, 2]);
  assert.deepEqual(order(), [3, 1, 2, 9], "the surface tree reordered with the model");
  app.d.insert(["rows"], 1, { w: 7 });
  settle();
  assert.deepEqual(order(), [3, 7, 1, 2, 9], "a post-attach instance attached mid-list");
  app.d.removeAt(["rows"], 3);
  settle();
  assert.deepEqual(order(), [3, 7, 1, 9], "a removed instance's surface is gone");
});

await test("replication: two blocks under one parent keep their slots", async () => {
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    d: Dataset { {"xs": [1, 2], "ys": [{"w": 5}]} },
    head: View [ width = 1, height = 1 ],
    list: View [ width = 50, height = 90, datapath = { app.d.value },
      lead: View [ width = 2, height = 2 ],
      View [ height = 1, width = :w, datapath = :ys[] ],
      View [ height = 2, width = { 40 + (:w ?? 0) }, datapath = :ys[] ],
      tail: View [ width = 3, height = 3 ],
    ],
  ]`));
  const widths = () => app.list.children.map((v) => v.width);
  assert.deepEqual(widths(), [2, 5, 45, 3]);
  app.d.insert(["ys"], 0, { w: 6 });
  settle();
  assert.deepEqual(widths(), [2, 6, 5, 46, 45, 3], "each block grew in ITS slot");
  app.d.removeAt(["ys"], 1);
  settle();
  assert.deepEqual(widths(), [2, 6, 46, 3]);
});

await test("replicated instances are full citizens: methods, classroot, user classes", async () => {
  const src = `class Row extends View [
    tag: string = "?",
    hits: number = 0,
    height = 5,
    poke() { hits = hits + 1 },
    t: Text [ text = { tag + "/" + :n } ],
    ]
  App [ width=100, height=100,
    d: Dataset { {"rows": [ {"n": "a"}, {"n": "b"} ]} },
    list: View [ width = 50, height = 50, datapath = { app.d.value },
      Row [ tag = "row", datapath = :rows[] ],
    ],
  ]`;
  const compiled = await compile(src);
  assert.deepEqual(compiled.errors, []);
  const app = buildProgram(compiled.program);
  const rows = app.list.children;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.t.text), ["row/a", "row/b"]);
  assert.equal(rows[0].classroot, app, "classroot is the use-site scope");
  rows[0].poke();
  rows[0].poke();
  rows[1].poke();
  assert.deepEqual(rows.map((r) => r.hits), [2, 1], "methods act on per-instance class state");
  app.d.set(["rows", 1, "n"], "B");
  settle();
  assert.equal(rows[1].t.text, "row/B");
});

await test("compile(): :paths lower to emitted plans (data-paths.md §5); resolution stays a fixpoint", async () => {
  const src = `App [ width=10, height=10,
    d: Dataset { {"n": 4} },
    zip: number = 2,
    box: View [ datapath = { d.value },
      t: Text [ text = { zip + ":" + :n } ],
    ],
  ]`;
  const compiled = await compile(src);
  assert.deepEqual(compiled.errors, []);
  assert.ok(compiled.source.includes("this.$root.d.value"), "bare names in the App body resolve to this.$root (app), never classroot");
  assert.ok(compiled.source.includes(`this.$root.zip + ":" +`), "…even beside an island");
  assert.ok(compiled.source.includes(`this.$data(["n"])`), "the island lowers to its pre-parsed plan — the emitted program carries no ':' value mode");
  assert.ok(!/[+] :n \}/.test(compiled.source), "the raw island does not ship through");
  const again = await compile(ownPart(compiled.source, src));
  assert.deepEqual(again.errors, []);
  assert.equal(ownPart(again.source, src), ownPart(compiled.source, src), "resolve twice = resolve once");
  const app = buildProgram(compiled.program);
  assert.equal(app.box.t.text, "2:4");
  // The dep currency is unchanged: the region read still serializes as `:n`
  // (bind.ts keeps region reads on the tracking path by that spelling).
  assert.ok(compiled.deps.some((d) => d.includes(":n")), "deps keep the :path read currency");
});

// ── Auto-extent (the weather rung): unset sizes derive from children ────
//
// The R7-checkpoint ruling, landed: a never-set, unowned width/height derives
// from the children's extents (visible only; percent-bound slots excluded on
// their axis) as a yielding derive — installed at attach, like every
// intrinsic sizing.

const attachedExtent = async (source) => {
  const app = await buildL(source);
  app.$attach(mockBackend([]), null);
  settle(); // the microtask wave that runs ahead of first paint
  return app;
};

await test("auto-extent: a never-sized view sizes to its children's extents", async () => {
  const app = await attachedExtent(`App [ width=240, height=160,
    box: View [ x=10, y=10,
      a: View [ x=8, y=8, width=60, height=20 ],
      b: View [ x=8, y=36, width=90, height=16 ] ] ]`);
  assert.equal(app.box.width, 98, "width = max(x + width)");
  assert.equal(app.box.height, 52, "height = max(y + height)");
});

await test("auto-extent: explicit sizes stay — including an explicit zero", async () => {
  const app = await attachedExtent(`App [ width=240, height=160,
    box: View [ width=0, height=30,
      a: View [ width=60, height=80 ] ] ]`);
  assert.equal(app.box.width, 0, "width=0 means zero, not 'measure me'");
  assert.equal(app.box.height, 30, "an author height is never overwritten");
});

await test("auto-extent: a bound size slot is the binding's, untouched", async () => {
  const app = await attachedExtent(`App [ width=240, height=160,
    box: View [ width={ parent.width - 40 },
      a: View [ width=10, height=12 ] ] ]`);
  assert.equal(app.box.width, 200, "the { } binding owns width");
  assert.equal(app.box.height, 12, "the free axis still derives");
});

await test("auto-extent: reacts to child geometry, and yields to a direct write", async () => {
  const app = await attachedExtent(`App [ width=240, height=160,
    box: View [ a: View [ x=5, width=20, height=10 ] ] ]`);
  assert.equal(app.box.width, 25);
  app.box.a.width = 50;
  settle();
  assert.equal(app.box.width, 55, "a child growing re-derives the parent");
  app.box.a.x = 10;
  settle();
  assert.equal(app.box.width, 60, "a child moving re-derives the parent");
  app.box.width = 7; // the derive yields — author takes the slot over
  app.box.a.width = 90;
  settle();
  assert.equal(app.box.width, 7, "a direct write displaces the derive for good");
  assert.equal(app.box.height, 10, "the other axis's derive is untouched");
});

await test("auto-extent: invisible children occupy no space", async () => {
  const app = await attachedExtent(`App [ width=240, height=160,
    box: View [
      a: View [ width=30, height=10 ],
      b: View [ y=20, width=80, height=10 ] ] ]`);
  assert.equal(app.box.width, 80);
  app.box.b.visible = false;
  settle();
  assert.equal(app.box.width, 30, "hiding reclaims the extent");
  assert.equal(app.box.height, 10);
  app.box.b.visible = true;
  settle();
  assert.equal(app.box.width, 80, "re-showing restores it");
});

await test("auto-extent: a percent-bound child is excluded on that axis only", async () => {
  const app = await attachedExtent(`App [ width=240, height=160,
    box: View [ x=10, y=10,
      a: View [ x=8, y=8, width=60, height=20 ],
      pc: View [ y=40, width=50%, height=12 ] ] ]`);
  assert.equal(app.box.width, 68, "the percent-width child does not feed width (cycle guard)");
  assert.equal(app.box.height, 52, "…but still feeds height — exclusion is per axis");
  assert.equal(app.box.pc.width, 34, "the percent resolves against the derived extent");
  app.box.a.width = 100;
  settle();
  assert.equal(app.box.width, 108, "the derive stays live");
  assert.equal(app.box.pc.width, 54, "…and the percent follows it, cycle-free");
});

await test("auto-extent: a laid stack drives its parent's height", async () => {
  const app = await attachedExtent(`App [ width=240, height=160,
    stack: View [
      layout: SimpleLayout [ axis=y, spacing=4 ],
      s1: View [ width=70, height=14 ],
      s2: View [ width=50, height=10 ] ] ]`);
  assert.equal(app.stack.height, 28, "layout positions + auto-extent compose");
  assert.equal(app.stack.width, 70);
  app.stack.s1.height = 30;
  settle();
  assert.equal(app.stack.height, 44, "a laid child growing re-flows AND re-sizes");
});

await test("ignoreClip: exempt from the parent's auto-extent (frame chrome never defines the bounds)", async () => {
  const app = await attachedExtent(`App [ width=300, height=300,
    card: View [ x = 10, y = 10, clip = true,
      halo: View [ ignoreClip = true, x = -6, y = -6, width = 112, height = 112 ],
      body: View [ width = 100, height = 80 ],
    ],
  ]`);
  // auto-extent counts body (100x80) only — the straddling halo would otherwise
  // run the divergent parent-grows-halo-grows feedback the rule exists to kill.
  // (The paint/hit exemption itself is exercised in-browser — the desktop's
  // resize halo rides it; a canvas Path2D walk is not Node-constructible here.)
  assert.equal(app.card.width, 100, "width from the clipped content only");
  assert.equal(app.card.height, 80, "height from the clipped content only");
});

await test("auto-extent: children arriving re-derive the size — and it installs lazily", async () => {
  const app = settleHeadless((await compile(`App [ width = 200, height = 200, p: View [ ] ]`, {})).program);
  const p = app.p;
  assert.equal(p.width, 0, "a childless view carries no derive (pay-per-use)");
  p.createView("View", { width: 42, height: 6 });
  settle();
  assert.equal(p.width, 42, "a slot can become derivable when children arrive");
  p.createView("View", { x: 50, width: 30, height: 4 });
  settle();
  assert.equal(p.width, 80, "each arrival re-derives");
});

// ── contentWidth/contentHeight + the `readonly` modifier ───────────────────
// The auto-extent computation, surfaced as read-only reactive attributes so a
// constraint can CLAMP a size — and the general `readonly` modifier a user
// class declares with (contentWidth/Height are the framework's first users).

await test("contentHeight: read-only intrinsic, clampable via a constraint", async () => {
  const app = await attachedExtent(`
    class Panel extends View [
      height = { Math.min(classroot.contentHeight, 60) } ]
    App [ width=200, height=400,
      p: Panel [ width=100,
        a: View [ y=0,  width=10, height=30 ],
        b: View [ y=30, width=10, height=90 ] ] ]`);
  assert.equal(app.p.contentHeight, 120, "contentHeight is the raw child bounding-box extent");
  assert.equal(app.p.height, 60, "height clamps to the cap — grow-to-a-limit-then-stop");
  assert.equal(app.p.contentWidth, 10, "contentWidth is live, independent of the set width");
  app.p.b.height = 20;
  settle();
  assert.equal(app.p.contentHeight, 50, "contentHeight tracks child geometry");
  assert.equal(app.p.height, 50, "…and the clamp follows it once below the cap");
});

await test("readonly: setting a computed intrinsic is a compile error", () => {
  const errs = check(parse(`App [ v: View [ contentHeight = 40 ] ]`));
  assert.ok(errs.some((e) => /read-only/.test(e.message)), "contentHeight cannot be assigned");
});

await test("readonly: a user-declared computed attribute reads, and refuses writes", async () => {
  const app = await attachedExtent(`
    class Level extends View [ value: number = 30, max: number = 100,
      readonly percent: number = { classroot.value / classroot.max } ]
    App [ width=200, height=100, g: Level [ value = 40 ] ]`);
  assert.equal(app.g.percent, 0.4, "percent computes from its declaration");
  app.g.value = 80;
  settle();
  assert.equal(app.g.percent, 0.8, "…and re-computes when its inputs change");
  assert.throws(() => { app.g.percent = 0.5; }, /read-only/, "an imperative write throws");
});

await test("readonly: assigning a user readonly attribute is a compile error", () => {
  const errs = check(parseProgram(`
    class Level extends View [ value: number = 30, max: number = 100,
      readonly percent: number = { classroot.value / classroot.max } ]
    App [ g: Level [ percent = 0.5 ] ]`));
  assert.ok(errs.some((e) => /read-only/.test(e.message)), "setting percent is refused");
});

await test("a child made at run time joins its parent's children after the others; discarded, it leaves them straight", async () => {
  const app = buildProgram(await compiled(`App [ width = 10, height = 10, p: View [ a: View [ ], c: View [ ] ] ]`));
  const { a, c } = app.p;
  const b = app.p.createView("View");
  assert.equal(b.parent, app.p);
  assert.deepEqual(app.p.children, [a, c, b]);
  b.discard();
  assert.deepEqual(app.p.children, [a, c]);
});

// ── Styling rung: prevailing attributes ─────────────────────────────────────

await test("Text renders through the effective style: the style derive follows a provided value", async () => {
  const log = [];
  // A container PROVIDES fontSize; the Text reads it. A dynamic provided value is
  // a { } over a real slot (a literal provision is static) — writing the slot
  // re-provides, and every reading run re-styles in one settle.
  const app = buildProgram(await compiled(`App [ fs: number = 9, fontSize = { this.fs }, textColor = #FFFFFF,
    t: Text [ text = "hi", width = 10, height = 10 ] ]`));
  app.$attach(mockBackend(log), null);
  const styles = () => log.filter(([m]) => m === "setTextStyle").map(([, v]) => v);
  assert.equal(styles().at(-1).fontSize, 9, "the initial push carries the effective value");
  assert.equal(styles().at(-1).color, 0xffffff);
  app.fs = 14;
  settle();
  assert.equal(styles().at(-1).fontSize, 14, "a provider write re-styles the run");
  assert.equal(log.filter(([m]) => m === "setText").length, 1, "the hot path did not re-send");
});

// A view whose theme adjusts the one above it reads the value above it every time, never its
// own previous answer (an `@theme` in the definition of `theme` reads from above) — so it
// follows the app from light to dark, as a class body's does.
await test("a theme adjusted for a view follows the theme above it when that changes", async () => {
  const app = buildProgram(await compiled(`
    class Tinted [ theme = { @theme.adjusted({ colorAccent: 0x123456 }) },
        t: Text [ text = { "" + @theme.colorText } ] ]
    App [ dk: boolean = false, theme = { look }, look: SanFrancisco [ appearance = { app.dk ? "dark" : "light" } ],
        inst: View [ theme = { @theme.adjusted({ colorAccent: 0x123456 }) },
            fill = { @theme.colorSurface },
            t: Text [ text = { "" + @theme.colorText } ],
            under: View [ accent: number = { @theme.colorAccent } ] ],
        cls: Tinted [ ] ]`));
  settle();
  const read = () => [Number(app.inst.t.text), Number(app.cls.t.text), app.inst.fill];
  assert.deepEqual(read(), [0x1b2733, 0x1b2733, 0xffffff], "light");
  assert.equal(app.inst.under.accent, 0x123456, "the view's own change rides along");
  app.dk = true; settle();
  assert.deepEqual(read(), [0xe7eef2, 0xe7eef2, 0x18212c], "dark, below and on the view itself");
  // (an adjusted value is a base value: the theme's dark mode sets the accent over it)
  app.dk = false; settle();
  assert.deepEqual(read(), [0x1b2733, 0x1b2733, 0xffffff], "and back");
});

// A run that sizes itself wraps at its wrapWidth and is as wide as its widest
// line — the same lines a run given that width draws, in a narrower box.
await test("Text.wrapWidth: wraps there, then takes its widest line; a given width wins", async () => {
  const long = "a longer message that will certainly wrap onto more than one line here";
  const r = await compile(`App [ width = 400, height = 400,
    short: Text [ wrapWidth = 200, text = "ok" ],
    long: Text [ wrapWidth = 200, text = "${long}" ],
    fixed: Text [ width = 200, text = "${long}" ],
    given: Text [ width = 300, wrapWidth = 200, text = "${long}" ],
    one: Text [ text = "${long}" ],
    md: Markdown [ wrapWidth = 200, text = "${long}" ] ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  assert.ok(app.short.width < 30 && app.short.height === app.one.height, "a short run is its own width, one line");
  assert.ok(app.long.width <= 200 && app.long.width > 150, `the long run is its widest line (${app.long.width})`);
  assert.equal(app.long.height, app.fixed.height, "the same lines as a run given that width");
  assert.equal(app.given.width, 300, "a width given wins");
  assert.ok(app.one.width > 400 && app.one.height < app.long.height, "no wrapWidth: one line, as before");
  assert.ok(app.md.width <= 200 && app.md.width > 150, `rich text wraps at its wrapWidth (${app.md.width})`);
});

// ── Styling rung: decoration values ─────────────────────────────────────────

await test("Color: the #RGBA / #RRGGBBAA and 0xRRGGBBAA alpha forms (one representation)", () => {
  const c = (src) => checkAttr(SCHEMAS.Text, attrOf(`Text [ textColor=${src} ]`));
  assert.equal(colorToCss(c("#00000044").value), "#00000044", "alpha rides the value");
  assert.equal(colorToCss(c("#000000FF").value), "#000000", "…FF normalizes to opaque");
  assert.equal(colorToCss(c("#123A").value), "#112233aa", "short form doubles digits");
  assert.equal(c("0x354D5B").value, 0x354d5b, "0x 6-digit stays opaque");
  // B: 0xRRGGBBAA is the 0x twin of #RRGGBBAA — the SAME encoded value (one
  // representation), and an 8-hex 0x now carries alpha rather than erroring.
  assert.equal(c("0x00000044").value, c("#00000044").value, "0xRRGGBBAA === #RRGGBBAA");
  assert.equal(c("0x00000044").value, colorWithAlpha(0x000000, 0x44));
  assert.equal(colorToCss(c("0x000000FF").value), "#000000", "0x…FF normalizes to opaque");
  const bad = checkAttr(SCHEMAS.Text, attrOf("Text [ textColor=#12345 ]"));
  assert.match(bad.error.message, /3, 4, 6, or 8 hex digits/);
  // The misuse is an 8-hex 0x in a NUMERIC slot — a real error naming the fix.
  const num = checkAttr(SCHEMAS.View, attrOf("View [ width=0x00000044 ]"));
  assert.match(num.error.message, /8-digit 0x is an alpha color/, "8-hex 0x is a color, not a number");
});

await test("decoration literals: gradient / stroke / shadow constructor forms", () => {
  const v = (src) => checkAttr(SCHEMAS.View, attrOf(`View [ ${src} ]`));
  assert.deepEqual(v("fill=Gradient.linear(#F8F8F8, #D8D8D8)").value, {
    angle: 180,
    stops: [{ offset: null, color: 0xf8f8f8 }, { offset: null, color: 0xd8d8d8 }],
  });
  assert.equal(v("fill=Gradient.linear(90, #000000, Gradient.stop(0.3, #FFFFFF), #808080)").value.angle, 90);
  assert.deepEqual(v("fill=Gradient.linear(90, #000, Gradient.stop(0.3, #FFF), #888)").value.stops[1], { offset: 0.3, color: 0xffffff });
  assert.equal(v("fill=navy").value, 0x000080, "a bare Color coerces into the fill slot");
  assert.equal(v("fill=null").value, null);
  assert.deepEqual(v("stroke=Stroke(2, #1A1A1A)").value, { width: 2, color: 0x1a1a1a });
  assert.deepEqual(v("shadow=Shadow(3, 3, 0, #00000054)").value, { fn: "shadow", dx: 3, dy: 3, blur: 0, color: colorWithAlpha(0x000000, 0x54) });
  assert.match(v("fill=Gradient.linear(#111111)").error.message, /at least two stops/);
  assert.match(v("stroke=Stroke(2)").error.message, /a Stroke/);
  assert.match(v("shadow=Shadow(1, 2, #000000)").error.message, /a Shadow/);
  assert.match(v("width=Stroke(1, #000000)").error.message, /expects a Length/);
  const t = checkAttr(SCHEMAS.Text, attrOf("Text [ textShadow=Shadow(1, 0, 0, #222222) ]"));
  assert.deepEqual(t.value, { fn: "shadow", dx: 1, dy: 0, blur: 0, color: 0x222222 });
});

await test("graphics pass: filter / mask / gradient literals coerce, and the names stay out of the way", () => {
  const v = (src) => checkAttr(SCHEMAS.View, attrOf(`View [ ${src} ]`));
  // one function, a list, the frost pair, null
  assert.deepEqual(v("visualFilter=VisualFilter.blur(3)").value, [{ fn: "blur", radius: 3 }]);
  assert.deepEqual(v("visualFilter=[VisualFilter.blur(2), VisualFilter.brightness(0.8), VisualFilter.colorize(#FF5A36)]").value,
    [{ fn: "blur", radius: 2 }, { fn: "brightness", amount: 0.8 }, { fn: "colorize", color: 0xff5a36 }]);
  assert.deepEqual(v("visualFilter=[Shadow(0, 26, 52, #00000080)]").value, [{ fn: "shadow", dx: 0, dy: 26, blur: 52, color: colorWithAlpha(0, 0x80) }]);
  assert.deepEqual(v("backdrop=VisualFilter.frost(20, 1.4)").value, [{ fn: "blur", radius: 20 }, { fn: "saturate", amount: 1.4 }]);
  assert.deepEqual(v("backdrop=[VisualFilter.blur(12), VisualFilter.saturate(1.6), VisualFilter.brightness(1.1)]").value,
    [{ fn: "blur", radius: 12 }, { fn: "saturate", amount: 1.6 }, { fn: "brightness", amount: 1.1 }]);
  assert.equal(v("visualFilter=null").value, null);
  assert.match(v("visualFilter=VisualFilter.blur(-1)").error.message, /a VisualFilter/);
  assert.match(v("visualFilter=wobble(3)").error.message, /a VisualFilter/);
  // masks: a gradient (its alpha), or null; a stencil view only from { }
  assert.equal(v("mask=Gradient.linear(#00000000, #000000FF)").value.stops.length, 2);
  assert.equal(v("mask=null").value, null);
  assert.match(v("mask=navy").error.message, /a mask/);
  // radial and conic gradients: three numbers, then the stops
  const r = v("fill=Gradient.radial(0.5, 0.38, 0.3, #FFFFFF60, #FFFFFF00)").value;
  assert.equal(r.kind, "radial"); assert.equal(r.cx, 0.5); assert.equal(r.cy, 0.38); assert.equal(r.r, 0.3); assert.equal(r.stops.length, 2);
  const c = v("fill=Gradient.conic(0.5, 0.5, 90, #FF5A36, Gradient.stop(0.5, #2EC4B6), #FF5A36)").value;
  assert.equal(c.kind, "conic"); assert.equal(c.angle, 90); assert.deepEqual(c.stops[1], { offset: 0.5, color: 0x2ec4b6 });
  assert.match(v("fill=Gradient.radial(0.5, #FFFFFF, #000000)").error.message, /three numbers/);
});

await test("graphics pass: the affine transform's footprint and inverse agree (affine.ts)", async () => {
  const { fromParts, invert, apply, boxThrough, scaleOf } = await import("../runtime/dist/affine.js");
  const m = fromParts({ scale: 2, scaleX: 1, scaleY: 0.5, rotation: 30, skewX: 15, skewY: 0, pivotX: 50, pivotY: 20 });
  // the pivot is fixed
  const [px, py] = apply(m, 50, 20);
  assert.ok(Math.abs(px - 50) < 1e-9 && Math.abs(py - 20) < 1e-9, "the pivot maps to itself");
  // inverse round-trips
  const inv = invert(m);
  for (const [x, y] of [[0, 0], [120, 7], [-3, 40]]) {
    const [fx, fy] = apply(m, x, y); const [bx, by] = apply(inv, fx, fy);
    assert.ok(Math.abs(bx - x) < 1e-9 && Math.abs(by - y) < 1e-9, `round trip ${x},${y}`);
  }
  // the geometric-mean scale of a per-axis scale
  assert.ok(Math.abs(scaleOf(fromParts({ scale: 1, scaleX: 4, scaleY: 1, rotation: 0, skewX: 0, skewY: 0, pivotX: 0, pivotY: 0 })) - 2) < 1e-9);
  // a footprint contains every mapped corner
  const b = boxThrough(m, 0, 0, 100, 40);
  for (const [x, y] of [[0, 0], [100, 0], [0, 40], [100, 40]]) {
    const [fx, fy] = apply(m, x, y);
    assert.ok(fx >= b.x - 1e-9 && fx <= b.x + b.width + 1e-9 && fy >= b.y - 1e-9 && fy <= b.y + b.height + 1e-9);
  }
});

await test("graphics pass: a 3D view's homography inverts on the plane and knows its back (projective.ts)", async () => {
  const { homography, applyH, invertH, frontFacing, inFront } = await import("../runtime/dist/projective.js");
  const H = homography([1, 0, 0, 1, 0, 0], 30, 60, 90, 110, { rotateX: 60, rotateY: 0, translateZ: 0 }, 700, 450, 170);
  // the pivot stays put (it is on the axis, at z = 0)
  const [px, py] = applyH(H, 90, 110);
  assert.ok(Math.abs(px - 120) < 1e-6 && Math.abs(py - 170) < 1e-6, "pivot maps to its parent-space position");
  // a tipped card foreshortens: the projected top edge is above the pivot but nearer than the flat one
  const [, topY] = applyH(H, 90, 0);
  assert.ok(topY > 60 && topY < 170, `top edge foreshortened (${topY})`);
  // the inverse round-trips for a point in front of the eye
  const inv = invertH(H);
  const [sx, sy] = applyH(H, 20, 30);
  assert.ok(inFront(inv, sx, sy));
  const [bx, by] = applyH(inv, sx, sy);
  assert.ok(Math.abs(bx - 20) < 1e-6 && Math.abs(by - 30) < 1e-6, "round trip on the plane");
  assert.ok(frontFacing(H, 180, 220), "60° still shows its front");
  const back = homography([1, 0, 0, 1, 0, 0], 30, 60, 90, 110, { rotateX: 0, rotateY: 150, translateZ: 0 }, 700, 450, 170);
  assert.ok(!frontFacing(back, 180, 220), "150° shows its back");
});

await test("graphics pass: drawImage records a handle op from an Image view, and nothing before it loads", async () => {
  const { DrawContext } = await import("../runtime/dist/draw.js");
  const { drawImageBitmap, drawImageHandles } = await import("../runtime/dist/draw-image.js");
  const el = { naturalWidth: 40, naturalHeight: 20 };          // stands in for the loaded element
  const pic = { loaded: false, $bitmap: null, naturalWidth: 0, naturalHeight: 0 };
  let d = new DrawContext();
  d.drawImage(pic, 5, 5);
  assert.equal(d.list().ops.length, 0, "an unloaded source records nothing (the read of `loaded` re-records later)");
  Object.assign(pic, { loaded: true, $bitmap: el, naturalWidth: 40, naturalHeight: 20 });
  d = new DrawContext();
  d.drawImage(pic, 5, 5);                                       // 3-arg: natural size
  d.drawImage(pic, 0, 0, 100, 50);                              // 5-arg: scaled
  d.drawImage(pic, 20, 0, 20, 20, 60, 60, 10, 10);              // 9-arg: a crop
  const list = d.list();
  assert.equal(list.ops.length, 3);
  const [a, b, c] = list.ops;
  assert.equal(a.op, "drawImage");
  assert.deepEqual([a.sx, a.sy, a.sw, a.sh, a.dx, a.dy, a.dw, a.dh], [0, 0, 40, 20, 5, 5, 40, 20]);
  assert.deepEqual([b.dx, b.dy, b.dw, b.dh], [0, 0, 100, 50]);
  assert.deepEqual([c.sx, c.sy, c.sw, c.sh, c.dx, c.dy, c.dw, c.dh], [20, 0, 20, 20, 60, 60, 10, 10]);
  assert.equal(a.h, b.h, "one element, one handle");
  assert.deepEqual(drawImageHandles(list), [a.h]);
  assert.equal(drawImageBitmap(a.h), el, "the handle resolves to the element on the recording side");
  assert.deepEqual(list.extents[2], { x: 60, y: 60, w: 10, h: 10 }, "the extent is the destination rect — exact");
  assert.deepEqual(list.bounds, { x: 0, y: 0, w: 100, h: 70 });   // the crop lands at 60..70
  assert.equal(list.exact, true);
  for (const o of list.ops) assert.doesNotThrow(() => structuredClone(o), "plain data — the op crosses a worker boundary");
});

await test("decoration values gate on structural equality (a re-produced equal record stops the cascade)", async () => {
  globalThis.__evals = 0;
  const counted = buildProgram(await compiled(`${TALLY}App [ width = 100,
    box: View [ shadow = { Shadow(0, 1, 2, 0x222222 + (parent.width - parent.width)) },
      dep: View [ height = { hit("__evals"), parent.shadow ? parent.shadow.blur : 0 } ] ] ]`));
  assert.equal(counted.box.dep.height, 2);
  const base = globalThis.__evals;
  counted.width = 200; // re-runs the shadow binding → a FRESH but equal record
  settle();
  assert.equal(globalThis.__evals, base, "the equal record never woke the dependent");
  delete globalThis.__evals;
});

await test("constructors are in scope inside { } bodies; bare `stroke` is still the slot", async () => {
  const app = buildProgram(await compiled(`App [ stroke = Stroke(2, #101010),
    box: View [ width = { this.stroke && "width" in this.stroke ? this.stroke.width * 10 : 0 },
                fill = { Gradient.linear(0xFFFFFF, 0xF0F0F0) } ] ]`));
  assert.equal(app.box.width, 0, "this.stroke is the slot (unset on box)");
  assert.equal(app.box.fill.stops.length, 2, "gradient(…) constructs in TS position");
  assert.equal(app.box.fill.angle, 180);
});

await test("compile(): a builder is reached through its type; the bare attribute name is the slot", async () => {
  // The read narrows first: `stroke` is typed `BoxStroke` — one Stroke on all
  // four sides or four of them — so reaching for `.width` asks which form it
  // has. (`Array.isArray` does not narrow a readonly-tuple arm out of the
  // union; the property test does, which is why the corpus idiom is `in`.)
  const r = await compile(`App [
    box: View [ fill = { Gradient.linear(0xFFFFFF, 0xF0F0F0) },
                width = { stroke && "width" in stroke ? stroke.width : 10 } ] ]`);
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  assert.match(r.source, /Gradient\.linear\(0xFFFFFF/, "the builder, through its type");
  assert.match(r.source, /this\.stroke && "width" in this\.stroke \? this\.stroke\.width : 10/,
    "bare stroke is the slot — in the guard and in the read");
});

await test("stroke: a body that reaches INTO a stroke is told to ask which form it holds", async () => {
  const r = await compile(`App [ box: View [ width = { stroke ? stroke.width : 10 } ] ]`);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /'width' is not a member of a stroke/);
  assert.match(r.errors[0].message, /one Stroke on all four sides OR four of them/);
});

await test("the builders' old lowercase words are free as a program's names: an attribute, a method", () => {
  assert.equal(check(parseProgram(`class X extends View [ gradient: number = 1, blur: number = 2 ] App [ ]`)).length, 0);
  assert.equal(check(parseProgram(`App [ stop() { }, invert() { } ]`)).length, 0);
});

await test("flush pushes decoration pay-per-use; pushers carry post-attach changes", async () => {
  const log = [];
  const plain = buildProgram(await compiled("App [ width=10, height=10, fill=#EAEAEA ]"));
  plain.$attach(mockBackend(log), null);
  assert.ok(log.some(([m, v]) => m === "setFill" && v === 0xeaeaea), "fill crossed the seam");
  assert.ok(!log.some(([m]) => m === "setCornerRadius" || m === "setStroke" || m === "setShadow"),
    "an undecorated box pushes nothing extra");
  plain.cornerRadius = 4;
  assert.deepEqual(log.at(-1), ["setCornerRadius", 4], "the pusher carries a late set");
  const log2 = [];
  const fancy = buildProgram(await compiled("App [ width=10, height=10, cornerRadius=6, stroke=Stroke(1, #E2E2E2), shadow=Shadow(0,1,2,#00000044) ]"));
  fancy.$attach(mockBackend(log2), null);
  assert.ok(log2.some(([m, v]) => m === "setCornerRadius" && v === 6));
  assert.ok(log2.some(([m, v]) => m === "setStroke" && v.width === 1));
  assert.ok(log2.some(([m, v]) => m === "setShadow" && v.blur === 2));
});

// ── cornerRadius: one number, or four corners ────────────────────────────────

await test("cornerRadius = [tl, tr, br, bl]: the list crosses the seam whole, frozen", async () => {
  const log = [];
  const app = buildProgram(await compiled("App [ width=10, height=10, cornerRadius = [8, 8, 0, 0] ]"));
  app.$attach(mockBackend(log), null);
  assert.deepEqual(app.cornerRadius, [8, 8, 0, 0], "the slot holds the four corners");
  assert.ok(Object.isFrozen(app.cornerRadius), "a bare literal is set once");
  assert.ok(log.some(([m, v]) => m === "setCornerRadius" && Array.isArray(v) && v.join() === "8,8,0,0"),
    "the backend receives the four corners, not a number");
  app.cornerRadius = 6;
  assert.deepEqual(log.at(-1), ["setCornerRadius", 6], "and the number form still pushes as before");
});

await test("cornerRadius: the checker refuses a list that is not four numbers", () => {
  const e2 = check(parse("App [ width=10, height=10, cornerRadius = [8, 8] ]")).map((e) => e.message);
  assert.equal(e2.length, 1);
  assert.match(e2[0], /four numbers — \[topLeft, topRight, bottomRight, bottomLeft\]/);
  const eStr = check(parse('App [ width=10, height=10, cornerRadius = [8, "a", 0, 0] ]')).map((e) => e.message);
  assert.equal(eStr.length, 1, "a non-number corner is refused");
  assert.equal(check(parse("App [ width=10, height=10, cornerRadius = [0, 8, 0, 8] ]")).length, 0, "four numbers pass");
  assert.equal(check(parse("App [ width=10, height=10, cornerRadius = 8 ]")).length, 0, "the number form is unchanged");
});

await test("Radius is a declarable type; a { } body may produce either form; a Spring still animates the slot", async () => {
  const r = await compile(`class Tab extends View [ r: Radius = [8, 8, 0, 0], cornerRadius = { r } ]
App [ width=100, height=100, on: boolean = false,
    t: Tab [ width=40, height=20 ],
    b: View [ width=40, height=20, cornerRadius = 2,
        Spring [ attribute = cornerRadius, to = { on ? 4 : 2 } ] ] ]`);
  assert.deepEqual(r.errors ?? [], [], "declares, typechecks, and animates");
  const app = buildProgram(await compiled(`class Tab extends View [ r: Radius = [8, 8, 0, 0], cornerRadius = { this.r } ]
App [ width=100, height=100, t: Tab [ width=40, height=20 ] ]`));
  assert.deepEqual([...app.t.cornerRadius], [8, 8, 0, 0], "the declared list reaches the painted slot");
});

await test("radiusFit: overlapping corners shrink together (CSS's rule); a pill is unchanged", async () => {
  const { radiusFit } = await import("../runtime/dist/value.js");
  assert.deepEqual(radiusFit(20, 20, 10), [5, 5, 5, 5], "a uniform radius past half the box lands at half — a pill");
  assert.deepEqual(radiusFit([40, 0, 0, 0], 20, 20), [20, 0, 0, 0], "one corner may take a whole edge");
  assert.deepEqual(radiusFit([30, 10, 0, 0], 20, 20), [15, 5, 0, 0], "adjacent corners scale by ONE factor (30+10 over 20)");
  assert.deepEqual(radiusFit([4, 4, 4, 4], 100, 50), [4, 4, 4, 4], "nothing overlaps, nothing moves");
});

// ── Styling: the external channel (stylesheets), bundles, binding defaults ──

await test("check: a class-keyed entry has no home", () => {
  const errs = (src) => check(parseProgram(src)).map((e) => e.message);
  // A class-keyed entry belongs to no declaration.
  assert.match(errs(`App [ Button: [ fill = navy ] ]`)[0],
    /'Button: \[ … \]' is a class-keyed entry — no declaration admits one/);
});

await test("font: a Font in a family slot names its family — a system font's, a web font's own registered name, a list in order", async () => {
  const { familyCss } = await import("../runtime/dist/font-value.js");
  const r = await compile(`App [ fontFamily = { [this.body, "sans-serif"] },
    body: Font [ family = "Helvetica, Arial" ],
    title: Font [ FontFace [ source = "https://example.com/arimo-700.woff2", weight = bold ] ],
    t: Text [ text = "hi", fontFamily = { this.parent.title } ],
    under: View [ ff: object = { @fontFamily } ] ]`, {});
  assert.deepEqual(r.errors, []);
  const app = settleHeadless(r.program);   // (shown: its fonts start, as a page's do)
  // fontFamily on the App is a PROVISION: the provided value is the list itself;
  // what it names resolves through the fonts it holds.
  assert.equal(familyCss(app.under.ff), "Helvetica, Arial, sans-serif", "a system font names its family; a list joins in order");
  assert.equal(app.t.fontFamily, app.title, "the slot holds the Font object");
  assert.match(familyCss(app.t.fontFamily), /^declare-font-\d+-1$/, "a web font names its own registered family, never an author string");
  assert.equal(app.body.loaded, true, "a system font is loaded from the start");
  // The literal forms stay: a family string, or a list of them.
  const familyOf = async (lit) => buildProgram(await compiled(`App [ fontFamily = ${lit}, under: View [ ff: object = { @fontFamily } ] ]`)).under.ff;
  assert.equal(await familyOf(`"Tahoma, sans-serif"`), "Tahoma, sans-serif");
  assert.equal(await familyOf(`["Helvetica Neue", "sans-serif"]`), "Helvetica Neue, sans-serif");
});

await test("`x: number = { @x ?? 2 }`: with nothing above, `??` answers; with a value above, that value", async () => {
  const app = buildProgram(await compiled(`class Row [ density: number = { @density ?? 2 }, on: boolean = { @on ?? true }, tone: string = { @tone ?? "plain" } ]
    App [ bare: Row [ ], box: View [ density: number = 5, on: boolean = false, inner: Row [ ] ] ]`));
  assert.deepEqual([app.bare.density, app.bare.on, app.bare.tone], [2, true, "plain"], "a number's 0 and a boolean's false are not a default");
  assert.deepEqual([app.box.inner.density, app.box.inner.on], [5, false]);
});

await test("a control's face: the theme's system face over the theme's own body face, and a face a container sets over both", async () => {
  const app = buildProgram(await compiled(`App [ theme = { mine }, mine: SanFrancisco [ typeFamily = "Body", typeSystemFamily = "System" ],
    a: Button [ label = "A" ], box: View [ fontFamily = "Mine", b: Button [ label = "B" ] ], t: Text [ text = "t" ] ]`));
  const face = (v) => String(v.providedTextStyle({}).fontFamily);
  assert.equal(face(app.a), "System");
  assert.equal(face(app.box.b), "Mine");
});

await test("a theme's text face: one per role, shared by its texts; a region's adjusted theme has its own; a change reaches every text, and a color changes no measure", async () => {
  const app = buildProgram(await compiled(`App [ night: boolean = false, big: number = 14, theme = { mine },
    mine: SanFrancisco [ typeBodySize = { app.big }, typeHeadingSize = 20, colorText = { app.night ? 0xFFFFFF : 0x111111 } ],
    a: Text [ text = "a" ], b: Text [ text = "b" ], h: Text [ textRole = heading, text = "h" ],
    box: View [ theme = { @theme.adjusted({ typeBodySize: 30 }) }, c: Text [ text = "c" ] ],
    own: Text [ fontSize = 9, text = "d" ] ]`));
  const sizes = () => [app.a.fontSize, app.b.fontSize, app.h.fontSize, app.box.c.fontSize, app.own.fontSize];
  assert.deepEqual(sizes(), [14, 14, 20, 30, 9]);
  app.big = 18; settle();
  assert.deepEqual(sizes(), [18, 18, 20, 30, 9], "the shared face follows its theme; the region's and the run's own stay");
  app.night = true; settle();
  assert.equal(app.a.textColor, 0xFFFFFF);
  assert.deepEqual(sizes(), [18, 18, 20, 30, 9]);
  // read in the handler that wrote it, before anything settles
  app.big = 22;
  assert.equal(app.b.fontSize, 22, "a read after a write sees it");
});

await test("systemText = true: text below takes the theme's system face, unless a container gives one", async () => {
  const app = buildProgram(await compiled(`App [ theme = { mine }, mine: SanFrancisco [ typeFamily = "Body", typeSystemFamily = "System" ],
    bar: View [ systemText = true, t: Text [ text = "t" ], f: View [ fontFamily = "Mine", u: Text [ text = "u" ] ] ], p: Text [ text = "p" ] ]`));
  assert.deepEqual([app.bar.t.fontFamily, app.bar.f.u.fontFamily, app.p.fontFamily].map(String), ["System", "Mine", "Body"]);
});

await test("font: a FontFace's literals — a url()/local() list, weight numbers and range(lo, hi) — become the CSS a face registers with", async () => {
  const { faceSourceCss, faceWeightDescriptor } = await import("../runtime/dist/face-literal.js");
  const app = buildProgram(await compiled(`App [ f: Font [
    a: FontFace [ source = [local("Work Sans Bold"), "ws.woff2"], weight = bold ],
    b: FontFace [ source = url("b.woff2"), weight = 350, italic = true ],
    c: FontFace [ source = "vari.woff2", weight = range(100, 900) ] ] ]`));
  const same = (u) => u;
  assert.equal(faceSourceCss(app.f.a.source, same), `local("Work Sans Bold"), url("ws.woff2")`, "local() names an installed face; a list tries each");
  assert.equal(faceSourceCss(app.f.b.source, same), `url("b.woff2")`);
  assert.equal(faceSourceCss("fonts/x.woff2", (u) => "/app/" + u), `url("/app/fonts/x.woff2")`, "a relative file resolves beside the program");
  assert.deepEqual([app.f.a.weight, app.f.b.weight, app.f.c.weight].map(faceWeightDescriptor), ["700", "350", "100 900"]);
  assert.equal(app.f.b.italic, true);
});

await test("numeric font weights: fontWeight = 350 beside the keywords; a FontFace takes a number or range(lo, hi)", async () => {
  const { cssWeight } = await import("../runtime/dist/measure.js");
  const app = buildProgram(await compiled(`App [ fontWeight = 350,
    a: Text [ text = "a" ],
    b: Text [ fontWeight = bold, text = "b" ],
    c: Text [ fontWeight = { 400 + 250 }, text = "c" ] ]`));
  assert.equal(app.a.fontWeight, 350, "the number is the value, provided to the run");
  assert.equal(cssWeight(app.a.fontWeight), "350");
  assert.equal(cssWeight(app.b.fontWeight), "700");
  assert.equal(cssWeight(app.c.fontWeight), "650", "a bound number rides the same slot");
  for (const [src, re] of [
    ["Text [ fontWeight = 1200 ]", /a FontWeight \(one of .*, or a number 1–1000\)/],
    ["App [ f: Font [ FontFace [ source = \"f.woff2\", weight = 1200 ] ] ]", /a numeric weight is a whole number 1–1000/],
    ["App [ f: Font [ FontFace [ source = \"f.woff2\", weight = range(900, 100) ] ] ]", /lo < hi/],
    ["App [ f: Font [ FontFace [ source = \"f.woff2\", weight = \"bold\" ] ] ]", /a FontFace weight is a token/],
  ]) await assert.rejects(async () => build(src), re, src);
});

await test("font: a font's shape is checked — FontFace placement and children, family vs faces, sources", () => {
  const errs = (src) => check(parseProgram(src)).map((e) => e.message);
  assert.match(errs(`App [ f: Font [ FontFace [ source = "x.woff2", weight = heavy ] ] ]`)[0], /'heavy' is not a weight — a token .*, a number 1–1000, or range/);
  assert.match(errs(`App [ f: Font [ FontFace [ weight = bold ] ] ]`)[0], /a FontFace needs a source/);
  assert.match(errs(`App [ f: Font [ Text [ text = "x" ] ] ]`)[0], /a Font holds FontFace children only — not 'Text'/);
  assert.match(errs(`App [ FontFace [ source = "x.woff2" ] ]`)[0], /a FontFace belongs inside a Font/);
  assert.match(errs(`App [ f: Font [ family = "X", FontFace [ source = "x.woff2" ] ] ]`)[0], /'family' names a system font/);
  assert.match(errs(`App [ f: Font [ FontFace [ source = 12 ] ] ]`)[0], /a face source is a URL string/);
});

await test("font: a font NAME in a bare family slot or list names the object form, at the item", () => {
  const errs = check(parseProgram(`App [ fontFamily = ["Helvetica", Ghost, "sans-serif"] ]`)).map((e) => e.message);
  assert.match(errs[0], /'Ghost' is not a family — a font is an object in the tree: declare 'ghost: Font \[ … \]'.* fontFamily = \{ app\.ghost \}/);
  assert.match(check(parseProgram(`App [ fontFamily = Nope ]`)).map((e) => e.message)[0], /'Nope' is not a family/);
});

await test("a node inside data is a leaf — never walked or proxied, so a record's id keeps its identity", async () => {
  // A Segmented whose choice ids were Fonts overflowed the stack at boot (the data
  // layer walked the node's parent pointers); proxying one broke `id === value`.
  const app = buildProgram(await compiled(`App [ a: Font [ family = "A" ], d: Dataset { { "items": [] } },
    t: Text [ text = { this.parent.d.value?.items?.[0]?.id === this.parent.a ? "same" : "different" } ] ]`));
  app.d.set(["items"], [{ id: app.a, label: "A" }]);
  settle();
  assert.equal(app.t.text, "same", "read through a tracked constraint, the id is the Font itself");
});

await test("letterSpacing: a provided text value (px tracking), coerced as a number", async () => {
  const app = buildProgram(await compiled(`App [ letterSpacing = 2, t: Text [ text = "hi" ], under: View [ ls: number = { @letterSpacing } ] ]`));
  assert.equal(app.under.ls, 2, "provided on the container");
  assert.equal(app.t.letterSpacing, 2, "the Text leaf reads the provided value");
  assert.equal((buildProgram(await compiled(`App [ t: Text [ text = "hi" ] ]`))).t.letterSpacing, 0, "default 0 = natural advances");
  // The number type is enforced where letterSpacing is a declared slot (Text).
  assert.match(check(parseProgram(`App [ t: Text [ letterSpacing = "wide" ] ]`)).map((e) => e.message)[0], /letterSpacing/);
});

await test("binding defaults: a declared attribute may default to { @theme.token } — live, per instance", async () => {
  // The theme is a PROVIDED value: the App provides an instance, a widget reads a token of it. The
  // default binding follows the token.
  const app = buildProgram(await compiled(`class Knob extends View [
    labelColor: Color = { @theme.knobText },
  ]
class Brand extends SanFrancisco [ knobText: Color = #EEEEEE ]
App [ theme = { th }, th: Brand [ ],
    a: Knob [ ],
    b: Knob [ labelColor = #123456 ] ]`));
  assert.equal(app.a.labelColor, 0xeeeeee, "the default binding reads the provided theme");
  assert.equal(app.b.labelColor, 0x123456, "an instance set displaces the default entirely");
  app.th.knobText = 0x111111;   // change the token
  settle();
  assert.equal(app.a.labelColor, 0x111111, "the default is live — a token change re-reads it");
  assert.equal(app.b.labelColor, 0x123456);
  // A direct write is an ordinary author set (the default never owned the slot).
  app.a.labelColor = 0xabcdef;
  assert.equal(app.a.labelColor, 0xabcdef);
});

// ── Animation v1: the motion substrate — ease curves + the shared clock ─────
// (docs/system-design/animation.md §1–§4; the author-invisible kernel-tier services
// of §3's magic ledger, unit-testable with an injected scheduler — no browser.)

// Motion values for the animator tests (the schema default + a few named).
const LINEAR = motionToken("linear");
const EASEBOTH = motionToken("easeBoth");
const EASEIN = motionToken("easeIn");

/** A hand-cranked FrameScheduler: `frame(now)` fires exactly the frame the
 *  clock currently has pending (rAF is one-shot — the clock re-requests if it
 *  wants another), so a test drives time deterministically. */
function fakeScheduler() {
  let cb = null; // the pending frame callback, or null when nothing is scheduled
  let handle = 0;
  let last = 0;
  return {
    now: () => last,
    request(fn) { cb = fn; return ++handle; },
    cancel() { cb = null; },
    /** Fire the scheduled frame with `now`; the callback may re-request. */
    frame(now) {
      const fn = cb;
      cb = null; // consumed (one-shot), like a real rAF handle
      if (fn) { last = now; fn(now); }
    },
    /** Advance `now` with NO frame — wall time passing while the clock is
     *  idle (a paused animator produces zero frames; resume re-anchors here). */
    advance(now) { last = now; },
    get scheduled() { return cb !== null; },
  };
}

await test("sample: every named curve lands exactly on its endpoints, clamped past them", () => {
  for (const name of MOTION_TOKENS) {
    const m = motionToken(name);
    assert.equal(sample(m, 0, 100), 0, `${name} at 0`);
    assert.equal(sample(m, 1, 100), 1, `${name} at 1`);
    assert.equal(sample(m, -0.5, 100), 0, `${name} clamps below 0`);
    assert.equal(sample(m, 1.5, 100), 1, `${name} clamps above 1`);
  }
});

await test("sample: monotone families are monotone and shaped as named", () => {
  const monotone = ["linear", "ease", "easeIn", "easeOut", "easeBoth",
    "sineBoth", "cubicIn", "quartOut", "quintBoth", "expoIn", "circOut", "laszloBoth"];
  for (const name of monotone) {
    const m = motionToken(name);
    let prev = -Infinity;
    for (let i = 0; i <= 20; i++) {
      const v = sample(m, i / 20, 100);
      assert.ok(v >= prev - 1e-9, `${name} is monotone (t=${i / 20})`);
      prev = v;
    }
  }
  assert.equal(sample(LINEAR, 0.5), 0.5);
  assert.equal(sample(EASEBOTH, 0.5), 0.5, "the symmetric curve is half-way at the midpoint");
  assert.ok(sample(EASEIN, 0.5) < 0.5, "easeIn lags at the midpoint");
  assert.ok(sample(motionToken("easeOut"), 0.5) > 0.5, "easeOut leads at the midpoint");
  // steeper families lag further at the midpoint: quad > quart > expo
  assert.ok(sample(motionToken("quartIn"), 0.5) < sample(motionToken("quadIn"), 0.5), "quart steeper than quad");
  assert.ok(sample(motionToken("expoIn"), 0.5) < sample(motionToken("quartIn"), 0.5), "expo steepest");
});

await test("sample: cubicBezier / steps / back / laszlo", () => {
  // the CSS default `ease` bézier is front-loaded (leads at the midpoint)
  assert.ok(sample(motionToken("ease"), 0.5) > 0.6, "CSS ease leads at the midpoint");
  // steps: a 4-step staircase (jumpEnd)
  const st = { k: "steps", n: 4, jump: "end" };
  assert.equal(sample(st, 0.1), 0, "steps floors to 0 in the first quarter");
  assert.equal(sample(st, 0.3), 0.25, "…0.25 in the second");
  assert.equal(sample(st, 0.6), 0.5, "…0.5 in the third");
  // back overshoots BOTH ends
  assert.ok(sample(motionToken("backOut"), 0.7) > 1, "backOut overshoots past 1");
  assert.ok(sample(motionToken("backIn"), 0.2) < 0, "backIn anticipates below 0");
  // laszlo reproduces OpenLaszlo's SCALE-DEPENDENT easeboth (vs the ported
  // reference: at t=0.25, a 2000px travel eases to ~1.1%, a 25px travel ~8.2%)
  const lz = motionToken("laszloBoth");
  assert.ok(Math.abs(sample(lz, 0.25, 2000) - 0.011) < 0.004, "laszlo big-travel ≈ 1.1%");
  assert.ok(Math.abs(sample(lz, 0.25, 25) - 0.082) < 0.01, "laszlo small-travel ≈ 8.2%");
  assert.ok(Math.abs(sample(lz, 0.5, 2000) - 0.5) < 1e-6, "laszlo symmetric at the midpoint");
  assert.equal(sample(lz, 0.25, 0), 0.25, "laszlo with zero travel degrades to linear (no 0/0)");
});

await test("buildProgram(): easing accepts family tokens and the four constructors", async () => {
  const app = buildProgram(await compiled(`App [ width=1, height=1, View [
    a: Animator [ attribute=x, to=1, easing=quartOut ],
    b: Animator [ attribute=x, to=1, easing=Easing.cubicBezier(0.42, 0, 0.58, 1) ],
    c: Animator [ attribute=x, to=1, easing=laszloBoth ],
    d: Animator [ attribute=x, to=1, easing=Easing.steps(4, jumpStart) ],
    e: Animator [ attribute=x, to=1, easing=Easing.back(2) ] ] ]`));
  const v = app.children[0];
  assert.deepEqual(v.a.easing, { k: "poly", fam: "quart", dir: "out" }, "family token");
  assert.equal(v.b.easing.k, "bezier", "cubicBezier constructor");
  assert.deepEqual(v.c.easing, { k: "laszlo", beginPole: 0.25, endPole: 0.25 }, "laszlo alias = OL easeboth");
  assert.deepEqual(v.d.easing, { k: "steps", n: 4, jump: "start" }, "steps with jumpStart");
  assert.deepEqual(v.e.easing, { k: "back", dir: "both", overshoot: 2 }, "back with overshoot");
});

await test("check(): a bogus easing token / out-of-range bézier is rejected, naming Easing", () => {
  const e1 = check(parseProgram(`App [ width=1, height=1, View [ Animator [ attribute=x, easing=swoosh ] ] ]`));
  assert.ok(e1.some((e) => /Easing/.test(e.message)), `unknown token names Easing: ${e1.map((e) => e.message).join(" | ")}`);
  const e2 = check(parseProgram(`App [ width=1, height=1, View [ Animator [ attribute=x, easing=Easing.cubicBezier(2, 0, 0.5, 1) ] ] ]`));
  assert.ok(e2.some((e) => /Easing|\[0, 1\]/.test(e.message)), `bézier x out of range: ${e2.map((e) => e.message).join(" | ")}`);
});

await test("Clock: idle until a ticker is added, live while one runs (idle-zero)", () => {
  const sched = fakeScheduler();
  const clock = new Clock(sched);
  assert.equal(clock.running, false, "no ticker → no frame loop");
  let ticks = 0;
  clock.add({ $tick: () => (ticks++, true) });
  assert.equal(clock.running, true, "adding the first ticker starts the loop");
  sched.frame(16);
  assert.equal(ticks, 1, "the frame ticked the registrant");
  assert.equal(clock.running, true, "a still-running ticker keeps the loop live");
});

await test("Clock: one frame hands every ticker the SAME now (synched motion)", () => {
  const sched = fakeScheduler();
  const clock = new Clock(sched);
  const seen = [];
  clock.add({ $tick: (now) => (seen.push(["a", now]), true) });
  clock.add({ $tick: (now) => (seen.push(["b", now]), true) });
  sched.frame(1234);
  assert.deepEqual(seen, [["a", 1234], ["b", 1234]], "both synched to one time value");
});

await test("Clock: a finishing ticker is dropped; remove() and the last finish both go idle", () => {
  const sched = fakeScheduler();
  const clock = new Clock(sched);
  let done = false;
  const a = { $tick: () => !done }; // finishes when `done` flips
  const b = { $tick: () => true };
  clock.add(a);
  clock.add(b);
  sched.frame(1);
  assert.equal(clock.running, true, "both still running");
  done = true;
  sched.frame(2);
  assert.equal(clock.running, true, "a dropped, but b keeps the loop live");
  clock.remove(b);
  assert.equal(clock.running, false, "removing the last live ticker goes idle (idle-zero)");
});

await test("Clock: a ticker added DURING a frame runs the next frame, not the current", () => {
  const sched = fakeScheduler();
  const clock = new Clock(sched);
  const order = [];
  const late = { $tick: () => (order.push("late"), true) };
  let added = false;
  clock.add({ $tick: () => {
    order.push("early");
    if (!added) { added = true; clock.add(late); }
    return true;
  } });
  sched.frame(1);
  assert.deepEqual(order, ["early"], "the newcomer does not tick in the frame it was added");
  sched.frame(2);
  assert.deepEqual(order, ["early", "early", "late"], "it joins from the next frame");
});

// ── Animation v1: the Animator motion core (start/stop/tick, driven through
// the fake clock via setClock — the displace/resume and repeat/pause rules of
// animation.md §1–§2, unit-testable with no browser). ───────────────────────

await test("Animator: start() drives a plain target slot to `to`, then goes idle", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view: view, anim: anim } = await withAnimator(25);
  anim.attribute = "height";
  anim.to = 225;
  anim.duration = 100;
  anim.easing = LINEAR;
  anim.start();
  assert.equal(sched.scheduled, true, "starting registers a live frame loop");
  // The baseline is seeded at start() (the issue-#17 arming fix): elapsed time
  // counts from the START, not from the first frame — a frame at the start's
  // own timestamp anchors at `from`, and a late first frame has moved.
  sched.frame(0);
  assert.equal(view.height, 25, "a frame at the start instant anchors at `from` (t = 0)");
  sched.frame(50); // +50ms → t = 0.5 → linear → 125
  assert.equal(view.height, 125, "half-way through, linearly");
  sched.frame(100); // +100ms → t = 1 → exact landing
  assert.equal(view.height, 225, "lands exactly on `to`");
  assert.equal(sched.scheduled, false, "the last animator finishing goes idle (idle-zero)");
});

await test("Animator: a scheduler handover rebases in-flight anchors (issue #17)", async () => {
  // Two schedulers with unrelated origins — rAF's performance.now() vs the
  // driven clock's own counter. A swap mid-flight must not let the anchor
  // from one timeline be measured against the other: before the rebase fix,
  // the first driven steps integrated a NEGATIVE dt (clamped to 0), which
  // read as "the animation never ran".
  const real = fakeScheduler();
  setClock(new Clock(real));
  const { view: view, anim: a } = await withAnimator(0);
  a.attribute = "height";
  a.to = 100;
  a.duration = 100;
  a.easing = LINEAR;
  real.frame(500); // establish a late real-time origin
  a.start(); // anchor seeded at real now = 500
  const driven = fakeScheduler(); // its timeline starts at 0 — 500 behind
  sharedClock.setScheduler(driven); // the handover rebases the anchor to 0
  driven.frame(50); // 50ms of driven time
  assert.equal(view.height, 50, "driven time advances the motion from the swap point, not from the skew");
});

await test("Animator: `from` defaults to the slot's current value; an explicit `from` overrides", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view: view, anim: a } = await withAnimator(40);
  a.attribute = "height";
  a.to = 140;
  a.from = 100; // explicit — start here regardless of the slot's 40
  a.duration = 100;
  a.easing = LINEAR;
  a.start();
  sched.frame(0);
  assert.equal(view.height, 100, "an explicit `from` wins over the current value");
  sched.frame(50);
  assert.equal(view.height, 120);
});

await test("Animator: relative — `to` is a delta from `from`", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view: view, anim: a } = await withAnimator(25);
  a.attribute = "height";
  a.relative = true;
  a.to = 10; // +10 from the sampled from (25) → 35
  a.duration = 100;
  a.easing = LINEAR;
  a.start();
  sched.frame(0);
  assert.equal(view.height, 25);
  sched.frame(100);
  assert.equal(view.height, 35, "landed at from + to");
});

await test("Animator: start() while running is a no-op (LZX doStart guard)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view: view, anim: a } = await withAnimator(0);
  a.attribute = "height";
  a.to = 100;
  a.duration = 100;
  a.easing = LINEAR;
  a.start();
  sched.frame(0);
  sched.frame(50); // → 50
  a.to = 999; // sampled-once: re-starting is refused, and `to` cannot retarget live
  a.start(); // no-op while running
  sched.frame(75); // → 75, NOT reset to 0 and NOT retargeted toward 999
  assert.equal(view.height, 75, "the running animator kept its samples and its clock");
});

await test("Animator: stop() halts in place — no snap to either end", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view: view, anim: a } = await withAnimator(0);
  a.attribute = "height";
  a.to = 100;
  a.duration = 100;
  a.easing = LINEAR;
  a.start();
  sched.frame(0);
  sched.frame(50); // → 50
  a.stop();
  assert.equal(view.height, 50, "stopped at the current value, no snap");
  assert.equal(sched.scheduled, false, "stop() takes it off the clock (idle)");
});

await test("Animator: paused freezes in place; unpausing resumes where it left off", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view: view, anim: a } = await withAnimator(0);
  a.attribute = "height";
  a.to = 100;
  a.duration = 100;
  a.easing = LINEAR;
  a.start();
  sched.frame(0);
  sched.frame(50); // → 50
  a.paused = true;
  assert.equal(sched.scheduled, false, "paused → off the clock entirely (frozen counts as idle)");
  sched.advance(70); // 20ms of wall time pass while paused — zero frames, and it must not count
  assert.equal(view.height, 50, "frozen in place while paused");
  a.paused = false; // resume re-anchors at now (70)
  sched.frame(80); // +10ms of live time → t = 0.6
  assert.equal(view.height, 60, "resumes from where it froze");
});

await test("Animator: repeat replays from→to the given number of times, then lands exactly", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view: view, anim: a } = await withAnimator(0);
  a.attribute = "height";
  a.from = 0;
  a.to = 100;
  a.duration = 100;
  a.repeat = 2;
  a.easing = LINEAR;
  a.start();
  sched.frame(0); // cycle 1, t = 0 → 0
  sched.frame(50); // cycle 1, t = 0.5 → 50
  sched.frame(100); // cycle 1 done → wraps into cycle 2 at t = 0 → 0
  assert.equal(view.height, 0, "the second cycle restarts at from");
  assert.equal(sched.scheduled, true, "still running (one repeat left)");
  sched.frame(150); // cycle 2, t = 0.5 → 50
  assert.equal(view.height, 50);
  sched.frame(200); // cycle 2 done (last) → exact landing
  assert.equal(view.height, 100, "the final cycle lands exactly on `to`");
  assert.equal(sched.scheduled, false, "then idle");
});

await test("Animator: autoStart honors `started` — default false stays put, true starts", async () => {
  // (auto-start is the animator's arrival in a running program: built with `started` at its default,
  // then with `started = true`)
  const s1 = fakeScheduler();
  setClock(new Clock(s1));
  buildProgram(await compiled(`App [ width=100, height=100, View [ height = 0, Animator [ attribute = height, to = 100 ] ] ]`));
  settle();
  assert.equal(s1.scheduled, false, "started defaults to false → does not auto-start (opt-in)");
  const s2 = fakeScheduler();
  setClock(new Clock(s2));
  buildProgram(await compiled(`App [ width=100, height=100, View [ height = 0, Animator [ attribute = height, to = 100, started = true ] ] ]`));
  settle();
  assert.equal(s2.scheduled, true, "started = true → auto-starts");
});

await test("Animator: displaces a constraint owner, then resumes it re-evaluated on completion", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled("App [ width=100, height=100, View [ y=10, x={ parent.width - 40 }, anim: Animator [ attribute = x, started = false ] ] ]"));
  settle();
  const v = app.children[0];
  assert.equal(v.x, 60, "the constraint drives x initially");
  const anim = v.anim;
  anim.from = 60;
  anim.to = 0;
  anim.duration = 100;
  anim.easing = LINEAR;
  anim.start();
  sched.frame(0);
  assert.equal(v.x, 60);
  sched.frame(50); // → 30
  assert.equal(v.x, 30, "the animator drives x while the constraint is displaced");
  app.width = 140; // the displaced constraint would compute 100 — but it is suspended
  settle();
  assert.equal(v.x, 30, "a displaced constraint does not fight during the run");
  sched.frame(100); // animator lands 0, then the constraint resumes and re-evaluates
  assert.equal(v.x, 100, "on completion the driver resumes, re-evaluated against current state");
  assert.equal(sched.scheduled, false, "and the clock goes idle");
  app.width = 90; // proof the resumed constraint is live again (not stale, not dead)
  settle();
  assert.equal(v.x, 50, "the resumed constraint wakes on later changes");
});

// ── Animation v1: the pipeline — schema, twin-table, and the ONE compiler
// check (parse → check → instantiate → build, animation.md §1–§3). ───────────

await test("Animator: check() accepts named and anonymous animators (LZX's member shape)", () => {
  assert.deepEqual(check(parseProgram(`App [ width=100, height=100,
    View [ height=25,
      slide: Animator [ attribute=height, to=255, duration=300, easing=easeBoth ],
      Animator [ attribute=x, to=100, started=true, paused=false, relative=false, repeat=3 ] ] ]`)), []);
});

await test("Animator: the ONE check — `attribute` must name a NUMERIC slot on the target", () => {
  assert.deepEqual(check(parseProgram(`App [ width=1, height=1, View [
    Animator [ attribute=x, to=10 ], Animator [ attribute=opacity, to=0.5 ] ] ]`)), [],
    "a length slot and a number slot both animate");

  const typo = check(parseProgram(`App [ width=1, height=1, View [ Animator [ attribute=heigth, to=1 ] ] ]`));
  assert.equal(typo.length, 1);
  assert.match(typo[0].message, /Animator\.attribute = heigth: View has no attribute 'heigth' to animate/);
  assert.equal(typo[0].pos.line, 1);

  const boolean = check(parseProgram(`App [ width=1, height=1, View [ Animator [ attribute=visible, to=1 ] ] ]`));
  assert.equal(boolean.length, 1);
  assert.match(boolean[0].message, /only numeric attributes animate — View\.visible is not a number/);

  const fill = check(parseProgram(`App [ width=1, height=1, View [ Animator [ attribute=fill, to=1 ] ] ]`));
  assert.match(fill[0].message, /only numeric attributes animate — View\.fill is not a number/);
});

await test("Animator: `attribute` is a bare token — a { }, a :path, or a value is refused", () => {
  const cases = [
    [`attribute={ x }, to=1`, /attribute names the attribute to drive as a bare token .*not a \{ … \} expression/],
    [`attribute=:height, to=1`, /attribute names the attribute to drive .*not the datapath :height/],
    [`attribute=5, to=1`, /attribute names the attribute to drive .*not the number 5/],
  ];
  for (const [frag, want] of cases) {
    const errs = check(parseProgram(`App [ width=1, height=1, View [ height=9, Animator [ ${frag} ] ] ]`));
    assert.ok(errs.some((e) => want.test(e.message)), `${frag} → ${errs.map((e) => e.message).join(" | ")}`);
  }
});

await test("Animator: a missing `attribute` is a compile error", () => {
  const errs = check(parseProgram(`App [ width=1, height=1, View [ Animator [ to=100 ] ] ]`));
  assert.equal(errs.length, 1);
  assert.match(errs[0].message, /an Animator needs 'attribute = <name>' — the attribute it drives/);
});

await test("Animator: handlers are allowed (declared events); decls, children, typo'd handlers are not", () => {
  assert.deepEqual(check(parseProgram(`App [ width=1, height=1, View [ height=25,
    Animator [ attribute=height, to=255, onStart() { }, onStop() { }, onRepeat() { } ] ] ]`)), [],
    "onStart/onStop/onRepeat answer the animator's declared events");
  const errs = check(parseProgram(`App [ width=1, height=1, View [
    Animator [ attribute=x, to=1, foo: number = 1, onWiggle() { }, View [ ] ] ] ]`));
  const msgs = errs.map((e) => e.message).join("\n");
  assert.doesNotMatch(msgs, /foo/, "a declaration on an animator is a member like any node's");
  assert.doesNotMatch(msgs, /onWiggle/, "an on… method that answers no event is an ordinary method");
  assert.match(msgs, /an animator drives an attribute — it has no children/);
});

await test("buildProgram(): a named animator is a reachable member with coerced attrs; target = parent", async () => {
  setClock(new Clock(fakeScheduler())); // isolate any auto-start onto a throwaway clock
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    View [ height=25,
      slide: Animator [ attribute=height, to=255, from=25, duration=300, easing=easeBoth, repeat=2, started=false ] ] ]`));
  const v = app.children[0];
  assert.ok(v.slide instanceof Animator, "named animator is reachable as a member");
  assert.equal(v.slide.attribute, "height");
  assert.equal(v.slide.to, 255);
  assert.equal(v.slide.from, 25);
  assert.equal(v.slide.duration, 300);
  assert.deepEqual(v.slide.easing, EASEBOTH);
  assert.equal(v.slide.repeat, 2);
  assert.equal(v.slide.parent, v, "the target defaults to the parent node");
});

await test("buildProgram(): slide.start() from the pipeline drives the parent's slot to `to`", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    View [ height=25,
      slide: Animator [ attribute=height, to=225, duration=100, easing=linear, started=false ] ] ]`));
  const v = app.children[0];
  assert.equal(v.height, 25);
  v.slide.start();
  sched.frame(0);
  assert.equal(v.height, 25, "anchors at from (the current 25)");
  sched.frame(50);
  assert.equal(v.height, 125);
  sched.frame(100);
  assert.equal(v.height, 225, "lands on to");
  assert.equal(sched.scheduled, false, "idle after completion");
});

await test("buildProgram(): started=true auto-starts the animator at init (opt-in)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    View [ Animator [ attribute=x, to=80, duration=100, easing=linear, started=true ] ] ]`));
  assert.equal(sched.scheduled, true, "started=true → auto-started during build's init");
  const v = app.children[0];
  sched.frame(0);
  assert.equal(v.x, 0, "anchors at from (default x = 0)");
  sched.frame(50);
  assert.equal(v.x, 40);
  sched.frame(100);
  assert.equal(v.x, 80);
  assert.equal(sched.scheduled, false, "idle after completion");
});

// THE TWO FACTS OF MOTION (2026-09-12 ruling): `running` — a journey in flight;
// `arrived` — it reached its destination on its own. One meaning on Animator
// and Spring alike; `started` is the request. `atRest` (arrived under the wrong
// name, false at birth) is gone — a spring born on its target used to read
// "not at rest" forever, and every clock gated on it spun (Murmur run 2).
await test("Animator: the two facts of motion — running while in flight, arrived only at natural completion", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ anim: Animator [ attribute=x, to=100, duration=100, easing=linear ] ] ]`));
  const a = app.v.anim;
  assert.equal(a.running, false, "false at birth"); assert.equal(a.arrived, false, "not arrived at birth");
  a.start(); settle();
  assert.equal(a.running, true, "running from start()"); assert.equal(a.arrived, false);
  sched.frame(0); sched.frame(50); settle();
  assert.equal(a.running, true, "still in flight at t=50");
  sched.frame(100); settle();
  assert.equal(a.running, false, "landed: not running"); assert.equal(a.arrived, true, "landed: arrived");
  a.start(); settle();
  assert.equal(a.arrived, false, "a new start clears arrived"); assert.equal(a.running, true);
  sched.frame(130); settle();
  a.stop(); settle();
  assert.equal(a.running, false, "stopped mid-flight: not running"); assert.equal(a.arrived, false, "…and not arrived");
});

await test("Spring: born on its target it is neither running nor arrived; travels, lands, and a stop() in flight is neither", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ target: number = 0, s: Spring [ attribute=x, to = { parent.target }, duration = 363, bounce = 0.13 ] ] ]`));
  const v = app.v, s = v.s;
  assert.equal(s.running, false, "born on target: not running"); assert.equal(s.arrived, false, "born on target: not arrived (never travelled)");
  v.target = 100; settle();
  assert.equal(s.running, true, "a moved target starts a journey");
  let t = 0; while (s.running && t < 5000) { t += 16; sched.frame(t); settle(); }
  assert.equal(s.running, false, "landed within " + t + " ms"); assert.equal(s.arrived, true, "landed: arrived"); assert.equal(v.x, 100);
  v.target = 200; settle();
  assert.equal(s.running, true); assert.equal(s.arrived, false, "a new journey clears arrived");
  sched.frame(t + 16); settle(); s.stop(); settle();
  assert.equal(s.running, false, "stopped in flight"); assert.equal(s.arrived, false, "…not arrived");
  assert.ok(v.x > 100 && v.x < 200, "pinned where it stopped: " + v.x);
});

await test("Animator: `started` is REACTIVE — a constraint flipping it starts and stops the run (issue #19)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ open: boolean = false,
      anim: Animator [ attribute=x, to=100, duration=100, easing=linear, started = { parent.open } ] ] ]`));
  const v = app.v;
  assert.equal(v.anim.started, false, "the binding's boot value");
  assert.equal(sched.scheduled, false, "false at init → nothing running (opt-in auto-start)");
  v.open = true;
  settle();
  assert.equal(v.anim.started, true, "the constraint re-evaluated");
  assert.equal(v.anim.running, true, "…and the change STARTED the run — not just the slot's value");
  sched.frame(0);
  sched.frame(40);
  assert.equal(v.x, 40, "driving the target slot like any other start()");
  // Flipping the same fact back stops it, in place — one declaration, both edges.
  v.open = false;
  settle();
  assert.equal(v.anim.running, false, "false → stop()");
  assert.equal(v.x, 40, "halted in place — no snap to either end");
  assert.equal(sched.scheduled, false, "the clock goes idle (idle-zero)");
  // And it re-triggers: the fact becoming true again is a fresh run.
  v.open = true;
  settle();
  assert.equal(v.anim.running, true, "true again → a new run");
  sched.frame(60);
  sched.frame(200);
  assert.equal(v.x, 100, "which lands on `to`");
});

await test("Animator: `paused` is clock MEMBERSHIP — a paused animator holds zero frames (idle-zero)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ anim: Animator [ attribute=x, to=100, duration=100, easing=linear, started=true ] ] ]`));
  const v = app.v;
  sched.frame(0);
  sched.frame(40);
  assert.equal(v.x, 40);
  v.anim.paused = true;
  settle();
  assert.equal(sched.scheduled, false, "paused → OFF the clock — no frame loop, no CPU");
  assert.equal(v.anim.running, true, "still running (armed), just frozen");
  sched.advance(5000); // five seconds of wall time, ZERO frames (the whole point)
  v.anim.paused = false;
  settle();
  assert.equal(sched.scheduled, true, "resume re-enrolls");
  sched.frame(5010); // the resume re-anchored at now: 10ms of progress, not 4970
  assert.equal(v.x, 50, "resume continues from the freeze — the pause was not elapsed time");
  sched.frame(5060);
  assert.equal(v.x, 100, "lands exactly");
  assert.equal(sched.scheduled, false, "then idle");
  // A resume push after stop() must not re-enroll a dead animator.
  v.anim.paused = true; settle();
  v.anim.paused = false; settle();
  assert.equal(sched.scheduled, false, "paused writes on a finished animator stay inert");
});

await test("AnimatorGroup: group `paused` idles the clock; members re-anchor on resume", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ g: AnimatorGroup [ process=simultaneous, duration=100, easing=linear, started=true,
      Animator [ attribute=x, to=100 ],
      Animator [ attribute=y, to=200 ] ] ] ]`));
  const v = app.v;
  sched.frame(0);
  sched.frame(30);
  assert.equal(v.x, 30);
  v.g.paused = true;
  settle();
  assert.equal(sched.scheduled, false, "paused group → clock idle");
  sched.advance(9000); // frameless wall time while paused
  v.g.paused = false;
  settle();
  sched.frame(9020); // 20ms after resume — both members re-anchored, no jump
  assert.equal(v.x, 50, "member x resumed from the freeze");
  assert.equal(v.y, 100, "member y too (the group cascaded the re-anchor)");
  sched.frame(9070);
  assert.equal(v.x, 100);
  assert.equal(v.y, 200);
  assert.equal(sched.scheduled, false, "idle after completion");
});

await test("Animator: start() under `paused = true` arms without enrolling (zero frames until resume)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ anim: Animator [ attribute=x, to=100, duration=100, easing=linear, paused=true ] ] ]`));
  const v = app.v;
  v.anim.start();
  assert.equal(v.anim.running, true, "armed");
  assert.equal(sched.scheduled, false, "…but frozen at from — no clock, no frames");
  v.anim.paused = false;
  settle();
  assert.equal(sched.scheduled, true, "resume enrolls");
  sched.frame(100);
  sched.frame(200);
  assert.equal(v.x, 100, "then runs to completion");
});

await test("AnimatorGroup: a reactive `started` drives the whole group (issue #19)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ open: boolean = false,
      grp: AnimatorGroup [ process=simultaneous, duration=100, easing=linear, started = { parent.open },
        Animator [ attribute=x, to=10, started=true ],
        Animator [ attribute=y, to=20 ] ] ] ]`));
  const v = app.v;
  assert.equal(sched.scheduled, false, "the group is the driver — a member's own started=true does not pre-fire");
  v.open = true;
  settle();
  assert.equal(v.grp.running, true, "the group started on the constraint's change");
  sched.frame(0);
  sched.frame(100);
  assert.equal(v.x, 10, "member x ran under the group");
  assert.equal(v.y, 20, "member y ran under the group");
});

await test("Animator: start() and stop() write `started` — it reads what was last asked for", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ open: boolean = false,
      anim: Animator [ attribute=x, to=100, duration=100, easing=linear ],
      gated: Animator [ attribute=y, to=100, duration=100, easing=linear, started = { parent.open } ] ] ]`));
  const v = app.v;
  v.anim.start();
  assert.equal(v.anim.started, true, "start() asked for a run, and `started` says so");
  sched.frame(0); sched.frame(100);
  assert.equal(v.anim.arrived, true);
  assert.equal(v.anim.started, true, "a run that lands on its own does not withdraw the request");
  v.anim.stop();
  assert.equal(v.anim.started, false, "stop() withdraws it");
  v.gated.start();
  assert.equal(v.gated.started, false, "a { } gate owns `started`: the verb runs it and leaves the gate's value alone");
  assert.equal(v.gated.running, true);
});

await test("AnimatorGroup: `arrived` comes true when a run finishes on its own, and start()/stop() write `started`", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=100, height=100,
    v: View [ grp: AnimatorGroup [ process=simultaneous, duration=100, easing=linear,
        Animator [ attribute=x, to=10 ] ] ] ]`));
  const v = app.v;
  v.grp.start();
  assert.equal(v.grp.started, true);
  sched.frame(0); sched.frame(150);
  assert.equal(v.grp.running, false);
  assert.equal(v.grp.arrived, true, "finished on its own: arrived");
  v.grp.start();
  sched.frame(200);
  v.grp.stop();
  assert.equal(v.grp.arrived, false, "stopped partway: not arrived");
  assert.equal(v.grp.started, false);
});

await test("buildProgram(): the target is the parent — a user-declared numeric slot animates too", async () => {
  const src = `class WeatherTab extends View [
      openHeight: number = 255,
      height = 25,
      slide: Animator [ attribute = height, to = 255, duration = 300, started = false ],
      grow:  Animator [ attribute = openHeight, to = 300, started = false ],
    ]
    App [ width=100, height=100, tab: WeatherTab [ ] ]`;
  assert.deepEqual(check(parseProgram(src)), [], "height (View) and openHeight (user) both animate");
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(src));
  const tab = app.tab;
  assert.ok(tab.slide instanceof Animator && tab.grow instanceof Animator);
  assert.equal(tab.grow.parent, tab, "target = parent (the user class instance)");
  assert.equal(tab.openHeight, 255);
  tab.grow.easing = LINEAR;
  tab.grow.duration = 100; // sampled at start
  tab.grow.start();
  sched.frame(0);
  sched.frame(50);
  assert.equal(tab.openHeight, 277.5, "a user-declared numeric slot animates (255 → 300, half)");
});

// ── Animation v1 (events tail): onStart / onStop / onRepeat (animation.md §1 —
// onStop fires on BOTH stop() and natural completion; the Node dispatch). ────

await test("Animator: onStart at start, onStop at natural completion (fired once each)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  // (the handlers declared, as a program has them)
  globalThis.__alog = [];
  const log = globalThis.__alog;
  const { view: view, anim: a } = await withAnimator(0, `onStart() { note("__alog", "start") }, onStop() { note("__alog", "stop") }`);
  a.attribute = "height";
  a.to = 100;
  a.duration = 100;
  a.easing = LINEAR;
  a.start();
  assert.deepEqual(log, ["start"], "onStart fires at start()");
  sched.frame(0);
  sched.frame(50);
  assert.deepEqual(log, ["start"], "no onStop mid-flight");
  sched.frame(100);
  assert.deepEqual(log, ["start", "stop"], "onStop fires once at natural completion");
});

await test("Animator: onStop fires on imperative stop() too (no finished-vs-stopped split)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  globalThis.__alog = [];
  const log = globalThis.__alog;
  const { view: view, anim: a } = await withAnimator(0, `onStop() { note("__alog", "stop") }`);
  a.attribute = "height";
  a.to = 100;
  a.duration = 100;
  a.start();
  sched.frame(0);
  sched.frame(50);
  a.stop();
  assert.deepEqual(log, ["stop"], "stop() fires onStop");
  a.stop(); // idempotent — no second onStop
  assert.deepEqual(log, ["stop"]);
});

await test("Animator: on* handlers fire through the pipeline (build) with repeat", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  globalThis.__aev = [];
  const app = buildProgram(await compiled(`${TALLY}App [ width=100, height=100, View [
    anim: Animator [ attribute=x, to=100, duration=100, easing=linear, repeat=2, started=false,
      onStart() { note("__aev", "start") },
      onRepeat() { note("__aev", "repeat") },
      onStop() { note("__aev", "stop") } ] ] ]`));
  const anim = app.children[0].anim;
  assert.ok(anim instanceof Animator);
  anim.start();
  assert.deepEqual(globalThis.__aev, ["start"], "onStart at start()");
  sched.frame(0);
  sched.frame(100); // cycle 1 → cycle 2 boundary
  assert.deepEqual(globalThis.__aev, ["start", "repeat"], "onRepeat at the cycle boundary");
  sched.frame(150);
  sched.frame(200); // cycle 2 (final) completes
  assert.deepEqual(globalThis.__aev, ["start", "repeat", "stop"], "onStop at natural completion");
});

await test("Animator: an onStop that start()s again restarts cleanly (re-entrant), then idles", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  // (restarting from within its own onStop — the re-entrant case — declared as a program has it)
  const { view: view, anim: a } = await withAnimator(0,
    `runs: number = 0, onStop() { this.runs = this.runs + 1; if (this.runs == 1) { this.from = 0; this.to = 50; this.start() } }`);
  a.attribute = "height";
  a.to = 100;
  a.duration = 100;
  a.easing = LINEAR;
  a.start();
  sched.frame(0);
  sched.frame(100); // run 1 completes → onStop restarts (run 2), ticker must SURVIVE
  assert.equal(a.runs, 1);
  assert.equal(view.height, 100, "run 1 landed on its to");
  assert.equal(sched.scheduled, true, "restarted — the clock stays live");
  // Run 2's clock starts at the RESTART moment (t=100, inside run 1's last
  // frame) — the start()-seeded baseline of the issue-#17 arming fix — so its
  // elapsed time counts from there, with no anchor frame spent.
  sched.frame(150); // 50ms into run 2 → half-way (no double-ticking would put it further)
  assert.equal(view.height, 25);
  sched.frame(200); // run 2 completes
  assert.equal(view.height, 50, "run 2 landed on its new to");
  assert.equal(a.runs, 2, "onStop fired for run 2 as well (no restart this time)");
  assert.equal(sched.scheduled, false, "and then the clock goes idle");
});

// ── Animation v1 (A1b — displace/resume hardening): §2 rule 2 across the
// OTHER owner kinds — a layout-laid axis and a percent binding, each displaced
// for the run and resumed re-evaluated on completion. ───────────────────────

await test("Animator: displaces a LAYOUT-laid axis; the layout re-lays on completion", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = await buildL(`App [ width=100, height=100,
    layout: SimpleLayout [ axis=y, spacing=10 ],
    View [ height=20 ], View [ height=20, anim: Animator [ attribute = y, started = false ] ] ]`);
  settle();
  const [a, b] = app.children;
  assert.equal(a.y, 0);
  assert.equal(b.y, 30, "the layout stacks b at a.y + a.height + spacing");
  const anim = b.anim;
  anim.from = 30;
  anim.to = 80;
  anim.duration = 100;
  anim.easing = LINEAR;
  anim.start();
  sched.frame(0);
  assert.equal(b.y, 30);
  sched.frame(50);
  assert.equal(b.y, 55, "the animator drives b.y; the layout is displaced");
  a.height = 40; // would normally re-lay b (b.y reads a.height), but that constraint is suspended
  settle();
  assert.equal(b.y, 55, "the displaced layout does not re-lay b during the run");
  sched.frame(100); // animator lands 80, then the layout resumes → b.y = 0 + 40 + 10
  assert.equal(b.y, 50, "on completion the layout resumes and re-lays against current state");
  assert.equal(sched.scheduled, false);
});

await test("Animator: displaces a percent binding; it re-resolves against the new parent on completion", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=200, height=100, View [ width=50%, height=20, anim: Animator [ attribute = width, started = false ] ] ]`));
  settle();
  const v = app.children[0];
  assert.equal(v.width, 100, "50% of 200");
  const anim = v.anim;
  anim.from = 100;
  anim.to = 0;
  anim.duration = 100;
  anim.easing = LINEAR;
  anim.start();
  sched.frame(0);
  assert.equal(v.width, 100);
  sched.frame(50);
  assert.equal(v.width, 50, "the animator drives width; the percent is displaced");
  app.width = 300; // percent would be 150, but it is suspended
  settle();
  assert.equal(v.width, 50, "the displaced percent does not re-resolve during the run");
  sched.frame(100); // lands 0, then the percent resumes → 50% of 300
  assert.equal(v.width, 150, "the percent resumes and re-resolves against the new parent width");
  assert.equal(sched.scheduled, false);
});

// ── Animation v1 (A2): the additive core + exact-landing ledger (animation.md
// §4) — two animators on ONE slot COMPOSE by summing deltas rather than
// clobbering, and the slot lands its exact expected end value (no float drift
// from accumulated increments). ─────────────────────────────────────────────

await test("A2 additive: two animators on one slot COMPOSE (their deltas sum)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view, a, b } = await withAnimators("x = 0", ["a", "b"], "x");
  a.relative = true;
  a.to = 100; // +100
  a.duration = 100;
  a.easing = LINEAR;
  b.relative = true;
  b.to = 40; // +40 — composes on top of a, not displacing it
  b.duration = 100;
  b.easing = LINEAR;
  a.start();
  b.start();
  sched.frame(0);
  assert.equal(view.x, 0, "both anchor at t = 0");
  sched.frame(50); // a: +50, b: +20 → 70 (composed, not 50 or 20 alone)
  assert.equal(view.x, 70, "the two increments SUM each frame (50 + 20), not last-write-wins");
  sched.frame(100); // both land → +100 and +40 → exactly 140
  assert.equal(view.x, 140, "both full deltas landed and composed");
  assert.equal(sched.scheduled, false, "both finished → idle");
});

await test("A2 additive ledger: composing animators land the EXACT expected sum (no float drift)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view, a, b } = await withAnimators("x = 0", ["a", "b"], "x");
  a.relative = true;
  a.to = 10;
  a.duration = 100;
  a.easing = EASEBOTH; // curves whose summed increments would NOT be exact
  b.relative = true;
  b.to = 3;
  b.duration = 100;
  b.easing = EASEIN;
  a.start();
  b.start();
  sched.frame(0); // anchor elapsed at 0 (the first frame's dt is 0)
  for (let now = 3; now < 100; now += 3) sched.frame(now); // many small eased steps
  sched.frame(100);
  assert.equal(view.x, 13, "exact-landing assigns the ledger's expected end (10 + 3), not a summed approximation");
  assert.equal(sched.scheduled, false);
});

await test("A2 additive: a later ABSOLUTE `to` measures its delta against the EXPECTED value", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const { view, a, b } = await withAnimators("x = 0", ["a", "b"], "x");
  a.to = 100; // absolute → expected becomes 100
  a.duration = 100;
  a.easing = LINEAR;
  b.to = 40; // absolute, started while a is in flight → delta = 40 − expected(100) = −60
  b.duration = 100;
  b.easing = LINEAR;
  a.start();
  b.start();
  sched.frame(0);
  sched.frame(100); // a: +100, b: −60 → composed end = 40 (b's absolute intent, accounting for a)
  assert.equal(view.x, 40, "the later absolute `to` lands where its author said, composing with what was in flight");
});

await test("A2 additive: a second animator with a `from` lands on its `to` with no jump, whichever of the two ends first", async () => {
  for (const [first, second] of [[1000, 200], [200, 1000]]) {
    const sched = fakeScheduler();
    setClock(new Clock(sched));
    const { view, a, b } = await withAnimators("x = 0", ["a", "b"], "x");
    Object.assign(a, { to: 100, duration: first, easing: LINEAR });
    Object.assign(b, { from: 100, to: 200, duration: second, easing: LINEAR });
    a.start();
    sched.frame(0);
    sched.frame(100);
    b.start();
    const at = [];
    for (let t = 100; t <= 1300; t += 20) { sched.frame(t); at.push(view.x); }
    assert.equal(view.x, 200, `rests on its to (${first}, ${second})`);
    assert.ok(Math.max(...at) <= 200 + 1e-9, `never past it: ${Math.max(...at)}`);
    // (the first frame is the `from`: the attribute goes there at once)
    for (let i = 2; i < at.length; i++) assert.ok(Math.abs(at[i] - at[i - 1]) < 15, `no jump: ${at[i - 1]} → ${at[i]}`);
  }
});

await test("Animator.easing chosen in a { }: a curve's name there is the curve it names bare", async () => {
  const at = async (easing) => {
    const sched = fakeScheduler();
    setClock(new Clock(sched));
    const app = buildProgram(await compiled(`App [ width=100, height=100, on: boolean = true, v: View [ x = 0, a: Animator [ attribute = x, to = 100, duration = 100, started = false, easing = ${easing} ] ] ]`));
    settle();
    app.v.a.start();
    sched.frame(0);
    sched.frame(30);
    return app.v.x;
  };
  assert.equal(await at(`{ app.on ? "cubicOut" : "cubicIn" }`), await at("cubicOut"));
  assert.equal(await at(`{ app.on ? "linear" : Easing.back(2) }`), await at("linear"));
  assert.notEqual(await at("cubicOut"), await at("linear"));
});

await test("A2 additive: a lone animator still displaces a constraint ONCE and resumes it (ledger-held displaced)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled("App [ width=100, height=100, View [ y=10, x={ parent.width - 40 }, a: Animator [ attribute = x, started = false ], b: Animator [ attribute = x, started = false ] ] ]"));
  settle();
  const v = app.children[0];
  assert.equal(v.x, 60);
  // Two animators arrive on the SAME constrained slot: the FIRST displaces the
  // constraint (one-deep, in the ledger), the SECOND composes without touching
  // it; the constraint resumes only when the LAST animator finishes.
  const a = v.a;
  a.relative = true;
  a.to = 10;
  a.duration = 100;
  a.easing = LINEAR;
  const b = v.b;
  b.relative = true;
  b.to = 20;
  b.duration = 200; // outlives a — the constraint must NOT resume when a finishes
  b.easing = LINEAR;
  a.start();
  b.start();
  sched.frame(0);
  assert.equal(v.x, 60, "both anchor at the constraint's value");
  app.width = 140; // the displaced constraint would compute 100 — but it is suspended for the whole run
  settle();
  assert.equal(v.x, 60, "the displaced constraint does not fight while ANY animator runs");
  sched.frame(100); // a finishes (+10 applied); b still running → constraint stays displaced
  assert.equal(sched.scheduled, true, "b still running");
  app.width = 200;
  settle();
  assert.ok(v.x !== 160, "the constraint is STILL displaced after a finished (b holds it)");
  sched.frame(200); // b finishes → last animator leaves → constraint resumes, re-evaluated (200 − 40)
  assert.equal(v.x, 160, "on the LAST animator's completion the one displaced constraint resumes, re-evaluated");
  assert.equal(sched.scheduled, false);
});

// ── Animation v1 (A2): AnimatorGroup — process = sequential | simultaneous,
// the same started/paused/start()/stop()/repeat surface as Animator, the LZX
// default-cascade of animatable attrs to members, driving them off one shared
// clock (animation.md §1, §4). ──────────────────────────────────────────────

/** Reach a built view's sole AnimatorGroup child. */
function groupOf(view) {
  return view.children.find((c) => c instanceof AnimatorGroup);
}

await test("A2 AnimatorGroup simultaneous: members animate together off one clock", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=200, height=200, View [ x=0, y=0,
    grp: AnimatorGroup [ process=simultaneous, duration=100, easing=linear, started=false,
      Animator [ attribute=x, to=100 ],
      Animator [ attribute=y, to=50 ] ] ] ]`));
  const v = app.children[0];
  const grp = v.grp;
  assert.ok(grp instanceof AnimatorGroup, "the named group is reachable as a member");
  grp.start();
  assert.equal(sched.scheduled, true, "ONE ticker (the group) drives the members");
  sched.frame(0);
  assert.equal(v.x, 0);
  assert.equal(v.y, 0);
  sched.frame(50);
  assert.equal(v.x, 50, "x half-way");
  assert.equal(v.y, 25, "y half-way AT THE SAME TIME (simultaneous)");
  sched.frame(100);
  assert.equal(v.x, 100);
  assert.equal(v.y, 50);
  assert.equal(sched.scheduled, false, "the group goes idle when its last member finishes");
});

await test("A2 AnimatorGroup sequential: members animate one after another", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=200, height=200, View [ x=0, y=0,
    grp: AnimatorGroup [ process=sequential, duration=100, easing=linear, started=false,
      Animator [ attribute=x, to=100 ],
      Animator [ attribute=y, to=50 ] ] ] ]`));
  const v = app.children[0];
  const grp = v.grp;
  grp.start();
  sched.frame(0);
  assert.equal(v.x, 0);
  assert.equal(v.y, 0);
  sched.frame(50);
  assert.equal(v.x, 50);
  assert.equal(v.y, 0, "y has NOT started yet — sequential runs the head member first");
  sched.frame(100); // x finishes; sequential hands off to y next frame
  assert.equal(v.x, 100, "x landed");
  assert.equal(v.y, 0, "y still waiting");
  sched.frame(150); // y starts now (samples from the current 0)
  assert.equal(v.y, 0);
  sched.frame(200);
  assert.equal(v.y, 25, "y now animating");
  sched.frame(250);
  assert.equal(v.y, 50, "y landed — the whole group done");
  assert.equal(sched.scheduled, false);
});

await test("A2 AnimatorGroup: stop() cascades — halts every running member in place, then idles", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=200, height=200, View [ x=0, y=0,
    grp: AnimatorGroup [ process=simultaneous, duration=100, easing=linear, started=false,
      mx: Animator [ attribute=x, to=100 ],
      my: Animator [ attribute=y, to=50 ] ] ] ]`));
  const v = app.children[0];
  const grp = v.grp;
  grp.start();
  sched.frame(0);
  sched.frame(50);
  assert.equal(v.x, 50);
  assert.equal(v.y, 25);
  grp.stop();
  assert.equal(v.x, 50, "member x halted in place (no snap)");
  assert.equal(v.y, 25, "member y halted in place");
  assert.equal(sched.scheduled, false, "the group's stop() takes it (and its members) off the clock");
  const mx = grp.mx, my = grp.my;
  assert.equal(mx.running, false, "member x is stopped");
  assert.equal(my.running, false, "member y is stopped");
});

await test("A2 AnimatorGroup: started=true auto-starts the group at init (members are group-driven)", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=200, height=200, View [ x=0, y=0,
    grp: AnimatorGroup [ process=simultaneous, duration=100, easing=linear, started=true,
      Animator [ attribute=x, to=100 ],
      Animator [ attribute=y, to=50 ] ] ] ]`));
  assert.equal(sched.scheduled, true, "started=true → the group auto-started at build's init");
  const v = app.children[0];
  const grp = v.grp;
  assert.equal(grp.running, true, "the group is running");
  sched.frame(0);
  sched.frame(100);
  assert.equal(v.x, 100);
  assert.equal(v.y, 50);
  assert.equal(sched.scheduled, false);
});

await test("A2 AnimatorGroup: repeat replays the WHOLE group, landing exactly", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=200, height=200, View [ x=0,
    grp: AnimatorGroup [ process=simultaneous, duration=100, easing=linear, repeat=2, started=false,
      Animator [ attribute=x, from=0, to=100 ] ] ] ]`));
  const v = app.children[0];
  v.grp.start();
  sched.frame(0);
  sched.frame(50);
  assert.equal(v.x, 50, "cycle 1 half-way");
  sched.frame(100); // cycle 1 lands; the group replays its members fresh next frame
  assert.equal(v.x, 100, "cycle 1 landed");
  assert.equal(sched.scheduled, true, "one repeat left → still running");
  sched.frame(150); // cycle 2 re-runs the member from its start (replay the whole group)
  assert.equal(v.x, 0, "cycle 2 replays from the start");
  sched.frame(200);
  assert.equal(v.x, 50, "cycle 2 half-way");
  sched.frame(250);
  assert.equal(v.x, 100, "final cycle lands exactly");
  assert.equal(sched.scheduled, false);
});

await test("A2 AnimatorGroup: check accepts groups + member cascade; rejects non-animator children and a member with no slot", () => {
  assert.deepEqual(check(parseProgram(`App [ width=100, height=100, View [ x=0, y=0,
    AnimatorGroup [ process=simultaneous,
      Animator [ attribute=x, to=100, duration=100 ],
      Animator [ attribute=y, to=50, duration=100 ] ] ] ]`)), [], "a group of two animators checks clean");
  assert.deepEqual(check(parseProgram(`App [ width=100, height=100, View [ height=10,
    grp: AnimatorGroup [ attribute=height, process=sequential, duration=100,
      Animator [ to=100 ],
      Animator [ to=10 ] ] ] ]`)), [], "members inherit the group's `attribute` (the LZX default-cascade)");

  const typo = check(parseProgram(`App [ width=1, height=1, View [ AnimatorGroup [ attribute=heigth, Animator [ to=1 ] ] ] ]`));
  assert.ok(typo.some((e) => /attribute = heigth: View has no attribute 'heigth'/.test(e.message)),
    `group attribute checked against target: ${typo.map((e) => e.message).join(" | ")}`);

  const nonAnim = check(parseProgram(`App [ width=1, height=1, View [
    AnimatorGroup [ Animator [ attribute=x, to=1 ], View [ ] ] ] ]`));
  assert.ok(nonAnim.some((e) => /coordinates animators — 'View' is not an Animator or AnimatorGroup/.test(e.message)),
    `non-animator child rejected: ${nonAnim.map((e) => e.message).join(" | ")}`);

  const noSlot = check(parseProgram(`App [ width=1, height=1, View [ AnimatorGroup [ Animator [ to=1 ] ] ] ]`));
  assert.ok(noSlot.some((e) => /needs 'attribute = <name>'/.test(e.message)),
    `a member with no slot and no cascade is an error: ${noSlot.map((e) => e.message).join(" | ")}`);
});

await test("A2 AnimatorGroup: nested groups run in order and inherit cascade transitively", async () => {
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width=200, height=200, View [ x=0, y=0,
    outer: AnimatorGroup [ process=sequential, duration=100, easing=linear, started=false,
      Animator [ attribute=x, to=100 ],
      nested: AnimatorGroup [ process=simultaneous,
        ny: Animator [ attribute=y, to=50 ] ] ] ] ]`));
  const v = app.children[0];
  // the nested group's member inherited duration=100 / easing=linear from the
  // OUTER group (it set neither) — transitive cascade
  const nested = v.outer.nested;
  assert.ok(nested instanceof AnimatorGroup, "the nested group is a member of the outer group");
  assert.equal(nested.ny.duration, 100, "cascade threaded through the nested group to its member");
  assert.deepEqual(nested.ny.easing, LINEAR);
  v.outer.start();
  sched.frame(0);
  sched.frame(50);
  assert.equal(v.x, 50, "sequential: the first member (x) runs first");
  assert.equal(v.y, 0, "the nested group waits its turn");
  sched.frame(100); // x lands; nested group is next
  assert.equal(v.x, 100);
  sched.frame(150); // nested group's member anchors
  sched.frame(200);
  assert.equal(v.y, 25, "the nested group now runs, at the cascaded duration");
  sched.frame(250);
  assert.equal(v.y, 50, "nested member lands — the whole outer group done");
  assert.equal(sched.scheduled, false);
});

await test("A2 AnimatorGroup: build cascades duration/easing to members; members keep their own attribute", async () => {
  setClock(new Clock(fakeScheduler())); // isolate any auto-start
  const app = buildProgram(await compiled(`App [ width=200, height=200, View [ x=0, y=0,
    grp: AnimatorGroup [ process=simultaneous, duration=250, easing=easeIn, started=false,
      mx: Animator [ attribute=x, to=100 ],
      my: Animator [ attribute=y, to=50, duration=99 ] ] ] ]`));
  const grp = app.children[0].grp;
  const mx = grp.mx, my = grp.my;
  assert.ok(mx instanceof Animator && my instanceof Animator, "members are Animators under the group");
  assert.equal(mx.attribute, "x", "member keeps its own attribute");
  assert.equal(mx.duration, 250, "duration cascaded from the group");
  assert.deepEqual(mx.easing, EASEIN, "easing cascaded from the group");
  assert.equal(my.duration, 99, "a member's OWN duration is not overwritten by the cascade");
});

// ── include: the source-merge resolve phase (composition.md §1) ────────────
//
// An in-memory IncludeHost — a { dir → { file → source } } tree — drives every
// case with no real disk. resolve() joins fromDir + path (POSIX-ish), so a
// relative include from a subdir resolves against that subdir.

const memHost = (files) => ({
  resolve(fromDir, p) {
    // normalize fromDir/p into a canonical "/"-rooted path
    const parts = (fromDir + "/" + p).split("/").filter((s) => s && s !== ".");
    const stack = [];
    for (const s of parts) {
      if (s === "..") stack.pop();
      else stack.push(s);
    }
    const canonical = "/" + stack.join("/");
    if (!(canonical in files)) return null;
    const slash = canonical.lastIndexOf("/");
    return { canonical, dir: canonical.slice(0, slash) || "/", source: files[canonical] };
  },
});

await test("include resolves a class declared in another file", async () => {
  const host = memHost({
    "/components.declare": "class Card extends View [ ]",
  });
  // Includes are resolved by compile(): it folds every included file into ONE
  // self-contained program, and that is what runs. The seam is async (a browser
  // cannot read a file synchronously); the runtime never needs it.
  const r = await compile(
    'include [ "components.declare" ]\nApp [ width=10, height=10, Card [ ] ]',
    { host, originDir: "/" }
  );
  assert.deepEqual(r.errors, [], "the include resolves clean");
  const app = buildProgram(r.program);
  assert.equal(app.children.length, 1, "the included class instantiated as a child");
  assert.ok(app.children[0] instanceof View, "Card instance is a View");
  assert.equal(app.children[0].constructor.name, "Card", "instantiated as the included class Card");
});

// A row that materializes late compiles against ITS OWN program's script
// helpers — one page runs several programs (a host and its island tenants),
// and a row re-laid out after another program was built must not see that
// program's helpers instead.
await test("a late-materialized row uses its own program's script helpers, not the last program built", async () => {
  const a = await compile(`script { function tint(n: number): number { return n * 2 } }
App [ width = 200, height = 80,
    db: Dataset { { "rows": [{ "n": 1 }] } },
    list: View [ datapath = { app.db.value }, View [ datapath = :rows[], width = { tint(Number(:n)) }, height = 5 ] ]
]`, { originDir: process.cwd() });
  const b = await compile(`script { function other(n: number): number { return n + 100 } }
App [ width = 10, height = 10, v: View [ width = { other(1) }, height = 1 ] ]`, { originDir: process.cwd() });
  assert.deepEqual([...a.errors, ...b.errors].map((e) => e.message), []);
  const appA = settleHeadless(a.program);
  const appB = settleHeadless(b.program);   // built second: the "last program"
  try {
    assert.equal(appB.v.width, 101);
    assert.equal(appA.list.children.length, 1, "the first row built with its program");
    appA.db.insert(["rows"], 1, { n: 5 }); settle();
    const rows = appA.list.children;
    assert.equal(rows.length, 2, "the new row materialized");
    assert.equal(rows[1].width, 10, "and compiled against its own program's tint(), not the other program's helpers");
  } finally { appA.destroy?.(); appB.destroy?.(); }
});

// THE SHIP BLOCK (parser.ts Ship): what a package must carry beyond what the
// source names — a closed set of members with fixed shapes, validated at parse
// time with positions, merged across the root and across includes.
await test("ship [ … ]: members parse as plain data, before or after the root, and merge", () => {
  const p = parseProgram(`ship [ islands = ["player", "../../settings/settings"], compiler = true ]
App [ width = 1 ]
ship [ files = ["../../docs/model.json"], islands = ["player"], inspector = true ]`);
  assert.deepEqual(p.ship, {
    islands: ["player", "../../settings/settings"], files: ["../../docs/model.json"], compiler: true, inspector: true,
  }, "lists union (deduped), facts OR");
  assert.equal(parseProgram("App [ ]").ship, undefined, "a program that declares nothing carries no block");
  assert.deepEqual(parseProgram("ship [ ]\nApp [ ]").ship, { islands: [], files: [], compiler: false, inspector: false }, "an empty block is the defaults");
  // `ship` is only the declaration when a bracket follows it
  assert.equal(parseProgram("App [ ship: View [ ] ]").root.children[0].name, "ship", "a member named ship is a member");
});

await test("ship [ … ]: a wrong member, shape, or entry is a positioned error naming the fix", () => {
  const bad = (src, re) => {
    let err = null;
    try { parseProgram(src); } catch (e) { err = e; }
    assert.ok(err !== null, "should refuse: " + src);
    const text = err.errors ? err.errors.map((e) => e.message).join("\n") : err.message;
    assert.match(text, re);
  };
  bad(`ship [ island = [ "x" ] ]\nApp [ ]`, /ship has no member 'island' — islands, files, compiler, or inspector/);
  bad(`ship [ islands = "x" ]\nApp [ ]`, /ship's islands is a list of quoted paths/);
  bad(`ship [ files = [ model ] ]\nApp [ ]`, /a ship files entry is a path in quotes/);
  bad(`ship [ islands = [""] ]\nApp [ ]`, /a ship islands entry is a program name in quotes/);
  bad(`ship [ compiler = yes ]\nApp [ ]`, /ship's compiler is true or false/);
  bad(`ship [ compiler = true, compiler = false ]\nApp [ ]`, /ship names 'compiler' twice/);
});

await test("ship [ … ]: an included component's block folds into the program's", async () => {
  const host = memHost({
    "/help.declare": `ship [ files = ["../../docs/model.json"] ]\nclass Help extends View [ ]`,
  });
  const r = await compile('ship [ compiler = true ]\ninclude [ "help.declare" ]\nApp [ width=10, height=10, Help [ ] ]', { host, originDir: "/" });
  assert.deepEqual(r.errors, []);
  const { parseProgram: parse } = await import("../runtime/dist/parser.js");
  const merged = parse(r.source);
  assert.deepEqual(merged.ship, { islands: [], files: ["../../docs/model.json"], compiler: true, inspector: false },
    "the component said what it reads; the program said it compiles; the merged program carries both");
});

await test("defaultFlags [ … ]: the registry's members, each a word, once per program", async () => {
  assert.deepEqual(parseProgram("defaultFlags [ render = canvas ]\nApp [ ]").flags, { render: "canvas" });
  assert.deepEqual(parseProgram("App [ ]\ndefaultFlags [ render = dom, kernel = js, crawler = true ]").flags, { render: "dom", kernel: "js", crawler: true },
    "after the root too, and every member");
  assert.equal(parseProgram("App [ ]").flags, undefined, "a program that declares none carries none");
  assert.equal(parseProgram("App [ defaultFlags: View [ ] ]").root.children[0].name, "defaultFlags", "a member named defaultFlags is a member");
  // the members are the registry's (compiler/src/flags.ts), and every value a program may choose is one of its values
  const { FLAG_SPECS } = await import("../compiler/dist/flags.js");
  const { FLAG_WORDS } = await import("../runtime/dist/parser.js");
  assert.deepEqual(Object.keys(FLAG_WORDS).sort(), FLAG_SPECS.map((s) => s.name).sort(), "one member per flag");
  for (const s of FLAG_SPECS) for (const w of FLAG_WORDS[s.name]) assert.ok(s.kind === "bool" ? ["true", "false"].includes(w) : s.values.includes(w), `${s.name} = ${w} is the flag's own value`);
  const bad = (src, re) => {
    let err = null;
    try { parseProgram(src); } catch (e) { err = e; }
    assert.ok(err !== null, "should refuse: " + src);
    assert.match(err.errors ? err.errors.map((e) => e.message).join("\n") : err.message, re);
  };
  bad("defaultFlags [ density = 1 ]\nApp [ ]", /defaultFlags has no member 'density' — render, crawler, kernel/);
  bad("defaultFlags [ render = mac ]\nApp [ ]", /defaultFlags' render is dom, canvas or gpu/);
  bad('defaultFlags [ render = { "canvas" } ]\nApp [ ]', /defaultFlags' render is dom, canvas or gpu/);
  bad("defaultFlags [ crawler = yes ]\nApp [ ]", /defaultFlags' crawler is true or false/);
  bad("defaultFlags [ render = dom, render = canvas ]\nApp [ ]", /defaultFlags names 'render' twice/);
  bad("defaultFlags [ render = dom ]\ndefaultFlags [ kernel = js ]\nApp [ ]", /a program has one defaultFlags block, and this is a second/);
  bad("defaultFlags [ render = dom ]\nApp [ ]\ndefaultFlags [ kernel = js ]", /a program has one defaultFlags block, and this is a second/);
});

await test("defaultFlags [ … ]: an included file may hold the program's block, but only one file", async () => {
  const host = memHost({ "/games.declare": `defaultFlags [ render = canvas ]\nclass Board extends View [ ]` });
  const r = await compile('include [ "games.declare" ]\nApp [ width=10, height=10, Board [ ] ]', { host, originDir: "/" });
  assert.deepEqual(r.errors, []);
  const { parseProgram: parse } = await import("../runtime/dist/parser.js");
  assert.deepEqual(parse(r.source).flags, { render: "canvas" }, "the included file's block is the program's");
  const two = await compile('defaultFlags [ kernel = js ]\ninclude [ "games.declare" ]\nApp [ width=10, height=10, Board [ ] ]', { host, originDir: "/" });
  assert.match(two.errors.map((e) => e.message).join("\n"), /a program has one defaultFlags block, and this is a second — "games.declare" and "the app" each have one/);
});

// An error INSIDE an included file is positioned in that file, by name — not
// at a line in the merged program labelled "included library source" (field
// report 2026-08-21: five agents, five included rooms, every red run began
// with `wc -l`). Main-file positions are unchanged, so every other test here
// keeps reading "(line N, col M)".
await test("include: an error in an included file names the file and its OWN line/col", async () => {
  const host = memHost({
    "/rooms/card.declare": "class Card extends View [\n  widht = 1\n]",
  });
  const r = await compile(
    'include [ "rooms/card.declare" ]\nApp [ width=10, height=10, Card [ ] ]',
    { host, originDir: "/" }
  );
  assert.equal(r.errors.length, 1);
  const e = r.errors[0];
  assert.equal(e.pos.file, "rooms/card.declare", "the file, relative to the program's directory");
  assert.equal(e.pos.line, 2, "the line in card.declare, not in the merged text");
  assert.match(e.message, /\(rooms\/card\.declare:2:\d+\)$/, "rendered as file:line:col");
  assert.ok(!e.message.includes("included library source"), "the old label is gone");
  // the same position reaches the Diagnostic's rendered form
  assert.match(r.diagnostics[0].rendered, /\(rooms\/card\.declare:2:\d+\)/);
  // and the error text itself is the ordinary one
  assert.match(e.message, /widht/);
});

await test("include: a typecheck error in an included file's { } body is positioned in that file", async () => {
  const host = memHost({
    "/lib/helper.declare": "class Helper extends View [\n  n: number = 1,\n  Text [ text = { this.n + undefinedName } ]\n]",
  });
  const r = await compile(
    'include [ "lib/helper.declare" ]\nApp [ width=10, height=10, Helper [ ] ]',
    { host, originDir: "/" }
  );
  assert.ok(r.errors.length >= 1);
  assert.equal(r.errors[0].pos.file, "lib/helper.declare");
  assert.equal(r.errors[0].pos.line, 3);
});

await test("include is a flat namespace: an included class extends another included class", async () => {
  const host = memHost({
    "/base.declare": "class Card extends View [ ]",
    "/derived.declare": 'include [ "base.declare" ]\nclass Fancy extends Card [ ]',
  });
  const { program, errors } = await resolveIncludes(
    parseProgram('include [ "derived.declare" ]\nApp [ ]'),
    host,
    "/"
  );
  assert.equal(errors.length, 0, "no errors merging a two-file chain");
  assert.deepEqual(program.classes.map((c) => c.name).sort(), ["Card", "Fancy"]);
  assert.equal(program.includes.length, 0, "the merged program's includes are emptied");
});

await test("include diamond loads the shared file once (no false collision)", async () => {
  const host = memHost({
    "/d.declare": "class Shared extends View [ ]",
    "/b.declare": 'include [ "d.declare" ]\nclass B extends View [ ]',
    "/c.declare": 'include [ "d.declare" ]\nclass C extends View [ ]',
    "/a.declare": 'include [ "b.declare", "c.declare" ]',
  });
  const { program, errors } = await resolveIncludes(
    parseProgram('include [ "a.declare" ]\nApp [ ]'),
    host,
    "/"
  );
  assert.equal(errors.length, 0, "diamond: D merged once, no duplicate-name error");
  assert.equal(program.classes.filter((c) => c.name === "Shared").length, 1, "Shared folded exactly once");
  assert.deepEqual(program.classes.map((c) => c.name).sort(), ["B", "C", "Shared"]);
});

await test("include cycle (A↔B) terminates", async () => {
  const host = memHost({
    "/a.declare": 'include [ "b.declare" ]\nclass A extends View [ ]',
    "/b.declare": 'include [ "a.declare" ]\nclass B extends View [ ]',
  });
  const { program, errors } = await resolveIncludes(
    parseProgram('include [ "a.declare" ]\nApp [ ]'),
    host,
    "/"
  );
  assert.equal(errors.length, 0, "a cycle between two libraries terminates with no error");
  assert.deepEqual(program.classes.map((c) => c.name).sort(), ["A", "B"]);
});

await test("include collision: two files defining Foo is a positioned error naming both", async () => {
  const host = memHost({
    "/a.declare": "class Foo extends View [ ]",
    "/b.declare": "class Foo extends View [ ]",
  });
  const { errors } = await resolveIncludes(
    parseProgram('include [ "a.declare", "b.declare" ]\nApp [ ]'),
    host,
    "/"
  );
  assert.equal(errors.length, 1, "exactly one collision reported");
  assert.match(errors[0].message, /'Foo' is declared twice/);
  assert.match(errors[0].message, /"b\.declare"/, "names the later file");
  assert.match(errors[0].message, /"a\.declare"/, "names the earlier file");
  assert.ok(errors[0].pos, "the collision is positioned");
});

await test("include collision against the main program names 'the app'", async () => {
  const host = memHost({ "/lib.declare": "class Foo extends View [ ]" });
  const { errors } = await resolveIncludes(
    parseProgram('include [ "lib.declare" ]\nclass Foo extends View [ ]\nApp [ ]'),
    host,
    "/"
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /'Foo' is declared twice — in "lib\.declare" and "the app"/);
});

await test("an included file with a root is an error (library, not App)", async () => {
  const host = memHost({ "/bad.declare": "class Card extends View [ ]\nApp [ ]" });
  const { errors } = await resolveIncludes(
    parseProgram('include [ "bad.declare" ]\nApp [ ]'),
    host,
    "/"
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /an included file is a library of definitions/);
  assert.ok(errors[0].pos, "the stray-root error is positioned");
  // a class's child left outside it by one ']' too many is told so, not called an App
  const early = await resolveIncludes(parseProgram('include [ "early.declare" ]\nApp [ ]'),
    memHost({ "/early.declare": 'class Card [ width = 1,\n    title: Text [ text = "a" ] ]\n    Text [ text = "b" ]\n    ]' }), "/");
  assert.match(early.errors[0].message, /'Text \[ … \]' is outside any class — a '\]' above closed its class early/);
});

await test("a missing include is a positioned error naming the path", async () => {
  const { errors } = await resolveIncludes(
    parseProgram('include [ "nope.declare" ]\nApp [ ]'),
    memHost({}),
    "/"
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /cannot find include "nope\.declare"/);
  assert.ok(errors[0].pos, "positioned at the include string");
});

await test("include resolves relative to the including file's directory (subdir)", async () => {
  const host = memHost({
    "/app/main.declare": 'include [ "lib/parts.declare" ]',
    "/app/lib/parts.declare": 'include [ "shared.declare" ]\nclass Part extends View [ ]',
    "/app/lib/shared.declare": "class Shared extends View [ ]",
  });
  // main.declare (in /app) includes lib/parts.declare; parts (in /app/lib)
  // includes "shared.declare", which must resolve against /app/lib.
  const { program, errors } = await resolveIncludes(
    parseProgram('include [ "main.declare" ]\nApp [ ]'),
    host,
    "/app"
  );
  assert.equal(errors.length, 0, "the nested relative include resolved against the subdir");
  assert.deepEqual(program.classes.map((c) => c.name).sort(), ["Part", "Shared"]);
});

await test("parseLibrary rejects a non-string include entry", () => {
  assert.throws(() => parseLibrary("include [ foo ]"), /an include path is a quoted string/);
});

await test("a source with no includes behaves exactly as before (no host needed)", async () => {
  const app = buildProgram(await compiled("App [ width=10, height=10, View [ ] ]"));
  assert.equal(app.children.length, 1, "zero-include build is unchanged and needs no host");
});

// ── compile() emits a SELF-CONTAINED source (composition.md §1) ─────────────
//
// The hard requirement: a program that USES an include compiles to ONE source
// with every included class spliced in, no `include` directive left, and every
// body bare-name-resolved — so the runtime runs it with NO host.

await test("compile() emits a self-contained source: no include directive, includes the class, builds hostless", async () => {
  const host = memHost({
    // an included class whose method body uses a bare name — it must be
    // resolved in the emitted source, not left for a host that won't exist.
    "/lib.declare": "class Card extends View [ w: Length = 5, tint(other: number) { w = other } ]",
  });
  const r = await compile('include [ "lib.declare" ]\nApp [ width=10, height=10, Card [ ] ]', { host, originDir: "/" });
  assert.equal(r.errors.length, 0, "compiles clean");
  assert.ok(!/include\s*\[/.test(r.source), "(2) the include directive is gone");
  assert.match(r.source, /class Card extends View/, "(1) the included class is present");
  assert.match(r.source, /this\.w = other/, "(3) the included body's bare name resolved");
  // (c) the emitted source builds with NO host and instantiates the component.
  const app = buildProgram(r.program);
  assert.equal(app.children.length, 1, "hostless build instantiates the app tree");
  assert.equal(app.children[0].constructor.name, "Card", "…as the included class Card");
});

await test("compile() emit: a diamond splices the shared file's class exactly once", async () => {
  const host = memHost({
    "/d.declare": "class Shared extends View [ ]",
    "/b.declare": 'include [ "d.declare" ]\nclass B extends Shared [ ]',
    "/c.declare": 'include [ "d.declare" ]\nclass C extends Shared [ ]',
    "/a.declare": 'include [ "b.declare", "c.declare" ]',
  });
  const r = await compile('include [ "a.declare" ]\nApp [ width=1, height=1, B [ ], C [ ] ]', { host, originDir: "/" });
  assert.equal(r.errors.length, 0, "diamond compiles clean");
  assert.equal((r.source.match(/class Shared extends View/g) ?? []).length, 1, "Shared appears exactly once");
  // dependency-first order: the base Shared precedes its subclasses B and C.
  assert.ok(r.source.indexOf("class Shared") < r.source.indexOf("class B"), "base above subclass");
  const app = buildProgram(r.program);
  assert.deepEqual(app.children.map((c) => c.constructor.name), ["B", "C"], "both included subclasses instantiate hostless");
});

await test("compile() emit: an included body's bare name is fully resolved (nothing unresolved reaches output)", async () => {
  // ("" + gap): a bare number into the string-typed `text` slot is rejected on
  // BOTH sides of the brackets — declaratively (`text = 3` errors) and by the
  // typecheck phase — so the fixture converts explicitly, as an app would.
  const host = memHost({
    "/lib.declare": 'class Box extends View [ gap: number = 3,\n  Text [ text = { "" + gap } ] ]',
  });
  const r = await compile('include [ "lib.declare" ]\nApp [ width=1, height=1, Box [ ] ]', { host, originDir: "/" });
  assert.equal(r.errors.length, 0, "compiles clean: " + r.report);
  // `gap` inside the named child's body means the enclosing class root's gap.
  assert.match(r.source, /text = \{ "" \+ classroot\.gap \}/, "the included nested body resolved to classroot.gap");
  assert.doesNotThrow(() => buildProgram(r.program), "the emitted source is self-contained");
});

await test("compile() emit: collision across included files still reports (file-named)", async () => {
  const host = memHost({
    "/a.declare": "class Foo extends View [ ]",
    "/b.declare": "class Foo extends View [ ]",
  });
  const r = await compile('include [ "a.declare", "b.declare" ]\nApp [ ]', { host, originDir: "/" });
  assert.equal(r.source, null, "a collision blocks emission");
  assert.equal(r.errors.length, 1, "one collision reported");
  assert.match(r.errors[0].message, /'Foo' is declared twice/);
  assert.match(r.errors[0].message, /"a\.declare"/, "names both files");
  assert.match(r.errors[0].message, /"b\.declare"/);
});

await test("compile() emit: a missing include still reports (file-named), no source", async () => {
  const r = await compile('include [ "nope.declare" ]\nApp [ ]', { host: memHost({}), originDir: "/" });
  assert.equal(r.source, null, "a missing include blocks emission");
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /cannot find include "nope\.declare"/);
});

// ── States (docs/system-design/states.md): overrides, precedence, child subtree ───

await test("state: a gated override applies and reverts to the base value", async () => {
  const app = buildProgram(await compiled(`class Tile extends View [ width = 80, height = 40, fill = #111111,
      editing: boolean = false,
      grow: State [ applied = { parent.editing }, height = 200, fill = #222222 ],
    ]
    App [ width = 100, height = 100, card: Tile [] ]`));
  const card = app.card;
  assert.equal(card.height, 40, "base height before apply");
  assert.equal(card.fill, 0x111111, "base fill before apply");
  card.editing = true;
  settle();
  assert.equal(card.height, 200, "override height while applied");
  assert.equal(card.fill, 0x222222, "override fill while applied");
  card.editing = false;
  settle();
  assert.equal(card.height, 40, "height reverts to base on remove");
  assert.equal(card.fill, 0x111111, "fill reverts to base on remove");
});

await test("state: declaration order is precedence — later-declared wins, both insert orders", async () => {
  const app = buildProgram(await compiled(`class Btn extends View [ width = 50, height = 20, fill = #000000,
      hot: boolean = false, disabled: boolean = false,
      hover: State [ applied = { parent.hot }, fill = #00FF00 ],
      off:   State [ applied = { parent.disabled }, fill = #FF0000 ],
    ]
    App [ width = 100, height = 100, b: Btn [] ]`));
  const b = app.b;
  assert.equal(b.fill, 0x000000, "base");
  // lower (hover) first, then higher (off) displaces it on top
  b.hot = true; settle();
  assert.equal(b.fill, 0x00ff00, "hover applied");
  b.disabled = true; settle();
  assert.equal(b.fill, 0xff0000, "off declared last wins over hover");
  b.disabled = false; settle();
  assert.equal(b.fill, 0x00ff00, "off removed — hover resumes as top");
  b.hot = false; settle();
  assert.equal(b.fill, 0x000000, "both removed — base restored");
  // higher (off) first, then lower (hover) inserts BELOW it and stays dormant
  b.disabled = true; settle();
  assert.equal(b.fill, 0xff0000, "off applied");
  b.hot = true; settle();
  assert.equal(b.fill, 0xff0000, "hover is lower — dormant under off, no change");
  b.disabled = false; settle();
  assert.equal(b.fill, 0x00ff00, "off removed — the dormant hover becomes top");
  b.hot = false; settle();
  assert.equal(b.fill, 0x000000, "base restored");
});

await test("state: a structural state adds and tears down a child subtree", async () => {
  const app = buildProgram(await compiled(`class Disc extends View [ width = 100, height = 20, fill = #EEEEEE,
      open: boolean = false,
      opened: State [ applied = { parent.open },
        detail: View [ width = 90, height = 10, fill = #123456 ],
      ],
    ]
    App [ width = 100, height = 100, d: Disc [] ]`));
  const d = app.d;
  const viewKids = () => d.children.filter((c) => c instanceof View);
  assert.equal(viewKids().length, 0, "no detail before apply (the state node is non-View)");
  assert.equal(d.detail, undefined, "no named member before apply");
  d.open = true; settle();
  assert.equal(viewKids().length, 1, "detail instantiated on apply");
  assert.ok(d.detail instanceof View, "detail reachable by name while applied");
  assert.equal(d.detail.fill, 0x123456, "detail built with its attributes");
  d.open = false; settle();
  assert.equal(viewKids().length, 0, "detail torn down on remove");
  assert.equal(d.detail, undefined, "named member dropped on remove");
});

await test("state: the verbs apply/remove/toggle drive an ungated state imperatively", async () => {
  const app = buildProgram(await compiled(`class Panel extends View [ width = 80, height = 40,
      edit: State [ height = 200 ],
    ]
    App [ width = 100, height = 100, p: Panel [] ]`));
  const p = app.p;
  assert.equal(p.height, 40, "base");
  p.edit.apply();
  assert.equal(p.height, 200, "apply() installs the override synchronously");
  assert.equal(p.edit.applied, true, "applied reflects the verb");
  p.edit.remove();
  assert.equal(p.height, 40, "remove() reverts");
  p.edit.toggle();
  assert.equal(p.height, 200, "toggle() on");
  p.edit.toggle();
  assert.equal(p.height, 40, "toggle() off");
});

await test("state: a structural state attaches and destroys the child's SURFACE on a live tree", async () => {
  // The unattached tests above prove model linkage; this proves the render
  // path — buildChildren attaches the child's surface when the target is live,
  // and discard destroys it on remove. A mock RenderBackend counts surfaces
  // (every Surface method is a no-op except destroy, which decrements the live
  // count) so the attach/detach is checked without a browser.
  const mockSurface = (backend) => {
    const s = { __dead: false };
    return new Proxy(s, {
      get(t, k) {
        if (k === "destroy") return () => { if (!t.__dead) { t.__dead = true; backend.live--; } };
        if (k in t) return t[k];
        return () => {}; // setX/setFill/insertChild/… — no-ops
      },
    });
  };
  class MockBackend {
    live = 0;
    createSurface() { this.live++; return mockSurface(this); }
    attachRoot() {}
  }
  const app = buildProgram(await compiled(`class Disc extends View [ width = 100, height = 20, fill = #EEEEEE,
      open: boolean = false,
      opened: State [ applied = { parent.open },
        detail: View [ width = 90, height = 10, fill = #123456 ],
      ],
    ]
    App [ width = 100, height = 100, d: Disc [] ]`));
  const backend = new MockBackend();
  app.$attach(backend, null);
  const base = backend.live;
  assert.ok(base >= 2, "app + Disc surfaces live after attach");
  app.d.open = true; settle();
  assert.equal(backend.live, base + 1, "the detail view's surface is created + attached on apply");
  assert.ok(app.d.detail.$surface !== null, "detail carries a live surface");
  app.d.open = false; settle();
  assert.equal(backend.live, base, "the detail surface is destroyed on remove");
});

await test("state: a subtree built during the push sweep leaves the sweep's other pushes intact", async () => {
  // The kernel's written cells reach their surfaces in one sweep at the settle's
  // close. A State applying in that sweep builds its subtree there, and the
  // subtree's own kernel-landed gates drain the written-cell list again; the
  // outer sweep must still push every cell it was handed.
  const app = buildProgram(await compiled(`class Tile extends View [ height = 20, wide: boolean = true,
      w: State [ applied = { classroot.wide }, r: View [ width = 100%, height = 10 ] ] ]
    App [ width = 400, height = 400, n: number = 0,
      s: State [ applied = { parent.n > 0 }, box: View [ width = 300, c1: Tile [ width = 100 ], c2: Tile [ width = 100 ] ] ],
      a: View [ width = { parent.n * 2 }, height = 5 ],
      b: View [ width = { parent.n * 3 }, height = 5 ],
      c: View [ width = { parent.n * 4 }, height = 5 ] ]`));
  app.$attach(new CanvasBackend(), null);
  app.n = 10;
  settle();
  assert.deepEqual([app.a, app.b, app.c].map((v) => v.width), [20, 30, 40], "the model");
  assert.deepEqual([app.a, app.b, app.c].map((v) => v.$surface.width), [20, 30, 40], "every surface got its push");
  assert.equal(app.box.c1.r.$surface.width, 100, "the nested subtree's own push");
});

await test("state: a gated state rejects the verbs (gate XOR verbs)", async () => {
  const app = buildProgram(await compiled(`class Gated extends View [ width = 80, height = 40, on: boolean = false,
      s: State [ applied = { parent.on }, height = 200 ],
    ]
    App [ width = 100, height = 100, g: Gated [] ]`));
  assert.throws(() => app.g.s.apply(), /bound by a constraint/, "apply() on a gated state errors");
  assert.throws(() => app.g.s.toggle(), /bound by a constraint/, "toggle() too");
});

// ── Typecheck (tsc over { } bodies) + unified diagnostics ──────────────────

await test("typecheck: a cross-boundary type error is caught, mapped to its .declare line", async () => {
  const src = [
    "class Tile extends View [ width = 80,", // line 1
    "  flag: boolean = false,", //             line 2
    "  height = { flag },", //                 line 3 — boolean → Length: TS2322
    "]", //                                    line 4
    "App [ width = 100, height = 100, Tile [] ]", // line 5
  ].join("\n");
  const r = await compile(src, { typecheck: true });
  assert.equal(r.source, null, "a type error blocks emission");
  const type = r.diagnostics.filter((d) => d.phase === "typecheck");
  assert.equal(type.length, 1, `exactly one type diagnostic, got ${JSON.stringify(r.diagnostics)}`);
  assert.equal(type[0].code, "DECLARE6001");
  assert.equal(type[0].pos.line, 3, "mapped to the offending body's line");
  // The message layer re-says tsc's "Type 'boolean' is not assignable to type
  // 'Length'" in the diagnostic contract's voice (diagnostics.md §4): it names
  // the slot, the computed type, and the canonical rewrite.
  assert.match(type[0].message, /'height' computes a boolean.*typed Length/);
  assert.match(type[0].message, /ternary that yields numbers/, "the canonical fix is named");
});

await test("typecheck: a slot typed T? takes ?.'s undefined, and holds null for it", async () => {
  const app = await build(`App [ width = 200, height = 100, pick: View? = null,
    other: View? = { this.pick?.parent }, k: number? = { this.pick?.width } ]`);
  settle();
  assert.equal(app.other, null, "a View? holds null, not undefined");
  assert.equal(app.k, null, "a number? holds null, not 0 or undefined");
});

await test("typecheck: array and object cast in a body as they declare: a list, a record of no shape", async () => {
  const r = await compile(`App [ width = 200, height = 100, n: number = 0,
    take(xs: array) { n = xs.length },
    pickAll(s: object) { this.take(s as array); const k = (s as object).name; n = (s as array).length } ]`, { typecheck: true });
  assert.deepEqual(r.errors.map((e) => e.message), []);
});

await test("typecheck: a valid program passes and still emits source", async () => {
  const src = `class Tile extends View [ width = 80, flag: boolean = false,
  height = { flag ? 200 : 25 },
]
App [ width = 100, height = 100, Tile [] ]`;
  const r = await compile(src, { typecheck: true });
  assert.equal(r.errors.length, 0, `no errors, got ${JSON.stringify(r.errors)}`);
  assert.ok(r.source !== null, "valid program emits source");
  assert.equal(r.diagnostics.filter((d) => d.phase === "typecheck").length, 0);
});

await test("diagnostics: every phase's error carries a coded, phase-classified Diagnostic", async () => {
  // syntax
  let d = (await compile("App [ x= ]")).diagnostics;
  assert.equal(d[0].phase, "syntax");
  assert.match(d[0].code, /^DECLARE1/);
  // structure (unknown class) — a coded catalog entry
  d = (await compile("App [ Bogus [] ]")).diagnostics;
  const unknown = d.find((x) => x.message.includes("unknown class"));
  assert.equal(unknown.code, "DECLARE2001", "unknownClass is DECLARE2001");
  assert.equal(unknown.phase, "structure");
  // name resolution
  d = (await compile("App [ width = 100, height = 100, View [ x = { nope } ] ]")).diagnostics;
  const unresolved = d.find((x) => x.message.includes("cannot resolve"));
  assert.equal(unresolved.code, "DECLARE4001");
  assert.equal(unresolved.phase, "name");
});

// ── Keys service (docs/system-design/input.md, Layer 1) ───────────────────────────

const kev = (code, over = {}) => ({ code, key: code, shift: false, ctrl: false, alt: false, meta: false, repeat: false, ...over });

await test("keys: listen is IDEMPOTENT per target — a re-mount replaces the wire, never stacks it", () => {
  // The native-host N² bug (2026-08-01): wireInput runs per mount, and a
  // long-lived host mounts app after app into one process. Un-guarded, each
  // mount stacked another listener trio whose alive() never went false, so a
  // single Tab advanced focus once per mount ever made, squared — measured as
  // nextCalls 9/16/25/36 across four boots, its parity alternating, presenting
  // for two days as a focus coin toss. A browser can never exhibit this (one
  // document, one mount), so the pin lives here, where no host is needed.
  const registered = [];
  const target = {
    addEventListener: (type, fn) => registered.push([type, fn]),
    removeEventListener: (type, fn) => {
      const i = registered.findIndex(([t, f]) => t === type && f === fn);
      if (i >= 0) registered.splice(i, 1);
    },
  };
  const keys = new KeysService();
  keys.listen(() => true, target);
  const after1 = registered.length;
  keys.listen(() => true, target);  // the second mount
  keys.listen(() => true, target);  // and a third
  assert.equal(after1, 6, "one wire = keydown (and its capture-phase arrival, which notes where the focus was), keyup, the beforeinput that keeps an answered key's text in its field, blur, and the pointer press that ends a ⌘ hold");
  assert.equal(registered.length, 6, "re-mounting replaces the liveness probe — it adds NOTHING");
});

await test("keys: a replaced liveness probe governs — the newest app owns the wire", () => {
  const handlers = {};
  const target = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: (type) => { delete handlers[type]; },
  };
  const keys = new KeysService();
  let firstAlive = true;
  keys.listen(() => firstAlive, target);
  keys.listen(() => true, target);   // the re-mount installs an always-live probe
  firstAlive = false;                // the FIRST app dies
  const seen = [];
  keys.onKeyDown((e) => seen.push(e.code));
  // were the first probe still governing, this event would retire the wire
  handlers.keyup({ code: "KeyA", key: "a", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false });
  assert.ok(handlers.keyup !== undefined, "the wire survives the old app's death — the new probe governs");
});

await test("keys: on a Mac, ⌘'s release lets go of a key pressed under it (its own key-up never comes)", () => {
  const keys = new KeysService();
  const ev = (code, key, meta) => ({ code, key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: meta, repeat: false });
  keys.keyDown(ev("MetaLeft", "Meta", true));
  keys.keyDown(ev("KeyK", "k", true));
  assert.equal(keys.isDown("KeyK"), true);
  keys.keyUp(ev("MetaLeft", "Meta", false));   // and no key-up for K, as the Mac sends none
  assert.equal(keys.isDown("KeyK"), false, "K is no longer held once ⌘ is up");
  let held = null;
  const off = keys.onCommandHeld((on) => { held = on; });
  keys.keyDown(ev("MetaLeft", "Meta", true));   // ⌘ alone again arms the hold
  return new Promise((done) => setTimeout(() => { off(); keys.keyUp(ev("MetaLeft", "Meta", false)); assert.equal(held, true, "⌘ held alone shows the panel again"); done(); }, 800));
});

await test("focus: deliverKeys is once per service pair; off() re-arms it", () => {
  // The other half of the N² bug: deliverKeys per mount stacked delivery
  // handlers with no liveness at all. Now: same pair → the same off, one
  // handler; off() genuinely unhooks and a later call wires fresh.
  const keys = new KeysService();
  const focus = new FocusService();
  let advances = 0;
  const origNext = focus.next.bind(focus);
  focus.next = () => { advances++; origNext(); };
  const off1 = deliverKeys(keys, focus);
  const off2 = deliverKeys(keys, focus);
  const off3 = deliverKeys(keys, focus);
  assert.equal(off2, off1, "a repeat delivery on the same pair is the SAME wiring");
  assert.equal(off3, off1, "…however many times");
  const tab = { code: "Tab", key: "Tab", shift: false, ctrl: false, alt: false, meta: false, repeat: false };
  keys.keyDown(tab);
  assert.equal(advances, 1, "one Tab, one advance — never one per mount");
  off1();
  keys.keyDown(tab);
  assert.equal(advances, 1, "off() unhooks for real");
  deliverKeys(keys, focus);
  keys.keyDown(tab);
  assert.equal(advances, 2, "and a fresh delivery after off() wires again");
});

await test("keys: the held-set tracks pressed keys (isDown / held)", () => {
  const K = new KeysService();
  assert.equal(K.isDown("KeyA"), false);
  K.keyDown(kev("KeyA"));
  K.keyDown(kev("ShiftLeft"));
  assert.equal(K.isDown("KeyA"), true);
  assert.deepEqual(K.held().sort(), ["KeyA", "ShiftLeft"]);
  K.keyUp(kev("KeyA"));
  assert.equal(K.isDown("KeyA"), false);
  assert.deepEqual(K.held(), ["ShiftLeft"]);
});

await test("keys: onKeyDown / onKeyUp streams fire with the event; unsubscribe stops them", () => {
  const K = new KeysService();
  const downs = [];
  const ups = [];
  const off = K.onKeyDown((e) => downs.push(e.code));
  K.onKeyUp((e) => ups.push(e.code));
  K.keyDown(kev("KeyX", { ctrl: true }));
  K.keyUp(kev("KeyX"));
  assert.deepEqual(downs, ["KeyX"]);
  assert.deepEqual(ups, ["KeyX"]);
  off();
  K.keyDown(kev("KeyY"));
  assert.deepEqual(downs, ["KeyX"], "an unsubscribed handler no longer fires");
});

await test("keys: a chord fires once when complete, not on partial, and re-arms", () => {
  const K = new KeysService();
  let n = 0;
  K.onChord(["ControlLeft", "KeyS"], () => n++);
  K.keyDown(kev("ControlLeft"));
  assert.equal(n, 0, "a partial chord does not fire");
  K.keyDown(kev("KeyS"));
  assert.equal(n, 1, "the completed chord fires");
  K.keyDown(kev("KeyS", { repeat: true }));
  assert.equal(n, 1, "a held/repeat does not re-fire");
  K.keyUp(kev("KeyS"));
  K.keyDown(kev("KeyS"));
  assert.equal(n, 2, "re-arms after release, fires again");
});

await test("keys: clearHeld releases everything and disarms chords", () => {
  const K = new KeysService();
  let n = 0;
  K.onChord(["KeyA", "KeyB"], () => n++);
  K.keyDown(kev("KeyA"));
  K.keyDown(kev("KeyB"));
  assert.equal(n, 1);
  K.clearHeld();
  assert.equal(K.isDown("KeyA"), false);
  assert.deepEqual(K.held(), []);
  K.keyDown(kev("KeyA"));
  K.keyDown(kev("KeyB"));
  assert.equal(n, 2, "the chord re-fires after a clear disarmed it");
});

// ── Focus service (docs/system-design/input.md, Layer 2) ──────────────────────────

await test("focus: the default sequence is tree preorder of focusable+visible views", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ],
    group: View [ b: View [ focusable = true ], c: View [ focusable = true ] ],
    d: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  assert.deepEqual(Focus.sequenceFor(null), [app.a, app.group.b, app.group.c, app.d],
    "non-focusable container descended, focusables in source order");
});

await test("focus: next / prev step through the sequence and cycle", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ], b: View [ focusable = true ], c: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  Focus.focus(app.a);
  assert.equal(Focus.getFocus(), app.a);
  Focus.next(); assert.equal(Focus.getFocus(), app.b);
  Focus.next(); assert.equal(Focus.getFocus(), app.c);
  Focus.next(); assert.equal(Focus.getFocus(), app.a, "cycles past the end");
  Focus.prev(); assert.equal(Focus.getFocus(), app.c, "prev wraps back");
});

await test("focus: a tabOrder() override reorders a container's members", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`class Rev extends View [ width = 50, height = 50,
      tabOrder() { return [this.c, this.b] },
      b: View [ focusable = true ], c: View [ focusable = true ],
    ]
    App [ width = 100, height = 100, r: Rev [] ]`));
  Focus.setRoot(app);
  assert.deepEqual(Focus.sequenceFor(null), [app.r.c, app.r.b], "override reverses b/c");
});

await test("focus: a modal scope keeps Tab inside it, and its contents are not in the outer cycle", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ],
    dialog: View [ focusScope = modal,
      p: View [ focusable = true ], q: View [ focusable = true ] ],
    b: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  assert.deepEqual(Focus.sequenceFor(app.a), [app.a, app.b], "the modal's contents are excluded from the outer cycle");
  Focus.focus(app.dialog.p);
  Focus.next(); assert.equal(Focus.getFocus(), app.dialog.q, "moves within the modal");
  Focus.next(); assert.equal(Focus.getFocus(), app.dialog.p, "wraps within the modal — never leaves");
  Focus.prev(); assert.equal(Focus.getFocus(), app.dialog.q, "and backwards");
});

await test("focus: a stop scope is one entry — its chosen member, then what last had focus", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ],
    g: View [ focusScope = stop,
      focusEntry() -> View? { return this.k },
      j: View [ focusable = true ], k: View [ focusable = true ], l: View [ focusable = true ] ],
    h: View [ focusScope = stop,
      m: View [ focusable = true ], n: View [ focusable = true ] ],
    b: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  assert.deepEqual(Focus.sequenceFor(app.a), [app.a, app.g.k, app.h.m, app.b], "each stop is one entry: its focusEntry(), else its first");
  Focus.focus(app.h.n);
  Focus.focus(app.a);
  assert.deepEqual(Focus.sequenceFor(app.a), [app.a, app.g.k, app.h.n, app.b], "re-entering a stop lands on what last had focus in it");
  Focus.focus(app.g.l);
  Focus.next(); assert.equal(Focus.getFocus(), app.h.n, "Tab from any member leaves the stop");
});

await test("focus: a region is one stop from outside, wraps inside, and remembers; F6 moves between regions", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    w1: View [ focusScope = region,
      p: View [ focusable = true ], q: View [ focusable = true ] ],
    w2: View [ focusScope = region,
      r: View [ focusable = true ], s: View [ focusable = true ] ],
    bar: View [ focusScope = stop, t: View [ focusable = true ] ],
  ]`));
  Focus.setRoot(app);
  assert.deepEqual(Focus.sequenceFor(null), [app.w1, app.w2, app.bar.t], "at the top: each region one stop");
  Focus.focus(app.w1);
  assert.equal(Focus.enter(), true, "Enter on a region enters it");
  assert.equal(Focus.getFocus(), app.w1.p, "to its first stop");
  Focus.next(); assert.equal(Focus.getFocus(), app.w1.q);
  Focus.next(); assert.equal(Focus.getFocus(), app.w1.p, "Tab wraps inside the region — never leaves");
  Focus.next();
  Focus.nextRegion(1); assert.equal(Focus.getFocus(), app.w2.r, "F6 enters the next region");
  Focus.next(); assert.equal(Focus.getFocus(), app.w2.s);
  Focus.nextRegion(1); assert.equal(Focus.getFocus(), app.bar.t, "F6 reaches a stop among the regions");
  Focus.nextRegion(1); assert.equal(Focus.getFocus(), app.w1.q, "F6 back into the first region, where focus last was");
  Focus.nextRegion(-1); Focus.nextRegion(-1); assert.equal(Focus.getFocus(), app.w2.s, "Shift-F6 goes back, and the region remembers");
});

await test("focus: inside a stop that keeps focus, a row's controls are an entered member — Tab cycles in it, Esc leaves", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ],
    list: View [ focusScope = stop, focusable = true,
      row1: View [ f: View [ focusable = true ], g: View [ focusable = true ] ],
      row2: View [ h: View [ focusable = true ] ] ],
    b: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  assert.deepEqual(Focus.sequenceFor(app.a), [app.a, app.list, app.b], "the list is one stop; its rows' controls are not in the walk past it");
  Focus.focus(app.list.row1.f);
  Focus.next(); assert.equal(Focus.getFocus(), app.list.row1.g, "Tab walks the entered row's controls");
  Focus.next(); assert.equal(Focus.getFocus(), app.list.row1.f, "and wraps within the row");
  assert.equal(Focus.leaveMember(), true);
  assert.equal(Focus.getFocus(), app.list, "Esc returns focus to the list");
  Focus.next(); assert.equal(Focus.getFocus(), app.b, "and Tab from the list leaves it");
});

await test("focus: byKeyboard() — the focus-visible modality: Tab sets it, a direct focus clears it", async () => {
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ], b: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  Focus.focus(app.a);
  assert.equal(Focus.byKeyboard(), false, "a pointer/programmatic focus is not keyboard modality");
  Focus.next();
  assert.equal(Focus.byKeyboard(), true, "Tab traversal is keyboard modality — the ring's gate");
  Focus.focus(app.b);
  assert.equal(Focus.byKeyboard(), false, "clicking after tabbing clears it again");
});

await test("contentHeight over a replication-populated container re-derives on ARRIVAL (the structure cell)", async () => {
  // The COMPILED path (static dep wiring — the real-world path): the panel
  // constraint reads body.contentHeight while replicated rows arrive later;
  // extentOf tracks the child-LIST (the structure cell), so arrival and
  // removal re-derive — the menu-panel freeze, fixed at the root. Rows are
  // driven by a real reactive input (app.n), per the write-displaces rule.
  const r = await compile(`App [ width = 200, height = 300,
    n: number = 1,
    d: Dataset [ contents = { { rows: Array.from({ length: app.n }, (_, i) => ({ h: 20 + i * 30 })) } } ],
    panel: View [ width = 100, height = { this.body.contentHeight + 10 },
      body: View [ width = 100, datapath = { app.d.value },
        View [ datapath = :rows[], width = 10, height = { 0 + :h } ],
      ],
    ],
    t: Text [ text = "x" ],
  ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = buildProgram(r.program);
  settle();
  assert.equal(app.panel.height, 30, "one row of 20 -> 30");
  app.n = 2;
  settle();
  // no layout in the test body: rows overlap at y=0, so the extent is the
  // MAX child (50), not the sum — what matters is that it re-derived at all
  assert.equal(app.panel.height, 60, "arrival re-derives: max(20, 50) + 10");
  app.n = 1;
  settle();
  assert.equal(app.panel.height, 30, "removal re-derives too");
  app.panel.body.createView("View", { width: 5, height: 90 });
  settle();
  assert.equal(app.panel.height, 100, "imperative arrival (createView) re-derives too");
  // the RE-WIRE half: the arrival refreshed the constraint's edges, so an
  // ATTRIBUTE change on the newly-arrived child propagates (without re-wiring,
  // the wired path's fixed edges predate this child and would stay silent)
  const made = app.panel.body.children[app.panel.body.children.length - 1];
  made.height = 130;
  settle();
  assert.equal(app.panel.height, 140, "post-arrival attr change re-derives (structural re-wire)");
});

await test("a Text's contentWidth measures its glyphs and re-measures on a bound-text change (field report A2)", async () => {
  // A container auto-sizing to a Text's contentWidth — a pill/badge. Before the
  // fix a Text reported the base contentExtent (0), so the box never fit the
  // glyphs and never grew when the bound text changed. Text.contentExtent now
  // folds in the measured extent, read under tracking, so it re-derives on a
  // text change the way a data-driven width should.
  const r = await compile(`App [ width = 400, height = 100,
    label: string = "Hi",
    pill: View [ height = 30, width = { 20 + this.t.contentWidth },
      t: Text [ text = { app.label } ] ],
  ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.ok(app.pill.t.contentWidth > 0, `Text.contentWidth reflects glyphs (was the base 0), got ${app.pill.t.contentWidth}`);
    const narrow = app.pill.width;
    assert.ok(narrow > 20, `the box fits the short text (> 20 padding), got ${narrow}`);
    app.label = "A much longer label than before";
    settle();
    assert.ok(app.pill.width > narrow + 40, `re-measured to the longer bound text: ${narrow} -> ${app.pill.width}`);
  } finally {
    app.discard();
  }
});

await test("Text.lineHeight: a fontSize multiplier drives wrapped height, contentHeight, and the auto-height derive", async () => {
  // The leading knob (assessment 1.2, landed 2026-08-06): 0 keeps the font's
  // natural line box; a multiplier makes each line advance
  // round(fontSize × lineHeight), in the measurer and both backends alike.
  const r = await compile(`App [ width = 400, height = 400,
    a: Text [ width = 120, fontSize = 16, text = "a paragraph long enough to wrap onto several lines for the measure" ],
    b: Text [ width = 120, fontSize = 16, lineHeight = 1.5, text = "a paragraph long enough to wrap onto several lines for the measure" ],
  ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  try {
    assert.ok(app.a.height > 16, `the natural paragraph wrapped (${app.a.height})`);
    assert.ok(app.b.height > app.a.height * 1.1,
      `1.5 leading is taller than natural: ${app.a.height} -> ${app.b.height}`);
    assert.ok(app.b.contentHeight > app.a.contentHeight, "contentHeight follows the leading");
    // reactive: widen the leading and the auto height re-derives
    app.b.lineHeight = 2.0;
    settle();
    assert.ok(app.b.height > app.a.height * 1.4, `leading is live (${app.b.height})`);
  } finally {
    app.discard();
  }
});

await test("createView: imperative creation by name — a full citizen, loudly-checked names", async () => {
  const app = buildProgram(await compiled(`class Chip extends View [ width = 30, height = 10,
    label: string = "",
    t: Text [ text = { classroot.label } ],
  ]
App [ width = 200, height = 100,
  slot: View [ x = 10, y = 10, width = 100, height = 60 ],
]`));
  const made = app.slot.createView("Chip", { label: "made", x: 5 });
  assert.equal(made.constructor.name, "Chip");
  assert.equal(app.slot.children[app.slot.children.length - 1], made, "inserted LAST among the parent's children");
  assert.equal(made.parent, app.slot);
  assert.equal(made.x, 5, "props are ordinary writes");
  settle();
  assert.equal(made.t.text, "made", "bindings installed and settled — a full citizen");
  const before = app.slot.children.length;
  made.discard();   // the self-completing exit: unlink + teardown + notify, ONE verb
  assert.equal(app.slot.children.length, before - 1, "discard() unlinks on its own — the pair of createView");
  const builtin = app.createView("Text", { text: "raw" });
  assert.equal(builtin.constructor.name, "Text", "built-in tags resolve too");
  assert.throws(() => app.createView("Nope"), /no class named 'Nope'.*use \[ Nope \]/s,
    "an unknown name throws and NAMES the fix");
});

await test("one geometry: scale/rotation compose into layout, auto-size, and the root walk (field report 2026-08-13)", async () => {
  // Repro A (layout + auto-size): the middle child at scale 0.5 occupies HALF
  // its slot — the footprint, not the raw width — and the row auto-sizes to
  // the packed run. Repro B (the root walk): nested scaled frames compose, so
  // rootOrigin agrees with paint and the hit walk (it summed local x blind).
  // Plus the rotation twin: a rotated child reserves its AABB.
  const r = await compile(`App [ width = 700, height = 600,
    row: View [ x = 20, y = 40, layout: SimpleLayout [ axis = x, spacing = 10 ],
      a: View [ width = 120, height = 120 ],
      scaled: View [ scale = 0.5, pivotX = 0, pivotY = 0, width = 120, height = 120 ],
      c: View [ width = 120, height = 120 ] ],
    L0: View [ x = 40, y = 300, pivotX = 0, pivotY = 0,
      L1: View [ x = 140, y = 0, scale = 0.5, pivotX = 0, pivotY = 0,
        L2: View [ x = 140, y = 0, scale = 0.5, pivotX = 0, pivotY = 0,
          t2: View [ width = 100, height = 100 ] ] ] ],
    rot: View [ x = 20, y = 500,
      r1: View [ x = 30, width = 100, height = 20, rotation = 90, pivotX = 0, pivotY = 0 ] ],
    t: Text [ text = "x" ],
  ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  // A: 120 + 10 + 60 + 10 → c at 200; run 320 wide, 120 tall
  assert.equal(app.row.c.x, 200, "the scaled child's slot is its footprint");
  assert.equal(app.row.width, 320, "auto-size packs the footprints");
  assert.equal(app.row.height, 120, "cross axis: max footprint");
  // the footprint pair: bounds() = footprint() + position
  const b = app.row.scaled.bounds();
  assert.deepEqual([b.x, b.width, b.height], [app.row.scaled.x, 60, 60], "bounds is the transformed box in parent coords");
  assert.equal(app.row.scaled.footprint().x, 0, "footprint is position-free (pivot 0: no lead)");
  // B: 40 + 140 → 180; ×0.5 +140 +40 → 250 (the report's wrong answer was 320)
  assert.equal(app.L0.L1.L2.t2.rootOrigin().x, 250, "nested scales compose into the root walk");
  // rotation: a 100×20 bar at 90° about its origin spans x ∈ [x−20, x], y ∈ [0, 100]
  assert.ok(Math.abs(app.rot.contentWidth - 30) < 1e-9, "a rotated child reserves its AABB (x extent)");
  assert.equal(app.rot.contentHeight, 100, "…and the y extent");
  app.discard();
});

await test("createView/discard notify: auto-size engages on an EMPTY parent; layouts place and re-pack", async () => {
  // The field report ("a createView'd child doesn't count toward its parent's
  // contentWidth", 2026-08-12): contentWidth always counted it — what broke
  // was AUTO-SIZE on a parent EMPTY at attach. bindExtent skips a childless
  // view, and the structure cell can only wake an installed derive, never
  // install one — that installation is the verb's childrenMutated, the same
  // call the replicator makes once per reconcile.
  const r = await compile(`App [ width = 400, height = 300,
    empty: View [ x = 10, y = 10 ],
    stack: View [ x = 10, y = 100, layout: SimpleLayout [ axis = y, spacing = 5 ],
      a: View [ width = 20, height = 10 ],
      b: View [ width = 20, height = 10 ],
    ],
    t: Text [ text = "x" ],
  ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  app.empty.createView("View", { width: 50, height: 40 });
  settle();
  assert.equal(app.empty.width, 50, "auto-size engages on imperative arrival into an empty parent");
  assert.equal(app.empty.height, 40, "…both axes");
  // an installed arrangement places the newcomer (child order IS the layout
  // semantics), where before the notify it stayed stranded at y=0
  const made = app.stack.createView("View", { width: 20, height: 10 });
  settle();
  assert.equal(made.y, 30, "the arrangement packs the createView'd child");
  assert.equal(app.stack.height, 40, "…and auto-size folds it in");
  // the exit half of the pair: discard() unlinks, retires, notifies — the
  // gap CLOSES, which no structure-cell wake could do for the layout (its
  // shape watcher deliberately does not track the child list)
  app.stack.b.discard();
  settle();
  assert.equal(made.y, 15, "discard re-packs the arrangement — the gap closes");
  assert.equal(app.stack.height, 25, "…and auto-size shrinks");
  app.discard();
});

await test("tooltipLabel: the attribute auto-provides the Tooltip singleton (the FocusRing mechanism)", async () => {
  const r = await compile(`App [ width=100, height=100, b: View [ tooltipLabel = "hello", onClick() { } ] ]`);
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  assert.ok(r.source.includes("class Tooltip"), "the library file was auto-included");
  assert.ok(r.source.includes("Tooltip [ ],"), "the singleton was spliced as the LAST App child (source order stacks)");
  const none = await compile(`App [ width=100, height=100, b: View [ onClick() { } ] ]`);
  assert.ok(!none.source.includes("class Tooltip"), "no tip anywhere -> no Tooltip");
  const own = await compile(`App [ width=100, height=100, b: View [ tooltipLabel = "x", onClick() { } ], t: Tooltip [ ] ]`);
  assert.equal(own.errors.length, 0, "an app-declared Tooltip compiles (bare-tag auto-include)");
  assert.ok(!own.source.includes("// the tooltip singleton — provided"), "an app-declared Tooltip suppresses the auto splice");
  // The trigger is SCOPED to View descendants (the manifest's onBase): a
  // Node-descended class owns its own attribute names — an attr named `tooltipLabel`
  // there is the author's slot, never a tooltip.
  const node = await compile(`class Meter extends Node [ tooltipLabel: number = 15 ]
App [ width=100, height=100, m: Meter [ tooltipLabel = 20 ], t: Text [ text = "x" ] ]`);
  assert.equal(node.errors.length, 0, node.errors.map((e) => e.message).join("; "));
  assert.ok(!node.source.includes("class Tooltip"), "tooltipLabel on a NON-View node does not summon the Tooltip");
});

await test("tooltips: the service's platform conventions — delay, warm retarget, press cools", async () => {
  const { Tooltips } = await import("../runtime/dist/tooltips.js");
  const a = { tooltipLabel: "A", x: 5, y: 6, width: 10, height: 10, parent: null };
  const b = { tooltipLabel: "B", x: 50, y: 6, width: 10, height: 10, parent: null };
  const seen = [];
  const un = Tooltips.onTooltip((e) => seen.push(e === null ? null : e.text));
  try {
    Tooltips.over(a);
    assert.deepEqual(seen, [], "nothing before the delay");
    await new Promise((r) => setTimeout(r, 620));
    assert.deepEqual(seen, ["A"], "shown after the delay");
    Tooltips.out(a);
    assert.deepEqual(seen, ["A", null], "departure hides");
    Tooltips.over(b);
    assert.deepEqual(seen, ["A", null, "B"], "warm retarget shows the next tip INSTANTLY");
    Tooltips.hide();
    assert.deepEqual(seen, ["A", null, "B", null], "a press dismisses");
    Tooltips.over(a);
    assert.deepEqual(seen, ["A", null, "B", null], "and COOLS - the next hover earns the delay again");
  } finally {
    un(); Tooltips.hide();
  }
});

await test("focus: byKeyboard() is a TRACKED read — a styling constraint follows the modality", async () => {
  // The component channel's gate (a Tab header's focus edge): the constraint
  // reads Focus.byKeyboard(), so a modality flip re-derives it — including a
  // pointer press on an already-keyboard-focused control (edge must vanish).
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ], b: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  const { Constraint } = await import("../runtime/dist/reactive.js");
  const seen = [];
  const k = new Constraint("test", () => Focus.byKeyboard(), (v) => seen.push(v));
  k.run();
  assert.deepEqual(seen, [false]);
  Focus.focus(app.a);
  Focus.next();               // keyboard modality on
  settle();
  assert.deepEqual(seen, [false, true], "Tab flipped the constraint on");
  Focus.focus(app.a);         // a press on the focused control — modality clears
  settle();
  assert.deepEqual(seen, [false, true, false], "the press re-derived the edge away");
});

await test("focus: two apps on one page — Tab cycles within the focused view's OWN tree", async () => {
  // The embedded-preview case: the page's rootView is the HOST app, but focus
  // sits in a second tree (the child app). Tab must cycle within the child,
  // never jump to the host's first stop (the docs editor bug).
  Focus.reset();
  const host = buildProgram(await compiled(`App [ width = 100, height = 100,
    editor: View [ focusable = true ], other: View [ focusable = true ],
  ]`));
  const child = buildProgram(await compiled(`App [ width = 50, height = 50,
    p: View [ focusable = true ], q: View [ focusable = true ],
  ]`));
  Focus.setRoot(host); // the top-level app owns the page's focus root
  Focus.focus(child.p);
  Focus.next(); assert.equal(Focus.getFocus(), child.q, "Tab stays in the child app");
  Focus.next(); assert.equal(Focus.getFocus(), child.p, "and cycles within it");
  // tearing the child down drops focus rather than re-anchoring into the host
  child.discard();
  assert.equal(Focus.getFocus(), null, "a discarded child's focus is dropped, not moved to the host's editor");
});

await test("focus: a field discarded inside a panel that then hides — Tab starts from the panel's place", async () => {
  // A form in a popover: Return sends it, the form is discarded (the next Tab
  // starts from its place) and the popover hides. That place is inside a hidden
  // view, whose cycle has no stops: Tab must start from the panel's place in
  // what is shown, not go nowhere (the to-do app, found by a checker).
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    open: boolean = true,
    a: View [ focusable = true ],
    panel: View [ visible = { app.open }, focusScope = modal,
      field: View [ exists = { app.open }, focusable = true ] ],
    b: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  settle();
  Focus.focus(app.panel.field);
  app.open = false;
  settle();
  assert.equal(Focus.getFocus(), null, "the discarded field's focus is dropped");
  Focus.next();
  assert.equal(Focus.getFocus(), app.b, "Tab goes on from where the panel stands");
});

await test("focus: keyboard delivery — every key reaches the focused view; Tab handed on traverses", async () => {
  Focus.reset();
  globalThis.__k = [];
  const app = buildProgram(await compiled(`${TALLY}App [ width = 100, height = 100,
    a: View [ focusable = true, onKeyDown(e: KeyEvent) { note("__k", "a:" + e.code); super.onKeyDown(e) } ],
    b: View [ focusable = true, onKeyDown(e: KeyEvent) { note("__k", "b:" + e.code); super.onKeyDown(e) } ],
  ]`));
  Focus.setRoot(app);
  Focus.focus(app.a);
  const K = new KeysService();
  deliverKeys(K, Focus);
  K.keyDown(kev("KeyH"));
  assert.deepEqual(globalThis.__k, ["a:KeyH"], "a key reaches the focused view");
  K.keyDown(kev("Tab"));
  assert.deepEqual(globalThis.__k, ["a:KeyH", "a:Tab"], "Tab reaches the focused view too (key-bindings.md)…");
  assert.equal(Focus.getFocus(), app.b, "…and, handed on, moves focus");
  K.keyDown(kev("KeyJ"));
  assert.deepEqual(globalThis.__k, ["a:KeyH", "a:Tab", "b:KeyJ"], "keys follow focus");
});

await test("focus: discarding the focused subtree clears focus, and Tab goes on from where it was", async () => {
  // the web's rule for a focused element taken out of the page; focus no longer
  // jumps to the first stop (a closed search field sent it, ringed, across the
  // window to a sidebar's first tile)
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ], box: View [ b: View [ focusable = true ] ], c: View [ focusable = true ],
  ]`));
  Focus.setRoot(app);
  Focus.focus(app.box.b);
  assert.equal(Focus.getFocus(), app.box.b);
  app.box.discard();
  assert.equal(Focus.getFocus(), null, "focus is cleared, not moved to another stop");
  Focus.next();
  assert.equal(Focus.getFocus(), app.c, "Tab goes to the stop after where it was");
  Focus.focus(app.a);
  const app2 = buildProgram(await compiled(`App [ width = 100, height = 100,
    a: View [ focusable = true ], b: View [ focusable = true ], c: View [ focusable = true ],
  ]`));
  Focus.setRoot(app2);
  Focus.focus(app2.b);
  app2.b.discard();
  Focus.prev();
  assert.equal(Focus.getFocus(), app2.a, "Shift-Tab goes to the stop before where it was");
});

// ── TextInput (library/textinput.declare over the runtime's NativeText) ──────────────────────────────

const lastSpec = (log) => log.filter((e) => e[0] === "setEditable").at(-1)?.[1];
const activations = (log) => log.filter((e) => e[0] === "activateEditable").map((e) => e[1]);

await test("textinput: installs a native editable spec and is focusable by default", async () => {
  const log = [];
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    inp: TextInput [ value = "hi", placeholder = "name" ],
  ]`));
  app.$attach(mockBackend(log), null);
  const spec = lastSpec(log);
  assert.equal(spec.value, "hi");
  assert.equal(spec.placeholder, "name");
  assert.equal(spec.multiline, false);
  assert.equal(spec.spellcheck, true, "spellcheck defaults on (prose field)");
  assert.equal(app.inp.focusable, true, "a TextInput is a tab stop by default");
});

await test("textinput: spellcheck = false carries to the editable spec (code field)", async () => {
  const log = [];
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    code: TextInput [ value = "x", multiline = true, spellcheck = false ],
  ]`));
  app.$attach(mockBackend(log), null);
  const spec = lastSpec(log);
  assert.equal(spec.multiline, true);
  assert.equal(spec.spellcheck, false, "a code field turns native squiggles off");
});

await test("textinput: purpose carries to the spec, and a password is concealed until shown", async () => {
  const log = [];
  const app = buildProgram(await compiled(`App [ width = 100, height = 100, showing: boolean = false,
    mail: TextInput [ purpose = email ],
    pw: TextInput [ purpose = password, value = "secret" ],
    shown: TextInput [ purpose = password, concealed = { app.showing } ],
  ]`));
  const backend = mockBackend(log);
  app.$attach(backend, null);
  assert.equal(app.mail.purpose, "email");
  assert.equal(app.mail.concealed, false, "an email is not hidden");
  assert.equal(app.pw.concealed, true, "a password is hidden by its purpose");
  assert.equal(app.shown.concealed, false, "a set concealed wins over the purpose");
  app.showing = true; settle();
  assert.equal(app.shown.concealed, true);
  const specs = log.filter((e) => e[0] === "setEditable").map((e) => e[1]);
  assert.ok(specs.some((s) => s.purpose === "password" && s.concealed === true), "the spec carries both");
});

await test("textinput: a concealed field's text is not in the semantic tree", async () => {
  const { semanticTree } = await import("../runtime/dist/semantics.js");
  const app = buildProgram(await compiled(`App [ width = 200, height = 100,
    pw: TextInput [ purpose = password, value = "secret", accessibilityLabel = "Password" ],
  ]`));
  app.$attach(mockBackend([]), null);
  const json = JSON.stringify(semanticTree(app));
  assert.ok(!json.includes("secret"), "the password is never said");
  assert.ok(json.includes("concealed"), "the field is marked concealed");
});

await test("textinput: a native edit reaches the field's commit, and the field shows it", async () => {
  const log = [];
  globalThis.__inp = [];
  const app = buildProgram(await compiled(`${TALLY}App [ width = 100, height = 100,
    inp: TextInput [ value = "hi", commit(v: string) { value = v; note("__inp", v) } ],
  ]`));
  app.$attach(mockBackend(log), null);
  lastSpec(log).onInput("hello"); settle();
  assert.equal(app.inp.text, "hello", "the native value flows to the model");
  assert.deepEqual(globalThis.__inp, ["hello"], "commit heard the person's change");
});

await test("textinput: Declare focus activates the native caret, blur deactivates", async () => {
  Focus.reset();
  const log = [];
  const app = buildProgram(await compiled(`App [ width = 100, height = 100, inp: TextInput [ value = "x" ] ]`));
  app.$attach(mockBackend(log), null);
  Focus.setRoot(app);
  Focus.focus(app.inp); settle();   // (the caret follows by the turn's close)
  assert.equal(activations(log).at(-1), true, "focus gives the element the caret");
  Focus.blur(); settle();
  assert.equal(activations(log).at(-1), false, "blur takes it away");
});

await test("textinput: a native focus routes back to Declare focus", async () => {
  Focus.reset();
  const log = [];
  const app = buildProgram(await compiled(`App [ width = 100, height = 100, inp: TextInput [ value = "x" ] ]`));
  app.$attach(mockBackend(log), null);
  Focus.setRoot(app);
  const spec = lastSpec(log);
  spec.onFocus();
  assert.equal(Focus.getFocus(), app.inp, "clicking into the field focuses it in Declare");
  spec.onBlur();
  assert.equal(Focus.getFocus(), null, "native blur clears Declare focus");
});

// ── Uniform compiler API: dual-form diagnostics + the browser mirror ─────────
// The contract every consumer rides (docs/system-design/diagnostics.md): each Diagnostic
// carries its `rendered` form (computed ONCE by the producer = the one
// formatter), the result carries `report` (the whole compile rendered), and
// the browser bundle produces BYTE-IDENTICAL results to the Node compiler —
// including the rendered text, so a CLI, the dev server, and a worker all
// print the same bytes.

await test("diagnostics: every diagnostic carries its rendered form; report renders the whole compile", async () => {
  const r = await compile("App [ v: Txet [ ] ]");
  assert.equal(r.diagnostics.length, 1);
  const d = r.diagnostics[0];
  assert.ok(d.rendered.includes("[DECLARE2001]") && d.rendered.includes("(line 1, col 7)"), d.rendered);
  assert.ok(d.hint && d.rendered.includes("hint: " + d.hint), "the hint rides the rendered form");
  assert.equal(r.report, "1 error\n" + d.rendered, "report = count summary + each diagnostic's rendered");
  assert.equal((await compile("App [ width = 100, height = 100 ]")).report, "", "a clean compile has nothing to say");
  // A warning renders MARKED — an unmarked diagnostic reads as an error (the
  // compiler convention), so severity never exists only in the structure.
  const w = await compile("App [ n: number = 1, v: View [ n: number = 2, o: View [ width = { n } ] ] ]");
  const warn = w.diagnostics.find((x) => x.severity === "warning");
  assert.ok(warn && warn.rendered.startsWith("warning: "), warn?.rendered);
  assert.ok(w.report.includes("1 warning"), w.report);
});

await test("uniform: the browser compiler's result is byte-identical to Node's (source, deps, diagnostics, report)", async () => {
  const browser = await import("../bundles/declare-compiler.js");
  const pick = (r) => JSON.stringify({ source: r.source, deps: r.deps ?? null, diagnostics: r.diagnostics, report: r.report });
  for (const src of [
    "App [ width = 100, height = 100, n: number = 3, v: View [ width = { app.n * 2 } ] ]", // clean, with deps
    "App [ v: Txet [ ] ]",                                                                  // error + suggestion
    "App [ v: View [ width = { app.mysteryLib() } ] ]",                                     // constraint residue (DECLARE7001)
  ]) {
    // (the same host on both sides: one with no library, as the bundle is called here — a library
    // host would add the App's default theme on one side only)
    assert.equal(pick(await browser.compile(src, {})), pick(await compile(src, { host: {} })), "identical for: " + src.slice(0, 40));
  }
});

await test("browser compileTracked: includes AND resolved components enter the closure; trackLibrary:false opts a component out", async () => {
  const browser = await import("../bundles/declare-compiler.js");
  // A multi-file app: the include must enter the closure with a content-hash
  // validator, so an edit to the INCLUDED file invalidates like a main edit.
  const files = { "apps/part.declare": "class Part extends View [ width = 40 ]" };
  const out = await browser.compileTracked('include [ "part.declare" ]\nApp [ width = 100, height = 100, Part [ ] ]', {
    files, originDir: "apps", mainId: "apps/main.declare", props: { render: "dom" },
  });
  assert.ok(out.source !== null, out.report);
  assert.deepEqual(out.closure.entries.map((e) => e.id).sort(), ["apps/main.declare", "apps/part.declare"]);
  assert.ok(out.closure.entries.every((e) => typeof e.v.hash === "string"), "content-hash validators");
  assert.deepEqual(out.closure.props, { render: "dom" });
  // A resolved LIBRARY component is a compile-time SOURCE dependency — its text
  // shapes the output like any include — so by default it enters the closure and
  // is modification-checked by the same isUpToDate + probe (the referenced set
  // only; the runtime BUNDLE stays out, gated by BUILD_ID).
  const lib = { manifest: { Bar9: "bar9.declare" }, files: { "library/bar9.declare": "class Bar9 extends View [ width = 10 ]" } };
  const out2 = await browser.compileTracked("App [ width = 100, height = 100, Bar9 [ ] ]", { ...lib, mainId: "x.declare" });
  assert.ok(out2.source !== null, out2.report);
  assert.deepEqual(out2.closure.entries.map((e) => e.id).sort(), ["library/bar9.declare", "x.declare"], "a resolved component is recorded");
  // trackLibrary:false opts library entries back out (a lightweight buffer compile).
  const out3 = await browser.compileTracked("App [ width = 100, height = 100, Bar9 [ ] ]", { ...lib, mainId: "x.declare", trackLibrary: false });
  assert.ok(out3.source !== null, out3.report);
  assert.deepEqual(out3.closure.entries.map((e) => e.id), ["x.declare"], "trackLibrary:false excludes the component");
});

await test("browser default library: setDefaultLibrary removes the per-call obligation", async () => {
  const browser = await import("../bundles/declare-compiler.js");
  // Without a registered library, a bare library tag fails to resolve …
  assert.equal((await browser.compile("App [ width = 100, height = 100, Zed9 [ ] ]")).source, null);
  // … after ONE registration, the same call — no files/manifest riding it — compiles.
  browser.setDefaultLibrary({ manifest: { Zed9: "zed9.declare" }, files: { "library/zed9.declare": "class Zed9 extends View [ width = 30 ]" } });
  const r = await browser.compile("App [ width = 100, height = 100, Zed9 [ ] ]");
  assert.ok(r.source !== null, r.report);
  // An EXPLICIT files/manifest still wins over the default.
  const explicit = await browser.compile("App [ width = 100, height = 100, Zed9 [ ] ]", { files: {}, manifest: {} });
  assert.equal(explicit.source, null, "explicit (empty) library overrides the default");
});

await test("include resolution agrees across hosts: a `..` path names the SAME file on Node and in the browser", async () => {
  // The two hosts must resolve an include identically — that is the whole claim
  // behind "the dev server and a static host differ only in transport". They did
  // not, for one shape: the browser keyed an app's own includes relative to the
  // PROGRAM (originDir ""), so a leading `..` had nothing to pop and was silently
  // DROPPED — `../shared/x.declare` became `shared/x.declare` and 404'd beside the
  // program, while Node resolved it correctly one directory up. Fixed by keying
  // browser canonicals DEPLOY-relative (the shape prewarm already wrote), which
  // gives the normalizer a real segment to pop.
  const { fetchHost } = await import("../bundles/declare-compiler.js");
  const { nodeIncludeHost } = await import("../compiler/dist/include-node.js");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const nodePath = await import("node:path");

  const root = tempDir("declare-dotdot-");
  try {
    mkdirSync(nodePath.join(root, "apps/prog"), { recursive: true });
    mkdirSync(nodePath.join(root, "apps/shared"), { recursive: true });
    writeFileSync(nodePath.join(root, "apps/shared/x.declare"), "class X extends View [ ]\n");

    const viaNode = await nodeIncludeHost(nodePath.join(root, "library"))
      .resolve(nodePath.join(root, "apps/prog"), "../shared/x.declare");

    // the same tree, read the way a browser reads it: over the transport
    const asked = [];
    const viaBrowser = await fetchHost({
      origins: { distro: "https://distro/" },
      fetchImpl: async (url) => {
        const rel = String(url).replace("https://distro/", "");
        asked.push(rel);
        const abs = nodePath.join(root, rel);
        if (!existsSync(abs)) return { ok: false };            // a real miss, not a stub bug
        return { ok: true, text: async () => readFileSync(abs, "utf8") };
      },
    }).resolve("apps/prog", "../shared/x.declare");

    assert.ok(viaNode, "the Node host resolves ../shared/x.declare");
    assert.ok(viaBrowser, "the browser host resolves ../shared/x.declare — a swallowed `..` means it looked beside the program");
    assert.equal(viaBrowser.canonical, "apps/shared/x.declare", "deploy-relative canonical, the shape prewarm writes");
    assert.equal(nodePath.relative(root, viaNode.canonical).split(nodePath.sep).join("/"), viaBrowser.canonical,
      "both hosts name the SAME file");
    assert.equal(viaNode.source, viaBrowser.source, "…and hand back the same bytes");
    assert.ok(asked.includes("apps/shared/x.declare"), `the browser asked for the right URL (asked: ${asked.join(", ")})`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test("$provide reaches the fetch host: a Control program compiles in-browser, FocusRing and all", async () => {
  // The $provide rules (library/autoincludes.json) splice a component the program
  // never names: FocusRing whenever anything descends from Control, Tooltip
  // whenever `tooltipLabel` is used. compile.ts reached the host for those through a LOCAL
  // CAST that declared resolveLibrary synchronous — so when the include seam went
  // async the cast lied, `lib` was a Promise, `lib.canonical` undefined, and
  // `libSources.push(lib.source)` pushed undefined. The component was silently
  // never spliced and the compile died with the self-contradicting
  // "unknown class 'FocusRing' — did you mean 'FocusRing'?".
  //
  // It survived the whole conversion because the NODE host answers
  // synchronously — every Node test and every prewarmed artifact was unaffected —
  // and no test had ever compiled a Control-using program through the FETCH host.
  // This is that test.
  const { compile, setDefaultLibrary } = await import("../bundles/declare-compiler.js");
  const { readFileSync, existsSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const root = new URL("../", import.meta.url);           // the distro root, as a URL
  const asked = [];
  // the distro, read off disk — the transport swapped, nothing else
  const diskFetch = async (url) => {
    const rel = String(url).replace("https://distro/", "");
    asked.push(rel);
    const abs = fileURLToPath(new URL(rel, root));
    if (!existsSync(abs)) return { ok: false };
    return { ok: true, text: async () => readFileSync(abs, "utf8") };
  };
  setDefaultLibrary({
    manifest: JSON.parse(readFileSync(fileURLToPath(new URL("library/autoincludes.json", root)), "utf8")),
    origins: { distro: "https://distro/" }, fetchImpl: diskFetch,
  });
  try {
    const r = await compile(`App [ width = 200, height = 100, s: Switch [ ] ]`);
    assert.notEqual(r.source, null, "a Switch program must compile through the fetch host: " + r.report);
    assert.match(r.source, /class FocusRing/, "$provide spliced FocusRing's source, not `undefined`");
    assert.ok(asked.includes("library/focusring.declare"), `the host actually read it (asked: ${asked.join(", ")})`);
  } finally {
    setDefaultLibrary({ manifest: {} });                 // don't leak the default into later tests
  }
});

await test("the fetch host never memoizes a MISS: one blocked request does not poison the page", async () => {
  // Library sources are cached for the life of the page (immutable under
  // BUILD_ID). Caching a FAILURE the same way made one dropped request permanent:
  // every later compile re-read the null, the component stayed unresolvable, and
  // a live-edit loop kept failing with no retry and nothing on screen to explain
  // it. Same rule as compiler-client's loadCompiler — a failure is not an answer
  // worth keeping.
  const { compile, setDefaultLibrary, clearLibraryCache } = await import("../bundles/declare-compiler.js");
  const { readFileSync, existsSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const root = new URL("../", import.meta.url);
  clearLibraryCache();     // the cache is page-lifetime state; an earlier test may have warmed it
  let blockOnce = true;                                  // one blip, then the network is fine
  const fetchImpl = async (url) => {
    const rel = String(url).replace("https://distro/", "");
    if (rel.endsWith("switch.declare") && blockOnce) { blockOnce = false; return { ok: false }; }
    const abs = fileURLToPath(new URL(rel, root));
    if (!existsSync(abs)) return { ok: false };
    return { ok: true, text: async () => readFileSync(abs, "utf8") };
  };
  setDefaultLibrary({
    manifest: JSON.parse(readFileSync(fileURLToPath(new URL("library/autoincludes.json", root)), "utf8")),
    origins: { distro: "https://distro/" }, fetchImpl,
  });
  try {
    const src = `App [ width = 200, height = 100, s: Switch [ ] ]`;
    const first = await compile(src);
    assert.equal(first.source, null, "the blocked request really did fail the first compile");
    const second = await compile(src);
    assert.notEqual(second.source, null,
      "the NEXT compile must recover — a cached miss would keep failing forever: " + second.report);
  } finally {
    clearLibraryCache();
    setDefaultLibrary({ manifest: {} });
  }
});

// ── sources: a runtime service is a class member (KeyListener [ onKeyUp(e) { … } ]) ──

const KEY_DOWN_ARROW = { code: "ArrowDown", key: "ArrowDown", shift: false, ctrl: false, alt: false, meta: false, repeat: false };

// Subscription bodies use `app` — a COMPILE-time resolution (R6) — so these
// route through the full pipeline.
async function compileAndBoot(src) {
  const r = await compile(src, {});
  assert.notEqual(r.source, null, "compiles: " + r.errors.map((e) => e.message).join("; "));
  const app = instantiate(parseProgram(r.source));
  settle();
  // the page's program, as a browser mounts it: the keyboard goes to the
  // top-level program while nothing is focused
  const { Focus } = await import("../runtime/dist/index.js");
  Focus.setRoot(app);
  return app;
}

await test("sources: a Keys member wires at init and unsubscribes at discard", async () => {
  const { Keys } = await import("../runtime/dist/index.js");
  const app = await compileAndBoot(`App [ width = 100, height = 100, n: number = 0,
    nav: KeyListener [ onKeyUp(e: KeyEvent) { if (e.key == "ArrowDown") app.n = app.n + 1 } ],
    ]`);
  Keys.keyUp(KEY_DOWN_ARROW);
  assert.equal(app.n, 1, "the handler ran with the KeyEvent payload");
  app.discard();
  Keys.keyUp(KEY_DOWN_ARROW);
  assert.equal(app.n, 1, "discard unsubscribed — a torn-down subtree hears nothing");
});

await test("sources: fan-out is by INSTANCE — two Keys members both hear the keyboard", async () => {
  const { Keys } = await import("../runtime/dist/index.js");
  const app = await compileAndBoot(`App [ width = 100, height = 100, a: number = 0, b: number = 0,
    k1: KeyListener [ onKeyDown(e: KeyEvent) { app.a = app.a + 1 } ],
    k2: KeyListener [ onKeyDown(e: KeyEvent) { app.b = app.b + 1 } ],
    ]`);
  Keys.keyDown(KEY_DOWN_ARROW);
  assert.equal(app.a, 1, "first listener");
  assert.equal(app.b, 1, "second — which is why a menu, a dialog, and a menubar can all listen");
});

await test("sources: nothing subscribes for a handler nobody declared", async () => {
  const { Keys } = await import("../runtime/dist/index.js");
  const app = await compileAndBoot(`App [ width = 100, height = 100, n: number = 0,
    quiet: KeyListener [ ],
    ]`);
  Keys.keyDown(KEY_DOWN_ARROW);   // must not throw: an empty source is inert
  assert.equal(app.n, 0, "pay-per-use, like every other member");
});

await test("sources: a handler the source does not call is warned of — it never fires", async () => {
  const r = await compile(`App [ width = 100, height = 100, k: KeyListener [ onWheel(e: WheelEvent) { } ] ]`, {});
  assert.notEqual(r.source, null, r.errors.map((e) => e.message).join("; "));
  assert.ok(r.warnings.some((e) => /KeyListener has no 'onWheel' event/.test(e.message)), r.warnings.map((e) => e.message).join("\n"));
});

await test("sources: the keyboard is a KeyListener member and a callable Keyboard service", async () => {
  const r = await compile(`App [ width = 100, height = 100,
    down: boolean = false,
    k: KeyListener [ onKeyDown(e: KeyEvent) { app.down = Keyboard.isDown("Space") } ],
    ]`, {});
  assert.notEqual(r.source, null, "ask AND listen in one program: " + r.errors.map((e) => e.message).join("; "));
});

await test("sources: a source member does not collide with `<->` lexing", async () => {
  const r = await compile(`App [ width = 100, height = 100,
    d: Dataset { { "title": "x" } },
    card: View [ datapath = { app.d.value }, f: TextInput [ accessibilityLabel = "Title", value <-> :title ] ],
    nav: KeyListener [ onKeyUp(e: KeyEvent) { app.d.set(["title"], e.key) } ],
    ]`, {});
  assert.notEqual(r.source, null, "the two-way arrow still lexes: " + r.errors.map((e) => e.message).join("; "));
});

// ── typed bodies: TS syntax is checked, then STRIPPED for emission ───────────

// ── interaction intrinsics: hovered/pressed (interaction.ts) ─────────────────

await test("a computed dataset is worked out once for a handler's writes, however many reads follow them", async () => {
  const app = buildProgram(await compiled(`script { let made = 0; function make(k: number): number { made = made + 1; return k } function count(): number { return made } }
App [ width = 100, height = 100, k: number = 1, z: number = 0, double: number = { app.k * 2 }, made(): number { return count() },
  d: Dataset [ schema = [ v: number ], contents = { { v: make(app.k) } } ],
  loop(): number { app.k = app.k + 1; let last = 0; for (let i = 0; i < 20; i++) { app.z = i; last = app.double }; return last + app.d.value.v } ]`));
  settle();
  const before = app.made();
  assert.equal(app.loop(), 4 + 2, "what the handler reads is current");
  assert.equal(app.made() - before, 1, "worked out once in the handler");
  settle();
  assert.equal(app.made() - before, 1, "and not again as it settles");
});

await test("a computed dataset that throws as a handler reads is asked again by the next read, and reported by the settle", async () => {
  const app = buildProgram(await compiled(`script { function f(k: number): number { if (k == 2) { throw new Error("bad k") } return k * 10 } }
App [ width = 100, height = 100, k: number = 1, z: number = 0,
  d: Dataset [ schema = [ v: number ], contents = { { v: f(app.k) } } ],
  look(): string { try { return "" + app.d.value.v } catch (e) { return "throws" } },
  go(): string { app.k = 2; const first = app.look(); app.z = 7; return first + ", " + app.look() } ]`));
  settle();
  const said = [], was = console.error; console.error = (...a) => { said.push(a.join(" ")); };
  try {
    assert.equal(app.go(), "throws, throws", "never the old value as if it were current");
    assert.throws(() => settle(), /bad k/);
  } finally { console.error = was; }
  assert.ok(said.some((l) => /Dataset\.contents/.test(l) && /bad k/.test(l)), "named: " + said.join(" | "));
  app.k = 3; settle();
  assert.equal(app.d.value.v, 30);
});

await test("hovered: runs once what moved has settled — many layouts landing in turn are not a cycle", async () => {
  const n = 150;   // (past the settle's limit of 100 runs of one rule)
  const boxes = Array.from({ length: n }, (_, i) => `v${i}: View [ width = 400,
    layout: WrappingLayout [ spacing = { ${i === 0 ? "app.seed" : `app.v${i - 1}.b.x - 9`} } ],
    a: View [ width = 10, height = 2 ], b: View [ width = 10, height = 2 ] ]`).join(",\n");
  const app = buildProgram(await compiled(`App [ width = 400, height = 400, seed: number = 1,\n${boxes} ]`));
  app.pointerHovering = true; app.pointerX = 5; app.pointerY = 1; settle();
  assert.equal(app.v149.hovered, true);
  app.seed = 7; settle();
  assert.equal(app.v149.b.x, 17 + 149, "each layout after the one it reads");
  assert.equal(app.v149.hovered, true);
});

await test("hovered: the hit chain — leaf and ancestors, updated by pointer writes", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hb: boolean = { this.b.hovered },
    b: View [ x = 50, y = 50, width = 60, height = 40,
        t: Text [ x = 10, y = 10, text = "hi" ] ],
    ]`));
  app.pointerHovering = true; settle();
  assert.equal(app.hb, false, "no pointer yet");
  app.pointerX = 60; app.pointerY = 60; settle();
  assert.equal(app.hb, true, "chain includes b (leaf is the Text inside)");
  app.pointerX = 5; app.pointerY = 5; settle();
  assert.equal(app.hb, false, "moved off");
});

await test("hovered: the walk passes over subtrees the point misses, yet a child outside its parent's box still hits, and a view that moves or joins under a resting pointer is hovered", async () => {
  const app = buildProgram(await compiled(`App [ width = 400, height = 300,
    bx: number = 300, extra: boolean = false,
    hOver: boolean = { this.box.out.hovered },
    hMoved: boolean = { this.mover.hovered },
    hJoined: boolean = { this.extra ? this.late.hovered : false },
    box: View [ x = 20, y = 20, width = 40, height = 40,
        out: View [ x = 100, y = 0, width = 30, height = 30 ] ],
    mover: View [ x = { app.bx }, y = 200, width = 40, height = 40 ],
    late: View [ visible = { app.extra }, x = 250, y = 100, width = 30, height = 30 ],
    ]`));
  app.pointerHovering = true;
  app.pointerX = 130; app.pointerY = 30; settle();
  assert.equal(app.hOver, true, "a child drawn past its parent's box is hit there");
  app.pointerX = 210; app.pointerY = 210; settle();
  assert.equal(app.hMoved, false, "nothing under the pointer yet");
  app.bx = 200; settle();
  assert.equal(app.hMoved, true, "the view moved under the resting pointer: hovered");
  app.pointerX = 260; app.pointerY = 110; settle();
  app.extra = true; settle();
  assert.equal(app.hJoined, true, "a view shown under the resting pointer: hovered");
});

await test("hovered: occlusion — a covering view suppresses the chain; pointerEvents none falls through", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hb: boolean = { this.b.hovered },
    glassOn: boolean = true,
    b: View [ x = 50, y = 50, width = 60, height = 40 ],
    glass: View [ width = 200, height = 200, visible = { parent.glassOn } ],
    ]`));
  app.pointerHovering = true; app.pointerX = 60; app.pointerY = 60; settle();
  assert.equal(app.hb, false, "glass over b: b is not on the chain");
  app.glass.pointerEvents = "none"; settle();
  assert.equal(app.hb, true, "pointer-transparent glass: the walk falls through");
  app.glass.pointerEvents = ""; app.glassOn = false; settle();
  assert.equal(app.hb, true, "invisible glass never hits");
});

await test("pressed: down arms the chain snapshot; drag-off releases; drag-back re-arms; up clears", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    pb: boolean = { this.b.pressed },
    b: View [ x = 50, y = 50, width = 60, height = 40 ],
    ]`));
  app.pointerHovering = true; app.pointerX = 60; app.pointerY = 60; settle();
  app.pointerDown = true; settle();
  assert.equal(app.pb, true, "pressed on down over b");
  app.pointerX = 5; settle();
  assert.equal(app.pb, false, "dragged off — releases (platform rule)");
  app.pointerX = 60; settle();
  assert.equal(app.pb, true, "dragged back — re-arms");
  app.pointerDown = false; settle();
  assert.equal(app.pb, false, "up clears");
});

await test("hovered: geometry moving under a STATIONARY pointer re-fires (the walk's reads are deps)", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hb: boolean = { this.b.hovered },
    b: View [ x = 50, y = 50, width = 60, height = 40 ],
    ]`));
  app.pointerHovering = true; app.pointerX = 60; app.pointerY = 60; settle();
  assert.equal(app.hb, true);
  app.b.x = 150; settle();                       // the view leaves; the pointer never moved
  assert.equal(app.hb, false, "the chain re-derived from the geometry change alone");
  app.b.x = 50; settle();
  assert.equal(app.hb, true, "and back");
});

await test("interaction on touch: no hover, but pressed works while down", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hb: boolean = { this.b.hovered },
    pb: boolean = { this.b.pressed },
    b: View [ x = 50, y = 50, width = 60, height = 40 ],
    ]`));
  app.pointerHovering = false;                           // a touch has no hover
  app.pointerX = 60; app.pointerY = 60; settle();
  assert.equal(app.hb, false, "no hover on touch");
  app.pointerDown = true; settle();
  assert.equal(app.pb, true, "touch press holds");
  app.pointerDown = false; settle();
  assert.equal(app.pb, false);
});

await test("hovered: an ignoreClip child hits OUTSIDE its clipping parent's box (the resize-halo shape)", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hh: boolean = { this.win.halo.hovered },
    hw: boolean = { this.win.hovered },
    win: View [ x = 50, y = 50, width = 60, height = 40, clip = true,
        halo: View [ ignoreClip = true, x = -10, y = -10, width = 80, height = 60 ] ],
    ]`));
  app.pointerHovering = true;
  app.pointerX = 45; app.pointerY = 45; settle();   // outside win's box, inside the halo's reach
  assert.equal(app.hh, true, "the opted-out chrome still hits beyond the clip");
  assert.equal(app.hw, true, "its parent is on the chain");
  app.pointerX = 30; app.pointerY = 30; settle();   // outside both
  assert.equal(app.hh, false);
});

await test("hovered/pressed under the PAGE scroll — the walk's transform carries the scroll term", async () => {
  // The scroll-blind-walk bug (measured 2026-07-30): app.pointerX/Y are
  // viewport coordinates — the root's FRAME — while children sit in content
  // coordinates. The transform adds the scroll back per level; every view
  // below the fold presses where it PAINTS, and ignoreScroll chrome (which
  // rides the frame) keeps hitting at its unshifted place.
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hd: boolean = { this.deep.hovered },
    pd: boolean = { this.deep.pressed },
    hbar: boolean = { this.bar.hovered },
    bar: View [ ignoreScroll = true, width = 200, height = 20 ],
    deep: View [ x = 50, y = 900, width = 60, height = 40 ],
    ]`));
  app.pointerHovering = true; app.scrollY = 880; settle();
  app.pointerX = 60; app.pointerY = 40; settle();       // viewport 40 = content 920 → inside deep
  assert.equal(app.hd, true, "a below-the-fold view hovers at its painted position");
  app.pointerDown = true; settle();
  assert.equal(app.pd, true, "and presses there");
  app.pointerDown = false; settle();
  app.pointerX = 60; app.pointerY = 10; settle();       // on the fixed bar, page still scrolled
  assert.equal(app.hbar, true, "ignoreScroll chrome hits at its frame position");
  assert.equal(app.hd, false, "content a scroll away does not");
  app.scrollY = 0; settle();                            // scroll home under a stationary pointer
  assert.equal(app.hbar, true, "chrome unmoved");
});

await test("hovered: scrolling under a STATIONARY pointer re-fires (the offset is a dependency)", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hd: boolean = { this.deep.hovered },
    deep: View [ x = 50, y = 250, width = 60, height = 40 ],
    ]`));
  app.pointerHovering = true; app.pointerX = 60; app.pointerY = 100; settle();
  assert.equal(app.hd, false, "below the fold, unscrolled");
  app.scrollY = 170; settle();                          // content 270 slides under the pointer
  assert.equal(app.hd, true, "the scroll alone re-derived the chain");
});

await test("hovered in a scrolled PANE — frame-space at every level, and the pane bounds its subtree", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    hi: boolean = { this.pane.inner.hovered },
    pane: View [ x = 20, y = 20, width = 100, height = 100, scrolls = y,
        inner: View [ x = 0, y = 400, width = 100, height = 40 ],
        tall: View [ x = 0, y = 800, width = 100, height = 10 ] ],
    ]`));
  app.pointerHovering = true;
  app.pointerX = 60; app.pointerY = 50; settle();       // pane-frame (40,30); content 30 → nothing
  assert.equal(app.hi, false, "unscrolled: inner is 400px down the pane's content");
  app.pane.scrollY = 390; settle();                     // content 30+390 = 420 → inside inner
  assert.equal(app.hi, true, "scrolled: inner hovers where it paints, inside the pane's frame");
  app.pointerX = 60; app.pointerY = 140; settle();      // below the pane's frame (h=100)
  assert.equal(app.hi, false, "the pane bounds its subtree at its frame — no hits past the edge");
});

await test("viewAt/containsPoint keep the CONTENT-space contract at any scroll (the drag pairing)", async () => {
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    deep: View [ x = 50, y = 900, width = 60, height = 40 ],
    ]`));
  app.scrollY = 880; settle();
  // Drag events carry root-CONTENT coordinates; viewAt takes exactly those.
  assert.equal(app.viewAt(60, 920), app.deep, "viewAt answers in content space, scrolled");
  assert.equal(app.deep.containsPoint(60, 920), true, "containsPoint agrees");
  assert.equal(app.viewAt(60, 40), null, "the content point 40 is above the fold's content — not the view");
});

await test("explainHit narrates WHY a point resolved — the walk's own decisions, not a second walk", async () => {
  // `viewAt` answers WHAT, which is enough when the answer is right and useless
  // when it is wrong. Every interaction bug of the 2026-07 run was a
  // disagreement between where a view PAINTS and where the walk THINKS it is,
  // and each was diagnosed by inference from outside because nothing could be
  // asked directly. The narration instruments THE walk, so it can never drift
  // from the router's real answer — and being backend-neutral, it is the same
  // answer over the DOM bridge, the canvas host, and the native `eval`.
  const { explainHit } = await import("../runtime/dist/inspect.js");
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    box:  View [ x = 20, y = 20, width = 100, height = 100 ],
    gone: View [ x = 40, y = 40, width = 40, height = 40, visible = false ],
    dot:  View [ x = 40, y = 40, width = 40, height = 40, pointerEvents = none ],
    ]`));
  settle();
  const r = explainHit(app, 50, 50);
  // the pointer-transparent dot and the invisible sibling are both SKIPPED, each
  // saying which rule did it — that is the homepage cursor-dot bug, askable
  assert.match(r.steps.map((s) => `${s.path} ${s.why}`).join("\n"), /dot.*pointerEvents/);
  assert.match(r.steps.map((s) => `${s.path} ${s.why}`).join("\n"), /gone.*visible = false/);
  assert.equal(r.hit, "app.box", "…and the point lands on the box beneath them");
  // and it agrees with the router's own answer, always
  assert.equal(r.hit, "app." + (app.viewAt(50, 50) === app.box ? "box" : "?"),
    "the narration and viewAt cannot disagree — they are one walk");
});

await test("rootOrigin + the focus follower: geometry is scroll-true (ONE WALK, everywhere)", async () => {
  // The scroll-blind focus ring (found 2026-07-31): the follower hand-summed
  // ancestor x/y, so a control inside a scrolled pane wore its ring a full
  // scrollY away. Both now ride interaction.ts's walk: an intermediate pane's
  // scroll subtracts (the control moved on screen), the root's own scroll adds
  // back (ring and control share the root's content space) — and the scroll
  // read is a DEPENDENCY, so scrolling re-fires the follower live.
  const app = buildProgram(await compiled(`App [ width = 200, height = 300,
    pane: View [ x = 20, y = 30, width = 160, height = 200, scrolls = y,
        deep: View [ x = 10, y = 400, width = 60, height = 24 ] ],
    ]`));
  settle();
  assert.deepEqual(app.pane.deep.rootOrigin(), { x: 30, y: 430 }, "unscrolled: plain accumulation");
  app.pane.scrollY = 380; settle();
  assert.deepEqual(app.pane.deep.rootOrigin(), { x: 30, y: 50 }, "the pane's scroll moved it on screen");
  const seen = [];
  const off = Focus.onGeometry((g) => seen.push({ x: g.x, y: g.y, scroller: g.scroller, homeX: g.homeX, homeY: g.homeY }));
  app.pane.deep.focusable = true;
  Focus.focus(app.pane.deep);
  settle();
  assert.deepEqual({ x: seen.at(-1).x, y: seen.at(-1).y }, { x: 30, y: 50 }, "the ring lands where the control is SEEN");
  app.pane.scrollY = 300; settle();
  assert.deepEqual({ x: seen.at(-1).x, y: seen.at(-1).y }, { x: 30, y: 130 }, "…and follows the scroll live (tracked read)");
  // the TRAVEL facts: the nearest scroller is the home; home coords are the
  // scroller's CONTENT space — independent of its own scroll offset, so a
  // traveled (platform-carried) indicator needs no re-derive per scroll tick
  assert.equal(seen.at(-1).scroller, app.pane, "the travel home is the nearest scroller");
  assert.deepEqual({ x: seen.at(-1).homeX, y: seen.at(-1).homeY }, { x: 10, y: 400 }, "home coords are content-space");
  off();
  Focus.blur();
});

await test("focus geometry: the view that lost focus pushes no more geometry", async () => {
  // The follower was built for each focus and never kept, so none was ever
  // disposed: every view that had held focus went on reporting where it was,
  // and the ring answered each — with paintsIn, a settle that never closed.
  Focus.reset();
  const app = buildProgram(await compiled(`App [ width = 200, height = 200,
    a: View [ x = 10, y = 10, width = 40, height = 20, focusable = true ],
    b: View [ x = 10, y = 60, width = 40, height = 20, focusable = true ],
    ]`));
  Focus.setRoot(app);
  settle();
  const seen = [];
  const off = Focus.onGeometry((g) => seen.push(g.view));
  Focus.focus(app.a); settle();
  Focus.focus(app.b); settle();
  seen.length = 0;
  app.a.x = 30; settle();
  assert.equal(seen.includes(app.a), false, "moving the view that lost focus pushes nothing");
  app.b.x = 30; settle();
  assert.equal(seen.at(-1), app.b, "the focused view still does");
  off();
  Focus.blur();
});

await test("hovered/pressed are read-only intrinsics: declaring or setting one is refused", async () => {
  const decl = await compile(`App [ width = 1, height = 1, v: View [ hovered: boolean = false ] ]`, {});
  assert.equal(decl.source, null);
  assert.match(decl.errors.map((e) => e.message).join("\n"), /built-in read-only intrinsic/);
  const set = await compile(`App [ width = 1, height = 1, v: View [ pressed = true ] ]`, {});
  assert.equal(set.source, null, "a set is refused too");
});

await test("typed bodies: `as` casts typecheck, are stripped from the emitted source, and run", async () => {
  const src = `class G extends View [ value: string = "", pick(v: object) { this.value = v } ]
class R extends View [ choice: string = "",
    on: boolean = { (parent as G).value == choice },
    onClick() { (parent as G).pick(choice) },
    width = 20, height = 20,
    ]
App [ width = 200, height = 200,
    g: G [ value = "a", R [ choice = "a" ], R [ choice = "b" ] ],
    ]`;
  const r = await compile(src, { typecheck: true });
  assert.notEqual(r.source, null, "compiles + typechecks: " + r.errors.map((e) => e.message).join("; "));
  assert.ok(!r.source.includes(" as G"), "the cast is stripped from the emitted source");
  const app = instantiate(parseProgram(r.source));
  settle();
  assert.equal(app.g.children[0].on, true, "the stripped constraint evaluates against the real parent");
  assert.equal(app.g.children[1].on, false);
  app.g.children[1].onClick();
  settle();
  assert.equal(app.g.children[1].on, true, "the stripped handler call reaches the parent's method");
  assert.equal(app.g.children[0].on, false);
});

await test("typed bodies: a cast against a WRONG type is still a type error (the point of keeping types)", async () => {
  const src = `class G extends View [ value: string = "" ]
App [ width = 100, height = 100,
    g: G [ v: View [ width = { (parent as G).nope * 2 } ] ],
    ]`;
  const r = await compile(src, { typecheck: true });
  assert.equal(r.source, null);
  assert.match(r.errors.map((e) => e.message).join("\n"), /nope/);
});

await test("typed bodies: a cast SHARING a body with a :path island strips and runs (island-aware slice)", async () => {
  const src = `App [ width = 200, height = 200,
    d: Dataset { { "tags": ["a", "b"], "n": "5", "meta": { "kind": "pin" } } },
    card: View [ datapath = { app.d.value },
        t: Text [ text = { (:tags as string[]).join(" · ") } ],
        u: Text [ text = { (:n as string) + "!" } ],
        m: Text [ text = { (:meta as { kind: string }).kind } ],
        ],
    ]`;
  const r = await compile(src, { typecheck: true });
  assert.notEqual(r.source, null, "compiles + typechecks: " + r.errors.map((e) => e.message).join("; "));
  assert.ok(!r.source.includes(" as string"), "the casts are stripped from the emitted source");
  assert.ok(!r.source.includes(" as {"), "the object-type cast is stripped too");
  assert.ok(r.source.includes(`this.$data(["tags"])`), "the datapath island lowers to its emitted plan");
  const app = instantiate(parseProgram(r.source));
  settle();
  assert.equal(app.card.t.text, "a · b", "array cast beside an island evaluates");
  assert.equal(app.card.u.text, "5!", "primitive cast beside an island evaluates");
  assert.equal(app.card.m.text, "pin", "a cast TYPE containing a colon does not confuse the island scan");
});

// A body is TypeScript: annotations, generics, local types and the constructs
// TypeScript compiles (an enum, a class) are written as TypeScript writes
// them — checked, then stripped or compiled before the body runs.
await test("typed bodies: annotations, generics, local types, enums and classes are TypeScript as written", async () => {
  const cases = [
    [`t: Text [ text = { [1,2].map((x: number) => x + 1).join(":") } ]`, (a) => a.t.text, "2:3"],
    [`t: Text [ text = { (<T,>(x: T): T => x)("hi") } ]`, (a) => a.t.text, "hi"],
    [`t: Text [ text = { ((x?: number) => "" + (x ?? 0))() } ]`, (a) => a.t.text, "0"],
    [`n: number = 0, onInit() { const k: number = 2; type K = { v: number }; const o: K = { v: k }; n = o.v }`, (a) => a.n, 2],
    [`n: number = 0, onInit() { enum E { A = 3, B } n = E.B }`, (a) => a.n, 4],
    [`n: number = 0, onInit() { class C { private x: number; constructor(public y: number) { this.x = y * 2 } get v(): number { return this.x } } n = new C(5).v }`, (a) => a.n, 10],
  ];
  for (const [members, read, want] of cases) {
    const src = `App [ width=1, height=1, ${members} ]`;
    const r = await compile(src, {});
    assert.notEqual(r.source, null, src + " — " + r.errors.map((e) => e.message).join("; "));
    const app = instantiate(parseProgram(r.source));
    settle();
    assert.equal(read(app), want, src);
    app.discard();
  }
});

await test("typed bodies: TypeScript's optional marker is never read as a datapath, and a datapath ternary still is", async () => {
  const r = await compile(`App [ width=1, height=1, d: Dataset { { "on": true, "title": "T" } },
    w: View [ datapath = { app.d.value }, t: Text [ text = { :on ? :title : "—" } ] ],
    n: number = 0, onInit() { const f = function (a?:number):number { return a ?? 7 }; n = f() } ]`, {});
  assert.notEqual(r.source, null, r.errors.map((e) => e.message).join("; "));
  const app = instantiate(parseProgram(r.source));
  settle();
  assert.equal(app.w.t.text, "T");
  assert.equal(app.n, 7);
  app.discard();
});

await test("typed bodies: casts beside islands in a STATEMENT body (handler) strip and run", async () => {
  const src = `App [ width = 200, height = 200,
    picked: string = "",
    pick(v: object) { this.picked = v },
    d: Dataset { { "title": "hello", "n": 3 } },
    card: View [ datapath = { app.d.value },
        onClick() { const t = (:title satisfies string)!; app.pick(t + "/" + (:n as number).toFixed(0)) },
        ],
    ]`;
  const r = await compile(src, { typecheck: true });
  assert.notEqual(r.source, null, "compiles + typechecks: " + r.errors.map((e) => e.message).join("; "));
  assert.ok(!r.source.includes("satisfies"), "satisfies is stripped");
  assert.ok(!r.source.includes(" as number"), "the cast is stripped");
  const app = instantiate(parseProgram(r.source));
  settle();
  app.card.onClick();
  settle();
  assert.equal(app.picked, "hello/3", "the stripped statement body runs against live data");
});

// ── static extraction (static-html.ts + headless.ts — docs/system-design/capabilities.md §4–5) ──
// The program EXECUTES headlessly to its t=0 snapshot (the real runtime, no
// pixels) and the settled tree serializes by CLASS SEMANTICS, no heuristics.

await test("extractStatic: class semantics as HTML — markdown, computed text, visibility, image", async () => {
  const src = `App [
  fill = 0xffffff,
  m: Markdown [ width = 400, text = """
# Title

Body with **bold** and [a link](https://x.example/).

- one
- two
""" ],
  n: number = 3,
  t: Text [ y = 300, text = { "count: " + n } ],
  ghost: Text [ y = 330, visible = false, text = "never emitted" ],
  i: Image [ y = 360, width = 10, height = 10, source = "pic.png" ],
  ]`;
  const out = await extractStatic(src);
  assert.equal(out.report, "", "a clean compile — extraction carries the dual-form diagnostics");
  assert.equal(out.html,
    '<h1>Title</h1>\n' +
    '<p>Body with <strong>bold</strong> and <a href="https://x.example/">a link</a>.</p>\n' +
    '<ul><li>one</li><li>two</li></ul>\n' +
    '<p>count: 3</p>\n' +           // the { } body EVALUATED — content is the settled value
    '<img src="pic.png">');          // and ghost (visible=false) emitted nothing
});

await test("extractStatic: a closed overlay gives its links, and nothing else, as a <nav>", async () => {
  // A site's nav menu is how its pages are reached: the destinations in a closed
  // menu are the page's links as much as one on the page, while what the menu
  // shows when open is not the page's text.
  const src = `App [
  t: Text [ text = "page" ],
  menu: Floating [
    Text [ text = "a heading inside" ],
    Text [ link = "https://x.example/why", text = "Why" ],
    Text [ link = "https://x.example/faq", text = "FAQ" ]
    ]
  ]`;
  const out = await extractStatic(src);
  assert.equal(out.report, "");
  assert.equal(out.html, '<p>page</p>\n<nav><a href="https://x.example/why"><p>Why</p></a>\n<a href="https://x.example/faq"><p>FAQ</p></a></nav>');
});

await test("extractStatic: the environment vector selects content (responsive constraints)", async () => {
  // Geometry leaks into CONTENT through responsive constraints — the viewport
  // is an explicit parameter (DEFAULT_ENV = 1200×800), not an accident.
  const src = `App [ r: Text [ text = { app.hostWidth < 600 ? "compact" : "wide" } ] ]`;
  assert.equal((await extractStatic(src)).html, "<p>wide</p>");
  assert.equal((await extractStatic(src, { env: { hostWidth: 400 } })).html, "<p>compact</p>");
});

await test("extractStatic: replication runs headlessly — every row's content lands", async () => {
  const src = `App [
  d: Dataset { { "rows": [ { "t": "alpha" }, { "t": "beta" }, { "t": "gamma" } ] } },
  list: View [ datapath = { app.d.value },
    Text [ datapath = :rows[], text = { :t } ] ],
  ]`;
  assert.equal((await extractStatic(src)).html, "<p>alpha</p>\n<p>beta</p>\n<p>gamma</p>");
});

await test("extractStatic: HTMLText serializes through the same block model; a TextInput is not content", async () => {
  const out = await extractStatic(`App [
  h: HTMLText [ width = 300, html = "<h2>Sub</h2><p>body</p>" ],
  f: TextInput [ y = 200, width = 120, value = "draft" ],
  ]`);
  assert.equal(out.html, "<h2>Sub</h2>\n<p>body</p>");
});

await test("extractStatic: a compile failure yields html null and the rendered report", async () => {
  const out = await extractStatic("App [ v: Txet [ ] ]");
  assert.equal(out.html, null);
  assert.match(out.report, /Txet/);
});

await test("extractStatic: openURL(to) in an activation handler wraps the subtree in <a href> (capabilities.md §6)", async () => {
  // The navigation SERVICE ACTION, extracted statically from the CALL — a
  // literal target, and a class whose onClick navigates via classroot.url (the
  // library-button pattern), resolved per instance. Only an ACTIVATION handler
  // becomes an anchor; conditionality lives in the VALUE (an empty url → none).
  const src = `
class Nav extends View [ url: string = "",
    onClick() { app.openURL(classroot.url) },
    lbl: Text [ text = { classroot.url } ],
    ]

App [
  home: Text [ text = "Home", onClick() { app.openURL("https://x.example/home") } ],
  a: Nav [ url = "docs/index.declare" ],
  b: Nav [ url = "" ],
  init: Text [ text = "init-nav", onInit() { app.openURL("https://x.example/init") } ],
  plain: Text [ text = "plain" ],
  ]`;
  const out = await extractStatic(src);
  assert.equal(out.report, "");
  assert.equal(out.html,
    '<a href="https://x.example/home"><p>Home</p></a>\n' +      // literal, activation → anchor
    '<a href="docs/index.declare"><p>docs/index.declare</p></a>\n' + // classroot.url read-path, per instance
    // b (url = "") — the value is empty, so no anchor and no content: nothing
    '<p>init-nav</p>\n' +   // onInit is NOT activation → no anchor
    '<p>plain</p>');        // no openURL → plain content
});

await test("extractStatic: heading level inferred from settled type — bigger + bolder than body becomes <hN>", async () => {
  // Revising §5's no-inference rule (2026-07-14): a Text has no declared heading
  // level, so infer it from the rendered type. Two signals decide a CANDIDATE —
  // LARGER than the body copy AND a heading weight (semibold+); level by size
  // rank. The weight gate keeps a big light LEAD a <p>.
  //
  // A candidate must also SAY SOMETHING: a bare figure is not a heading, however
  // it is set. That is not shape polish — the size census shares this predicate,
  // so a 64px "42" left in it would take h1 and push the real heading to h2,
  // which is what it used to do here.
  const src = `App [
  fill = 0xffffff,
  fig: Text [ fontSize = 64, fontWeight = bold, text = "42" ],
  head: Text [ y = 80, fontSize = 40, fontWeight = semibold, text = "The Heading" ],
  lead: Text [ y = 140, fontSize = 40, text = "Large but light — a lead, not a heading." ],
  body: Text [ y = 200, fontSize = 16, text = "Body copy that carries the most characters on the page by a clear margin overall." ],
  ]`;
  const out = await extractStatic(src);
  assert.equal(out.report, "");
  assert.equal(out.html,
    '<p>42</p>\n' +               // a bare figure is not a heading, and takes no rank
    '<h1>The Heading</h1>\n' +    // so the real heading is the document's h1
    '<p>Large but light — a lead, not a heading.</p>\n' + // same 40px but light → weight gate → <p>
    '<p>Body copy that carries the most characters on the page by a clear margin overall.</p>');
});

await test("extractStatic: a headline split across two views is one h1 and an h2, and prose counts as body", async () => {
  // Two failures that shared one cause: levels are keyed by SIZE, so a headline
  // split to carry two treatments resolved to two h1s; and a page whose prose is
  // a rich-text flow had no body copy in the census at all, so chrome set the
  // body size and anything a pixel larger became a heading.
  const src = `App [
  fill = 0xffffff,
  l1: Text [ fontSize = 48, fontWeight = bold, text = "Declare" ],
  l2: Text [ y = 60, fontSize = 48, fontWeight = bold, text = "is a language." ],
  mark: Text [ y = 130, fontSize = 15, fontWeight = semibold, text = "Wordmark" ],
  prose: Markdown [ y = 160, fontSize = 17, text = "Body copy carried by a rich-text flow, which is the page's real body and must anchor the comparison." ],
  ]`;
  const out = await extractStatic(src);
  assert.equal(out.report, "");
  // one h1, then a demotion — never a suppression
  assert.ok(out.html.startsWith('<h1>Declare</h1>\n<h2>is a language.</h2>'), out.html);
  // the flow IS the body at 17px, so the 15px semibold wordmark is chrome. Drop
  // the flow from the census and it becomes the largest thing on the page.
  assert.ok(out.html.includes('<p>Wordmark</p>'), out.html);
});

await test("openURL is a service action, not an attribute — `app.openURL = url` is a type error", async () => {
  // The migration signal for the §6 model: assignment to the method fails to
  // typecheck (the old surface is gone), so a stale program cannot silently ship.
  const out = await extractStatic(`App [ lnk: Text [ text = "t", onClick() { app.openURL = "u" } ] ]`);
  assert.equal(out.html, null);
  assert.match(out.report, /\(to: string\) => void/);
});

await test("settleHeadless: text measures and auto-extents settle without a DOM", async () => {
  // The approximate measurer (headless.ts) is enough to SETTLE any tree —
  // real numbers for auto-extents, deterministic on every host.
  const r = await compile(`App [ t: Text [ text = "hello measured world" ] ]`);
  const app = settleHeadless(r.program);
  try {
    const t = app.children[0];
    assert.ok(t.width > 0 && t.height > 0, `auto-extent computed headless (w ${t.width}, h ${t.height})`);
    assert.equal(app.hostWidth, 1200, "the canonical default viewport");
    assert.equal(app.width, 1200, "the App fills its (synthetic) host");
  } finally {
    app.discard();
  }
});

await test("E-series diagnostics name the fix: bare ident, layout-in-State, dotted member, <-> non-path", async () => {
  // Run-1 findings (evals/reports/2026-07-09-language-learnings.md E-4..E-7): each of these is a wrong
  // program a model ACTUALLY wrote; the diagnostic must state the repair, not
  // just the rule. compile() throws DeclareErrors carrying every message.
  const msg = async (src) => {
    try { const r = await compile(src); return (r.errors ?? []).map((e) => e.message ?? String(e)).join("\n"); }
    catch (e) { return String(e?.message ?? e); }
  };
  // E-5: bare identifier in a value slot → both intents named
  assert.match(await msg(`App [ width=1, height=1, label: string = "x", Text [ text = label ] ]`),
    /write \{ label \} to read it in a constraint, or "label" for the literal text/);
  // E-6: layout swap inside a State → the state rule + both idioms
  assert.match(await msg(`App [ width=1, height=1, layout: SimpleLayout [ axis = x ],
    s: State [ applied = true, layout: SimpleLayout [ axis = y ] ] ]`),
    /a state cannot swap 'SimpleLayout' in/);
  // E-4: dotted member (reach-into-a-child) → own-attributes rule
  assert.match(await msg(`App [ width=1, height=1, t: Text [ text = "x" ],
    s: State [ applied = true, t.opacity = 0.4 ] ]`),
    /a member sets this element's OWN attributes, never a child's/);
  // E-7: two-way arrow to an attribute chain → datapath rule + onInput idiom
  assert.match(await msg(`App [ width=1, height=1, f: TextInput [ accessibilityLabel = "x", value <-> 3 ] ]`),
    /binds a PLACE — a datapath .* or a writable attribute/);
  // E-9 is RETIRED (2026-07-28). Typed parameters and return annotations are
  // language §4's canonical form; the diagnostics pass that refused them had
  // mistaken an unbuilt feature for a rule. They must now COMPILE — and an
  // unresolvable type name is the error instead.
  assert.equal(await msg(`App [ width=1, height=1, f(label: string) { return label } ]`), "");
  assert.equal(await msg(`App [ width=1, height=1, f(): number { return 1 } ]`), "");
  assert.equal(await msg(`App [ width=1, height=1, f(x: number) -> number { return x } ]`), "");
  assert.match(await msg(`App [ width=1, height=1, f(v: Nonsense) { return 1 } ]`),
    /unknown type 'Nonsense' in 'Nonsense'/);
  assert.match(await msg(`App [ width=1, height=1, f(v: number) -> Nonsense { return v } ]`),
    /unknown type 'Nonsense' in 'Nonsense'/);
  // The recognition layer still reports ALL recovered TS-isms in one pass —
  // but a typed signature is no longer one of them, so this program's only
  // remaining diagnostic is the dotted member.
  const multi = await (async () => { const r = await compile(`App [ width=1, height=1,
    f(a: string): number { return 1 },
    t: Text [ text = "x" ],
    s: State [ applied = true, t.opacity = 0.4 ],
  ]`); return r.errors ?? []; })();
  assert.equal(multi.length, 1, "the typed signature is legal; only the dotted member errors");
  assert.match(multi[0].rawMessage ?? multi[0].message,
    /a member sets this element's OWN attributes, never a child's/);
  // E-1 escalation 2: the CSS-interference table names the Declare slot
  assert.match(await msg(`App [ width=1, height=1, v: View [ borderWidth = 1 ] ]`),
    /has no attribute 'borderWidth' — use 'stroke = \{ Stroke\(1,/);
  assert.match(await msg(`App [ width=1, height=1, v: View [ boxShadow = 1 ] ]`),
    /use 'shadow = \{ Shadow\(/);
  // Run-2 finding: a raw :path decl-default names the { } binding form
  assert.match(await msg(`App [ width=1, height=1, r: View [ datapath = :rows[], label: string = :label ] ]`),
    /to seed from data, write a \{ \} default: label: string = \{ :label \}/);
});

await test("location: a schema attr — settable in [ ], writable from handlers, reactive to reads", async () => {
  // The Phase-A pinning tests (location.md §11.3): the DEFAULT RULE's literal form
  // must check (§3 — `App [ location: Location [ address = "home" ] ]`), a handler write must flow, and
  // a constraint reading it must re-derive. Host wiring (seed/echo/history) is
  // chromium-tested (loc-homepage.mjs / loc-viewer.mjs); this pins the
  // language surface those tests stand on.
  const r = await compile(`App [ width = 100, height = 100, location: Location [ address = "home" ],
    why: View [ visible = { app.location.address == "why" } ],
    go: View [ onClick() { app.location.address = "why" } ],
  ]`);
  assert.equal(r.errors.length, 0, "the literal [ ] form checks — location is a schema attr");
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.location.address, "home", "the declared initial (§3 default rule)");
    assert.equal(app.why.visible, false, "derived state follows the initial");
    app.location.address = "why"; // the host's back/forward write and the app's navigate write are the same write
    settle();
    assert.equal(app.why.visible, true, "a location write re-derives every reader");
  } finally {
    app.discard();
  }
});

await test("headingSlug: the one deterministic heading→slug rule (location.md §6)", () => {
  assert.equal(headingSlug("Why a new language, now?"), "why-a-new-language-now");
  assert.equal(headingSlug("Section 3.1: Details"), "section-31-details");
  assert.equal(headingSlug("  trailing space  "), "trailing-space");
  assert.equal(headingSlug("The @name reveal"), "the-name-reveal");
  assert.equal(headingSlug("!!!"), "", "no slug characters ⇒ empty (not an anchor)");
});

await test("@name reveal: heading slugs, named-view priority, -2 suffixes, held intent (location.md §6)", async () => {
  // The Phase-B mechanism, headless (the reveal LOCATES the target; there is no
  // viewport to scroll, so `resolveReveal` returning the name = it resolved). Live
  // scroll on both real backends is chromium-tested (loc-anchor.mjs). resolveReveal
  // re-arms the intent from `location`'s trailing @name on every location CHANGE,
  // fires once the name is in the settled tree, and holds it otherwise.

  // (a) a heading slug resolves; an unknown anchor is HELD (retained intent), not lost.
  const r = await compile(`App [ width = 400, height = 400, location: Location [ address = "home" ],
    md: Markdown [ width = 380, text = "# Intro\\n\\nbody text\\n\\n## Fine Details\\n\\nmore" ],
  ]`);
  assert.equal(r.errors.length, 0);
  const app = settleHeadless(r.program);
  try {
    app.location.address = "home@fine-details"; settle();
    assert.equal(app.$resolveReveal(), "fine-details", "a heading's slug resolves and reveals");
    app.location.address = "home@missing"; settle();
    assert.equal(app.$resolveReveal(), null, "an unknown anchor is held (returns null), not fired");
  } finally { app.discard(); }

  // (b) duplicate REGISTERED names are a compile error (location.md §0.4: the
  //     registry replaces `-2` suffixing for App-tree anchors — a URL breaks
  //     at build, never silently renumbers). Suffixing survives only for
  //     UNREGISTERED names — class-internal anchors, exercised right after.
  const r2 = await compile(`App [ width = 200, height = 200, location: Location [ address = "x" ],
    a: View [ anchor = "sec", width = 10, height = 10 ],
    b: View [ anchor = "sec", width = 10, height = 10 ],
  ]`);
  assert.ok(r2.errors.length > 0, "duplicate registered anchors fail the build");
  assert.ok(r2.errors.some((e) => /declared twice/.test(e.message)), "the error names the duplication");
  const r2b = await compile(`class Spot extends View [ inner: View [ anchor = "sec", width = 5, height = 5 ] ]
App [ width = 200, height = 200, location: Location [ address = "x" ],
    a: Spot [ width = 10, height = 10 ],
    b: Spot [ width = 10, height = 10 ],
  ]`);
  assert.equal(r2b.errors.length, 0, "class-internal anchors don't collide in the registry");
  const app2 = settleHeadless(r2b.program);
  try {
    app2.location.address = "x@sec"; settle();
    assert.equal(app2.$resolveReveal(), "sec", "first instance = the base name (preorder)");
    app2.location.address = "x@sec-2"; settle();
    assert.equal(app2.$resolveReveal(), "sec-2", "second instance = the -2 suffix");
    app2.location.address = "x@sec-3"; settle();
    assert.equal(app2.$resolveReveal(), null, "no third target — held");
    app2.location.address = "x"; settle();
    assert.equal(app2.$resolveReveal(), null, "a location change with no @ cancels the intent");
  } finally { app2.discard(); }

  // (c) collision across kinds: a named view WINS the base name over a same-slug
  //     heading; the heading takes the -2 (views before slugs).
  const r3 = await compile(`App [ width = 400, height = 400, location: Location [ address = "x" ],
    named: View [ anchor = "intro", width = 10, height = 10 ],
    md: Markdown [ width = 380, text = "# Intro\\n\\nbody" ],
  ]`);
  assert.equal(r3.errors.length, 0);
  const app3 = settleHeadless(r3.program);
  try {
    app3.location.address = "x@intro"; settle();
    assert.equal(app3.$resolveReveal(), "intro", "a named view wins the base name");
    app3.location.address = "x@intro-2"; settle();
    assert.equal(app3.$resolveReveal(), "intro-2", "the same-slug heading takes -2 (views before slugs)");
  } finally { app3.discard(); }
});

await test("settleHeadless: network is refused, never initiated — the source lands honestly absent", async () => {
  // capabilities.md §3/§9: headless execution may not INITIATE a live request.
  // An onInit fetch against an absolute URL must be refused by the injected
  // transport — at t=0 the source shows `loading` (the snapshot's honest
  // absence); once the refusal lands it is `failed` with the reason. If this
  // ever reaches a real socket, the URL below fails DNS anyway — but the error
  // text asserts it was the SEAM that refused, not the network.
  const r = await compile(`App [ width = 100, height = 100,
    src: DataSource [ url = "https://declare-headless-must-not-fetch.invalid/x.json" ],
    onInit() { this.src.fetch() },
  ]`);
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.src.loading, true, "t=0 snapshot: honestly absent, still loading");
    await new Promise((resolve) => setTimeout(resolve, 0)); // let the refusal land
    assert.equal(app.src.failed, true, "the refusal lands as failed");
    assert.match(app.src.error, /network unavailable headless/, "refused by the seam, not by the wire");
  } finally {
    app.discard();
  }
});

// ── the position literals (x/y = center | end) ──────────────────────────────

await test("center/end: the geometric box on EVERY view — Text too (centering flip 2026-09-06); end is the box", async () => {
  const src = `App [ width = 400, height = 200,
    box: View [ width = 100, height = 40, x = center, y = center, fill = navy ],
    corner: View [ width = 30, height = 30, x = end, y = end, fill = maroon ],
    lbl: Text [ fontSize = 20, x = center, y = center, text = "Centered" ],
  ]`;
  const r = await compile(src, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  const app = settleHeadless(r.program);
  assert.equal(app.box.x, 150); assert.equal(app.box.y, 80);
  assert.equal(app.corner.x, 370); assert.equal(app.corner.y, 170);
  // Text y = center now centers the GEOMETRIC BOX, like every other view:
  // (200 - 21)/2 = 89.5. Cap-band optical centering moved to the library's
  // TextLabel (pinned in library.test) — the surprising per-Text default is
  // retired (2026-09-06).
  assert.equal(app.lbl.y, 89.5);
  app.discard();
});

await test("center/end: reactive against parent resize (the literal is a standing derive)", async () => {
  const src = `App [ width = 400, height = 200,
    inner: View [ width = 300, height = 100,
      box: View [ width = 100, height = 40, x = center, fill = navy ] ],
  ]`;
  const r = await compile(src, {});
  const app = settleHeadless(r.program);
  assert.equal(app.inner.box.x, 100);
  app.inner.width = 500;
  settle();
  assert.equal(app.inner.box.x, 200, "recentered on parent resize");
  app.discard();
});

await test("center/end: a size slot refuses the position literal, naming the rule", async () => {
  const r = await compile("App [ width = 200, height = 100, v: View [ width = center ] ]", {});
  assert.ok(r.errors.length > 0);
  assert.match(r.errors[0].message, /legal on x and y only/);
});


// ── Author-facing font metrics (compositing.md Part III) ────────────────────
//
// Read-only, REACTIVE intrinsics of the EFFECTIVE font on Text: measured (the
// deterministic stub here; the browser's measurer in a page), re-derived when
// the effective font changes — the prevailing slots, so a provider's write
// re-derives a consumer's read. `baseline` is the first line's baseline y.

await test("Text metrics: ascent/descent/capHeight/xHeight/baseline are measured, ordered, and consistent", async () => {
  const app = buildProgram(await compiled(`App [ width=400, height=200,
    a: Text [ text="Title", fontSize=32 ],
    b: Text [ y=60, text="body", fontSize=16 ],
    ]`));
  const [a, b] = app.children;
  assert.ok(a.ascent > 0 && a.descent > 0, "metrics are positive");
  assert.equal(a.baseline, a.ascent, "the first baseline sits at the font ascent");
  assert.ok(a.capHeight <= a.ascent, "cap band fits inside the ascent");
  assert.ok(a.xHeight <= a.capHeight, "x-height fits inside the cap band");
  assert.ok(a.ascent > b.ascent, "a larger size measures a larger ascent");
});

await test("Text metrics are REACTIVE to the effective font — a constraint riding baseline follows a size change", async () => {
  // The cross-size baseline-alignment idiom the metrics exist for: b's y
  // derives from both baselines; growing a's font re-derives it.
  const app = buildProgram(await compiled(`App [ width=400, height=200,
    a: Text [ text="Title", fontSize=32 ],
    b: Text [ x=120, y={ parent.a.y + parent.a.baseline - this.baseline }, text="beside", fontSize=14 ],
    ]`));
  const [a, b] = app.children;
  const y0 = b.y;
  assert.ok(Math.abs(a.baseline - (y0 + b.baseline)) < 1e-9, "baselines aligned at build");
  a.fontSize = 64;
  settle();
  assert.ok(b.y > y0, "a larger title re-derives the aligned neighbour's y");
  assert.ok(Math.abs(a.baseline - (b.y + b.baseline)) < 1e-9, "baselines aligned after the change");
});

// ── the visibility facts (Aperture report 2026-08-19): onScreen /
// visibleRect / apparentScale, runtime-computed where the backend has no
// page context — the CAMERA case is the pin: a world writes ITS OWN scale
// and the descendant's facts re-derive with no attribute of its changing ──

await test("visibility facts: the camera case — an ancestor's transform re-derives a descendant's facts", async () => {
  // the facts are consumed the way a real app consumes them — bound into
  // view attributes (a declaration's defBinding is pull-lazy; an untracked
  // read arms nothing, which is pay-per-use taken literally)
  const r = await compile(`App [ width = 400, height = 300,
      world: View [ x = 0, y = 0, width = 400, height = 300, scale = 1,
          card: View [ x = 100, y = 100, width = 100, height = 50 ],
          ],
      readout: View [ x = 0, y = 0, height = 10,
          width = { app.world.card.visibleRect.width },
          opacity = { app.world.card.apparentScale / 8 },
          visible = { app.world.card.onScreen } ],
      ]`, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  // at rest: no motion left in flight by an earlier test's controls (a focus
  // ring's flight never lands without frames, and holds the facts back)
  setClock(new Clock());
  const app = settleHeadless(r.program);
  const seen = () => app.readout.visible;
  const how = () => app.readout.opacity * 8;
  const what = () => app.readout.width;
  try {
    assert.equal(seen(), true, "on screen at rest");
    assert.equal(how(), 1, "apparent scale 1 under identity");
    assert.equal(what(), 100, "fully visible: the whole width");
    // the camera zooms: ONLY the world's scale changes — no attribute of the
    // card moves, yet the composed transform pushed it off the right edge
    // the camera zooms: ONLY the world's scale changes — no attribute of the
    // card moves, yet its apparent size and visible portion re-derive (at
    // scale 2.5 the card spans root 250..500 × 250..375 against a 400×300
    // stage — partly off both edges)
    app.world.scale = 2.5;
    settle();
    assert.equal(how(), 2.5, "apparent scale follows the ancestor");
    assert.ok(seen(), "still partly on stage");
    assert.ok(what() > 0 && what() < 100, `partial visibility in LOCAL units (got ${what()})`);
    // fly the world away: fully off stage
    app.world.x = -4000;
    settle();
    assert.equal(seen(), false, "off screen when the world moves away");
    assert.equal(what(), 0, "the empty rect");
    // bring it home
    app.world.x = 0;
    app.world.scale = 1;
    settle();
    assert.equal(seen(), true, "back on stage");
    app.world.visible = false;
    settle();
    assert.equal(seen(), false, "a hidden ancestor hides the fact");
  } finally { app.discard(); }
});

await test("visibility facts: pay-per-use — an unbound view installs no computer", async () => {
  const r = await compile(`App [ width = 400, height = 300,
      plain: View [ x = 10, y = 10, width = 50, height = 50 ],
      ]`, {});
  assert.equal(r.errors.length, 0);
  const app = settleHeadless(r.program);
  try {
    // an untracked read answers the truth (the reference: what of the view is visible) and arms
    // nothing that runs on — main answered the resting empty rect here, its feed never armed (a bug)
    assert.equal(app.plain.onScreen, true);
    assert.equal(app.plain.apparentScale, 1);
    assert.equal(app.plain.visibleRect.width, 50, "the whole view shows");
  } finally { app.discard(); }
});

await test("provided: a replicated instance's provisions land BEFORE it attaches — the Text's pushed face reads them", async () => {
  // A fresh instance is made, linked, cursored, ATTACHED, then finished; attach
  // first-runs the Text's face push. Its class-body provision (`textColor =
  // { ink }`, a Button's whole ink decision) must be in place by then, or the
  // label pushes the default ink and keeps it (desktop Files "Open", 2026-09-11).
  // settleHeadless ATTACHES (a headless backend), which is the whole point:
  // the face push happens at attach, and this test reads what it pushed.
  const r = await compile(`class Row extends View [ ink: Color = #00ff00, textColor = { ink }, t: Text [ text = "a" ] ]
App [ width = 100, height = 100,
  ds: Dataset { { "items": [] } },
  col: View [ datapath = { app.ds.value }, Row [ datapath = :items[] ] ]
  ]`, {});
  if (r.errors.length > 0) throw new DeclareErrors(r.errors);
  const app = settleHeadless(r.program);
  app.ds.insert(["items"], 0, { id: 1 });      // an arrival after boot — the replicator's pipeline
  settle();
  const row = app.col.children[0];
  assert.equal(row.t.textColor, 0x00ff00, "the model reads the provision");
  assert.equal(row.t.$surface.textStyle.color, 0x00ff00, "the face pushed at attach carried it too");
});

// ── the field report of 2026-09-13: a document written in Declare ────────────
// Four findings, each a pin. Three were the difference between that document
// and a one-shot; the fourth is the capability the author could not find.

await test("a component takes content from its use site and sizes to it", async () => {
  // The wrapper owns the frame and the arrangement; the caller owns what goes
  // in. `contentHeight` is what lets a class measure children it does not own.
  const app = await buildL(`class Plate extends View [ width = { parent.width }, height = { contentHeight },
      layout: SimpleLayout [ axis = y, spacing = 10 ] ]
    App [ width = 300, height = 300,
      col: View [ width = 300,
        Plate [ View [ width = { parent.width }, height = 70 ],
                View [ width = { parent.width }, height = 30 ] ] ] ]`);
  const plate = app.col.children[0];
  assert.equal(plate.children.length, 2, "the anonymous children arrived as the class's own");
  assert.equal(plate.height, 110, "70 + 30 + the layout's 10 — the wrapper measured what it was handed");
});

await test("check(): redeclaring a component's own child is refused in the SOURCE, naming the attribute door", async () => {
  // It used to reach the boot rung and advise a rename, which produces a second
  // child beside the styled one — never what was wanted.
  const r = await compile(`class Heading extends View [ width = { parent.width }, height = { label.height },
      label: Text [ fontSize = 30 ] ]
    App [ width = 400, height = 100, Heading [ label: Text [ text = "Hello" ] ] ]`);
  const m = (r.errors ?? []).map((e) => e.message).join("\n");
  assert.match(m, /'label' is already a member of Heading/);
  assert.match(m, /configures a class through its attributes/, "the message names what to write instead");
  assert.match(m, /classroot\.text/, "…and the spelling that reads it back");

  const ok = await compile(`class Heading extends View [ width = { parent.width }, height = { label.height },
      text: string = "",
      label: Text [ fontSize = 30, text = { classroot.text } ] ]
    App [ width = 400, height = 100, Heading [ text = "Hello" ] ]`);
  assert.deepEqual(ok.errors ?? [], [], "the attribute door compiles");
});

await test("stroke(color, width) — the reversal a { } body cannot catch — is named at the value", () => {
  // A Color is a number at runtime, so the swap is invisible downstream: the
  // width becomes 14 million and the stroke, drawn inside the box, fills it.
  const warn = console.warn; const said = [];
  console.warn = (m) => said.push(String(m));
  try {
    stroke(0xD6DEDB, 1);
    stroke(1, 0xD6DEDB);            // the correct order stays silent
  } finally { console.warn = warn; }
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0], /arguments look reversed/);
  assert.match(said[0], /0xD6DEDB as a colour/);
});

await test("an unresolved name in a SIZE slot points at the content intrinsics", async () => {
  const r = await compile(`class Plate extends View [ width = { parent.width }, height = { art.height } ]
    App [ width = 400, height = 200, Plate [ ] ]`);
  assert.match((r.errors ?? [])[0]?.message ?? "", /contentWidth' \/ 'contentHeight/);
  const other = await compile(`App [ width = 100, height = 100, t: string = { nope } ]`);
  assert.doesNotMatch((other.errors ?? [])[0]?.message ?? "", /contentHeight/,
                      "and nowhere else — the hint belongs to size slots");
});

// ── the device profile: three independent facts, none of them a guess ───────

await test("device profile: the facts are read-only, and a hybrid is expressible", async () => {
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    touchy: boolean = { this.touchFirst },
    floor:  boolean = { this.hasTouch },
    fine:   boolean = { this.hasMouse },
    live:   string  = { this.lastPointerType },
    ]`));
  settle();
  // the runtime feeds them (boot.ts); the defaults describe a plain desktop
  assert.equal(app.touchy, false);
  assert.equal(app.fine, true, "a fine pointer until the profile says otherwise");
  assert.equal(app.live, "mouse");

  // A WINDOWS TOUCH LAPTOP: has both, primary is the trackpad — the case a
  // single boolean cannot answer, and the reason hasTouch exists.
  app.touchFirst = false; app.hasTouch = true; app.hasMouse = true;
  settle();
  assert.equal(app.touchy, false, "sizing stays desktop — the trackpad IS primary");
  assert.equal(app.floor, true, "but a finger may still arrive: the hit-target floor applies");

  // the live fact follows the gesture, which is what a hybrid actually needs
  app.lastPointerType = "touch"; settle();
  assert.equal(app.live, "touch");
});

await test("device profile: an app may not WRITE the profile (the runtime owns it)", () => {
  const errs = check(parse(`App [ width = 100, height = 100, touchFirst = true ]`));
  assert.equal(errs.length, 1);
  assert.match(errs[0].message, /read-only/);
  for (const name of ["hasTouch", "hasMouse", "lastPointerType"]) {
    const e = check(parse(`App [ width = 100, height = 100, ${name} = ${name === "lastPointerType" ? '"touch"' : "true"} ]`));
    assert.equal(e.length, 1, `${name} must be read-only`);
  }
});

// ── The shared control vocabulary: TextInput is a runtime primitive and Control a
// library class (written in Declare, so nothing in the library is privileged).
// A word they share must mean one thing on both — this keeps them in step. ──

await test("TextInput is a value control: its vocabulary (disabled among it) is Control's, not a copy", async () => {
  const { readFileSync } = await import("node:fs");
  const field = readFileSync(new URL("../library/textinput.declare", import.meta.url), "utf8");
  assert.match(field, /^class TextInput extends ValueControl \[/m, "the library TextInput extends ValueControl");
  assert.equal(SCHEMAS.TextInput, undefined, "and the runtime has no TextInput of its own");
  assert.notEqual(SCHEMAS.NativeText, undefined, "only the native text it is made of");
});

await test("a scroller that holds nothing to tab to is a stop — unless it says focusable = false", async () => {
  const app = buildProgram(await compiled(`App [ width = 300, height = 300,
    quiet: View [ width = 100, height = 50, scrolls = y, focusable = false ],
    plain: View [ width = 100, height = 50, scrolls = y ] ]`));
  app.$attach(mockBackend([]), null);
  settle();
  assert.equal(bareScroller(app.plain), true, "a bare scroller is a stop, so the keyboard can scroll it");
  assert.equal(bareScroller(app.quiet), false, "the author's focusable = false is honored");
});

await test("TextInput.disabled: no focus, no edits, and announced", async () => {
  const log = [];
  const app = buildProgram(await compiled(`App [ width=200, height=100, off: boolean = true,
    f: TextInput [ width=100, value = "kept", disabled = { app.off } ] ]`));
  app.$attach(mockBackend(log), null);
  settle();
  assert.equal(app.f.focusable, false, "a disabled field is not a tab stop");
  assert.equal(lastSpec(log).disabled, true, "the native field is told");
  lastSpec(log).onInput("typed anyway");
  assert.equal(app.f.text, "kept", "an edit that reaches a disabled field does not land");
  app.off = false; settle();
  assert.equal(app.f.focusable, true, "and is one again once enabled");
  assert.equal(lastSpec(log).disabled, false);
  const own = buildProgram(await compiled(`App [ width=200, height=100, f: TextInput [ width=100, disabled = true, focusable = true ] ]`));
  own.$attach(mockBackend([]), null);
  assert.equal(own.f.focusable, true, "an explicit focusable is the author's");
});

// ── Time: the clock as a component (time.ts) — the per-frame door ─────────────

await test("Time [ tick = frame ]: onTick(dt) is called per frame, with dt in SECONDS", async () => {
  // the clock must be the fake one BEFORE the tree builds: a Time member
  // joins the clock at init (autoStart), like an animator
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    ticks: number = 0,
    elapsed: number = 0,
    f: Time [ tick = frame, onTick(dt: number) { this.parent.ticks = this.parent.ticks + 1; this.parent.elapsed = this.parent.elapsed + dt } ],
    ]`));
  settle();
  sched.frame(0);      // the first frame only establishes the baseline
  assert.equal(app.ticks, 0, "no step until there are two timestamps");
  sched.frame(16);
  assert.equal(app.ticks, 1);
  assert.ok(Math.abs(app.elapsed - 0.016) < 1e-9, "dt is seconds, not ms");
  sched.frame(32);
  assert.equal(app.ticks, 2);
});

await test("Time: `running` gates the tick — a live slot, and dt never jumps on resume", async () => {
  const app = buildProgram(await compiled(`App [ width = 100, height = 100,
    go: boolean = false,
    ticks: number = 0,
    biggest: number = 0,
    f: Time [ tick = frame, running = { this.parent.go },
        onTick(dt: number) { this.parent.ticks = this.parent.ticks + 1; if (dt > this.parent.biggest) this.parent.biggest = dt } ],
    ]`));
  const sched = fakeScheduler();
  setClock(new Clock(sched));
  settle();
  sched.frame(0); sched.frame(16);
  assert.equal(app.ticks, 0, "running = false: nothing ticks");
  app.go = true; settle();
  sched.frame(100); sched.frame(116);
  assert.equal(app.ticks, 1, "started by the constraint, first frame is the baseline");
  // a long gap (a backgrounded tab) is CLAMPED, so an integrator cannot explode
  sched.frame(60116);
  assert.ok(app.biggest <= 1 / 15 + 1e-9, `dt clamped to the max step, got ${app.biggest}`);
});

// ── Time: the calendar tiers — aligned alarms, two read paths, demand, the page ──

/** A hand-driven wall clock + alarm (time.ts setTimeHost): `t` is epoch ms. */
const fakeTimeHost = (start) => {
  const h = {
    t: start, timers: [],
    now: () => h.t,
    setTimeout: (fn, ms) => { const id = { fn, at: h.t + ms, ms }; h.timers.push(id); return id; },
    clearTimeout: (id) => { h.timers = h.timers.filter((x) => x !== id); },
    /** run the earliest alarm, moving the clock to its due time */
    fire: () => { const id = h.timers.shift(); if (id === undefined) throw new Error("no alarm armed"); h.t = Math.max(h.t, id.at); id.fn(); },
  };
  return h;
};
/** 10:15:42 local on Wednesday 2026-08-26 — 42s into a minute, so boundary math is checkable */
const T0 = new Date(2026, 7, 26, 10, 15, 42, 0).getTime();

await test("a derived Dataset inside a model class derives, re-derives on a write, and drives replication", async () => {
  const app = buildProgram(await compiled(`schema Row [ n: number ]
    class Log extends Node [
      sessions: Dataset { { "rows": [ { "n": 1 }, { "n": 2 } ] } },
      total() -> number { return (this.sessions.value?.rows ?? []).reduce((a, r) => a + r.n, 0) },
      week: Dataset [ schema = [ rows[]: Row, sum: number ], contents = { ({ rows: classroot.sessions.value?.rows ?? [], sum: classroot.total() }) } ]
      ]
    App [ width = 200, height = 200, log: Log [ ],
      list: View [ datapath = { parent.log.week.value }, View [ datapath = :rows[], width = { :n * 10 }, height = 4 ] ] ]`));
  settle();
  assert.equal(app.log.week.value.sum, 3, "the model's derived Dataset derived");
  assert.deepEqual(app.list.childViews.map((v) => v.width), [10, 20], "…and drives replication from outside the model");
  app.log.sessions.insert(["rows"], 2, { n: 4 }); settle();
  assert.equal(app.log.week.value.sum, 7, "a write to the working copy re-derives it");
  assert.deepEqual(app.list.childViews.map((v) => v.width), [10, 20, 40], "…and the replicas follow");
  app.discard();
});

await test("a MODEL CLASS starts its members as a view does — a Time ticks, an animator runs, a spring snaps to its first target", async () => {
  // The guide's Store/Log shape: sources and motion inside a class with no view
  // base. Its members used to get only `init`: a Time never armed (a live poll
  // silently never re-fetched), an animator never started.
  const h = fakeTimeHost(T0);
  setTimeHost(h);
  try {
    const app = buildProgram(await compiled(`class Model extends Node [
        ticks: number = 0,
        poll: Time [ tick = minute, onTick(dt: number) { classroot.ticks = classroot.ticks + 1 } ],
        target: number = 40,
        shown: number = 0,
        Spring [ attribute = shown, to = { classroot.target } ],
        swept: number = 0,
        sweep: Animator [ attribute = swept, from = 0, to = 1, duration = 100, started = true ]
        ]
      App [ width = 100, height = 100, model: Model [ ] ]`));
    settle();
    assert.equal(h.timers.length, 1, "the model's Time armed its alarm");
    h.fire(); settle();
    assert.equal(app.model.ticks, 1, "…and ticked");
    assert.equal(app.model.shown, 40, "the spring took its first target outright (the declaration snap)");
    assert.equal(app.model.sweep.running, true, "the model's animator auto-started");
    app.discard();
  } finally { setTimeHost(null); }
});

await test("Time [ tick = minute ]: facts stand at boot, the alarm aims at the flip, a tracked read wakes there, an untracked read is live", async () => {
  const h = fakeTimeHost(T0);
  setTimeHost(h);
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100,
      clock: Time [ tick = minute, onTick(dt: number) { this.parent.ticks = this.parent.ticks + 1; this.parent.lastDt = dt } ],
      ticks: number = 0, lastDt: number = 0,
      // bound VIEW attributes: real constraints with cells (an App-level x: number = { ... }
      // is a per-read declaration default, which a JS read would evaluate untracked)
      m: View [ width = { this.parent.clock.minute } ], s: View [ width = { this.parent.clock.second } ],
      ]`));
    settle();
    assert.equal(app.m.width, 15, "the minute fact stands from the first settle");
    assert.equal(app.s.width, 42, "…and so does the second — as of the boot tick");
    assert.equal(app.clock.month, 8, "month is 1–12 (Temporal), not Date's 0–11");
    assert.equal(app.clock.weekday, 3, "weekday is ISO: Monday = 1, so a Wednesday is 3");
    assert.equal(h.timers.length, 1, "one alarm armed");
    assert.equal(h.timers[0].ms, 18_000, "aimed at the minute's turn, not 60s from boot");
    h.fire(); settle();
    assert.equal(app.m.width, 16, "the tracked reader woke at the flip");
    assert.equal(app.s.width, 0, "…and sees the flip's second");
    assert.equal(app.ticks, 1, "onTick fired once");
    assert.equal(app.lastDt, 60, "dt is the elapsed period, in seconds");
    assert.equal(h.timers.length, 1, "re-armed for the next flip");
    assert.equal(h.timers[0].ms, 60_000);
    // an untracked read samples the real clock: 5s later, no tick has fired
    h.t += 5000;
    assert.equal(app.clock.second, 5, "a handler-style read is live");
    assert.equal(app.s.width, 0, "the tracked snapshot is as of the last tick — the declared resolution");
    app.discard();
    assert.equal(h.timers.length, 0, "a discarded Time leaves nothing armed");
  } finally { setTimeHost(null); }
});

await test("Time: nothing arms until something reads a fact or handles a tick; `running` is the live gate", async () => {
  const h = fakeTimeHost(T0);
  setTimeHost(h);
  try {
    const idle = buildProgram(await compiled(`App [ width = 100, height = 100, clock: Time [ tick = second ] ]`));
    settle();
    assert.equal(h.timers.length, 0, "no reader, no handler: no alarm (idle-zero)");
    assert.equal(idle.clock.second, 42, "…yet an untracked read is answered, live");
    idle.discard();
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, clock: Time [ tick = second ], s: View [ width = { this.parent.clock.second } ] ]`));
    settle();
    assert.equal(h.timers.length, 1, "a tracked read arms the alarm");
    assert.equal(h.timers[0].ms, 1000, "the default tick is second, aligned");
    app.clock.running = false; settle();
    assert.equal(h.timers.length, 0, "running = false drops the alarm");
    app.clock.running = true; settle();
    assert.equal(h.timers.length, 1, "…and true re-arms it");
    app.discard();
  } finally { setTimeHost(null); }
});

await test("Time: a hidden page pauses the tick; on return the facts refresh at once and the alarm re-aims", async () => {
  const h = fakeTimeHost(T0);
  setTimeHost(h);
  try {
    const app = buildProgram(await compiled(`App [ width = 100, height = 100, clock: Time [ tick = minute ], m: View [ width = { this.parent.clock.minute } ] ]`));
    settle();
    assert.equal(h.timers.length, 1);
    app.pageVisible = false; settle();
    assert.equal(h.timers.length, 0, "hidden: no alarm booked");
    h.t += 3 * 60_000;                                   // three minutes pass unseen
    assert.equal(app.m.width, 15, "nothing woke while hidden");
    app.pageVisible = true; settle();
    assert.equal(app.m.width, 18, "back on screen: the facts caught up without waiting for a flip");
    assert.equal(h.timers.length, 1, "…and the alarm is re-aimed");
    assert.equal(h.timers[0].ms, 18_000);
    app.discard();
  } finally { setTimeHost(null); }
});

await test("Time is subclassable: a class body formats the facts (numbers in, the app's words out)", async () => {
  const h = fakeTimeHost(T0);
  setTimeHost(h);
  try {
    const r = await compile(`
      class Wall extends Time [ tick = minute,
          text: string = { (this.hour % 12 == 0 ? 12 : this.hour % 12) + ":" + (this.minute < 10 ? "0" : "") + this.minute + (this.hour >= 12 ? " PM" : " AM") } ]
      App [ width = 100, height = 100, clock: Wall [ ], label: Text [ text = { app.clock.text } ] ]`);
    assert.deepEqual(r.errors.map((e) => e.message), []);
    const app = settleHeadless(r.program);
    try {
      assert.equal(app.label.text, "10:15 AM");
      h.fire(); settle();
      assert.equal(app.label.text, "10:16 AM", "the subclass attribute follows the flip");
    } finally { app.discard(); }
  } finally { setTimeHost(null); }
});

await test("Time's facts are read-only: writing one is refused at compile", async () => {
  const r = await compile(`App [ width = 100, height = 100, clock: Time [ minute = 5 ] ]`);
  assert.ok(r.errors.some((e) => /read-only|readonly/i.test(e.message)), r.errors.map((e) => e.message).join("\n"));
});

// ── the settle's close, exposed (language §7: afterSettle / onReady / onArrive) ──

await test("afterSettle: the step runs at the close, after the handler's writes took effect", async () => {
  const r = await compile(`App [ width = 200, height = 200,
    n: number = 1,
    grew: View [ width = { app.n * 10 }, height = 10 ],
    seenWidth: number = -1,
    bump() { app.n = 5; afterSettle(app.measure) },
    measure() { app.seenWidth = app.grew.width },
  ]`);
  assert.equal(r.errors.length, 0, "afterSettle is in body scope and typechecks: " + (r.errors[0]?.message ?? ""));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.grew.width, 10);
    app.bump();
    settle();
    // the step read the world AFTER the write landed — and its own write
    // (seenWidth) folded into the SAME settle (the drain loops to quiescence)
    assert.equal(app.seenWidth, 50, "the step saw the re-derived geometry");
  } finally { app.discard(); }
});

await test("afterSettle: a step that re-arms itself forever is caught with its own diagnostic", async () => {
  const r = await compile(`App [ width = 100, height = 100,
    n: number = 0,
    loop() { app.n = app.n + 1; afterSettle(app.loop) },
    kick() { afterSettle(app.loop) },
  ]`);
  assert.equal(r.errors.length, 0);
  const app = settleHeadless(r.program);
  try {
    app.kick();
    assert.throws(() => settle(), /afterSettle: steps kept one settle going for \d+ rounds/,
      "the outer-loop guard names afterSettle, not a constraint");
  } finally { app.discard(); }
});

await test("onReady: fires once, at the close of the first settle, after geometry", async () => {
  const r = await compile(`App [ width = 300, height = 100,
    col: View [ width = { app.width / 3 }, height = 10 ],
    readyWidth: number = -1,
    readies: number = 0,
    onReady() { app.readyWidth = app.col.width; app.readies = app.readies + 1 },
  ]`);
  assert.equal(r.errors.length, 0, "onReady is an admitted App event: " + (r.errors[0]?.message ?? ""));
  const app = settleHeadless(r.program);
  try {
    assert.equal(app.readyWidth, 100, "the handler read computed geometry, not defaults");
    assert.equal(app.readies, 1);
    app.width = 600; settle();
    assert.equal(app.readies, 1, "later settles do not re-fire it");
  } finally { app.discard(); }
});

await test("onArrive: the landing to onFollowLink's door — anchorless, per follow, replaces the scroll", async () => {
  const r = await compile(`App [ width = 400, height = 400, location: Location [ address = "" ],
    home: View [ shows = "", width = 10, height = 10 ],
    detail: View [ shows = "detail", width = 20, height = 20 ],
    landedOn: string = "",
    arrivals: number = 0,
    onArrive(target: View) { app.landedOn = target.shows; app.arrivals = app.arrivals + 1 },
  ]`);
  assert.equal(r.errors.length, 0, "onArrive(target: View) is an admitted App event: " + (r.errors[0]?.message ?? ""));
  const app = settleHeadless(r.program);
  try {
    app.followLink("#detail");
    settle();
    assert.equal(app.landedOn, "detail", "the handler was handed the destination VIEW");
    assert.equal(app.arrivals, 1);
    app.followLink("#detail"); // arriving where you already are arrives again (§0.5.5)
    settle();
    assert.equal(app.arrivals, 2, "per FOLLOW, not per change of address");
  } finally { app.discard(); }
});

await test("onArrive: anchored — same waiting as the reveal, the measured view delivered", async () => {
  const r = await compile(`App [ width = 400, height = 400, location: Location [ address = "home" ],
    md: Markdown [ width = 380, text = "# Intro\\n\\nbody\\n\\n## Fine Details\\n\\nmore" ],
    got: string = "",
    onArrive(target: View) { app.got = "arrived" },
  ]`);
  assert.equal(r.errors.length, 0);
  const app = settleHeadless(r.program);
  try {
    app.location.address = "home@fine-details"; settle();
    assert.equal(app.$resolveReveal(), "fine-details", "resolution still reports the landing");
    assert.equal(app.got, "arrived", "the handler replaced the scroll as the landing");
    assert.equal(app.$resolveReveal(), null, "the intent cleared — once per arrival");
    // an unknown anchor is HELD exactly as before — the waiting is the platform's
    app.location.address = "home@missing"; settle();
    app.got = "";
    assert.equal(app.$resolveReveal(), null);
    assert.equal(app.got, "", "no dispatch while the target does not exist");
  } finally { app.discard(); }
});

await test("a call-site type argument is STRIPPED — f<T>(…) must not reach the JS parser (field report 2026-09-04)", async () => {
  // The report's most expensive finding: `gqlRequest<{ items: Track[] }>("q")`
  // passed every static rung and then threw `Track is not defined` in a real
  // browser (or failed the body parse outright) — the type argument was never
  // stripped, so `<` parsed as less-than and the type's names evaluated as
  // variables. `as T` / `<T>x` / `x!` were already stripped; this shape was not.
  const app = await buildL(`
schema Track [ id: string ]
script { function gq<T>(q: string): any { return ({ items: [] }) } }
App [ width=1, height=1, n: number = 0,
    d: Dataset [ schema = [ items[]: Track ] ] { { "items": [] } },
    load() { const r = gq<{ items: Track[] }>("q"); app.n = (r.items ?? []).length },
]`);
  app.load();
  settle();
  assert.equal(app.n, 0, "the body ran at all — the type argument is gone");
  // and a REAL comparison is untouched
  const cmp = await buildL(`App [ width=1, height=1, n: number = 0,
    go() { const a = 1; const b = 2; app.n = a < b ? 7 : 9 } ]`);
  cmp.go();
  settle();
  assert.equal(cmp.n, 7, "a < b survived stripping");
});

await test("app.reveal(target): the default landing stays callable from a handler", async () => {
  const r = await compile(`App [ width = 400, height = 400, location: Location [ address = "" ],
    detail: View [ shows = "detail", width = 20, height = 20 ],
    onArrive(target: View) { app.reveal(target) },
  ]`);
  assert.equal(r.errors.length, 0, "reveal(target) typechecks in body scope: " + (r.errors[0]?.message ?? ""));
  const app = settleHeadless(r.program);
  try {
    app.followLink("#detail");
    settle(); // headless: the scroll is a no-op — composing it back must not throw
  } finally { app.discard(); }
});

// ── the two wrap rules: a box of text, and an editable ────────────────────
// Measured against Chrome (2026-09-05). They are NOT the same rule, and the
// field is where it shows: Chrome's UA stylesheet puts overflow-wrap:
// break-word on every textarea, and a line's own indent is measured — the
// legacy breaker drops it, which is pinned here as the behavior Text and the
// canvas painter still depend on until their baselines are re-blessed.

await test("wrapLines vs wrapEditable: break-word and indent are the field's rules, not the box's", () => {
  // a deterministic stand-in for the browser: one unit per character
  provideMeasurer({ set font(_) {}, set letterSpacing(_) {}, measureText: (t) => ({ width: t.length }) });

  // shared ground: greedy fill, the break's space dropped rather than carried
  for (const w of [wrapLines, wrapEditable]) {
    assert.deepEqual(w("one two three four", "10px mono", 9), ["one two", "three", "four"], w.name + ": greedy fill");
    assert.deepEqual(w("a  b  c", "10px mono", 20), ["a  b  c"], w.name + ": interior spaces survive");
  }
  // after a hyphen, the hyphen kept; never after "/" — neither Chrome nor
  // WebKit breaks a spaceless path there (measured 2026-09-25)
  assert.deepEqual(wrapLines("assets/img/photo-large.png", "10px mono", 12),
    ["assets/img/photo-", "large.png"], "wrapLines: breaks after -, not after /");
  assert.deepEqual(wrapEditable("assets/img/photo-large.png", "10px mono", 12),
    ["assets/img/p", "hoto-", "large.png"], "wrapEditable: the same, then break-word inside the piece that overflows");
  // CJK breaks between characters; closing punctuation stays with the one before
  assert.deepEqual(wrapLines("日本語の文章、です。", "10px mono", 4), ["日本語の", "文章、で", "す。"], "CJK: any character, kinsoku kept");

  // overflow-wrap: a box lets a long word overflow, a field breaks it
  assert.deepEqual(wrapLines("supercalifragilistic", "10px mono", 8), ["supercalifragilistic"]);
  assert.deepEqual(wrapEditable("supercalifragilistic", "10px mono", 8), ["supercal", "ifragili", "stic"]);
  assert.deepEqual(wrapEditable("hi supercalifragilistic", "10px mono", 8),
    ["hi", "supercal", "ifragili", "stic"], "…after taking the ordinary break first");

  // the indent: measured by BOTH since ee0da33d (the height fix re-blessed the
  // box's baselines) — the pin that once held the legacy under-count now holds
  // the agreement
  assert.deepEqual(wrapEditable("        v: number = 40,", "10px mono", 20), ["        v: number =", "40,"]);
  assert.deepEqual(wrapLines("        v: number = 40,", "10px mono", 20), ["        v: number =", "40,"],
    "a line's own indent is measured by the box's breaker too");

  provideMeasurer(undefined);   // leave the seam as we found it
});

await test("minScale/maxScale hold a scale however it is written — directly, by a constraint, or as a bound moves", async () => {
  const r = await compile(`App [ width = 400, height = 300, want: number = 1,
    a: View [ width = 100, height = 100, minScale = 1, maxScale = 4 ],
    b: View [ width = 100, height = 100, scale = { app.want }, minScale = 0.5, maxScale = 2 ] ]`);
  assert.deepEqual(r.errors, []);
  const app = settleHeadless(r.program);
  app.a.scale = 9; settle(); assert.equal(app.a.scale, 4, "written above: held at maxScale");
  app.a.scale = 0.2; settle(); assert.equal(app.a.scale, 1, "written below: held at minScale");
  app.want = 5; settle(); assert.equal(app.b.scale, 2, "a constraint's value is held too");
  app.b.maxScale = 3; settle(); assert.equal(app.b.scale, 3, "a raised bound lets the constraint's value come closer");
  app.b.maxScale = 1.5; settle(); assert.equal(app.b.scale, 1.5, "a lowered bound holds it anew");
  app.want = 1.2; settle(); assert.equal(app.b.scale, 1.2, "within the bounds, the value is the constraint's");
});

// A CELL NAMED FOR AN ATTRIBUTE (store.ts ownCell with a name) stands for that attribute's value on
// that view: the rule that computes the attribute is taken for the cell's writer (rules.ts writerOf —
// a handler's read after its writes, a cycle's message). values.ts makes those cells and is the one
// path that writes them. A module's own cell for a view (a fact, a record, a provided value) is
// unnamed. So no module but values.ts may give a cell an attribute's name.
await test("only values.ts names a view's cell (a named cell's writer is the rule computing that attribute)", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const named = [];
  for (const dir of ["engine", "classes"]) for (const f of readdirSync(new URL(`../runtime/src/${dir}/`, import.meta.url))) {
    if (!f.endsWith(".ts") || `${dir}/${f}` === "engine/values.ts" || `${dir}/${f}` === "engine/store.ts") continue;
    const src = readFileSync(new URL(`../runtime/src/${dir}/${f}`, import.meta.url), "utf8");
    // ownCell(cell, h) is unnamed; a third argument names it
    for (const m of src.matchAll(/ownCell\(((?:[^()]|\([^()]*\))*)\)/g)) {
      let depth = 0, args = 1;
      for (const ch of m[1]) { if (ch === "(") depth++; else if (ch === ")") depth--; else if (ch === "," && depth === 0) args++; }
      // (a scope's names cell is named too, "$names": no attribute, and no rule computes it)
      if (args > 2 && !(`${dir}/${f}` === "engine/objects.ts" && m[1].includes('"$names"'))) named.push(`${dir}/${f}: ${m[0]}`);
    }
  }
  assert.deepEqual(named, []);
});

// A body compiled as the program opens has in scope the script names it uses, however it uses them
// (expr.ts preludeFor: only those a body's own text names are unpacked for it).
await test("a script's names reach a formula and a method, however they are written", async () => {
  const ways = [["function f() { return 1 }", "f()", 1], ["const t = 5", "`${t}`", "5"], ["const sh = 6", "({ sh }).sh", 6], ["const arr = [8]", "[...arr][0]", 8],
    ["const n = 9", "[0].map(() => n)[0]", 9], ["const ob = { k: 3 }", "ob?.k", 3], ["const e = 4", "eval('e')", 4, "method"], ["const u = 2", "\\u0075 + 0", 2]];
  for (const [script, use, want, only] of ways) {      // (a formula calls no eval)
    const r = await compile(`script { ${script} }\nApp [ width = 10, height = 10, v: any = { ${only === undefined ? use : 0} }, m() { return ${use} } ]`);
    assert.deepEqual(r.errors.map((x) => x.message), [], use);
    const app = buildProgram(r.program);
    settle();
    if (only === undefined) assert.equal(app.v, want, "a formula: " + use);
    assert.equal(app.m(), want, "a method: " + use);
  }
});

summarize("unit");
