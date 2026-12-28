// panzoom — a coasting PanZoom stops under a new touch wherever in it the touch lands, on a control as
// on bare ground. It ran on under a finger that landed on a control. In Chrome, by touch, on the DOM and
// the canvas (test/probe/pan-control.declare).
import assert from "node:assert/strict";
import http from "node:http";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const browser = await launchChrome({ headless: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

for (const render of ["dom", "canvas"]) for (const [where, from] of [["bare ground", -1300], ["a control", -300]]) await test(`a touch on ${where} stops a coasting pan (${render})`, async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 400, height: 400, isMobile: true, hasTouch: true });
  await page.goto(`http://127.0.0.1:${httpServer.address().port}/test/probe/pan-control.declare?render=${render}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__declare?.find?.("app")?.pz != null, { timeout: 60000 });
  await wait(300);
  const cdp = await page.createCDPSession();
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const at = () => page.evaluate(() => { const z = window.__declare.find("app").pz; return { y: z.panY, moving: z.moving }; });
  await page.evaluate((y) => { const z = window.__declare.find("app").pz; z.panX = -300; z.panY = y; }, from);
  await wait(100);
  await touch("touchStart", 200, 300);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", 200, 300 - i * 14); await wait(16); }
  await touch("touchEnd");
  const coasting = await at();
  await wait(60);
  const later = await at();
  assert.ok(later.moving && later.y < coasting.y, `it coasts: ${JSON.stringify([coasting, later])}`);
  await touch("touchStart", 200, 200);
  await wait(60);
  const held = await at();
  await wait(250);
  assert.deepEqual(await at(), { y: held.y, moving: false }, "still, under the finger");
  await touch("touchEnd");
  await wait(150);
  assert.equal((await at()).y, held.y, "and after it lifts");
  await page.close();
});

await browser.close(); httpServer.close();
summarize("panzoom");
