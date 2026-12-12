// A CPU profile of a page while it runs: load, press the given buttons, profile `--ms`.
//   node bench/harness/cpuwhile.mjs <dist path> --start "Start" --ms 2000 --out file.cpuprofile [--then "Stop"]
import { serve, chrome, quiet, clickText } from "./lib.mjs";
import { writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const esc = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const { server, base } = await serve();
const browser = await chrome();
try {
  const page = await browser.newPage();
  if (process.env.INIT_GLOBAL) await page.evaluateOnNewDocument((g) => { globalThis[g] = true; }, process.env.INIT_GLOBAL);
  await page.goto(`${base}/${argv[0]}/`, { waitUntil: "load" });
  await quiet(page, 800);
  for (const c of (opt("--before", "") || "").split("|").filter(Boolean)) { await clickText(page, esc(c)); await quiet(page, 400); }
  if (opt("--type-before", null) !== null) {
    const box = await page.evaluate(() => { const r = document.querySelector("input").getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; });
    await page.mouse.click(box.x, box.y); await quiet(page, 200);
    for (const ch of opt("--type-before", "")) { await page.keyboard.press(ch); await quiet(page, 300); }
  }
  const cdp = await page.createCDPSession();
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  if (opt("--start", null)) await clickText(page, esc(opt("--start")));
  for (const ch of opt("--type", "")) await page.keyboard.press(ch);
  await new Promise((r) => setTimeout(r, Number(opt("--ms", "2000"))));
  const { profile } = await cdp.send("Profiler.stop");
  writeFileSync(opt("--out", "out.cpuprofile"), JSON.stringify(profile));
} finally { await browser.close(); server.close(); }
