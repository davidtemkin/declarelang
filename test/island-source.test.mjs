// A DOMIsland's `source`, in a real browser, on BOTH backends (test/probe/island-source.declare):
// the module it names is mounted into the island's box with the island's handle, and the
// boundary crosses both ways; a changed source takes the old content down and shows the new;
// a page source is shown in a frame; an empty source leaves the box empty.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function findChrome() {
  for (const c of [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean))
    if (existsSync(c)) return c;
  throw new Error("no Chrome found — set PUPPETEER_EXECUTABLE_PATH");
}

const server = createDeclareServer({
  mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }],
  mode: "distro",
});
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${httpServer.address().port}`;

const browser = await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox"] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the island's element: the box on the DOM, the overlay over the sealed surface on canvas
const BOX = `document.querySelector('[data-declare-slot="source"]')`;

for (const render of ["dom", "canvas"]) {
  const page = await browser.newPage();
  await page.setViewport({ width: 600, height: 400 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(`${B}/test/probe/island-source.declare?render=${render}`, { waitUntil: "networkidle0", timeout: 60000 });
  await page.waitForFunction(`${BOX}?.querySelector(".tenant") != null`, { timeout: 30000 });
  await sleep(200);

  await test(`${render}: the source's module is mounted into the box, with the island's handle`, async () => {
    const s = await page.evaluate(`({ text: ${BOX}.querySelector(".tenant").textContent, count: window.__app.island.exposed("count", 0), log: window.__app.log })`);
    assert.equal(s.text, "hue 30", "the module read the value the island provides");
    assert.equal(s.count, 7, "the value the module exposed reached the program");
    assert.equal(s.log, "mounted;", "the module's post reached the island's onPost");
  });

  await test(`${render}: a value the program provides reaches the module`, async () => {
    await page.evaluate(`window.__app.hue = 210`);
    await sleep(150);
    assert.equal(await page.evaluate(`${BOX}.querySelector(".tenant").textContent`), "hue 210");
  });

  await test(`${render}: a page source replaces the module, in a frame`, async () => {
    const box = await page.evaluateHandle(BOX);
    await page.evaluate(`window.__app.src = "island-source-page.html"`);
    await page.waitForFunction(`${BOX}?.querySelector("iframe") != null`, { timeout: 10000 });
    const s = await page.evaluate((b) => ({ gone: b.__tenantGone === true, tenant: b.querySelector(".tenant") !== null,
      frame: b.querySelector("iframe").src }), box);
    assert.ok(s.gone, "the module's own teardown ran");
    assert.ok(!s.tenant, "its content left the box");
    assert.ok(s.frame.endsWith("/test/probe/island-source-page.html"), `resolved against the program's folder: ${s.frame}`);
  });

  await test(`${render}: an empty source leaves the box empty`, async () => {
    await page.evaluate(`window.__app.src = ""`);
    await sleep(300);
    const s = await page.evaluate(`(() => { const b = ${BOX}; return b === null ? 0 : b.children.length; })()`);
    assert.equal(s, 0);
  });

  await test(`${render}: no page errors`, async () => {
    assert.deepEqual(errors, []);
  });
  await page.close();
}

await browser.close();
httpServer.close();
summarize("island-source");
