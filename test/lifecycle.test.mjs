// test/lifecycle.test.mjs — a view's life, from `onInit` to `onRetire` (Node.onInit, the reference: the six
// things it promises), and what is left behind when something others were using goes: a listener taken
// out by another, a view painting in a row, a popover open for one.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { compile } from "../compiler/dist/compile-node.js";
import { instantiate } from "../runtime/dist/instantiate.js";
import { settle, provideMeasurer, Focus, Keys } from "../runtime/dist/index.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
provideMeasurer(approximateMeasurer());
async function boot(src) {
  const b = await compileProgram(src, { originDir: ROOT + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  Focus.reset();
  const app = instantiate(b.program);
  settle();
  Focus.setRoot(app);
  const heard = () => { const o = [app.born.trim(), app.gone.trim()]; app.born = ""; app.gone = ""; return o; };
  return { app, heard };
}
const BIT = `class Bit extends View [ width = 5, height = 5, tag: string = "?", base: number = 1, twice: number = { this.base * 2 },
    onInit() { app.born = app.born + this.tag + this.twice + (this.parent == null ? "!" : "") + " " },
    onRetire() { app.gone = app.gone + this.tag + " " } ]
`;

await test("onInit: children before their parent, siblings in source order, rows in list order, whoever made them", async () => {
  const { app, heard } = await boot(BIT + `App [ width = 200, height = 200, born: string = "", gone: string = "", on: boolean = false, st: boolean = false, r: array = [1, 2],
    d: Dataset [ contents = { { r: app.r.map((n) => ({ id: n })) } } ],
    ex: Bit [ exists = { app.on }, tag = "ex", Bit [ tag = "in-ex" ] ],
    a: Bit [ tag = "a", base = 3, Bit [ tag = "a1" ], Bit [ tag = "a2" ] ],
    row: View [ datapath = { app.d.value }, Bit [ datapath = :r[], tag = { "r" + :id + "x" }, base = 4, Bit [ tag = "in" ] ] ],
    late: State [ applied = { app.st }, Bit [ tag = "st" ] ],
    z: Bit [ tag = "z" ] ]`);
  assert.deepEqual(heard(), ["a12 a22 a6 in2 r1x8 in2 r2x8 z2", ""], "as it starts, with every value worked out");
  app.st = true; app.r = [1, 2, 3, 4]; app.on = true; settle();
  assert.deepEqual(heard(), ["in-ex2 ex2 in2 r3x8 in2 r4x8 st2", ""], "in one settle, by three makers");
  app.on = false; app.st = false; app.r = [1]; settle();
  assert.equal(heard()[1].split(" ").sort().join(" "), "ex in in in in-ex r2x r3x r4x st", "each goes once");
  app.on = true; settle();
  assert.deepEqual(heard(), ["in-ex2 ex2", ""], "made again, a new one");
});

await test("onInit: a view made by script has what it was given, and is live as createView returns", async () => {
  const { app, heard } = await boot(BIT + `App [ width = 200, height = 200, born: string = "", gone: string = "", box: View [ ], use [ Bit ] ]`.replace(", use [ Bit ]", "").replace("App [", "use [ Bit ]\nApp ["));
  const made = app.box.createView("Bit", { tag: "made", base: 10 });
  assert.deepEqual(heard(), ["made20", ""]);
  made.discard(); settle();
  assert.deepEqual(heard(), ["", "made"]);
  assert.throws(() => app.box.createView("Bit", { tga: "x" }), /has no attribute 'tga'/);
  assert.deepEqual(heard(), ["", ""], "refused, it never lived: neither is heard");
});

await test("a key's listener that takes out the next one: the rest still hear the key", async () => {
  const { app } = await boot(`class Ear [ tag: string = "", k: KeyListener [ onKeyDown(e: KeyEvent) { app.heard = app.heard + classroot.tag; if (classroot.tag == "a") app.on = false } ] ]
App [ width = 100, height = 100, born: string = "", gone: string = "", heard: string = "", on: boolean = true, all: boolean = true,
    Ear [ exists = { app.all }, tag = "a" ], Ear [ exists = { app.on }, tag = "b" ], Ear [ exists = { app.all }, tag = "c" ] ]`);
  const press = () => { Keys.keyDown({ code: "KeyQ", key: "q", shift: false, ctrl: false, alt: false, meta: false, repeat: false }); Keys.keyUp({ code: "KeyQ", key: "q" }); settle(); };
  press(); press();
  assert.equal(app.heard, "acac");
});

await test("'exists' on a list says at compile time that it can't be, and what to write", async () => {
  const r = await compile(`App [ on: boolean = true, d: Dataset [ contents = { { r: [1] } } ], v: View [ datapath = { app.d.value }, View [ datapath = :r[], exists = { app.on } ] ] ]`);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /'exists' and a list \('datapath = :r\[\]'\) are on one View/);
});

// ── in Chrome ────────────────────────────────────────────────────────────────────────────────

const DIR = tempDir("lifecycle");
function drive(name, program, script) {
  const file = join(DIR, name + ".declare"), mjs = join(DIR, name + ".mjs");
  writeFileSync(file, program);
  writeFileSync(mjs, `import assert from "node:assert/strict";\nexport default async ({ drive, expect, page }) => {\n  const said = []; page.on("console", (m) => { if (/^\\[Declare\\]/.test(m.text()) && m.type() !== "log") said.push(m.text()); }); page.on("pageerror", (e) => said.push(e.message));\n  const app = (f, ...a) => page.evaluate(f, ...a);\n${script}\n  assert.deepEqual(said, []);\n};`);
  return new Promise((done) => {
    let out = "";
    const p = spawn("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", mjs, "--rung=5", "--no-boot"], { cwd: ROOT });
    p.stdout.on("data", (d) => { out += d; }); p.stderr.on("data", (d) => { out += d; });
    p.on("close", (code) => done({ code, out }));
  });
}
const runs = {
  "onInit runs before a view is first drawn: a place it sets is the first place seen": drive("seed", `
App [ width = 300, height = 200, on: boolean = false, home: number = 120,
    v: View [ exists = { app.on }, width = 20, height = 20, fill = red, onInit() { this.x = app.home } ] ]`, `
  const seen = await app(() => new Promise((res) => { const a = window.__declare.find("app"), at = []; let n = 0; const f = () => { const e = a.v?.$surface?.element; if (e) at.push(Math.round(e.getBoundingClientRect().x)); if (++n < 12) requestAnimationFrame(f); else res(at); }; requestAnimationFrame(f); a.on = true; }));
  assert.ok(seen.length > 5); assert.deepEqual([...new Set(seen)], [120]);`),
  "a view painting in a row that goes shows nowhere until it is sent elsewhere": drive("guest", `
App [ width = 300, height = 300, r: array = [1, 2], d: Dataset [ contents = { { r: app.r.map((n) => ({ id: n })) } } ], host: View? = null,
    list: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ], View [ datapath = :r[], width = 200, height = 30, fill = silver ] ],
    other: View [ y = 200, width = 200, height = 30, fill = gray ],
    guest: View [ paintsIn = { app.host }, width = 20, height = 20, fill = red ] ]`, `
  const where = () => app(() => { const a = window.__declare.find("app"), e = a.guest.$surface?.element; return e?.isConnected ? Math.round(e.getBoundingClientRect().y) : null; });
  await app(() => { const a = window.__declare.find("app"); a.host = a.list.childViews[1]; }); await drive.settleMotion();
  assert.equal(await where(), 30);
  await app(() => { window.__declare.find("app").r = [1]; }); await drive.settleMotion();
  await app(() => { window.__declare.find("app").r = [1, 7, 8]; }); await drive.settleMotion();
  assert.equal(await where(), null, "not in a row it was never given");
  await app(() => { const a = window.__declare.find("app"); a.host = a.other; }); await drive.settleMotion();
  assert.equal(await where(), 200);`),
  "a popover whose anchor goes while it is open stays where it was, and closes as ever": drive("anchor", `
App [ width = 400, height = 300, r: array = [1, 2, 3], d: Dataset [ contents = { { r: app.r.map((n) => ({ id: n })) } } ],
    list: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ], Button [ datapath = :r[], label = { "Row " + :id }, onClick() { app.pop.openFor(this) } ] ],
    pop: Popover [ Text [ text = "about a row" ] ] ]`, `
  await drive.click("Row 2"); await drive.settleMotion();
  const at = () => app(() => { const p = window.__declare.find("app.pop"); return [p.visible, Math.round(p.x), Math.round(p.y)]; });
  const was = await at(); assert.equal(was[0], true);
  await app(() => { window.__declare.find("app").r = [1, 3]; }); await drive.settleMotion();
  assert.deepEqual(await at(), was);
  await drive.key("Escape"); await drive.settleMotion();
  assert.equal((await at())[0], false);`),
  "a long list of uneven rows sent to its end gets there at once": drive("end", `
App [ width = 300, height = 400, d: Dataset [ contents = { { r: Array.from({ length: 2000 }, (_, i) => ({ i: i, h: i % 50 == 49 ? 900 : 12 + (i * 37) % 60 })) } } ],
    pane: View [ width = 300, height = 400, scrolls = y, datapath = { app.d.value },
        col: View [ width = 300, layout: SimpleLayout [ axis = y ], View [ datapath = :r[], virtualize = true, width = 300, height = :h ] ] ] ]`, `
  await app(() => window.__declare.find("app.pane").scrollTo(Infinity)); await drive.settleMotion(); await new Promise((r) => setTimeout(r, 400));
  const [y, end, last] = await app(() => { const p = window.__declare.find("app.pane"); return [p.scrollY, p.contentHeight - p.height, p.col.lastVisibleRow]; });
  assert.ok(Math.abs(y - end) < 1, y + " of " + end); assert.equal(last, 1999);
  await app(() => window.__declare.find("app.pane").scrollTo(500)); await new Promise((r) => setTimeout(r, 400));
  assert.ok(Math.abs(await app(() => window.__declare.find("app.pane").scrollY) - 500) < 60, "and is not held there");`),
};
for (const [name, run] of Object.entries(runs)) await test(name, async () => { const { code, out } = await run; assert.equal(code, 0, out); });

summarize("lifecycle");
