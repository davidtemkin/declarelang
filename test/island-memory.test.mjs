// island-memory — a program opened in an island and closed again leaves nothing behind: no listener
// on the page, no element, no kernel cell, and not the program itself (its classes and compiled bodies
// come with it). Opened and closed over and over in a real page, the page stays as it was.
import http from "node:http";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { scratchDir } from "../tools/internal/scratch.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(scratchDir("tests"), "island-memory");
mkdirSync(DIR, { recursive: true });
writeFileSync(join(DIR, "guest.declare"), `class Item extends View [ height = 20, width = 100%, Text [ text = :k ] ]
App [ n: number = 0, d: Dataset { { "rows": [ { "k": "a" }, { "k": "b" }, { "k": "c" } ] } },
  dark: string = { app.systemDark ? "dark" : "light" }, down: boolean = { app.pointerDown },
  list: View [ width = 100%, datapath = { app.d.value }, layout: SimpleLayout [ axis = y ], Item [ datapath = :rows[] ] ],
  field: TextInput [ y = 100 ], go: Button [ y = 140, label = "Go" ] ]`);
writeFileSync(join(DIR, "host.declare"), `App [ width = 600, height = 400, on: boolean = false,
  i: AppIsland [ exists = { app.on }, width = 400, height = 300, program = "guest" ] ]`);
const s = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const server = http.createServer(s.handler);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await launchChrome({ headless: true, args: ["--no-sandbox"] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}${DIR.slice(ROOT.length)}/host.declare`);
  await page.waitForFunction(() => window.__app !== undefined, { timeout: 60000 });
  const cdp = await page.createCDPSession();
  await cdp.send("HeapProfiler.enable"); await cdp.send("Performance.enable");
  const turn = async (times) => {
    for (let i = 0; i < times; i++) {
      await page.evaluate(() => { __app.on = true; });
      await page.waitForFunction(() => __app.i?.$tenant?.list?.children.length === 3, { timeout: 60000 });
      await page.evaluate(() => { (window.__closed ??= []).push(new WeakRef(__app.i.$tenant), new WeakRef(Object.getPrototypeOf(__app.i.$tenant))); __app.on = false; });
      await page.waitForFunction(() => __app.i == null);
    }
    for (let i = 0; i < 4; i++) { await cdp.send("HeapProfiler.collectGarbage"); await wait(100); }
    const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
    return { listeners: m.JSEventListeners, nodes: m.Nodes };
  };
  await test("a program opened in an island and closed, again and again, leaves the page as it was", async () => {
    const before = await turn(4), after = await turn(12);
    assert.equal(after.listeners, before.listeners, "no listener stays");
    assert.equal(after.nodes, before.nodes, "no element stays");
    const kept = await page.evaluate(() => window.__closed.filter((r) => r.deref() !== undefined).length);
    assert.ok(kept <= 4, `the programs closed are let go, but the last (${kept} of 32 kept)`);
  });
  await test("an island closed while its program is still being made does not leave it running", async () => {
    await page.evaluate(async () => { __app.on = true; await 0; __app.on = false; });
    await wait(1500);
    const after = await turn(1);
    await page.evaluate(async () => { for (let i = 0; i < 5; i++) { __app.on = true; await 0; __app.on = false; await 0; } });
    await wait(1500);
    assert.equal((await turn(1)).listeners, after.listeners);
  });
} finally { await browser.close(); server.close(); }
summarize("island-memory");
