// VALUES AN INSTANCE TAKES FROM ITS TEMPLATE, AND WHO IS WOKEN WHEN ONE GETS ITS OWN. A value held
// outside the table that nothing decides instance by instance is the template's until an instance is
// given one (engine/values.ts). What must hold: a write to one instance changes that instance alone;
// a rule's first landing in one row runs no other row's rules (building N rows runs each rule a fixed
// number of times, whatever N); and after the first row is given its own value of an attribute, the
// next row's first value wakes that row's readers, not the list's. Counted in rule runs, not time.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate, settle, provideMeasurer, HeadlessBackend } from "../runtime/dist/index.js";
import { setProfileHook, setEngineRuleDescriber } from "../runtime/dist/reactive.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";

provideMeasurer(approximateMeasurer());

async function boot(src) {
  const b = await compileProgram(src, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const app = instantiate(b.program);
  app.$attach(new HeadlessBackend(), null);
  settle();
  return app;
}

// rule runs, counted through the profiler's hook
let runs = 0;
const noop = () => {};
setEngineRuleDescriber((rule) => ({ rule: { id: rule, label: "", owner: null, pushes: false, source: null, sourcePos: null, deps: [] }, cell: -1 }));
setProfileHook({ begin: noop, ran: () => { runs++; }, spent: noop, rastered: noop, built: noop, discarded: noop, before: noop, after: noop, origin: noop, armed: noop, request: () => -1, answered: noop });
const counted = (f) => { runs = 0; f(); settle(); return runs; };

const LIST = `
schema Row [ id: number, label: string ]
class Line [ width = 300, height = { this.open ? 60 : 20 },
    open: boolean = false,
    tone: string = "plain",
    said: string = { this.tone + ":" + :label },
    cap: Text [ text = :label, fontWeight = { classroot.open ? "bold" : "regular" } ],
    mark: TextLabel [ x = center, y = center, text = "x" ]
    ]
App [ width = 400, height = 600,
    rows: Dataset [ schema = [ items[]: Row ] ] { { "items": [] } },
    load(n: number) { app.rows.set(["items"], Array.from({ length: n }, (_: unknown, i: number) => ({ id: i, label: "r" + i }))) },
    table: View [ width = 100%, datapath = { app.rows.value },
        layout: SimpleLayout [ axis = y ],
        Line [ datapath = :items[] ]
        ]
    ]`;

await test("building rows runs each row's rules a fixed number of times: no row's landing wakes another row's rules", async () => {
  const app = await boot(LIST);
  const small = counted(() => app.load(50));
  app.load(0); settle();
  const large = counted(() => app.load(500));
  // (the list's own rule and the App's run once whatever the size: the rest is per row)
  const perRow50 = (small - 3) / 50, perRow500 = (large - 3) / 500;
  assert.ok(Math.abs(perRow50 - perRow500) < 0.1, `rule runs per row: ${perRow50} for 50 rows, ${perRow500} for 500`);
});

await test("a row given its own value changes alone; after the first, the next row's first value wakes that row's readers only", async () => {
  const app = await boot(LIST);
  app.load(200); settle();
  const rows = app.table.children;
  const first = counted(() => { rows[10].open = true; });
  assert.equal(rows[10].height, 60);
  assert.deepEqual(rows.filter((r) => r.height !== 20).length, 1, "one row opened");
  const again = counted(() => { rows[10].open = false; });
  const next = counted(() => { rows[11].open = true; });
  assert.equal(rows[11].height, 60);
  assert.equal(rows[10].height, 20);
  assert.ok(next <= again + 2, `the second row's first write runs what a later write runs (${next} against ${again}), not the list (${first})`);
  // an attribute held as text, the same way
  rows[20].tone = "warm"; settle();
  const tone = counted(() => { rows[21].tone = "cold"; });
  assert.deepEqual([rows[19].said, rows[20].said, rows[21].said], ["plain:r19", "warm:r20", "cold:r21"]);
  assert.ok(tone < 10, `a row's tone wakes that row's formula (${tone} rule runs)`);
});

await test("rows removed and added, their handles reused: each row reads its own value or its template's", async () => {
  const app = await boot(LIST);
  app.load(6); settle();
  let rows = app.table.children;
  rows[1].tone = "a"; rows[4].tone = "b"; rows[4].open = true; settle();
  app.rows.removeAt(["items"], 4); app.rows.removeAt(["items"], 1); settle();
  app.rows.insert(["items"], 0, { id: 90, label: "new0" }); app.rows.insert(["items"], 3, { id: 91, label: "new3" }); settle();
  rows = app.table.children;
  assert.deepEqual(rows.map((r) => [r.said, r.height]), [["plain:new0", 20], ["plain:r0", 20], ["plain:r2", 20], ["plain:new3", 20], ["plain:r3", 20], ["plain:r5", 20]]);
  rows[3].tone = "late"; rows[0].open = true; settle();
  assert.deepEqual(rows.map((r) => [r.said, r.height]), [["plain:new0", 60], ["plain:r0", 20], ["plain:r2", 20], ["late:new3", 20], ["plain:r3", 20], ["plain:r5", 20]]);
});

await test("the only instance of a template, an App's state, and views made at run time with their own values", async () => {
  const app = await boot(`
class Tile [ width = 40, height = 10, mark: number = 1, twice: number = { this.mark * 2 + app.k } ]
App [ width = 300, height = 300, k: number = 0, other: number = 0,
    sum: number = { app.k + app.solo.mark },
    solo: Tile [ mark = 7 ],
    made: View [ y = 100 ]
    ]`);
  assert.deepEqual([app.sum, app.solo.twice], [7, 14]);
  app.k = 3; settle();
  assert.deepEqual([app.sum, app.solo.twice], [10, 17]);
  // (a write to an attribute a rule did not read wakes nothing)
  assert.equal(counted(() => { app.other = 5; }), 0, "nothing read app.other");
  const tiles = [1, 2, 3].map((m) => app.made.createView("Tile", { mark: m }));
  settle();
  assert.deepEqual(tiles.map((t) => t.twice), [5, 7, 9]);
  tiles[1].mark = 10; settle();
  assert.deepEqual(tiles.map((t) => t.twice), [5, 23, 9]);
  assert.equal(app.solo.twice, 17, "the lone Tile is another use site: untouched");
});

summarize("template-values");
