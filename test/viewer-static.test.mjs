// test/viewer-static.test.mjs — the Viewer on a plain static host (GitHub Pages, `python3 -m
// http.server`): the service worker's page, browser/boot-source.js, not the dev server's. On a
// phone it is the slowest thing the site has, so what it asks the network for is held here; and
// a file it opens is seen from its top, or at the declaration a link names.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".js": "text/javascript", ".json": "application/json", ".html": "text/html", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".png": "image/png" };
let asked = [], refuse = new Set(), hold = null, letGo = () => {};
const server = http.createServer(async (q, r) => {
  let rel = decodeURIComponent(new URL(q.url, "http://x").pathname).slice(1);
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  asked.push(rel);
  // (a small server drops some of many requests made at once: no answer at all)
  if (refuse.delete(rel)) return void q.socket.destroy();
  if (rel === hold) await new Promise((r) => { const was = letGo; letGo = () => { was(); r(); }; });
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT)) return void r.writeHead(403).end();
  try { const b = await readFile(f); r.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream" }).end(b); } catch { r.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${server.address().port}/`;
const browser = await launchChrome({ headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
const CADENCE = "apps/cadence/cadence.declare", FILES = 17;
const text = () => page.evaluate(() => document.querySelector("[data-declare-app]")?.textContent ?? "");
const until = (f, ...a) => page.waitForFunction(f, { timeout: 30000 }, ...a);
const read = () => until(() => /in all \d+ files/.test(document.querySelector("[data-declare-app]")?.textContent ?? "") && document.querySelectorAll("pre").length > 0);
const follow = (end) => page.evaluate((end) => { const a = [...document.querySelectorAll("a[href]")].find((a) => a.getAttribute("href").endsWith(end)); a.scrollIntoView({ block: "center" }); const y = scrollY; a.click(); return y; }, end);

try {
  // a visitor comes from a page of the site, which installs the worker
  await page.goto(B, { waitUntil: "load" });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => new Promise((r) => { const go = () => (navigator.serviceWorker.controller ? r() : setTimeout(go, 50)); go(); })));

  await test("a program's source opens on a few requests: the one bundle, its files at once, no compiler", async () => {
    asked = [];
    await page.goto(`${B}${CADENCE}?viewer`); await read();
    assert.match(await text(), new RegExp(`in all ${FILES} files`));
    assert.deepEqual(asked.filter((f) => f.startsWith("runtime/dist/")), [], "the runtime comes in the bundle");
    assert.deepEqual(asked.filter((f) => f.includes("compiler.js") || f.includes("compile-worker")), [], "a page opened to be read fetches no compiler");
    assert.ok(asked.length < FILES + 15, `${asked.length} requests`);
  });

  await test("the page says it is loading no longer than it is, and says so again while a file is on its way", async () => {
    assert.equal(await page.evaluate(() => document.getElementById("wait")), null, "gone once the Viewer is up");
    hold = "apps/cadence/brands/kav.declare";
    await follow("brands/kav.declare");
    await until(() => /Loading kav\.declare/.test(document.querySelector("[data-declare-app]").textContent) && scrollY === 0 && document.querySelectorAll("pre").length === 0);
    letGo(); hold = null;
    // (never the two at once: the words over the file)
    assert.equal(await page.evaluate(() => new Promise((r) => { const look = () => {
      const shown = [...document.querySelectorAll("[data-declare-app] *")].some((e) => e.childElementCount === 0 && /^Loading kav/.test(e.textContent) && e.checkVisibility());
      if (document.querySelectorAll("pre").length > 0) r(shown); else requestAnimationFrame(look);
    }; look(); })), false);
    await page.goBack(); await read();
  });

  await test("a request the host drops is asked again: no file goes missing from the count or the links", async () => {
    refuse = new Set(["apps/cadence/brands/fell.declare", "apps/cadence/brands/marine.declare", "apps/cadence/model.declare"]);
    await page.goto("about:blank"); await page.goto(`${B}${CADENCE}?viewer`); await read();
    assert.equal(refuse.size, 0);
    assert.match(await text(), new RegExp(`in all ${FILES} files`));
    assert.ok(await page.evaluate(() => [...document.querySelectorAll("a[href]")].some((a) => a.getAttribute("href").endsWith("fell.declare@FellBrand"))));
  });

  await test("a link to a file opens it at its top, wherever the reader was; Back returns there", async () => {
    const was = await follow("brands/zellij.declare");
    assert.ok(was > 300, `the link is well down the page (${was})`);
    await until(() => location.hash.endsWith("zellij.declare") && /Zellij/.test(document.querySelector("pre")?.textContent ?? ""));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await page.evaluate(() => scrollY), 0);
    await page.goBack(); await read();
    await until((y) => Math.abs(scrollY - y) < 3, was);
  });

  await test("a link to a class opens its file at the class, under the bar", async () => {
    await follow("brands/gx.declare@GxBrand");
    await until(() => location.hash.endsWith("@GxBrand") && /class GxBrand/.test(document.body.textContent) && scrollY > 0);
    await new Promise((r) => setTimeout(r, 400));
    const y = await page.evaluate(() => {
      for (const pre of document.querySelectorAll("pre")) {
        const w = document.createTreeWalker(pre, 4), at = pre.textContent.indexOf("class GxBrand"); let n = 0;
        while (at >= 0 && w.nextNode()) { const t = w.currentNode; if (n + t.length > at) { const r = document.createRange(); r.setStart(t, at - n); r.setEnd(t, at - n + 1); return r.getBoundingClientRect().top; } n += t.length; }
      }
      return null;
    });
    assert.ok(y > 52 && y < 120, `the class is just under the bar (y ${y})`);
  });
} finally { await browser.close(); server.close(); }
summarize("viewer-static");
