// test/lazy-image.test.mjs — a lazy Image is asked for when it is on screen or within a screen of it,
// in Chrome: the same by the page's own scroll as in a pane's, a step at a time and after a jump.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { compile } from "../compiler/dist/compile-node.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const TYPES = { ".js": "text/javascript", ".json": "application/json", ".wasm": "application/wasm" };
let asked = new Set();
const server = http.createServer((req, res) => {
  const at = new URL(req.url, "http://x").pathname, pic = /^\/pic(\d+)\.png$/.exec(at);
  if (pic) { asked.add(Number(pic[1])); res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }); return res.end(PNG); }
  if (at === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><body style=margin:0>"); }
  const file = path.join(ROOT, at);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }); res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await launchChrome({ args: ["--no-sandbox"] });

// forty pictures 300 tall, one every 400, in a window 600 tall
const TALL = 300, EVERY = 400, SCREEN = 600, N = 40;
const col = `View [ width = 400, height = ${N * EVERY}, ${Array.from({ length: N }, (_, i) => `Image [ y = ${i * EVERY}, width = 300, height = ${TALL}, lazy = true, source = "${BASE}/pic${i}.png" ]`).join(", ")} ]`;
const within = (y, room) => Array.from({ length: N }, (_, i) => i).filter((i) => i * EVERY + TALL > y - room && i * EVERY < y + SCREEN + room);
const list = (s) => [...s].sort((a, b) => a - b);

for (const [where, src] of [["the page's scroll", `App [ width = 400, ${col} ]`], ["a pane's scroll", `App [ width = 400, height = ${SCREEN}, pane: View [ width = 400, height = ${SCREEN}, scrolls = y, ${col} ] ]`]]) {
  const c = await compile(src);
  assert.deepEqual(c.errors, []);
  for (const [how, stops] of [["a step at a time", [0, 400, 800, 2000]], ["after a jump, and back", [0, 8000, 4000]]]) {
    await test(`${where}, ${how}: what is on screen or within a screen of it is asked for, and nothing else`, async () => {
      asked = new Set();
      const page = await browser.newPage();
      await page.setViewport({ width: 400, height: SCREEN });
      await page.goto(BASE + "/");
      await page.evaluate(async (base, json) => {
        const rt = await import(base + "/runtime/dist/index.js");
        await rt.kernelReady?.();
        const host = document.createElement("div");
        document.body.append(host);
        window.__app = rt.renderProgram(JSON.parse(json), host, new rt.DomBackend());
      }, BASE, JSON.stringify(c.program));
      const want = new Set();
      for (const y of stops) {
        await page.evaluate((y) => { if (window.__app.pane) window.__app.pane.scrollTo(y); else window.scrollTo(0, y); }, y);
        for (const i of within(y, SCREEN)) want.add(i);
        for (let t = 0; t < 40 && list(asked).join() !== list(want).join(); t++) await new Promise((r) => setTimeout(r, 50));
        assert.deepEqual(list(asked), list(want), `at ${y}`);
      }
      await page.close();
    });
  }
}

await browser.close();
server.close();
summarize("lazy-image");
