// datagrid-editing — a DataGrid cell's editing, in Chrome through declare-verify,
// where a field's selection is the native field's: a cell entered by Enter or F2
// starts with its text selected, so what is typed replaces it — the grid's own
// field, a text field in an editor of your own, and a combobox's entry. And ⌘A
// on a selected cell selects every row.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-grid-edit-");
const run = (file, script) => spawnSync("node", [join(ROOT, "tools", "verify.mjs"), file, "--assert", script], { cwd: ROOT, encoding: "utf8" });

writeFileSync(join(DIR, "grid.declare"), `class NoteEdit extends View [ width = 100%, height = 100%,
    f: TextInput [ width = 100%, accessibilityLabel = "Note edit", value = { "" + :n }, commit(v: string) { :n = v } ] ]
class CatEdit extends View [ width = 100%, height = 100%,
    c: Combobox [ width = 100%, accessibilityLabel = "Category", items = { ["Software", "Advertising"] },
        value = { :cat }, commit(v: object) { :cat = v } ] ]
App [ width = 700, height = 300,
    data: Dataset { { "rows": [ { "id": "a", "t": "One", "n": "xyz", "cat": "Software" }, { "id": "b", "t": "Two", "n": "w", "cat": "Advertising" } ] } },
    g: DataGrid [ width = 660, height = 200, accessibilityLabel = "Grid", selects = "multi",
        items = { app.data.value.rows },
        columns = { [ { id: "t", title: "Title", width: 160, edit: true },
                      { id: "n", title: "Note", width: 160, editor: "NoteEdit" },
                      { id: "cat", title: "Category", width: 200, editor: "CatEdit" } ] } ] ]`);

writeFileSync(join(DIR, "enter.mjs"), `export default async ({ drive, page, expect }) => {
  const sel = () => page.evaluate(() => { const el = document.activeElement; return [el.selectionStart, el.selectionEnd, el.value]; });
  await page.getByRole("gridcell", { name: "One" }).click();
  await drive.settleMotion();
  // ⌘A or Ctrl+A on a selected cell selects every row, not the cell's text
  await page.keyboard.press("Meta+a");
  await drive.settleMotion();
  expect(await page.evaluate(() => window.__declare.find("app.g").selection.length)).toBe(2);
  await drive.key("F2");
  await drive.settleMotion();
  expect(await sel()).toEqual([0, 3, "One"]);
  await drive.key("Tab");
  await drive.settleMotion();
  await drive.key("Enter");
  await drive.settleMotion();
  expect(await sel()).toEqual([0, 3, "xyz"]);
  await drive.key("Tab");
  await drive.settleMotion();
  await drive.key("Enter");
  await drive.settleMotion();
  expect(await sel()).toEqual([0, 8, "Software"]);
};`);

await test("a cell entered by Enter or F2 starts with its text selected: the grid's own field, your editor's field, a combobox's entry; ⌘A selects the rows", () => {
  const r = run(join(DIR, "grid.declare"), join(DIR, "enter.mjs"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

writeFileSync(join(DIR, "click.mjs"), `export default async ({ drive, page, expect }) => {
  const sel = () => page.evaluate(() => { const el = document.activeElement; return [el.tagName, el.selectionStart, el.selectionEnd, el.value]; });
  const cell = page.getByRole("gridcell", { name: "One" });
  const box = await cell.boundingBox();
  await cell.click();
  await drive.settleMotion();
  // a second click on the active cell opens its edit, on the click, with the caret where it landed:
  // far right of the text is its end
  await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
  await drive.settleMotion();
  expect(await sel()).toEqual(["INPUT", 3, 3, "One"]);
};`);
await test("a second click on the active cell opens its edit with the caret where the click landed (TextInput.offsetAt)", () => {
  const r = run(join(DIR, "grid.declare"), join(DIR, "click.mjs"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
writeFileSync(join(DIR, "read.declare"), `App [ width = 600, height = 300,
    d: Dataset { { "rows": [ { "id": 1, "a": "x", "b": "y" }, { "id": 2, "a": "z", "b": "w" } ] } },
    g: DataGrid [ width = 500, height = 200, accessibilityLabel = "G", items = { app.d.value.rows },
        columns = { [ { id: "a", title: "A", width: 100 }, { id: "b", title: "B", width: 100 } ] } ] ]`);
writeFileSync(join(DIR, "outline.mjs"), `export default async ({ drive, page, expect }) => {
  const at = () => page.evaluate(() => { const v = window.__declare.find("app.g")._activeView; return { active: v != null, outlined: v != null && v._outlined() === true }; });
  await page.getByRole("gridcell", { name: "z" }).click(); await drive.settleMotion();
  expect(await at()).toEqual({ active: true, outlined: false });
  await drive.key("ArrowRight"); await drive.settleMotion();
  expect(await at()).toEqual({ active: true, outlined: true });
};`);

await test("a grid only read and selected: a press makes a cell active, for a screen reader, with no outline; the keyboard outlines it", () => {
  const r = run(join(DIR, "read.declare"), join(DIR, "outline.mjs"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// ── the rows scroll in a pane under the header ───────────────────────────────

const GRID200 = (theme) => `${theme}App [ width = 600, height = 400,
    rows: array = { Array.from({ length: 200 }, (_, i) => ({ id: "r" + i, a: "Row " + i, b: "v" + i })) },
    g: DataGrid [ x = 20, y = 20, width = 500, height = 238, accessibilityLabel = "G", stroke = { Stroke(2, 0x808080) }, items = { app.rows },
        columns = { [ { id: "a", title: "A", width: 200 }, { id: "b", title: "B", width: 200 } ] } ],
    auto: DataGrid [ x = 20, y = 280, width = 500, items = { app.rows.slice(0, 2) },
        columns = { [ { id: "a", title: "Auto", width: 200 } ] } ] ]`;
writeFileSync(join(DIR, "scroll.declare"), GRID200(""));
writeFileSync(join(DIR, "scroll.mjs"), `export default async ({ drive, page, expect }) => {
  const g = () => page.evaluate(() => { const g = window.__declare.find("app.g"); return { y: g.body.scrollY, h: g.body.height, head: g.headerHeight, active: g.activeIndex, range: g.body.contentHeight, rh: g.body.children.find((c) => c._isGridRow).height }; });
  const box = (role, name) => page.getByRole(role, { name, exact: true }).boundingBox();
  const s0 = await g();
  expect(s0.h).toBe(238 - s0.head - 2);            // (inside the outline, 2 wide)
  // the header stays where it is while the wheel moves the rows, and only the pane scrolls
  const h0 = await box("columnheader", "A");
  await drive.wheel("app.g.body", 300); await drive.settleMotion();
  expect((await g()).y).toBe(300);
  expect(await box("columnheader", "A")).toEqual(h0);
  // the pane's box, and so its scroll bar, starts below the header
  const top = await page.evaluate(() => Math.min(...[...document.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.clientHeight > 100 && e.clientHeight < 300).map((e) => e.getBoundingClientRect().top)));
  expect(top).toBe(20 + s0.head);
  // asked of the grid, the pane answers
  await page.evaluate(() => window.__declare.find("app.g").scrollTo(0)); await drive.settleMotion();
  expect((await g()).y).toBe(0);
  await page.evaluate(() => window.__declare.find("app.g").scrollRowIntoView(150, "nearest")); await drive.settleMotion();
  const at = await g(); expect(at.y).toBe(151 * at.rh - at.h);
  await page.evaluate(() => window.__declare.find("app.g").scrollTo(0)); await drive.settleMotion();
  // the keyboard: End and Home show the row they reach, whole; Page Down and Page Up move a pane
  await page.getByRole("gridcell", { name: "Row 3", exact: true }).click(); await drive.settleMotion();
  await drive.key("End"); await drive.settleMotion();
  const end = await g(); expect(end.active).toBe(199); expect(end.y).toBe(end.range - end.h);
  await drive.key("Home"); await drive.settleMotion();
  expect((await g()).y).toBe(0);
  await drive.key("PageDown"); await drive.settleMotion();
  expect((await g()).y).toBe(s0.h - s0.rh);
  await drive.key("PageUp"); await drive.settleMotion();
  expect((await g()).y).toBe(0);
  // up from the first row is the header still
  await drive.key("ArrowUp"); await drive.settleMotion();
  expect(await page.evaluate(() => window.__declare.find("app.g").inHeader)).toBe(true);
  // a grid with no height is as tall as its header and rows
  expect(await page.evaluate(() => { const a = window.__declare.find("app.auto"); return a.height - a.headerHeight - 2 * a.body.children.find((c) => c._isGridRow).height; })).toBe(0);
  // rows are counted for a screen reader
  expect(await page.getByRole("grid", { name: "G" }).getAttribute("aria-rowcount")).toBe("200");
};`);
await test("DataGrid: the rows scroll in a pane under the header — wheel, scrollTo, a row by index, End and Home, Page Down and Up; its bar starts below the header", () => {
  const r = run(join(DIR, "scroll.declare"), join(DIR, "scroll.mjs"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

writeFileSync(join(DIR, "thumb.declare"), GRID200(`include [ "themes/redmond2001/redmond2001.declare" ]\n`).replace("App [ ", "App [ theme: Redmond2001 [ ], "));
writeFileSync(join(DIR, "thumb.mjs"), `export default async ({ drive, page, expect }) => {
  const bar = () => page.evaluate(() => { const b = window.__declare.find("app.g").body.children.find((c) => c.hasThumb === true && c.endRoom !== undefined), o = b.rootOrigin(); return { x: o.x + b.width / 2, y: o.y + b.thumbY + b.thumbH / 2 }; });
  const a = await bar();
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(a.x, a.y + 10 * i); await drive.settleMotion(); }
  await page.mouse.up(); await drive.settleMotion();
  expect(Math.abs((await bar()).y - a.y - 80) <= 1).toBe(true);
};`);
await test("a drawn scroll bar's thumb stays under the pointer that drags it, though the pane it is in scrolls", () => {
  const r = run(join(DIR, "thumb.declare"), join(DIR, "thumb.mjs"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

summarize("datagrid-editing");
