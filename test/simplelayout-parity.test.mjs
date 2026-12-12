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
function source(tag) {
  const axis = pick(["x", "y"]), cross = axis === "x" ? "height" : "width", size = axis === "x" ? "width" : "height";
  const align = pick(["none", "start", "center", "end", "stretch", ...(axis === "x" ? ["baseline"] : [])]);
  const parts = [`layout: ${tag} [ axis = ${axis}, spacing = ${rnd(12) - 2}, align = ${align} ]`];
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
  return `class Defined extends SimpleLayout [ ]\nApp [ width = 800, height = 600, row: View [ ${parts.join(", ")}, ${kids.join(", ")} ] ]`;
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

summarize("simplelayout-parity");
