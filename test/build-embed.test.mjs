// test/build-embed.test.mjs — a page that boots a program is given the same by the program's
// production build as by its development page: the options of boot(), and the handle it answers with.
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { buildProduction } from "../tools/declarec.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { runDir } from "../tools/internal/scratch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = runDir("build-embed"), AT = "/" + path.relative(ROOT, DIR).split(path.sep).join("/") + "/";
mkdirSync(DIR, { recursive: true });
const SOURCE = `App [ fill = #336699, exposes = ["total"], total: number = 5, heard: string = "", start: string = { app.hostProvided("start", "none") },
  onHostMessage(m: IslandMessage) { app.heard = m.topic + ":" + m.payload },
  go() { app.postToHost("up", 7); app.openURL("next/page.html") },
  child: string = "",
  island: AppIsland [ y = 40, width = 50, height = 50, program = { app.child } ],
  t: Text [ text = { app.start + " " + app.location.address } ] ]`;
writeFileSync(path.join(DIR, "one.declare"), SOURCE);
const out = await buildProduction(SOURCE, { name: "one", originDir: DIR });
assert.ok(out.ok, out.report);
const files = new Map(out.files.map((f) => [AT + "built/" + f.name, f.contents]));
const declare = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const server = http.createServer((q, r) => {
  const p = q.url.split("?")[0];
  if (p === "/host.html") { r.writeHead(200, { "content-type": "text/html" }); return r.end(`<!doctype html><title>Host</title><body style="background: rgb(1, 2, 3)"><div id="box" data-declare-embed style="position:relative;width:300px;height:200px"></div>`); }
  if (files.has(p)) { r.writeHead(200, { "content-type": p.endsWith(".js") ? "application/javascript" : p.endsWith(".html") ? "text/html" : p.endsWith(".wasm") ? "application/wasm" : "application/octet-stream" }); return r.end(files.get(p)); }
  return declare.handler(q, r);
}).on("upgrade", declare.upgrade);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${server.address().port}`, browser = await launchChrome({ headless: true, args: ["--no-sandbox", "--enable-unsafe-webgpu"] });
const MODULE = { page: "/bundles/declare-boot.js", build: AT + "built/" + out.files.find((f) => f.name.startsWith("app.")).name };

console.log("a build in a host page");
const said = {};
for (const kind of ["page", "build"]) {
  await test(`the ${kind}: boot() takes its options and answers with the page's handle`, async () => {
    const ctx = await browser.createBrowserContext(), p = await ctx.newPage(), errors = [];
    p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await p.goto(B + "/host.html");
    const got = await p.evaluate(async (module, main) => {
      const posts = [], went = [], wait = (f) => new Promise((d, no) => { const t = Date.now(); const s = () => (f() ? d() : Date.now() - t > 8000 ? no(new Error("waited: " + f)) : setTimeout(s, 20)); s(); });
      const box = document.getElementById("box"), boot = (await import(module)).default;
      const tenant = await boot({ main, host: box, provides: { start: "given" }, location: "here", onPost: (m) => posts.push(m), onNavigate: (n) => went.push(n) });
      const app = tenant.app;
      tenant.post("down", 3); app.go(); await wait(() => posts.length > 0 && went.length > 0);
      const r = { handle: tenant === box.__declareTenant, text: app.t.text, heard: app.heard, posts, went, exposed: tenant.exposed("total"), hidden: tenant.exposed("heard", "no"), size: [app.width, app.height],
        page: getComputedStyle(document.body).backgroundColor, title: document.title, url: location.hash, inBox: box.childElementCount > 0 };
      tenant.provide("start", "later"); r.later = app.t.text;
      app.child = "absent"; await new Promise((d) => setTimeout(d, 800));
      return r;
    }, MODULE[kind], AT + "one.declare");
    said[kind] = errors.filter((e) => e.includes("absent"));
    assert.deepEqual({ ...got, went: got.went.map((n) => n.to) }, { handle: true, text: "given here", heard: "down:3", posts: [{ topic: "up", payload: 7 }], went: [B + AT + "next/page.html"], exposed: 5, hidden: "no", size: [300, 200],
      page: "rgb(1, 2, 3)", title: "Host", url: "", inBox: true, later: "later here" });
    await ctx.close();
  });
}
await test("an island whose program is not to be had is said, in both", () => {
  assert.ok(said.page.length > 0, "the page said nothing");
  assert.ok(said.build.some((e) => /ship \[ islands/.test(e) || /\[Declare/.test(e)), "the build said nothing: " + JSON.stringify(said.build));
});
await test("a render=gpu build comes up: its program runs in the worker and answers the page", async () => {
  const gpu = await buildProduction(`App [ appName = "Up", fill = #336699, Text [ text = "hello" ] ]`, { name: "up", originDir: DIR, render: "gpu" });
  assert.ok(gpu.ok, gpu.report);
  for (const f of gpu.files) files.set(AT + "gpu/" + f.name, f.contents);
  const p = await browser.newPage(), errors = [];
  p.on("console", (m) => { if (/\[Declare|\[gpu\]/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  await p.goto(B + AT + "gpu/index.html");
  if (await p.evaluate(async () => !("gpu" in navigator) || (await navigator.gpu.requestAdapter()) === null)) return console.log("    (no WebGPU here: not run)");
  await p.waitForFunction(() => document.title === "Up", { timeout: 20000 }).catch(() => { throw new Error("it never came up: " + errors.join("; ")); });
  assert.deepEqual(errors, []);
});
await browser.close(); server.close(); declare.close?.();
summarize("a build in a host page");
