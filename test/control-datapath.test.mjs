// control-datapath — a control that lists its own rows (Segmented, TabBar, Breadcrumb, Tree, DataGrid,
// ShortcutsPanel, RollingNumber) keeps that list in a view of its own, so its `datapath` is its user's:
// given one record, or itself a row of a list, it draws every row it draws alone.
import assert from "node:assert/strict";
import { compile, settleHeadless } from "../compiler/dist/compile-node.js";
import { settle } from "../runtime/dist/index.js";
import { test, summarize } from "./harness.mjs";

const AB = `items = { [({ id: "a", label: "A" }), ({ id: "b", label: "B" })] }`;
// the control, what one of its rows is called, how many it draws, and a read of the record it was given
const CONTROLS = {
  Segmented: [AB, "SegmentedItem", 2, "value <-> :v", (c) => c.value, "b"],
  TabBar: [AB, "TabBarTab", 2, "value <-> :v", (c) => c.value, "b"],
  Breadcrumb: [AB, "Breadcrumb(Step|Current|Link)", 2, "accessibilityLabel = :v", (c) => c.accessibilityLabel, "b"],
  Tree: [`width = 200, ${AB}`, "TreeRow", 2, "value <-> :v", (c) => c.value, "b"],
  DataGrid: [`width = 200, height = 120, columns = { [({ id: "label", title: "Label", width: 80 })] }, ${AB}`, "DataGridRow", 2, "accessibilityLabel = :v", (c) => c.accessibilityLabel, "b"],
  ShortcutsPanel: [`visible = true, list = { [({ label: "Save", key: "S", enabled: true })] }`, "ShortcutsPanel(Head|Line)", 2, "accessibilityLabel = :v", (c) => c.accessibilityLabel, "b"],
  RollingNumber: ["", "RollingDigit", 2, "value = :n", (c) => c.value, 34],
};

const boot = async (body) => {
  const r = await compile(`App [ width = 600, height = 800, fill = white,
  d: Dataset { { "rows": [ { "id": 1, "n": 12, "v": "a" }, { "id": 2, "n": 34, "v": "b" } ], "one": { "id": 3, "n": 34, "v": "b" } } },
  col: View [ width = 100%, datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
    ${body} ] ]`, {});
  assert.equal(r.errors.length, 0, r.errors[0]?.message);
  assert.deepEqual((r.diagnostics ?? []).filter((d) => d.code === "DECLARE4054"), [], "no warning that the control loses its rows");
  const app = settleHeadless(r.program);
  settle();
  return app;
};
const rows = (v, name) => v.childViews.reduce((n, c) => n + rows(c, name), new RegExp(`^${name}$`).test(v.constructor.name) ? 1 : 0);

for (const [name, [attrs, row, n, bound, read, want]] of Object.entries(CONTROLS)) await test(`${name}: its rows are there given a record, and as a row of a list`, async () => {
  const written = [attrs, bound].filter(Boolean).join(", ");
  for (const [how, path, count] of [["one record", ":one", 1], ["a list", ":rows[]", 2]]) {
    const app = await boot(`${name} [ datapath = ${path}, ${written} ]`);
    try {
      const made = app.col.childViews;
      assert.equal(made.length, count, how);
      for (const c of made) assert.equal(rows(c, row), n, `${how}: ${name}'s own rows`);
      assert.equal(read(made[count - 1]), want, `${how}: and what is written on it reads the record`);
    } finally { app.discard(); }
  }
});

await test("a choice bound to a record's field shows it, whatever its type: a string, a number", async () => {
  const app = await boot(`View [ datapath = :one, layout: SimpleLayout [ axis = y ],
    Segmented [ ${AB}, value <-> :v ], Combobox [ items = { ["a", "b"] }, value <-> :v ],
    Segmented [ items = { [({ id: 12, label: "12" }), ({ id: 34, label: "34" })] }, value <-> :n ] ]`);
  try { assert.deepEqual(app.col.childViews[0].childViews.map((c) => c.value), ["b", "b", 34]); } finally { app.discard(); }
});

await test("a segment is a radio button; in a tab bar, a tab", async () => {
  const app = await boot(`Segmented [ ${AB}, value = { "a" }, commit(v: object) { } ], TabBar [ ${AB}, value = { "a" }, commit(v: object) { } ]`);
  try {
    const [seg, tab] = app.col.childViews.map((c) => c.segs()[0]);
    assert.deepEqual([seg.accessibilityRole, seg.accessibilityChecked], ["radio", true]);
    assert.deepEqual([tab.accessibilityRole, tab.accessibilityChecked, tab.accessibilitySelected], ["tab", null, true]);
  } finally { app.discard(); }
});

summarize("control-datapath");
