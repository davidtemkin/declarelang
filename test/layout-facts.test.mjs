// layout-facts — a child states facts about itself, and its layout decides its
// size (the layout and sizing design, "facts, not precedence"). Each case boots a
// small program in Chrome through declare-verify and checks the geometry it laid
// out: what a class says is a default a layout replaces; a row stretches its
// children to the tallest; ranges, shrinking and weights share a run's room; a
// layout of your own reads the same facts and sizes its view from what it placed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";
import { View } from "../runtime/dist/index.js";
import { compileProgram } from "../compiler/dist/declarec.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-layout-facts-");

// Every named view's box as [x, y, width, height], by path — from the bridge's own tree (inspect:
// each node's name, and its box), as any runtime answers it.
writeFileSync(join(DIR, "probe.mjs"), `export default async ({ drive }) => {
  const out = await drive.page.evaluate(() => {
    const rows = {};
    const walk = (n, path) => {
      for (const c of n.children ?? []) {
        if (c.name === null || c.name === undefined) continue;
        const p = path + "." + c.name;
        rows[p] = [c.x, c.y, c.width, c.height].map((v) => Math.round(v));
        walk(c, p);
      }
    };
    walk(window.__declare.inspect("app"), "app");
    return rows;
  });
  console.log("GEOM " + JSON.stringify(out));
};
`);

/** Boot `source` and answer its geometry, or throw with what verify said. */
function layOut(name, source) {
  const file = join(DIR, name + ".declare");
  writeFileSync(file, source);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", join(DIR, "probe.mjs")], { cwd: ROOT, encoding: "utf8" });
  const m = (p.stdout ?? "").match(/GEOM (.*)/);
  assert.ok(m, (p.stdout ?? "") + (p.stderr ?? ""));
  return JSON.parse(m[1]);
}

await test("a class's own size is a default: a full-width field flexes in a row, and fills a column alone", () => {
  const g = layOut("class-default", `App [ width = 700, height = 300,
    col: View [ width = 400, layout: SimpleLayout [ axis = y, spacing = 8 ],
        alone: Field1 [ ],
        row: View [ width = 100%, layout: SimpleLayout [ axis = x, spacing = 10 ],
            a: Field1 [ flexes = true ], b: Field1 [ flexes = true ], go: View [ width = 60, height = 30 ] ] ] ]
class Field1 [ width = 100%, height = 30 ]`);
  assert.equal(g["app.col.alone"][2], 400, "alone in a column, the class's 100% stands");
  assert.deepEqual([g["app.col.row.a"][2], g["app.col.row.b"][2]], [160, 160], "in a row, flexing replaces it: the room shared");
});

await test("a class's own y gives way to a column, even when it reads the view's measured baseline (TextLabel)", () => {
  const g = layOut("textlabel", `App [ width = 400, height = 300,
    col: View [ layout: SimpleLayout [ axis = y ], one: TextLabel [ text = "one" ], two: TextLabel [ text = "two" ] ],
    own: View [ x = 200, layout: SimpleLayout [ axis = y ], one: Mine [ text = "one" ], two: Mine [ text = "two" ] ] ]
class Mine extends Text [ y = { parent.height / 2 - this.baseline } ]`);
  assert.equal(g["app.col.one"][1], 0);
  assert.equal(g["app.col.two"][1], g["app.col.one"][3], "the second label sits under the first, not on it");
  assert.equal(g["app.own.two"][1], g["app.own.one"][3]);
});

await test("a title that shrinks keeps its own width while there is room, and gives it up when there is not", () => {
  const src = (w) => `App [ width = 600, height = 200,
    bar: View [ width = ${w}, height = 40, layout: SimpleLayout [ axis = x, spacing = 8 ],
        title: Text [ shrinks = true, maxLines = 1, text = "A rather long title for a toolbar" ],
        badge: View [ width = 20, height = 20 ],
        gap: Spacer [ ],
        go: View [ width = 60, height = 30 ] ] ]`;
  const wide = layOut("shrink-wide", src(560));
  const t = wide["app.bar.title"][2];
  assert.ok(t > 100, "the title is its content's width: " + t);
  assert.equal(wide["app.bar.badge"][0], t + 8, "the badge sits right after it");
  assert.equal(wide["app.bar.gap"][2], 560 - t - 20 - 60 - 3 * 8, "the spacer takes what is left");
  const narrow = layOut("shrink-narrow", src(200));
  assert.equal(narrow["app.bar.title"][2], 200 - 20 - 60 - 3 * 8, "the title gives up what the run is over by");
  assert.equal(narrow["app.bar.gap"][2], 0);
});

// The same geometry, after a change the page makes once booted: `set` is assigned
// on the App, a settle and a frame go by, and the boxes are read.
function layOutAfter(name, source, set) {
  const file = join(DIR, name + ".declare");
  writeFileSync(file, source);
  const probe = join(DIR, name + ".probe.mjs");
  writeFileSync(probe, `export default async ({ drive }) => {
  await drive.page.evaluate((set) => { const app = window.__declare.find("app"); for (const [k, v] of Object.entries(set)) app[k] = v; }, ${JSON.stringify(set)});
  await drive.waitReal(200);
  ` + readFileSync(join(DIR, "probe.mjs"), "utf8").replace(/^export default async \(\{ drive \}\) => \{\n/, ""));
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", probe], { cwd: ROOT, encoding: "utf8" });
  const m = (p.stdout ?? "").match(/GEOM (.*)/);
  assert.ok(m, (p.stdout ?? "") + (p.stderr ?? ""));
  return JSON.parse(m[1]);
}

// A CHILD THAT SHRINKS AND HOLDS PARTS THAT SHRINK (a toolbar title of a name and
// an edition): its content size is its parts' own sizes, never the sizes its own
// run gives them under the width the outer run gave it, so it is whole while the
// outer run has room, whatever it was laid out with first.
await test("a shrinking title of shrinking parts is whole while there is room, gives way in proportion when there is not, and is whole again", () => {
  const src = (w) => `App [ width = 1000, height = 200, name: string = "",
    bar: View [ width = ${w}, height = 40, layout: SimpleLayout [ axis = x, spacing = 6 ],
        lead: View [ width = 32, height = 32 ],
        title: View [ shrinks = true, height = 32, padding = [0, 8, 0, 8], layout: SimpleLayout [ axis = x, spacing = 6 ],
            name: Text [ shrinks = true, wrap = false, maxLines = 1, text = { app.name } ],
            ed: Text [ shrinks = true, wrap = false, maxLines = 1, text = "Late edition" ],
            mark: View [ width = 12, height = 12 ] ],
        gap: Spacer [ ],
        tail: View [ width = 40, height = 30 ] ] ]`;
  const wide = layOutAfter("nested-wide", src(900), { name: "Issue 03 of the magazine" });
  const [name, ed] = [wide["app.bar.title.name"][2], wide["app.bar.title.ed"][2]];
  assert.ok(name > 100 && ed > 40, `both parts whole: ${name}, ${ed}`);
  assert.equal(wide["app.bar.title"][2], 8 + name + 6 + ed + 6 + 12 + 8, "the title is its parts' natural width, with its padding");
  assert.equal(wide["app.bar.gap"][2], 900 - 32 - wide["app.bar.title"][2] - 40 - 3 * 6, "the spacer takes what is left");
  const short = layOutAfter("nested-short", src(220), { name: "Issue 03 of the magazine" });
  const t = short["app.bar.title"][2];
  assert.equal(t, 220 - 32 - 40 - 3 * 6, "the title gives up what the run is over by");
  const [n2, e2] = [short["app.bar.title.name"][2], short["app.bar.title.ed"][2]];
  assert.equal(n2 + e2, t - 16 - 2 * 6 - 12, "its parts share what is left inside it");
  assert.ok(Math.abs(n2 / e2 - name / ed) < 0.1, `in proportion to their natural sizes: ${n2}/${e2} against ${name}/${ed}`);
});

await test("a shrinking chip with a spacer inside counts the spacer at its minimum: the chip is its label and icon, after a shorter label too", () => {
  const g = layOutAfter("nested-spacer", `App [ width = 600, height = 200, label: string = "Filter by owner, date and state",
    bar: View [ width = 500, height = 40, layout: SimpleLayout [ axis = x, spacing = 8 ],
        chip: View [ shrinks = true, height = 30, padding = [0, 10, 0, 10], layout: SimpleLayout [ axis = x, spacing = 4 ],
            label: Text [ wrap = false, text = { app.label } ], gap: Spacer [ ], icon: View [ width = 14, height = 14 ] ],
        rest: Spacer [ ] ] ]`, { label: "Filter" });
  const label = g["app.bar.chip.label"][2];
  assert.equal(g["app.bar.chip"][2], 10 + label + 4 + 0 + 4 + 14 + 10, "label, a spacer at 0, the icon, and the padding");
  assert.equal(g["app.bar.chip.gap"][2], 0);
});

await test("ResponsiveLayout and WrappingLayout take a shrinking or flexing child's natural size the same way", () => {
  const part = `View [ shrinks = true, height = 30, padding = [0, 8, 0, 8], layout: SimpleLayout [ axis = x, spacing = 6 ],
            name: Text [ shrinks = true, wrap = false, maxLines = 1, text = { app.name } ], mark: View [ width = 12, height = 12 ] ]`;
  const g = layOutAfter("nested-others", `App [ width = 1000, height = 300, name: string = "",
    resp: View [ width = 900, height = 40, layout: ResponsiveLayout [ plan = { [({ from: 0, flow: "row", gap: 6 })] } ],
        title: ${part}, gap: Spacer [ ] ],
    wrap: View [ y = 60, width = 900, layout: WrappingLayout [ spacing = 6 ],
        cell: View [ flexes = true, height = 30, padding = [0, 8, 0, 8], layout: SimpleLayout [ axis = x, spacing = 6 ],
            name: Text [ shrinks = true, wrap = false, maxLines = 1, text = { app.name } ], mark: View [ width = 12, height = 12 ] ] ] ]`,
    { name: "Issue 03 of the magazine" });
  const name = g["app.resp.title.name"][2];
  assert.ok(name > 100, "the name is whole in a ResponsiveLayout row: " + name);
  assert.equal(g["app.resp.title"][2], 8 + name + 6 + 12 + 8);
  assert.ok(g["app.wrap.cell.name"][2] > 100, "and in a WrappingLayout cell that flexes from its natural size: " + g["app.wrap.cell.name"][2]);
});

// A WRAPPING GROUP THAT SHRINKS: its content width is all its items on one row,
// the row it lays when nothing bounds it, so it wraps only into what is left.
await test("a shrinking wrapping group is one row while there is room, and wraps into what is left when there is not", () => {
  const src = `App [ width = 1000, height = 300, room: number = 200,
    bar: View [ width = { app.room }, layout: SimpleLayout [ axis = x, spacing = 6 ],
        tags: View [ shrinks = true, layout: WrappingLayout [ spacing = 4 ],
            a: View [ width = 60, height = 20 ], b: View [ width = 60, height = 20 ], c: View [ width = 60, height = 20 ], d: View [ width = 60, height = 20 ] ],
        gap: Spacer [ ],
        tail: View [ width = 40, height = 20 ] ] ]`;
  const narrow = layOut("wrap-shrink-narrow", src);
  assert.deepEqual(narrow["app.bar.tags"].slice(2), [200 - 6 - 6 - 40, 44], "it takes what the row has left, two tags to a row");
  const wide = layOutAfter("wrap-shrink-wide", src, { room: 900 });
  assert.deepEqual(wide["app.bar.tags"].slice(2), [4 * 60 + 3 * 4, 20], "widened, all four on one row");
});

await test("a flexing field keeps its minimum; weights share the room 2 : 1; a maximum holds and the rest share again", () => {
  const g = layOut("ranges", `App [ width = 600, height = 300,
    a: View [ width = 200, height = 30, layout: SimpleLayout [ axis = x ],
        label: View [ width = 150, height = 30 ], field: View [ flexes = true, minWidth = 120, height = 30 ] ],
    b: View [ y = 40, width = 300, height = 30, layout: SimpleLayout [ axis = x ],
        two: View [ flexes = 2, height = 30 ], one: View [ flexes = 1, height = 30 ] ],
    c: View [ y = 80, width = 300, height = 30, layout: SimpleLayout [ axis = x ],
        capped: View [ flexes = true, maxWidth = 50, height = 30 ], p: View [ flexes = true, height = 30 ], q: View [ flexes = true, height = 30 ] ] ]`);
  assert.equal(g["app.a.field"][2], 120, "squeezed below its minimum, it holds there");
  assert.deepEqual([g["app.b.two"][2], g["app.b.one"][2]], [200, 100]);
  assert.deepEqual([g["app.c.capped"][2], g["app.c.p"][2], g["app.c.q"][2]], [50, 125, 125]);
});

await test("align = stretch: a row is as tall as its tallest child, and a child with its own height keeps it", () => {
  const g = layOut("stretch", `App [ width = 600, height = 300,
    row: View [ width = 400, layout: SimpleLayout [ axis = x, spacing = 8, align = stretch ],
        avatar: View [ width = 32, height = 32 ],
        short: View [ width = 100, inner: View [ width = 100, height = 20 ] ],
        tall: View [ width = 100, inner: View [ width = 100, height = 90 ] ],
        capped: View [ width = 100, maxHeight = 50, inner: View [ width = 100, height = 10 ] ] ] ]`);
  assert.equal(g["app.row"][3], 90, "the row is as tall as what it holds");
  assert.equal(g["app.row.short"][3], 90, "a content-sized column stretches to the tallest");
  assert.equal(g["app.row.avatar"][3], 32, "a stated height stays");
  assert.equal(g["app.row.capped"][3], 50, "a stretch stays within the child's range");
});

await test("align = stretch on a view with a height of its own fills it: a scrolling pane is held to the row, whatever it holds", () => {
  const g = layOut("stretch-band", `App [ width = 600, height = 400, layout: SimpleLayout [ axis = y ],
    top: View [ width = 100%, height = 40 ],
    row: View [ width = 100%, flexes = true, layout: SimpleLayout [ axis = x, align = stretch ],
        side: View [ width = 120 ],
        main: View [ flexes = true, scrolls = y, View [ width = 100, height = 1000 ] ] ] ]`);
  assert.equal(g["app.row"][3], 360, "the row is what is left");
  assert.equal(g["app.row.main"][3], 360, "the scroller is the row's height, not its content's 1000");
  assert.equal(g["app.row.side"][3], 360, "and so is the panel beside it");
});

await test("one align = stretch holds when a constraint turns the row into a column: the flexing pane fills across either way", () => {
  const src = (w) => `App [ width = ${w}, height = 500, narrow: boolean = { app.width < 500 },
    row: View [ width = 100%, height = 100%, layout: SimpleLayout [ axis = { app.narrow ? "y" : "x" }, align = stretch ],
        side: View [ width = 120, height = 80 ],
        main: View [ flexes = true, scrolls = y, View [ width = 100, height = 1000 ] ] ] ]`;
  const wide = layOut("stretch-flip-wide", src(800));
  assert.deepEqual([wide["app.row.main"][2], wide["app.row.main"][3]], [680, 500], "a row: the room left, and the row's height");
  const narrow = layOut("stretch-flip-narrow", src(400));
  assert.deepEqual([narrow["app.row.main"][2], narrow["app.row.main"][3]], [400, 420], "a column: the column's width, and the room left");
  assert.equal(narrow["app.row.side"][2], 120, "a child that states its width keeps it");
});

await test("a layout of your own reads the same facts: stretch any child its content sizes, and the view is as large as what it placed", () => {
  const g = layOut("own", `App [ width = 600, height = 300,
    row: View [ layout: EqualRow [ ],
        a: View [ inner: View [ width = 60, height = 40 ] ],
        b: View [ inner: View [ width = 60, height = 96 ] ] ] ]
class EqualRow extends Layout [
    place() {
        const kids = this.laid()
        let tallest = 0
        for (const c of kids) tallest = Math.max(tallest, (c as any).contentHeight)
        let x = 0
        return kids.map((c) => { const box = ({ x: x, stretch: ({ h: tallest }) }) as any; x = x + 70; return box })
        }
    ]`);
  assert.deepEqual([g["app.row.a"][3], g["app.row.b"][3]], [96, 96]);
  assert.equal(g["app.row"][3], 96);
});

await test("a weight can be bound, from data or a constraint, and shares the room in proportion", () => {
  const g = layOut("bound-weights", `App [ width = 600, height = 200, k: number = 3,
    d: Dataset [ contents = { { rows: [ { n: 1 }, { n: 3 } ] } } ],
    a: View [ width = 400, height = 10, layout: SimpleLayout [ axis = x ], datapath = { app.d.value },
        View [ datapath = :rows[], height = 10, flexes = { :n } ] ],
    b: View [ y = 20, width = 400, height = 10, layout: SimpleLayout [ axis = x ],
        p: View [ height = 10, flexes = { app.k } ], q: View [ height = 10, flexes = 1 ] ] ]`);
  assert.deepEqual([g["app.b.p"][2], g["app.b.q"][2]], [300, 100]);
});

await test("WrappingLayout: cells with a minimum wrap by it, share each row's room, and line up on the last row", () => {
  const g = layOut("cells", `App [ width = 600, height = 400,
    grid: View [ width = 330, layout: WrappingLayout [ spacing = 10, rowSpacing = 10 ],
        a: Cell [ ], b: Cell [ ], c: Cell [ ], d: Cell [ ], e: Cell [ ] ],
    strip: View [ y = 200, width = 300, layout: WrappingLayout [ spacing = 10 ],
        label: View [ width = 80, height = 20 ], rest: View [ flexes = true, height = 20 ] ] ]
class Cell [ flexes = true, minWidth = 100, height = 40 ]`);
  assert.deepEqual(["a", "b", "c", "d", "e"].map((k) => g["app.grid." + k][2]), [103, 103, 103, 103, 103]);
  assert.deepEqual([g["app.grid.d"][0], g["app.grid.d"][1]], [0, 50], "the fourth cell starts the second row");
  assert.equal(g["app.strip.rest"][2], 210, "a flexing child with no minimum still takes the rest of its row");
});

await test("ResponsiveLayout: weights share a row's room, and a tier that aligns with stretch makes its row as tall as its tallest", () => {
  const g = layOut("responsive", `App [ width = 600, height = 400,
    row: View [ width = 310, layout: ResponsiveLayout [ plan = { [{ from: 0, flow: "row", gap: 10, align: "stretch" }] } ],
        main: View [ flexes = 2, inner: View [ width = 10, height = 80 ] ],
        side: View [ flexes = 1, inner: View [ width = 10, height = 30 ] ] ] ]`);
  assert.deepEqual([g["app.row.main"][2], g["app.row.side"][2]], [200, 100]);
  assert.deepEqual([g["app.row.main"][3], g["app.row.side"][3], g["app.row"][3]], [80, 80, 80]);
});

await test("a view that never paints (an Audio) takes no slot and no gap", () => {
  const g = layOut("audio", `App [ width = 400, height = 300,
    col: View [ layout: SimpleLayout [ axis = y, spacing = 10 ],
        chime: Audio [ ], first: View [ width = 40, height = 20 ], second: View [ width = 40, height = 20 ] ] ]`);
  assert.equal(g["app.col.first"][1], 0);
  assert.equal(g["app.col.second"][1], 30);
});

await test("a size taken from the content in one branch only still names its collapse", () => {
  const file = join(DIR, "branch.declare");
  writeFileSync(file, `App [ width = 400, height = 600,
    phone: boolean = true,
    sheet: View [ width = 300, height = { app.phone ? this.contentHeight : 400 },
        body: View [ width = 100%, height = 100% ] ] ]`);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file], { cwd: ROOT, encoding: "utf8" });
  assert.match((p.stdout ?? "") + (p.stderr ?? ""), /View\.height \(app\.sheet\) is 0 — it takes its height from its children/);
});

await test("a Text that stops flexing is as wide as its words again, not the width it had when the run first took it", () => {
  const file = join(DIR, "unflex.declare");
  writeFileSync(file, `App [ width = 800, height = 300, on: boolean = true,
    row: View [ width = 600, layout: SimpleLayout [ axis = x ],
        t: Text [ flexes = { app.on }, text = "a few words" ] ] ]`);
  writeFileSync(join(DIR, "unflex.mjs"), `export default async ({ drive }) => {
  const w = () => drive.page.evaluate(() => window.__declare.find("app").row.t.width);
  const out = [await w()];
  await drive.page.evaluate(() => { window.__declare.find("app").on = false; });
  await new Promise((f) => setTimeout(f, 200));
  out.push(await w());
  console.log("W " + JSON.stringify(out));
};`);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", join(DIR, "unflex.mjs")], { cwd: ROOT, encoding: "utf8" });
  const m = (p.stdout ?? "").match(/W (.*)/);
  assert.ok(m, (p.stdout ?? "") + (p.stderr ?? ""));
  const [flexing, own] = JSON.parse(m[1]);
  assert.equal(flexing, 600);
  assert.ok(own > 20 && own < 200, "its words' width: " + own);
});

await test("the library's rows give way: a Disclosure's long label stops before its detail, a Gauge's caption before its rail", () => {
  const long = "A label long enough to run into the detail on the right of the row";
  const g = layOut("library-rows", `App [ width = 600, height = 300,
    d: Disclosure [ width = 300, label = "${long}", detail = "12 items" ],
    s: Disclosure [ y = 60, width = 300, label = "Short", detail = "12 items" ],
    gg: Gauge [ y = 120, width = 300, label = "A caption far longer than its column", value = 50 ] ]`);
  const [lx, , lw] = g["app.d._line._t"], [mx] = g["app.d._line._more"];
  assert.ok(lx + lw <= mx - 8, `label ends at ${lx + lw}, detail starts at ${mx}`);
  // x is in the row's content box, inset 8 on the left and 10 on the right
  assert.equal(8 + g["app.s._line._t"][0], 30, "a label that fits sits where it always has");
  assert.equal(8 + g["app.s._line._more"][0] + g["app.s._line._more"][2], 290, "and the detail ends 10 from the edge");
  assert.ok(g["app.gg._cap"][2] <= 96, "the caption keeps to its column");
  assert.equal(g["app.gg._rail"][0], 96);
});

await test("under align = stretch a child that states its size keeps it, a constant or a constraint alike", () => {
  const g = layOut("stretch-stated", `App [ width = 600, height = 300, wide: boolean = false,
    col: View [ width = 400, layout: SimpleLayout [ axis = y, align = stretch ],
        constant: View [ width = 300, height = 10 ],
        computed: View [ width = { app.wide ? 300 : 200 }, height = 10 ],
        content: View [ height = 10 ] ] ]`);
  assert.deepEqual([g["app.col.constant"][2], g["app.col.computed"][2], g["app.col.content"][2]], [300, 200, 400]);
});

await test("a size a state gives back is stretched again, under a computed axis too (the state held it when the axis flipped)", () => {
  const g = layOut("state-axis", `App [ narrow: boolean = { width < 600 },
    layout: SimpleLayout [ axis = y, align = stretch ],
    body: View [ flexes = true,
        layout: SimpleLayout [ axis = { app.narrow ? "y" : "x" }, align = stretch ],
        list: View [ flexes = true ],
        side: View [ beside: State [ applied = { !app.narrow }, width = 240 ], under: State [ applied = { app.narrow }, height = 120 ],
            Text [ text = "side" ] ] ] ]`);
  assert.equal(g["app.body.side"][2], 240, "wide: the state's width");
  assert.equal(g["app.body.side"][3], g["app.body"][3], "and the row's height, stretched — not the text's");
});

await test("a range beside a size the view states itself is said to do nothing — unless its class reads the range (Window's resize)", async () => {
  const b = await compileProgram(`App [ width = 600, height = 400,
    a: View [ width = 200, maxWidth = 100, height = 20 ],
    w: Window [ x = 20, y = 40, width = 260, height = 120, title = "Kept" ] ]`, { originDir: ROOT, stripPos: false, name: "r" });
  const said = [...(b.warnings ?? []), ...(b.hints ?? [])].filter((w) => /4030/.test(w.code ?? w.message)).map((w) => w.message);
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0], /^View\.maxWidth has no effect here/);
});

await test("explain() says why a layout gave a size, in the child's own facts", () => {
  const file = join(DIR, "why.declare");
  writeFileSync(file, `App [ width = 400, height = 300,
    bar: View [ width = 200, height = 40, layout: SimpleLayout [ axis = x, spacing = 8 ],
        title: Text [ shrinks = true, maxLines = 1, text = "A rather long title for a toolbar" ],
        gap: Spacer [ ], go: View [ width = 60, height = 30 ] ],
    row: View [ y = 60, width = 300, layout: SimpleLayout [ axis = x, align = stretch ],
        a: View [ flexes = 2, maxWidth = 150, inner: View [ width = 10, height = 50 ] ],
        b: View [ flexes = 1, inner: View [ width = 10, height = 20 ] ] ] ]`);
  writeFileSync(join(DIR, "why.mjs"), `export default async ({ drive }) => {
  const why = await drive.page.evaluate(() => [["app.bar.title", "width"], ["app.row.a", "width"], ["app.row.b", "height"]]
    .map(([p, a]) => window.__declare.explain(p, a).constraint.why));
  console.log("WHY " + JSON.stringify(why));
};`);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", join(DIR, "why.mjs")], { cwd: ROOT, encoding: "utf8" });
  const m = (p.stdout ?? "").match(/WHY (.*)/);
  assert.ok(m, (p.stdout ?? "") + (p.stderr ?? ""));
  const [title, a, b] = JSON.parse(m[1]);
  assert.match(title, /^SimpleLayout gave it \d+: its content is \d+, and it gave up \d+ because the row was short$/);
  assert.match(a, /share of the room left along the row \(weight 2\), held at its maxWidth$/);
  assert.match(b, /^SimpleLayout stretched it to 50: as large as the largest child across the row; its content is 20$/);
});

await test("a weight written before anything reads the view reads back as written (a number in a boolean slot)", () => {
  const v = new View();
  v.flexes = 2;
  assert.equal(v.flexes, 2, "an untouched view's untracked read is not the class default once a value left the table");
});

// A layout written beside children a class places elsewhere arranges THOSE
// children, in the view that holds them (Presentify run 1: a Popover with a
// layout failed at boot, blaming the library's own frame). It replaces that
// view's own layout; written in the class's own body, a layout is the class's.
await test("a layout at the use site of a class with defaultPlacement arranges the placed children", () => {
  const g = layOut("placed-layout", `App [ width = 600, height = 300,
    f: Frame [ layout: SimpleLayout [ axis = x, spacing = 10 ],
        a: View [ width = 40, height = 20 ], b: View [ width = 40, height = 20 ] ],
    plain: Frame [ c: View [ width = 40, height = 20 ], d: View [ width = 40, height = 20 ] ] ]
class Frame [ width = 300, height = 200, defaultPlacement = body,
    edge: View [ x = 2, y = 2, width = 10, height = 10 ],
    body: View [ x = 20, y = 30, layout: SimpleLayout [ axis = y, spacing = 5 ] ] ]`);
  assert.deepEqual([g["app.f.body.b"][0], g["app.f.body.b"][1]], [50, 0], "written at the use site: across, in the body, nothing left of its column");
  assert.deepEqual([g["app.f.edge"][0], g["app.f.edge"][1]], [2, 2], "the class's own child is not arranged by it");
  assert.deepEqual([g["app.plain.body.d"][0], g["app.plain.body.d"][1]], [0, 25], "with none written, the body's own column stands");
});

await test("a class with a layout of its own keeps it when a subclass's layout goes with the children it places", () => {
  // Murmur run 14: a message row stacking its bubble above its time, whose voice
  // subclass laid out its controls in a row — the row's own column was lost too,
  // and the time drawn over the bubble (two views, one layout each: one slot held both)
  const g = layOut("placed-own", `App [ width = 600, height = 300, v: Voice [ ] ]
class Row [ width = 300, defaultPlacement = bubble,
    layout: SimpleLayout [ axis = y ],
    bubble: View [ layout: SimpleLayout [ axis = y ] ],
    stamp: View [ width = 40, height = 10 ] ]
class Voice extends Row [ layout: SimpleLayout [ axis = x, spacing = 4 ],
    a: View [ width = 30, height = 30 ], b: View [ width = 100, height = 20 ] ]`);
  assert.deepEqual([g["app.v.bubble.b"][0], g["app.v.bubble.b"][1]], [34, 0], "the subclass's row arranges the children it placed");
  assert.equal(g["app.v.stamp"][1], 30, "the class's own column still stacks the time below the bubble");
});

await test("a picture that stops flexing is its natural size again, whether it loaded before the run took it or while it flexed", () => {
  const file = join(DIR, "unflex-picture.declare");
  writeFileSync(file, `App [ width = 400, height = 200, fl: boolean = false, src: string = "",
    row: View [ width = 300, layout: SimpleLayout [ axis = x ], View [ width = 40, height = 10 ],
        pic: Image [ flexes = { app.fl }, source = { app.src } ] ] ]`);
  const script = join(DIR, "unflex-picture.mjs"), pic = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="123" height="30"><rect width="123" height="30"/></svg>');
  writeFileSync(script, `export default async ({ drive, expect, page }) => {
  const set = async (o) => { await page.evaluate((o) => Object.assign(window.__declare.find("app"), o), o); await drive.settleMotion(); };
  const loaded = () => page.waitForFunction(() => window.__declare.find("app").row.pic.loaded === true);
  for (const first of ["loads", "flexes"]) {
    await set({ fl: false, src: "" });
    if (first === "flexes") await set({ fl: true });
    await set({ src: ${JSON.stringify(pic)} + (first === "loads" ? "" : "%20") }); await loaded(); await drive.settleMotion();
    await set({ fl: true }); await expect.attr("app.row.pic", "width", 260);
    await set({ fl: false }); await expect.attr("app.row.pic", "width", 123); await expect.attr("app.row.pic", "height", 30);
  }
};`);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", script], { cwd: ROOT, encoding: "utf8" });
  assert.equal(p.status, 0, (p.stdout ?? "") + (p.stderr ?? ""));
});

await test("a hidden flexing child keeps the size its layout gave it: its content, sized from it, settles", () => {
  // Venue run 28: a full-screen hall, flexing in the App's column, hidden when
  // checkout showed, was handed back to its content's size — and its content was
  // sized from it (a pane at 100%, seats pitched from the pane): it never settled
  const file = join(DIR, "hidden-flex.declare");
  writeFileSync(file, `App [ width = 400, height = 300, on: boolean = true,
    layout: SimpleLayout [ axis = y ],
    bar: View [ width = 400, height = 40 ],
    hall: View [ visible = { app.on }, flexes = true, width = 400,
        box: View [ width = 10, height = { app.hall.height + 1 } ] ],
    other: View [ visible = { !app.on }, flexes = true, width = 400 ] ]`);
  const script = join(DIR, "hidden-flex.mjs");
  writeFileSync(script, `export default async ({ drive, expect, page }) => {
  await expect.attr("app.hall", "height", 260);
  await page.evaluate(() => { window.__declare.find("app").on = false; });
  await drive.settleMotion();
  await expect.attr("app.hall", "height", 260);
  await expect.attr("app.other", "height", 260);
  await page.evaluate(() => { window.__declare.find("app").on = true; });
  await drive.settleMotion();
  await expect.attr("app.hall", "height", 260);
};`);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", script, "--rung=5", "--no-boot"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(p.status, 0, (p.stdout ?? "") + (p.stderr ?? ""));
});

await test("a rich text follows maxLines back to 0, and selectable as a view above it changes it", () => {
  const file = join(DIR, "rich-follows.declare");
  writeFileSync(file, `App [ width = 400, height = 300, lines: number = 0, picks: boolean = true,
    col: View [ width = 200, selectable = { app.picks }, layout: SimpleLayout [ axis = y ],
        words: Markdown [ width = 200, maxLines = { app.lines }, text = "A paragraph of rather more words than two lines of this width can hold, so that a clamp of two lines cuts it short." ],
        after: View [ width = 10, height = 10 ] ] ]`);
  const script = join(DIR, "rich-follows.mjs");
  writeFileSync(script, `import assert from "node:assert/strict";
export default async ({ drive, page }) => {
  const set = async (name, v) => { await page.evaluate((n, v) => { window.__declare.find("app")[n] = v; }, name, v); await drive.settleMotion(); };
  const now = () => page.evaluate(() => { const c = window.__declare.find("app.col"), p = document.querySelector("p"); let host = p; while (host.style.userSelect === "" && host.parentElement) host = host.parentElement;
    return { height: c.words.height, after: c.after.y, cut: c.words.truncated, drawn: Math.round(p.getBoundingClientRect().height), select: getComputedStyle(p).userSelect }; });
  const whole = await now();
  await set("lines", 2);
  const two = await now();
  assert.ok(two.height < whole.height && two.cut, "two lines, and it says it is cut");
  await set("lines", 0);
  assert.deepEqual(await now(), whole, "back to 0, the whole of it shows");
  assert.equal(whole.select, "text");
  await set("picks", false);
  assert.equal((await now()).select, "none", "no longer selectable");
  await set("picks", true);
  assert.equal((await now()).select, "text");
};`);
  const p = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", script, "--rung=5", "--no-boot"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(p.status, 0, (p.stdout ?? "") + (p.stderr ?? ""));
});

summarize("layout-facts");
