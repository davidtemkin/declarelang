// The virtualized list, per framework: boot to rows on screen, memory, a wheel
// scroll (frame intervals, script per frame), and a jump to the end (time to the
// last row on screen).
import { serve, chrome, quiet, heapMB, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "solid,react,declare").split(","), RUNS = Number(opt("--runs", "3"));
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const { server, base } = await serve();
const browser = await chrome();
try {
  for (const fw of FWS) {
    const out = [];
    let mem;
    for (let r = 0; r < RUNS; r++) {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(() => {
        const tick = () => { if (window.__booted === undefined && [...document.querySelectorAll("body *")].some((e) => e.childElementCount === 0 && /^[a-z]+ [a-z]+ 1$/.test(e.textContent))) window.__booted = performance.now(); else requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      await page.goto(`${base}/virtual/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction(() => window.__booted !== undefined, { timeout: 60000 });
      const boot = await page.evaluate(() => window.__booted);
      await quiet(page, 500);
      if (r === 0) mem = await heapMB(page);
      // the scroller: the element with the most to scroll
      await page.evaluate(() => { let best = null; for (const e of document.querySelectorAll("*")) { if (e.scrollHeight - e.clientHeight > (best ? best.scrollHeight - best.clientHeight : 0)) best = e; } window.__sc = best; });
      const box = await page.evaluate(() => { const r = window.__sc.getBoundingClientRect(); return { x: r.left + 200, y: r.top + 200 }; });
      await page.mouse.move(box.x, box.y);
      await page.tracing.start({ categories: ["devtools.timeline", "v8"] });
      await page.evaluate(() => { window.__iv = []; let last = performance.now(); const f = (t) => { window.__iv.push(t - last); last = t; window.__raf = requestAnimationFrame(f); }; window.__raf = requestAnimationFrame(f); });
      for (let i = 0; i < 80; i++) { await page.mouse.wheel({ deltaY: 120 }); await new Promise((x) => setTimeout(x, 16)); }
      await quiet(page, 200);
      const iv = await page.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__iv.slice(1); });
      const tr = JSON.parse(Buffer.from(await page.tracing.stop()).toString("utf8")).traceEvents;
      const anyMain = tr.find((e) => e.name === "FireAnimationFrame") ?? tr.find((e) => e.name === "FunctionCall");
      let script = 0, until = -1;
      for (const e of tr.filter((x) => x.ph === "X" && anyMain && x.pid === anyMain.pid && x.tid === anyMain.tid && ["FunctionCall", "FireAnimationFrame", "EventDispatch", "TimerFire", "RunMicrotasks"].includes(x.name)).sort((a, b) => a.ts - b.ts)) {
        const s = Math.max(e.ts, until), f = e.ts + e.dur; if (f > s) { script += f - s; until = f; } }
      const moved = await page.evaluate(() => window.__sc.scrollTop);
      // jump to the end
      const jump = await page.evaluate(() => new Promise((done) => {
        const t0 = performance.now();
        window.__sc.scrollTop = window.__sc.scrollHeight;
        const look = () => { if ([...document.querySelectorAll("body *")].some((e) => e.childElementCount === 0 && /^[a-z]+ [a-z]+ 100000$/.test(e.textContent))) done(performance.now() - t0); else if (performance.now() - t0 > 5000) done(-1); else requestAnimationFrame(look); };
        requestAnimationFrame(look);
      }));
      out.push({ boot, p50: pct(iv, 0.5), p95: pct(iv, 0.95), over20: iv.filter((x) => x > 20).length, scriptPerFrame: script / 1000 / iv.length, moved, jump });
      await page.close();
    }
    const m = (k) => median(out.map((x) => x[k]));
    console.log(`virtual ${fw.padEnd(8)} boot ${m("boot").toFixed(0)} ms · heap ${mem.heap.toFixed(1)} MB · ${mem.elements} el · wheel: p50 ${m("p50").toFixed(1)} p95 ${m("p95").toFixed(1)} ms, >20ms ${m("over20")}, script/frame ${m("scriptPerFrame").toFixed(2)} ms, moved ${m("moved")} px · jump to end ${m("jump").toFixed(0)} ms`);
  }
} finally { await browser.close(); server.close(); }
