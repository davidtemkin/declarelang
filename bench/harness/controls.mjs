// node bench/harness/controls.mjs [--runs 3] [--nobuild] — the control-dense page (bench/cases/controls):
// 120 settings rows of eight library controls each, built with declarec (what ships). Reports what it
// costs to start and to hold (startup, heap, elements), how its views reach the DOM — a bare element
// written by handle, or one promoted to a whole surface object (engine/dom-renderer.ts) — and what five
// interactions cost: "All on" (120 records written at once), one checkbox, five keystrokes in a field,
// a slider dragged, a row's menu opened.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve, chrome, quiet, traced, keyTraced, heapMB, median } from "./lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
const RUNS = Number(opt("--runs", "3"));
const CASE = opt("--case", "controls"), N = Number(opt("--n", "120"));   // the case, and its row count
const OUT = path.join(ROOT, `bench/dist/${CASE}/declare`);
if (!argv.includes("--nobuild")) execFileSync("node", [path.join(ROOT, "tools/declarec.mjs"), path.join(ROOT, `bench/cases/${CASE}/declare/controls.declare`), "-o", OUT, "--quiet"], { stdio: "inherit" });

const { server, base } = await serve();
const browser = await chrome();
const fmt = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "—");
const row = (page, n) => page.evaluate((n) => {
  // the n-th settings row's controls, by their accessible names
  const name = `Setting ${n}`;
  const at = (label) => { const e = document.querySelector(`[aria-label="${label}: ${name}"]`); if (e === null) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }; };
  return { on: at("On"), level: at("Level"), note: at("Note") };
}, n);
try {
  const res = { boot: [], allOn: [], allOnScript: [], check: [], key: [], keyScript: [], drag: [], dragFrames: [], menu: [], split: { allOn: [], check: [], drag: [], menu: [] } };
  const split = (t) => t === null ? null : { script: t.script, style: t.style, layout: t.layout, paint: t.paint, gc: t.gc };
  let census = null, mem = null;
  for (let r = 0; r < RUNS; r++) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    const t0 = Date.now();
    await page.goto(`${base}/${CASE}/declare/`, { waitUntil: "load" });
    await page.waitForFunction((n) => new RegExp(`of ${n} on`).test(document.body.innerText) && document.querySelectorAll("input").length >= Math.min(n, 120), { timeout: 120000 }, N);
    res.boot.push(Date.now() - t0);
    await quiet(page, 400);
    if (r === 0) {
      mem = await heapMB(page);
      census = await page.evaluate(() => {
        const out = { bare: 0, promoted: 0, why: {} };
        for (const e of document.querySelectorAll("*")) {
          if (e.$dk === undefined) continue;
          if (e.classList.contains("dk")) { out.bare++; continue; }
          out.promoted++;
          // what it carries that a bare element does not
          const k = e.querySelector(":scope > input, :scope > textarea") ? "field" : e.querySelector(":scope > canvas") || e.tagName === "CANVAS" ? "drawing"
            : e.tagName === "A" || e.querySelector(":scope > a") ? "link" : e.querySelector(":scope > img") ? "image"
            : getComputedStyle(e).overflow !== "visible" && getComputedStyle(e).overflow !== "clip" ? "scroller" : "other";
          out.why[k] = (out.why[k] ?? 0) + 1;
        }
        return out;
      });
    }
    // "All on": one press, 120 records written
    const all = await page.evaluate(() => { for (const e of document.querySelectorAll("body *")) if (e.childElementCount === 0 && e.textContent.trim() === "All on") { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; } return null; });
    const a = await traced(page, async () => { await page.mouse.click(all.x, all.y); });
    res.allOn.push(a?.firstFrame); res.allOnScript.push(a?.script); res.split.allOn.push(split(a));
    // one checkbox
    const r20 = await row(page, 20);
    const c = await traced(page, async () => { await page.mouse.click(r20.on.x, r20.on.y); });
    res.check.push(c?.firstFrame); res.split.check.push(split(c));
    // five keystrokes in a field
    const r30 = await row(page, 12);
    await page.mouse.click(r30.note.x, r30.note.y); await quiet(page, 200);
    const ks = []; for (const ch of "hello") ks.push(await keyTraced(page, () => page.keyboard.press(ch)));
    res.key.push(median(ks.map((k) => k.total))); res.keyScript.push(median(ks.map((k) => k.script)));
    // a slider dragged across its track, 20 moves
    const r10 = await row(page, 10);
    const d = await traced(page, async () => {
      await page.mouse.move(r10.level.x, r10.level.y); await page.mouse.down();
      for (let i = 1; i <= 20; i++) { await page.mouse.move(r10.level.x - r10.level.w / 2 + (i * r10.level.w) / 20, r10.level.y); await new Promise((x) => setTimeout(x, 16)); }
      await page.mouse.up();
    });
    res.drag.push(d?.busy); res.dragFrames.push(d?.frames); res.split.drag.push(split(d));
    // a row's menu opened
    const more = await page.evaluate(() => { const els = [...document.querySelectorAll("body *")].filter((e) => e.childElementCount === 0 && e.textContent.trim() === "More"); const e = els[3]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const m = await traced(page, async () => { await page.mouse.click(more.x, more.y); });
    res.menu.push(m?.firstFrame); res.split.menu.push(split(m));
    await page.close();
  }
  console.log(`${CASE} · startup ${median(res.boot)} ms · heap ${fmt(mem.heap)} MB · ${mem.elements} elements`);
  console.log(`  views reaching the DOM: ${census.bare} bare (by handle) · ${census.promoted} promoted (${Object.entries(census.why).map(([k, v]) => `${k} ${v}`).join(", ")})`);
  console.log(`  All on (120 records): ${fmt(median(res.allOn))} ms to the frame (script ${fmt(median(res.allOnScript))}) · one checkbox ${fmt(median(res.check))} ms · keystroke ${fmt(median(res.key))} ms (script ${fmt(median(res.keyScript), 2)})`);
  console.log(`  slider drag (20 moves): main thread busy ${fmt(median(res.drag))} ms over ${median(res.dragFrames)} frames · menu open ${fmt(median(res.menu))} ms to the frame`);
  if (argv.includes("--json")) console.log("JSON " + JSON.stringify({ case: CASE, n: N, boot: median(res.boot), heap: mem.heap, elements: mem.elements,
    allOn: median(res.allOn), allOnScript: median(res.allOnScript), check: median(res.check), key: median(res.key), keyScript: median(res.keyScript),
    drag: median(res.drag), menu: median(res.menu) }));
  if (argv.includes("--split")) for (const [k, xs] of Object.entries(res.split)) {
    const f = (n) => fmt(median(xs.filter(Boolean).map((x) => x[n])));
    console.log(`  ${k.padEnd(6)} script ${f("script")} · style ${f("style")} · layout ${f("layout")} · paint ${f("paint")} · gc ${f("gc")} ms`);
  }
} finally { await browser.close(); server.close(); }
