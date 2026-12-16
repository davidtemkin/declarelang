// ROW-PLAN SLOTS ARE KEYED BY POSITION IN THE ROW, NOT BARE TEMPLATE. A reusable class's
// internal child (Button._run.cap, or any class child reading classroot.<attr>) shares one
// Template across every instance of that class. Keyed only by (list, Template), sibling instances
// in the same replicated row collide in plans.ts: the first instance leads and overwrites every
// sibling's literal and dynamic values.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate, settle, provideMeasurer, HeadlessBackend } from "../runtime/dist/index.js";
import { handleOf } from "../runtime/dist/engine/objects.js";
import { rowHomeOf } from "../runtime/dist/engine/plans.js";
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

function rowViews(list) {
  return list.children;
}

await test("sibling Buttons in a replicated row keep distinct literal, dynamic and subclass labels and widths", async () => {
  const app = await boot(`
class AccentButton extends Button [ ]

class ItemRow [ width = 100%, padding = 8,
    layout: SimpleLayout [ axis = x, spacing = 8, align = center ],
    Text [ width = 80, text = :name ],
    firstBtn: Button [ label = "First", onClick() { } ],
    secondBtn: Button [ label = "Second (much wider)", onClick() { } ],
    thirdBtn: Button [ label = { :dyn }, onClick() { } ],
    fourthBtn: AccentButton [ label = "Accent", onClick() { } ]
    ]

App [ width = 640, height = 240,
    items: Dataset { { "rows": [
        { "id": 1, "name": "Row 1", "dyn": "D1" },
        { "id": 2, "name": "Row 2", "dyn": "Dynamic label number two" },
        { "id": 3, "name": "Row 3", "dyn": "D3" }
        ] } },
    list: View [ width = 100%, datapath = { app.items.value },
        layout: SimpleLayout [ axis = y, spacing = 4 ],
        ItemRow [ datapath = :rows[] ]
        ]
    ]
`);
  const rows = rowViews(app.list);
  assert.equal(rows.length, 3);

  const got = rows.map((r) => [
    r.firstBtn._run.cap.text,
    r.secondBtn._run.cap.text,
    r.thirdBtn._run.cap.text,
    r.fourthBtn._run.cap.text,
  ]);
  assert.deepEqual(got, [
    ["First", "Second (much wider)", "D1", "Accent"],
    ["First", "Second (much wider)", "Dynamic label number two", "Accent"],
    ["First", "Second (much wider)", "D3", "Accent"],
  ]);

  // Measured widths follow each button's own label rather than copying firstBtn's width.
  assert.ok(rows[0].secondBtn.width > rows[0].firstBtn.width, "secondBtn is wider than firstBtn");
  assert.ok(rows[1].thirdBtn.width > rows[0].thirdBtn.width, "dynamic row 2 button is wider than row 1");

  // Sibling slots inside a row have distinct plan homes, while the same slot across rows shares one.
  const h0First = rowHomeOf(handleOf(rows[0].firstBtn._run.cap));
  const h0Second = rowHomeOf(handleOf(rows[0].secondBtn._run.cap));
  const h1First = rowHomeOf(handleOf(rows[1].firstBtn._run.cap));
  const h1Second = rowHomeOf(handleOf(rows[1].secondBtn._run.cap));
  assert.ok(h0First !== null && h0Second !== null);
  assert.notEqual(h0First, h0Second, "sibling buttons in one row do not share a plan home");
  assert.equal(h0First, h1First, "firstBtn slot still shares a plan home across rows");
  assert.equal(h0Second, h1Second, "secondBtn slot still shares a plan home across rows");
});

await test("nested reusable classes reading classroot stay isolated across sibling slots in a row", async () => {
  const app = await boot(`
class Badge [
    tag: string = "?",
    cap: Text [ text = { classroot.tag } ]
    ]

class ActionPair [
    leftTag: string = "L",
    rightTag: string = "R",
    layout: SimpleLayout [ axis = x, spacing = 4 ],
    a: Badge [ tag = { classroot.leftTag } ],
    b: Badge [ tag = { classroot.rightTag } ]
    ]

class PairRow [ width = 100%,
    layout: SimpleLayout [ axis = x, spacing = 8 ],
    p1: ActionPair [ leftTag = "One", rightTag = "Two" ],
    p2: ActionPair [ leftTag = "Three", rightTag = { :dyn } ]
    ]

App [ width = 480, height = 200,
    items: Dataset { { "rows": [
        { "id": 1, "dyn": "Four-A" },
        { "id": 2, "dyn": "Four-B" }
        ] } },
    list: View [ width = 100%, datapath = { app.items.value },
        layout: SimpleLayout [ axis = y ],
        PairRow [ datapath = :rows[] ]
        ]
    ]
`);
  const rows = rowViews(app.list);
  assert.equal(rows.length, 2);
  const got = rows.map((r) => [r.p1.a.cap.text, r.p1.b.cap.text, r.p2.a.cap.text, r.p2.b.cap.text]);
  assert.deepEqual(got, [
    ["One", "Two", "Three", "Four-A"],
    ["One", "Two", "Three", "Four-B"],
  ]);
});

await test("classFor row variants using the same reusable class do not collide", async () => {
  const app = await boot(`
class Entry [ width = 100%, height = 36 ]
class AlphaRow extends Entry [ btn: Button [ label = "Alpha" ] ]
class BetaRow extends Entry [ btn: Button [ label = "Beta" ] ]

App [ width = 400, height = 200,
    items: Dataset { { "rows": [
        { "id": 1, "kind": "a" },
        { "id": 2, "kind": "b" },
        { "id": 3, "kind": "a" },
        { "id": 4, "kind": "b" }
        ] } },
    list: View [ width = 100%, datapath = { app.items.value },
        layout: SimpleLayout [ axis = y ],
        Entry [ datapath = :rows[], classFor = { :kind == "a" ? AlphaRow : BetaRow } ]
        ]
    ]
`);
  const rows = rowViews(app.list);
  assert.deepEqual(rows.map((r) => r.btn._run.cap.text), ["Alpha", "Beta", "Alpha", "Beta"]);
});

await test("mutating a literal attribute on a follower or leader sibling slot isolates the change", async () => {
  const app = await boot(`
class Inner [
    v: string = "init",
    cap: Text [ text = { classroot.v } ]
    ]

class Wrap [
    item: Inner [ v = "static" ]
    ]

class DupRow [ width = 100%,
    layout: SimpleLayout [ axis = x, spacing = 8 ],
    w1: Wrap [],
    w2: Wrap []
    ]

App [ width = 400, height = 200,
    items: Dataset { { "rows": [
        { "id": 1 },
        { "id": 2 },
        { "id": 3 }
        ] } },
    list: View [ width = 100%, datapath = { app.items.value },
        layout: SimpleLayout [ axis = y ],
        DupRow [ datapath = :rows[] ]
        ]
    ]
`);
  const rows = rowViews(app.list);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => [r.w1.item.cap.text, r.w2.item.cap.text]), [
    ["static", "static"],
    ["static", "static"],
    ["static", "static"],
  ]);

  // Mutate second slot on a follower row: only that row's second slot changes.
  rows[1].w2.item.v = "follower-edit";
  settle();
  assert.deepEqual(rows.map((r) => [r.w1.item.cap.text, r.w2.item.cap.text]), [
    ["static", "static"],
    ["static", "follower-edit"],
    ["static", "static"],
  ]);

  // Mutate second slot on the leader row: plan faults so row 2 stays "static" (never copies leader).
  rows[0].w2.item.v = "leader-edit";
  settle();
  assert.deepEqual(rows.map((r) => [r.w1.item.cap.text, r.w2.item.cap.text]), [
    ["static", "leader-edit"],
    ["static", "follower-edit"],
    ["static", "static"],
  ]);
});

await test("a row's formula that uses the row itself as a value answers for that row, not the first", async () => {
  const app = await boot(`
App [ width = 220, height = 140,
    chosen: View? = null,
    items: Dataset { { "rows": [ { "id": "a" }, { "id": "b" }, { "id": "c" } ] } },
    list: View [ width = 100%, datapath = { app.items.value },
        layout: SimpleLayout [ axis = y ],
        View [ datapath = :rows[], width = 100%, height = 30,
            isChosen: boolean = { app.chosen == this },
            selfRef: object? = { this } ] ] ]
`);
  const rows = rowViews(app.list);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.selfRef === r), [true, true, true], "each row's { this } is that row");
  app.chosen = rows[1]; settle();
  assert.deepEqual(rows.map((r) => r.isChosen), [false, true, false], "only the chosen row matches");
});

summarize("row-plan-slots");
