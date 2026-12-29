// test/serve-browser.test.mjs — the embeddable server driven by a REAL browser.
// serve.test.mjs covers routing at the HTTP layer; this proves the whole
// in-browser path still works when the platform is served through the mount
// system: the homepage boots and mounts, a live demo preview runs, and the
// in-browser compiler (the same compiler-client the demos' commit() drives)
// compiles an edit and reports a broken one. Same puppeteer-core + findChrome
// setup as perceptual.test.mjs, so it runs wherever that one does.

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

// distro mode, in-process, on an ephemeral port
const server = createDeclareServer({
  mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }],
  mode: "distro",
});
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${httpServer.address().port}`;

const browser = await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));
// A runtime WARNING is a signal too — a layout reporting a claim it should not
// be making reached a reader before any gate, because every gate listened for
// thrown errors alone. The homepage is the one app this suite boots; a warning
// here is a defect in the page or the runtime, and either fails.
// The browser's own resource reports ("Failed to load resource: … 404") are
// network events, not the program speaking — the requestfailed listener below
// is the place for those; here only what the page's code says counts.
page.on("console", (m) => { if ((m.type() === "warning" || m.type() === "error") && !m.text().startsWith("Failed to load resource")) errs.push(m.type().toUpperCase() + " " + m.text().slice(0, 160)); });
page.on("requestfailed", (r) => {
  if (r.url().endsWith("favicon.ico")) return;
  // A browser ABORTS media requests as normal Range behaviour: it opens a probe
  // for a video, learns what it needs, and cancels. `requestfailed` reports that
  // like any other failure, so this suite failed intermittently on
  // shots/video/calendar.mp4 while the page was working perfectly. Narrow to
  // aborted MEDIA rather than all aborts — an aborted script or fetch is still a
  // real signal, and this test's whole value is being the one place a genuinely
  // broken request surfaces.
  if (r.failure()?.errorText === "net::ERR_ABORTED" && r.resourceType() === "media") return;
  errs.push("REQFAIL " + r.url().slice(-60));
});

try {
  await page.goto(`${B}/`, { waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForFunction(() => (document.getElementById("host")?.children.length ?? 0) > 0, { timeout: 30000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 2500));

  await test("the homepage boots and mounts (served through the mount system)", async () => {
    assert.ok(await page.evaluate(() => (document.getElementById("host")?.children.length ?? 0) > 0), "host should be filled");
  });

  await test("a live demo preview is running (an embedded compiled child app)", async () => {
    // the demo compiles in the page, which a loaded run makes slower than the
    // fixed wait above: wait for its text rather than for a time
    const shown = await page.waitForFunction(() => document.body.innerText.includes("click anywhere to change v"), { timeout: 30000 })
      .then(() => true, () => false);
    assert.ok(shown, "the first sample's text should be on screen");
  });

  await test("the in-browser compiler compiles an edit (the demo onInput path)", async () => {
    const r = await page.evaluate(async (origin) => {
      const mod = await import(origin + "/browser/compiler-client.js");
      const client = await mod.loadCompiler();
      await mod.ensureLibrary(client);
      const out = await client.compileProgram('App [ label: Text [ text = "edited-in-browser" ] ]', {});
      return { ok: !!out.program, hasText: JSON.stringify(out.program ?? null).includes("edited-in-browser") };
    }, B);
    assert.ok(r.ok && r.hasText, "in-browser compile should return the edited program");
  });

  await test("a broken edit yields a report, not a crash", async () => {
    const r = await page.evaluate(async (origin) => {
      const mod = await import(origin + "/browser/compiler-client.js");
      const client = await mod.loadCompiler();
      const out = await client.compileProgram('App [ label: Text [ text = ', {});   // truncated
      return { program: out.program, hasReport: !!(out.report && out.report.length) };
    }, B);
    assert.equal(r.program, null);
    assert.ok(r.hasReport, "a broken edit should surface a compile report");
  });

  // The Viewer's edit pane runs the VIEWED file as an island child while the
  // document belongs to library/platform-apps/viewer/. Its relative bitmaps and web faces mean
  // "beside my .declare" (asset-base.ts) — and a face the child cannot load
  // never aborts the mount: the pane shows, in its fallback face.
  await test("the Viewer's edit pane mounts a child with a web font, at the viewed program's base", async () => {
    await page.goto(`${B}/apps/lzx-dashboard/lzx-dashboard.declare?viewer=edit`, { waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-declare-slot^="run:"]')?.children.length ?? 0) > 0,
      { timeout: 30000 },
    ).catch(() => {});
    // (a face starts loading as its program is built, and the pane may show before it lands — the
    // fallback face, then the face, as any page with a web font; what this checks is that it lands,
    // from the viewed program's folder: one at the wrong address never loads)
    await page.waitForFunction(() => [...document.fonts].some((f) => f.status === "loaded"), { timeout: 5000 }).catch(() => {});
    const r = await page.evaluate(() => {
      const box = document.querySelector('[data-declare-slot^="run:"]');
      const imgs = [...(box?.querySelectorAll("img") ?? [])];
      return {
        nodes: box?.querySelectorAll("*").length ?? 0,
        fonts: [...document.fonts].map((f) => f.status),
        imgs: imgs.length,
        misbased: imgs.map((i) => i.src).filter((s) => !s.includes("/apps/lzx-dashboard/")),
        broken: imgs.filter((i) => i.complete && !i.naturalWidth).length,
      };
    });
    assert.ok(r.nodes > 0, "the edit pane's island should have mounted the viewed app");
    assert.ok(r.fonts.includes("loaded"), "the viewed app's own web face should have loaded");
    assert.ok(r.imgs > 0 && r.misbased.length === 0,
      "the child's bitmaps resolve against ITS program dir: " + JSON.stringify(r.misbased));
    assert.equal(r.broken, 0, "no bitmap should 404");
  });

  // App.openURL: a relative address is relative to the program that opens it, whatever page booted
  // it — the sampler's own page, and the front page, which boots the homepage from its own folder
  const opens = async (url, to) => {
    await page.goto(url, { waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForFunction(() => (window.__app?.width ?? 0) > 0, { timeout: 30000 });
    const [nav] = await Promise.all([page.waitForNavigation({ timeout: 15000 }), page.evaluate((to) => { window.__app.openURL(to); }, to)]);
    return { path: new URL(page.url()).pathname, status: nav?.status() };
  };
  await test("an app's openURL is relative to the program", async () => {
    assert.deepEqual(await opens(`${B}/apps/sampler/sampler.declare`, "../homepage/homepage.declare"), { path: "/apps/homepage/homepage.declare", status: 200 });
  });
  await test("…and to the program, not the page, where a page boots it from another folder", async () => {
    assert.deepEqual(await opens(`${B}/`, "../calendar/calendar.declare"), { path: "/apps/calendar/calendar.declare", status: 200 });
  });

  await test("a link in a document is a whole address, the program's own, for a new tab to open", async () => {
    await page.goto(`${B}/#language`, { waitUntil: "networkidle2", timeout: 60000 });
    const href = await page.waitForFunction(() => [...document.querySelectorAll("[data-declare-app] a[href]")].find((a) => a.textContent === "skill/SKILL.md")?.getAttribute("href"), { timeout: 20000 });
    assert.equal(await href.jsonValue(), `${B}/skill/SKILL.md`);
  });

  await test("no page errors or failed requests through the whole run", () => {
    assert.deepEqual(errs, []);
  });
} finally {
  await browser.close();
  httpServer.close();
}

summarize("serve (browser)");
