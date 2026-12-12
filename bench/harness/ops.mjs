// Click-driven cases: per framework, a fresh page per run, setup clicks untimed,
// the measured click traced from press to last paint.
//   node bench/harness/ops.mjs <case> [--fw …] [--runs 5]
import { serve, chrome, quiet, clickText, traced, heapMB, median } from "./lib.mjs";
const CASES = {
  tree: { ready: "Expand all", ops: {
    expandAll: [[], [/^Expand all$/]],
    collapseAll: [[/^Expand all$/], [/^Collapse all$/]],
    openOne: [[], [/^▸ Folder 1$/]],
    openSub: [[/^▸ Folder 1$/], [/^▸ Sub 1\.1$/]] } },
  sheet: { ready: "Bump", ops: { bump: [[], [/^Bump$/]], bump2: [[/^Bump$/], [/^Bump$/]] } },
  // rows of three classes in one list (classFor), each reading its class's literal
  classrows: { ready: "Build", ops: { build: [[], [/^Build$/]], relabel: [[/^Build$/], [/^Relabel$/]], clear: [[/^Build$/], [/^Clear$/]] } },
};
const argv = process.argv.slice(2);
const cs = argv[0], C = CASES[cs];
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "solid,svelte,react,declare").split(","), RUNS = Number(opt("--runs", "5"));
const { server, base } = await serve();
const browser = await chrome();
try {
  for (const fw of FWS) {
    const fresh = async () => {
      const page = await browser.newPage();
      const t0 = Date.now();
      await page.goto(`${base}/${cs}/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction((t) => [...document.querySelectorAll("body *")].some((e) => e.textContent.trim() === t && e.childElementCount === 0), { timeout: 30000 }, C.ready);
      await quiet(page, 300);
      return { page, boot: Date.now() - t0 };
    };
    const line = [];
    for (const [op, [setup, [what, n = 0]]] of Object.entries(C.ops)) {
      const runs = [];
      for (let r = 0; r < RUNS; r++) {
        const { page } = await fresh();
        for (const s of setup) { await clickText(page, s); await quiet(page, 200); }
        runs.push(await traced(page, () => clickText(page, what, n)));
        await page.close();
      }
      const ok = runs.filter(Boolean);
      line.push(`${op} ${median(ok.map((x) => x.total)).toFixed(0)} ms (script ${median(ok.map((x) => x.script)).toFixed(1)})`);
    }
    const { page, boot } = await fresh();
    const mem = await heapMB(page);
    await page.close();
    console.log(`${cs} ${fw.padEnd(8)} boot ${boot} ms · heap ${mem.heap.toFixed(1)} MB · ${mem.elements} el · ${line.join(" · ")}`);
  }
} finally { await browser.close(); server.close(); }
