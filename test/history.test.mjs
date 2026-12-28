// test/history.test.mjs — the ENTRY PAIR (location + waypoint), driven through
// a REAL browser against the REAL host path (bootHost's mirror), because the
// contract under test IS the browser's history: what the URL shows, what an
// entry carries, what Back restores, what a reload resumes, and what a pasted
// URL deliberately does not carry.
//
// The pins, one per clause of the App.waypoint contract:
//   - a waypoint write mints an entry and the URL DOES NOT MOVE;
//   - Back/Forward restore the step; a pair written in one settle is ONE entry,
//     restored atomically;
//   - a RELOAD is an arrival: the address comes back from the URL and the step
//     does NOT — a coordinate is restored by traversal, never by arrival;
//   - a fresh page at the same URL starts at the declared initial (a URL
//     carries no waypoint — the stranger test, enforced by construction);
//   - `followLink(ref, true)` (the replace verb) overwrites the pair, no entry;
//   - a traversal lands where the user left the entry — the page's scroll and
//     every scrolling pane's, as they were when the app started to leave, so a
//     navigation that also moves to the top cannot overwrite them — and a
//     reload does not: the same rule, applied to the other coordinate.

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
const httpServer = http.createServer(server.handler).on("upgrade", server.upgrade);
await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${httpServer.address().port}`;
const URL0 = `${B}/test/probe/waypoint.declare`;

const browser = await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 600, height: 500 });
page.on("pageerror", (e) => console.error("PAGEERROR:", String(e).slice(0, 200)));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** One settle + one mirror tick (the mirror runs on rAF). */
const tick = () => sleep(150);
const state = () =>
  page.evaluate(() => ({
    loc: window.__app.location.address,
    wp: window.__app.location.waypoint,
    hash: location.hash,
    entryW: history.state?.declare?.w ?? null,
  }));
const back = async () => { await page.evaluate(() => history.back()); await tick(); };
const fwd = async () => { await page.evaluate(() => history.forward()); await tick(); };

try {
  await page.goto(URL0, { waitUntil: "networkidle2", timeout: 60000 });
  await page.waitForFunction(() => !!window.__app, { timeout: 30000 });
  await tick();

  await test("a waypoint write mints an entry and the URL does not move", async () => {
    await page.evaluate(() => { window.__app.location.waypoint = "turn1"; });
    await tick();
    const s = await state();
    assert.equal(s.hash, "", "the URL bar never shows a step");
    assert.equal(s.entryW, "turn1", "the entry's state object carries it");
    await back();
    assert.equal((await state()).wp, "", "Back undoes the step");
    await fwd();
    assert.equal((await state()).wp, "turn1", "Forward redoes it");
  });

  await test("a pair written in one settle is ONE entry, restored atomically", async () => {
    await page.evaluate(() => { window.__app.location.waypoint = "turn2"; window.__app.location.address = "results"; });
    await tick();
    let s = await state();
    assert.equal(s.hash, "#results");
    assert.equal(s.entryW, "turn2");
    await back();                                     // ONE step back restores BOTH halves
    s = await state();
    assert.equal(s.loc, "", "the address came back with one Back");
    assert.equal(s.wp, "turn1", "…and the step came back with the same press");
    await fwd();
    s = await state();
    assert.equal(s.loc, "results");
    assert.equal(s.wp, "turn2");
  });

  await test("a reload is an arrival — the address returns, the step does not", async () => {
    await page.reload({ waitUntil: "networkidle2" });
    await page.waitForFunction(() => !!window.__app, { timeout: 30000 });
    await tick();
    let s = await state();
    assert.equal(s.loc, "results", "the address rebuilds from the URL");
    assert.equal(s.wp, "", "the step starts at the declared initial — a coordinate is not storage");
    assert.equal(s.entryW, "", "the arrived-on entry was squared to the app, not left stale");
    // Only the entry arrived on is rebuilt. The route BEHIND it keeps its own
    // coordinates, which is why Back still walks into the session the reload
    // started fresh from — a coordinate sits on its entry.
    await back();
    assert.equal((await state()).wp, "turn1", "Back still reaches the step on the previous entry");
    await fwd();
    s = await state();
    assert.equal(s.loc, "results", "Forward returns to the rebuilt entry");
    assert.equal(s.wp, "", "…still at the declared initial step");
  });

  await test("a fresh page at the same URL starts at the declared initial step", async () => {
    // the stranger test enforced by construction: the URL is all a recipient
    // gets, and the URL carries no waypoint
    const p2 = await browser.newPage();
    await p2.goto(`${URL0}#results`, { waitUntil: "networkidle2", timeout: 60000 });
    await p2.waitForFunction(() => !!window.__app, { timeout: 30000 });
    await sleep(150);
    const s = await p2.evaluate(() => ({ loc: window.__app.location.address, wp: window.__app.location.waypoint }));
    assert.equal(s.loc, "results", "the place travels");
    assert.equal(s.wp, "", "the session does not");
    await p2.close();
  });

  await test("the replace verb overwrites the pair without minting an entry", async () => {
    await page.evaluate(() => { window.__app.location.waypoint = "turn3"; window.__app.followLink("#results/2", true); });
    await tick();
    let s = await state();
    assert.equal(s.hash, "#results/2");
    assert.equal(s.entryW, "turn3");
    await back();                                     // ONE Back skips the replaced state entirely
    s = await state();
    assert.equal(s.loc, "", "replace buried nothing — Back lands beneath the overwritten entry");
    assert.equal(s.wp, "turn1");
    await fwd();
    s = await state();
    assert.equal(s.loc, "results/2");
    assert.equal(s.wp, "turn3");
  });

  await test("a traversal lands at the departed entry's scroll", async () => {
    await page.evaluate(() => scrollTo(0, 900));
    await sleep(100);
    await page.evaluate(() => { window.__app.location.address = "elsewhere"; });   // departure stamps the scroll
    await tick();
    await page.evaluate(() => scrollTo(0, 0));
    await sleep(100);
    await back();
    await sleep(250);
    const y = await page.evaluate(() => scrollY);
    assert.ok(Math.abs(y - 900) <= 2, `Back returned to the departed scroll (got ${y})`);
  });

  await test("a pane lands where it was, and moving to the top while leaving does not lose it", async () => {
    await page.evaluate(() => { scrollTo(0, 600); window.__app.pane.scrollTo(700); });
    await sleep(150);
    // a page that starts each new place at its top: navigate, then go to the
    // top, in the same handler
    await page.evaluate(() => { window.__app.location.address = "fresh"; scrollTo(0, 0); window.__app.pane.scrollTo(0); });
    await tick();
    await back();
    await sleep(250);
    const at = await page.evaluate(() => ({ page: scrollY, pane: document.querySelector("[data-declare-scroll]")?.scrollTop }));
    assert.ok(Math.abs(at.page - 600) <= 2, `the page came back (got ${at.page})`);
    assert.ok(Math.abs(at.pane - 700) <= 2, `the pane came back (got ${at.pane})`);
    await fwd();
    await sleep(250);
    const there = await page.evaluate(() => ({ page: scrollY, pane: document.querySelector("[data-declare-scroll]")?.scrollTop }));
    assert.equal(Math.round(there.page), 0, "Forward: the page where it was left there");
    assert.equal(Math.round(there.pane), 0, "Forward: the pane where it was left there");
    await back();
    await sleep(250);
  });

  await test("a reload lands at the top, even on an entry with a place to return to", async () => {
    // We are standing on the entry the traversal above restored, and the page
    // sits at its place. The scroll is the other coordinate, and it follows the
    // same rule — traversal restores it, an arrival does not, because the top
    // is what the URL says.
    const before = await page.evaluate(() => scrollY);
    assert.ok(before > 0, `precondition: the page sits at the entry's place (got ${before})`);
    await page.reload({ waitUntil: "networkidle2" });
    await page.waitForFunction(() => !!window.__app, { timeout: 30000 });
    await sleep(400);                                  // past the restore's two-frame window
    const y = await page.evaluate(() => scrollY);
    assert.equal(Math.round(y), 0, `the arrival landed at the top (got ${y})`);
  });
  await test("how the user got here: a follow, Back, Forward, an address; and app.history moves within the app", async () => {
    await page.goto(URL0, { waitUntil: "networkidle2", timeout: 60000 });
    await page.waitForFunction(() => !!window.__app, { timeout: 30000 });
    await tick();
    const facts = () => page.evaluate(() => ({ by: window.__app.location.reachedBy, back: window.__app.history.canGoBack, fwd: window.__app.history.canGoForward, loc: window.__app.location.address }));
    assert.deepEqual(await facts(), { by: "address", back: false, fwd: false, loc: "" }, "opened cold: by its address, nowhere to go");
    await page.evaluate(() => { window.__app.location.address = "one"; }); await tick();
    await page.evaluate(() => { window.__app.followLink("#two"); }); await tick();
    assert.deepEqual(await facts(), { by: "follow", back: true, fwd: false, loc: "two" }, "the program's own moves are follows");
    await back();
    assert.deepEqual(await facts(), { by: "back", back: true, fwd: true, loc: "one" }, "Back says so, and Forward is open");
    await fwd();
    assert.deepEqual(await facts(), { by: "forward", back: true, fwd: false, loc: "two" });
    await page.evaluate(() => window.__app.history.back()); await tick();
    assert.deepEqual(await facts(), { by: "back", back: true, fwd: true, loc: "one" }, "app.history.back() is the browser's Back");
    await page.evaluate(() => window.__app.history.back()); await tick();
    assert.equal((await facts()).back, false, "the app's first entry: no Back of its own");
    await page.evaluate(() => window.__app.history.back()); await tick();
    assert.equal((await facts()).loc, "", "and back() goes no further than the app's own entries");
    assert.ok(page.url().startsWith(URL0), "the page stayed in the app");
  });

  // The browser may keep the page running while the user is away, or load it again on
  // the way back: either way the app returns as the user left it.
  for (const kept of [true, false]) {
    await test(`coming back to the app from another site is not a move: it returns as the user left it (${kept ? "the page kept running" : "the page loaded again"})`, async () => {
      const b2 = kept ? null : await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox", "--disable-features=BackForwardCache"] });
      const pg = kept ? page : await b2.newPage();
      try {
        await pg.goto(URL0, { waitUntil: "networkidle2", timeout: 60000 });
        await pg.waitForFunction(() => !!window.__app, { timeout: 30000 });
        await tick();
        await pg.evaluate(() => { window.__app.location.address = "one"; }); await tick();
        await pg.evaluate(() => { window.__app.location.address = "two"; }); await tick();
        await pg.evaluate(() => history.back()); await tick();
        await pg.evaluate(() => { window.__app.location.waypoint = "turn1"; }); await tick();
        const read = () => pg.evaluate(() => ({ by: window.__app.location.reachedBy, loc: window.__app.location.address, wp: window.__app.location.waypoint }));
        const left = await read();
        assert.deepEqual(left, { by: "follow", loc: "one", wp: "turn1" });
        await pg.evaluate(() => { window.__kept = true; });
        await pg.goto("data:text/html,<p>elsewhere</p>", { waitUntil: "domcontentloaded", timeout: 30000 });
        await pg.goBack({ waitUntil: "domcontentloaded", timeout: 30000 });
        await pg.waitForFunction(() => !!window.__app, { timeout: 30000 });
        await tick();
        assert.equal(await pg.evaluate(() => window.__kept === true), kept, kept ? "the browser kept the page" : "the browser loaded the page again");
        assert.deepEqual(await read(), left, "as the user left it: address, step and how they got there");
      } finally { if (b2 !== null) await b2.close(); }
    });
  }

} finally {
  await browser.close();
  httpServer.close();
}

process.exit(summarize("history"));
