// Precompiled bodies (declarec, 2026-09-19): a production build ships every
// `{ }` body, method body and script block as a FUNCTION in the bundle, not as
// text the runtime compiles at startup (runtime/src/expr.ts, "PRECOMPILED
// BODIES"). This pins today's behaviour, in a real browser:
//
//   1. it RUNS the same — `super` through three levels (methods that reach
//      their base keep "$base" in their token: instantiate looks for it);
//   2. it compiles NO text at runtime — `eval` and `Function` are replaced
//      before the page loads with traps that record any call.
//
// A text build trips the same trap, so the check is real. If the compiler ever
// needs to emit code that compiles text at runtime, change this test on purpose.
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { test, summarize } from "./harness.mjs";
import { buildProduction } from "../tools/declarec.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const chrome = [process.env.PUPPETEER_EXECUTABLE_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find(existsSync);
const browser = await launchChrome({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });

// super through three levels, fired at boot: the log is "cab" only if every
// `super.onInit()` reached its base
const SOURCE = `
script {
    function mark(): string { return Color.withAlpha(0x112233, 1) == 0x112233 ? "log:" : "lost:" }
    }
class A extends View [ log: string = "",
    onInit() { log = log + "a" } ]
class B extends A [
    onInit() { super.onInit(); log = log + "b" } ]
class C extends B [
    onInit() { log = log + "c"; super.onInit() } ]
App [ width = 200, height = 60,
    c: C [ ],
    shown: Text [ text = { mark() + app.c.log } ] ]`;

/** Build for production, serve it, boot it with eval and Function trapped. */
async function boot(precompile, source = SOURCE) {
  const out = await buildProduction(source, { name: "precompiled", precompile });
  assert.ok(out.ok, "build: " + (out.errors ?? []).map((e) => e.message).join("; "));
  const files = new Map(out.files.map((f) => ["/" + f.name, Buffer.from(f.contents)]));
  const srv = http.createServer((req, res) => {
    const p = req.url.split("?")[0] === "/" ? "/index.html" : req.url.split("?")[0];
    const body = files.get(p);
    if (!body) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": p.endsWith(".html") ? "text/html" : "application/javascript" });
    res.end(body);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const pg = await browser.newPage();
  const errors = [];
  pg.on("pageerror", (e) => errors.push(String(e)));
  await pg.evaluateOnNewDocument(() => {
    globalThis.__textCompiles = [];
    const trap = (what) => function (...args) {
      globalThis.__textCompiles.push(what + ": " + String(args[args.length - 1] ?? "").slice(0, 60));
      throw new EvalError(what + " is trapped in this test");
    };
    globalThis.eval = trap("eval");
    const F = trap("Function");
    F.prototype = Function.prototype;
    globalThis.Function = F;
    Object.defineProperty(Function.prototype, "constructor", { value: F });
  });
  await pg.goto(`http://127.0.0.1:${srv.address().port}/`, { waitUntil: "load" });
  // polled from here: puppeteer's waitForFunction builds its predicate with Function in the page
  for (let i = 0; i < 100; i++) {
    const done = await pg.evaluate(() => (document.getElementById("host")?.innerText ?? "").includes("log:") || globalThis.__textCompiles.length > 0);
    if (done) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const seen = await pg.evaluate(() => ({ compiles: globalThis.__textCompiles, text: document.getElementById("host")?.innerText ?? "" }));
  await pg.close(); srv.close();
  return { ...seen, errors, asText: out.bodiesAsText };
}

const pre = await boot(true);
await test("a precompiled build runs the same: super reaches its base", () => {
  assert.deepEqual(pre.errors, [], "page errors: " + pre.errors.join(" | "));
  assert.match(pre.text, /log:cab/, "rendered: " + JSON.stringify(pre.text));
});
await test("a precompiled build compiles no text at runtime", () => {
  assert.deepEqual(pre.compiles, [], "compiled from text: " + pre.compiles.join(" | "));
});

// A parameter may have the name of something in the script, or of one of the helpers every body can
// name: it is the parameter inside its method, and the method is compiled ahead as any other.
await test("a parameter with a script's name, or a helper's, is compiled ahead and means the parameter", async () => {
  const r = await boot(true, `
script {
    const label = "script"
    function pad(n: number): string { return "0" + n }
    }
App [ width = 400, height = 100,
    say(label: string) -> string { return label },
    size(pad: number, Color: number) -> number { return pad + Color },
    Text [ text = { "log:" + app.say("mine") + app.size(1, 2) + label + pad(7) } ],
    TextInput [ y = 40, width = 200, accessibilityLabel = "Name" ] ]`);
  assert.deepEqual([r.errors, r.compiles, r.asText], [[], [], []]);
  assert.match(r.text, /log:mine3script07/, "rendered: " + JSON.stringify(r.text));
});

const txt = await boot(false);
await test("a text build trips the same trap (the check is real)", () => {
  assert.ok(txt.compiles.length > 0, "a text build compiled nothing from text — the trap is not being applied");
});

// A size that chooses between its own content and its parent's (`width = { end ? this.contentWidth :
// parent.width }`, as Dialog's button row has): the build replaces the source with a function, so it
// says what the runtime would have asked the source (engine/size-source.ts). Taken as always the
// parent's, the row was left out of its parent's content, and the buttons landed past the dialog.
await test("a precompiled build sizes a branching size as the text build does (dialog buttons inside the dialog)", async () => {
  const out = await buildProduction(`App [ width = 700, height = 500, d: Dialog [ ],
    onReady() { app.d.ask("Save changes?", "Lost.", (id) => { }) } ]`, { name: "sized", precompile: true });
  assert.ok(out.ok, "build: " + (out.errors ?? []).map((e) => e.message).join("; "));
  const files = new Map(out.files.map((f) => ["/" + f.name, Buffer.from(f.contents)]));
  const srv = http.createServer((req, res) => {
    const p = req.url.split("?")[0] === "/" ? "/index.html" : req.url.split("?")[0];
    const body = files.get(p);
    if (!body) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": p.endsWith(".html") ? "text/html" : "application/javascript" });
    res.end(body);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const pg = await browser.newPage();
  await pg.setViewport({ width: 700, height: 500 });
  await pg.goto(`http://127.0.0.1:${srv.address().port}/`, { waitUntil: "load" });
  let seen = null;
  for (let i = 0; i < 60 && (seen === null || seen.buttons.length === 0); i++) {
    await new Promise((r) => setTimeout(r, 50));
    seen = await pg.evaluate(() => {
      const d = document.querySelector('[role="dialog"], [role="alertdialog"]')?.getBoundingClientRect();
      const buttons = [...document.querySelectorAll('[role="button"], button')].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0);
      return d ? { dialog: [d.left, d.right], buttons: buttons.map((r) => [r.left, r.right]) } : null;
    });
  }
  await pg.close(); srv.close();
  assert.ok(seen !== null && seen.buttons.length > 0, "the dialog and its buttons: " + JSON.stringify(seen));
  for (const [l, r] of seen.buttons) assert.ok(l >= seen.dialog[0] && r <= seen.dialog[1], "a button past the dialog: " + JSON.stringify(seen));
});

// THE PAGE'S HEAD START: the bundle asks to be compiled as it arrives, and the page asks for the web
// fonts its first look is set in — those and no others, once each.
await test("a built page asks early for the fonts its first look uses, and fetches each once", async () => {
  const font = readFileSync(new URL("../assets/fonts/roboto/roboto-400.woff2", import.meta.url));
  const out = await buildProduction(`App [ width = 300, height = 200, more: boolean = false,
    first: Font [ FontFace [ source = "fonts/first.woff2" ] ],
    later: Font [ FontFace [ source = "fonts/later.woff2" ] ],
    spare: Font [ FontFace [ source = "fonts/spare.woff2" ] ],
    c: Text [ y = 80, fontFamily = { ["Helvetica Neue", "Arial", app.spare] }, text = "In a system font where there is one" ],
    a: Text [ fontFamily = { [app.first, "serif"] }, text = "Shown" ],
    b: Text [ y = 40, exists = { app.more }, fontFamily = { [app.later, "serif"] }, text = "Not yet" ] ]`, { name: "fonts" });
  assert.ok(out.ok, "build: " + (out.errors ?? []).map((e) => e.message).join("; "));
  const html = String(out.files.find((f) => f.name === "index.html").contents);
  assert.deepEqual([...html.matchAll(/<link rel="preload"[^>]*href="([^"]+)"/g)].map((m) => m[1]), ["fonts/first.woff2"]);
  assert.match(String(out.files.find((f) => f.name.startsWith("app.")).contents), /^\/\/# allFunctionsCalledOnLoad\n/);
  const asked = [];
  const srv = http.createServer((req, res) => {
    const p = req.url === "/" ? "/index.html" : req.url;
    if (p.startsWith("/fonts/")) { asked.push(p); res.writeHead(200, { "content-type": "font/woff2", "cache-control": "no-cache" }); res.end(font); return; }
    const f = out.files.find((x) => "/" + x.name === p);
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": p.endsWith(".html") ? "text/html" : "application/javascript" }); res.end(f.contents);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const pg = await browser.newPage();
  await pg.goto(`http://127.0.0.1:${srv.address().port}/`, { waitUntil: "networkidle0" });
  const loaded = await pg.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").length);
  await pg.close(); srv.close();
  assert.deepEqual(asked.filter((p) => p !== "/fonts/spare.woff2"), ["/fonts/first.woff2"], "one request: the program's own is served by the page's");
  assert.ok(loaded >= 1);
});

await browser.close();
summarize("precompiled");
