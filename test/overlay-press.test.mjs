// overlay-press — a press anywhere inside an open Popover's or Menu's panel stops there: on an empty
// part, at its edge, in its rounded corner. It reached a button beneath. In Chrome, by real clicks,
// on the DOM and the canvas (test/probe/overlay-press.declare). And what raise() puts in front is
// painted in front of a view that ignores the scroll (test/probe/raise-pinned.declare).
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

for (const render of ["dom", "canvas"]) await test(`a press inside an open Popover or Menu reaches nothing beneath it, and leaves it open (${render})`, async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 600, height: 500 });
  await page.goto(`http://127.0.0.1:${httpServer.address().port}/test/probe/overlay-press.declare?render=${render}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__declare?.find?.("app") != null, { timeout: 60000 });
  assert.equal(await page.evaluate(() => document.querySelector("canvas") !== null), render === "canvas", "the renderer asked for");
  const still = (k, open) => page.waitForFunction((k, open) => { const v = window.__declare.find("app")[k]; return v.visible === open && !v.exiting && (!open || k === "menu" || v.openT === 1); }, { timeout: 10000 }, k, open);
  for (const k of ["pop", "menu"]) for (const at of ["middle", "edge", "corner"]) {
    await page.evaluate((k) => { const a = window.__declare.find("app"); a.n = 0; a[k].openFor(a.b); }, k);
    await still(k, true);
    const [x, y] = await page.evaluate((k, at) => { const v = window.__declare.find("app")[k];
      return at === "middle" ? [v.x + v.width / 2, v.y + v.height / 2] : at === "edge" ? [v.x + 4, v.y + v.height / 2] : [v.x + v.width - 5, v.y + v.height - 5]; }, k, at);
    await page.mouse.click(x, y);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.deepEqual(await page.evaluate((k) => { const a = window.__declare.find("app"); return [a.n, a[k].visible]; }, k), [0, true], `${k}, ${at}`);
    await page.evaluate((k) => window.__declare.find("app")[k].close(), k);
    await still(k, false);
  }
  // …and a press beside them still reaches it
  await page.mouse.click(30, 480);
  await page.waitForFunction(() => window.__declare.find("app").n === 1, { timeout: 5000 });
  await page.close();
});

for (const render of ["dom", "canvas"]) await test(`raise() paints a scrolling view over one that ignores the scroll, on the page and in a pane (${render})`, async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 600, height: 500 });
  await page.goto(`http://127.0.0.1:${httpServer.address().port}/test/probe/raise-pinned.declare?render=${render}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__declare?.find?.("app") != null, { timeout: 60000 });
  // (the whole window, and a point in it: a clip would count from the top of the document)
  const colorAt = async (x) => page.evaluate(async (png, x) => {
    const i = new Image(); i.src = "data:image/png;base64," + png; await i.decode();
    const c = document.createElement("canvas").getContext("2d"); c.drawImage(i, -x, -20); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).join();
  }, await page.screenshot({ captureBeyondViewport: false, encoding: "base64" }), x);
  const front = async (does) => {
    await page.evaluate((js) => new Function("a", js)(window.__declare.find("app")), does);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return [await colorAt(20), await colorAt(320)];
  };
  const bar = "255,0,0", under = "0,0,255";
  assert.deepEqual(await front(""), [bar, bar], "declared, the bar is in front");
  assert.deepEqual(await front("a.under.raise(); a.pane.under.raise()"), [under, under], "raised over it");
  assert.deepEqual(await front("a.scrollTo(100); a.pane.scrollTo(100); a.under.y = 100; a.pane.under.y = 100"), [under, under], "and scrolled");
  assert.deepEqual(await front("a.under.raise(a.bar); a.pane.under.raise(a.pane.bar)"), [bar, bar], "raised to just beneath it");
  await page.close();
});

for (const render of ["dom", "canvas"]) await test(`a focus ring first shown in a pane is drawn once, there, under what ignores the pane's scroll; and whole around that on the page (${render})`, async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 560, height: 110 });
  await page.goto(`http://127.0.0.1:${httpServer.address().port}/test/probe/ring-in-pane.declare?render=${render}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__declare?.find?.("app") != null, { timeout: 60000 });
  // the ring's own blue, counted in each half of the window and on the pinned button in the pane
  const blue = async () => page.evaluate(async (png) => {
    const i = new Image(); i.src = "data:image/png;base64," + png; await i.decode();
    const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0);
    const p = window.__declare.find("app").pane.p, count = (x, y, w, h) => { const d = g.getImageData(x, y, w, h).data; let n = 0; for (let k = 0; k < d.length; k += 4) if (d[k] < 110 && d[k + 2] > 200) n++; return n; };
    return { page: count(0, 0, 250, 110), pane: count(300, 0, 240, 110), onPinned: count(302 + p.x, p.y + 2, p.width - 4, p.height - 4) };
  }, await page.screenshot({ captureBeyondViewport: false, encoding: "base64" }));
  const back = async (label) => {
    await page.keyboard.down("Shift"); await page.keyboard.press("Tab"); await page.keyboard.up("Shift");
    await page.waitForFunction((l) => window.__declare.find("app").focusedView?.label === l, { timeout: 5000 }, label);
    await new Promise((r) => setTimeout(r, 500));                 // the ring glides to its place
  };
  await back("Scrolls under");
  await page.evaluate(() => window.__declare.find("app").pane.scrollTo(20));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const first = await blue();
  assert.ok(first.pane > 200, `in the pane: ${JSON.stringify(first)}`);
  assert.deepEqual([first.page, first.onPinned], [0, 0], "nowhere on the page, and not over the pinned button");
  await back("In a pane"); await back("On the page");
  const home = await blue();
  assert.ok(home.page > 450 && home.pane === 0, `whole, around the button on the page: ${JSON.stringify(home)}`);
  await page.close();
});

await test("a modal that is leaving holds nothing: the page beneath takes a press at once", async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 600, height: 400 });
  await page.goto(`http://127.0.0.1:${httpServer.address().port}/test/probe/leaving-modal.declare`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__declare?.find?.("app") != null, { timeout: 60000 });
  const does = (js) => page.evaluate((js) => new Function("a", js)(window.__declare.find("app")), js);
  const inert = (n) => page.waitForFunction((n) => (document.querySelectorAll("[inert]").length > 0) === n, { timeout: 5000 }, n);
  for (const [which, open, close] of [["page", "a.pg = true", "a.pg = false"], ["dlg", "a.dlg.notice('Hi', 'words')", "a.dlg.close()"], ["sh", "a.sh.open()", "a.sh.close()"]]) {
    await does(open); await inert(true);
    await page.waitForFunction((w) => !(window.__declare.find("app")[w].t < 1) && !(window.__declare.find("app")[w].openT < 0.99), { timeout: 5000 }, which);
    await does(`a.log = ""; ${close}`);
    const [left] = await Promise.all([page.evaluate((w) => window.__declare.find("app")[w].exiting, which), inert(false)]);
    await page.mouse.click(50, 35, { delay: 20 });
    assert.equal(left, true, `${which} is still leaving`);
    assert.equal(await does("return a.log"), "u", `${which} leaving: the button beneath is pressed`);
    await page.waitForFunction((w) => !window.__declare.find("app")[w].exiting, { timeout: 5000 }, which);
  }
  await page.close();
});

await test("an overlay taken away by exists holds nothing as it leaves: a press beneath it lands at once", async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 600, height: 400 });
  await page.goto(`http://127.0.0.1:${httpServer.address().port}/test/probe/leaving-modal.declare`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__declare?.find?.("app") != null, { timeout: 60000 });
  const does = (js) => page.evaluate((js) => new Function("a", js)(window.__declare.find("app")), js);
  for (const [flag, view] of [["exSh", "sh2"], ["exDlg", "dlg2"], ["exMenu", "menu2"]]) {
    await does(`a.${flag} = true`);
    await page.waitForFunction((v) => window.__declare.find("app")[v]?.openT > 0.99, { timeout: 5000 }, view);
    await does('a.log = ""');
    await page.mouse.click(50, 35, { delay: 20 });
    assert.equal(await does("return a.log"), "", `${view} open: the press is held back`);
    // (that press closed what closes on one: taken away, and opened afresh)
    await does(`window.__left = a.${view}; a.${flag} = false`);
    await page.waitForFunction(() => window.__left == null || window.__left.exiting !== true, { timeout: 5000 });
    await does(`a.${flag} = true`);
    await page.waitForFunction((v) => window.__declare.find("app")[v]?.openT > 0.99, { timeout: 5000 }, view);
    // (the App's name for it is empty at once; the view goes on, leaving)
    await does(`a.log = ""; window.__left = a.${view}; a.${flag} = false`);
    const left = await page.evaluate(() => window.__left.exiting);
    await page.mouse.click(50, 35, { delay: 20 });
    // (a menu goes at once at this width: it moves on a phone)
    if (view !== "menu2") assert.equal(left, true, `${view} is still leaving`);
    assert.equal(await does("return a.log"), "u", `${view} leaving: the button beneath is pressed`);
    await page.waitForFunction(() => window.__left.exiting !== true, { timeout: 5000 });
  }
  await page.close();
});

await browser.close(); httpServer.close();
summarize("overlay-press");
