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

await test("a gliding layout places a new row at its own place, though the row was built where a removed one stood", async () => {
  // (glide-pass.ts keeps the children it has placed and where each last stood: a row built in the
  // place of one that went is new to it, so it is placed where it belongs, not glided in from the
  // removed row's place)
  const app = await boot(`class Stack extends Layout [
      place() { return this.laid().map((c, i) => ({ x: 0, y: i * 40, w: 100, h: 40 })) } ]
    App [ width = 200, height = 300,
      d: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 } ] } },
      list: View [ width = 100, datapath = { app.d.value }, layout: Stack [ glides = true, duration = 400 ], View [ datapath = :rows[], identityKey = :id, rid: number = { :id } ] ]
    ]`);
  const row = (id) => app.list.childViews.find((c) => c.rid === id);
  // the first row leaves, and the rest glide up; then a new row arrives at the end
  app.d.set(["rows"], [{ id: 2 }, { id: 3 }]);
  settle();
  for (let i = 0; i < 60; i++) clock.step(16.7);
  assert.equal(app.list.childViews.length, 2, "the row that left is gone");
  assert.deepEqual([row(2).y, row(3).y], [0, 40], "the rest have glided to their places");
  app.d.set(["rows"], [{ id: 2 }, { id: 3 }, { id: 9 }]);
  settle();
  assert.ok(row(9) !== undefined, "the new row is there");
  assert.equal(row(9).y, 80, "an arrival is placed at its own place at once, not glided from where the removed row stood");
  clock.auto();
});

summarize("recycled-views");
