// Combobox / ContextMenu / DataGrid (B7 — component-briefs.md §3–§5): the
// remaining ruled briefs as library classes. Protocol-driven, the table-test
// discipline: gestures land on the seams (pickIndex / headerClick / _commitDrop
// / applyColumnWidth) — the pointer-to-seam wiring is inspection-pinned.

import assert from "node:assert/strict";
import { test, summarize } from "./harness.mjs";
import { compileProgram } from "../compiler/dist/declarec.js";
import { instantiate } from "../runtime/dist/instantiate.js";
import { settle, provideMeasurer, Focus, HeadlessBackend } from "../runtime/dist/index.js";
import { approximateMeasurer } from "../compiler/dist/headless.js";

// Menu machinery centers text (`y = center`) — node has no canvas, so the
// deterministic headless approximation measures (the capabilities.md §3 seam).
provideMeasurer(approximateMeasurer());

const KEY = (key, mods = {}) => ({ key, shift: false, ctrl: false, alt: false, meta: false, repeat: false, code: key, ...mods });

async function boot(src) {
  const b = await compileProgram(src, { originDir: process.cwd() + "/library", stripPos: false });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const app = instantiate(b.program);
  settle();
  return app;
}

// ── Combobox ──────────────────────────────────────────────────────────────

const COMBO = `App [ width = 400, height = 300,
  chosen: object = null,
  c: Combobox [ x = 20, y = 20, width = 240,
    items = { [
      ({ id: "ada", label: "Ada Lovelace" }),
      ({ id: "alan", label: "Alan Turing" }),
      ({ id: "grace", label: "Grace Hopper" }),
    ] },
  ],
]`;

await test("Combobox: a value set from outside shows in the field (the text derives from the choice)", async () => {
  const app = await boot(`App [ width = 400, height = 300, country: object = null,
    c: Combobox [ x = 20, y = 20, items = ["France", "Japan"], value = { app.country }, commit(v: object) { app.country = v } ] ]`);
  assert.equal(app.c._entry.text, "", "no choice: empty");
  app.country = "Japan"; settle();
  assert.equal(app.c._entry.text, "Japan", "a saved choice shows as surely as a picked one");
  app.c.query = "Fr"; app.c.filtering = true; settle();
  assert.equal(app.c._entry.text, "Fr", "while a query is typed, the query shows");
  app.c.pickIndex(0); settle();
  assert.equal(app.country, "France");
  assert.equal(app.c._entry.text, "France");
});

await test("Combobox: the matches are a derivation — typing filters, the count rides along", async () => {
  const app = await boot(COMBO);
  const c = app.c;
  assert.equal(c.matchCount, 3, "unfiltered: the whole list");
  c.query = "AL";
  c.filtering = true;
  settle();
  assert.deepEqual(c.matches.map((m) => m.id), ["alan"], "case-insensitive substring over labels");
  assert.equal(c.matchCount, 1);
  c.query = "ace";
  settle();
  assert.deepEqual(c.matches.map((m) => m.id), ["ada", "grace"], "lovelace and grace both carry it");
  c.query = "hopper";
  settle();
  assert.deepEqual(c.matches.map((m) => m.id), ["grace"]);
  c.filtering = false;
  settle();
  assert.equal(c.matchCount, 3, "a pick clears filtering — the full list returns");
});

await test("Combobox: picking delivers the MEMBER, echoes the label, closes the list", async () => {
  const app = await boot(COMBO);
  const c = app.c;
  c.open();
  settle();
  assert.equal(c.list.visible, true, "the Menu machinery is the overlay");
  c.query = "tur";
  c.filtering = true;
  settle();
  c.pickIndex(0);
  settle();
  assert.equal(c.value, c.items[1], "the value is the member — the record itself");
  assert.equal(c._entry.text, "Alan Turing", "the field echoes the choice");
  assert.equal(c.list.visible, false, "pick closes");
});

await test("Combobox: Enter over the whole list keeps the choice already made", async () => {
  // type "tur", Enter picks Alan Turing; Enter opens the whole list again, and
  // Enter with no row roved keeps Turing — never the list's first item
  const app = await boot(COMBO);
  const c = app.c;
  c.open(); settle();
  c.query = "tur"; c.filtering = true; settle();
  c._entry.onEnter(); settle();
  assert.equal(c.value, c.items[1], "typed, then Enter: the first match");
  c._entry.onEnter(); settle();
  assert.equal(c.list.visible, false, "a choice made, list down: Return goes on (as a field's does), it doesn't reopen");
  c.open(); settle();
  assert.equal(c.matchCount, 3, "Down or the chevron opens the whole list");
  c._entry.onEnter(); settle();
  assert.equal(c.value, c.items[1], "Enter with no row roved keeps the choice");
  assert.equal(c.list.visible, false, "and closes the list");
});

await test("Combobox: last in a form, Enter with the list down and a choice made submits — under enterMoves too", async () => {
  for (const moves of [false, true]) {
    const app = await boot(`App [ width = 400, height = 300,
    sent: number = 0,
    f: Form [ enterMoves = ${moves}, send() { app.sent = app.sent + 1 },
        c: Combobox [ name = "who", items = { [({ id: "a", label: "Alpha" })] } ] ] ]`);
    const c = app.f.c;
    c._entry.onEnter(); settle();
    assert.equal(c.list.visible, true, "nothing chosen: Enter opens the list");
    assert.equal(app.sent, 0);
    c.pickIndex(0); settle();
    c._entry.onEnter(); settle();
    assert.equal(app.sent, 1, `chosen, list down: the form's Return (enterMoves = ${moves})`);
  }
});

await test("Combobox: a use-site commit() owns the value (press-never-writes)", async () => {
  const app = await boot(`App [ width = 400, height = 300,
    chosen: object = null,
    c: Combobox [ x = 20, y = 20, items = { [({ id: "a", label: "Alpha" })] },
      commit(v: object) { app.chosen = v },
    ],
  ]`);
  app.c.pickIndex(0);
  settle();
  assert.equal(app.chosen.id, "a", "delivered to the app");
  assert.equal(app.c.value, null, "…and the slot stayed untouched — the override redirected");
});

// ── ContextMenu ───────────────────────────────────────────────────────────

await test("ContextMenu: showAt(v, e) anchors at the pointer; pick delivers and closes", async () => {
  const app = await boot(`App [ width = 500, height = 400,
    last: string = "",
    m: ContextMenu [ items = { [({ id: "cut", label: "Cut" }), ({ id: "copy", label: "Copy" })] },
      picked(id: string) { app.last = id },
    ],
    v: View [ x = 100, y = 100, width = 200, height = 100,
      onContextMenu(e: PointerEvent) { app.m.openAt(this, e) },
      onHold(e: PointerEvent) { app.m.openAt(this, e) },
    ],
  ]`);
  assert.equal(app.m.visible, false);
  app.v.onContextMenu({ x: 30, y: 40 });
  settle();
  assert.equal(app.m.visible, true, "the gesture opened it");
  assert.equal(app.m.opener, app.v, "the serving view is the opener");
  assert.equal(app.m.x + 0, 130, "anchored at the pointer (root space)");
  assert.equal(app.m.y + 0, 140);
  app.m.pick("copy");
  // delivery is DEFERRED past the takedown (the native contract): afterDelay(0)
  // off the browser is two zero timers, so wait two of our own, queued behind
  // each — a fixed 5 ms lost the race when a loaded run stretched the gap
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  settle();
  assert.equal(app.last, "copy", "delivery through the ordinary path");
  assert.equal(app.m.visible, false, "…and closed");
});

await test("ContextMenu: picked() still knows its opener — one menu serving every row acts on the row picked", async () => {
  const app = await boot(`App [ width = 500, height = 400,
    last: string = "",
    m: ContextMenu [ items = { [({ id: "delete", label: "Delete" })] },
      picked(id: string) { app.last = id + " " + (this.opener == null ? "nothing" : (this.opener as any).tag) },
    ],
    a: View [ tag: string = "first", x = 0, y = 0, width = 200, height = 50, onContextMenu(e: PointerEvent) { app.m.openAt(this, e) } ],
    b: View [ tag: string = "second", x = 0, y = 60, width = 200, height = 50, onContextMenu(e: PointerEvent) { app.m.openAt(this, e) } ],
  ]`);
  app.b.onContextMenu({ x: 10, y: 10 }); settle();
  app.m.pick("delete");
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  settle();
  assert.equal(app.last, "delete second", "picked() reads the row it was opened for");
  assert.equal(app.m.opener, null, "and lets it go once delivered");
});

await test("ContextMenu: a serving view inside a SCROLLED pane anchors where the user sees it", async () => {
  const app = await boot(`App [ width = 500, height = 400,
    m: ContextMenu [ items = { [({ id: "a", label: "A" })] } ],
    sc: View [ x = 0, y = 50, width = 500, height = 300, scrolls = y, clip = true,
      tall: View [ width = 500, height = 2000,
        pad: View [ x = 40, y = 600, width = 200, height = 100,
          onContextMenu(e: PointerEvent) { app.m.openAt(this, e) },
        ],
      ],
    ],
  ]`);
  app.sc.scrollY = 500;
  settle();
  app.sc.tall.pad.onContextMenu({ x: 10, y: 20 });
  settle();
  // pad renders at 50 + 600 - 500 = 150; the event adds 20 → 170
  assert.equal(app.m.y, 170, "the walk subtracts the ancestor scroll");
  assert.equal(app.m.x, 50, "x too (unscrolled axis unaffected)");
  app.m.close(); // release the nav claim — Keys is a process singleton
});

await test("Menu: viewport-aware — a list that won't fit below emerges ABOVE; nav keys are claimed while open", async () => {
  const { Keys } = await import("../runtime/dist/keys.js");
  const app = await boot(`App [ width = 400, height = 300,
    m: Menu [ items = { [({ id: "a", label: "A" }), ({ id: "b", label: "B" }), ({ id: "c", label: "C" })] } ],
    btn: View [ x = 50, y = 240, width = 120, height = 30 ],
  ]`);
  assert.equal(Keys.navClaimed(), false);
  app.m.openFor(app.btn);
  settle();
  assert.equal(Keys.navClaimed(), true, "an open menu claims the nav keys from page scroll");
  const h = app.m.expectedHeight();
  assert.ok(app.m.y + h <= 244, `emerged above the control (y=${app.m.y}, h=${h})`);
  app.m.close();
  settle();
  assert.equal(Keys.navClaimed(), false, "closed releases the claim");
});

await test("Menu: its height is known before its rows are built, dividers and headers and all, so one that opens above ends at the button", async () => {
  const app = await boot(`App [ width = 400, height = 400,
    m: Menu [ items = { [({ header: "H" }), ({ id: "a", label: "A" }), ({ divider: true }), ({ id: "b", label: "B" }), ({ divider: true }), ({ id: "c", label: "C" })] } ],
    btn: Button [ x = 50, y = 340, label = "Do", menu = { app.m } ] ]`);
  const before = app.m.expectedHeight();
  app.btn.openMenu(); settle();
  assert.equal(before, app.m._panel.height);
  assert.equal(app.m.y + app.m._panel.height, app.btn.y - app.theme.menuGap);
  app.m.close(); settle();
});

await test("Button: one whose label is an item of its menu shows the choice — over it, that item on the label, where the theme says so; any other opens below", async () => {
  const src = (theme) => `include [ "themes/cupertino1984/cupertino1984.declare" ]
App [ width = 500, height = 500, ${theme} pick: string = "Two",
    m: Menu [ items = { ["One", "Two", "A longer one"].map((l) => ({ id: l, label: l, group: "g", checked: app.pick == l })) }, picked(id: string) { app.pick = id } ],
    c: Menu [ items = { [({ id: "x", label: "Do this" })] } ],
    choice: Button [ x = 100, y = 200, label = { app.pick }, menu = { app.m } ],
    commands: Button [ x = 100, y = 300, label = "Actions", menu = { app.c } ] ]`;
  for (const [theme, over] of [["theme: Cupertino1984 [ ],", "inPlace"], ["theme: Cupertino [ touch = false ],", "over"], ["theme: Cupertino [ touch = true ],", "below"], ["", "below"]]) {
    const app = await boot(src(theme)), b = app.choice, m = app.m, name = theme || "the default";
    const width = b.width;
    for (const pick of ["Two", "One", "A longer one"]) {
      app.pick = pick; settle();
      if (over !== "below") assert.equal(b.width, width, `${name}: the same width whichever is chosen`);
      b.openMenu(); settle();
      if (over === "below") assert.equal(m.y, b.y + b.height + app.theme.menuGap, name);
      else {
        const row = m._panel._body.children[["One", "Two", "A longer one"].indexOf(pick)];
        const mid = m.y + app.theme.menuPaddingY + row.y + row.height / 2 + app.theme.menuTextInsetY;
        assert.ok(Math.abs(mid - (b.y + b.height / 2)) <= 0.5, `${name}: ${pick} is where the label was`);
        assert.ok(Math.abs(m.x + m._textEdge - (b.x + b._run.x)) <= 0.5, `${name}: its text starts where the label did`);
        assert.equal(m.activeRow, row, `${name}: standing on it`);
        if (over === "inPlace") assert.deepEqual([m.x, m.width], [b.x, b.width], "edge to edge with the button");
      }
      m.close(); settle();
    }
    app.commands.openMenu(); settle();
    assert.equal(app.c.y, app.commands.y + app.commands.height + app.theme.menuGap, `${name}: a menu of commands opens below`);
    app.c.close(); settle(); app.discard?.();
  }
});

await test("Menu: under Cupertino 1984 the rows are words alone, 15 in, and 16 tall, a title's among them", async () => {
  const app = await boot(`include [ "themes/cupertino1984/cupertino1984.declare" ]
App [ width = 400, height = 400, theme: Cupertino1984 [ ],
    m: Menu [ items = { [({ header: "H" }), ({ id: "a", label: "A", icon: "PlusIcon" }), ({ id: "b", label: "B" }), ({ divider: true }), ({ id: "c", label: "C" })] } ],
    btn: Button [ x = 50, y = 40, label = "Do", menu = { app.m } ] ]`);
  app.btn.openMenu(); settle();
  const rows = app.m._panel._body.children;
  assert.deepEqual(rows.map((r) => r.height), [16, 16, 16, 16, 16]);
  assert.deepEqual([rows[1]._lbl.x, rows[2]._lbl.x, rows[4]._lbl.x, rows[0].headerText.x], [15, 15, 15, 15]);
  assert.equal(rows[1]._icoHost.visible, false);
  app.m.close(); settle();
});

await test("Menu: a long list caps at the viewport and its body scrolls (the rover reveals)", async () => {
  const app = await boot(`App [ width = 400, height = 260,
    m: Menu [ items = { Array.from({ length: 40 }, (_, i) => ({ id: "" + i, label: "Item " + i })) } ],
    btn: View [ x = 50, y = 10, width = 120, height = 30 ],
  ]`);
  app.m.openFor(app.btn);
  settle();
  assert.ok(app.m._panel.height <= 260 - 8, "the panel caps at the viewport");
  assert.equal(app.m._panel._body.scrolls, "y", "…and the body is the scroller");
  assert.ok(app.m._panel._body.contentHeight > app.m._panel._body.height, "content overflows into the scroll");
  app.m.close(); // release the nav claim — Keys is a process singleton
});

await test("Menu: the ruled COLUMN model — check space always, icon column iff icons, ONE text edge", async () => {
  // icons present: check col 7.., icon col 25.., every label at 50
  // `icon` names an ICON CLASS now, not a text glyph — the three mechanisms the
  // row used to carry (glyph, the "lightbulb" special case, iconKind) collapsed
  // into one when the drawn set landed. A computed name needs `use [ … ]`.
  const app = await boot(`use [ CheckIcon ]
  App [ width = 400, height = 400,
    m: Menu [ items = { [
      ({ id: "a", label: "Light", icon: "CheckIcon", checked: true }),
      ({ id: "b", label: "Plain" }),
    ] } ],
    btn: View [ x = 40, y = 10, width = 100, height = 24 ],
  ]`);
  app.m.openFor(app.btn);
  settle();
  assert.equal(app.m.hasIcons, true);
  const rows = app.m._panel._body.children.filter((r) => r._lbl !== undefined);
  for (const r of rows) assert.equal(r._lbl.x, 50, "one text edge for iconed and plain rows alike");
  assert.equal(rows[0]._check.x, 7, "the check column leads");
  assert.equal(rows[0]._icoHost.x, 25, "icons get their own column");
  app.m.close();
  // no icons anywhere: the icon column does not exist — text at 24, but the
  // CHECK column is still reserved (no row text ever starts at the inset)
  const app2 = await boot(`App [ width = 400, height = 400,
    m: Menu [ items = { [({ id: "a", label: "One" }), ({ id: "b", label: "Two", checked: true })] } ],
    btn: View [ x = 40, y = 10, width = 100, height = 24 ],
  ]`);
  app2.m.openFor(app2.btn);
  settle();
  assert.equal(app2.m.hasIcons, false);
  const rows2 = app2.m._panel._body.children.filter((r) => r._lbl !== undefined);
  for (const r of rows2) assert.equal(r._lbl.x, 24, "no icons → no icon gutter; the check column alone leads");
  app2.m.close();
});

await test("Combobox: the list lives at the APP layer — it paints over the combobox's later siblings", async () => {
  const app = await boot(COMBO);
  const c = app.c;
  assert.equal(c.list, null, "dormant until first open — zero views");
  c.open();
  settle();
  assert.equal(c.list.parent, app, "the shipped overlay idiom: an app-level instance (the Menu-cascade door)");
  assert.equal(c.list.visible, true);
  c.query = "tur";
  c.filtering = true;
  c.syncList();
  settle();
  assert.equal(c.list.items.length, 1, "typing re-pushes the derived matches");
  c.pickIndex(0);
  settle();
  assert.equal(c.list.visible, false);
});

await test("Menu: a row's key shows as the person's keyboard spells it (Keyboard.keyLabel)", async () => {
  const { Keys } = await import("../runtime/dist/keys.js");
  const app = await boot(`App [ width = 800, height = 300,
    m: Menu [ items = { [ ({ id: "g", label: "Group", key: "Ctrl+G" }) ] } ],
    btn: View [ x = 50, y = 10, width = 120, height = 30 ] ]`);
  app.m.openFor(app.btn); settle();
  const shown = [];
  const walk = (v) => { if (typeof v.text === "string" && v.text !== "" && v.visible) shown.push(v.text); for (const c of v.childViews ?? []) walk(c); };
  walk(app.m);
  assert.deepEqual(shown, ["Group", Keys.keyLabel("Ctrl+G")]);
  app.m.close();
});

await test("Menu: Return, Escape, Delete and Tab are drawn on a Mac and written out elsewhere", async () => {
  const { Keys, KEYS_ON_MAC } = await import("../runtime/dist/keys.js");
  const app = await boot(`App [ width = 800, height = 300,
    m: Menu [ items = { [ ({ id: "s", label: "Send", key: "Ctrl+Enter" }), ({ id: "x", label: "Stop", key: "Escape" }) ] } ],
    btn: View [ x = 50, y = 10, width = 120, height = 30 ] ]`);
  app.m.openFor(app.btn); settle();
  const typed = [], drawn = [];
  const walk = (v) => { if (typeof v.text === "string" && v.text !== "" && v.visible) typed.push(v.text); if (v.constructor.name === "KeyIcon") drawn.push(v.key); for (const c of v.childViews ?? []) walk(c); };
  walk(app.m);
  if (KEYS_ON_MAC) { assert.deepEqual(drawn, ["↩", "⎋"]); assert.ok(!typed.join("").match(/[↩⎋]/), typed.join(" ")); }
  else { assert.deepEqual(drawn, []); assert.ok(typed.includes("Ctrl+Enter") && typed.includes("Esc"), typed.join(" ")); }
  assert.ok(app.m.widestKey >= Keys.keyLabel("Escape").length, "the key column has room for them");
  app.m.close();
});

await test("Menu: on a phone a submenu's rows take the menu's place, under a row that goes back", async () => {
  const app = await boot(`App [ width = 390, height = 700,
    m: Menu [ items = { [ ({ id: "a", label: "Find" }), ({ id: "b", label: "More", submenu: [ ({ id: "c", label: "Inside" }) ] }) ] } ],
    btn: View [ x = 50, y = 10, width = 120, height = 30 ] ]`);
  const labels = () => { const out = []; const walk = (v) => { if (typeof v.text === "string" && v.text !== "" && v.visible) out.push(v.text); for (const c of v.childViews ?? []) walk(c); }; walk(app.m); return out; };
  app.m.openFor(app.btn); settle();
  assert.deepEqual(labels(), ["Find", "More"]);
  app.m._trail = [{ label: "More", items: [{ id: "c", label: "Inside" }] }]; settle();
  assert.deepEqual(labels(), ["More", "Inside"]);
  app.m._trail = []; settle();
  assert.deepEqual(labels(), ["Find", "More"]);
  app.m.close();
});

// A visitor's first click comes before the service worker is there, and only a folder with a page
// of its own answers without it: a `.declare` address would download.
await test("the homepage links to programs by their folders, and each folder has a page", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  for (const f of ["apps/homepage/homepage.declare", "apps/homepage/how-it-works/article.declare"]) {
    const links = [...readFileSync(new URL("../" + f, import.meta.url), "utf8").matchAll(/app\.site \+ "(apps\/[^"?#]*)/g)].map((m) => m[1]);
    assert.ok(links.length > 0);
    for (const to of links) assert.ok(to.endsWith("/") && existsSync(new URL(`../${to}index.html`, import.meta.url)), `${f}: ${to}`);
  }
});

await test("Button: its own padding widens it — the label keeps its room instead of leaving the box", async () => {
  const app = await boot(`App [ width = 400, height = 300,
    a: Button [ label = "Save changes" ],
    b: Button [ label = "Save changes", padding = [6, 28, 6, 28] ],
    c: Button [ label = "Save changes", padding = 10 ] ]`);
  assert.equal(app.b.width - app.a.width, 56, "28 each side");
  assert.equal(app.c.width - app.a.width, 20, "10 each side");
});

// A Switch's label comes first and the switch after it; wider than both, the switch keeps
// to the trailing edge (a settings row). The words are part of the control, so a press on
// them toggles it.
await test("Switch: its label, then the switch, at the trailing edge when wider; a press on the words toggles", async () => {
  const app = await boot(`App [ width = 400, height = 300,
    bare: Switch [ accessibilityLabel = "Bare" ],
    sw: Switch [ y = 40, label = "Wi-Fi" ],
    row: Switch [ y = 80, label = "Wi-Fi", width = 300 ] ]`);
  assert.equal(app.bare.width, app.bare._track.width, "no label: the switch alone");
  assert.equal(app.sw.width, app.sw._cap.width + 12 + app.sw._track.width, "label, gap, switch");
  assert.equal(app.row._track.x + app.row._track.width, 300, "the switch at the trailing edge");
  app.sw.press(); settle();
  assert.equal(app.sw.checked, true);
});

// A rule wired once, at bind, that reads a view's content size hears the length
// its layout reports, even when the layout came after the binding: a Button's
// label that grows ("Creating…" back to "Create account") widens the button.
await test("Button: a label that grows widens the button again, and one that shrinks narrows it", async () => {
  const app = await boot(`App [ width = 500, height = 200, long: boolean = false,
    b: Button [ label = { app.long ? "Create account" : "Creating…" } ] ]`);
  app.$attach(new HeadlessBackend(), null);
  settle();
  const short = app.b.width;
  app.long = true; settle();
  const wide = app.b.width;
  assert.ok(wide > short, `the button widened: ${short} → ${wide}`);
  assert.equal(app.b._run._cap.truncated, false, "and its label is whole");
  app.long = false; settle();
  assert.equal(app.b.width, short, "and narrows back");
});

// ── DataGrid ──────────────────────────────────────────────────────────────

const GRID = `App [ width = 700, height = 400,
  d: Dataset { { "rows": [] } },
  g: DataGrid [ x = 10, y = 10, width = 600, height = 300, selects = "multi",
    items = { app.d.value.rows },
    columns = { [ { id: "id", title: "ID", width: 70 },
                  { id: "title", title: "Title", width: 280 },
                  { id: "state", title: "State", width: 110 } ] } ],
]`;

const ROWS = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: i, title: "Issue " + i, state: i % 2 ? "open" : "done" }));

const gridRows = (g) => g.body.children.filter((c) => c._isGridRow === true);
const cellsOf = (row) => row._cells.children.filter((c) => c._isGridCell === true);
const cellTexts = (row) => cellsOf(row).map((c) => c._drawn()?._t?.text);

await test("DataGrid: no children — rows from items, cells from the columns' records, offsets run", async () => {
  const app = await boot(GRID);
  app.d.value = { rows: ROWS(3) };
  settle();
  const cols = app.g._colData.value.cols;
  assert.deepEqual(cols.map((c) => c.id), ["id", "title", "state"], "a column's id is the field it shows");
  assert.deepEqual(cols.map((c) => c.x), [0, 70, 350], "running x offsets from plain widths");
  const rows = gridRows(app.g);
  assert.equal(rows.length, 3);
  assert.deepEqual(cellTexts(rows[1]), ["1", "Issue 1", "open"], "a cell with no class shows its field as text");
  assert.equal(app.g._hdr.y, 0, "the header takes the top of the grid's own box");
  assert.equal(app.g.scrolls, "none"); assert.equal(app.g.body.y, app.g.headerHeight, "the rows scroll in a pane under it");
  assert.equal(app.g.body.height, app.g.height - app.g.headerHeight, "…which takes the rest");
  assert.equal(app.g.body.y + rows[0].y, app.g.headerHeight, "rows begin below it — a layout placing the grid places header and rows together");
});

await test("DataGrid: header click is a SORT DELIVERY — it names a derivation, data stays the truth", async () => {
  const app = await boot(GRID);
  app.d.value = { rows: ROWS(3) };
  settle();
  app.g.headerClick("title");
  assert.equal(app.g.sortOn, "title");
  assert.equal(app.g.sortDir, "asc");
  app.g.headerClick("title");
  assert.equal(app.g.sortDir, "desc", "same column toggles");
  app.g.headerClick("state");
  assert.deepEqual([app.g.sortOn, app.g.sortDir], ["state", "asc"], "a new column starts ascending");
});

await test("DataGrid: reorder and resize are value-pattern state — deliveries an app may own", async () => {
  const app = await boot(GRID);
  app.d.value = { rows: ROWS(2) };
  settle();
  // drag "id" so its center passes "title"'s midpoint → the insertion bar
  // tracks (drop-commit: nothing re-derives mid-drag), then RELEASE commits
  app.g._dragCol = "id";
  app.g._dropAt = app.g._dropIndexFor(300);
  settle();
  assert.equal(app.g._dropAt, 2, "the bar shows the would-be slot");
  assert.ok(app.g._dropBarX(app.g._dropAt) > 0, "…at a real boundary");
  app.g._commitDrop("id");
  settle();
  assert.deepEqual(app.g._currentOrder(), ["title", "id", "state"], "the release committed the reorder");
  assert.equal(app.g._dragCol, "", "drag state cleared");
  assert.deepEqual(cellTexts(gridRows(app.g)[0]), ["Issue 0", "0", "done"], "cells follow the order");
  app.g.applyColumnWidth("title", 150);
  settle();
  const cols = app.g._colData.value.cols;
  assert.deepEqual(cols.map((c) => [c.id, c.x]), [["title", 0], ["id", 150], ["state", 220]],
    "a width override reflows every offset");
  // an app override owns the state
  const app2 = await boot(`App [ width = 700, height = 400,
    got: array = null,
    d: Dataset { { "rows": [] } },
    g: DataGrid [ x = 10, y = 10, width = 600, height = 300, items = { app.d.value.rows },
      columns = { [ { id: "a", title: "A", width: 100 }, { id: "b", title: "B", width: 100 } ] },
      applyColumnOrder(ord: array) { app.got = ord } ],
  ]`);
  app2.d.value = { rows: [{ id: 1, a: 1, b: 2 }] };
  settle();
  app2.g._dragCol = "a";
  app2.g._dropAt = app2.g._dropIndexFor(190);
  app2.g._commitDrop("a");
  settle();
  assert.deepEqual(app2.got, ["b", "a"], "the reorder delivered up");
  assert.equal(app2.g.order, null, "…and the slot stayed the app's (press-never-writes)");
});

await test("DataGrid: the Table contract rides along — selection over grid rows, as the app's own records", async () => {
  const app = await boot(GRID);
  app.d.value = { rows: ROWS(4) };
  settle();
  const rows = gridRows(app.g);
  rows[1].onClick();
  settle();
  assert.equal(app.g.selectedItem, app.d.value.rows[1], "a grid row selects its item — the dataset's own record");
  assert.equal(rows[1].selected, true);
  app.g.rowClick(3, app.d.value.rows[3], false, true);
  settle();
  assert.deepEqual(app.g.selection.map((r) => r.id), [1, 2, 3], "ranges too");
});

await test("DataGrid: a column's cell is a class of the app's own, bound to its row's record — and writes it", async () => {
  const app = await boot(`
  class DoneCell extends View [ width = 100%, height = 100%,
    box: Checkbox [ label = "", accessibilityLabel = "Done", x = center, y = center,
      checked = :done, commit(v: boolean) { :done = v } ] ]
  App [ width = 700, height = 400,
    d: Dataset { { "rows": [ { "id": 1, "title": "One", "done": false }, { "id": 2, "title": "Two", "done": true } ] } },
    g: DataGrid [ x = 10, y = 10, width = 650, height = 300, items = { app.d.value.rows },
      columns = { [ { id: "title", title: "Title", width: 240, edit: true },
                    { id: "done", title: "Done", width: 70, cell: "DoneCell" } ] } ],
  ]`);
  const rows = gridRows(app.g);
  const [title1, done1] = cellsOf(rows[0]);
  const done2 = cellsOf(rows[1])[1];
  assert.deepEqual([title1._kind(), done1._kind()], ["editor", "own"]);
  assert.equal(title1._drawn().constructor.name, "DataGridText", "an edit column's cell shows its text until it is selected");
  assert.equal(done1._drawn().constructor.name, "DoneCell", "the column's class is what the cell draws");
  assert.deepEqual([done1._drawn().box.checked, done2._drawn().box.checked], [false, true],
    "each copy reads its own row's record");
  done1._drawn().box.edit(true);
  settle();
  assert.equal(app.d.value.rows[0].done, true, "the app's class writes its row's record — the dataset's own");
  assert.equal(app.d.value.rows[1].done, true, "…and no other");
  // an edit column writes as you type, and Esc puts back where the edit began
  const later = async () => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 20)); settle(); } };
  Focus.focus(app.g); app.g.activeIndex = 0; app.g.activeItem = app.d.value.rows[0]; app.g.activeCol = 0;
  await later();
  const ed = title1._editor();
  assert.ok(ed != null && Focus.getFocus() === ed, "the selected cell's field holds the keyboard");
  ed._typed("Renamed");   // what the native element reports as the person types
  await later();
  assert.equal(app.d.value.rows[0].title, "Renamed", "typing writes the record live");
  ed.onKeyDown({ key: "Escape", shift: false, ctrl: false, alt: false, meta: false, repeat: false, code: "Escape" });
  settle();
  assert.equal(app.d.value.rows[0].title, "One", "Esc puts the text back");
  // the grid's keyboard: Space on a cell of the app's own presses its control
  app.g.activeIndex = 1; app.g.activeItem = app.d.value.rows[1]; app.g.activeCol = 1;
  settle();
  app.g._enterCell(app.g._activeCell(), " ");
  settle();
  assert.equal(app.d.value.rows[1].done, false, "Space pressed the row's checkbox");
});

await test("DataGrid: the grid's text editor keeps a number field a number; text that is not one yet writes nothing", async () => {
  const app = await boot(`App [ width = 500, height = 300,
    d: Dataset { { "rows": [ { "id": 1, "qty": 3 } ] } },
    g: DataGrid [ width = 400, height = 200, items = { app.d.value.rows },
      columns = { [ { id: "qty", title: "Qty", width: 120, edit: true } ] } ] ]`);
  const later = async () => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 20)); settle(); } };
  Focus.focus(app.g); app.g.activeIndex = 0; app.g.activeItem = app.d.value.rows[0]; app.g.activeCol = 0;
  await later();
  const ed = app.g._activeCell()._editor();
  ed._typed("42"); await later();
  assert.equal(app.d.value.rows[0].qty, 42, "typed digits land as a number");
  ed._typed("-"); await later();
  assert.equal(app.d.value.rows[0].qty, 42, "a lone '-' is not a number yet: nothing written");
  ed._typed("-7"); await later();
  assert.equal(app.d.value.rows[0].qty, -7);
});

await test("DataGrid: Tab in an open text edit ends it and moves a cell along, wrapping rows; Shift-Tab back", async () => {
  const app = await boot(`App [ width = 700, height = 400,
    d: Dataset { { "rows": [ { "id": 1, "a": "A1", "b": "B1" }, { "id": 2, "a": "A2", "b": "B2" } ] } },
    g: DataGrid [ x = 10, y = 10, width = 650, height = 300, items = { app.d.value.rows },
      columns = { [ { id: "a", title: "A", width: 200, edit: true }, { id: "b", title: "B", width: 200, edit: true } ] } ] ]`);
  const later = async () => { for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 20)); settle(); } };
  const K = (key, shift = false) => ({ key, shift, ctrl: false, alt: false, meta: false, repeat: false, code: key });
  const at = () => [app.g.activeIndex, app.g.activeCol, app.g.editing];
  const tab = async (shift) => {
    app.g.editing = true; await later();
    app.g._activeCell()._editor().onKeyDown(K("Tab", shift)); await later();
  };
  Focus.focus(app.g); app.g.activeIndex = 0; app.g.activeItem = app.d.value.rows[0]; app.g.activeCol = 0;
  await later();
  await tab(false);
  assert.deepEqual(at(), [0, 1, false], "Tab: the next cell in the row, the edit ended");
  await tab(false);
  assert.deepEqual(at(), [1, 0, false], "Tab past the last column: the next row's first cell");
  await tab(true);
  assert.deepEqual(at(), [0, 1, false], "Shift-Tab: back across the row boundary");
  await tab(true); await tab(true);
  assert.deepEqual(at(), [0, 0, false], "Shift-Tab at the first cell stays");
});

await test("DataGrid: a heading record is a heading row — full width, no cells, passed over by selection and keys", async () => {
  const app = await boot(`App [ width = 700, height = 400,
    d: Dataset { { "rows": [ { "id": "h1", "heading": "Open" }, { "id": 1, "title": "One" }, { "id": 2, "title": "Two" },
                             { "id": "h2", "heading": "Done" }, { "id": 3, "title": "Three" } ] } },
    g: DataGrid [ x = 10, y = 10, width = 600, height = 300, selects = "multi", items = { app.d.value.rows },
      columns = { [ { id: "title", title: "Title", width: 240 } ] } ] ]`);
  const heads = app.g.body.children.filter((c) => c._isGridHeading === true);
  assert.equal(heads.length, 2, "two headings");
  assert.equal(gridRows(app.g).length, 3, "three ordinary rows");
  const texts = [];
  const walk = (v) => { if (v.constructor.name === "TextLabel") texts.push(v.text); for (const c of v.children ?? []) walk(c); };
  walk(heads[0]);
  assert.deepEqual(texts, ["Open"], "the grid's own heading draws the heading text");
  heads[0].onClick?.();
  app.g.rowClick(0, app.d.value.rows[0], false, false);
  settle();
  assert.equal(app.g.selection, null, "a heading is not selected");
  // arrows pass over headings
  const K = (key) => ({ key, shift: false, ctrl: false, alt: false, meta: false, repeat: false, code: key });
  app.g.onKeyDown(K("Home"));
  settle();
  assert.equal(app.g.activeIndex, 1, "Home lands on the first row, past the heading");
  app.g.onKeyDown(K("ArrowDown")); app.g.onKeyDown(K("ArrowDown"));
  settle();
  assert.equal(app.g.activeIndex, 4, "Down steps over the second heading");
  app.g.rowClick(1, app.d.value.rows[1], false, false);
  app.g.rowClick(4, app.d.value.rows[4], false, true);
  settle();
  assert.deepEqual(app.g.selection.map((r) => r.id), [1, 2, 3], "a range leaves the heading out");
});

await test("DataGrid: windowing composes — a window of rows in the pane under the header", async () => {
  const app = await boot(`App [ width = 700, height = 400,
    d: Dataset { { "rows": [] } },
    g: DataGrid [ x = 10, y = 10, width = 600, height = 300, items = { app.d.value.rows },
      columns = { [ { id: "id", title: "ID", width: 70 }, { id: "title", title: "Title", width: 280 } ] } ],
  ]`);
  app.d.value = { rows: ROWS(10000) };
  settle();
  const rows = gridRows(app.g);
  assert.ok(rows.length < 60, "10k rows, a window's worth of instances");
  const first = rows.find((r) => r.tableIndex() === 0);
  assert.ok(first !== undefined);
  assert.equal(first.y, 0, "row 0 is at the top of the pane, which is below the header");
  assert.deepEqual(cellTexts(first), ["0", "Issue 0"], "cells render in the window");
});

await test("DataGrid: a FOCUSED cell's row is never recycled — focus is touch (D5 focus-as-touched)", async () => {
  const { Focus } = await import("../runtime/dist/focus.js");
  // a control in a cell of the app's own class (a TextInput takes no focus in
  // this headless runtime; a Control does). Views are compared by identity
  // only: a failing assert.equal on a live view tries to print its whole graph,
  // which runs out of memory before it finishes.
  const same = (a, b, msg) => assert.ok(a === b, msg);
  const app = await boot(`
  class DoneCell extends View [ width = 100%, height = 100%,
    box: Checkbox [ label = "", accessibilityLabel = "Done", checked = :done, commit(v: boolean) { :done = v } ] ]
  App [ width = 700, height = 400,
    d: Dataset { { "rows": [] } },
    g: DataGrid [ x = 10, y = 10, width = 650, height = 300, items = { app.d.value.rows },
      columns = { [ { id: "id", title: "ID", width: 60 }, { id: "done", title: "Done", width: 80, cell: "DoneCell" } ] } ],
  ]`);
  app.d.value = { rows: Array.from({ length: 1000 }, (_, i) => ({ id: i, done: i % 2 == 1 })) };
  settle();
  const row = app.g.body.children.find((c) => c._isGridRow === true && c.tableIndex() === 3);
  const box = cellsOf(row)[1]._drawn().box;
  Focus.setRoot(app);
  Focus.focus(box);
  settle();
  same(Focus.getFocus(), box, "the cell's control has the focus");
  const rec = row.rec;
  app.g.body.scrollY = 20000; // the window leaves row 3 far behind
  settle();
  assert.ok(app.g.body.children.includes(row), "the focused row is RETAINED, not recycled or parked");
  same(row.rec, rec, "…still presenting ITS record — focus never teleports to another row");
  same(Focus.getFocus(), box, "focus itself is undisturbed");
  Focus.blur();
  app.g.body.scrollY = 0;
  settle();
});

// ── Segmented ─────────────────────────────────────────────────────────────

await test("Segmented: as wide as its labels need, equally or in proportion; a given width is shared out, and a label with too little room ends in an ellipsis inside its segment", async () => {
  const items = `items = { [ ({ id: "o", label: "Overview" }), ({ id: "c", label: "Comfortable" }), ({ id: "d", label: "Detail" }), ({ id: "f", label: "Fit" }) ] }`;
  const app = await boot(`use [ TextSmallIcon, TextLargeIcon ]
App [ width = 900, height = 300,
    eq: Segmented [ ${items} ],
    pr: Segmented [ segmentWidths = "proportional", ${items} ],
    narrow: Segmented [ width = 200, ${items} ],
    icons: Segmented [ items = { [ ({ id: "s", icon: "TextSmallIcon", label: "Smaller text" }), ({ id: "l", icon: "TextLargeIcon", label: "Larger text" }) ] } ] ]`);
  // whether a label is cut short is measured, and measuring starts when a renderer is attached
  app.$attach(new HeadlessBackend(), null);
  settle();
  const fits = (seg) => { const t = seg._t, inset = seg.parent.parent._inset; return t.x >= inset - 0.5 && t.x + t.width <= seg.width - inset + 0.5; };
  // no width: every label whole, segments equal, each label inside its margins
  const eq = app.eq.segs();
  assert.ok(eq.every((s) => !s._t.truncated), "with no width, no label is cut short");
  assert.ok(eq.every((s) => Math.abs(s.width - eq[0].width) < 0.01), "equal by default");
  assert.ok(eq.every(fits), "each label keeps its margin at both sides");
  // proportional: each as wide as its own label needs, so narrower overall
  const pr = app.pr.segs();
  assert.ok(pr[1].width > pr[3].width, "Comfortable's segment is wider than Fit's");
  assert.ok(app.pr.width < app.eq.width, "proportional needs less room than equal");
  assert.ok(pr.every((s) => !s._t.truncated));
  // a given width is honored and shared out; a long label ends in an ellipsis, inside its segment
  const nw = app.narrow.segs();
  assert.equal(app.narrow.width, 200, "the width given is the width it has");
  assert.ok(nw.every((s) => Math.abs(s.width - nw[0].width) < 0.01), "shared equally");
  assert.equal(nw[1]._t.truncated, true, "Comfortable doesn't fit its share");
  assert.equal(nw[1]._t.maxLines, 1, "…and is drawn as one line ending in an ellipsis");
  assert.ok(nw.every(fits), "…and still stays inside its segment's margins");
  assert.equal(nw[1].accessibilityLabel, "Comfortable", "a screen reader hears the whole label");
  // an icon segment is as wide as its icon and margins, at least segmentMinWidth, named by its label
  const ic = app.icons.segs();
  assert.ok(ic.every((s) => s.width >= app.icons.segmentMinWidth - 0.01));
  assert.equal(ic[0].accessibilityLabel, "Smaller text", "an icon segment is named by its label");
  // the pill sits on the chosen segment, at its width
  app.eq.value = "c"; settle();
  app.eq._lane = 1; settle();
  assert.ok(Math.abs(app.eq._pill.x - eq[1].x) < 0.5 && Math.abs(app.eq._pill.width - eq[1].width) < 0.5, "the pill covers the chosen segment");
  app.pr._lane = 1.5; settle();
  const mid = (pr[1].width + pr[2].width) / 2;
  assert.ok(Math.abs(app.pr._pill.width - mid) < 0.5, "between segments of different widths the pill's width blends");
});

await test("Segmented: every segment is a STOP — tab to an inactive choice, Space picks; arrows rove", async () => {
  const { Focus } = await import("../runtime/dist/focus.js");
  const app = await boot(`App [ width = 500, height = 200,
    page: string = "a",
    s: Segmented [ x = 20, y = 20,
      value = { app.page },
      commit(v: object) { app.page = "" + v },
      items = { [ ({ id: "a", label: "Alpha" }), ({ id: "b", label: "Beta" }), ({ id: "c", label: "Gamma" }) ] },
    ],
  ]`);
  const s = app.s;
  const segs = s.segs();
  assert.equal(segs.length, 3);
  assert.equal(segs[0].focusable, true, "a segment IS a tab stop — inactive choices are reachable");
  assert.equal(segs[0].on, true, "the value elects the active segment");
  // click picks; the use-site input owns the value
  segs[2].onClick();
  settle();
  assert.equal(app.page, "c", "delivered to the app");
  assert.equal(segs[2].on, true, "…and the constraint re-elects");
  // tab to an INACTIVE segment and pick it from the keyboard
  Focus.setRoot(app);
  Focus.focus(segs[0]);
  settle();
  assert.equal(segs[0].on, false, "focused an inactive choice");
  segs[0].onKeyDown(KEY(" "));
  settle();
  assert.equal(app.page, "a", "Space picked it — the Control activation path");
  // arrows ROVE focus (not the value)
  segs[0].onKeyDown(KEY("ArrowRight"));
  settle();
  assert.equal(Focus.getFocus(), segs[1], "arrows rove focus across segments");
  assert.equal(app.page, "a", "…without changing the value");
  const fs = segs[1].focusShape();
  assert.ok(fs != null && fs.rad === 6, "the ring hugs the segment's pill");
  Focus.blur();
});

await test("Segmented: a choice with an address is a real link — declared, not navigated by hand; replace follows the group", async () => {
  const r = await (await import("../compiler/dist/compile-node.js")).compile(`App [ width = 500, height = 200,
    s: Segmented [ replace = true, items = { [ ({ id: "g", label: "Guide", address: "guide" }), ({ id: "x", label: "Plain" }) ] } ],
    guide: View [ shows = "guide" ] ]`);
  assert.deepEqual((r.warnings ?? []).map((w) => w.message), [], "no crawl-edge lint from library code");
  const app = await boot(`App [ width = 500, height = 200, picked: string = "",
    s: Segmented [ replace = true, commit(v: object) { app.picked = "" + v },
      items = { [ ({ id: "g", label: "Guide", address: "guide" }), ({ id: "x", label: "Plain" }) ] } ],
    guide: View [ shows = "guide" ] ]`);
  const [g, x] = app.s.segs();
  assert.equal(g.link, "#guide", "the segment declares its destination");
  assert.equal(g.replace, true, "…with the group's history verb");
  assert.equal(x.link, "", "a choice with no address is no link");
  g.onClick(); settle();
  assert.equal(app.picked, "g", "the click still delivers the pick");
});

await test("DataGrid: columns are data — one added or removed, the model follows", async () => {
  const app = await boot(`App [ width = 500, height = 200,
    cols: array = { [ { id: "a", title: "A", width: 100 } ] },
    d: Dataset { { "rows": [ { "id": 1, "a": "x", "b": "y" } ] } },
    g: DataGrid [ width = 400, height = 120, items = { app.d.value.rows }, columns = { app.cols } ] ]`);
  assert.equal(app.g._colData.value.cols.length, 1);
  app.cols = [...app.cols, { id: "b", title: "B", width: 100 }];
  settle();
  assert.equal(app.g._colData.value.cols.length, 2, "the new column is in the model");
  assert.deepEqual(cellTexts(gridRows(app.g)[0]), ["x", "y"], "…and in every row");
});

// A warning is about the author's code. The library's own code must raise none
// in a program that merely uses it — the author cannot act on it. (A switch, a
// slider, a progress bar and a field show no name of their own, nor a gauge or a
// combobox left without its label or placeholder, so the program names them, as an
// author's must: unnamed, each earns its use site a warning, which is the point.)
await test("the library raises no warnings in a program that uses it", async () => {
  const r = await (await import("../compiler/dist/compile-node.js")).compile(`App [ width = 600, height = 600,
    col: View [ layout: SimpleLayout [ axis = y ],
    Button [ label = "b" ], Checkbox [ label = "c" ], Switch [ accessibilityLabel = "s" ], Slider [ accessibilityLabel = "v" ], ProgressBar [ accessibilityLabel = "p" ], Gauge [ label = "g" ],
    Segmented [ items = { [ ({ id: "a", label: "A", location: "a" }) ] } ], Combobox [ placeholder = "o" ], TextInput [ accessibilityLabel = "t" ], AppearanceSwitch [ ],
    RadioGroup [ Radio [ choice = "a", label = "A" ] ], Field [ ], Card [ ], Divider [ ],
    Accordion [ AccordionPane [ ] ], Menu [ ], MenuBar [ ], ContextMenu [ ], Dialog [ ], Tooltip [ ], Icon [ ] ] ]`);
  assert.deepEqual((r.errors ?? []).map((e) => e.message), []);
  assert.deepEqual((r.warnings ?? []).map((e) => e.message), []);
});

// ── AUTO-PROVIDED SINGLETON splices at the ROOT's close, not the file's last
// `]` (field report 2026-09-02). A `script { }` after the App holding a
// bracket-indexed read (`lay[id]`) put the LAST `]` inside the script; the
// FocusRing (auto-provided by any Control) spliced INTO `lay[id]`, and the
// program died in evalScript with `Unexpected token ']'`. The splice now
// finds the App's own matching close by a balanced scan.

await test("an auto-provided singleton splices at the App's close even with a bracketed script after it", async () => {
  const app = await boot(`App [ width = 400, height = 100,
    b: Button [ x = 24, y = 40, label = "Go" ]
    ]

script {
    function pick(lay: Record<string, number>, id: string): number {
        return lay[id]
    }
}`);
  // booted at all == the syntax error is gone; the FocusRing landed as an App
  // child (Button + the provided ring), and the script function is callable
  const names = app.children.map((c) => c.constructor.name);
  assert.ok(names.includes("FocusRing"), "the ring was provided as an App child: " + names.join(", "));
  assert.equal(app.b.constructor.name, "Button", "the Button is intact, not swallowed by the splice");
});

await test("the same holds for a class declared after the root", async () => {
  const app = await boot(`App [ width = 400, height = 100, b: Button [ label = "Go" ] ]

class Tail extends View [ tags: string[] = [], t: Text [ text = "x" ] ]`);
  assert.ok(app.children.map((c) => c.constructor.name).includes("FocusRing"), "singleton still lands");
});

// ── A layout claiming a slot its CHILD authored is contained, once (field
// report 2026-09-02, the market-map storm). On a shape-driven rearm the
// conflict re-fired every reactive wave and threw out of the settle — 365
// errors, a half-broken app. Now: reported once, the author keeps the slot,
// the layout arranges the rest, no throw.

await test("a place() slot that a child authored is left to the author, reported once — no rearm storm", async () => {
  const errs = [];
  const orig = console.error;
  console.error = (...a) => errs.push(a.join(" "));
  let app;
  try {
    app = await boot(`class Band extends View [ height = 20, fill = navy, t: Text [ text = "x" ] ]
class MarketLayout extends Layout [
    place() -> array {
        const kids = this.laid()
        const sized = app.sized
        return kids.map((k, i) => {
            const box = ({ x: 0, y: i * 22 }) as any
            // the size keys are COMPUTED, so what this layout places cannot be
            // read from its source: the runtime judges it (the case under test)
            if (i == 1 && sized) for (const key of ["w", "h"]) box[key] = key == "w" ? 100 : 20
            return box
            })
        }
    ]
App [ width = 300, height = 120, sized: boolean = false,
    col: View [ layout: MarketLayout [ ],
        Band [ ], Band [ width = { app.width - 40 } ], Band [ ] ]
    ]`);
    // flip the shape repeatedly — each wave that introduces the w on the
    // authored-width child would have thrown out of the settle
    for (let n = 0; n < 4; n++) { app.sized = !app.sized; settle(); }
  } finally {
    console.error = orig;
  }
  const conflicts = errs.filter((e) => /does not declare its width/.test(e));
  assert.equal(conflicts.length, 1, "reported once across four rearms, not per wave: " + conflicts.length);
  assert.equal(app.col.children[1].width, 260, "the author's width (300-40) held throughout");
});

await test("y = center centers the BOX; TextLabel cap-centers; a Button's label is a TextLabel (centering flip 2026-09-06)", async () => {
  const app = await boot(`App [ width = 300, height = 120,
      b: Button [ x = 10, y = 10, label = "Save" ],
      box: View [ x = 10, y = 60, width = 120, height = 44,
          raw: Text      [ x = 4, height = 44, text = "Save", y = center ],
          lab: TextLabel [ x = 60, text = "Save" ] ] ]`);
  const raw = app.box.raw, lab = app.box.lab;
  // a raw Text now box-centers — EXACT (P - height)/2, no metrics (the flip)
  assert.equal(raw.y, (44 - raw.height) / 2, "y = center on a Text centers the box");
  // TextLabel cap-centers, from its own live baseline/capHeight
  const cap = lab.parent.height / 2 - lab.baseline + lab.capHeight / 2;
  assert.ok(Math.abs(lab.y - cap) < 0.01, `TextLabel cap-centers: y=${lab.y}, cap=${cap}`);
  // the pixel-matched controls kept their look: the Button's label IS a TextLabel,
  // landing exactly where y = center used to put it
  const find = (v) => { for (const c of (v.childViews ?? [])) { if (c.constructor.name === "TextLabel") return c; const d = find(c); if (d) return d; } return null; };
  const bl = find(app.b);
  assert.ok(bl, "the Button's label is a TextLabel");
  assert.ok(Math.abs(bl.y - (bl.parent.height / 2 - bl.baseline + bl.capHeight / 2)) < 0.01, "and it cap-centers (pixel-identical to the old y = center)");
});

// An icon is placed like any view: it declares no y of its own, so a row that
// centers its children centers it too (it used to refuse it, the icon's own
// `y = center` against the layout's), and a use site still places one by hand.
await test("an icon sits in a row that centers its children, and a use site places one by hand", async () => {
  const b = await compileProgram(`App [ width = 300, height = 100,
    row: View [ height = 40, layout: SimpleLayout [ axis = x, spacing = 8, align = center ],
        Text [ text = "Send" ], arrow: ArrowIcon [ iconSize = 16 ] ],
    alone: CloseIcon [ x = 10, y = center, iconSize = 16 ] ]`, { originDir: process.cwd() + "/library" });
  assert.equal(b.errors.length, 0, b.errors.map((e) => e.message).join("; "));
  const app = instantiate(b.program); settle();
  assert.equal(app.row.arrow.y, 12, "centered in the 40-high row");
  assert.equal(app.alone.y, 42, "centered in the App by its own use");
});

// ── 2026-11-11: what the Ledger runs built by hand ──────────────────────────

await test("Combobox creates: text that names no item is offered, and asked for, by name", async () => {
  const app = await boot(`App [ width = 400, height = 300, asked: string = "",
    c: Combobox [ x = 20, y = 20, creates = true, items = ["Acme", "Globex"],
      createRequested(t: string) { app.asked = t } ] ]`);
  const c = app.c;
  c.query = "Print"; c.filtering = true; c.syncList(); settle();
  assert.equal(c._offersNew(), true, "nothing is called Print");
  assert.equal(c.list.items.at(-1).id, "new", "the last row offers it");
  c.query = "acme"; c.syncList(); settle();
  assert.equal(c._offersNew(), false, "an item's own name is no new item");
  c.open(); c.query = "Printworks"; c.filtering = true; c.syncList(); settle();
  c._entry.onEnter(); settle();
  assert.equal(app.asked, "Printworks", "Return with nothing matching asks for it");
  assert.equal(c._entry.text, "Printworks", "the text stays while the new choice is made");
});

await test("RangeSlider: two thumbs that never cross, each on a step", async () => {
  const app = await boot(`App [ width = 400, height = 100, lo: number = 20, hi: number = 100,
    r: RangeSlider [ min = 0, max = 500, step = 5, accessibilityLabel = "Amount",
      value = { ({ low: app.lo, high: app.hi }) }, commit(v: object) { app.lo = v.low; app.hi = v.high } ] ]`);
  app.r.setHigh(10); settle();
  assert.deepEqual([app.lo, app.hi], [20, 20], "the high end stops at the low one");
  app.r.setLow(333); settle();
  assert.deepEqual([app.lo, app.hi], [20, 20], "and the low end at the high one");
  app.r.setHigh(333); settle();
  assert.equal(app.hi, 335, "on a step");
  app.r._lowThumb.accessibilityIncrement(); settle();
  assert.equal(app.lo, 25, "each thumb steps on its own");
  assert.equal(app.r._highThumb.accessibilityLabel, "Maximum amount");
});

await test("Stepper: digits typed together are one number, held to the range", async () => {
  const app = await boot(`App [ width = 300, height = 100, n: number = 2,
    s: Stepper [ min = 1, max = 50, value = { app.n }, accessibilityLabel = "Copies", commit(v: number) { app.n = v } ] ]`);
  app.s.onKeyDown(KEY("1")); app.s.onKeyDown(KEY("2")); settle();
  assert.equal(app.n, 12);
  app.s._typedAt = 0;
  app.s.onKeyDown(KEY("9")); app.s.onKeyDown(KEY("9")); settle();
  assert.equal(app.n, 50, "99 is held to max");
});

await test("DataGrid applyEdit: an edit goes through it — the default writes, false keeps the record", async () => {
  const src = (over) => `App [ width = 700, height = 400, sent: string = "",
    d: Dataset { { "rows": [ { "id": 1, "title": "One" } ] } },
    g: DataGrid [ width = 600, height = 300, items = { app.d.value.rows },
      columns = { [ { id: "title", title: "Title", width: 240, edit: true, commitOn: "end" } ] } ${over} ] ]`;
  const editAt = (a) => { a.g.activeIndex = 0; a.g.activeItem = a.d.value.rows[0]; a.g.activeCol = 0; settle(); a.g.editing = true; settle(); return cellsOf(gridRows(a.g)[0])[0]._drawn(); };
  const app = await boot(src(""));
  editAt(app).write("Two"); settle();
  assert.equal(app.d.value.rows[0].title, "Two", "by default it writes");
  const app2 = await boot(src(`, applyEdit(record: object, field: string, value: string) -> boolean { app.sent = field + "=" + value; return false }`));
  editAt(app2).write("Two"); settle();
  assert.equal(app2.sent, "title=Two", "the override hears it");
  assert.equal(app2.d.value.rows[0].title, "One", "and false keeps the record for the service's answer");
});

await test("ShortcutsPanel: provided once a program labels a binding — not for the library's own keys", async () => {
  const has = async (src) => JSON.stringify((await compileProgram(src, { originDir: process.cwd() + "/library" })).program).includes('"ShortcutsPanel"');
  assert.equal(await has(`App [ Button [ label = "x" ] ]`), false, "a Button's Space and Enter earn nothing");
  assert.equal(await has(`App [ keyBindings = { [ ({ key: "Ctrl+S", command: "save" }) ] }, save() { } ]`), false, "an unlabelled binding shows nowhere");
  assert.equal(await has(`App [ keyBindings = { [ ({ key: "Ctrl+S", command: "save", label: "Save" }) ] }, save() { } ]`), true);
});

summarize("library");
