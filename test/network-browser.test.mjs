// test/network-browser.test.mjs — the network-touching LANGUAGE surfaces at
// the real-transport tier. The model tier (unit.test.mjs) proves DataSource
// semantics over a stubbed fetch — lifecycle burst, POST/PUT body encoding,
// auto-fetch, onLoad, failure, stale discard; this suite proves what stubs
// cannot: a real fetch from a running app in a real browser. One fixture app
// (test/fixtures/net-live.declare) exercises a DataSource GET of a served
// asset (auto + relative url resolution), a DataSource POST with an object
// body against a TEST-OWNED /__echo route (the streams-browser arrangement:
// the shipped server carries no fixture code), and an Image loading a served
// bitmap. Every assertion reads app state off the screen.
//
// A second page holds a clip that is re-pointed and then discarded: neither
// the old element nor the last may go on playing.
//
// Not covered here (noted, not forgotten): declared font Faces with url()
// sources (loadFonts → FontFace) and AppIsland's program fetch — both ride
// the same platform loaders and deserve cases if they ever regress.
//
// Same puppeteer-core + findChrome setup as perceptual.test.mjs.

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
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

// /__echo — the POST target the fixture's `sent` source hits: reflects the
// method and the JSON body's `q` back, so the app can display the roundtrip.
const httpServer = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/__echo") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let q = null;
      try { q = JSON.parse(body).q ?? null; } catch { /* not JSON — q stays null */ }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ method: req.method, q, contentType: req.headers["content-type"] ?? "" }));
    });
    return;
  }
  server.handler(req, res);
}).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${httpServer.address().port}`;

const browser = await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));
page.on("requestfailed", (r) => { if (!r.url().endsWith("favicon.ico")) errs.push("REQFAIL " + r.url().slice(-60)); });

try {
  await page.goto(`${B}/test/fixtures/net-live.declare`, { waitUntil: "networkidle2", timeout: 60000 });

  await test("a DataSource GET lands over real HTTP (auto + relative url beside the program)", async () => {
    await page.waitForFunction(() => document.body.innerText.includes("get:hello-get"), { timeout: 15000 });
    assert.ok(await page.evaluate(() => document.body.innerText.includes("get:hello-get")));
  });

  await test("a DataSource POST sends its object body as JSON and reads the reply", async () => {
    await page.waitForFunction(() => document.body.innerText.includes("post:POST:ping"), { timeout: 15000 });
    assert.ok(await page.evaluate(() => document.body.innerText.includes("post:POST:ping")),
      "the echo proves method, JSON encoding, and the reply landing in .value");
  });

  await test("an Image loads a served bitmap and reports .loaded", async () => {
    await page.waitForFunction(() => document.body.innerText.includes("img:loaded"), { timeout: 15000 });
    assert.ok(await page.evaluate(() => document.body.innerText.includes("img:loaded")));
  });

  await test("a loaded Image reports its natural dimensions (assessment 1.1)", async () => {
    // dot.png is a served 1×1 — the naturals populate from the real decode
    await page.waitForFunction(() => document.body.innerText.includes("nat:1x1"), { timeout: 15000 });
    assert.ok(await page.evaluate(() => document.body.innerText.includes("nat:1x1")));
  });

  await test("an undecodable Image source reports .failed (the broken-avatar fact)", async () => {
    await page.waitForFunction(() => document.body.innerText.includes("imgfail:yes"), { timeout: 15000 });
    assert.ok(await page.evaluate(() => document.body.innerText.includes("imgfail:yes")));
  });

  await test("no page errors or failed requests through the run", () => {
    assert.deepEqual(errs, []);
  });

  await test("an Image whose source reads its own failed is said and held on the other picture, not reloaded without end", async () => {
    const p = await browser.newPage();
    const asked = {}, said = [];
    p.on("request", (r) => { const f = r.url().split("/").pop(); asked[f] = (asked[f] ?? 0) + 1; });
    p.on("console", (m) => { if (m.type() === "error") said.push(m.text()); });
    await p.goto(`${B}/test/fixtures/image-fallback.declare`, { waitUntil: "load", timeout: 60000 });
    await p.waitForFunction(() => { const a = window.__declare?.find?.("app.a"); return a != null && a.loaded && a.failed; }, { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 500));
    const a = await p.evaluate(() => { const n = window.__declare.find("app.a"); return { source: n.source, failed: n.failed, loaded: n.loaded }; });
    assert.deepEqual(a, { source: "dot.png", failed: true, loaded: true }, "the fallback holds");
    assert.ok((asked["net-live.json"] ?? 0) < 10, `the failing address asked for ${asked["net-live.json"]} times`);
    assert.ok(said.some((t) => t.includes("app.a: its source keeps turning back")), `said: ${said.join(" | ")}`);

    // a plain source re-pointed from a failing address: failed clears once the new picture loads
    await p.waitForFunction(() => window.__declare.find("app.pic").failed, { timeout: 15000 });
    await p.evaluate(() => { window.__declare.find("app").u = "dot.png"; });
    await p.waitForFunction(() => { const n = window.__declare.find("app.pic"); return n.loaded && !n.failed; }, { timeout: 15000 });
    await p.close();
  });

  for (const [fixture, view, tag] of [
    ["seg_Video_0", "app.reel", "video"],
    ["Audio", "app.blip", "audio"],
  ]) {
    await test(`${tag} reports readiness for the current source`, async () => {
      const media = await browser.newPage();
      try {
        await media.evaluateOnNewDocument((tag) => {
          const create = document.createElement.bind(document);
          document.createElement = (...args) => {
            const el = create(...args);
            if (args[0] === tag) window.__mediaElement = el;
            return el;
          };
        }, tag);
        await media.goto(`${B}/apps/docs/demos/${fixture}.declare`, { waitUntil: "load" });
        const waitLoaded = () => media.waitForFunction((view) => window.__declare?.find(view)?.loaded,
          { timeout: 15000 }, view);
        await waitLoaded();
        const duration = await media.evaluate((view) => window.__declare.find(view).duration, view);
        assert.ok(duration > 0);

        await media.setRequestInterception(true);
        let hold = true;
        media.on("request", (req) => {
          if (hold && req.url().endsWith("?replacement")) hold = false;
          else void req.continue();
        });
        const requested = media.waitForRequest((req) => req.url().endsWith("?replacement"));
        await media.evaluate((view) => {
          const player = window.__declare.find(view);
          window.__previousElement = window.__mediaElement;
          player.source += "?replacement";
        }, view);
        const replacement = await requested;
        const loaded = () => media.evaluate((view) => window.__declare.find(view).loaded, view);
        assert.equal(await loaded(), false, "replacement is waiting for metadata");
        await media.evaluate(() => window.__previousElement.dispatchEvent(new Event("loadedmetadata")));
        assert.equal(await loaded(), false, "late metadata from the old element is ignored");
        await replacement.continue();
        await waitLoaded();
        assert.equal(await media.evaluate((view) => window.__declare.find(view).duration, view), duration);
        await media.evaluate((view) => { window.__declare.find(view).source = ""; }, view);
        assert.equal(await loaded(), false, "clearing the source clears readiness");
        await media.evaluate(() => window.__mediaElement.dispatchEvent(new Event("loadedmetadata")));
        assert.equal(await loaded(), false, "the cleared source stays unready");
      } finally {
        await media.close();
      }
    });
  }

  await test("a re-pointed clip stops the old one; a discarded clip stops altogether", async () => {
    const media = await browser.newPage();
    await media.evaluateOnNewDocument(() => {
      const made = window.__audio = [];
      const create = document.createElement.bind(document);
      document.createElement = (tag, o) => { const e = create(tag, o); if (tag === "audio") made.push(e); return e; };
    });
    await media.goto(`${B}/test/fixtures/media-release.declare`, { waitUntil: "networkidle2", timeout: 60000 });
    const sounding = () => media.evaluate(() => window.__audio.filter((e) => !e.paused).map((e) => e.src.split("?")[1]));
    await media.waitForFunction(() => window.__declare.find("app").box.song.playing && window.__audio.some((e) => !e.paused), { timeout: 15000 });
    await media.evaluate(() => { window.__declare.find("app").src = "../../apps/docs/resources/blip.wav?b"; });
    await media.waitForFunction(() => window.__audio.some((e) => !e.paused && e.src.endsWith("?b")), { timeout: 15000 });
    assert.deepEqual(await sounding(), ["b"], "only the new source plays");
    await media.evaluate(() => { window.__declare.find("app").on = false; });
    assert.deepEqual(await sounding(), [], "nothing plays once the panel is gone");
    await media.close();
  });
} finally {
  await browser.close();
  httpServer.close();
}

summarize("network (browser transport)");
