// kernel-vis — the kernel's visibility rule against the JS walk it replaces.
// Random view trees, random transforms, scrolls and sizes, random writes; after
// every settle the public facts (onScreen, visibleRect, apparentScale — landed
// by the kernel rule through the delivery rule) must equal readVisibility()
// (the runtime's own ancestor walk) on every view, within float noise.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compile } from "../compiler/dist/compile-node.js";
import { settleHeadless } from "../compiler/dist/headless.js";
import { settle } from "../runtime/dist/index.js";
import { kernel } from "../runtime/dist/reactive.js";
import { rootFrameBox, rootTransform } from "../runtime/dist/interaction.js";
import { isView } from "../runtime/dist/view-facts.js";

let seed = 7;
// the HIGH bits: an LCG's low bits cycle in a few steps, which made every tree alike
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 15) % n; };
const pick = (a) => a[rnd(a.length)];

// THE ORACLE: the ancestor walk the kernel rule replaces — hidden anywhere up the chain is off; else
// the view's root-frame box, cut by the root, in its own units, at the chain's scale
function readVisibility(v) {
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  for (let a = v; a !== null; a = isView(a.parent) ? a.parent : null) if (!a.visible) return { on: false, rect: null, scale: rootTransform(v).scale * dpr };
  const t = rootTransform(v), b = rootFrameBox(v), r = v.$root ?? v;
  const ix = Math.max(b.x, 0), iy = Math.max(b.y, 0);
  const iw = Math.min(b.x + b.width, r.width) - ix, ih = Math.min(b.y + b.height, r.height) - iy;
  if (iw <= 0 || ih <= 0) return { on: false, rect: null, scale: t.scale * dpr };
  const k = t.scale === 0 ? 1 : t.scale;
  return { on: true, rect: { x: (ix - b.x) / k, y: (iy - b.y) / k, width: iw / k, height: ih / k }, scale: t.scale * dpr };
}
const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
function check(v, name) {
  const js = readVisibility(v);
  assert.equal(v.onScreen, js.on, `${name}: onScreen ${v.onScreen} vs js ${js.on}`);
  assert.ok(close(v.apparentScale, js.scale), `${name}: apparentScale ${v.apparentScale} vs js ${js.scale}`);
  const r = v.visibleRect, jr = js.rect ?? { x: 0, y: 0, width: 0, height: 0 };
  for (const k of ["x", "y", "width", "height"]) assert.ok(close(r[k], jr[k]), `${name}: visibleRect.${k} ${r[k]} vs js ${jr[k]}`);
}

await test("kernel visibility ≡ readVisibility on 40 random trees × 8 perturbations", async () => {
  for (let t = 0; t < 40; t++) {
    // a tree: root(App) → up to 3 levels, each view maybe scrolling, transformed
    const names = [];
    const gen = (depth, prefix) => {
      let out = "";
      const n = depth === 0 ? 3 : rnd(3);
      for (let i = 0; i < n; i++) {
        const name = `${prefix}${i}`; names.push(name);
        const parts = [`x = ${rnd(400) - 50}`, `y = ${rnd(300) - 50}`, `width = ${50 + rnd(300)}`, `height = ${30 + rnd(200)}`];
        if (rnd(3) === 0) parts.push(`scale = ${(0.5 + rnd(20) / 10).toFixed(2)}`);
        if (rnd(4) === 0) parts.push(`rotation = ${rnd(90) - 45}`);
        if (rnd(5) === 0) parts.push(`skewX = ${rnd(30) - 15}`);
        if (rnd(4) === 0) parts.push(`pivotX = ${rnd(100)}, pivotY = ${rnd(60)}`);
        if (rnd(3) === 0) parts.push(`scrolls = y, scrollStartY = ${rnd(120)}`);
        if (rnd(6) === 0) parts.push(`visible = false`);
        if (rnd(7) === 0) parts.push(`ignoreScroll = true`);
        const kids = depth < 2 ? gen(depth + 1, name + "_") : "";
        out += `${name}: View [ ${parts.join(", ")}${kids ? ", " + kids : ""} ]${i < n - 1 ? ", " : ""}`;
      }
      return out;
    };
    const body = gen(0, "v");
    // every view reads its own facts, so every feed arms
    const src = `App [ width = 800, height = 600, ${body}, probe: Text [ text = { [${names.map((n) => `app.${n.split("_").map((s, i, a) => a.slice(0, i + 1).join("_")).join(".")}.onScreen`).join(", ")}].join(",") } ] ]`;
    const r = await compile(src, { originDir: process.cwd() });
    assert.ok(r.errors.length === 0, "compile: " + (r.errors[0]?.message ?? ""));
    const app = settleHeadless(r.program);
    const views = names.map((n) => n.split("_").reduce((v, _, i, a) => v[a.slice(0, i + 1).join("_")], app));
    // (the probe Text reads every view's onScreen, so every fact is armed)
    settle();
    if (process.env.KV_DUMP && t === 0) console.log(src);
    views.forEach((v, i) => check(v, `tree ${t} ${names[i]}`));
    for (let p = 0; p < 8; p++) {
      const v = pick(views);
      const what = pick(["x", "y", "width", "height", "scale", "rotation", "scrollY", "visible", "skewY", "pivotX"]);
      if (what === "visible") v.visible = !v.visible;
      else if (what === "scrollY") { v.scrolls = "y"; v.scrollY = rnd(200); }
      else if (what === "scale") v.scale = 0.3 + rnd(25) / 10;
      else if (what === "rotation" || what === "skewY") v[what] = rnd(120) - 60;
      else v[what] = rnd(500) - 100;
      if (rnd(3) === 0) { app.width = 400 + rnd(800); app.height = 300 + rnd(600); }
      settle();
      views.forEach((vv, i) => check(vv, `tree ${t} step ${p} ${names[i]}`));
    }
    app.discard();
  }
});

await test("a 3D transform on the chain hands the facts back to the JS walk", async () => {
  const src = `App [ width = 800, height = 600, a: View [ x = 10, y = 10, width = 300, height = 200, b: View [ x = 20, y = 20, width = 100, height = 50 ] ] ]`;
  const r = await compile(src, { originDir: process.cwd() });
  const app = settleHeadless(r.program);
  void app.a.b.onScreen; settle();
  check(app.a.b, "flat");
  app.a.rotateX = 30; settle();
  check(app.a.b, "after rotateX");
  app.a.b.x = 200; settle();
  check(app.a.b, "after a later move under 3D");
  app.discard();
});

await test("many views watched: one taking its own extension re-links its own walk and those inside it, no other's", async () => {
  const n = 300;
  const r = await compile(`App [ width = 100, height = 100, list: View [ ${Array.from({ length: n }, (_, k) => `v${k}: View [ width = 9, height = 1, in: View [ width = 5, height = 1 ] ]`).join(", ")} ] ]`, { originDir: process.cwd() });
  const app = settleHeadless(r.program), K = kernel(), was = K.visRewire;
  let calls = 0;
  K.visRewire = (rule) => { calls++; return was(rule); };
  try {
    for (let k = 0; k < n; k++) void app.list[`v${k}`].in.apparentScale;
    settle();
    assert.ok(calls <= n, `${calls} walks re-linked as ${n} views were first watched`);
    calls = 0;
    app.list.v7.scale = 2; settle();
    assert.equal(calls, 1, "a parent scaled: the one view in it");
    check(app.list.v7.in, "inside the scaled one");
    check(app.list.v8.in, "beside it");
    calls = 0;
    app.list.scale = 3; settle();
    assert.equal(calls, n, "the list scaled: all of them");
    check(app.list.v7.in, "inside both");
  } finally { K.visRewire = was; }
  app.discard();
});

summarize("kernel-vis");
