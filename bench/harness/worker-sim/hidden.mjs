// What a hidden tab does to a dedicated worker in Chrome (headful, so visibility is real):
// a worker ticking setTimeout(0) / a busy loop reporting work done, and the page's rAF count,
// visible vs. hidden (another tab in front) vs. frozen (Page Lifecycle).
import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: false,
  args: ["--window-position=-3000,0", "--mute-audio", "--no-first-run"] });
const p = await b.newPage();
await p.goto("data:text/html,<title>w</title>");
await p.evaluate(() => {
  const src = `let ticks = 0, work = 0; const t = () => { ticks++; setTimeout(t, 0); }; t();
    setInterval(() => { const e = performance.now() + 5; while (performance.now() < e) work++; }, 10);
    onmessage = () => { postMessage({ ticks, work }); ticks = 0; work = 0; };`;
  window.w = new Worker(URL.createObjectURL(new Blob([src])));
  window.raf = 0; const f = () => { window.raf++; requestAnimationFrame(f); }; f();
  window.sample = () => new Promise((r) => { const raf = window.raf; window.raf = 0; w.onmessage = (e) => r({ ...e.data, raf }); w.postMessage(0); });
});
const cdp = await p.createCDPSession();
const phase = async (name, ms) => { await p.evaluate(() => sample()); await new Promise((r) => setTimeout(r, ms)); const s = await p.evaluate(() => sample()); const vis = await p.evaluate(() => document.visibilityState);
  console.log(`${name} (${vis}), per second: worker timer ticks ${Math.round(s.ticks / ms * 1000)}, worker busy-loop units ${Math.round(s.work / ms * 1000)}, page rAF ${Math.round(s.raf / ms * 1000)}`); };
await phase("visible", 3000);
const other = await b.newPage(); await other.goto("data:text/html,other"); await other.bringToFront();
await phase("hidden 0–15 s", 3000);
await new Promise((r) => setTimeout(r, 12000));
await phase("hidden after 15 s", 5000);
await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
await new Promise((r) => setTimeout(r, 3000));
await cdp.send("Page.setWebLifecycleState", { state: "active" });
const s = await p.evaluate(() => sample());
console.log(`frozen 3 s then resumed: worker ticks counted during freeze+resume ${s.ticks}, busy units ${s.work}`);
await b.close();
