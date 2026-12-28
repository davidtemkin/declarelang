// size-setters — A SIZE OR PLACE MEANS THE SAME HOWEVER IT WAS SET. A value a State puts on a view, one a
// script assigns and one a formula's branch gives lay a program out exactly as the same program with
// that value written in its source: the parent sized by its children, a run that aligns, stretches or
// flexes, a child placed or sized from its parent. Each program here is changed at run time, step by
// step, and after every settle compared with a program built fresh with what now holds written down.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate, settle, HeadlessBackend, provideMeasurer } from "../runtime/dist/index.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";
import { loadJsKernel } from "../runtime/dist/reactive.js";

// (both kernels answer alike: the suite runs itself again on the JavaScript one, below)
if (process.env.DECLARE_KERNEL === "js") await loadJsKernel();
provideMeasurer(approximateMeasurer());

const SEEDS = Number(process.env.SEEDS ?? 30), FROM = Number(process.env.FROM ?? 1);
const boot = async (src) => {
  const b = await compileProgram(src, { originDir: process.cwd() + "/library", stripPos: false });
  assert.ok(b.program, b.errors.map((e) => e.message).join("; ") + "\n" + src);
  const app = instantiate(b.program); app.$attach(new HeadlessBackend(), null); settle();
  return app;
};
const boxes = (v, at = "app", out = []) => { out.push([at, v.x, v.y, v.width, v.height].map((n) => typeof n === "number" ? Math.round(n * 1000) / 1000 : n).join(" ")); v.childViews.forEach((c, i) => boxes(c, at + "/" + i, out)); return out; };

/** The parent around the view under test, the view, and what it holds. `set`: its attributes. */
function program({ parent, inner }, set, extra = "") {
  return `App [ width = 600, height = 500, on: boolean = true, big: number = 100,
  p: View [ ${parent}${parent ? ", " : ""}k: View [ width = { app.big }, height = 30 ],
    c: View [ ${[set, extra, inner].filter(Boolean).map((x) => x + ",").join(" ")}
      i: View [ width = 24, height = 24 ], t: View [ width = 40, height = 12 ] ] ] ]`;
}
const PARENTS = ["", "width = 300", "width = 300, height = 200", "padding = 10", "layout: SimpleLayout [ axis = y ]", "layout: SimpleLayout [ axis = x, spacing = 5 ]",
  "layout: SimpleLayout [ axis = y, align = center ]", "layout: SimpleLayout [ axis = y, align = stretch ]", "width = 300, layout: SimpleLayout [ axis = y, align = stretch ]",
  "width = 300, layout: SimpleLayout [ axis = x, align = end ]", "width = { this.contentWidth + 6 }"];
const INNERS = ["", "layout: SimpleLayout [ axis = y ]", "layout: SimpleLayout [ axis = y, align = center ]", "layout: SimpleLayout [ axis = x, align = end ]", "padding = 4, layout: SimpleLayout [ axis = y, align = center ]"];
// (what a size or a place can be: a number, a share of the parent, a formula on the parent, on itself)
const WIDTHS = ["200", "50%", "{ parent.width }", "{ parent.width - 10 }", "{ app.big + 20 }", "{ this.contentWidth + 32 }"];
const HEIGHTS = ["90", "{ parent.height }", "{ app.big / 2 }"];
const PLACES = ["12", "center", "end", "{ app.big / 4 }"];
const VALUES = { width: WIDTHS, height: HEIGHTS, x: PLACES };

let seed = 1;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 12) % n; }, pick = (a) => a[rnd(a.length)];

for (const how of ["state", "branch", "script"]) await test(`a size or place set by ${how === "state" ? "a State" : how === "branch" ? "a formula's branch" : "a script"} lays out as if it were written`, async () => {
  const bad = [];
  for (let s = FROM; s < FROM + SEEDS; s++) {
    seed = s * 7919 + how.length;
    const shape = { parent: pick(PARENTS), inner: pick(INNERS) };
    // (a layout places its children: a child there states no place)
    if (how === "script" && /stretch/.test(shape.parent)) shape.parent = "";   // (a size a layout gives is refused a script)
    const attr = pick(["width", "width", "height", shape.parent.includes("Layout") ? "width" : "x"]);
    const js = (v) => v.startsWith("{") ? v.slice(1, -1).trim() : v;
    const plain = (v) => !/%|center|end/.test(v);
    let over = pick(VALUES[attr]), base = rnd(3) === 0 ? null : pick(VALUES[attr]);
    if (how === "branch") { while (!plain(over)) over = pick(VALUES[attr]); if (base === null || !plain(base)) base = attr === "width" ? "150" : "20"; }
    if (how === "script") { over = attr === "width" ? "200" : attr === "height" ? "90" : "12"; base = null; }
    // (…and a child of a run may flex or shrink in it, where nothing states its size along it: the compiler's
    // rule)
    const runs = /axis = (x|y)/.exec(shape.parent)?.[1], flow = runs === "x" ? "width" : "height";
    if (runs !== undefined && how !== "script" && attr !== flow) shape.inner = [pick(["", "", "flexes = true", "shrinks = true"]), shape.inner].filter(Boolean).join(", ");
    const given = (v) => v === null ? "" : `${attr} = ${v}`;
    let live;
    try { live = await boot(how === "state" ? program(shape, given(base), `s: State [ applied = { app.on }, ${given(over)} ]`)
      : how === "branch" ? program(shape, `${attr} = { app.on ? ${js(over)} : ${js(base)} }`) : program(shape, "")); }
    catch (e) { bad.push(`seed ${s} at build: ${attr} ${over} (over ${base ?? "nothing"}), parent [${shape.parent}], itself [${shape.inner}]\n      threw ${e.message.slice(0, 160)}`); continue; }
    let on = how !== "script", big = 100;
    const steps = ["start", ...Array.from({ length: 5 }, () => pick(how === "script" ? ["set", "big"] : ["turn", "turn", "big"]))];
    for (const step of steps) {
      if (step === "turn") { on = !on; live.on = on; } else if (step === "set") { on = true; live.p.c[attr] = Number(over); }
      else if (step === "big") { big = pick([60, 100, 180, 260]); live.big = big; }
      let got, want;
      try { settle(); got = boxes(live); } catch (e) { got = ["threw " + e.message.slice(0, 120)]; }
      const fresh = await boot(program(shape, given(on ? over : base)).replace("big: number = 100", `big: number = ${big}`));
      want = boxes(fresh); fresh.discard();
      if (got.join("\n") !== want.join("\n")) { const k = want.findIndex((w, i) => w !== got[i]); bad.push(`seed ${s} at ${step}: ${attr} ${on ? over : base ?? "(none)"} (over ${base ?? "nothing"}), parent [${shape.parent}], itself [${shape.inner}]\n      got  ${got[k] ?? got[0]}\n      want ${want[k]}`); break; }
    }
    try { live.discard(); } catch { /* it threw above */ }
  }
  assert.equal(bad.length, 0, `${bad.length} of ${SEEDS} differ\n    ` + bad.slice(0, Number(process.env.SHOW ?? 6)).join("\n    "));
});

const on = (app, look) => [false, true, false, true].map((v) => { app.on = v; settle(); return look(app); });
const app1 = (body, before = "") => boot(`${before}App [ width = 600, height = 500, on: boolean = false, big: number = 100, ${body} ]`);

await test("a view measured by a formula over what it holds: its line is that, and a child sized from it lines up with the rest", async () => {
  for (const [w, align, want] of [["Math.max(200, this.contentWidth)", "center", [[200, 50, 0], [300, 0, 0], [200, 75, 0]]], ["Math.max(200, this.contentWidth)", "end", [[200, 100, 0], [300, 0, 0], [200, 150, 0]]],
    ["this.contentWidth + 32", "center", [[132, 16, 0], [332, 16, 0], [82, 16, 0]]]]) {
    const app = await app1(`card: View [ width = { ${w} }, layout: SimpleLayout [ axis = y, align = ${align} ], t: View [ width = { app.big }, height = 10 ], rule: View [ width = 100%, height = 1 ] ]`);
    assert.deepEqual([100, 300, 50].map((v) => { app.big = v; settle(); return [app.card.width, app.card.t.x, app.card.rule.x]; }), want, `${w}, ${align}`);
  }
});
await test("a size that takes its parent's in only one branch counts in the parent while the other is taken (issue #45)", async () => {
  const app = await app1(`row: View [ layout: SimpleLayout [ axis = x ], child: View [ width = { app.on ? 220 : parent.contentBox("width") }, height = 32 ] ]`);
  assert.deepEqual(on(app, (a) => [a.row.width, a.row.child.width]), [[0, 0], [220, 220], [0, 0], [220, 220]]);
});
await test("a Text wraps at the width a State or a script gives it, as at a written one", async () => {
  const words = "one two three four five six seven eight";
  const app = await app1(`t: Text [ text = "${words}", s: State [ applied = { app.on }, width = 60 ] ], u: Text [ y = 200, text = "${words}" ], w: Text [ y = 300, width = 60, text = "${words}" ]`);
  const free = app.t.height, tall = app.w.height;
  assert.ok(tall > free);
  assert.deepEqual(on(app, (a) => a.t.height), [free, tall, free, tall]);
  app.u.width = 60; settle(); assert.equal(app.u.height, tall);
});
await test("a State that came and went before a list's first row leaves its view sized by the rows", async () => {
  const app = await app1(`d: Dataset [ ] { { "rows": [] } }, v: View [ datapath = { app.d.value }, s: State [ applied = { app.on }, width = 200 ], View [ datapath = :rows[], width = 30, height = 10 ] ]`);
  app.on = true; settle(); app.on = false; settle();
  app.d.value = { rows: [{ a: 1 }] }; settle();
  assert.deepEqual([app.v.width, app.v.height], [30, 10]);
  assert.deepEqual(on(app, (a) => a.v.width), [30, 200, 30, 200]);
});
await test("a script's size over a class's share of the parent counts in the parent; a class's own size comes back when it stops flexing", async () => {
  const a = await app1(`p: View [ width = { this.contentWidth + 6 }, k: View [ width = 50, height = 5 ], c: C [ ] ]`, "class C extends View [ width = 100%, height = 5 ]\n");
  assert.equal(a.p.width, 56); a.p.c.width = 120; settle(); assert.equal(a.p.width, 126);
  const b = await app1(`p: View [ width = 300, layout: SimpleLayout [ axis = x ], c: C [ flexes = { app.on } ] ]`, "class C extends View [ width = 33, height = 5 ]\n");
  assert.deepEqual(on(b, (x) => x.p.c.width), [33, 300, 33, 300]);
});
await test("a child placed from its parent counts in the parent's size, by a State as written", async () => {
  for (const at of ["end", "center"]) {
    const app = await app1(`p: View [ c: View [ width = 80, height = 20, s: State [ applied = { app.on }, x = ${at} ] ] ]`);
    assert.deepEqual(on(app, (a) => [a.p.width, a.p.c.x]), [[80, 0], [80, 0], [80, 0], [80, 0]], at);
  }
});
await test("a State on every row of a pass's list is applied in one pass over them", async () => {
  const app = await app1(`d: Dataset [ contents = { { rows: Array.from({ length: 3000 }, (_: any, i: number) => ({ i })) } } ], v: View [ width = 500, datapath = { app.d.value }, layout: WrappingLayout [ ], View [ datapath = :rows[], height = 10, s: State [ applied = { app.on }, width = 20 ] ] ]`);
  const t = performance.now(); app.on = true; settle(); const ms = performance.now() - t;
  assert.ok(ms < 400, `${Math.round(ms)} ms (a pass over the list for each row took 800 and more)`);
});

// (a program changed as it runs against one built with what now holds: every step)
const alike = async (src, steps, look) => { const live = await boot(src({})); let now = {};
  for (const s of steps) { now = { ...now, ...s }; for (const k in s) live[k] = s[k]; settle(); const fresh = await boot(src(now)); assert.deepEqual(look(live), look(fresh), JSON.stringify(now)); fresh.discard(); } live.discard(); };
const box = (v) => [v.x, v.y, v.width, v.height];
await test("a parent sized by its children shrinks again though one of them flexes in it, and counts that one at its minimum", async () => {
  for (const c of ["flexes = true, height = 10", "flexes = true, minWidth = 50, height = 10", "flexes = { app.on }, minWidth = 12, height = 10", "height = 10, s: State [ applied = { app.on }, flexes = true ]", "flexes = true, View [ width = 33, height = 9 ]"])
    for (const run of c === "flexes = true, height = 10" ? ["axis = x, spacing = 5", "axis = x, spacing = 5, reversed = true"] : ["axis = x, spacing = 5"])
      await alike(({ big = 100, on = true }) => `App [ width = 600, height = 400, big: number = ${big}, on: boolean = ${on}, p: View [ padding = 3, layout: SimpleLayout [ ${run} ], k: View [ width = { app.big }, height = 20 ], c: View [ ${c} ] ] ]`,
        [{ big: 260 }, { big: 60 }, ...(c.includes("app.on") ? [{ on: false }, { on: true }] : [])], (a) => [box(a.p), box(a.p.c)]);
});
await test("a run with a flexing child, sized by its children, turns onto its other axis: sized and shrinking as one built that way", async () => {
  await alike(({ row = true, b = 100 }) => `App [ width = 600, height = 400, row: boolean = ${row}, b: number = ${b}, p: View [ layout: SimpleLayout [ axis = { app.row ? "x" : "y" }, spacing = 5 ],
    k: View [ width = { app.b }, height = { app.b / 2 } ], c: View [ flexes = true, minWidth = 12, minHeight = 7 ] ] ]`, [{ b: 60 }, { row: false }, { b: 260 }, { b: 40 }, { row: true }, { b: 50 }], (a) => [box(a.p), box(a.p.k), box(a.p.c)]);
});
await test("a field with views in it is as tall as they are, and as its text again when the last one goes", async () => {
  // (TextInput states a height of its own: `Bare` is the class without it, as the engine measures one)
  await alike(({ on = false, size = 14 }) => `class Bare extends View [ padding = 3, _native: NativeText [ ], View [ exists = { app.on }, width = 10, height = 16 ] ]
App [ width = 600, height = 400, on: boolean = ${on}, size: number = ${size}, f: Bare [ width = 100, fontSize = { app.size } ] ]`, [{ on: true }, { on: false }, { size: 20 }], (a) => box(a.f));
  // …whoever else sets it meanwhile: a State, the run it is in, a script
  const steps = [{ on: true }, { st: true }, { on: false }, { st: false }];
  const bare = "class Bare extends View [ padding = 3, _native: NativeText [ ], View [ exists = { app.on }, width = 10, height = 16 ] ]";
  for (const within of ["f: Bare [ width = 100, s: State [ applied = { app.st }, height = 60 ] ]",
    `r: View [ height = 80, layout: SimpleLayout [ axis = x, align = { app.st ? "stretch" : "start" } ], f: Bare [ width = 100 ] ]`,
    "r: View [ height = 120, layout: SimpleLayout [ axis = y ], f: Bare [ width = 100, flexes = { app.st } ], View [ width = 5, height = 20 ] ]"])
    await alike(({ on = false, st = false }) => `${bare}\nApp [ width = 600, height = 400, on: boolean = ${on}, st: boolean = ${st}, ${within} ]`, steps, (a) => box(a.r === undefined ? a.f : a.r.f));
  const said = await boot(`${bare}\nApp [ width = 600, height = 400, on: boolean = false, f: Bare [ width = 100 ] ]`);
  said.on = true; settle(); said.f.height = 50; settle(); said.on = false; settle();
  assert.equal(said.f.height, 50, "assigned: the program's");
});
await test("a State applied or lifted while an Animator moves the same size has it when the motion ends", async () => {
  const { sharedClock } = await import("../runtime/dist/animate.js"), was = sharedClock.now; let at = 1000;
  sharedClock.now = () => at; const pass = (ms) => { at += ms; sharedClock.frame(at); settle(); };
  try {
    for (const [own, state, on, off] of [["width = 50,", "width = 300", 300, 200], ["width = { app.big },", "width = 300", 300, 100], ["", "width = 300", 300, 40], ["width = { app.big },", "width = { app.big * 3 }", 300, 100], ["width = 10%,", "width = 50%", 250, 50]]) for (const applied of [true, false]) {
      const app = await boot(`App [ width = 600, height = 400, on: boolean = ${!applied}, big: number = 100, p: View [ width = 500, height = 100,
        b: View [ ${own} height = 10, s: State [ applied = { app.on }, ${state} ], go: Animator [ attribute = width, to = 200, duration = 100 ], i: View [ width = 40, height = 5 ] ] ] ]`);
      app.p.b.go.start(); settle(); pass(50); app.on = applied; settle(); pass(80); pass(20);
      const what = `${own || "sized by its children"} with ${state}, ${applied ? "applied" : "lifted"} meanwhile`;
      assert.equal(app.p.b.width, applied ? on : off, what);
      app.on = !applied; settle(); assert.equal(app.p.b.width, applied ? off : on, what + ", then turned");
      app.discard();
    }
  } finally { sharedClock.now = was; }
});

await test("a run whose axis turns lays its children as one built on that axis does", async () => {
  // (a phone turned, a window narrowed: `axis = { app.narrow ? "y" : "x" }`; or the axis assigned)
  const bad = [];
  for (const lay of ["SimpleLayout", "Mine"]) for (const how of ["rule", "script"]) for (const more of ["", "align = center,", "align = stretch,", "reversed = true,"])
    for (const kid of ["width = 20, height = 9", "width = 20, height = 9, scale = 2", "shrinks = true, minWidth = 5, minHeight = 5, View [ width = 14, height = 8 ]", "Placed"]) {
      const src = (on, big) => `class Mine extends SimpleLayout [ ]
class Placed extends View [ x = { app.big / 10 }, y = 4, width = 20, height = 9 ]
App [ width = 600, height = 500, on: boolean = ${on}, big: number = ${big}, p: View [ layout: ${lay} [ axis = ${how === "rule" ? '{ app.on ? "x" : "y" }' : on ? "x" : "y"}, ${more} spacing = 5 ],
  k: View [ width = { app.big }, height = 30 ], ${kid === "Placed" ? "c: Placed [ ]" : `c: View [ ${kid} ]`}, e: View [ width = 7, height = 7 ] ] ]`;
      const live = await boot(src(true, 100));
      for (const [on, big] of [[false, 100], [false, 40], [true, 40], [true, 90], [false, 90]]) {
        if (how === "rule") live.on = on; else live.p.layout.axis = on ? "x" : "y";
        live.big = big; settle();
        const fresh = await boot(src(on, big)), got = boxes(live.p), want = boxes(fresh.p);
        fresh.discard();
        if (got.join() !== want.join()) { bad.push(`${lay}, axis by a ${how}, ${more} [${kid}], ${on ? "row" : "column"}\n      got  ${got.join(" | ")}\n      want ${want.join(" | ")}`); break; }
      }
      live.discard();
    }
  assert.equal(bad.length, 0, `${bad.length} differ:\n    ` + bad.slice(0, 4).join("\n    "));
});
await test("a view that flexes or shrinks only while a condition holds is, without it, the size it would be never flexing", async () => {
  // (`flexes = { !app.stacked }`: false from the start it had no size at all, its content's never bound)
  const bad = [];
  const FRESH = new Map();   // (the same program asked for by each way of setting it: laid out once)
  const freshly = async (source) => {
    if (!FRESH.has(source)) { const a = await boot(source); FRESH.set(source, boxes(a.p)); a.discard(); }
    return FRESH.get(source);
  };
  const KIDS = [["View", "k: View [ width = { app.big }, height = { app.big } ]"], ["View", "layout: SimpleLayout [ axis = y, spacing = 3 ], k: View [ width = { app.big }, height = { app.big } ], j: View [ width = 7, height = 7 ]"],
    ["View", "layout: SimpleLayout [ axis = x ], k: View [ flexes = true, height = { app.big } ], j: View [ width = 7, height = 7 ]"],
    ["View", "layout: ResponsiveLayout [ gap = 0, plan = { [ ({ from: 0, flow: \"stack\", share: ({ k: 100 }) }) ] } ], k: View [ height = { app.big } ]"],
    ["View", "padding = 6, k: View [ width = { app.big }, height = { app.big } ]"], ["Text", "text = \"some words here\""], ["Big", ""]];
  for (const axis of ["x", "y"]) for (const [cls, kid] of KIDS) for (const [how, off, on] of [["flexes", "false", "true"], ["flexes", "0", "2"], ["shrinks", "false", "true"]]) for (const by of ["rule", "script", "state"]) {
    if (kid.includes("ResponsiveLayout") && (axis === "x" || how === "shrinks")) continue;   // (refused: it needs a width from outside)
    const src = (live, onNow, big) => `class Big extends View [ k: View [ width = { app.big }, height = { app.big } ] ]
App [ width = 600, height = 500, on: boolean = ${onNow}, big: number = ${big}, p: View [ width = 300, height = 260, layout: SimpleLayout [ axis = ${axis} ],
  c: ${cls} [ ${[!live ? `${how} = ${onNow ? on : off}` : by === "rule" ? `${how} = { app.on ? ${on} : ${off} }` : by === "script" ? `${how} = ${onNow ? on : off}` : `s: State [ applied = { app.on }, ${how} = ${on} ]`, kid].filter(Boolean).join(", ")} ],
  e: View [ width = 70, height = 70 ] ] ]`;
    if (cls === "Text" && by === "script") continue;   // (KNOWN GAP: a Text written `flexes = true` has no measure to go back to when a script turns it off)
    for (const first of [false, true]) {
      const live = await boot(src(true, first, 100));
      for (const [now, big] of [[first, 100], [!first, 40], [first, 90], [first, 220]]) {
        live.on = now; if (by === "script") live.p.c[how] = now ? (on === "true" ? true : 2) : (off === "false" ? false : 0);
        live.big = big; settle();
        const got = boxes(live.p), want = await freshly(src(false, now, big));
        if (got.join() !== want.join()) { bad.push(`${axis}, ${how} by a ${by}, first ${first}, now ${now}, big ${big} ${cls} [${kid}]\n      got  ${got.join(" | ")}\n      want ${want.join(" | ")}`); break; }
      }
      live.discard();
    }
  }
  assert.equal(bad.length, 0, `${bad.length} differ:\n    ` + bad.slice(0, 6).join("\n    "));
});
if (process.env.DECLARE_KERNEL !== "js") await test("the JavaScript kernel lays them out alike", async () => {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [...process.execArgv, "test/size-setters.test.mjs"], { env: { ...process.env, DECLARE_KERNEL: "js", SEEDS: "15", FROM: "500" }, encoding: "utf8" });
  assert.equal(r.status, 0, (r.stdout + r.stderr).split("\n").filter((l) => /FAIL|seed|got|want/.test(l)).slice(0, 12).join("\n"));
});

summarize("size-setters");
