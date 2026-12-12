// What one view costs, by kind: 5,000 built on a press, then heap, elements and the
// build's script time, less the empty app's.
import { serve, chrome, quiet, clickText, traced, heapMB } from "./lib.mjs";
const { server, base } = await serve(); const browser = await chrome();
try {
  for (const k of (process.argv[2] ?? "views,texts,controls").split(",")) {
    const page = await browser.newPage();
    await page.goto(`${base}/perview/${k}/`, { waitUntil: "load" }); await quiet(page, 500);
    const a = await heapMB(page);
    const t = await traced(page, () => clickText(page, /^Make$/));
    await quiet(page, 500);
    const b = await heapMB(page);
    console.log(`${k.padEnd(9)} build ${(t.script / 5).toFixed(1)} µs/view script · heap ${((b.heap - a.heap) * 1048576 / 5000 / 1024).toFixed(2)} KB/view · ${((b.elements - a.elements) / 5000).toFixed(1)} elements/view`);
    await page.close();
  }
} finally { await browser.close(); server.close(); }
