// LONG JUMPS AND FAR RECORDS IN A VIRTUALIZED LIST (field reports from Bram Studio and the Cognitive
// Tours viewer, judell/declarelang ace1bf5b and 3d8cf5b8): a long jump down a list whose rows
// replicate their children, a scroll to the end and back, and a Table's showRow of a far record —
// the list's scrollRowIntoView, which takes its place from the window's ledger, built or not. The
// first fill's own case is virtual-recycle-browser's.
// virtual-recycle-browser — a virtualized list whose rows replicate their own
// children survives a long scroll jump, in Chrome through declare-verify.
//
// A jump far down a virtualized Table takes many rows down and builds as many
// new ones in one settle: each row built there shows its own record's values.
//
// The second case is a row that derives its children (a Dataset of its own,
// replicated by classFor): a recycled row's chips get a new `turnI` and are
// built again in the same settle, each chip laid out in its own place.
//
// The last two are Table.showRow on a virtualized table, which asks the
// window (View._revealIndex) for the record's place: a far record from the end
// (it used to scroll by the first built row's height, as if rows were uniform,
// and land short), and a record whose row the window kept while the list
// scrolled far from it (it used to ask that row to reveal itself, which a row
// held off screen does not).
//
// The last case is the window's first fill: a list of tall rows arriving
// builds about the rows it shows, not the screens of rows its first guess at
// a row's height (24 px) put in view.
//
// And a far showRow's rows lay their chips out: a layout's give-back (what
// it placed and no longer places goes back to the child's own value) used to
// reach a chip in another row that was given a discarded chip's handle.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-virtual-jump-");

/** verify `source` with the assert `script` and answer what it printed. */
function verify(name, source, script) {
  const file = join(DIR, name + ".declare");
  writeFileSync(file, source);
  writeFileSync(join(DIR, name + ".mjs"), script);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", join(DIR, name + ".mjs")], { cwd: ROOT, encoding: "utf8" });
  return (p.stdout ?? "") + (p.stderr ?? "");
}

// (80 rows of 40 chips: the smallest tried that failed before the fix; 60 of 30 did not)
const ROWS = 80, CHIPS = 40;

await test("a long jump down a virtualized list of rows that replicate their children reaches the last row with no page error", () => {
  const out = verify("jump", `schema W [ id: number, w: string ]
schema T [ i: number, wl[]: W ]
class Chip extends Control [ height = 22, padding = [0, 1, 0, 1],
    TextLabel [ fontSize = 14, text = :w ] ]
class Row extends TableRow [ width = 100%, padding = [0, 0, 16, 0],
    layout: SimpleLayout [ axis = x, spacing = 16, align = start ],
    Text [ width = 70, text = { "" + (:i ?? -1) } ],
    flow: View [ flexes = true, layout: WrappingLayout [ spacing = 4, rowSpacing = 4 ],
        Chip [ datapath = :wl[] ] ] ]
App [ width = 1000, height = 600,
    d: Dataset [ schema = [ turns[]: T ], contents = { app.make() } ],
    make() -> object {
        const turns = []
        let id = 1
        for (let i = 0; i < ${ROWS}; i++) { const wl = []; for (let k = 0; k < ${CHIPS}; k++) wl.push({ id: id++, w: "word" + k }); turns.push({ i: i, wl: wl }) }
        return { turns: turns }
        },
    list: Table [ width = 100%, flexes = true, selects = "none", accessibilityLabel = "Turns", datapath = { app.d.value },
        Row [ datapath = :turns[], identityKey = :i, virtualize = true ] ],
    layout: SimpleLayout [ axis = y ] ]`, `export default async ({ drive, expect, page }) => {
  await drive.settleData();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));
  for (let i = 0; i < 40 && (await drive.read("app.list.lastVisibleRow")) < ${ROWS - 1}; i++) await drive.wheel("app.list", 1600);
  if (errs.length > 0) throw new Error("page error: " + errs[0]);
  await expect.attr("app.list", "lastVisibleRow", ${ROWS - 1});
};`);
  assert.match(out, /R5 ✓/, out);
});

await test("a virtualized list of rows that derive their chips scrolls to the end and back with no page error", () => {
  const out = verify("derived", `schema W [ id: number, w: string ]
schema T [ i: number, wl[]: W ]
schema RowItem [ id: number, kind: "w" | "i", w?: string ]
schema RowItems [ items[]: RowItem ]
class RowChip extends Control [ height = 22 ]
class WordChip extends RowChip [ padding = [0, 1, 0, 1],
    turnI: number = { @turnI },
    fill = { app.sel == classroot.turnI ? 0xDDEEFF : null },
    TextLabel [ fontSize = 14, text = :w ] ]
class InfoChip extends RowChip [ width = 18, height = 18 ]
class Row extends TableRow [ width = 100%, padding = [0, 0, 16, 0],
    turnI: number = { :i ?? -1 },
    words: W[] = { :wl ?? [] },
    items: Dataset [ schema = RowItems, contents = { app.rowItems(classroot.words) } ],
    layout: SimpleLayout [ axis = x, spacing = 16, align = start ],
    Text [ width = 70, text = { "" + classroot.turnI } ],
    flow: View [ flexes = true, datapath = { classroot.items.value }, layout: WrappingLayout [ spacing = 4, rowSpacing = 4 ],
        RowChip [ datapath = :items[], classFor = { :kind == "i" ? InfoChip : WordChip } ] ] ]
App [ width = 1000, height = 600,
    sel: number = -1,
    d: Dataset [ schema = [ turns[]: T ], contents = { app.make() } ],
    rowItems(wl: any[]) -> object {
        const out = []
        for (let j = 0; j < wl.length; j++) { out.push({ id: wl[j].id, kind: "w", w: wl[j].w }); if (j % 9 == 8) out.push({ id: -wl[j].id, kind: "i" }) }
        return { items: out }
        },
    make() -> object {
        const turns = []
        let id = 1
        for (let i = 0; i < 40; i++) { const wl = []; const n = 1 + (i * 37) % 30; for (let k = 0; k < n; k++) wl.push({ id: id++, w: "word" + k }); turns.push({ i: i, wl: wl }) }
        return { turns: turns }
        },
    list: Table [ width = 100%, flexes = true, selects = "none", accessibilityLabel = "Turns", datapath = { app.d.value },
        Row [ datapath = :turns[], identityKey = :i, virtualize = true ] ],
    layout: SimpleLayout [ axis = y ] ]`, `export default async ({ drive, expect, page }) => {
  await drive.settleData();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message)));
  for (let i = 0; i < 40 && (await drive.read("app.list.lastVisibleRow")) < 39 && errs.length === 0; i++) await drive.wheel("app.list", 1600);
  if (errs.length > 0) throw new Error("page error on the way down: " + errs[0]);
  await expect.attr("app.list", "lastVisibleRow", 39);
  for (let i = 0; i < 40 && (await drive.read("app.list.firstVisibleRow")) > 0 && errs.length === 0; i++) await drive.wheel("app.list", -1600);
  if (errs.length > 0) throw new Error("page error on the way back: " + errs[0]);
  await expect.attr("app.list", "firstVisibleRow", 0);
};`);
  assert.match(out, /R5 ✓/, out);
});

// rows of uneven height (1 to 60 chips) in a virtualized Table
const SHOW_ROWS = `schema W [ id: number, w: string ]
schema T [ i: number, wl[]: W ]
class Chip extends Control [ height = 22, padding = [0, 1, 0, 1], TextLabel [ fontSize = 14, text = :w ] ]
class Row extends TableRow [ width = 100%, padding = [0, 0, 16, 0],
    turnI: number = { :i ?? -1 },
    mark: number = 0,
    layout: SimpleLayout [ axis = x, spacing = 16, align = start ],
    Text [ width = 70, text = { "" + classroot.turnI } ],
    flow: View [ flexes = true, layout: WrappingLayout [ spacing = 4, rowSpacing = 4 ],
        Chip [ datapath = :wl[] ] ] ]
App [ width = 1000, height = 600,
    d: Dataset [ schema = [ turns[]: T ], contents = { app.make() } ],
    make() -> object {
        const turns = []
        let id = 1
        for (let i = 0; i < 160; i++) { const wl = []; const n = 1 + (i * 37) % 60; for (let k = 0; k < n; k++) wl.push({ id: id++, w: "word" + k }); turns.push({ i: i, wl: wl }) }
        return { turns: turns }
        },
    list: Table [ width = 100%, flexes = true, selects = "none", accessibilityLabel = "Turns", datapath = { app.d.value },
        Row [ datapath = :turns[], identityKey = :i, virtualize = true ] ],
    layout: SimpleLayout [ axis = y ] ]`;
const TO_END = `const toEnd = async (drive) => { for (let i = 0; i < 40 && (await drive.read("app.list.lastVisibleRow")) < 159; i++) await drive.wheel("app.list", 1600); };`;

await test("showRow on a virtualized table of uneven rows brings a far record into view from the end", () => {
  const out = verify("show-far", SHOW_ROWS, `${TO_END}
export default async ({ drive, expect }) => {
  await drive.settleData();
  await toEnd(drive);
  await drive.call("app.list", "showRow", 100); await drive.settleMotion();
  const first = await drive.read("app.list.firstVisibleRow"), last = await drive.read("app.list.lastVisibleRow");
  if (!(first <= 100 && 100 <= last)) throw new Error("showRow(100) shows rows " + first + "–" + last);
};`);
  assert.match(out, /R5 ✓/, out);
});

await test("showRow on a virtualized table brings back a record whose row the window kept far off", () => {
  const out = verify("show-kept", SHOW_ROWS, `export default async ({ drive, expect, page }) => {
  await drive.settleData();
  // (script writing into a row keeps it: the window never lets it go)
  await page.evaluate(() => { window.__declare.find("app.list.0").mark = 1; window.__declare.find("app.list.5").mark = 1; });
  await drive.settleMotion();
  await drive.call("app.list", "scrollTo", 999999); await drive.settleMotion();
  if ((await drive.read("app.list.firstVisibleRow")) < 100) throw new Error("the list did not go far: the case does not hold");
  if ((await drive.read("app.list.childViews.0.turnI")) !== 0) throw new Error("row 0 was not kept: the case does not hold");
  await drive.call("app.list", "showRow", 5); await drive.settleMotion();
  const first = await drive.read("app.list.firstVisibleRow"), last = await drive.read("app.list.lastVisibleRow");
  if (!(first <= 5 && 5 <= last)) throw new Error("showRow(5) shows rows " + first + "–" + last);
};`);
  assert.match(out, /R5 ✓/, out);
});

await test("rows landed by a far showRow lay their chips out: no two chips of a row share a place", () => {
  // (a chip taken down hands its handle to a chip built in another row; the place its old row's
  // layout gave it used to be given back to the new chip, at the row's origin)
  const out = verify("stale-flow", `schema W [ id: number, w: string ]
schema T [ i: number, wl[]: W ]
schema RowItem [ id: number, w: string ]
schema RowItems [ items[]: RowItem ]
class Chip extends Control [ height = 22, padding = [0, 1, 0, 1], TextLabel [ fontSize = 14, text = :w ] ]
class Row extends TableRow [ width = 100%, padding = [0, 0, 16, 0],
    words: W[] = { :wl ?? [] },
    items: Dataset [ schema = RowItems, contents = { app.rowItems(classroot.words) } ],
    layout: SimpleLayout [ axis = x, spacing = 16, align = start ],
    Text [ width = 70, text = { "" + (:i ?? -1) } ],
    flow: View [ flexes = true, datapath = { classroot.items.value }, layout: WrappingLayout [ spacing = 4, rowSpacing = 4 ],
        Chip [ datapath = :items[] ] ] ]
App [ width = 1000, height = 600,
    d: Dataset [ schema = [ turns[]: T ], contents = { app.make() } ],
    rowItems(wl: any[]) -> object { return { items: wl.map((x) => ({ id: x.id, w: x.w })) } },
    make() -> object {
        const turns = []
        let id = 1
        for (let i = 0; i < 160; i++) { const wl = []; const n = 1 + (i * 37) % 90; for (let k = 0; k < n; k++) wl.push({ id: id++, w: "word" + k }); turns.push({ i: i, wl: wl }) }
        return { turns: turns }
        },
    list: Table [ width = 100%, flexes = true, selects = "none", accessibilityLabel = "Turns", datapath = { app.d.value },
        Row [ datapath = :turns[], identityKey = :i, virtualize = true ] ],
    layout: SimpleLayout [ axis = y ] ]`, `const stacked = (page) => page.evaluate(() => {
  const bad = [];
  for (const r of window.__declare.find("app.list").childViews) {
    if (!r.visible) continue;
    const kids = r.flow.childViews;
    const at = new Set(kids.map((c) => Math.round(c.x) + "," + Math.round(c.y)));
    if (at.size < kids.length) bad.push((r.words[0]?.id ?? "?") + ": " + at.size + " places for " + kids.length + " chips");
  }
  return bad;
});
export default async ({ drive, page }) => {
  await drive.settleData();
  await drive.call("app.list", "showRow", 150); await drive.settleMotion();
  let bad = await stacked(page);
  if (bad.length > 0) throw new Error("after showRow(150), chips share places in rows " + bad.join("; "));
  for (let i = 0; i < 40 && (await drive.read("app.list.firstVisibleRow")) > 0; i++) await drive.wheel("app.list", -1600);
  await drive.call("app.list", "showRow", 140); await drive.settleMotion();
  bad = await stacked(page);
  if (bad.length > 0) throw new Error("after wheeling back and showRow(140), chips share places in rows " + bad.join("; "));
};`);
  assert.match(out, /R5 ✓/, out);
});

await test("a list built in full brings a record into view by index and by item", () => {
  const out = verify("full-list", `App [ width = 400, height = 300,
    d: Dataset { { "rows": [ ${Array.from({ length: 40 }, (_, i) => `{ "n": "r${i}" }`).join(", ")} ] } },
    col: View [ datapath = { app.d.value }, width = 300, height = 200, scrolls = y, layout: SimpleLayout [ axis = y ],
        View [ datapath = :rows[], width = 280, height = 30, Text [ text = :n ] ] ],
    toRow(i: number) { app.col.scrollRowIntoView(i) },
    toItem(i: number) { app.col.scrollItemIntoView(app.d.value.rows[i], "start") } ]`, `export default async ({ drive }) => {
  await drive.call("app", "toRow", 30); await drive.settleMotion();
  let first = await drive.read("app.col.firstVisibleRow"), last = await drive.read("app.col.lastVisibleRow");
  if (!(first <= 30 && last >= 30)) throw new Error("scrollRowIntoView(30) shows rows " + first + "–" + last);
  await drive.call("app", "toItem", 5); await drive.settleMotion();
  first = await drive.read("app.col.firstVisibleRow");
  if (first !== 5) throw new Error("scrollItemIntoView(rows[5], start) puts row " + first + " at the top");
};`);
  assert.ok(/R5 ✓/.test(out), out);
});

await test("a list cut short while its pane is far down it, and a scroll the program asks for as that settle closes: the program's place stands", () => {
  const out = verify("shrink", `App [ width = 400, height = 400, many: boolean = true,
  data: Dataset [ contents = { { rows: Array.from({ length: app.many ? 5000 : 80 }, (_, i) => ({ id: i })) } } ],
  go() { many = false; afterSettle(() => { app.pane.scrollTo(0) }) },
  short() { many = false },
  pane: View [ width = 100%, height = 100%, scrolls = y,
    View [ datapath = { app.data.value }, layout: SimpleLayout [ axis = y ],
      Text [ datapath = :rows[], virtualize = true, height = 24, text = { "row " + :id } ] ] ] ]`, `
export default async ({ drive }) => {
  for (const [does, want] of [["go", 0], ["short", 80 * 24 - 400]]) {
    await drive.set("app", "many", true); await drive.settleMotion();
    await drive.call("app.pane", "scrollTo", 90000); await drive.wait(300);
    await drive.call("app", does); await drive.wait(300);
    const y = await drive.read("app.pane.scrollY");
    if (Math.abs(y - want) > 1) throw new Error(does + ": the pane is at " + y + ", not " + want);
  }
};`);
  assert.ok(/R5 ✓/.test(out), out);
});

await test("a press on a focusable view taller than its pane gives it the focus and scrolls nothing; the program's focus() shows it", () => {
  const out = verify("tall", `App [ width = 400, height = 400,
  pane: View [ width = 100%, height = 100%, scrolls = y,
    big: View [ focusable = true, accessibilityRole = group, accessibilityLabel = "Grid", width = 380, height = 7200, fill = lightblue ] ],
  has: boolean = { app.pane.big.focused },
  ask() { Focus.blur(); Focus.focus(app.pane.big) } ]`, `
export default async ({ drive, page }) => {
  await drive.call("app.pane", "scrollTo", 3000); await drive.wait(200);
  await page.mouse.click(100, 200); await drive.wait(200);
  let y = await drive.read("app.pane.scrollY");
  if (y !== 3000 || await drive.read("app.has") !== true) throw new Error("after a press: at " + y);
  await drive.call("app", "ask"); await drive.wait(200);
  y = await drive.read("app.pane.scrollY");
  if (y !== 0) throw new Error("after focus(): at " + y);
};`);
  assert.ok(/R5 ✓/.test(out), out);
});

summarize("virtual-jump-browser");
