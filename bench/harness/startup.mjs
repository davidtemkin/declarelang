// Startup, per framework, on the empty JFB app: first contentful paint, and the
// main thread's script and parse/compile time until the page is quiet. CPU throttle
// optional (--cpu 4 approximates a mid-range phone).
import { serve, chrome, quiet, median } from "./lib.mjs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const FWS = opt("--fw", "vanilla,solid,svelte,vue,react,declare").split(","), RUNS = Number(opt("--runs", "5")), CPU = Number(opt("--cpu", "1"));
const { server, base } = await serve(); const browser = await chrome();
try {
  for (const fw of FWS) {
    const r = [];
    for (let i = 0; i < RUNS; i++) {
      const page = await browser.newPage();
      const cdp = await page.createCDPSession();
      if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
      await cdp.send("Performance.enable");
      await page.goto(`${base}/jfb/${fw}/`, { waitUntil: "load" });
      await page.waitForFunction(() => [...document.querySelectorAll("body *")].some((e) => e.textContent.trim() === "Clear" && e.childElementCount === 0), { timeout: 30000 });
      await quiet(page, 300);
      const fcp = await page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? NaN);
      const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
      const script = m.ScriptDuration * 1000, compile = m.TaskDuration * 1000; if (process.env.SPLIT) console.log("   ", fw, "style", (m.RecalcStyleDuration * 1000).toFixed(1), "layout", (m.LayoutDuration * 1000).toFixed(1), "script", script.toFixed(1), "task", compile.toFixed(1));
      r.push({ fcp, script, compile });
      await page.close();
    }
    console.log(`startup${CPU > 1 ? ` cpu×${CPU}` : ""} ${fw.padEnd(13)} first paint ${median(r.map((x) => x.fcp)).toFixed(0)} ms · script ${median(r.map((x) => x.script)).toFixed(1)} ms · main thread busy ${median(r.map((x) => x.compile)).toFixed(1)} ms`);
  }
} finally { await browser.close(); server.close(); }
