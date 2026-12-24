// test/dev-build-names.test.mjs — what a program names only as it runs: a class for createView, a row,
// a grid's cell, a menu's item or a rich text's tag; a program for an island. A development page carries
// every class and can compile any program, and a production build carries what the program was found to
// use: each program here is run as both, and must show and report the same.
import assert from "node:assert/strict";
import path from "node:path";
import { writeFileSync } from "node:fs";
import { test, summarize } from "./harness.mjs";
import { runDir } from "../tools/internal/scratch.mjs";
import { walker } from "./dev-build-walk.mjs";

const DIR = runDir("dev-build-names");
writeFileSync(path.join(DIR, "player.declare"), `App [ Text [ text = "PLAYER" ] ]`);
writeFileSync(path.join(DIR, "other.declare"), `App [ Text [ text = "OTHER" ] ]`);
// (a name no reading of the source finds)
const run = (s) => `["${s.slice(0, 2)}", "${s.slice(2)}"].join("")`;
const make = (name, top = "") => `${top}App [ out: string = "", v: View [ ], onInit() { try { app.v.createView(${run(name)}); app.out = "made" } catch (e) { app.out = "refused" } }, Text [ text = { app.out } ] ]`;
const row = (name, top = "") => `${top}App [ on: boolean = false, d: Dataset [ contents = { ({ rows: app.on ? [{ k: ${run(name)} }] : [] }) } ], View [ datapath = { app.d.value }, View [ datapath = :rows[], classFor = { :k } ] ], onInit() { app.on = true } ]`;
const island = (attr, top = "") => `${top}App [ open: boolean = true, mode: string = "big", nm: string = { ${run("other")} }, i: AppIsland [ width = 200, height = 50, ${attr} ] ]`;
const MINE = `class Mine extends View [ Text [ text = "MINE" ] ]\n`;

// each: the program, what it shows, and whether it is reported
const CASES = {
  "createView, a built-in class the program does not use": [make("Animator"), "refused"],
  "createView, one it keeps with use": [make("Animator", "use [ Animator ]\n"), "made"],
  "createView, one it uses elsewhere": [make("Image", "class Pic extends Image [ ]\n"), "made"],
  "createView, the plain View": [make("View"), "made"],
  "createView, a class of its own": [make("Mine", MINE), "MINEmade"],
  "createView, no class at all": [make("Nonsense"), "refused"],
  "a row's class of its own, from its record": [row("Mine", MINE), "MINE"],
  "a grid's editor and heading class, by name": [`class Pick extends TextInput [ ]\nclass Head [ width = 100%, height = 100%, Text [ text = "HEAD" ] ]\nApp [ width = 500, height = 300, d: Dataset { { "rows": [ { "id": "g", "heading": "Open" }, { "id": 1, "task": "x" } ] } }, DataGrid [ width = 300, height = 150, headingClass = "Head", items = { app.d.value.rows }, columns = { [ { id: "task", title: "Task", width: 90, edit: true, editor: "Pick" } ] } ] ]`, /HEAD/],
  "a grid's cell, by name": [`class DoneCell [ width = 100%, height = 100%, Text [ text = "CELL" ] ]\nApp [ width = 500, height = 300, d: Dataset { { "rows": [ { "id": 1, "done": true } ] } }, DataGrid [ width = 300, height = 150, items = { app.d.value.rows }, columns = { [ { id: "id", title: "Id", width: 80 }, { id: "done", title: "Done", width: 90, cell: "DoneCell" } ] } ] ]`, /CELL/],
  "a menu item's kind, by name": [`${MINE}App [ b: Button [ label = "m" ], m: Menu [ items = { [({ id: "a", label: "A", kind: "Mine" } as any)] } ], onInit() { app.m.showFor(app.b) } ]`, /MINE/],
  "a rich text's tag, from data": [`${MINE}App [ s: string = { "a <" + ${run("Mine")} + "/> b" }, HTMLText [ width = 300, html = { app.s } ] ]`, /a/],
  "an island's program, a literal": [island(`program = "player"`), "PLAYER"],
  "an island's program, chosen in a formula": [island(`program = { app.open ? "player" : "" }`), "PLAYER"],
  "an island's program, chosen by a comparison": [island(`program = { app.mode == "big" ? "player" : "other" }`), "PLAYER"],
  "an island's program, computed": [island("program = { app.nm }"), "", /other/],
  "an island's program, computed and declared": [island("program = { app.nm }", `ship [ islands = ["other"] ]\n`), "OTHER"],
  "an island's program, set by a script": [island("onInit() { this.program = app.nm }"), "", /other/],
};

console.log("names worked out as a program runs, on a development page and in a build");
const w = await walker({ jobs: 1 });
let n = 0;
for (const [what, [source, shows, says]] of Object.entries(CASES)) await test(what, async () => {
  const file = path.join(DIR, `case${n++}.declare`);
  writeFileSync(file, source);
  const url = await w.build(file);
  assert.equal(url.refused, undefined);
  const got = {};
  for (const kind of ["dev", "build"]) {
    const page = await w.open(url[kind]);
    await w.turn(page, 40);
    got[kind] = { text: await page.p.evaluate(() => document.querySelector("#host").textContent.trim()), said: page.said };
    await page.close();
  }
  assert.equal(got.build.text, got.dev.text, "the build shows something else");
  assert.equal(got.build.said.length, got.dev.said.length, `reported: page ${JSON.stringify(got.dev.said)}, build ${JSON.stringify(got.build.said)}`);
  if (typeof shows === "string") assert.equal(got.dev.text, shows); else assert.match(got.dev.text, shows);
  if (says === undefined) { if (!/rich/.test(what)) assert.deepEqual(got.dev.said, []); } else for (const kind of ["dev", "build"]) assert.match(got[kind].said.join("\n"), says, kind);
});
await test("a row's built-in class the program does not use is refused in both", async () => {
  for (const [name, top, ok] of [["Image", "", false], ["Image", "use [ Image ]\n", true]]) {
    const file = path.join(DIR, `row${ok}.declare`);
    writeFileSync(file, row(name, top));
    const url = await w.build(file);
    for (const kind of ["dev", "build"]) {
      const page = await w.open(url[kind]);
      await w.turn(page, 40);
      const made = await page.p.evaluate(() => { try { return window.__app.childViews[0].childViews.length === 1; } catch { return false; } });
      assert.equal(made, ok, `${kind}, ${top || "no use"}: ${page.said.join("; ")}`);
      await page.close();
    }
  }
});
await w.close();
summarize("names worked out as a program runs");
