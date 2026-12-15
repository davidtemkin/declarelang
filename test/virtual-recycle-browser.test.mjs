// virtual-recycle-browser — virtualized rows that replicate children of their own, through a far jump
// and on arrival, in Chrome through declare-verify. (From Bram Studio's field report, PR #44, Jon Udell:
// the cases are theirs, the far jumps made by scrolling.)
//
// A LAYOUT GIVES A VALUE BACK ONLY TO A CHILD OF ITS OWN.
// A far jump in a virtualized Table takes many rows' chips down and builds as many new ones in one
// settle, and a new chip — often in another row — is given a discarded chip's handle. The place pass
// remembers, for what it stops placing, the value the child had before, and gives it back at the
// settle's close (place-pass.ts vacate). It forgot neither entry for a discarded child, so the old
// row's give-back wrote its value into the new chip: a landed row's chips stacked at its origin.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-virtual-recycle-");

/** verify `source` with the assert `script` and answer what it printed. */
function verify(name, source, script) {
  const file = join(DIR, name + ".declare");
  writeFileSync(file, source);
  writeFileSync(join(DIR, name + ".mjs"), script);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", join(DIR, name + ".mjs")], { cwd: ROOT, encoding: "utf8" });
  return (p.stdout ?? "") + (p.stderr ?? "");
}

console.log("virtual recycle: far jumps and the first fill");

await test("rows landed by a far scroll lay their chips out: no two chips of a row share a place", () => {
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
  for (const [label, to] of [["to the end", 1e7], ["back to the top", 0], ["to the middle", 12000]]) {
    await drive.call("app.list", "scrollTo", to); await drive.settleMotion(); await drive.settleData();
    const bad = await stacked(page);
    if (bad.length > 0) throw new Error("after a far scroll " + label + ", chips share places in rows " + bad.join("; "));
  }
};`);
  assert.match(out, /R5 ✓/, out);
});

// THE FIRST FILL. On arrival nothing is measured: the window takes every row as 24 px, counts screens
// of tall rows as in view, builds them and lets most go a pass later. Until a list has once had every
// row in view built, a pass builds no more new rows than are already mounted (four at least), nearest
// the reader first, and nothing ahead; then, from the next frames, the rows past the screen that the
// guess would have built and kept (window.ts apply). So no row built on arrival is let go.
await test("a virtualized list of tall rows builds on arrival only rows it keeps, not screens of rows guessed short", () => {
  // (160 rows of 20 to 60 chips, 7 in view: the window used to build 44 on arrival and keep 22)
  const out = verify("first-fill", `schema W [ id: number, w: string ]
schema T [ i: number, wl[]: W ]
class Chip extends Control [ height = 22, padding = [0, 1, 0, 1], TextLabel [ fontSize = 14, text = :w ] ]
class Row extends TableRow [ width = 100%, padding = [0, 0, 16, 0],
    onInit() { app.built = app.built + 1 },
    layout: SimpleLayout [ axis = x, spacing = 16, align = start ],
    Text [ width = 70, text = { "" + (:i ?? -1) } ],
    flow: View [ flexes = true, layout: WrappingLayout [ spacing = 4, rowSpacing = 4 ],
        Chip [ datapath = :wl[] ] ] ]
App [ width = 1000, height = 600,
    built: number = 0,
    d: Dataset [ schema = [ turns[]: T ], contents = { app.make() } ],
    make() -> object {
        const turns = []
        let id = 1
        for (let i = 0; i < 160; i++) { const wl = []; const n = 20 + (i * 37) % 41; for (let k = 0; k < n; k++) wl.push({ id: id++, w: "word" + k }); turns.push({ i: i, wl: wl }) }
        return { turns: turns }
        },
    list: Table [ width = 100%, flexes = true, selects = "none", accessibilityLabel = "Turns", datapath = { app.d.value },
        Row [ datapath = :turns[], identityKey = :i, virtualize = true ] ],
    layout: SimpleLayout [ axis = y ] ]`, `export default async ({ drive, page }) => {
  await drive.settleData(); await drive.settleMotion();
  // (the rows past the screen come in over frames, which run in real time: a wait here, not in the page)
  await new Promise((r) => setTimeout(r, 1500)); await drive.settleData();
  const built = await drive.read("app.built"), first = await drive.read("app.list.firstVisibleRow"), last = await drive.read("app.list.lastVisibleRow");
  const kept = await page.evaluate(() => window.__declare.find("app.list").childViews.filter((r) => r.visible && typeof r.built !== "number").length);
  const shown = last - first + 1;
  if (!(first === 0 && shown > 0)) throw new Error("the list shows rows " + first + "–" + last);
  if (built > kept) throw new Error(built + " rows built on arrival, " + kept + " kept: " + (built - kept) + " built and let go");
  if (kept > 4 * shown) throw new Error(kept + " rows kept for " + shown + " in view");
};`);
  assert.match(out, /R5 ✓/, out);
});

summarize("virtual-recycle-browser");
