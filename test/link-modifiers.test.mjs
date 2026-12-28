// test/link-modifiers.test.mjs — a linked view on the DOM renderer is a real link
// (dom-backend.ts setLink): a modified click is the browser's, and the page stays
// where it is (issue #42: ⌘-click opened the new tab AND moved this page, because
// the view followed every click, view.ts). A plain click is still the runtime's.
//
// The new-tab key is the platform's: ⌘ on macOS, Ctrl elsewhere.

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = createDeclareServer({
  mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }],
  mode: "distro",
});
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${httpServer.address().port}`;
const NEW_TAB = process.platform === "darwin" ? "Meta" : "Control";
const browser = await launchChrome({ headless: true });

async function open() {
  const page = await browser.newPage();
  await page.setViewport({ width: 400, height: 300 });
  await page.goto(`${B}/test/probe/link-modifiers.declare`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.querySelectorAll("a").length === 2, { timeout: 20000 });
  return page;
}
/** Click the middle of a linked view's box with `keys` held; the tabs opened and whether this page moved. */
async function click(page, y, keys = []) {
  const before = (await browser.pages()).length, url = page.url();
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.click(140, y);
  for (const k of keys.reverse()) await page.keyboard.up(k);
  await new Promise((r) => setTimeout(r, 800));
  const pages = await browser.pages();
  return { opened: pages.length - before, moved: page.url() !== url, url: page.url(), newest: pages.at(-1).url() };
}

await test(`${NEW_TAB}-click on a link out of the app opens a tab, and this page stays`, async () => {
  const page = await open();
  try {
    const r = await click(page, 60, [NEW_TAB]);
    assert.equal(r.opened, 1, "the browser opened the link");
    assert.equal(r.moved, false, `this page stayed (it went to ${r.url})`);
  } finally { await page.close(); }
});

await test("Shift-click on a link out of the app opens it, and this page stays", async () => {
  const page = await open();
  try {
    const r = await click(page, 60, ["Shift"]);
    assert.equal(r.opened, 1, "the browser opened the link");
    assert.equal(r.moved, false, `this page stayed (it went to ${r.url})`);
  } finally { await page.close(); }
});

await test(`${NEW_TAB}-click on a link within the app opens the app at that place, and this one stays`, async () => {
  const page = await open();
  try {
    const r = await click(page, 140, [NEW_TAB]);
    assert.equal(r.opened, 1, "the browser opened the link");
    assert.match(r.newest, /link-modifiers\.declare#@there$/, "at the link's place in this program");
    assert.equal(r.moved, false, "this page stayed");
    assert.equal(await page.evaluate(() => globalThis.__declare.find("app").location.address), "", "and its location did not change");
  } finally { await page.close(); }
});

await test("a plain click is still the runtime's: the app follows, no tab opens", async () => {
  const page = await open();
  try {
    const r = await click(page, 140);
    assert.equal(r.opened, 0, "no tab");
    assert.equal(await page.evaluate(() => globalThis.__declare.find("app").location.address), "@there", "the app went to the anchor");
  } finally { await page.close(); }
});

await browser.close();
httpServer.close();
summarize("link-modifiers");
