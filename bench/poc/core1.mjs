// The new core against the old model, headless, on one program: create N rows, then a
// selection change; values checked against each other.
const mode = process.argv[2], N = Number(process.argv[3] ?? 1000);
const { compile, settleHeadless } = await import("../../compiler/dist/compile-node.js");
const rt = await import("../../runtime/dist/index.js");
const src = `
schema Row [ id: number, label: string ]
class RowView extends View [ width = 100%, height = 32, fill = { app.selected == :id ? 0xDDEEFF : 0 },
  layout: SimpleLayout [ axis = x, spacing = 12 ],
  Text [ width = 60, text = { "" + :id } ],
  Text [ width = 320, text = :label ] ]
App [ width = 1000, height = 800, selected: number = 0,
  rows: Dataset [ schema = [ items[]: Row ] ] { { "items": [] } },
  run(n: number) { const a = []; for (let i = 0; i < n; i++) a.push({ id: i + 1, label: "row " + i }); app.rows.set(["items"], a) },
  table: View [ width = 1000, datapath = { app.rows.value }, layout: SimpleLayout [ axis = y ], RowView [ datapath = :items[] ] ] ]`;
const r = await compile(src, {});
if (r.errors.length) { console.error(r.errors.map((e) => e.message).join("\n")); process.exit(1); }
let app, settle, rows, read;
if (mode === "old") {
  app = settleHeadless(r.program); settle = rt.settle;
  rows = () => app.table.children.filter((c) => c instanceof rt.View);
  read = (row) => [row.y, row.width, row.fill, row.children[1].x, row.children[1].text];
} else {
  const core = await import("../../runtime/dist/core/core.js");
  const { provideMeasurer } = await import("../../runtime/dist/measure.js");
  provideMeasurer({ font: "", letterSpacing: "0px", measureText: (s) => ({ width: s.length * 8, fontBoundingBoxAscent: 14.5, fontBoundingBoxDescent: 3.5, actualBoundingBoxAscent: 11 }) });
  app = core.bootCore(r.program, { View: rt.View, Text: rt.Text, App: rt.App });
  settle = core.settleCore;
  rows = () => core.rowsOf(app.table);
  read = (row) => [row.y, row.width, row.fill, core.childOf(row, 1).x, core.childOf(row, 1).text];
}
// warm, then measure
app.run(N); settle(); app.run(0); settle();
let t0 = performance.now(); app.run(N); settle(); const create = performance.now() - t0;
t0 = performance.now(); app.selected = 5; settle(); const select = performance.now() - t0;
console.log(`${mode.padEnd(4)} create ${N} rows: ${create.toFixed(1)} ms (${(create * 1000 / N).toFixed(1)} µs a row) · select: ${select.toFixed(2)} ms`);
{ const rs = rows(); console.log("     check row 4:", JSON.stringify(read(rs[4])), "row 999:", JSON.stringify(read(rs[N - 1]))); }
