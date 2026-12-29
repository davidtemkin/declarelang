// test/local-storage-browser.test.mjs — LocalStorage on a Dataset and a DataSource, in Chrome with
// its real localStorage: what comes back at the next visit, what each write keeps, how two windows
// of one program share it, and how a failure is told. (classes/local-storage.ts)

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { test, summarize } from "./harness.mjs";
import { createDeclareServer } from "../server/create.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chrome = [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find(existsSync);
const server = createDeclareServer({ mountSpecs: [{ prefix: "/", dir: ROOT }, { prefix: "/declare/", dir: ROOT, platform: true }], mode: "distro" });
const web = http.createServer(server.handler);
await new Promise((r) => web.listen(0, "127.0.0.1", r));
const B = `http://127.0.0.1:${web.address().port}/test/fixtures/local-storage-`;
const browser = await launchChrome({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = "declare:/test/fixtures/:";
const errs = [];

/** A window in `c`, with the page told `pre` first; every setItem and removeItem is listed in `__w`. */
async function open(c, name, pre) {
  const p = await c.newPage();
  p.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warn") (p.said ??= []).push(m.text()); });
  await p.evaluateOnNewDocument(() => {
    window.__w = [];
    for (const f of ["setItem", "removeItem"]) { const o = Storage.prototype[f]; Storage.prototype[f] = function (k, v) { if (this === localStorage && k.startsWith("declare:/test")) window.__w.push((f === "setItem" ? "+" : "-") + k.slice(24)); return o.call(this, k, v); }; }
  });
  if (pre) await p.evaluateOnNewDocument(pre);
  await visit(p, name);
  return p;
}
async function visit(p, name) { await p.goto(`${B}${name}.declare`); await p.bringToFront(); await p.waitForFunction(() => globalThis.__declare?.evaluate && document.querySelector("#host, [data-declare], body > div"), { timeout: 20000 }); await wait(150); }
const run = (p, code) => p.evaluate((c) => { const r = globalThis.__declare.evaluate(c); return r && typeof r === "object" && "error" in r && r.error ? { error: String(r.error) } : r?.value ?? r; }, code);
const notes = (p) => p.evaluate(() => [...document.querySelectorAll("input")].map((i) => i.value));
const text = (p) => p.evaluate(() => document.body.innerText.split("\n").filter(Boolean));
const press = (p, n) => p.click(`aria/${n}[role="button"]`);
const writes = (p) => p.evaluate(() => window.__w.splice(0));
const kept = (p, k = "") => p.evaluate((k) => Object.keys(localStorage).filter((n) => n.startsWith("declare:/test/fixtures/:" + k)).map((n) => n.slice(24)).sort(), k);
async function type(p, i, t) { await p.bringToFront(); await (await p.$$("input"))[i].focus(); await p.keyboard.press("End"); await p.keyboard.type(t, { delay: 20 }); }
const context = () => browser.createBrowserContext();

const cases = {
  "a first visit keeps nothing, and neither does leaving": async (c) => {
    const p = await open(c, "book");
    assert.deepEqual(await notes(p), ["Coffee"]);
    await visit(p, "book"); await wait(400);
    assert.deepEqual(await kept(p), []);
  },
  "the first change keeps the whole, then an edit writes one record": async (c) => {
    const p = await open(c, "book");
    await press(p, "Add"); await wait(450);
    const first = await writes(p);
    assert.equal(first.length, 3); assert.equal(first[2], "+book"); assert.ok(first[0].startsWith("+book#entries/"));
    await type(p, 1, " and cake"); await wait(450);
    const second = new Set(await writes(p));
    assert.equal(second.size, 1); assert.ok([...second][0].startsWith("+book#entries/"));
    await visit(p, "book");
    assert.deepEqual(await notes(p), ["Coffee", "Lunch and cake"]);
  },
  "a change made just before leaving is kept": async (c) => {
    const p = await open(c, "book");
    await press(p, "Add"); await visit(p, "book");
    assert.deepEqual(await notes(p), ["Coffee", "Lunch"]);
  },
  "removing, moving and a plain field are kept": async (c) => {
    const p = await open(c, "book");
    await run(p, `app.book.set("/entries", [{ id: "a", note: "A", amount: 1 }, { id: "b", note: "B", amount: 1 }, { id: "c", note: "C", amount: 1 }])`); await wait(450);
    await run(p, `app.book.move("/entries", 2, 0)`); await run(p, `app.book.removeAt("/entries", 1)`); await run(p, `app.book.set("/currency", "NOK")`); await wait(450);
    assert.deepEqual(await kept(p), ["book", "book#entries/b", "book#entries/c"]);
    await visit(p, "book");
    assert.deepEqual(await notes(p), ["C", "B"]); assert.equal((await text(p))[0], "fine NOK");
  },
  "a changed id moves its record": async (c) => {
    const p = await open(c, "book");
    await run(p, `app.book.set("/entries/0/id", "other")`); await wait(450);
    assert.deepEqual(await kept(p), ["book", "book#entries/other"]);
  },
  "a list with a repeated id is kept whole, said, and by record again once it is mended": async (c) => {
    const p = await open(c, "book");
    await press(p, "Add"); await wait(450);
    await run(p, `app.book.set("/entries/-", { id: "first", note: "Twin", amount: 1 })`); await wait(450);
    assert.deepEqual(await kept(p), ["book"]);
    assert.ok(p.said?.some((s) => s.includes("kept as one item") && s.includes("record 2")), "it says which record");
    await visit(p, "book"); assert.deepEqual(await notes(p), ["Coffee", "Lunch", "Twin"]);
    await run(p, `app.book.removeAt("/entries", 2)`); await wait(450);
    assert.equal((await kept(p)).length, 3);
    await visit(p, "book"); assert.deepEqual(await notes(p), ["Coffee", "Lunch"]);
  },
  "reset: nothing kept, the starting data, and the next change keeps all of it": async (c) => {
    const p = await open(c, "book");
    await press(p, "Add"); await type(p, 0, " x"); await wait(450);
    await press(p, "Reset"); await wait(100);
    assert.deepEqual(await notes(p), ["Coffee"]); assert.deepEqual(await kept(p), []);
    await press(p, "Add"); await wait(450); await visit(p, "book");
    assert.deepEqual(await notes(p), ["Coffee", "Lunch"]);
  },
  "a change belongs to the key in force when it was made": async (c) => {
    const p = await open(c, "book");
    await run(p, `app.user = "ada"`); await run(p, `app.book.set("/entries/0/note", "Ada's")`);
    // moved and written in one step: the write is Ben's, and Ada's waiting change is Ada's
    await run(p, `(app.user = "ben", app.book.set("/entries/0/note", "Ben's"))`); await wait(450);
    assert.deepEqual(await notes(p), ["Ben's"]);
    await run(p, `app.user = "ada"`); await wait(100); assert.deepEqual(await notes(p), ["Ada's"]);
    await run(p, `app.user = "cy"`); await wait(450); assert.deepEqual(await notes(p), ["Coffee"], "a new key starts afresh");
    await run(p, `app.user = "nobody"`); await wait(50); await run(p, `app.book.set("/entries/0/note", "Lost")`); await wait(450);
    assert.deepEqual(await kept(p), ["bookada", "bookada#entries/first", "bookben", "bookben#entries/first"]);
  },
  "a full storage: the program goes on, says so, and a later save clears it": async (c) => {
    const p = await open(c, "book", () => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (window.__full) throw new DOMException("full", "QuotaExceededError"); return o.call(this, k, v); }; window.__full = true; });
    await press(p, "Add"); await wait(500);
    assert.equal((await text(p))[0], "failed full USD"); assert.equal((await notes(p)).length, 2);
    await p.evaluate(() => { window.__full = false; }); await type(p, 0, "!"); await wait(500);
    assert.equal((await text(p))[0], "fine USD"); await visit(p, "book"); assert.deepEqual(await notes(p), ["Coffee!", "Lunch"]);
  },
  "a blocked storage": async (c) => {
    const p = await open(c, "book", () => { Object.defineProperty(window, "localStorage", { get() { throw new DOMException("no", "SecurityError"); } }); });
    assert.equal((await text(p))[0], "failed blocked USD"); await press(p, "Add"); await wait(400); assert.equal((await notes(p)).length, 2);
  },
  "what no longer matches the schema is set aside, and saving goes on": async (c) => {
    const p = await open(c, "book");
    await p.evaluate((K) => { localStorage[K + "book"] = JSON.stringify({ v: 1, fields: { currency: 7 }, lists: { entries: ["z"] } }); localStorage[K + "book#entries/z"] = '{"id":"z","note":"Old","amount":1}'; }, KEY);
    await visit(p, "book");
    assert.equal((await text(p))[0], "failed unreadable USD"); assert.deepEqual(await notes(p), ["Coffee"]);
    assert.ok((await p.evaluate((K) => localStorage[K + "book#"], KEY)).includes("Old"), "the old data is still there");
    await press(p, "Add"); await wait(450); assert.equal((await text(p))[0], "fine USD");
    await visit(p, "book"); assert.deepEqual(await notes(p), ["Coffee", "Lunch"]);
  },
  "a field added since takes its starting value": async (c) => {
    const p = await open(c, "book");
    await p.evaluate((K) => { localStorage[K + "book"] = JSON.stringify({ v: 1, fields: {}, lists: { entries: [] } }); }, KEY);
    await visit(p, "book"); assert.equal((await text(p))[0], "fine USD"); assert.deepEqual(await notes(p), []);
  },
  "a DataSource: the last answer at once, the new one after, the old one offline, and never another address's": async (c) => {
    const p = await c.newPage(); p.on("pageerror", (e) => errs.push(String(e)));
    await p.setRequestInterception(true);
    let slow = 0, down = false, said = "First";
    p.on("request", async (r) => { const m = /(oslo|rome)\.json$/.exec(r.url()); if (m === null) return void r.continue(); await wait(slow); if (down) return void r.abort(); void r.respond({ contentType: "application/json", body: JSON.stringify({ notes: [{ id: 1, note: `${said} ${m[1]}` }] }) }); });
    const state = async () => (await text(p)).join(" | ");
    await visit(p, "feed"); await wait(500); assert.equal(await state(), "State: loaded | First oslo");
    slow = 1200; said = "Second"; await visit(p, "feed"); assert.equal(await state(), "State: loaded, refreshing | First oslo");
    await wait(1400); assert.equal(await state(), "State: loaded | Second oslo"); await wait(400);
    slow = 0; down = true; await visit(p, "feed"); await wait(300); assert.equal(await state(), "State: loaded, failed | Second oslo");
    // the last answer is for one address: another's never shows for it
    down = false; await run(p, `app.city = "rome"`); await wait(700); assert.equal(await state(), "State: loaded | Second rome");
    down = true; await visit(p, "feed"); await wait(300); assert.equal(await state(), "State: failed");
    // (cleared: what was kept goes with it)
    down = false; await visit(p, "feed"); await wait(700); assert.equal((await kept(p, "feed")).length, 2); await run(p, `app.feed.clear()`); await wait(50); assert.deepEqual(await kept(p, "feed"), []);
  },
  "a program in an island has the data it has alone": async (c) => {
    const p = await open(c, "book"); await press(p, "Add"); await wait(450);
    const d = await open(c, "host"); await d.waitForSelector("input", { timeout: 15000 }); await wait(200);
    assert.deepEqual(await notes(d), ["Coffee", "Lunch"]);
  },
  "ten thousand records in a virtualized list: an edit writes one, and the reader keeps their place": async (c) => {
    const p = await open(c, "long");
    await run(p, `app.fillRows(10000)`); await wait(900); await writes(p);
    await visit(p, "long");
    assert.equal(await run(p, `app.d.value.rows.length`), 10000); assert.ok((await notes(p)).length < 100);
    await run(p, `app.pane.scrollTo(0, 120000)`); await wait(300);
    const before = await notes(p);
    await type(p, 5, "!"); await wait(450); assert.equal(new Set(await writes(p)).size, 1);
    const d = await open(c, "long"); await run(d, `app.d.set("/rows/2/name", "Changed")`); await run(d, `app.d.insert("/rows", 9000, { id: "new", name: "New", note: "" })`); await wait(600);
    await p.bringToFront(); await wait(200);
    assert.equal(await run(p, `app.d.value.rows[2].name`), "Changed"); assert.equal(await run(p, `app.d.value.rows.length`), 10001);
    assert.equal((await notes(p))[4], before[4], "the rows on screen are where they were");
  },
};
const windows = {
  "two windows: a change in one shows in the other and is not written back": async (c) => {
    const a = await open(c, "book"); await press(a, "Add"); await wait(450);
    const d = await open(c, "book"); await writes(d);
    await type(a, 0, " A"); await wait(500);
    await d.bringToFront(); assert.deepEqual(await notes(d), ["Coffee A", "Lunch"]);
    await press(d, "Add"); await wait(500); assert.equal((await writes(d)).length, 2, "the new record and the order");
    await a.bringToFront(); assert.equal((await notes(a)).length, 3);
    await press(a, "Add"); await wait(500); await visit(d, "book"); assert.equal((await notes(d)).length, 4);
  },
  "two windows: each adds before hearing of the other, and both stay": async (c) => {
    const a = await open(c, "book"); await press(a, "Add"); await wait(450); const d = await open(c, "book");
    await run(a, `app.book.set("/entries/-", { id: "fromA", note: "FromA", amount: 1 })`); await run(d, `app.book.set("/entries/-", { id: "fromD", note: "FromD", amount: 1 })`);
    await wait(900); const got = (await notes(a)).sort();
    assert.deepEqual(got, ["Coffee", "FromA", "FromD", "Lunch"]); assert.deepEqual((await notes(d)).sort(), got);
    await visit(d, "book"); assert.deepEqual((await notes(d)).sort(), got);
  },
  "an order written without having heard of a new record does not lose it": async (c) => {
    const a = await open(c, "book"); await press(a, "Add"); await wait(450); const d = await open(c, "book");
    const old = await d.evaluate((K) => localStorage[K + "book"], KEY);
    await run(a, `app.book.set("/entries/-", { id: "new", note: "New", amount: 1 })`); await wait(500);
    // the other window's save, made from the order as it was before
    await d.evaluate((K, t) => { localStorage[K + "book"] = t; }, KEY, old); await wait(700);
    assert.deepEqual(await notes(a), ["Coffee", "Lunch", "New"]);
    await visit(d, "book"); assert.deepEqual(await notes(d), ["Coffee", "Lunch", "New"]);
  },
  "two windows: a removal and a reset are followed": async (c) => {
    const a = await open(c, "book"); await press(a, "Add"); await wait(450); const d = await open(c, "book");
    await run(a, `app.book.removeAt("/entries", 0)`); await wait(500); assert.deepEqual(await notes(d), ["Lunch"]);
    await run(d, `app.book.storage.reset()`); await wait(300); assert.deepEqual(await notes(a), ["Coffee"]); await wait(400); assert.deepEqual(await kept(a), []);
  },
};
const one = (name, f) => (async () => { const c = await context(); try { await f(c); return [name, null]; } catch (e) { return [name, e]; } finally { await c.close(); } })();
const done = [];
// (a few at a time: each in a context of its own, so none sees another's storage)
const all = Object.entries({ ...cases, ...windows });
for (let i = 0; i < all.length; i += 5) done.push(...await Promise.all(all.slice(i, i + 5).map(([n, f]) => one(n, f))));
for (const [name, e] of done) await test(name, () => { if (e !== null) throw e; });
await test("no page error", () => assert.deepEqual(errs, []));
await browser.close(); web.close(); server.close?.();
summarize("local-storage-browser");
