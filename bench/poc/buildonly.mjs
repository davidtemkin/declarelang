const N = Number(process.argv[2] ?? 3000);
const { compile, settleHeadless } = await import("../../compiler/dist/compile-node.js");
const items = Array.from({ length: N }, (_, i) => ({ i, n: (i * 37) % 100 }));
const src = `
class Cell extends View [ width = { parent.width / 4 - 2 }, height = { 20 + :n / 10 }, x = { (parent.width - this.width) / 2 }, y = { :i * 24 + 4 }, opacity = { :n > 50 ? 1 : 0.5 } ]
App [ width = 1000, height = 600, w: number = 1000, ds: Dataset { ${JSON.stringify({ items })} },
  col: View [ datapath = { app.ds.value }, width = { app.w }, height = 100, Cell [ datapath = :items[] ] ] ]`;
const r = await compile(src, {});
const t0 = performance.now(); settleHeadless(r.program); console.log("build", (performance.now() - t0).toFixed(0), "ms");
