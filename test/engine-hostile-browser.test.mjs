// Engine regressions from a hostile battery (2026-12-16) that only a page shows: views cloned from a
// template's recipe, a virtualized list's place after a move, a State on a view that waits to be built.
// Each case failed before its fix. Driven through tools/verify.mjs --assert.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-engine-hostile-");

/** verify `source` with the assert `script` and answer what it printed. */
function verify(name, source, script) {
  const file = join(DIR, name + ".declare");
  writeFileSync(file, source);
  writeFileSync(join(DIR, name + ".mjs"), script);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", join(DIR, name + ".mjs")], { cwd: ROOT, encoding: "utf8" });
  return (p.stdout ?? "") + (p.stderr ?? "");
}

await test("a view given values of its own is no recipe: the views cloned after it show only their own", () => {
  const out = verify("recipe", `class Sw [ width = 30, height = 30, cornerRadius = 0 ]
use [ Sw ]
App [ width = 400, height = 300,
    items: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 } ] } },
    list: View [ datapath = { app.items.value }, layout: SimpleLayout [ axis = x, spacing = 4 ],
        Sw [ datapath = :rows[], onInit() { if (rowIndex == 0) { this.fill = 0x0000FF; this.opacity = 0.5 } } ] ],
    box: View [ y = 100, layout: SimpleLayout [ axis = x, spacing = 4 ] ],
    make() { this.box.createView("Sw", { fill: 0xFF0000 }); this.box.createView("Sw", {}) } ]`,
  `export default async ({ drive, page }) => {
  await drive.call("app", "make"); await drive.settleData();
  const bad = await page.evaluate(() => {
    const a = window.__declare.find("app");
    return [...a.list.childViews.slice(1), a.box.childViews[1]].map((v) => {
      const e = [...document.querySelectorAll(".dk")].find((e) => e.$dk === v.$h);
      const cs = getComputedStyle(e);
      return cs.backgroundColor === "rgba(0, 0, 0, 0)" && cs.opacity === "1" ? null : cs.backgroundColor + " / " + cs.opacity;
    }).filter((x) => x !== null);
  });
  if (bad.length > 0) throw new Error("a clone shows another view's own values: " + bad.join("; "));
};`);
  assert.match(out, /R5 ✓/, out);
});

await test("a virtualized list at its start stays at its start when its top record moves away", () => {
  const rows = JSON.stringify({ rows: Array.from({ length: 300 }, (_, i) => ({ id: i, t: "r" + i })) });
  const out = verify("virtual-start", `App [ width = 400, height = 400,
    items: Dataset { ${rows} },
    pane: View [ width = 300, height = 300, scrolls = y, datapath = { app.items.value },
        layout: SimpleLayout [ axis = y ],
        Row [ datapath = :rows[], identityKey = :id, virtualize = true ] ] ]
class Row [ width = 280, height = 24, Text [ text = :t ] ]`,
  `export default async ({ drive, page }) => {
  await drive.settleData();
  await page.evaluate(() => window.__declare.find("app").items.move("/rows", 0, 200));
  await drive.settleData(); await drive.settleMotion();
  const y = await page.evaluate(() => window.__declare.find("app.pane").scrollY);
  if (y !== 0) throw new Error("the pane was carried to " + y);
};`);
  assert.match(out, /R5 ✓/, out);
});

await test("a State on a view that waits to be built applies while it waits: its own attribute reads as the State has it", () => {
  const out = verify("wait-state", `App [ width = 400, height = 300, open: boolean = false, n: number = 1,
    panel: View [ y = 100, buildWhenShown = true, visible = { app.open },
        label: string = { "n=" + app.n },
        hot: State [ applied = { app.n > 2 }, label = "HOT" ],
        Text [ text = "inside" ] ],
    outside: Text [ text = { app.panel.label } ] ]`,
  `export default async ({ drive, page }) => {
  await drive.settleData();
  await page.evaluate(() => { window.__declare.find("app").n = 3; });
  await drive.settleData();
  const t = await page.evaluate(() => window.__declare.find("app.outside").text);
  if (t !== "HOT") throw new Error("the closed panel's label reads " + t);
};`);
  assert.match(out, /R5 ✓/, out);
});

await test("in a list's rows that wait to be built, a row shown first takes its shared value though the row leading it is still hidden", () => {
  // (the docs app opened at a chapter's address: the shown chapter was 0 wide, its text a letter a line)
  const out = verify("wait-rows", `schema Ch [ id: string ]
class Detail [ width = 100%, buildWhenShown = true, visible = { app.sel == :id },
    layout: SimpleLayout [ axis = y ],
    t: Text [ width = 100%, text = "a heading long enough to wrap if narrow" ] ]
App [ width = 500, height = 300, sel: string = "b",
    data: Dataset [ schema = [ chs[]: Ch ] ] { { "chs": [ { "id": "a" }, { "id": "b" }, { "id": "c" } ] } },
    col: View [ width = 100%, datapath = { app.data.value }, layout: SimpleLayout [ axis = y ],
        Detail [ datapath = :chs[] ] ] ]`,
  `export default async ({ drive, page }) => {
  await drive.settleData();
  const w = await page.evaluate(() => window.__declare.find("app.col").childViews.map((r) => r.width));
  if (w.some((x) => x !== 500)) throw new Error("rows' widths " + JSON.stringify(w));
};`);
  assert.match(out, /R5 ✓/, out);
});

summarize("engine-hostile (browser)");
