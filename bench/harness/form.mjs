// The big form, per framework: boot, then five keystrokes into field 100, each traced.
import { serve, chrome, quiet, keyTraced, heapMB, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "solid,svelte,react,declare").split(","), RUNS = Number(opt("--runs", "3"));
const { server, base } = await serve();
const browser = await chrome();
try {
  for (const fw of FWS) {
    const boots = [], keys = [], scripts = []; let mem;
    for (let r = 0; r < RUNS; r++) {
      const page = await browser.newPage();
      const t0 = Date.now();
      await page.goto(`${base}/form/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction(() => /of 200 filled/.test(document.body.innerText) && document.querySelectorAll("input").length >= 200, { timeout: 60000 });
      boots.push(Date.now() - t0);
      await quiet(page, 400);
      if (r === 0) mem = await heapMB(page);
      const box = await page.evaluate(() => { const el = document.querySelectorAll("input")[99]; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; });
      await quiet(page, 200);
      await page.mouse.click(box.x, box.y); await quiet(page, 200);
      const ks = []; for (const ch of "hello") ks.push(await keyTraced(page, () => page.keyboard.press(ch)));
      keys.push(median(ks.map((k) => k.total))); scripts.push(median(ks.map((k) => k.script)));
      const ok = await page.evaluate(() => /1 of 200 filled/.test(document.body.innerText));
      if (!ok) console.log(`  (${fw}: the summary did not reach "1 of 200 filled")`);
      await page.close();
    }
    console.log(`form ${fw.padEnd(8)} boot ${median(boots)} ms · heap ${mem.heap.toFixed(1)} MB · ${mem.elements} el · keystroke ${median(keys).toFixed(1)} ms (script ${median(scripts).toFixed(2)})`);
  }
} finally { await browser.close(); server.close(); }
