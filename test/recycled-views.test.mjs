// recycled-views — a view that goes leaves nothing for the view built in its place. When a list
// replaces a row in one update, the new row is often built on the place the old one held; what the
// runtime kept for the old view — a layout's record of having placed it, a row list waiting to be
// shown — must not carry over to the new one.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate } from "../runtime/dist/instantiate.js";
import { settle, provideMeasurer } from "../runtime/dist/index.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";
import { clock } from "../runtime/dist/driven-clock.js";

provideMeasurer(approximateMeasurer());

async function boot(src) {
  const b = await compileProgram(src, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const app = instantiate(b.program);
  settle();
  return app;
}

console.log("recycled views: nothing of a view that went reaches the view built in its place");

await test("a TweenLayout holds a new row hidden until its glide lands, though the row was built where a removed one stood", async () => {
  // (tween-pass.ts: the layout's record of the children it has placed kept the removed row, and the
  // new row given its place was taken for one already placed: shown at once, from the top, not
  // arriving. A leaving row is held until its glide lands, so the place is free only after that.)
  const app = await boot(`class Stack extends TweenLayout [ duration = 400,
      place() { return this.laid().map((c, i) => ({ x: 0, y: i * 40, w: 100, h: 40, vis: true })) } ]
    App [ width = 200, height = 300,
      d: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 } ] } },
      list: View [ width = 100, datapath = { app.d.value }, layout: Stack [ ], View [ datapath = :rows[], identityKey = :id, rid: number = { :id } ] ]
    ]`);
  const row = (id) => app.list.childViews.find((c) => c.rid === id);
  // the last row leaves, its glide lands; then a new row arrives
  app.d.set(["rows"], [{ id: 1 }, { id: 2 }]);
  settle();
  for (let i = 0; i < 60; i++) clock.step(16.7);
  assert.equal(app.list.childViews.length, 2, "the row that left is gone");
  app.d.set(["rows"], [{ id: 1 }, { id: 2 }, { id: 9 }]);
  settle();
  assert.ok(row(9) !== undefined, "the new row is there");
  assert.equal(row(9).visible, false, "an arrival is held hidden until the glide lands, as any arrival is");
  assert.equal(row(9).y, 80, "…at its own destination");
  clock.auto();
});

summarize("recycled-views");
