// test/menu-press.test.mjs — a menu under a real mouse and a real finger, in Chrome: it opens on
// the press; the press may go on to an item and pick it as it is let go; a menu bar's open title
// closes when pressed again; a press past an open menu goes no further, from a bar or a button.

import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { compile } from "../compiler/dist/compile-node.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIME = { ".html": "text/html;charset=utf-8", ".js": "text/javascript;charset=utf-8", ".json": "application/json", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname); }
  catch { res.writeHead(400); return res.end("bad request"); }
  const fp = path.join(ROOT, pathname);
  if (fp !== ROOT && !fp.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end("forbidden"); }
  try {
    const st = fs.statSync(fp);
    if (st.isDirectory()) { res.writeHead(200, { "content-type": MIME[".html"] }); return res.end("<!doctype html><meta charset=utf-8><body style=margin:0>"); }
    res.writeHead(200, { "content-type": MIME[path.extname(fp).toLowerCase()] ?? "application/octet-stream" });
    res.end(fs.readFileSync(fp));
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
const browser = await launchChrome({ args: ["--no-sandbox"] });

const SOURCE = `App [ width = 800, height = 500, said: string = "", hits: number = 0, phone: boolean = false,
    bar: MenuBar [ x = 20, y = 20,
        menus = { [
            ({ id: "file", label: "File", items: [ { id: "new", label: "New" }, { id: "open", label: "Open" }, { id: "more", label: "More", submenu: [ { id: "deep", label: "Deep" } ] } ] }),
            ({ id: "edit", label: "Edit", items: [ { id: "cut", label: "Cut" }, { id: "no", label: "Nope", enabled: false } ] }) ] },
        picked(id: string) { app.said = app.said + id + " " } ],
    m: Menu [ items = { [ ({ id: "a", label: "Alpha" }), ({ id: "b", label: "Beta" }) ] }, picked(id: string) { app.said = app.said + id + " " } ],
    b: Button [ x = 20, y = 200, label = "Choose", menu = { app.m } ],
    pop: Popover [ Text [ text = "In the popover" ] ],
    pop2: Popover [ Text [ text = "In the other" ] ],
    more: Button [ x = 200, y = 200, label = "More info", menu = { app.pop } ],
    hand: Button [ x = 350, y = 200, label = "By hand", onClick() { app.pop2.openFor(this) } ],
    pick: Combobox [ x = 20, y = 300, width = 160, items = { ["One", "Two"] } ],
    links: Menu [ items = { [ ({ label: "Docs", link: "#docs" }), ({ id: "h", label: "Help page", link: "#help" }), ({ label: "Gone", link: "#gone", enabled: false }) ] }, picked(id: string) { app.said = app.said + id + " " } ],
    go: Button [ x = 200, y = 300, label = "Go to", menu = { app.links } ],
    next: Button [ x = 350, y = 300, label = "Next" ],
    went: string = "", onFollowLink(to: string) { app.went = app.went + to + " "; return to },
    long: Menu [ items = { Array.from({ length: 40 }, (_, i) => ({ id: "n" + i, label: "Row " + i })) } ],
    many: Button [ x = 500, y = 60, label = "Many", menu = { app.long } ],
    parts: Menu [ inPlace = { app.phone }, items = { [ ({ header: "First" }), ({ id: "p", label: "Pear" }), ({ id: "f", label: "Fig" }), ({ divider: true }), ({ header: "Second" }), ({ id: "l", label: "Lime" }), ({ id: "k", label: "Kiwi" }) ] }, picked(id: string) { app.said = app.said + id + " " } ],
    fruit: Button [ x = 640, y = 60, label = "Fruit", menu = { app.parts } ],
    plain: Button [ x = 500, y = 400, label = "Plain", onClick() { app.hits = app.hits + 1 } ] ]`;
const r = await compile(SOURCE);
assert.deepEqual(r.errors, []);

async function open(touch) {
  const page = await browser.newPage();
  await page.setViewport({ width: 800, height: 500, hasTouch: touch, isMobile: touch });
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async (base, json) => {
    const rt = await import(base + "/runtime/dist/index.js");
    await rt.kernelReady?.();
    const host = document.createElement("div");
    document.body.appendChild(host);
    window.__app = rt.renderProgram(JSON.parse(json), host, new rt.DomBackend());
  }, BASE, JSON.stringify(r.program));
  const frames = () => page.evaluate(() => new Promise((res) => { let n = 0; const f = () => (++n > 4 ? res() : requestAnimationFrame(f)); f(); }));
  const at = async (label) => {
    await page.waitForFunction((t) => { const e = window.__find(t); return e !== undefined; }, { timeout: 5000 }, label);
    return page.evaluate((t) => { const b = window.__find(t).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, label);
  };
  await page.evaluate(() => { window.__find = (t) => [...document.querySelectorAll("*")].filter((e) => e.children.length === 0 && e.textContent === t && e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().height > 0).pop(); });
  const state = async () => { await frames(); return page.evaluate(() => ({ bar: window.__app.bar.expanded ? window.__app.bar.openId : "", btn: window.__app.m.visible, said: window.__app.said.trim(), hits: window.__app.hits })); };
  const fresh = async () => { await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); if (!touch) await page.mouse.move(700, 100); await page.waitForFunction(() => !window.__app.bar.expanded && !window.__app.m.visible); await page.evaluate(() => { window.__app.said = ""; window.__app.hits = 0; }); await frames(); };
  const move = async (to) => page.mouse.move(...(typeof to === "string" ? await at(to) : to), { steps: 4 });
  const click = async (to) => { if (touch) await page.touchscreen.tap(...(await at(to))); else { await move(to); await page.mouse.down(); await page.mouse.up(); } await frames(); };
  /** Press on the first, over each of the rest, and let go on the last. */
  const drag = async (from, ...over) => { await move(from); await page.mouse.down(); await frames(); for (const t of over) { await move(t); await frames(); } await page.mouse.up(); await page.waitForFunction(() => !window.__app.bar.expanded && !window.__app.m.visible, { timeout: 2000 }).catch(() => {}); };
  return { page, state, fresh, move, click, drag };
}

const mouse = await open(false);
await test("a menu bar's title opens on the press, and closes when pressed again", async () => {
  await mouse.move("File"); await mouse.page.mouse.down();
  assert.equal((await mouse.state()).bar, "file", "open while the button is still down");
  await mouse.page.mouse.up();
  assert.equal((await mouse.state()).bar, "file", "a click leaves it open");
  await mouse.click("File");
  assert.equal((await mouse.state()).bar, "", "pressed again, it closes");
  await mouse.fresh();
});
await test("a press dragged to an item picks it as it is let go; let go past the menu, it closes", async () => {
  for (const [path, said] of [[["File", "Open"], "open"], [["File", "Edit", "Cut"], "cut"], [["File", "More", "Deep"], "deep"], [["Choose", "Beta"], "b"], [["File", [700, 300]], ""], [["Choose", "Plain"], ""]]) {
    await mouse.drag(...path);
    assert.deepEqual(await mouse.state(), { bar: "", btn: false, said, hits: 0 }, path.join(" > "));
    await mouse.fresh();
  }
  await mouse.drag("Edit", "Nope");
  assert.deepEqual(await mouse.state(), { bar: "edit", btn: false, said: "", hits: 0 }, "a disabled item picks nothing");
  await mouse.fresh();
});
await test("a press past an open menu closes it and goes no further, from a bar's menu as from a button's", async () => {
  for (const from of ["File", "Choose"]) {
    await mouse.click(from); await mouse.click("Plain");
    assert.deepEqual(await mouse.state(), { bar: "", btn: false, said: "", hits: 0 }, from);
    await mouse.click("Plain");
    assert.equal((await mouse.state()).hits, 1, "with nothing open it is pressed");
    await mouse.fresh();
  }
});
await test("a press on what opened a popover closes it, and doesn't open it again, however it was opened", async () => {
  const shown = () => mouse.page.evaluate(() => [window.__app.pop.visible, window.__app.pop2.visible]);
  for (const [label, on] of [["More info", [true, false]], ["By hand", [false, true]]]) {
    await mouse.click(label); assert.deepEqual(await shown(), on, `${label}: open`);
    await mouse.click(label); assert.deepEqual(await shown(), [false, false], `${label}: closed`);
  }
  await mouse.click("More info"); await mouse.click("By hand");
  assert.deepEqual(await shown(), [false, true], "a press on another control closes it and goes on");
  await mouse.click("By hand");
});
await test("pressed again, what opened a menu or popover stays lit: held or let go, never blank, never pressed", async () => {
  for (const [name, label] of [["b", "Choose"], ["more", "More info"]]) {
    const look = async () => { await mouse.state(); return mouse.page.evaluate((n) => { const v = window.__app[n]; return [v.pressed, v.hovered, v.menuOpen].map(Number).join(""); }, name); };
    await mouse.click(label);
    assert.equal((await look())[2], "1", `${label}: open`);
    await mouse.page.mouse.down();
    assert.equal(await look(), "010", `${label}: held, closed`);
    await mouse.page.mouse.up();
    assert.equal(await look(), "010", `${label}: let go`);
    await mouse.fresh();
  }
  await mouse.click("Choose"); await mouse.move("Plain"); await mouse.page.mouse.down(); await mouse.state();
  assert.deepEqual(await mouse.page.evaluate(() => [window.__app.plain.pressed, window.__app.plain.hovered]), [false, false], "another button, whose press only closed the menu, shows nothing");
  await mouse.page.mouse.up(); await mouse.fresh();
});
await test("a press in a combobox's field with its list open is the field's: it keeps the focus, the list closes no press", async () => {
  await mouse.page.mouse.click(60, 315); await mouse.state();
  const before = await mouse.page.evaluate(() => window.__app.pick.listShown());
  await mouse.page.mouse.click(70, 315); await mouse.state();
  assert.equal(before, true);
  assert.equal(await mouse.page.evaluate(() => document.activeElement?.tagName), "INPUT");
  await mouse.fresh();
});
await test("a menu's row that names a link is one: followed once, by a click, a drag or the keys, and picked() hears it", async () => {
  const { page } = mouse;
  const heard = async () => { await mouse.state(); return page.evaluate(() => { const a = window.__app, o = [a.said.trim(), a.went.trim(), a.links.visible]; a.said = ""; a.went = ""; return o; }); };
  await mouse.click("Go to");
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].filter((e) => e.checkVisibility()).map((e) => [e.tagName, new URL(e.href ?? "x:#none").hash])), [["A", "#docs"], ["A", "#help"], ["DIV", "#none"]], "each is the browser's own link, but one that is disabled");
  await mouse.click("Docs"); assert.deepEqual(await heard(), ["#docs", "#docs", false], "a click");
  await mouse.drag("Go to", "Help page"); assert.deepEqual(await heard(), ["h", "#help", false], "a drag");
  await page.keyboard.press("Enter"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  assert.deepEqual(await heard(), ["#docs", "#docs", false], "Enter");
  await page.keyboard.press("Space"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Space");
  assert.deepEqual(await heard(), ["h", "#help", false], "Space picks, as Enter does");
  await page.keyboard.press("Space"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Tab");
  assert.deepEqual(await heard(), ["", "", false], "Tab leaves the menu, picking nothing");
  assert.equal(await page.evaluate(() => window.__app.focusedView === window.__app.next), true, "for what comes after its button");
  await mouse.fresh();
});
await test("a menu too long for either side of its button takes the larger, and scrolls: the button stays in reach, and closes it", async () => {
  await mouse.click("Many");
  const at = await mouse.page.evaluate(() => { const { long: m, many: b } = window.__app; return { top: m.y, bottom: m.y + m.height, under: b.y + b.height }; });
  assert.ok(at.top >= at.under && at.bottom <= 500, JSON.stringify(at));
  await mouse.page.keyboard.press("ArrowUp"); await mouse.state();
  assert.equal(await mouse.page.evaluate(() => window.__app.long.activeRow.label), "Row 39");
  const row = await mouse.page.evaluate(() => { const r = window.__find("Row 39").getBoundingClientRect(); return [r.top, r.bottom]; });
  assert.ok(row[0] >= at.top && row[1] <= at.bottom, "the arrows bring the last row into view");
  await mouse.click("Many");
  assert.equal(await mouse.page.evaluate(() => window.__app.long.visible), false);
  await mouse.fresh();
});
await test("one row is lit, the keys' or the pointer's, whichever moved last; the keys pass over titles", async () => {
  for (const what of ["wide", "in place, as on a phone"]) {
    await mouse.page.evaluate((on) => { window.__app.phone = on; }, what !== "wide");
    const { page } = mouse;
    const lit = async () => { await mouse.state(); return page.evaluate(() => window.__app.parts._panel._body.children.filter((r) => r._lit).map((r) => r.label).join("+")); };
    await mouse.click("Fruit");
    const seen = [];
    for (let i = 0; i < 5; i++) { await page.keyboard.press("ArrowDown"); seen.push(await lit()); }
    assert.deepEqual(seen, ["Pear", "Fig", "Lime", "Kiwi", "Pear"], `${what}: the titles are no stops`);
    await mouse.move("Lime"); assert.equal(await lit(), "Lime", `${what}: the pointer takes over`);
    await page.keyboard.press("ArrowDown"); assert.equal(await lit(), "Kiwi", `${what}: the keys take over, from where it was`);
    await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp"); assert.equal(await lit(), "Fig", what);
    const [x, y] = await (async () => page.evaluate(() => { const b = window.__find("Lime").getBoundingClientRect(); return [b.x + 8, b.y + 8]; }))();
    await page.mouse.move(x, y); assert.equal(await lit(), "Lime", `${what}: moved within its row, it takes over again`);
    await page.keyboard.press("Enter"); await page.waitForFunction(() => !window.__app.parts.visible);
    await mouse.state(); assert.equal(await page.evaluate(() => window.__app.said), "l ", `${what}: Enter picks the lit row, the pointer's too`);
    await mouse.fresh();
  }
});
await test("a finger: a tap opens a title, again closes it, on another title opens that one, on an item picks it", async () => {
  const t = await open(true);
  await t.click("File"); assert.equal((await t.state()).bar, "file");
  await t.click("File"); assert.equal((await t.state()).bar, "");
  await t.click("File"); await t.click("Edit"); assert.equal((await t.state()).bar, "edit");
  await t.click("Cut"); await t.page.waitForFunction(() => window.__app.said === "cut ", { timeout: 3000 });
});

await browser.close();
server.close();
summarize("menu-press");
