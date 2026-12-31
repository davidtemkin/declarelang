// Overlays (planes.md §3, §8, §9, §11): what a press or a scroll aimed past an open
// overlay does, by kind; the layer an overlay opens in — a Window's own, else the
// App's; a window's modality and keyboard claim kept to that window; a menu kept on
// the App through a turned window; one Esc per overlay. Headless: the library
// compiled, instantiated in Node, pressed through the router's own outside walk.

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate } from "../runtime/dist/instantiate.js";
import { settle, provideMeasurer, Focus, Keys, deliverKeys } from "../runtime/dist/index.js";
import { pressOutside, scrollOutside } from "../runtime/dist/outside.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";
import { linkIslandTenant } from "../runtime/dist/island.js";
import { hostValuesFor } from "../runtime/dist/boundary.js";
import { Clock, setClock } from "../runtime/dist/animate.js";

provideMeasurer(approximateMeasurer());

// views compared by identity: a failing assert.equal on a live view prints its
// whole graph, which on a linked program is too large to finish printing
const same = (a, b, msg) => assert.ok(a === b, msg);
const differ = (a, b, msg) => assert.ok(a !== b, msg);

const KEY = (key) => ({ key, shift: false, ctrl: false, alt: false, meta: false, repeat: false, code: key });

async function boot(src) {
  const b = await compileProgram(src, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  Focus.reset();
  const app = instantiate(b.program);
  settle();
  Focus.setRoot(app);
  return app;
}

const KINDS = `App [ width = 600, height = 400,
    heard: string = "", lit: number = 0,
    target: Button [ x = 500, y = 350, label = "Elsewhere", onClick() { app.heard = "pressed" },
        glow: boolean = { this.hovered || this.pressed }, trackChanges = ["glow"], onChange(e: ChangeEvent) { if (this.glow) app.lit = app.lit + 1 } ],
    opener1: Button [ x = 20, y = 20, label = "Anchor" ],
    pop: Popover [ anchorTo = { app.opener1 }, Text [ text = "a popover" ] ],
    dlg: Dialog [ title = "A dialog" ],
    sheet: Sheet [ Text [ text = "a sheet" ] ],
    toast: Toast [ ],
    menu: Menu [ items = { [ ({ id: "a", label: "A" }) ] } ]
    ]`;

await test("a press outside an open menu: closed and no further, or on to what was pressed, as the theme's menuPressStyle says; a menu may say for itself", async () => {
  const src = (theme, own) => KINDS.replace("App [ ", `App [ ${theme} `).replace("menu: Menu [ ", `menu: Menu [ ${own} `);
  for (const [theme, own, goesOn] of [["", "", false], ["theme: SanFrancisco [ menuPressStyle = \"dismissAndDeliver\" ],", "", true], ["", "pressPolicy = \"dismissAndDeliver\",", true], ["theme: SanFrancisco [ menuPressStyle = \"dismissAndDeliver\" ],", "pressPolicy = \"dismiss\",", false]]) {
    const app = await boot(src(theme, own));
    app.menu.openFor(app.opener1); settle(); settle();
    assert.equal(pressOutside(app, 520, 360), !goesOn, theme + own); settle();
    assert.equal(app.menu.visible, false, "closed either way");
    app.discard();
  }
});

await test("what an open overlay would swallow a press on is neither hovered nor pressed; what gets the press is both", async () => {
  const at = (app, down) => { app.pointerX = 520; app.pointerY = 360; app.pointerHovering = true; app.pointerDown = down; settle(); };
  for (const [kind, swallowed] of [["menu", true], ["dlg", true], ["sheet", true], ["pop", false], ["toast", false]]) {
    const app = await boot(KINDS);
    at(app, false); assert.equal(app.target.hovered, true, "nothing open");
    if (kind === "toast") app.toast.say?.("Saved"); else if (kind === "menu" || kind === "pop") app[kind].openFor(app.opener1); else app[kind].open();
    settle(); settle();
    assert.equal(app.target.hovered, !swallowed, `${kind}: hovered`);
    // (the press as the router hears it: the overlay first, which a menu's closing answers)
    app.lit = 0;
    pressOutside(app, 520, 360); settle(); at(app, true);
    if (swallowed) assert.equal(app.lit, 0, `${kind}: it does not light up for a moment as the overlay closes`);
    assert.equal(app.target.pressed, !swallowed, `${kind}: pressed`);
    at(app, false); if (kind === "menu") assert.equal(app.target.hovered, true, "closed, and let go: it would answer now");
    app.discard();
  }
});

await test("a popover given a width gives it to its content: a child at 100% fills it (Venue run 37's collapsed sign-in form)", async () => {
  const app = await boot(`App [ width = 900, height = 600,
    b: Button [ x = 20, y = 20, label = "Open" ],
    sized: Popover [ width = 380, form: View [ width = 100%, height = 30 ] ],
    own: Popover [ View [ width = 200, height = 20 ] ] ]`);
  app.sized.openFor(app.b); settle(); settle();
  assert.equal(app.sized.width, 380);
  assert.equal(app.sized.form.width, 380 - 28, "the content has the popover's width, less its padding");
  app.sized.close(); settle();
  app.own.openFor(app.b); settle(); settle();
  assert.equal(app.own.width, 200 + 28, "with no width, the popover is as wide as what it holds");
});

await test("a press outside: a popover closes and the press goes on; a dialog holds it; a menu closes and swallows it; a toast lets it by", async () => {
  const app = await boot(KINDS);
  app.pop.openFor(app.opener1); settle();
  assert.equal(pressOutside(app, 520, 360), false, "a popover lets the press go on");
  settle();
  assert.equal(app.pop.visible, false, "…and closes");

  app.dlg.notice("Saved", "It is saved."); settle();
  assert.equal(pressOutside(app, 520, 360), true, "a dialog holds the press back");
  settle();
  assert.equal(app.dlg.visible, true, "…and stays open");
  app.dlg.close(); settle();

  app.menu.openFor(app.opener1); settle();
  assert.equal(pressOutside(app, 520, 360), true, "a menu swallows the press — the Mac rule");
  settle();
  assert.equal(app.menu.visible, false, "…and closes");

  app.toast.say("Copied", null); settle();
  assert.equal(pressOutside(app, 520, 360), false, "a toast is not in the way");
  assert.equal(app.toast.visible, true, "…and stays");
  app.toast.close(); settle();
});

await test("a closing overlay takes no presses on itself: through its closing motion they reach what is beneath (Presentify run 9)", async () => {
  const app = await boot(`App [ width = 600, height = 400, under: Button [ x = 100, y = 60, width = 300, height = 200, label = "Under" ],
    b: Button [ x = 200, y = 10, label = "Anchor" ], pop: Popover [ View [ width = 120, height = 60 ] ] ]`);
  let n = 40; const over = () => { app.pointerX = app.pop.x + ++n; app.pointerY = app.pop.y + 30; app.pointerHovering = true; settle(); return app.under.hovered; };
  app.pop.openFor(app.b); settle(); settle();
  assert.equal(over(), false, "open: it takes its own presses");
  app.pop.close(); settle();
  assert.equal(app.pop.exiting, true, "still drawn while its closing motion runs");
  assert.equal(over(), true, "…and what is beneath answers meanwhile");
  app.discard();
});

await test("closing an overlay closes what was opened from inside it: declared in it, or opened for a view in it; a toast and an unrelated one stay", async () => {
  const app = await boot(`App [ width = 800, height = 600, far: Button [ x = 700, label = "Far" ],
    dlg: Dialog [ title = "Edit", b: Button [ label = "More" ], own: Popover [ Text [ text = "declared in it" ] ] ],
    menu: Menu [ items = { [{ id: "a", label: "A" }] } ], other: Popover [ Text [ text = "elsewhere" ] ], toast: Toast [ ] ]`);
  const all = () => ["dlg", "menu", "other", "toast"].filter((n) => app[n].visible).join() + (app.dlg.own.visible ? ",own" : "");
  app.other.openFor(app.far); app.dlg.open(); settle(); app.dlg.own.openFor(app.dlg.b); app.menu.openFor(app.dlg.b); app.toast.say("Saved"); settle();
  assert.equal(all(), "dlg,menu,other,toast,own");
  app.dlg.close(); settle(); assert.equal(all(), "other,toast");
  app.dlg.open(); settle(); app.menu.openFor(app.dlg.b); settle(); app.dlg.visible = false; settle(); assert.equal(all(), "other,toast", "closed by its state too");
  app.discard();
});

await test("a popover opened plainly after it was opened for a view is at its own anchor, and for no view", async () => {
  const app = await boot(`App [ width = 600, height = 400, a: Button [ x = 20, y = 20, label = "A" ], b: Button [ x = 400, y = 20, label = "B" ],
    p: Popover [ anchorTo = { app.a }, Text [ text = "hi" ] ] ]`);
  app.p.open(); settle(); const own = app.p.x; app.p.close(); settle();
  app.p.openFor(app.b); settle(); same(app.p.opener, app.b); assert.ok(app.p.x > own + 100, "at the view it was opened for"); app.p.close(); settle();
  app.p.open(); settle(); same(app.p.opener, null); assert.equal(app.p.x, own);
  app.discard();
});

await test("a dialog opened with words of its own says them for that opening; opened plainly it is as declared", async () => {
  const app = await boot(`App [ width = 600, height = 400, on: boolean = false, d: Dialog [ title = "Rename", message = "A new name" ] ]`);
  app.d.ask("Delete?", "No way back.", () => {}); settle(); assert.equal(app.d.title, "Delete?"); assert.equal(app.d.buttons.length, 3);
  app.d.close(); settle(); assert.equal(app.d.title, "Delete?", "it keeps its words on its way out");
  app.d.open(); settle(); assert.deepEqual([app.d.title, app.d.message, app.d.buttons], ["Rename", "A new name", null]);
  app.d.close(); settle(); app.d.notice("Done", ""); settle(); app.d.close(); settle(); app.d.visible = true; settle(); assert.equal(app.d.title, "Rename", "opened by its state too");
  app.discard();
});

await test("an accordion's pane and a disclosure slide by their content's own exit: open at the start, turned round midway, no part of the interface as they shut", async () => {
  let at = 1000, next = null;
  setClock(new Clock({ now: () => at, request: (f) => { next = f; return 1; }, cancel: () => { next = null; } }));
  const run = (n) => { for (let i = 0; i < n; i++) { at += 16; const f = next; next = null; f?.(at); settle(); } };
  try {
    const app = await boot(`App [ width = 400, height = 600, tall: boolean = false,
    acc: Accordion [ width = 300,
        a: AccordionPane [ label = "One", initiallyOpen = true, View [ width = 100%, height = 120 ] ],
        b: AccordionPane [ label = "Two", View [ width = 100%, height = { app.tall ? 160 : 80 } ] ] ],
    d: Disclosure [ y = 400, width = 300, label = "More", View [ width = 100%, height = 60 ] ] ]`);
    const { a, b } = app.acc, head = a._header.height;
    assert.equal(a.height, head + 120, "open from the first frame"); assert.equal(b.height, head);
    app.acc.value = "Two"; settle(); run(6);
    assert.ok(a.height > head && a.height < head + 120, `the first sliding shut: ${a.height}`);
    assert.ok(b.height > head && b.height < head + 80, `the second sliding open: ${b.height}`);
    assert.equal(a._body.visible, false); assert.equal(a._body.exiting, true, "asked away, and still going");
    const mid = a.height; app.acc.value = "One"; settle();
    assert.ok(Math.abs(a.height - mid) < 1, "turned round where it is"); assert.equal(a._body.exiting, false);
    run(120); assert.equal(a.height, head + 120); assert.equal(b.height, head); assert.equal(b._body.visible, false);
    app.acc.value = "Two"; settle(); run(120); app.tall = true; settle();
    assert.equal(b.height, head + 160, "an open one is as tall as what it holds, at once");
    const d = app.d, line = d._line.height; assert.equal(d.height, line);
    d.toggle(); settle(); run(120); assert.equal(d.height, line + d._body.height); assert.ok(d._body.height >= 60);
    d.toggle(); settle(); run(120); assert.equal(d.height, line); assert.equal(d._body.visible, false);
    app.discard();
  } finally { setClock(new Clock()); }
});

await test("a Tree's rows slide in and out with their branch, turned round midway; for less motion they are there at once", async () => {
  let at = 1000, next = null; setClock(new Clock({ now: () => at, request: (f) => { next = f; return 1; }, cancel: () => { next = null; } }));
  const run = (n) => { for (let i = 0; i < n; i++) { at += 16; const f = next; next = null; f?.(at); settle(); } };
  const src = (theme) => `App [ width = 400, height = 600, ${theme} t: Tree [ expanded = [], items = { [{ id: "a", label: "A", children: [{ id: "b", label: "B" }, { id: "c", label: "C" }] }, { id: "d", label: "D" }] } ] ]`;
  try {
    const app = await boot(src("")), h = app.t.height / 2, last = () => app.t._list.childViews.find((r) => r.rowId === "d" && !r.exiting).y;
    assert.equal(last(), h, "the rows there at the start are whole");
    app.t.toggle("a"); settle(); run(5); assert.ok(last() > h && last() < 3 * h, `opening: ${last()}`);
    const mid = last(); app.t.toggle("a"); settle(); assert.ok(Math.abs(last() - mid) < 1, "turned round where it is"); assert.equal(app.t._rowAt(1).rowId, "d", "a row on its way out is no row to the keys");
    run(120); assert.equal(last(), h); assert.equal(app.t._list.childViews.filter((r) => r.rowId).length, 2);
    app.t.toggle("a"); settle(); run(120); assert.equal(last(), 3 * h); app.discard();
    const calm = await boot(src("theme: SanFrancisco [ reduceMotion = true ],")); calm.t.toggle("a"); settle(); assert.equal(calm.t.height, 4 * h); calm.discard();
  } finally { setClock(new Clock()); }
});

await test("for less motion an overlay is there at once, and gone at once", async () => {
  for (const [name, body, open] of [["Dialog", 'title = "T"', (v) => v.open()], ["Sheet", 'Text [ text = "t" ]', (v) => v.open()], ["Popover", 'Text [ text = "t" ]', (v) => v.open()], ["Toast", "", (v) => v.say("hi")]]) {
    const app = await boot(`App [ width = 900, height = 700, theme: SanFrancisco [ reduceMotion = true ], it: ${name} [ ${body} ] ]`);
    open(app.it); settle(); assert.equal(app.it.openT, 1, `${name} opens at once`);
    app.it.close(); settle(); assert.equal(app.it.visible || app.it.exiting, false, `${name} closes at once`); app.discard();
  }
});

await test("a sheet square at the corners has corners of 0, never less", async () => {
  const app = await boot(`App [ width = 1200, height = 800, theme: SanFrancisco [ sheetCornerRadius = 0 ], s: Sheet [ edge = "bottom", Text [ text = "x" ] ] ]`);
  app.s.open(); settle(); const r = app.s.cornerRadius;
  assert.ok((typeof r === "number" ? [r] : [...r]).every((n) => n >= 0), String(r)); app.discard();
});

await test("a DataGrid's columns slide to their places when a header is dropped, header and cells; for less motion they are there at once", async () => {
  let at = 1000, next = null; setClock(new Clock({ now: () => at, request: (f) => { next = f; return 1; }, cancel: () => { next = null; } }));
  const run = (n) => { for (let i = 0; i < n; i++) { at += 16; const f = next; next = null; f?.(at); settle(); } };
  const src = (theme) => `App [ width = 600, height = 400, ${theme} g: DataGrid [ width = 500, height = 200, items = { [{ id: 1, a: "x", b: "y", c: "z" }] }, columns = { [{ id: "a", width: 100 }, { id: "b", width: 100 }, { id: "c", width: 100 }] } ] ]`;
  const head = (g, id) => g._hdr.childViews.find((v) => v.colid === id).x, cell = (g, id) => g.body.childViews.find((r) => r._isGridRow)._cells.childViews.find((c) => c._fld === id).x;
  const drop = (g) => { g._letGo("a", 170); g._dropAt = 2; g._commitDrop("a"); settle(); };
  try {
    const app = await boot(src("")), g = app.g; drop(g);
    assert.deepEqual([head(g, "a"), cell(g, "a"), head(g, "b")], [170, 0, 100], "from where each was");
    run(6); assert.ok(head(g, "a") < 170 && head(g, "a") > 100 && cell(g, "a") > 0 && cell(g, "a") < 100 && cell(g, "b") < 100 && cell(g, "b") > 0, "on the way");
    run(120); assert.deepEqual(["a", "b", "c"].map((id) => [head(g, id), cell(g, id)]), [[100, 100], [0, 0], [200, 200]]); assert.equal(g._was, null); app.discard();
    const calm = await boot(src("theme: SanFrancisco [ reduceMotion = true ],")); drop(calm.g); assert.deepEqual([head(calm.g, "a"), cell(calm.g, "b")], [100, 0]); calm.discard();
  } finally { setClock(new Clock()); }
});

await test("for a person who asks for less motion the controls land at once, under a brand's own durations too", async () => {
  let next = null; setClock(new Clock({ now: () => 1000, request: (f) => { next = f; return 1; }, cancel: () => { next = null; } }));
  try {
    const app = await boot(`class Slow extends SanFrancisco [ motionGentleDuration = 900, motionSnappyDuration = 900 ]
App [ width = 400, height = 600, theme: Slow [ reduceMotion = true ], pick: object = { "a" },
    d: Disclosure [ width = 300, label = "More", View [ width = 100%, height = 60 ] ],
    s: Segmented [ y = 200, items = { [{ id: "a", label: "A" }, { id: "b", label: "B" }] }, value <-> app.pick ],
    w: Switch [ y = 300, label = "On" ] ]`);
    const line = app.d.height; app.d.toggle(); settle();
    assert.equal(app.d.height, line + app.d._body.height); assert.ok(app.d.height > line);
    app.d.toggle(); settle(); assert.equal(app.d.height, line); assert.equal(app.d._body.visible, false);
    app.pick = "b"; settle(); assert.equal(app.s._lane, 1);
    app.w.checked = true; settle(); assert.equal(app.w._track._thumb.x, app.w._restX(true));
    app.discard();
  } finally { setClock(new Clock()); }
});

await test("a combobox's open list is suggestions, not a menu: a press elsewhere closes it and goes on", async () => {
  const app = await boot(`App [ width = 600, height = 400,
    c: Combobox [ x = 20, y = 20, width = 200, items = { ["Canada", "Cambodia"] } ] ]`);
  app.c.open(); settle();
  assert.equal(app.c.listShown(), true);
  assert.equal(pressOutside(app, 520, 360), false, "the press goes on to what was pressed");
  settle();
  assert.equal(app.c.listShown(), false, "…and the list closes");
});

await test("a combobox's list stays against its field as typing shortens it and grows it, above the field or below", async () => {
  for (const y of [350, 20]) {
    const app = await boot(`App [ width = 600, height = 400,
      c: Combobox [ x = 20, y = ${y}, width = 200, items = { ["Austria", "Brazil", "Canada", "France", "Germany", "Japan", "Kenya"] } ] ]`);
    Focus.focus(app.c._entry); app.c.open(); settle();
    const l = app.c.list, gap = () => Math.round(y === 350 ? 350 - (l.y + l.height) : l.y - (20 + app.c.height)), first = gap(), tall = l.height;
    assert.ok(first >= 0 && first < 12, `opened against it: ${first}`);
    app.c._entry.commit("an"); settle(); assert.ok(l.height < tall, "shorter"); assert.equal(gap(), first, "shortened");
    app.c._entry.commit(""); settle(); assert.equal(l.height, tall); assert.equal(gap(), first, "grown again");
    app.discard();
  }
});

await test("an overlay's open and close work is its own: a use site's trackChanges, onChange and onInit, written for its own ends, leave it opening, closing, and open from the start", async () => {
  const app = await boot(`App [ width = 600, height = 400, seen: number = 0, inits: number = 0, startOpen: boolean = true,
    opener1: Button [ x = 20, y = 20, label = "Anchor" ],
    pop: Popover [ anchorTo = { app.opener1 }, note: string = "",
        trackChanges = ["note"], onChange() { app.seen = app.seen + 1 }, onInit() { app.inits = app.inits + 1 },
        Text [ text = "a popover" ] ],
    early: Sheet [ visible = { app.startOpen }, commit(open: boolean) { app.startOpen = open }, onInit() { app.inits = app.inits + 1 }, Text [ text = "open at start" ] ]
    ]`);
  await new Promise((r) => setTimeout(r, 0)); settle();
  assert.equal(app.inits, 2, "the use sites' own onInit ran");
  assert.equal(app.early.visible, true, "an overlay shown from the start opened, its own onInit notwithstanding");
  app.pop.openFor(app.opener1); settle();
  assert.equal(app.pop.visible, true, "show() opens it, its own trackChanges and onChange notwithstanding");
  app.pop.note = "x"; settle();
  assert.equal(app.seen, 1, "the use site's onChange hears its own attribute");
  app.pop.close(); settle();
  assert.equal(app.pop.visible, false, "close() closes it");
  app.early.close(); settle();
  assert.equal(app.early.visible, false, "and the one open from the start closes through its state");
  await new Promise((r) => setTimeout(r, 50)); settle();
});

await test("a scroll outside: a sheet holds it back; a popover lets it by", async () => {
  const app = await boot(KINDS);
  app.sheet.open(); settle();
  assert.equal(scrollOutside(app, 10, 10), true, "nothing behind a sheet scrolls");
  app.sheet.close(); settle();
  app.pop.openFor(app.opener1); settle();
  assert.equal(scrollOutside(app, 520, 360), false, "a popover leaves scrolling alone");
  app.pop.close(); settle();
});

// The router hands the walk the press where the browser reports it — the window
// point — with the root point beside it. A root point read as the window
// point, on a scrolled page, fell past the window's foot: a press low in a
// drawer dismissed the drawer (iPhone, 2026-10-25).
await test("on a scrolled page, a press inside an open drawer is inside it, however far the page has scrolled", async () => {
  let cb = null, last = 0;
  const sched = { now: () => last, request(fn) { cb = fn; return 1; }, cancel() { cb = null; } };
  const frames = (n) => { for (let i = 0; i < n; i++) { const fn = cb; cb = null; last = last + 16; if (fn) fn(last); settle(); } };
  setClock(new Clock(sched));
  try {
    const app = await boot(`App [ width = 390, height = 800, scrolls = y,
    View [ width = 100%, height = 3000 ],
    nav: Sheet [ edge = "start", Text [ text = "a drawer" ] ]
    ]`);
    app.hostWidth = 390; app.hostHeight = 800; settle();
    app.nav.open(); settle(); frames(120);
    app.scrollY = 1500; settle();
    assert.equal(pressOutside(app, 100, 600, 100, 1500 + 600), false, "a press low in the drawer is the drawer's");
    settle();
    assert.equal(app.nav.visible, true, "…and leaves it open");
    assert.equal(pressOutside(app, 360, 600, 360, 1500 + 600), true, "past its edge, a press is outside it");
    settle();
    assert.equal(app.nav.visible, false, "…and dismisses it");
  } finally {
    setClock(new Clock());
  }
});

await test("one Esc closes the top overlay and reaches no Keys member of the program; the next reaches it", async () => {
  const app = await boot(`App [ width = 600, height = 400,
    escs: number = 0,
    keys: KeyListener [ onKeyDown(e: KeyEvent) { if (e.key == "Escape") app.escs = app.escs + 1 } ],
    opener1: Button [ x = 20, y = 20, label = "Anchor" ],
    dlg: Dialog [ title = "Outer", Button [ label = "Inner" ] ],
    pop: Popover [ anchorTo = { app.opener1 }, Button [ label = "In the popover" ] ]
    ]`);
  app.dlg.open(); settle();
  app.pop.openFor(app.opener1); settle();
  Keys.keyDown(KEY("Escape")); Keys.keyUp(KEY("Escape")); settle();
  assert.equal(app.pop.visible, false, "the popover, opened last, closes");
  assert.equal(app.dlg.visible, true, "the dialog under it stays");
  assert.equal(app.escs, 0, "the program's own Esc does not run");
  Keys.keyDown(KEY("Escape")); Keys.keyUp(KEY("Escape")); settle();
  assert.equal(app.dlg.visible, false, "the next Esc closes the dialog");
  assert.equal(app.escs, 0);
  Keys.keyDown(KEY("Escape")); Keys.keyUp(KEY("Escape")); settle();
  assert.equal(app.escs, 1, "with nothing open, Esc is the program's");
});

const WINDOWS = `App [ width = 800, height = 500,
    note: Toast [ ],
    a: Window [ frame = false, x = 20, y = 20, width = 300, height = 240,
        dlg: Dialog [ title = "In A" ],
        menu: Menu [ items = { [ ({ id: "x", label: "Something" }) ] } ],
        local: Toast [ ],
        fa: View [ x = 10, y = 10, width = 120, height = 24, focusable = true ]
        ],
    b: Window [ frame = false, x = 400, y = 20, width = 300, height = 240,
        fb: View [ x = 10, y = 10, width = 120, height = 24, focusable = true ]
        ]
    ]`;

await test("a Window: what opens inside it paints in its own layer; a toast paints in the App's", async () => {
  const app = await boot(WINDOWS);
  app.a.menu.openFor(app.a.fa); settle();
  same(app.a.menu.paintsIn, app.a._layer, "a menu declared in the window opens in the window's layer");
  app.a.menu.close(); settle();
  app.a.local.say("hello", null); settle();
  differ(app.a.local.paintsIn, app.a._layer, "a toast is the program's, not the window's");
  app.note.say("hi", null); settle();
  same(app.a.local.paintsIn, app.note.paintsIn, "…the App's notice layer");
  app.a.local.close(); app.note.close(); settle();
});

await test("a dialog open in a window holds back presses in that window only", async () => {
  const app = await boot(WINDOWS);
  app.a.dlg.notice("In A", ""); settle();
  assert.equal(pressOutside(app, 30, 230), true, "a press elsewhere in window A is held");
  assert.equal(pressOutside(app, 420, 230), false, "a press in window B goes on");
  assert.equal(pressOutside(app, 780, 480), false, "a press behind both goes on");
  assert.equal(scrollOutside(app, 420, 230), false, "and a scroll in window B");
  app.a.dlg.close(); settle();
});

await test("an overlay's keyboard claim holds while focus is in its window, and not while it is in another", async () => {
  const app = await boot(WINDOWS);
  Focus.focus(app.a.fa); settle();
  app.a.dlg.notice("In A", ""); settle();
  same(Keys._claimant(), app.a.dlg, "focus in A: the dialog has the keys");
  Focus.focus(app.b.fb); settle();
  same(Keys._claimant(), null, "focus in B: it does not");
  assert.equal(app.a.dlg.isTop(), false, "…nor is it what Esc closes");
  app.a.dlg.close(); settle();
});

await test("a menu in a turned window opens at its anchor in the window's frame and stays on the App", async () => {
  const app = await boot(`App [ width = 600, height = 400,
    w: Window [ frame = false, x = 380, y = 40, width = 300, height = 200, rotation = 20,
        menu: Menu [ items = { [ ({ id: "a", label: "A long first command" }), ({ id: "b", label: "B" }) ] } ],
        btn: Button [ x = 20, y = 20, label = "Open" ],
        far: Button [ x = 240, y = 150, label = "Edge" ]
        ]
    ]`);
  app.w.menu.openFor(app.w.btn); settle();
  const m = app.w.menu, b = app.w.btn;
  assert.ok(Math.abs(m.x - b.x) < 0.5 && Math.abs(m.y - (b.y + b.height + 4)) < 0.5,
    `below the button, in the window's own frame (menu ${m.x},${m.y}; button ${b.x},${b.y + b.height + 4})`);
  m.close(); settle();
  app.w.menu.openFor(app.w.far); settle();
  const r = app.w.menu.rootBounds();
  assert.ok(r.x + r.width <= 600 - 3.5 && r.x >= 3.5 && r.y + r.height <= 400 - 3.5 && r.y >= 3.5,
    `kept on the App: ${JSON.stringify(r)}`);
  app.w.menu.close(); settle();
});

await test("defaultPlacement carries a subclass's views; its members with no view stay on the instance", async () => {
  const app = await boot(`class Frame [ defaultPlacement = body,
    t: number = 0,
    body: View [ width = 100, height = 100 ]
    ]
class Moving extends Frame [
    s: Spring [ attribute = t, to = 1 ],
    v: View [ width = 10, height = 10 ]
    ]
App [ width = 200, height = 200, m: Moving [ ] ]`);
  same(app.m.v.parent, app.m.body, "the view goes into the placement");
  same(app.m.s.parent, app.m, "the spring stays on the instance it drives");
});

// A program hosted in a window (planes.md §12): its overlays open in the window's
// layer when the island provides it, are placed across the island, hold back only
// that window, and go when the program does.
async function hosted() {
  const host = await boot(`App [ width = 800, height = 500,
    w: Window [ frame = false, x = 100, y = 50, width = 300, height = 200,
        isl: AppIsland [ width = 100%, height = 100% ] ],
    other: Window [ frame = false, x = 450, y = 50, width = 300, height = 200,
        f: View [ x = 10, y = 10, width = 50, height = 20, focusable = true ] ]
    ]`);
  const b = await compileProgram(`App [ width = 300, height = 200,
    btn: Button [ x = 20, y = 150, label = "Sort" ],
    menu: Menu [ items = { [ ({ id: "a", label: "A" }), ({ id: "b", label: "B" }), ({ id: "c", label: "C" }) ] } ],
    dlg: Dialog [ title = "Hosted" ]
    ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const tenant = instantiate(b.program);
  tenant.$hostValues = hostValuesFor({});
  const unlink = linkIslandTenant(host.w.isl, tenant);
  settle();
  return { host, tenant, unlink };
}

await test("a hosted program's menu opens in its window's layer, at its anchor, and may hang past the window", async () => {
  const { host, tenant, unlink } = await hosted();
  tenant.menu.openFor(tenant.btn); settle();
  same(tenant.menu.paintsIn, host.w._layer, "the window's layer, through the island's provides");
  assert.ok(Math.abs(tenant.menu.x - 20) < 0.5 && Math.abs(tenant.menu.y - (150 + tenant.btn.height + 4)) < 0.5,
    `below the button, in the layer's frame (${tenant.menu.x},${tenant.menu.y})`);
  const t = tenant.menu.transformTo(host);
  assert.ok(t.y + tenant.menu.height > 50 + 200, "it hangs past the window's bottom edge");
  tenant.menu.close(); settle();
  unlink();
});

await test("a hosted program's dialog holds back presses in its own window only, and its keyboard claim with them", async () => {
  const { host, tenant, unlink } = await hosted();
  tenant.dlg.notice("Hosted", ""); settle();
  assert.equal(pressOutside(host, 120, 240), true, "a press elsewhere in its window is held");
  assert.equal(pressOutside(host, 600, 200), false, "a press in the other window goes on");
  Focus.focus(host.other.f); settle();
  same(Keys._claimant(), null, "focus in the other window: the dialog does not have the keys");
  tenant.dlg.close(); settle();
  unlink();
});

await test("a hosted program's open menu leaves the host's layer when the program goes", async () => {
  const { host, tenant, unlink } = await hosted();
  tenant.menu.openFor(tenant.btn); settle();
  same(host.w._layer.$paintGuests.length, 1, "listed in the layer while open");
  unlink();
  tenant.discard(); settle();
  same(host.w._layer.$paintGuests.length, 0, "withdrawn when the program is torn down");
  same(Keys._claimant(), null, "and its keyboard claim with it");
});

async function hostedIn(islandSrc) {
  const host = await boot(`App [ width = 800, height = 500,
    w: Window [ frame = false, x = 100, y = 50, width = 300, height = 200, ${islandSrc} ] ]`);
  const b = await compileProgram(`App [ width = 300, height = 200,
    btn: Button [ x = 20, y = 20, label = "Sort" ],
    menu: Menu [ items = { [ ({ id: "a", label: "A" }) ] } ]
    ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const tenant = instantiate(b.program);
  tenant.$hostValues = hostValuesFor({});
  return { host, tenant };
}

await test("a program shown scaled in a window opens its menu at its own scale, in the window's layer", async () => {
  const { host, tenant } = await hostedIn(`box: View [ x = 20, y = 20, width = 150, height = 100, scale = 0.5,
        isl: AppIsland [ width = 300, height = 200 ] ]`);
  const unlink = linkIslandTenant(host.w.box.isl, tenant); settle();
  tenant.menu.openFor(tenant.btn); settle();
  same(tenant.menu.paintsIn, host.w._layer, "the window's layer, past the box's clip");
  // its scale also grows on its open motion: the program's is the scale it grows to
  assert.ok(Math.abs(tenant.menu._baseScale - 0.5) < 1e-6, `at the program's scale (${tenant.menu._baseScale})`);
  const b = tenant.btn.transformTo(host.w._layer);
  assert.ok(Math.abs(tenant.menu.x - b.x) < 0.5 && Math.abs(tenant.menu.y - (b.y + (tenant.btn.height + 4) * 0.5)) < 0.5,
    `under the button as shown (${tenant.menu.x},${tenant.menu.y} vs ${b.x},${b.y})`);
  tenant.menu.close(); settle();
  unlink();
});

await test("containOverlays keeps a hosted program's menu inside its own program", async () => {
  const { host, tenant } = await hostedIn(`isl: AppIsland [ width = 100%, height = 100%, containOverlays = true ]`);
  const unlink = linkIslandTenant(host.w.isl, tenant); settle();
  tenant.menu.openFor(tenant.btn); settle();
  assert.ok(tenant.menu.paintsIn !== host.w._layer, "not the window's layer");
  let n = tenant.menu.paintsIn; while (n.parent != null) n = n.parent;
  same(n, tenant, "a layer of the program's own");
  assert.equal(tenant.menu._baseScale, 1);
  tenant.menu.close(); settle();
  unlink();
});

await test("a hosted program's dialog in its window keeps Tab inside it; Esc gives focus back in the program", async () => {
  const host = await boot(`App [ width = 800, height = 500,
    w: Window [ frame = false, x = 100, y = 50, width = 400, height = 300,
        isl: AppIsland [ width = 100%, height = 100% ] ],
    after: View [ x = 600, y = 400, width = 40, height = 20, focusable = true ] ]`);
  const b = await compileProgram(`App [ width = 400, height = 300,
    field: View [ x = 10, y = 10, width = 80, height = 20, focusable = true ],
    dlg: Dialog [ title = "Hosted", content: View [ width = 200, height = 40,
        one: View [ width = 60, height = 20, focusable = true ],
        two: View [ x = 80, width = 60, height = 20, focusable = true ] ] ]
    ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const tenant = instantiate(b.program);
  tenant.$hostValues = hostValuesFor({});
  const unlink = linkIslandTenant(host.w.isl, tenant); settle();
  Focus.focus(tenant.field); settle();
  tenant.dlg.open(); settle();
  tenant.dlg.focusFirst(); settle();
  same(tenant.dlg.paintsIn, host.w._layer, "the dialog opens in the window's layer");
  const seen = new Set();
  for (let i = 0; i < 8; i++) { Focus.next(); settle(); seen.add(Focus.getFocus()); }
  for (const f of seen) {
    let n = f; while (n != null && n !== tenant.dlg) n = n.parent;
    assert.ok(n === tenant.dlg, "every Tab stays inside the dialog");
  }
  Keys.keyDown(KEY("Escape")); Keys.keyUp(KEY("Escape")); settle();
  // the hand-back runs a frame later, on timers: wait for it rather than a fixed time,
  // which a loaded run outlasts
  for (let i = 0; i < 50 && Focus.getFocus() !== tenant.field; i++) { await new Promise((r) => setTimeout(r, 10)); settle(); }
  assert.equal(tenant.dlg.visible, false, "Esc closes it");
  same(Focus.getFocus(), tenant.field, "and focus is back where it was in the program");
  unlink();
});

// Keys inside an open overlay: the overlay owns the navigation keys only against
// what lies outside it — a control focused inside it keeps them.

const press = (k, mods = {}) => { const e = { ...KEY(k), ...mods }; Keys.keyDown(e); settle(); Keys.keyUp(e); settle(); };
const turns = async (n = 3) => { for (let i = 0; i < n; i++) { await new Promise((r) => setTimeout(r, 0)); settle(); } };

await test("a control inside an open popover keeps its keys: the arrows move its slider", async () => {
  const app = await boot(`App [ width = 400, height = 300, size: number = 14,
    b: Button [ x = 20, y = 20, label = "Size" ],
    pop: Popover [ sl: Slider [ width = 180, min = 10, max = 32, value = { app.size }, commit(v: number) { app.size = Math.round(v) } ] ] ]`);
  deliverKeys(Keys, Focus);
  app.pop.openFor(app.b); settle(); await turns();
  Focus.focus(app.pop.sl); settle();
  press("ArrowRight");
  assert.equal(app.size, 15, "ArrowRight reached the slider inside the popover");
  app.pop.close(); settle();
});

await test("in a dialog, Return on a focused button presses that button, not the default", async () => {
  const app = await boot(`App [ width = 500, height = 300, said: string = "",
    dlg: Dialog [ ] ]`);
  deliverKeys(Keys, Focus);
  app.dlg.ask("Delete?", "", (id) => { app.said = id }); settle(); await turns();
  same(Focus.getFocus()?.label, "Yes", "the alert opens on its default button");
  for (let i = 0; i < 6 && Focus.getFocus()?.label !== "Cancel"; i++) { Focus.prev(); settle(); }
  assert.equal(Focus.getFocus()?.label, "Cancel", "Shift-Tab reaches Cancel");
  press("Enter");
  await turns();
  assert.equal(app.said, "cancel", `Return on Cancel picked "${app.said}"`);
  if (app.dlg.visible) { app.dlg.close(); settle(); }
});

await test("in a dialog, Return in a multi-line field does not pick the default", async () => {
  // a focusable stand-in for the field: headless, a TextInput takes no native focus
  const app = await boot(`App [ width = 500, height = 300, said: string = "",
    dlg: Dialog [ buttons = { [ ({ id: "ok", label: "OK", default: true }) ] },
        picked(id: string) { app.said = id },
        notes: View [ width = 200, height = 60, focusable = true, multiline: boolean = true ],
        plain: View [ width = 200, height = 24, focusable = true ] ] ]`);
  deliverKeys(Keys, Focus);
  app.dlg.open(); settle(); await turns();
  Focus.focus(app.dlg.notes); settle();
  press("Enter");
  await turns();
  assert.equal(app.said, "", "Return stayed with the multi-line field");
  Focus.focus(app.dlg.plain); settle();
  press("Enter");
  await turns();
  assert.equal(app.said, "ok", "on a view that does not take Return, Return picks the default");
  if (app.dlg.visible) { app.dlg.close(); settle(); }
});

await test("an open menu keeps the arrows from the control it was opened from", async () => {
  const app = await boot(`App [ width = 500, height = 300, sel: string = "a",
    seg: Segmented [ x = 20, y = 20, value = { app.sel }, commit(v: any) { app.sel = v },
        items = { [ ({ id: "a", label: "A" }), ({ id: "b", label: "B" }) ] } ],
    m: Menu [ items = { [ ({ id: "x", label: "X" }), ({ id: "y", label: "Y" }) ] } ] ]`);
  deliverKeys(Keys, Focus);
  const s0 = app.seg.segs()[0];
  Focus.focus(s0); settle();
  app.m.openFor(s0); settle(); await turns();
  press("ArrowRight");
  same(Focus.getFocus(), app.m, "the open menu holds the focus, naming its rows");
  assert.equal(app.sel, "a", "the segment under the open menu did not rove");
  app.m.close(); settle();
});

// A context menu opens on a gesture, not on a press, so the view beneath keeps the
// focus: what stops its arrows roving is the claim, not where the focus went.

await test("a context menu over a table: the arrows rove the menu and leave the table alone", async () => {
  const app = await boot(`App [ width = 500, height = 320,
    d: Dataset { { "rows": [] } },
    rm: ContextMenu [ items = { [ ({ id: "open", label: "Open" }), ({ id: "delete", label: "Delete" }) ] } ],
    t: Table [ width = 400, height = 200, datapath = { d.value },
        onContextMenu(e: PointerEvent) { app.rm.openAt(this, e) },
        TableRow [ datapath = :rows[], height = 30, Text [ text = :label ] ] ] ]`);
  deliverKeys(Keys, Focus);
  app.d.value = { rows: [{ id: 0, label: "alpha" }, { id: 1, label: "beta" }, { id: 2, label: "gamma" }] };
  settle();
  Focus.focus(app.t); settle();
  press("ArrowDown");
  const at = app.t.activeIndex;
  app.rm.openAt(app.t, { x: 40, y: 60 }); settle(); await turns();
  press("ArrowDown");
  assert.equal(app.t.activeIndex, at, "the table's selection moved under the open menu");
  app.rm.close(); settle();
});

// A pick closes the menu and delivers a turn later; the Return that picked it must
// not also reach the control it was opened from, whose press() would open it again.

await test("Return on a menu row picks it without pressing the control that opened the menu", async () => {
  const app = await boot(`App [ width = 500, height = 320,
    n: number = 0, chose: string = "",
    m: Menu [ items = { [ ({ id: "a", label: "A" }), ({ id: "b", label: "B" }) ] },
        picked(id: string) { app.chose = id } ],
    btn: Button [ x = 20, y = 20, label = "Assignee",
        press() { app.n = app.n + 1 },
        menu = { app.m } ] ]`);
  deliverKeys(Keys, Focus);
  Focus.focus(app.btn); settle();
  press("Enter");
  const opened = app.n;
  assert.equal(opened, 1, "Return on the button opened its menu");
  press("ArrowDown");
  press("Enter");
  await turns(8);
  assert.equal(app.chose, "a", "the roved row was picked");
  assert.equal(app.n, opened, "the button was pressed again and its menu reopened");
  assert.equal(app.m.visible, false, "and the menu is closed");
});

await test("a sheet modal to one window stays open, and lets by, a press in another window", async () => {
  const app = await boot(`App [ width = 800, height = 500,
    a: Window [ frame = false, x = 20, y = 20, width = 300, height = 240,
        sh: Sheet [ Text [ text = "in A" ] ] ],
    b: Window [ frame = false, x = 400, y = 20, width = 300, height = 240,
        fb: View [ x = 10, y = 10, width = 120, height = 24, focusable = true ] ] ]`);
  app.a.sh.open(); settle(); await turns();
  assert.equal(pressOutside(app, 420, 230), false, "a press in window B goes on");
  settle();
  assert.equal(app.a.sh.visible, true, "and the sheet in A stays");
  app.a.sh.close(); settle();
});

await test("an overlay's shown can be state: it opens when the state does, and Esc writes the state back", async () => {
  const app = await boot(`App [ width = 600, height = 400, editing: boolean = false,
    sh: Sheet [ visible = { app.editing }, commit(open: boolean) { app.editing = open },
        f: Button [ label = "Inside" ] ] ]`);
  deliverKeys(Keys, Focus);
  assert.equal(app.sh.visible, false, "closed while the state is false");
  app.editing = true; settle(); await turns();
  assert.ok(app.sh.visible, "the state opened it");
  same(Keys._claimant(), app.sh, "and it holds the keyboard as an opened sheet does");
  assert.ok(Focus.holds(app.sh), "and took focus inside");
  press("Escape"); await turns();
  assert.equal(app.editing, false, "Esc delivered the close to the state");
  assert.equal(app.sh.visible, false, "and it closed");
  same(Keys._claimant(), null, "its keyboard claim went with it");
  app.sh.open(); settle(); await turns();
  assert.equal(app.editing, true, "show() delivers through commit too");
  app.sh.close(); settle(); await turns();
  assert.equal(app.editing, false);
});

await test("<-> binds what any class hands back through commit: an overlay's shown, a Disclosure's open, a Segmented's value", async () => {
  const app = await boot(`App [ width = 600, height = 400, editing: boolean = false, o: boolean = false, mode: string = "a",
    sh: Sheet [ visible <-> app.editing, f: Button [ label = "Inside" ] ],
    d: Disclosure [ label = "More", open <-> app.o ],
    seg: Segmented [ value <-> app.mode, items = { [ ({ id: "a", label: "A" }), ({ id: "b", label: "B" }) ] } ] ]`);
  deliverKeys(Keys, Focus);
  app.editing = true; settle(); await turns();
  assert.ok(app.sh.visible, "the state opened it");
  press("Escape"); await turns();
  assert.equal(app.editing, false, "Esc delivered the close to the state");
  app.sh.open(); settle(); await turns();
  assert.equal(app.editing, true, "show() delivers through the shorthand's commit");
  app.sh.close(); settle(); await turns();
  app.d.toggle(); settle();
  assert.equal(app.o, true, "the disclosure's toggle reached the state");
  assert.equal(app.d.open, true);
  app.seg.pick("b"); settle();
  assert.equal(app.mode, "b", "the segment's pick reached the state");
  assert.equal(app.seg.value, "b");
});

await test("an overlay whose state is true at start opens with the program", async () => {
  const app = await boot(`App [ width = 600, height = 400, editing: boolean = true,
    sh: Sheet [ visible = { app.editing }, commit(open: boolean) { app.editing = open }, Text [ text = "hi" ] ] ]`);
  await turns();
  assert.ok(app.sh.visible, "open from the first frames");
  app.sh.close(); settle(); await turns();
  assert.equal(app.editing, false);
});

await test("a constrained shown without a commit override is a compile error that names the fix; with one it compiles", async () => {
  const bad = await compileProgram(`App [ width = 400, height = 300, editing: boolean = false,
    sh: Sheet [ visible = { app.editing } ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.ok(bad.errors.some((e) => /Sheet\.visible is constrained here/.test(e.message) && /commit\(/.test(e.message) && /visible <-> app\.editing/.test(e.message)), bad.errors.map((e) => e.message).join("; "));
  const slider = await compileProgram(`App [ width = 400, height = 300, v: number = 3,
    Slider [ value = { app.v } ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.ok(slider.errors.some((e) => /Slider\.value is constrained here/.test(e.message)), "the same rule for a control's value");
  const good = await compileProgram(`App [ width = 400, height = 300, editing: boolean = false,
    sh: Sheet [ visible = { app.editing }, commit(open: boolean) { app.editing = open } ] ]`, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(good.errors.length, 0, good.errors.map((e) => e.message).join("; "));
});

await test("typing letters in an open menu moves its highlight: a prefix, then the same letter cycles; disabled rows are skipped", async () => {
  const app = await boot(`App [ width = 500, height = 400,
    b: Button [ x = 20, y = 20, label = "File" ],
    m: Menu [ items = { [ ({ id: "save", label: "Save" }), ({ id: "saveas", label: "Save As…" }),
        ({ divider: true }), ({ id: "share", label: "Share", enabled: false }),
        ({ id: "export", label: "Export" }), ({ id: "print", label: "Print" }) ] } ] ]`);
  deliverKeys(Keys, Focus);
  Focus.focus(app.b); settle();
  app.m.openFor(app.b); settle(); await turns();
  const at = () => app.m.activeRow?.label;
  press("e");
  assert.equal(at(), "Export", "e lands on Export");
  app.m._typedAt = 0;
  press("s");
  assert.equal(at(), "Save", "after a pause, s starts over and lands on Save");
  press("s");
  assert.equal(at(), "Save As…", "s again goes on to the next row starting with s — not the disabled Share");
  app.m._typedAt = 0;
  press("p"); press("r");
  assert.equal(at(), "Print", "a typed prefix");
  same(Focus.getFocus(), app.m, "the menu holds the focus; its highlight moved");
  assert.equal(app.m.visible, true, "nothing was picked");
  app.m.close(); settle();
});

await test("Tab with a menu open closes the menu and moves on; it never goes behind a menu left open", async () => {
  const app = await boot(`App [ width = 500, height = 300,
    b: Button [ x = 20, y = 20, label = "Menu" ], c: Button [ x = 120, y = 20, label = "Next" ],
    m: Menu [ items = { [ ({ id: "x", label: "X" }) ] } ] ]`);
  deliverKeys(Keys, Focus);
  Focus.focus(app.b); settle();
  app.m.openFor(app.b); settle(); await turns();
  press("Tab");
  await turns();
  assert.equal(app.m.visible, false, "the menu closed");
  same(Focus.getFocus(), app.c, "and focus moved on");
});

await test("an overlay holding nothing focusable takes focus itself, so Tab cannot reach what is behind it", async () => {
  const app = await boot(`App [ width = 500, height = 300,
    b: Button [ x = 20, y = 20, label = "Open" ], behind: Button [ x = 120, y = 20, label = "Behind" ],
    pic: Dialog [ presentation = "full", View [ width = 100, height = 100, fill = #333333 ] ] ]`);
  deliverKeys(Keys, Focus);
  Focus.focus(app.b); settle();
  app.pic.open(); settle(); await turns();
  assert.ok(Focus.holds(app.pic), "focus is in the dialog");
  press("Tab"); press("Tab"); await turns();
  assert.ok(Focus.holds(app.pic), "Tab does not leave it");
  press("Escape"); await turns(); await turns();
  same(Focus.getFocus(), app.b, "Esc closes it and focus goes back");
});

await test("a dialog whose opener is gone by its close gives focus to the next Tab stop after the opener's place", async () => {
  const src = `App [ width = 500, height = 300,
    showB: boolean = true,
    a: Button [ x = 20, y = 20, label = "Before" ],
    b: Button [ x = 120, y = 20, label = "Delete", visible = { app.showB } ],
    c: Button [ x = 220, y = 20, label = "After" ],
    dlg: Dialog [ title = "Delete it?", Button [ label = "OK" ] ] ]`;
  // hidden while the dialog was open
  let app = await boot(src);
  deliverKeys(Keys, Focus);
  Focus.focus(app.b); settle();
  app.dlg.open(); settle(); await turns();
  assert.ok(Focus.holds(app.dlg), "focus is in the dialog");
  app.showB = false; app.dlg.close(); settle(); await turns(6);
  same(Focus.getFocus(), app.c, "focus goes to the stop after the hidden opener");
  // discarded while the dialog was open
  app = await boot(src);
  deliverKeys(Keys, Focus);
  Focus.focus(app.b); settle();
  app.dlg.open(); settle(); await turns();
  app.b.discard(); app.dlg.close(); settle(); await turns(6);
  same(Focus.getFocus(), app.c, "focus goes to the stop after the discarded opener's place");
  // still there: focus goes back to it, as before
  app = await boot(src);
  deliverKeys(Keys, Focus);
  Focus.focus(app.b); settle();
  app.dlg.open(); settle(); await turns();
  app.dlg.close(); settle(); await turns(6);
  same(Focus.getFocus(), app.b, "an opener still there gets focus back");
});

await test("a combobox is one Tab stop: its entry", async () => {
  const app = await boot(`App [ width = 500, height = 300,
    a: Button [ x = 20, y = 20, label = "A" ],
    c: Combobox [ x = 20, y = 80, items = { ["One", "Two"] } ],
    z: Button [ x = 20, y = 160, label = "Z" ] ]`);
  Focus.focus(app.a); settle();
  Focus.next(); settle();
  same(Focus.getFocus(), app.c._entry, "Tab from A lands in the entry");
  Focus.next(); settle();
  same(Focus.getFocus(), app.z, "and the next Tab leaves the combobox");
});

// A sheet at the start edge is a drawer at every width: it slides in from the start
// edge, full height, leaving some of its context showing to press; a swipe back on
// its trailing edge follows the finger, and one past a quarter of its width puts it away.

await test("a start sheet is a drawer at every width, and a swipe back past a quarter of it puts it away", async () => {
  let cb = null, last = 0;
  const sched = { now: () => last, request(fn) { cb = fn; return 1; }, cancel() { cb = null; } };
  const frames = (n) => { for (let i = 0; i < n; i++) { const fn = cb; cb = null; last = last + 16; if (fn) fn(last); settle(); } };
  setClock(new Clock(sched));
  try {
    const app = await boot(`App [ width = 390, height = 700, open: boolean = false,
    nav: Sheet [ edge = "start", visible = { app.open }, commit(v: boolean) { app.open = v },
        Text [ text = "Contents" ] ],
    card: Sheet [ Text [ text = "a sheet" ] ] ]`);
    app.hostWidth = 390; app.hostHeight = 700; settle();
    assert.equal(app.nav.presentation, "start", "a drawer on a phone, where a bottom sheet rises");
    assert.equal(app.card.presentation, "bottom");
    app.open = true; settle(); frames(120);
    assert.equal(app.nav._grip.visible, true, "a drawer has a grip; a bottom sheet has its handle instead");
    assert.equal(app.nav.width, 320, "its own width, with the context still showing beside it");
    assert.equal(app.nav.height, 700, "the full height");
    assert.equal(Math.round(app.nav.x), 0, "slid in to the start edge");
    app.nav._grip.onDragStart({ x: 0, y: 0, deltaX: 0, deltaY: 0 });
    app.nav._grip.onDrag({ x: 0, y: 0, deltaX: -60, deltaY: 4 }); settle();
    assert.equal(Math.round(app.nav.x), -60, "it follows a swipe back, in the finger's hand");
    app.nav._grip.onDragEnd({ x: 0, y: 0, deltaX: -60, deltaY: 4, predictedDeltaX: -60, canceled: false }); settle();
    frames(120);
    assert.equal(Math.round(app.nav.x), 0, "a short, slow swipe lets it spring back");
    assert.equal(app.open, true);
    app.nav._grip.onDragStart({ x: 0, y: 0, deltaX: 0, deltaY: 0 });
    app.nav._grip.onDrag({ x: 0, y: 0, deltaX: -120, deltaY: 0 }); settle();
    app.nav._grip.onDragEnd({ x: 0, y: 0, deltaX: -120, deltaY: 0, predictedDeltaX: -260, canceled: false }); settle();
    assert.equal(app.open, false, "a throw toward the edge puts it away, through input");
    frames(120);
    assert.ok(app.nav.x <= -app.nav.width, "off past the start edge");
    app.hostWidth = 1200; app.hostHeight = 800; settle();
    assert.equal(app.nav.presentation, "start", "still a drawer on a wide screen");
    assert.equal(app.nav.width, 320);
    assert.equal(app.card.presentation, "center", "where a bottom sheet floats as a card");
  } finally {
    setClock(new Clock());
  }
});

await test("a Dialog whose row of buttons is wider than it stacks them, default on top; two short ones stay a row", async () => {
  const app = await boot(`App [ width = 1280, height = 800,
    wide: Dialog [ title = "Changed elsewhere", buttons = { [ ({ id: "later", label: "Decide later", cancel: true }), ({ id: "mine", label: "Keep mine" }), ({ id: "both", label: "Keep both" }), ({ id: "merge", label: "Merge" }), ({ id: "theirs", label: "Use theirs", default: true }) ] } ],
    narrow: Dialog [ title = "Delete?", buttons = { [ ({ id: "no", label: "Cancel", cancel: true }), ({ id: "yes", label: "Delete", default: true }) ] } ] ]`);
  app.wide.open(); app.narrow.open(); settle(); await turns();
  assert.equal(app.wide._laid, "stack", "five buttons (86 each without real text) are wider than the dialog: they stack");
  assert.equal(app.wide._col._btns._stackInner.childViews[0].primary, true, "the default on top");
  assert.equal(app.narrow._laid, app.narrow.arrangement, "two short ones keep the theme's arrangement");
});

await test("a toast over an open sheet is in the sheet's Tab cycle: Tab reaches its action and comes back, Space presses it, the sheet stays open", async () => {
  // the toast is written before the sheet: what decides is the layer each paints in
  const app = await boot(`App [ width = 560, height = 400, undone: number = 0,
    toast: Toast [ picked(id: string) { app.undone = app.undone + 1 } ],
    Button [ x = 20, y = 20, label = "Open" ],
    sheet: Sheet [ edge = "end", accessibilityLabel = "Record",
        save: Button [ label = "Save", onClick() { app.toast.say("Saved", ({ id: "undo", label: "Undo" })) } ] ] ]`);
  deliverKeys(Keys, Focus);
  app.sheet.open(); settle(); await turns();
  app.toast.say("Saved", { id: "undo", label: "Undo" }); settle(); await turns();
  Focus.focus(app.sheet.save); settle();
  press("Tab");
  same(Focus.getFocus(), app.toast._row._act, "Tab: the toast's action");
  assert.equal(app.sheet.visible, true, "the sheet stays open");
  press("Tab");
  same(Focus.getFocus(), app.sheet.save, "Tab again: back in the sheet, never behind it");
  assert.equal(app.sheet.visible, true, "and still open");
  press("Tab");
  press(" ");
  assert.equal(app.undone, 1, "Space on the action presses it");
  app.sheet.close(); settle();
});

await test("an App with padding: its overlays are placed over all of it, not inside the padding", async () => {
  const app = await boot(`App [ width = 1000, height = 600, padding = [10, 20, 30, 40], b: Button [ x = 5, y = 5, label = "B" ], dlg: Dialog [ title = "D" ], sheet: Sheet [ Text [ text = "s" ] ], m: Menu [ items = { [ ({ id: "a", label: "A" }) ] } ] ]`);
  app.dlg.open(); settle(); settle();
  const at = (v) => { const o = v.rootOrigin(); return [o.x, o.y]; };
  assert.deepEqual(at(app.dlg.host), [0, 0], "their layer is the App's whole box");
  assert.equal(app.dlg.x, Math.round((1000 - app.dlg.width) / 2), "centered in it");
  app.dlg.close(); settle();
  app.m.openFor(app.b); settle(); settle();
  assert.deepEqual(at(app.m), [at(app.b)[0], at(app.b)[1] + app.b.height + app.m._gap], "a menu is at its button still");
});
await test("an on-screen keyboard: a dialog, and a popover at a phone's foot, stand in what it leaves", async () => {
  const app = await boot(`App [ width = 390, height = 800, b: Button [ x = 5, y = 5, label = "B" ], dlg: Dialog [ title = "D" ], pop: Popover [ View [ width = 50, height = 100 ] ] ]`);
  app.dlg.open(); settle(); settle();
  const was = app.dlg.y;
  app.keyboardHeight = 400; settle();
  assert.ok(app.dlg.y < was && app.dlg.y + app.dlg.height <= 400, `the dialog: ${app.dlg.y} + ${app.dlg.height}`);
  app.keyboardHeight = 0; settle(); assert.equal(app.dlg.y, was, "and back");
  app.dlg.close(); app.pop.openFor(app.b); app.pop.openT = 1; settle(); settle();
  app.keyboardHeight = 300; settle();
  assert.ok(Math.abs(app.pop.y + app.pop.height * app.pop.openT - 500) <= 1, `the popover's foot: ${app.pop.y + app.pop.height}`);
});

summarize("overlays");
