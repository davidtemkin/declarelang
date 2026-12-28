// simplelayout-parity — SimpleLayout as it runs against its place().
//
// SimpleLayout is a built-in class (classes/simple-layout.ts) whose place() defines the arrangement.
// Used as it is, it is placed by the kernel's stack where the stack reaches, and by place() through
// the place pass elsewhere; a subclass that adds nothing always runs place(). Random runs are built
// both ways from one source and, after every settle, every view's x, y, width and height must agree:
// the kernel's stack is held to the definition, and both paths write through one place pass.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compile } from "../compiler/dist/compile-node.js";
import { settleHeadless } from "../compiler/dist/headless.js";
import { settle } from "../runtime/dist/index.js";
import { STACKS } from "../runtime/dist/engine/store.js";

let seed = 41;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 15) % n; };
const pick = (a) => a[rnd(a.length)];
const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

const walk = (v, out = [], p = "app") => {
  out.push([p, v.x, v.y, v.width, v.height]);
  (v.childViews ?? []).forEach((c, i) => walk(c, out, p + "/" + i));
  return out;
};
function same(a, b, where) {
  const ta = walk(a), tb = walk(b);
  assert.equal(ta.length, tb.length, `${where}: view count`);
  for (let i = 0; i < ta.length; i++)
    for (let k = 1; k < 5; k++)
      assert.ok(close(ta[i][k], tb[i][k]), `${where}: ${ta[i][0]} ${["", "x", "y", "width", "height"][k]} runtime ${ta[i][k]} vs place() ${tb[i][k]}`);
}

/** One random run: a parent with a SimpleLayout (`tag`) over a few children. */
function source(tag, reversal = false) {
  const axis = pick(["x", "y"]), cross = axis === "x" ? "height" : "width", size = axis === "x" ? "width" : "height";
  const align = pick(["none", "start", "center", "end", "stretch", ...(axis === "x" ? ["baseline"] : [])]);
  // (reversed: set, from a rule, or left for a script to write later)
  const rev = reversal ? pick([", reversed = true", ", reversed = { app.rev }", ""]) : "";
  const parts = [`layout: ${tag} [ axis = ${axis}, spacing = ${rnd(12) - 2}, align = ${align}${rev} ]`];
  // the parent: a size of its own on the flow (room to flex or shrink in) or none (sized by its children)
  const ownFlow = rnd(3) !== 0, ownCross = rnd(2) === 0;
  const kids = [];
  const n = 2 + rnd(4);
  for (let i = 0; i < n; i++) {
    const k = [];
    if (align === "baseline") {
      k.push(`text = "${pick(["Ag", "word", "x"])}"`, `fontSize = ${10 + rnd(14)}`);
      if (rnd(4) === 0) k.push(`flexes = true`);
      kids.push(`Text [ ${k.join(", ")} ]`);
      continue;
    }
    const kind = rnd(4);
    if (kind === 0) k.push(rnd(2) === 0 ? `flexes = true` : `flexes = ${1 + rnd(3)}`);
    // (a shrinking child's flow size is its content's: the run gives it, less what it gives up)
    if (kind === 1) { k.push(`shrinks = true`); k.push(`${axis === "x" ? "minWidth" : "minHeight"} = ${rnd(30)}`); k.push(`Text [ text = "${pick(["a short one", "a much longer line of words", "mid"])}" ]`); }
    if (kind > 1) k.push(`${size} = ${20 + rnd(120)}`);
    if (kind === 0 && rnd(2) === 0) k.push(`${axis === "x" ? "maxWidth" : "maxHeight"} = ${40 + rnd(80)}`);
    // across the flow: a size of its own, or (stretch) one its content gives it
    if (align !== "stretch" || rnd(2) === 0) k.push(`${cross} = ${10 + rnd(60)}`);
    else k.push(`Text [ text = "${pick(["a", "two words", "ok"])}" ]`);
    // (hidden: only a child that neither flexes nor shrinks — KNOWN GAP, engine.md: a hidden flexing or
    // shrinking child is its own size again on the runtime's run, where place() keeps the run's claim)
    if (kind > 1 && rnd(6) === 0) k.push(`visible = false`);
    kids.push(`View [ ${k.join(", ")} ]`);
  }
  if (ownFlow) parts.push(`${size} = ${120 + rnd(300)}`);
  if (ownCross) parts.push(`${cross} = ${60 + rnd(120)}`);
  if (reversal && rnd(3) === 0) parts.push(`padding = ${rnd(3) === 0 ? `[${rnd(9)}, ${rnd(15)}, ${rnd(9)}, ${rnd(21)}]` : rnd(12)}`);
  return `class Defined extends SimpleLayout [ ]\nApp [ width = 800, height = 600, rev: boolean = ${rnd(2) === 0}, row: View [ ${parts.join(", ")}, ${kids.join(", ")} ] ]`;
}

await test("SimpleLayout's runtime arrangement ≡ its place() on 60 random runs × 6 perturbations", async () => {
  let ran = 0;
  for (let t = 0; t < 60; t++) {
    const s0 = seed;
    const srcA = source("SimpleLayout");
    seed = s0;
    const srcB = source("Defined");
    const ra = await compile(srcA, { originDir: process.cwd() }), rb = await compile(srcB, { originDir: process.cwd() });
    assert.equal(ra.errors.length, 0, ra.errors[0]?.message + "\n" + srcA);
    assert.equal(rb.errors.length, 0, rb.errors[0]?.message);
    const a = settleHeadless(ra.program), b = settleHeadless(rb.program);
    settle();
    same(a, b, `run ${t}\n${srcA}\n`);
    // perturb both alike: a child's size, its visibility, the parent's room, the run's settings
    for (let p = 0; p < 6; p++) {
      const i = rnd(a.row.childViews.length);
      const what = pick(["size", "visible", "room", "spacing", "align"]);
      const apply = (app) => {
        const c = app.row.childViews[i], m = app.row.layout;
        const flowSize = m.axis === "x" ? "width" : "height";
        if (what === "visible") { if (c.flexes !== true && !(c.flexes > 0) && c.shrinks !== true) c.visible = !c.visible; }
        else if (what === "size") { try { c[flowSize] = 20 + (p * 37) % 140; } catch { /* the run's */ } }
        else if (what === "room") { try { app.row[flowSize] = 100 + (p * 53) % 300; } catch { /* sized by its children */ } }
        else if (what === "spacing") m.spacing = (p * 3) % 14 - 2;
        else if (what === "align" && m.axis === "x") m.align = ["start", "center", "end", "stretch", "none"][p % 5];
      };
      apply(a); apply(b); settle();
      same(a, b, `run ${t} step ${p} (${what})\n${srcA}\n`);
    }
    a.discard(); b.discard();
    ran++;
  }
  assert.equal(ran, 60);
});

await test("a reversed run — set, from a rule, or written by a script — is laid alike by the kernel's stack and by place(), 60 random runs × 8 perturbations", async () => {
  let ran = 0;
  for (let t = 0; t < 60; t++) {
    const s0 = seed;
    const srcA = source("SimpleLayout", true);
    seed = s0;
    const srcB = source("Defined", true);
    const ra = await compile(srcA, { originDir: process.cwd() }), rb = await compile(srcB, { originDir: process.cwd() });
    assert.equal(ra.errors.length, 0, ra.errors[0]?.message + "\n" + srcA);
    assert.equal(rb.errors.length, 0, rb.errors[0]?.message);
    const a = settleHeadless(ra.program), b = settleHeadless(rb.program);
    settle();
    same(a, b, `reversed run ${t}\n${srcA}\n`);
    for (let p = 0; p < 8; p++) {
      const i = rnd(a.row.childViews.length);
      const what = pick(["rev", "write", "size", "visible", "room", "spacing"]);
      const apply = (app) => {
        const c = app.row.childViews[i], m = app.row.layout;
        const flowSize = m.axis === "x" ? "width" : "height";
        if (what === "rev") app.rev = !app.rev;
        else if (what === "write") { try { m.reversed = !m.reversed; } catch { /* a rule's */ } }
        else if (what === "visible") { if (c.flexes !== true && !(c.flexes > 0) && c.shrinks !== true) c.visible = !c.visible; }
        else if (what === "size") { try { c[flowSize] = 20 + (p * 37) % 140; } catch { /* the run's */ } }
        else if (what === "room") { try { app.row[flowSize] = 100 + (p * 53) % 300; } catch { /* sized by its children */ } }
        else if (what === "spacing") m.spacing = (p * 3) % 14 - 2;
      };
      apply(a); apply(b); settle();
      same(a, b, `reversed run ${t} step ${p} (${what})\n${srcA}\n`);
    }
    a.discard(); b.discard();
    ran++;
  }
  assert.equal(ran, 60);
});

await test("a reversed row: the first child at the far edge, within the row's own room or its children's run; a column too; native when the stack reaches it", async () => {
  const src = `App [ width = 400, height = 300, rev: boolean = true,
    fixed: View [ width = 200, padding = [0, 10, 0, 30], layout: SimpleLayout [ axis = x, spacing = 5, reversed = { app.rev } ],
        a: View [ width = 40, height = 10 ], b: View [ width = 60, height = 10 ] ],
    auto: View [ y = 50, layout: SimpleLayout [ axis = x, spacing = 5, reversed = { app.rev } ],
        a: View [ width = 40, height = 10 ], b: View [ width = 60, height = 10 ] ],
    col: View [ y = 100, height = 100, layout: SimpleLayout [ axis = y, reversed = true ],
        a: View [ width = 10, height = 30 ], b: View [ width = 10, height = 20 ] ] ]`;
  const r = await compile(src, { originDir: process.cwd() });
  assert.equal(r.errors.length, 0, r.errors[0]?.message);
  const app = settleHeadless(r.program);
  settle();
  // (the room 200 less 40 of padding: 160; the run 40 + 5 + 60 = 105)
  assert.deepEqual([app.fixed.a.x, app.fixed.b.x], [120, 55], "a row of its own width: from its far edge, inside its padding");
  assert.deepEqual([app.auto.a.x, app.auto.b.x], [65, 0], "a row sized by its children: mirrored within the run");
  assert.deepEqual([app.col.a.y, app.col.b.y], [70, 50], "a column");
  for (const v of [app.fixed, app.auto, app.col]) assert.notEqual(STACKS[v.layout.$h], undefined, "laid by the kernel's stack, not the pass");
  app.rev = false; settle();
  assert.deepEqual([app.fixed.a.x, app.fixed.b.x, app.auto.a.x, app.auto.b.x], [0, 45, 0, 45], "and forward again");
  app.discard();
});

// reversed: the run from the far end, on SimpleLayout and WrappingLayout
// reversed: the run from the far end, on SimpleLayout and WrappingLayout; a row that reads asks
// for it from the direction in force, which a right-to-left language gives with nothing set
async function bootSrc(src) {
  const r = await compile(src, {});
  assert.equal(r.errors.length, 0, r.errors.map((e) => e.message).join("; "));
  return settleHeadless(r.program);
}
const three = `a: View [ width = 50, height = 20 ], b: View [ width = 50, height = 20 ], c: View [ width = 50, height = 20 ]`;
const xs = (v) => [v.a.x, v.b.x, v.c.x];

await test("reversed: a row from its far edge, in its own width or the run's, a column from the bottom, and back at run time", async () => {
  const app = await bootSrc(`App [ width = 400, height = 300, on: boolean = true,
    own: View [ width = 300, height = 40, layout: SimpleLayout [ axis = x, spacing = 10, reversed = { app.on } ], ${three} ],
    fit: View [ height = 40, layout: SimpleLayout [ axis = x, spacing = 10, reversed = true ], ${three} ],
    col: View [ width = 100, height = 200, layout: SimpleLayout [ axis = y, spacing = 10, reversed = true ], ${three} ] ]`);
  try {
    assert.deepEqual(xs(app.own), [250, 190, 130]);
    assert.deepEqual(xs(app.fit), [120, 60, 0], "a row sized by its children: within the run");
    assert.equal(app.fit.width, 170);
    assert.deepEqual([app.col.a.y, app.col.b.y, app.col.c.y], [180, 150, 120]);
    app.on = false; settle();
    assert.deepEqual(xs(app.own), [0, 60, 120], "forward again");
  } finally { app.discard(); }
});

await test("reversed: a wrapping flow from the right edge, indent and justify mirrored with it", async () => {
  const flow = (lay) => `View [ width = 170, layout: WrappingLayout [ spacing = 10, rowSpacing = 5, ${lay} ], ${three}, d: View [ width = 50, height = 20 ] ]`;
  const app = await bootSrc(`App [ width = 400, height = 300,
    r: ${flow("reversed = true")}, i: ${flow("reversed = true, indent = 20")}, e: ${flow("reversed = true, justify = end")} ]`);
  try {
    assert.deepEqual([...xs(app.r), app.r.d.x, app.r.d.y], [120, 60, 0, 120, 25]);
    assert.deepEqual([...xs(app.i), app.i.d.x], [100, 40, 120, 60], "the first row's indent at the right");
    assert.deepEqual([...xs(app.e), app.e.d.x], [120, 60, 0, 0], "a short last row packed to the far edge");
  } finally { app.discard(); }
});

await test("@direction: the App's language with nothing set, a view's own below it; a reading row follows it", async () => {
  const row = (extra = "") => `View [ width = 300, height = 40, ${extra} layout: SimpleLayout [ axis = x, spacing = 10, reversed = { @direction == "rightToLeft" } ], ${three} ]`;
  const app = await bootSrc(`App [ width = 400, height = 300, language = "ar-MA",
    r: ${row()}, l: ${row("direction = leftToRight,")}, d: View [ dir: string = { @direction } ] ]`);
  try {
    assert.equal(app.d.dir, "rightToLeft");
    assert.deepEqual(xs(app.r), [250, 190, 130]);
    assert.deepEqual(xs(app.l), [0, 60, 120], "a view that sets its own direction");
  } finally { app.discard(); }
  const en = await bootSrc(`App [ width = 400, height = 300, language = "en", r: ${row()} ]`);
  try { assert.deepEqual(xs(en.r), [0, 60, 120]); } finally { en.discard(); }
  // a script's write onto a view whose template never sets the name still reaches what is below it
  const w = await bootSrc(`App [ width = 400, height = 300, language = "en", box: View [ r: ${row()} ] ]`);
  try {
    w.box.direction = "rightToLeft"; settle();
    assert.deepEqual(xs(w.box.r), [250, 190, 130], "a written direction wakes the readers below");
    w.box.direction = "leftToRight"; settle();
    assert.deepEqual(xs(w.box.r), [0, 60, 120]);
  } finally { w.discard(); }
});

await test("reversed: a row written to follow the direction stays on the kernel's stack, forward or turned by the language", async () => {
  const { STACKS } = await import("../runtime/dist/engine/store.js");
  const { handleOf } = await import("../runtime/dist/engine/objects.js");
  const native = (v) => STACKS[handleOf(v.layout)] !== undefined;
  const row = `View [ width = 300, height = 40, layout: SimpleLayout [ axis = x, spacing = 10, reversed = { @direction == "rightToLeft" } ], ${three} ]`;
  const app = await bootSrc(`App [ width = 400, height = 300, language = "en", r: ${row}, s: ${row} ]`);
  try {
    assert.ok(native(app.r) && native(app.s), "forward under en: the kernel's stack");
    assert.deepEqual(xs(app.r), [0, 60, 120]);
    app.language = "ar"; settle();
    assert.deepEqual(xs(app.r), [250, 190, 130], "the language turns every such row");
    assert.deepEqual(xs(app.s), [250, 190, 130]);
    assert.ok(native(app.r), "reversed, still the kernel's stack");
    app.language = "en"; settle();
    assert.deepEqual(xs(app.r), [0, 60, 120], "and back");
    assert.deepEqual(xs(app.s), [0, 60, 120]);
  } finally { app.discard(); }
  const w = await bootSrc(`App [ width = 400, height = 300, r: View [ width = 300, height = 40, layout: SimpleLayout [ axis = x, spacing = 10 ], ${three} ] ]`);
  try {
    assert.ok(native(w.r));
    w.r.layout.reversed = true; settle();
    assert.deepEqual(xs(w.r), [250, 190, 130], "a script's write");
    w.r.layout.reversed = false; settle();
    assert.deepEqual(xs(w.r), [0, 60, 120]);
  } finally { w.discard(); }
});

await test("a run aligns in the size its view's own parent gives it — flexed or stretched, taken and given back — alike by the kernel's stack and by place()", async () => {
  const src = (tag, how, align, axis) => {
    // the view across whose run it aligns: given its size by the outer run (along it: flexes; across it: stretched)
    const cross = axis === "y" ? "width" : "height", outer = how === "flexes" ? (axis === "y" ? "x" : "y") : axis;
    return `class Defined extends SimpleLayout [ ]
    App [ width = 600, height = 500, given: boolean = true,
      p: View [ width = 400, height = 300, layout: SimpleLayout [ axis = ${outer}${how === "stretch" ? ", align = { app.given ? \"stretch\" : \"start\" }" : ""} ],
        o: View [ ${how === "flexes" ? "flexes = { app.given }," : ""} layout: ${tag} [ axis = ${axis}, align = ${align} ],
          i: View [ width = 24, height = 24 ], t: View [ width = 40, height = 12 ] ] ] ]`;
  };
  const load = async (s) => { const r = await compile(s, { originDir: process.cwd() }); assert.equal(r.errors.length, 0, r.errors[0]?.message + "\n" + s); return settleHeadless(r.program); };
  for (const how of ["flexes", "stretch"]) for (const align of ["start", "center", "end"]) for (const axis of ["x", "y"]) {
    const a = await load(src("SimpleLayout", how, align, axis)), b = await load(src("Defined", how, align, axis));
    settle();
    const where = `${how}, ${align}, ${axis}`, [size, at] = axis === "y" ? ["width", "x"] : ["height", "y"];
    const room = axis === "y" ? 400 : 300, own = axis === "y" ? 24 : 24, want = align === "center" ? (room - own) / 2 : align === "end" ? room - own : 0;
    same(a, b, where);
    assert.equal(a.p.o[size], room, where); assert.equal(a.p.o.i[at], want, where);
    for (const given of [false, true, false, true]) { a.given = given; b.given = given; settle(); same(a, b, `${where}, ${given ? "taken" : "given back"}`); }
    assert.equal(a.p.o.i[at], want, `${where}, taken again`);
    a.discard(); b.discard();
  }
});

summarize("simplelayout-parity");
