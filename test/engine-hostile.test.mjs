// Engine regressions from a hostile battery (2026-12-16): small programs written to break the
// engine's shortcuts — rules shared across a list's rows, the stand-in a formula's `this` borrows,
// a view discarded from its own handler or under a name, a formula that throws as it is built.
// Each case failed before its fix. Headless.
import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate, parse, settle, provideMeasurer, HeadlessBackend } from "../runtime/dist/index.js";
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
/** Run `f` with console.error collected (a contained error is reported there). */
function quietly(f) {
  const said = [], was = console.error;
  console.error = (...a) => { said.push(a.map(String).join(" ")); };
  try { f(); } finally { console.error = was; }
  return said;
}

await test("a Dataset in a list's row is that row's: a write reaches its row alone", async () => {
  const app = await boot(`
class Row [ height = 20,
    d: Dataset { { "n": 1 } },
    bump() { d.set("/n", d.value.n + 1) },
    t: Text [ text = { "n=" + classroot.d.value.n } ] ]
App [ width = 300, height = 200,
    items: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 } ] } },
    list: View [ datapath = { app.items.value }, layout: SimpleLayout [ axis = y ], Row [ datapath = :rows[] ] ] ]`);
  const rows = app.list.children;
  rows[1].bump(); settle();
  assert.deepEqual(rows.map((r) => r.t.text), ["n=1", "n=2", "n=1"]);
  rows[0].bump(); settle();
  assert.deepEqual(rows.map((r) => r.t.text), ["n=2", "n=2", "n=1"]);
});

await test("a method handed on from a formula (`map(this.fmt)`) stays its view's", async () => {
  const app = await boot(`
class Tile [ width = 50, height = 20, label: string = "x",
    fmt(n: number) -> string { return label + n },
    labels: string = { [1, 2].map(this.fmt).join(",") } ]
App [ width = 300, height = 200, a: Tile [ label = "A" ], b: Tile [ label = "B" ] ]`);
  assert.equal(app.a.labels + ";" + app.b.labels, "A1,A2;B1,B2");
});

await test("`classroot` and a method's `this` handed out of a formula are the view, not a stand-in", async () => {
  const app = await boot(`
class Tile [ width = 50, height = 20, label: string = "x",
    selfs: Tile[] = { [classroot] },
    me() -> Tile[] { return [this] },
    viaMethod: Tile[] = { this.me() } ]
App [ width = 300, height = 200, a: Tile [ label = "A" ], b: Tile [ label = "B" ] ]`);
  assert.ok(app.a.selfs[0] === app.a && app.b.selfs[0] === app.b);
  assert.ok(app.a.viaMethod[0] === app.a && app.b.viaMethod[0] === app.b);
});

await test("a formula that throws as its view is built costs that attribute, not the program", async () => {
  let app;
  const b = await compileProgram(`App [ width = 300, height = 200, data: object = { ({}) },
    bad: number = { (app.data as any).deep.x }, t: Text [ text = "alive" ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  const out = quietly(() => { app = instantiate(b.program); app.$attach(new HeadlessBackend(), null); try { settle(); } catch { /* reported */ } });
  assert.equal(app.t.text, "alive");
  assert.ok(out.some((s) => /App\.bad.*threw/.test(s)), "the bad formula is named: " + out[0]);
});

await test("a handler that discards its own view goes on to its next statement", async () => {
  const app = await boot(`App [ width = 300, height = 200, status: string = "",
    b: Button [ label = "Remove me", onClick() { this.discard(); app.status = "removed" } ] ]`);
  app.b.onClick(); settle();
  assert.equal(app.status, "removed");
});

await test("a formula reading a view by name reads again when the view is discarded", async () => {
  const app = await boot(`App [ width = 300, height = 200,
    box: View [ width = 50, height = 10 ],
    w: number = { app.box != null ? app.box.width : -1 } ]`);
  assert.equal(app.w, 50);
  app.box.discard(); settle();
  assert.equal(app.w, -1);
});

await test("a discarded view's name reaches nothing, even after its handle is given to a new view", async () => {
  const app = await boot(`App [ width = 300, height = 200, holder: View [ ],
    btn: Button [ label = "B" ],
    make() { this.holder.createView("Text", { text: "new" }) } ]`);
  app.btn.discard(); settle();
  app.make(); settle();
  assert.equal(app.btn, undefined);
});

await test("in a handler, a provided value reads as its provider's formula makes it after the handler's writes", async () => {
  const app = await boot(`App [ width = 300, height = 200, n: number = 1, got: number = 0,
    card: View [ fontSize = { app.n + 10 }, t: Text [ text = "x" ] ],
    run() { app.n = 3; app.got = app.card.t.fontSize } ]`);
  app.run(); settle();
  assert.equal(app.got, 13);
});

await test("a runaway onChange loop is reported as onChange, naming the handler", async () => {
  const app = await boot(`App [ width = 300, height = 200, n: number = 0, trackChanges = ["n"],
    onChange(e: ChangeEvent) { app.bump() }, bump() { app.n = app.n + 1 }, kick() { app.n = 1 } ]`);
  let msg = "";
  quietly(() => { try { app.kick(); settle(); } catch (e) { msg = e.message; } });
  assert.match(msg, /^onChange: .*app's onChange/);
});

await test("a program nested too deeply for the compile is an error, not a crash", async () => {
  let src = "App [ width = 300, height = 200, v: number = 0,\n";
  for (let i = 0; i < 1000; i++) src += "View [ v: number = { parent.v + 1 },\n";
  src += "]".repeat(1000) + "\n]";
  const b = await compileProgram(src, { originDir: process.cwd() + "/library" });
  assert.equal(b.program, null);
  assert.match(b.errors[0]?.message ?? "", /nests views too deeply/);
});

await test("in a list's rows, a view an `exists` builds follows a theme switch in every row, though it builds children as it starts", async () => {
  const app = await boot(`
class Host [ height = 20, width = 120, kind: string = "",
    onInit() { if (kind != "") this.createView("Text", { text: kind }) } ]
class Pieced extends SanFrancisco [ piece: string = "Aqua" ]
App [ width = 400, height = 200, xp: boolean = false, aqua: Pieced [ ], xpLook: Pieced [ piece = "XP" ],
    theme = { app.xp ? app.xpLook : app.aqua },
    items: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 } ] } },
    col: View [ datapath = { app.items.value }, layout: SimpleLayout [ axis = y ],
        View [ datapath = :rows[], height = 24,
            f: Host [ exists = { @theme.piece != "" }, kind = { @theme.piece } ] ] ] ]`);
  app.xp = true; settle();
  assert.deepEqual(app.col.children.map((r) => r.f.kind), ["XP", "XP", "XP"]);
});

await test("a formula changes nothing: the compiler refuses one that assigns or acts, itself or through a method it calls, and allows its own locals", async () => {
  const refused = async (body, extra = "") => {
    const b = await compileProgram(`App [ src: number = 1, n: number = 0, box: View [ ], log: Dataset { { "items": [] } }, field: TextInput [ accessibilityLabel = "f" ], ${extra}
      d: number = { ${body} }, Text [ text = { "" + d } ] ]`, { originDir: new URL("../library", import.meta.url).pathname });
    return b.errors.filter((e) => /changes nothing/.test(e.message)).map((e) => e.message);
  };
  for (const [body, extra, what] of [
    ["(app.n = src)", "", /assigns app\.n/],
    ["app.n++", "", /assigns app\.n/],
    ["app.bump(src)", "bump(v: number): number { app.n = v; return v },", /assigns app\.n/],
    ["app.add(src)", `add(v: number): number { app.log.set(["items", "-"], v); return v },`, /writes data/],
    ["app.make(src)", `make(v: number): number { app.box.createView("View"); return v },`, /builds a view/],
    ["app.later(src)", "later(v: number): number { this.afterDelay(10, () => { }); return v },", /starts a timer/],
    ["app.grab(src)", "grab(v: number): number { Focus.focus(app.field); return v },", /Focus\.focus/],
  ]) {
    const said = await refused(body, extra);
    assert.ok(said.some((m) => what.test(m)), `${body} is refused (${what}); said: ${said.join(" | ") || "nothing"}`);
  }
  assert.deepEqual(await refused(`[3, 1].map((x) => { let t = x; t += 1; return t }).reduce((m, x) => { m.total += x; return m }, { total: 0 }).total + src`), [],
    "a formula's own locals and scratch objects are its to change");
  assert.deepEqual(await refused("src + 1", "press() { app.n = 3; app.box.createView(\"View\"); Focus.focus(app.field) },"), [], "a handler does all of these");
});

await test("a write while a formula runs is refused the same way every time, where the compiler cannot see it", () => {
  const err = console.error; let said = "";
  console.error = (m) => { said += String(m); };
  try {
    const app = instantiate(parse(`App [ src: number = 1, count: number = 0, d: number = { this.count = this.src * 7 } ]`));
    settle();
    assert.equal(app.count, 0, "at the first run");
    app.src = 2; settle();
    assert.equal(app.count, 0, "in a settle");
    assert.equal(app.d, 14, "the formula's value is worked out");
    app.discard();
  } finally { console.error = err; }
  assert.match(said, /changes nothing/);
});

await test("in a list's rows, a formula over a value a Spring wrote in the first row is not shared with a row whose spring never moved", async () => {
  const app = await boot(`
App [ width = 300, height = 300,
    deck: Dataset { { "items": [ { "id": 1 }, { "id": 2 }, { "id": 3 }, { "id": 4 }, { "id": 5 } ] } },
    count: number = { this.deck.value.items.length },
    pile: View [ width = 200, height = 220, datapath = { app.deck.value },
        View [ datapath = :items[], width = 200, height = 50,
            depth: number = { app.count - 1 - rowIndex },
            rise: number = 0,
            riser: Spring [ attribute = rise, to = { Math.min(3, parent.depth) }, duration = 363, bounce = 0.36 ],
            y = { this.rise * 10 } ] ] ]`);
  settle();
  // (headless, each spring lands at its target as its row is built: the last row's target is where it starts)
  assert.deepEqual(app.pile.children.map((r) => [r.rise, r.y]), [[3, 30], [3, 30], [2, 20], [1, 10], [0, 0]]);
});

await test("in a list's rows, a formula that draws a random number is each row's own", async () => {
  const app = await boot(`
App [ width = 300, height = 300,
    d: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 }, { "id": 4 } ] } },
    col: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
        View [ datapath = :rows[], width = 100, height = 20, tint: number = { Math.floor(Math.random() * 1000000) } ] ] ]`);
  settle();
  assert.ok(new Set(app.col.children.map((r) => r.tint)).size > 1, "each row drew its own");
});

await test("in a list's rows, a formula reading a child by name answers each row: a child `exists` builds in some rows only", async () => {
  const app = await boot(`
App [ width = 400, height = 400,
    d: Dataset { { "rows": [ { "id": 1, "v": 1 }, { "id": 2, "v": 5 }, { "id": 3, "v": 1 } ] } },
    col: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
        View [ datapath = :rows[], width = 100, height = 20,
            has: boolean = { this.c != null },
            c: View [ exists = { :v > 2 }, width = 5, height = 5 ] ] ] ]`);
  settle();
  assert.deepEqual(app.col.children.map((r) => r.has), [false, true, false]);
  app.d.set(["rows", 0, "v"], 9); settle();
  assert.deepEqual(app.col.children.map((r) => r.has), [true, true, false]);
});

await test("in a list's rows, every row refuses a write to an attribute its formula owns, not only the row that runs it", async () => {
  const app = await boot(`
App [ width = 300, height = 300, g: number = 1,
    d: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 } ] } },
    col: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
        Text [ datapath = :rows[], text = { "g=" + app.g } ] ] ]`);
  settle();
  for (const r of app.col.children) assert.throws(() => { r.text = "mine"; }, /bound by a constraint/);
});

await test("a formula reading inputs several steps apart from one change, or a derived dataset beside its source, never sees them out of step", async () => {
  const seen = [];
  globalThis.__hostileSee = (x, y) => { seen.push([x, y]); return x + y; };
  const app = await boot(`
script { function see(x: number, y: number): number { return (globalThis as any).__hostileSee(x, y) } }
App [ width = 100, height = 100, a: number = 1,
    n0: number = { app.a + 0 }, n2: number = { app.a * 3 }, n4: number = { app.n2 + 0 }, n6: number = { app.n4 * 2 },
    n7: number = { see(app.n0, app.n6) },
    ds: Dataset [ contents = { ({ v: app.a * 2 }) } ],
    m: number = { see(app.n0, app.ds.value.v * 3) } ]`);
  settle();
  for (const v of [3, 4, 7]) { seen.length = 0; app.a = v; settle(); for (const [x, y] of seen) assert.equal(y, x * 6, `a=${v}: a formula ran on ${x} and ${y}, which never held together`); }
});

await test("the compiler refuses a formula that changes data in place or calls what it cannot follow, and allows the formula's own scratch", async () => {
  const said = async (body, extra = "") => (await compileProgram(`App [ src: number = 1, d: Dataset { { "rows": [ { "v": 3 }, { "v": 1 } ] } }, ${extra}
      got: number = { ${body} }, Text [ text = { "" + got } ] ]`, { originDir: new URL("../library", import.meta.url).pathname })).errors.map((e) => e.message).filter((m) => /changes nothing/.test(m));
  for (const [body, extra, what] of [
    ["app.d.value.rows.sort((a: any, b: any) => a.v - b.v)[0].v", "", /changes it in place/],
    ["app.d.value.rows.reverse()[0].v", "", /changes it in place/],
    ["(() => { app.d.value.rows.forEach((r: any) => { r.v = 0 }); return 0 })()", "", /assigns r\.v/],
    ["(() => { const rows = app.d.value.rows; rows.push({ v: 9 }); return 0 })()", "", /changes it in place/],
    ["(() => { const f = app.bump; return f(app.src) })()", "bump(v: number) -> number { app.src = v; return v },", /cannot follow/],
    ["app[\"bump\"](app.src)", "bump(v: number) -> number { app.src = v; return v },", /cannot follow/],
  ]) assert.ok((await said(body, extra)).some((m) => what.test(m)), `${body}: refused (${what})`);
  for (const body of [
    "[...app.d.value.rows].sort((a: any, b: any) => a.v - b.v)[0].v",
    "app.d.value.rows.map((r: any) => r.v).sort()[0]",
    "(() => { const days = new Array(3).fill(0); days[1] = app.src; return days[1] })()",
    "(() => { const m = new Map<string, number[]>(); const e = m.get(\"k\") ?? [0]; e[0] = app.src; m.set(\"k\", e); return e[0] })()",
    "[1, 2].reduce((acc: any, x: number) => { acc.t += x; return acc }, { t: app.src }).t",
    "(() => { let head: any = null; head = { n: 0 }; head.n = app.src; return head.n })()",
  ]) assert.deepEqual(await said(body), [], `${body}: its own scratch`);
});

await test("in a list's rows, a formula whose method draws a random number is each row's own (the compiler follows the call)", async () => {
  const app = await boot(`
App [ width = 300, height = 300,
    d: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 }, { "id": 4 } ] } },
    col: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
        View [ datapath = :rows[], width = 100, height = 20,
            draw1() -> number { return Math.floor(Math.random() * 1000000) },
            tint: number = { this.draw1() } ] ] ]`);
  settle();
  assert.ok(new Set(app.col.children.map((r) => r.tint)).size > 1, "each row drew its own");
});

await test("a list answers for its records by item and by view: rowOfItem, rowOfView (scrolling to a record: virtual-jump-browser)", async () => {
  const app = await boot(`
App [ width = 300, height = 200,
    d: Dataset { { "rows": [ { "n": "a" }, { "n": "b" }, { "n": "c" }, { "n": "d" }, { "n": "e" }, { "n": "f" } ] } },
    col: View [ datapath = { app.d.value }, height = 100, scrolls = y, layout: SimpleLayout [ axis = y ],
        View [ datapath = :rows[], width = 100, height = 40, tag: Text [ text = :n ] ] ] ]`);
  settle();
  const rec = app.d.value.rows[4];
  assert.equal(app.col.rowOfItem(rec), 4, "a record's index");
  assert.equal(app.col.rowOfItem({ n: "e" }), -1, "another object with the same fields is not the record");
  assert.equal(app.col.rowOfView(app.col.children[2].tag), 2, "a view inside a row: that row's index");
  assert.equal(app.col.rowOfView(app.col.children[3]), 3, "the row itself");
  assert.equal(app.col.rowOfView(app.col), -1, "the list itself is in no row");
});

// ── the second independent review (2026-12-18): the settle by height, with rows sharing nothing ──

await test("a handler's read after removing a row does not run that row's freed rule (rows with a derived dataset of their own)", async () => {
  const app = await boot(`
App [ width = 400, height = 600, k: number = 1,
    d: Dataset { { "rows": [ { "id": 1 }, { "id": 2 }, { "id": 3 }, { "id": 4 } ] } },
    col: View [ datapath = { app.d.value.rows }, layout: SimpleLayout [ axis = y ],
        View [ datapath = :@[], width = 10, height = 10,
            mine: Dataset [ contents = { ({ n: parent.rowIndex, k: app.k }) } ],
            label: number = { this.mine.value.n * 10 + this.mine.value.k } ] ] ]`);
  app.d.move("/rows", 0, 1); settle();
  for (let round = 0; round < 6; round++) {
    app.k = app.k + 1;
    app.d.removeAt("/rows", app.d.value.rows.length - 1);
    app.col.children.map((r) => r.label);            // the handler reads after its writes
    settle();
    assert.deepEqual(app.col.children.map((r) => r.label), app.col.children.map((_, i) => i * 10 + app.k), "round " + round + ": each row its own index and the new k");
    app.d.insert("/rows", 0, { id: 100 + round }); app.d.insert("/rows", 0, { id: 200 + round }); settle();
    assert.deepEqual(app.col.children.map((r) => r.label), app.col.children.map((_, i) => i * 10 + app.k), "round " + round + ", two inserted");
  }
});

await test("150 rows whose width follows their own onScreen settle on a resize: no cycle reported", async () => {
  const app = await boot(`
App [ d: Dataset [ contents = { Array.from({ length: 150 }, (_, i) => ({ id: i })) } ],
    col: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
        View [ datapath = :@[], height = 20, width = { this.onScreen ? app.width - 40 : 100 } ] ] ]`);
  for (const w of [800, 900, 1000]) { app.hostWidth = w; app.hostHeight = 4000; settle(); }
  assert.equal(app.col.children[0].width, 1000 - 40, "the rows on screen took the new width");
});

await test("a row's rule that held a value elsewhere is forgotten with the row: no other rule runs in its place", async () => {
  let ticks = 0; globalThis.__tick = () => ++ticks;
  const app = await boot(`
script { function tick(k: number): number { return (globalThis as any).__tick() * 0 + k } }
App [ width = 300, height = 300, k: number = 1, total: number = { app.k * 10 },
    a: Dataset { { "rows": [ { "id": 1 } ] } }, b: Dataset { { "rows": [] } },
    one: View [ datapath = { app.a.value }, View [ datapath = :rows[], width = 10, height = 10,
        mine: Dataset [ contents = { ({ n: app.k }) } ] ] ],
    two: View [ datapath = { app.b.value }, View [ datapath = :rows[], width = 10, height = 10,
        w: number = { tick(app.k) } ] ] ]`);
  app.a.removeAt("/rows", 0); settle();
  app.b.set(["rows"], [{ id: 1 }, { id: 2 }, { id: 3 }]); settle();
  ticks = 0;
  app.k = 2; void app.total;                         // a handler's read after its write
  assert.equal(ticks, 0, "no row's formula ran during the read");
  settle();
  assert.equal(ticks, 3, "each row's formula ran once in the settle");
});

await test("a view that presents two lists answers for the list the item is in", async () => {
  const app = await boot(`
App [ width = 400, height = 600,
    d: Dataset { { "pinned": [ { "id": 1 }, { "id": 2 } ], "rest": [ { "id": 3 }, { "id": 4 }, { "id": 5 } ] } },
    two: View [ datapath = { app.d.value }, layout: SimpleLayout [ axis = y ],
        View [ datapath = :pinned[], width = 50, height = 10 ],
        View [ datapath = :rest[], width = 50, height = 10 ] ] ]`);
  assert.equal(app.two.rowOfItem(app.d.value.pinned[1]), 1);
  assert.equal(app.two.rowOfItem(app.d.value.rest[2]), 2);
  assert.equal(app.two.rowOfItem({ id: 3 }), -1);
});

// ── a view leaving through `exists` (2026-12-19) ──

await test("a view leaving through `exists` whose formula throws on the values it leaves for reports nothing, and is rebuilt on settled values", async () => {
  // A State applies at the settle's close, on settled values: the leaving view's rules may run once
  // more first, and an error from that run is not the rule's last (it is gone) and is not reported.
  // Arriving, it is built after every formula has run: its first runs and its onInit read them.
  globalThis.__seen = [];
  const app = await boot(`
script { function note(v: any): any { (globalThis as any).__seen.push(String(v)); return v } }
App [ width = 200, height = 100, which: string = "a",
    rec: any = { app.which == "" ? null : ({ title: "T-" + app.which }) },
    upper: string = { app.rec == null ? "(NONE)" : app.rec.title.toUpperCase() },
    View [ exists = { app.which != "" }, draft: string = "", onInit() { this.draft = note(app.upper) },
        Text [ text = { app.rec.title } ] ] ]`);
  assert.deepEqual(globalThis.__seen, ["T-A"]);
  const off = quietly(() => { app.which = ""; settle(); });
  assert.equal(off.length, 0, "nothing reported as it left: " + off.join("; "));
  globalThis.__seen = [];
  const on = quietly(() => { app.which = "b"; settle(); });
  assert.equal(on.length, 0, "nothing reported as it came back: " + on.join("; "));
  assert.deepEqual(globalThis.__seen, ["T-B"], "onInit read the settled value");
});

await test("a view given a provided attribute's value keeps it when it equals what it inherits, and what is above then changes", async () => {
  const app = await boot(`
App [ width = 200, height = 100, big: boolean = false, fontSize = { app.big ? 17 : 13 },
    t: Text [ fontSize = { 13 }, text = "x" ],
    u: Text [ text = "y", onInit() { this.fontSize = 13 } ],
    v: Text [ text = "z" ] ]`);
  assert.deepEqual([app.t.fontSize, app.u.fontSize, app.v.fontSize], [13, 13, 13]);
  app.big = true; settle();
  assert.deepEqual([app.t.fontSize, app.u.fontSize, app.v.fontSize], [13, 13, 17], "a rule's 13 and a handler's 13 stay; the view given nothing follows");
});

await test("a State lifted from a provided attribute the view never set gives it back: the view follows what is above again", async () => {
  const app = await boot(`
App [ width = 200, height = 100, big: boolean = false, fontSize = { app.big ? 17 : 13 },
    same: Text [ text = "a", on: boolean = false, State [ applied = { parent.on }, fontSize = 13 ] ],
    other: Text [ text = "b", on: boolean = false, State [ applied = { parent.on }, fontSize = 20 ] ],
    own: Text [ text = "c", fontSize = 15, on: boolean = false, State [ applied = { parent.on }, fontSize = 20 ] ] ]`);
  for (const t of [app.same, app.other, app.own]) t.on = true;
  settle();
  assert.deepEqual([app.same.fontSize, app.other.fontSize, app.own.fontSize], [13, 20, 20]);
  for (const t of [app.same, app.other, app.own]) t.on = false;
  settle();
  app.big = true; settle();
  assert.deepEqual([app.same.fontSize, app.other.fontSize, app.own.fontSize], [17, 17, 15], "the two that set nothing follow the App; the one that set 15 has its 15 back");
});

// One step that throws, or a loop, used to drop the settle's other steps, the writes to the screen among
// them, and leave the flag that says those are booked: no text changed again for the life of the page.
await test("a throwing afterSettle step, or a cycle, costs nothing else: the other steps run and the screen goes on", async () => {
  const app = await boot(`
App [ width = 300, height = 200, n: number = 0, go: boolean = false, log: string = "",
    p: number = { app.go ? (this.p > 5 ? 5 : 6) : 0 },
    t: Text [ text = { "count " + app.n } ],
    two() { app.n = app.n + 1; afterSettle(() => { throw new Error("first step") }); afterSettle(() => { app.log = "second ran" }) },
    loop() { app.n = app.n + 1; app.go = true } ]`);
  const shown = () => app.t.$surface?.text ?? app.t.$surface?.content ?? null;
  const puts = []; const sf = app.t.$surface; const was = sf.setText.bind(sf); sf.setText = (s, ...a) => { puts.push(String(s)); return was(s, ...a); };
  app.two(); assert.throws(() => settle(), /first step/); settle();
  assert.equal(app.log, "second ran");
  assert.equal(puts.at(-1), "count 1", `shown: ${shown()}`);
  app.loop(); assert.throws(() => settle(), /constraint cycle/);
  assert.equal(puts.at(-1), "count 2", "what the stopped settle worked out is shown");
  app.go = false; app.n = 7; settle();
  assert.equal(puts.at(-1), "count 7");
});

summarize("engine-hostile");
