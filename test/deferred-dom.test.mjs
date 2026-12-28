// Deferred DOM (docs/system-design/deferred-dom.md): on the DOM renderer a view
// not shown gets no elements until it is first shown — a view hidden when it
// attaches, and a view attached inside a settle that is not shown when the
// settle closes. Everything the program can observe stays the same: what is
// drawn once shown, its order among siblings, a scroll offset given while
// hidden, an image's natural size, a list row's place, a mask, focus, hits.
// Real Chrome, the real DOM backend; programs compiled in Node.

import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test, summarize } from "./harness.mjs";
import { launchChrome } from "../tools/internal/chrome.mjs";
import { compile } from "../compiler/dist/compile-node.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findChrome() {
  for (const c of [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean))
    if (existsSync(c)) return c;
  throw new Error("no Chrome found — set PUPPETEER_EXECUTABLE_PATH");
}

const MIME = { ".html": "text/html;charset=utf-8", ".js": "text/javascript;charset=utf-8", ".json": "application/json" };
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
const browser = await launchChrome({ executablePath: findChrome(), headless: true, args: ["--no-sandbox"] });

/** Mount `source` on the DOM backend in a fresh page and run `steps` there:
 *  an async function body given `app`, `host`, `settle` and `frame()`, whose
 *  return value comes back. */
async function inPage(source, steps) {
  const r = await compile(source);
  assert.deepEqual(r.errors.map((e) => e.message), [], "the program compiles");
  const page = await browser.newPage();
  await page.setViewport({ width: 600, height: 400 });
  const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  const out = await page.evaluate(async (base, json, body, RUNTIME) => {
    const rt = await import(base + RUNTIME);
    await rt.kernelReady?.();
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;left:0;top:0;width:600px;height:400px";
    document.body.appendChild(host);
    const app = rt.renderProgram(JSON.parse(json), host, new rt.DomBackend());
    rt.settle();
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    await frame();
    const result = await new (Object.getPrototypeOf(async function () {}).constructor)("app", "host", "settle", "frame", "rt", body)(app, host, rt.settle, frame, rt);
    rt.settle(); await frame();
    return { result, problems: rt.deferralProblems(app) };
  }, BASE, JSON.stringify(r.program), steps, "/runtime/dist/engine/instantiate.js");
  await page.close();
  assert.deepEqual(errors, [], "no page errors");
  // every scenario ends with the invariant holding: nothing shown still waits,
  // and every shown element sits inside its parent's
  if (!steps.includes("/*no-invariant*/")) assert.deepEqual(out.problems, [], "the deferral invariant holds");
  return out.result;
}

const bg = `(e) => getComputedStyle(e).backgroundColor`;

await test("a view hidden at attach makes no elements; shown, it lands in its place among siblings still waiting", async () => {
  const out = await inPage(`App [ width = 300, height = 200,
    a: View [ visible = false, width = 10, height = 10, fill = #FF0000 ],
    b: View [ visible = false, width = 10, height = 10, fill = #00FF00 ],
    c: View [ width = 10, height = 10, fill = #0000FF ] ]`, `
    const bg = ${bg};
    const count = () => host.querySelectorAll("*").length;
    const before = count();
    app.b.visible = true; settle(); await frame();
    const afterB = count();
    app.a.visible = true; settle(); await frame();
    const root = host.firstElementChild;
    return { before, afterB, after: count(), order: [...root.children].map(bg) };`);
  assert.equal(out.before, 2, "only the root and the shown view have elements");
  assert.equal(out.afterB, 3, "showing one makes its element");
  assert.equal(out.after, 4);
  assert.deepEqual(out.order, ["rgb(255, 0, 0)", "rgb(0, 255, 0)", "rgb(0, 0, 255)"], "in the tree's order");
});

await test("a row its own binding hides, built inside a settle, makes no elements", async () => {
  const out = await inPage(`App [ width = 300, height = 300,
    d: Dataset { { "rows": [ { "n": 0 }, { "n": 1 }, { "n": 2 }, { "n": 3 } ] } },
    list: View [ datapath = { d.value }, layout: SimpleLayout [ axis = y ],
      View [ datapath = :rows[], width = 50, height = 10, fill = #808080, visible = { :n % 2 == 0 } ] ] ]`, `
    const rows = [...host.firstElementChild.querySelectorAll("*")].filter((e) => getComputedStyle(e).backgroundColor === "rgb(128, 128, 128)");
    return { shown: rows.length, rows: app.list.childViews.length };`);
  assert.equal(out.rows, 4, "every record has its row");
  assert.equal(out.shown, 2, "only the shown rows have elements");
});

await test("a scroll offset given to a never-shown scroller lands when it is first shown", async () => {
  const out = await inPage(`App [ width = 300, height = 200,
    pane: View [ visible = false, width = 300, height = 100, scrolls = y,
      View [ width = 300, height = 1000, fill = #EEEEEE ] ] ]`, `
    app.pane.scrollTo(300); settle(); await frame();
    app.pane.visible = true; settle(); await frame(); await frame();
    const el = [...host.querySelectorAll("*")].find((e) => e.scrollHeight > e.clientHeight + 10);
    return { model: app.pane.scrollY, dom: el ? el.scrollTop : null };`);
  assert.equal(out.dom, 300, `the element scrolled where it was sent (model ${out.model})`);
});

await test("a hidden image's natural size reaches the program, and shown it paints the image", async () => {
  const svg = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="12"><rect width="20" height="12" fill="red"/></svg>`);
  const out = await inPage(`App [ width = 300, height = 200,
    pic: Image [ visible = false, source = "${svg}" ],
    w: number = { pic.naturalWidth } ]`, `
    for (let i = 0; i < 50 && !app.pic.loaded; i++) await frame();
    settle();
    const hiddenImgs = host.querySelectorAll("img").length;
    app.pic.visible = true; settle(); await frame();
    return { w: app.w, hiddenImgs, shownImgs: host.querySelectorAll("img").length };`);
  assert.equal(out.w, 20, "the natural size arrived while hidden");
  assert.equal(out.hiddenImgs, 0, "no element while hidden");
  assert.equal(out.shownImgs, 1, "shown, the image is there");
});

// (A list's items say their place as ARIA does, aria-posinset: aria-rowindex is a
// grid row's. The annotations land after the frame — accessibility.md §5.2.)
await test("a list's rows carry their place once their pane is first shown", async () => {
  const out = await inPage(`App [ width = 300, height = 300,
    d: Dataset { { "rows": [ { "n": 0 }, { "n": 1 }, { "n": 2 } ] } },
    pane: View [ visible = false, width = 300, height = 200, scrolls = y,
      list: View [ width = 300, datapath = { d.value }, layout: SimpleLayout [ axis = y ], accessibilityRole = list, accessibilityLabel = "Rows",
        View [ datapath = :rows[], virtualize = true, width = 300, height = 20, accessibilityRole = listItem ] ] ] ]`, `
    app.pane.visible = true; settle(); await frame(); await frame();
    await new Promise((r) => setTimeout(r, 400));
    return [...host.querySelectorAll("[aria-posinset]")].map((e) => e.getAttribute("aria-posinset") + "/" + e.getAttribute("aria-setsize"));`);
  assert.deepEqual(out, ["1/3", "2/3", "3/3"], "each shown row says its place");
});

await test("a hidden stencil still masks the view that uses it", async () => {
  const svg = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="10"/></svg>`);
  const out = await inPage(`App [ width = 300, height = 200,
    stencil: Image [ visible = false, source = "${svg}", width = 20, height = 20 ],
    box: View [ width = 20, height = 20, fill = #FF0000, mask = { stencil } ] ]`, `
    for (let i = 0; i < 50 && !app.stencil.loaded; i++) await frame();
    settle(); await frame();
    const el = [...host.querySelectorAll("*")].find((e) => getComputedStyle(e).backgroundColor === "rgb(255, 0, 0)");
    const s = el ? getComputedStyle(el) : null;
    return s ? (s.maskImage || s.webkitMaskImage || "") : null;`);
  assert.ok(out && out !== "none" && out !== "", `the masked box wears the stencil (mask-image: ${out})`);
});

await test("a hidden parent brought in by a child that needs its surface takes every child, before and after it", async () => {
  const out = await inPage(`App [ width = 300, height = 200,
    panel: View [ visible = false, width = 300, height = 100, layout: SimpleLayout [ axis = y ],
      View [ width = 20, height = 10, fill = #FF0000 ],
      TextInput [ width = 100, height = 20 ],
      View [ width = 20, height = 10, fill = #0000FF ] ] ]`, `
    app.panel.visible = true; settle(); await frame();
    const fills = [...host.querySelectorAll("*")].map((e) => getComputedStyle(e).backgroundColor);
    return { red: fills.includes("rgb(255, 0, 0)"), blue: fills.includes("rgb(0, 0, 255)") };`);
  assert.equal(out.red, true, "the child before the field is drawn");
  assert.equal(out.blue, true, "the child after the field is drawn");
});

await test("rich text under a hidden parent measures without bringing the parent in; shown, it lands in its place", async () => {
  const out = await inPage(`App [ width = 400, height = 400,
    twin: Markdown [ width = 300, text = "# Title\\n\\nSome paragraph text that wraps onto more than one line at this width." ],
    panel: View [ visible = false, y = 150, width = 400, height = 200, layout: SimpleLayout [ axis = y ],
      View [ width = 20, height = 10, fill = #FF0000 ],
      md: Markdown [ width = 300, text = "# Title\\n\\nSome paragraph text that wraps onto more than one line at this width." ],
      View [ width = 20, height = 10, fill = #0000FF ] ] ]`, `
    await frame(); settle();
    const fills = () => [...host.querySelectorAll("*")].map((e) => getComputedStyle(e).backgroundColor);
    const hidden = { red: fills().includes("rgb(255, 0, 0)"), h: app.panel.md.height, twin: app.twin.height };
    app.panel.visible = true; settle(); await frame();
    const order = [...host.querySelectorAll("*")].map((e) => getComputedStyle(e).backgroundColor === "rgb(255, 0, 0)" ? "red"
      : getComputedStyle(e).backgroundColor === "rgb(0, 0, 255)" ? "blue" : e.children.length === 0 && /wraps onto/.test(e.textContent) && !app.twin.$surface.element.contains(e) ? "md" : null).filter(Boolean);
    return { hidden, order, came: rt.deferralStats().came["needed-below"] };`);
  assert.equal(out.hidden.red, false, "the hidden panel's other children made no elements");
  assert.equal(out.hidden.h, out.hidden.twin, "the hidden Markdown measured its content");
  assert.equal(out.came, 0, "nothing came in for the rich text's sake");
  assert.deepEqual(out.order, ["red", "md", "blue"], "shown, the rich text sits between its siblings");
});

await test("a field brings in a hidden parent whose own parent is hidden too: every element lands once, in its place", async () => {
  const out = await inPage(`App [ width = 300, height = 300,
    outer: View [ visible = false, width = 300, height = 200,
      panel: View [ width = 300, height = 100,
        a: View [ width = 20, height = 10, fill = #FF0000 ],
        b: View [ y = 20, width = 20, height = 10, fill = #00FF00 ],
        f: TextInput [ y = 40, width = 100, height = 20 ] ] ] ]`, `
    app.outer.visible = true; settle(); await frame();
    const panelEl = app.outer.panel.$surface.element;
    const inPanel = [...panelEl.children].map((e) => getComputedStyle(e).backgroundColor);
    const outerKids = app.outer.$surface.element.children.length;
    return { inPanel, outerKids };`);
  assert.ok(out.inPanel.includes("rgb(255, 0, 0)") && out.inPanel.includes("rgb(0, 255, 0)"), "the panel's children are in the panel's element");
  assert.equal(out.outerKids, 1, "the panel has one element, not a stray second");
});

await test("painting in a scroller not yet shown: shown, the rider rides it", async () => {
  const out = await inPage(`App [ width = 300, height = 300,
    pane: View [ visible = false, width = 300, height = 200, scrolls = y,
      View [ width = 300, height = 800, fill = #EEEEEE ] ],
    rider: View [ width = 20, height = 20, fill = #FF0000 ] ]`, `
    app.rider.paintsIn = app.pane;
    settle(); await frame();
    app.pane.visible = true; settle(); await frame();
    const paneEl = app.pane.$surface.element, riderEl = app.rider.$surface.element;
    return { inside: paneEl !== undefined && paneEl.contains(riderEl) };`);
  assert.equal(out.inside, true, "the rider's element rides inside the scroller's");
});

await test("a hidden panel of ordinary views stays unbuilt through settles and data changes: nothing comes in", async () => {
  const out = await inPage(`App [ width = 300, height = 300,
    d: Dataset { { "rows": [ { "n": 1 }, { "n": 2 } ] } },
    panel: View [ visible = false, width = 300, height = 200, datapath = { d.value },
      layout: SimpleLayout [ axis = y ],
      View [ datapath = :rows[], width = 100, height = 20, fill = #FF0000, Text [ text = { "" + :n } ] ],
      View [ width = 100, height = 20, fill = #00FF00 ] ] ]`, `
    const before = rt.deferralStats();
    const els = () => host.querySelectorAll("*").length;
    const e0 = els();
    app.d.value = { rows: [ { n: 1 }, { n: 2 }, { n: 3 } ] }; settle(); await frame();
    const after = rt.deferralStats();
    const came = Object.values(after.came).reduce((a, b) => a + b, 0) - Object.values(before.came).reduce((a, b) => a + b, 0);
    return { e0, e1: els(), came };`);
  assert.equal(out.came, 0, "no waiting view came in");
  assert.equal(out.e1, out.e0, "no element was made for the hidden panel's new row");
});

await test("a row added inside a panel shown once and hidden since waits until the panel shows again", async () => {
  const out = await inPage(`App [ width = 300, height = 300,
    d: Dataset { { "rows": [ { "n": 1 } ] } },
    panel: View [ width = 300, height = 200, datapath = { d.value },
      layout: SimpleLayout [ axis = y ],
      View [ datapath = :rows[], width = 100, height = 20, fill = #FF0000 ] ] ]`, `
    const reds = () => [...host.querySelectorAll("*")].filter((e) => getComputedStyle(e).backgroundColor === "rgb(255, 0, 0)").length;
    const shownFirst = reds();
    app.panel.visible = false; settle(); await frame();
    const before = rt.deferralStats().hiddenCame;
    app.d.value = { rows: [ { n: 1 }, { n: 2 } ] }; settle(); await frame();
    const whileHidden = reds();
    const cameHidden = rt.deferralStats().hiddenCame - before;
    app.panel.visible = true; settle(); await frame();
    return { shownFirst, whileHidden, cameHidden, shownAgain: reds() };`);
  assert.equal(out.shownFirst, 1, "the first row is drawn while the panel is shown");
  assert.equal(out.cameHidden, 0, "nothing came in while the panel was hidden");
  assert.equal(out.whileHidden, 1, "the new row made no element while the panel was hidden");
  assert.equal(out.shownAgain, 2, "shown again, the new row is there");
});

await test("a row before a row that needs its surface while hidden lands on the parent that one brought in", async () => {
  // the replicator attaches last to first: the field's row brings the waiting
  // list in, and the rows before it attach to the list's real surface
  const out = await inPage(`App [ width = 300, height = 200, on: boolean = false,
    d: Dataset { { "rows": [] } },
    list: View [ visible = { app.on }, datapath = { d.value }, layout: SimpleLayout [ axis = y ],
      View [ datapath = :rows[], width = 100, height = 20,
        classFor = { :f ? FieldRow : PlainRow } ] ] ]
    class PlainRow extends View [ fill = #FF0000 ]
    class FieldRow extends View [ TextInput [ width = 80 ] ]`, `
    app.d.value = { rows: [ { f: false }, { f: true } ] }; settle(); await frame();
    app.on = true; settle(); await frame();
    return [...host.querySelectorAll("*")].filter((e) => getComputedStyle(e).backgroundColor === "rgb(255, 0, 0)").length;`);
  assert.equal(out, 1, "the plain row is drawn");
});

await test("the invariant check names a shown view left waiting", async () => {
  const out = await inPage(`App [ width = 300, height = 200,
    box: View [ width = 50, height = 50, fill = #FF0000 ] ]`, `
    /*no-invariant*/
    // corrupt it on purpose: put the shown view back on a stand-in (the engine: take its surface away)
    if (typeof app.box.$h === "number") (await import(location.origin + "/runtime/dist/engine/host.js")).RD.drop(app.box.$h);
    else app.box.$surface = new (await import(location.origin + "/runtime/dist/deferred-surface.js")).DeferredSurface();
    return rt.deferralProblems(app);`);
  assert.equal(out.length, 1, "one problem reported");
  assert.match(out[0], /shown, still waiting/);
});

await test("focus and hits on a view never shown are as for any hidden view", async () => {
  const out = await inPage(`App [ width = 300, height = 200,
    focusOver() { Focus.focus(over) },
    under: View [ width = 100, height = 100, fill = #0000FF, onClick() { } ],
    over: View [ visible = false, width = 100, height = 100, fill = #FF0000, focusable = true, onClick() { } ] ]`, `
    let threw = null;
    try { app.focusOver(); settle(); } catch (e) { threw = String(e); }
    const hit = app.viewAt(50, 50);
    return { threw, hit: hit === app.under };`);
  assert.equal(out.threw, null, "focusing it does not throw");
  assert.equal(out.hit, true, "a point over a hidden view hits what is under it");
});

// Every View subclass that overrides $attach passes on the sibling it lands
// before: Text, TextInput, Image and media once dropped it, so a field that
// `exists` brought in painted over the views declared after it (a search
// field over its magnifier, 2026-10-25).
await test("a text, a field and an image that exists brings in each land before the siblings declared after them", async () => {
  const out = await inPage(`App [ width = 300, height = 200, open: boolean = false,
    Text [ exists = { app.open }, text = "t" ],
    View [ width = 10, height = 10, fill = #FF0000 ],
    TextInput [ exists = { app.open }, accessibilityLabel = "f", width = 60 ],
    View [ width = 10, height = 10, fill = #00FF00 ],
    Image [ exists = { app.open }, width = 10, height = 10 ],
    View [ width = 10, height = 10, fill = #0000FF ] ]`, `
    app.open = true; settle(); await frame();
    const kind = (e) => e.querySelector("input") ? "field" : e.textContent === "t" ? "text"
      : ({ "rgb(255, 0, 0)": "red", "rgb(0, 255, 0)": "green", "rgb(0, 0, 255)": "blue" })[getComputedStyle(e).backgroundColor] ?? "image";
    return [...host.firstElementChild.children].map(kind);`);
  assert.deepEqual(out, ["text", "red", "field", "green", "image", "blue"], "in the tree's order");
});

await test("hideScrollbars: a scroller that hides its bar still scrolls; one that does not keeps the platform's bar", async () => {
  const out = await inPage(`App [ width = 300, height = 200, hide: boolean = true,
    strip: View [ width = 200, height = 40, scrolls = x, hideScrollbars = { app.hide },
      View [ width = 800, height = 40, fill = #FF0000 ] ],
    pane: View [ y = 50, width = 200, height = 100, scrolls = y,
      View [ width = 200, height = 600, fill = #00FF00 ] ] ]`, `
    const els = [...host.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1);
    const strip = els.find((e) => e.scrollWidth > e.clientWidth + 1), pane = els.find((e) => e.scrollHeight > e.clientHeight + 1);
    const hidden = getComputedStyle(strip).scrollbarWidth, other = getComputedStyle(pane).scrollbarWidth;
    strip.scrollLeft = 100;
    const scrolled = strip.scrollLeft;
    app.hide = false; settle(); await frame();
    return { hidden, other, scrolled, shown: getComputedStyle(strip).scrollbarWidth };`);
  assert.equal(out.hidden, "none", "the strip draws no bar");
  assert.equal(out.other, "auto", "a pane that does not ask keeps the platform's bar");
  assert.equal(out.scrolled, 100, "and the strip still scrolls");
  assert.equal(out.shown, "auto", "turned off again, the bar is back");
});

// A GATE CLOSING WHILE VIEWS COME IN. Bringing a waiting view in pushes its state,
// and attaching a list's new rows runs theirs; either can close a gate above them
// (an `exists` turning false: Pagemap functional run 1's page panel, when a second
// page was taken in hand). The view or rows then have no parent left to come in
// to, and nothing more happens to them: no throw, nothing finished outside the tree.
await test("a parent torn down while a waiting view comes in, or while new rows attach, ends quietly", async () => {
  const out = await inPage(`App [ width = 300, height = 200, n: number = 1,
    panel: View [ width = 200, height = 100,
        inner: View [ visible = false, width = 10, height = 10, fill = #FF0000 ] ],
    items: Dataset [ schema = [ rows[]: Item ], contents = { ({ rows: [...Array(app.n).keys()].map((i) => ({ k: i })) }) } ],
    host2: View [ y = 120, width = 200, height = 60,
        list: View [ datapath = { app.items.value }, layout: SimpleLayout [ axis = y ],
            Row [ datapath = :rows[] ] ] ] ]
schema Item [ k: number ]
class Row [ height = 10, marker: boolean = true, tip: Text [ text = { "row " + (:k ?? 0) } ] ]`, `
    // (the engine has no per-view flush or attach to hook: there the parents go in the same update
    // as the view coming in and the new rows)
    if (typeof app.panel.inner.$flush !== "function") {
      app.panel.inner.visible = true; app.panel.discard(); settle(); await frame();
      app.n = 4; app.host2.discard(); settle(); await frame();
      return { panelGone: app.panel === undefined || app.panel.parent === null, hostGone: app.host2 === undefined || app.host2.parent === null };
    }
    // one: the waiting view's flush takes its parent away
    const inner = app.panel.inner;
    const flush = inner.$flush.bind(inner);
    inner.$flush = (s) => { flush(s); app.panel.discard(); };
    inner.visible = true; settle(); await frame();
    // two: the first new row's attach takes the list's parent away
    const attach = rt.View.prototype.$attach;
    let once = false;
    rt.View.prototype.$attach = function (...a) {
      const r = attach.apply(this, a);
      if (!once && this.marker === true) { once = true; app.host2.discard(); }
      return r;
    };
    try { app.n = 4; settle(); await frame(); } finally { rt.View.prototype.$attach = attach; }
    return { panelGone: app.panel === undefined || app.panel.parent === null, hostGone: app.host2 === undefined || app.host2.parent === null };`);
  assert.deepEqual(out, { panelGone: true, hostGone: true });
});

await test("a dialog painting in the overlay layer stays in it when a menu opened from it raises the layer", async () => {
  const out = await inPage(`App [ width = 600, height = 400,
    m: Menu [ items = { [ ({ id: "a", label: "Alpha" }) ] } ],
    d: Dialog [ title = "T", message = "M", buttons = { [ ({ id: "ok", label: "OK", default: true }) ] },
        b: Button [ label = "More", menu = { app.m } ] ] ]`, `
    app.d.open(); settle(); await frame(); await frame();
    app.m.openFor(app.d._col.content.b); settle(); await frame(); await frame();
    const menu = host.querySelector("[role=menu]"), dialog = host.querySelector("[role=dialog]");
    return { sameParent: menu.parentElement.parentElement === dialog.parentElement || menu.parentElement === dialog.parentElement,
             menuAfter: !!(dialog.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING) };`);
  assert.equal(out.sameParent, true, "the dialog is still in the layer the menu paints in");
  assert.equal(out.menuAfter, true, "and the menu comes after it, so it paints above");
});

await test("rows of one class each show their own corner radius when it is a list of four, from the first show", async () => {
  // (a row's element is its class's first row's, cloned: a value of several lengths was taken for
  // the first row's when its first length matched)
  const out = await inPage(`App [ width = 400, height = 120, pick: number = 1,
    rows: Dataset [ contents = { { r: [ { i: 0 }, { i: 1 }, { i: 2 } ] } } ],
    strip: View [ datapath = { app.rows.value }, Cell [ datapath = :r[] ] ] ]
class Cell [ width = 100, height = 40, y = 20, x = { 20 + 110 * (:i ?? 0) },
    on: boolean = { app.pick == :i }, _first: boolean = { (:i ?? 0) == 0 },
    fill = 0x334488, cornerRadius = { this.on ? [20, 20, 20, 20] : this._first ? [20, 4, 4, 20] : [4, 4, 4, 4] } ]`, `
    await frame(); await frame();
    return [...host.querySelectorAll(".dk")].map((e) => getComputedStyle(e).borderRadius).filter((r) => r !== "0px");`);
  assert.deepEqual(out, ["20px 4px 4px 20px", "20px", "4px"]);
});

await test("a document not shown has no height at no width, is measured at the first width it has, and not again until it is shown", async () => {
  const seen = await inPage(`App [ width = 600, height = 400, w: number = 0, on: boolean = false,
      p: View [ width = { app.w }, visible = { app.on }, d: Markdown [ width = { parent.width }, text = "${"some words that go on ".repeat(12)}" ] ],
      by: View [ width = 10, height = { app.p.d.height } ] ]`, `
    const at = () => [app.p.d.height, app.by.height], out = [at()];
    for (const w of [350, 200]) { app.w = w; settle(); await frame(); out.push(at()); }
    app.on = true; settle(); await frame(); out.push(at());
    return out;`);
  assert.deepEqual(seen[0], [0, 0]);
  assert.ok(seen[1][0] > 40, JSON.stringify(seen));
  assert.deepEqual(seen[2], seen[1], "a resize lays out nothing that is not seen");
  assert.ok(seen[3][0] > seen[2][0], "shown, it is as tall as it is at its width now: " + JSON.stringify(seen));
  for (const [d, by] of seen) assert.equal(by, d, "what is sized from it follows");
});

await test("a text that had a shadow follows its style after it, as one that never had: size, weight, color, no shadow", async () => {
  const seen = await inPage(`App [ width = 300, height = 200, n: number = 0,
      a: Text [ text = "File", fontSize = { app.n == 1 ? 14 : app.n == 2 ? 11 : 12 }, fontWeight = { app.n == 3 ? "bold" : "regular" },
          textColor = { app.n == 3 ? 0xFF0000 : 0x000000 }, textShadow = { app.n == 1 ? Shadow(0, 1, 3, 0x00000073) : null } ] ]`, `
    const el = [...host.querySelectorAll("*")].find((e) => e.childElementCount === 0 && e.textContent === "File"), out = [];
    for (const n of [0, 1, 2, 3]) { app.n = n; settle(); await frame(); const c = getComputedStyle(el); out.push([c.fontSize, c.fontWeight, c.color, c.textShadow === "none"]); }
    return out;`);
  assert.deepEqual(seen, [["12px", "400", "rgb(0, 0, 0)", true], ["14px", "400", "rgb(0, 0, 0)", false],
    ["11px", "400", "rgb(0, 0, 0)", true], ["12px", "700", "rgb(255, 0, 0)", true]]);
});

await browser.close();
server.close();
summarize("deferred-dom");
