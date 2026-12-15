// A program served from ANOTHER origin finds its own includes (browser/compiler-client.js
// originDirFor). Booted from source through the distro, such a program used to get
// originDir "" and the include walk started at the distro root: `cannot find include
// "shell.declare" [DECLARE5002]`. Now it gets its own absolute directory URL, which
// compile-browser's fetchHost resolves beside the program while the library still
// resolves against the distro. Runs the UNBUNDLED client in a real page on the distro
// server, with the program and its include on a second server (a different port).
//   - cross-origin: main + include on origin C, compiled from a page on origin B: clean;
//   - control: a distro-relative program with an include beside it: still clean;
//   - a cross-origin program that includes a missing file still reports DECLARE5002.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome, findChrome } from "../tools/internal/chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAIN = 'include [ "shell.declare" ]\nApp [ width = 100, height = 100, Part [ ] ]\n';
const PART = "class Part extends View [ width = 40 ]\n";

// origin C: a program and its include, nothing else, with CORS so a page on B may read them
const other = tempDir("include-origin-");
mkdirSync(path.join(other, "app"), { recursive: true });
writeFileSync(path.join(other, "app", "main.declare"), MAIN);
writeFileSync(path.join(other, "app", "shell.declare"), PART);
writeFileSync(path.join(other, "app", "broken.declare"), 'include [ "nope.declare" ]\nApp [ width = 100, height = 100 ]\n');
const { readFileSync, existsSync } = await import("node:fs");
const C = http.createServer((req, res) => {
  const f = path.join(other, decodeURIComponent(new URL(req.url, "http://x").pathname));
  res.setHeader("access-control-allow-origin", "*");
  if (!f.startsWith(other) || !existsSync(f) || f === other) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(readFileSync(f));
});
await new Promise((r) => C.listen(0, "127.0.0.1", r));
const CU = `http://127.0.0.1:${C.address().port}`;

// origin B: the distro, plus a distro-relative program with its include (the control, served from memory)
const dist = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const B = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (p === "/blank.html") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>x</title>"); }
  if (p.startsWith("/test/include-origin/")) {
    res.setHeader("access-control-allow-origin", "*");
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end(p.endsWith("main.declare") ? MAIN : PART);
  }
  dist.handler(req, res);
});
await new Promise((r) => B.listen(0, "127.0.0.1", r));
const BU = `http://127.0.0.1:${B.address().port}`;

const browser = await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto(`${BU}/blank.html`, { waitUntil: "load", timeout: 60000 });

const compile = (mainId) => page.evaluate(async (mainId) => {
  const { loadCompiler, ensureLibrary } = await import("/browser/compiler-client.js");
  const client = await ensureLibrary(await loadCompiler());
  const source = await fetch(mainId).then((r) => r.text());
  const out = await client.compileProgram(source, { mainId });
  return { ok: out.program != null, report: out.report, ids: (out.closure?.entries ?? []).map((e) => e.id) };
}, mainId);

await test("a program on another origin finds its include beside it", async () => {
  const r = await compile(`${CU}/app/main.declare`);
  assert.ok(r.ok, r.report);
  assert.doesNotMatch(r.report ?? "", /DECLARE5002/);
});

await test("control: a distro-relative program still finds its include", async () => {
  const r = await compile(`${BU}/test/include-origin/main.declare`);
  assert.ok(r.ok, r.report);
});

await test("a missing include on another origin is still reported, with the path named", async () => {
  const r = await compile(`${CU}/app/broken.declare`);
  assert.equal(r.ok, false);
  assert.match(r.report, /DECLARE5002/);
  assert.match(r.report, /nope\.declare/);
});

await browser.close();
C.close();
B.close();
summarize("include-origin-browser");
