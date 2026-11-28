// RuntimeMetrics in a real browser (guide chapter 5, "Measuring a running
// program"): what only a browser can say. A real click whose handler blocks for
// 300 ms is measured by the browser's Event Timing, counted slow, alerted, and
// named by the handler that ran in it; a Spring's motion runs real frames; an
// open overlay is counted. Real Chrome, the DOM backend.

import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { compile } from "../compiler/dist/compile-node.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIME = { ".html": "text/html;charset=utf-8", ".js": "text/javascript;charset=utf-8", ".json": "application/json", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname); }
  catch { res.writeHead(400); return res.end("bad request"); }
  const fp = path.join(ROOT, pathname);
  if (fp !== ROOT && !fp.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end("forbidden"); }
  try {
    const st = fs.statSync(fp);
    if (st.isDirectory()) { res.writeHead(200, { "content-type": MIME[".html"] }); return res.end("<!doctype html><meta charset=utf-8><body style=margin:0>"); }
    res.writeHead(200, { "content-type": MIME[path.extname(fp).toLowerCase()] ?? "application/octet-stream" });
    res.end(fs.readFileSync(fp));
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await launchChrome({ args: ["--no-sandbox", "--mute-audio"] });

const PAGE = `App [ width = 400, height = 300,
  report(): RuntimeReport { return RuntimeMetrics.report() },
  last: string = "",
  metrics: RuntimeMetrics [ onAlert(a: RuntimeAlert) { app.last = app.last + a.kind + ": " + a.message + "\\n" } ],
  go: boolean = false,
  slow: View [ width = 120, height = 40, fill = gray,
    onClick() { const t = Date.now(); while (Date.now() - t < 300) {} ; app.go = true } ],
  mover: View [ x = 0, y = 60, width = 40, height = 40, fill = teal,
    Spring [ attribute = x, to = { app.go ? 300 : 0 }, stiffness = 40, damping = 12 ] ],
  tip: Popover [ shown = true, Text [ text = "open" ] ] ]`;

await test("a slow click is measured by the browser, counted, alerted and named; motion runs frames; an overlay is counted", async () => {
  const page$ = await compile(PAGE);
  assert.deepEqual(page$.errors.map((e) => e.message), [], "compiles");
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 400 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async (base, json) => {
    const rt = await import(base + "/runtime/dist/index.js");
    await rt.kernelReady?.();
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;left:0;top:0;width:400px;height:300px";
    document.body.appendChild(host);
    const app = rt.buildProgram(JSON.parse(json));
    rt.mountApp(app, host, new rt.DomBackend());
    rt.settle();
    window.__app = app;
  }, BASE, JSON.stringify(page$.program));
  await new Promise((r) => setTimeout(r, 300));
  const overlays = await page.evaluate(() => window.__app.report().activity.overlays);
  await page.mouse.click(60, 20);                      // a trusted click: the browser times it
  await new Promise((r) => setTimeout(r, 150));
  const moving = await page.evaluate(() => window.__app.report().activity.moving);
  await new Promise((r) => setTimeout(r, 2500));       // the Spring runs to rest; the event entry arrives
  const r = await page.evaluate(() => ({ report: window.__app.report(), last: window.__app.last }));
  await page.close();
  assert.deepEqual(errors, [], "no page errors");
  const { input, frames } = r.report;
  assert.ok(input !== null, "Chrome has Event Timing");
  assert.equal(input.slow, 1, JSON.stringify(input));
  assert.ok(input.worst.ms >= 300, JSON.stringify(input.worst));
  // Declare runs onClick from the pointer's release: the event named is the one the handler ran in
  assert.deepEqual([input.worst.event, input.worst.cause], ["pointerup", "onClick on app.slow"], JSON.stringify(input.worst));
  assert.match(r.last, /^slowInput: a pointerup took \d+ ms to show its result; it ran onClick on app\.slow$/m, r.last);
  assert.ok(frames.motion > 10, JSON.stringify(frames));
  assert.equal(overlays, 1, "the open popover, before the click closed it");
  // the popover's closing motion runs too: the click closed it
  assert.ok(moving.includes("app.mover's Spring on x"), "an inline Spring, named by what it drives: " + JSON.stringify(moving));
  assert.equal(r.report.text.cacheClears >= 1, true);
});

// A program booted the way pages and islands boot (browser/host-client.js
// bootHost) builds its App class from a throwaway base instance; that probe took
// a slot block and kept it for the page's life, once per program built — the
// desktop leaked one per window opened. The report finds such a view (live, in
// no tree) and names its class; here there must be none.
await test("programs booted as pages boot leave no view live outside every tree", async () => {
  const prog = await compile(`App [ width = 300, height = 200, n: number = 1, label: string = "x",
    report(): RuntimeReport { return RuntimeMetrics.report() },
    Text [ text = { app.label + app.n } ] ]`);
  assert.deepEqual(prog.errors.map((e) => e.message), [], "compiles");
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  const r = await page.evaluate(async (base, json) => {
    const { bootHost } = await import(base + "/browser/host-client.js");
    const mount = async () => {
      const host = document.createElement("div");
      host.style.cssText = "position:relative;width:300px;height:200px";
      document.body.appendChild(host);
      return bootHost({ program: JSON.parse(json), host });
    };
    const first = await mount();
    for (let i = 0; i < 3; i++) await mount();          // three more programs, as windows open
    await new Promise((res) => setTimeout(res, 300));
    const app = first.app ?? first;
    return app.report === undefined ? null : app.report();
  }, BASE, JSON.stringify(prog.program));
  await page.close();
  assert.deepEqual(errors, [], "no page errors");
  if (r !== null) assert.deepEqual([r.memory.outOfTree, r.memory.outOfTreeClasses], [0, []]);
  else {
    // the program does not ask; ask the page as the bridge and the export do
    throw new Error("no report: the program has no report()");
  }
});

await browser.close();
server.close();
summarize("runtime-metrics-browser");
