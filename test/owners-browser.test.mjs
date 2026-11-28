// Every allocation has an owner (docs/system-design/memory.md): a program hosted
// beside the page's — built after it, ended with disposeApp, as an island's
// tenant is — leaves nothing behind. Its teardown frees everything it made; the
// sweep that follows finds nothing to free (a debug build would say so), and
// the page's report no longer lists it. Real Chrome, the DOM backend, a tenant
// that uses what a real app uses (controls, keys, shortcuts, a Time, a State, an
// overlay open at boot, a drawing and a list).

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
  Text [ text = "the page's own program" ] ]`;
const TENANT = fs.readFileSync(path.join(ROOT, "test/soak/island-tenant.declare"), "utf8");

await test("a hosted program, built and disposed twenty times, leaves nothing for the sweep", async () => {
  const page$ = await compile(PAGE), tenant$ = await compile(TENANT);
  assert.deepEqual([...page$.errors, ...tenant$.errors].map((e) => e.message), [], "both compile");
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 400 });
  const errors = [], warnings = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "warn" || m.type() === "warning" || m.type() === "error") warnings.push(m.text()); });
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  const result = await page.evaluate(async (base, pageJson, tenantJson) => {
    const rt = await import(base + "/runtime/dist/index.js");
    const owners = await import(base + "/runtime/dist/owners.js");
    await rt.kernelReady?.();
    const frame = () => new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
    const idle = () => new Promise((res) => requestIdleCallback(() => res(), { timeout: 2000 }));
    const mount = (json, w, h) => {
      const host = document.createElement("div");
      host.style.cssText = `position:absolute;left:0;top:0;width:${w}px;height:${h}px`;
      document.body.appendChild(host);
      const app = rt.buildProgram(JSON.parse(json));
      rt.mountApp(app, host, new rt.DomBackend());
      rt.settle();
      return { app, host };
    };
    const pageApp = mount(pageJson, 400, 300).app;
    const owners$ = [];
    for (let i = 0; i < 20; i++) {
      const { app, host } = mount(tenantJson, 300, 200);
      owners$.push(owners.programs().find((p) => p.root === app).owner);
      for (let f = 0; f < 3; f++) await frame();
      rt.disposeApp(app);
      host.remove();
      await idle(); await frame();
    }
    const r = pageApp.report();
    return {
      pageOwner: owners.programs().find((p) => p.root === pageApp)?.owner, owners: owners$, programsLeft: owners.programs().map((p) => p.owner),
      tenants: r.memory.programs.length, outOfTree: r.memory.outOfTree, holdings: owners$.map((o) => owners.holdingsOf(o)),
    };
  }, BASE, JSON.stringify(page$.program), JSON.stringify(tenant$.program));
  await page.close();
  assert.deepEqual(errors, [], "no page errors");
  assert.equal(result.pageOwner, 0, "the page's program is owner 0");
  assert.equal(new Set(result.owners).size, 20, "each hosted program had an owner of its own");
  assert.ok(!result.owners.includes(0));
  assert.deepEqual(result.programsLeft, [0], "only the page's program is left");
  assert.equal(result.tenants, 0, "the page's report lists no hosted program");
  assert.equal(result.outOfTree, 0, "no view is left live outside every tree");
  for (const h of result.holdings) assert.deepEqual(h, { views: 0, cells: 0, rules: 0 }, "nothing is attributed to a discarded program");
  const swept = warnings.filter((w) => /a discarded program left/.test(w));
  assert.deepEqual(swept, [], "the teardown freed everything: the sweep found nothing");
});

await browser.close();
server.close();
summarize("owners-browser");
