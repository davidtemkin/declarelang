// LONG JUMPS IN A VIRTUALIZED LIST (field reports from Bram Studio and the Cognitive Tours viewer,
// judell/declarelang ace1bf5b and 3d8cf5b8): a long jump down a list whose rows replicate their
// children, and a scroll to the end and back. The first fill's own case is virtual-recycle-browser's.
// virtual-recycle-browser — a virtualized list whose rows replicate their own
// children survives a long scroll jump, in Chrome through declare-verify.
//
// A jump far down a virtualized Table takes many rows down and builds as many
// new ones in one settle. A row's rules are shared through plans (runtime
// engine/plans.ts): the first row leads, the rest follow its value. A leader
// taken down hands its plan on only once the settle is over, so a row built
// later in the same settle used to find the plan with no leader, follow it,
// and read a view already gone ("Cannot read properties of undefined (reading
// 'slots')", at values.ts cellOf). Asking a plan in that state now hands it
// on at once, to a row already built.
//
// The second case is a row that derives its children (a Dataset of its own,
// replicated by classFor): a recycled row's chips get a new `turnI`, the
// leading chip lands it, and the chips are then built again, the leader taken
// down after its new followers. The end-of-settle check of what the leader
// landed used to copy it from the view already gone; a plan whose leader went
// is now left to its hand-on.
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
    turnI: number = { provided("turnI") },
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

summarize("virtual-jump-browser");
