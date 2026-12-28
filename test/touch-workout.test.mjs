// touch-workout — what a finger does, done the way a finger does it, and checked
// twice: once through the driver (drive.*, as an agent's script presses) and once
// as RAW touch events at the same point (page.touchscreen, past the driver). The
// program's own record must agree with both. Where the two paths disagree the
// tool is wrong; where both disagree with what a finger should do, the runtime is.
//
// Two programs, so each boots once: a page of SCREENS (a tap that swaps screens
// onto a field, a pinned bar, a row whose box covers its controls, a menu picked
// by finger, a smooth reveal and a tap on what it revealed, typing, select-all)
// and a page of GESTURES (a pane dragged, a strip swiped a page at a time, a
// hold, a pinch, a slider dragged, a switch and a segmented control tapped).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-touch-workout-");

function verify(file, script) {
  const asserts = join(DIR, `${script.name}.mjs`);
  writeFileSync(asserts, script.src);
  const r = spawnSync("node", [join(ROOT, "tools/verify.mjs"), file, "--assert", asserts], { cwd: ROOT, encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

// What both scripts share: a phone, a raw finger at a view's centre (or a point
// in it), and the view under a piece of text, found as a press there finds it.
const COMMON = `
export const device = { width: 390, height: 844, touch: true };
const at = (page, path, fx = 0.5, fy = 0.5) => page.evaluate((p, a, b) => {
  const d = window.__declare, n = d.inspect(p);
  return d.rootPoint(p, n.width * a, n.height * b);
}, path, fx, fy);
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0)))));
const rawTap = async (page, path, fx, fy) => { const c = await at(page, path, fx, fy); await page.touchscreen.tap(c.x, c.y); await frames(page); };
const rawDrag = async (page, path, dx, dy) => {
  const c = await at(page, path);
  const t = await page.touchscreen.touchStart(c.x, c.y);
  for (let i = 1; i <= 10; i++) { await t.move(c.x + dx * i / 10, c.y + dy * i / 10); await frames(page); }
  await t.end();
  await frames(page);
};
const read = (page, path, attr) => page.evaluate((p, a) => window.__declare.find(p)[a], path, attr);
const pathOfText = (page, words) => page.evaluate((w) => {
  for (const el of document.querySelectorAll("body *")) {
    if (el.children.length === 0 && el.textContent.trim() === w) {
      const r = el.getBoundingClientRect();
      if (r.width > 0) return window.__declare.pressAt(r.x + r.width / 2, r.y + r.height / 2)?.path ?? null;
    }
  }
  return null;
}, words);
`;

const SCREENS = join(DIR, "screens.declare");
writeFileSync(SCREENS, `App [ width = 390, height = 844,
    stage: string = "a", pays: number = 0, rowHits: number = 0, picked: string = "", vol: number = 50,
    layout: SimpleLayout [ axis = y, spacing = 0 ],
    one: View [ visible = { app.stage == "a" }, width = 100%, height = 420,
        go: Button [ x = 20, y = 300, width = 350, height = 50, label = "Continue", onClick() { app.stage = "b" } ],
        // pinned, but its parent does not scroll: the boot check names it
        stray: View [ ignoreScroll = true, ignoreLayout = true, x = 0, y = 0, width = 40, height = 40 ]
        ],
    two: View [ visible = { app.stage == "b" }, width = 100%, height = 420,
        field: TextInput [ x = 20, y = 290, width = 350, height = 60, accessibilityLabel = "Name" ],
        back: Button [ x = 20, y = 380, width = 350, height = 44, label = "Back", onClick() { app.stage = "a" } ]
        ],
    rows: View [ width = 100%, height = 80,
        row: View [ x = 20, y = 10, width = 350, height = 60,
            del: Button [ x = 230, y = 8, width = 110, height = 44, label = "Delete", onClick() { app.rowHits = app.rowHits + 1 } ],
            // the row's own box, laid over what it holds and taking no presses
            veil: View [ width = 350, height = 60 ]
            ]
        ],
    sizeBtn: Button [ x = 20, width = 200, height = 44, label = "Size", menu = { app.sizes } ],
    sizes: Menu [ items = { [ ({ id: "s", label: "Small" }), ({ id: "l", label: "Large" }) ] },
        picked(id: string) { app.picked = id } ],
    room: View [ width = 100%, height = 1400 ],
    form: View [ x = 20, width = 350,
        layout: SimpleLayout [ axis = y, spacing = 20 ],
        f1: TextInput [ width = 350, height = 48, accessibilityLabel = "First" ],
        f2: TextInput [ width = 350, height = 48, accessibilityLabel = "Second" ],
        vol: Slider [ width = 350, min = 0, max = 100, accessibilityLabel = "Volume",
            value = { app.vol }, commit(v: number) { app.vol = v } ]
        ],
    tail: View [ width = 100%, height = 600 ],
    bar: View [ ignoreScroll = true, ignoreLayout = true, y = end, width = 390, height = 64, fill = #DDE6F0,
        pay: Button [ x = 20, y = 10, width = 350, height = 44, label = "Pay", onClick() { app.pays = app.pays + 1 } ]
        ]
    ]`);

const GESTURES = join(DIR, "gestures.declare");
writeFileSync(GESTURES, `App [ width = 390, height = 844,
    page: number = 0, holds: number = 0, zoom: number = 1, base: number = 1,
    level: number = 50, on: boolean = false, mode: string = "a",
    layout: SimpleLayout [ axis = y, spacing = 12 ],
    pane: View [ width = 390, height = 200, scrolls = y,
        View [ width = 390, height = 1600, fill = #EEF1F4 ] ],
    // a strip that pages sideways under the finger: a horizontal claim, so a
    // vertical drag on it is still the page's
    strip: View [ width = 390, height = 140, claim = x, fill = #E4E8EE,
        grab: number = 0,
        onPointerDown(e: PointerEvent) { grab = app.page },
        onPointerUp(e: PointerUpEvent) { if (Math.abs(e.deltaX) > 60) app.page = Math.max(0, Math.min(3, grab + (e.deltaX < 0 ? 1 : -1))) } ],
    pad: View [ width = 390, height = 160, fill = #DDE6F0,
        onHold(e: PointerEvent) { app.holds = app.holds + 1 },
        onPinchStart(e: PinchEvent) { app.base = app.zoom },
        onPinch(e: PinchEvent) { app.zoom = app.base * e.scale } ],
    slider: Slider [ x = 20, width = 350, min = 0, max = 100, value = { app.level }, commit(v: number) { app.level = v } ],
    sw: Switch [ x = 20, checked = { app.on }, commit(v: boolean) { app.on = v }, accessibilityLabel = "On" ],
    seg: Segmented [ x = 20, width = 300, value = { app.mode },
        items = { [ ({ id: "a", label: "First" }), ({ id: "b", label: "Second" }) ] },
        commit(v: string) { app.mode = v } ],
    // a card in a scroller that a hold picks up and a drag then carries: a swipe
    // on it scrolls the deck, a hold-then-drag moves the card
    picked: boolean = false, carried: number = 0,
    deck: View [ width = 390, height = 160, scrolls = y,
        sheet: View [ width = 390, height = 800, fill = #EEF1F4,
            card: View [ x = 20, y = 20, width = 200, height = 60, fill = #C9D6E3,
                onHold(e: PointerEvent) { app.picked = true },
                onDrag(e: PointerEvent) { if (app.picked) app.carried = e.deltaY },
                onDragEnd(e: DragEndEvent) { app.picked = false } ] ] ],
    room: View [ width = 100%, height = 1200 ]
    ]`);

await test("screens: a tap that swaps screens, a pinned bar, a veiled row, a menu, a reveal, typing — by driver and by raw finger", () => {
  const r = verify(SCREENS, { name: "screens", src: COMMON + `
export default async ({ drive, expect, page }) => {
  // 1. a tap that opens a screen with a field under the finger focuses nothing
  await drive.click("app.one.go");
  await expect.attr("app", "stage", "b");
  await expect.attr("app.two.field", "focused", false);
  await drive.click("app.two.back");
  await rawTap(page, "app.one.go");
  expect.equal(await read(page, "app", "stage"), "b", "raw tap: the screen");
  expect.equal(await read(page, "app.two.field", "focused"), false, "raw tap: the new screen's field takes no focus");
  await rawTap(page, "app.two.back");

  // 2. a row's own box over its controls is not in a press's way — and a quick
  // tap shows the control pressed for a moment, then lets go
  await drive.click("app.rows.row.del");
  await expect.attr("app", "rowHits", 1);
  await expect.attr("app.rows.row.del", "pressed", true);
  await drive.wait(200);
  await expect.attr("app.rows.row.del", "pressed", false);
  await rawTap(page, "app.rows.row.del");
  expect.equal(await read(page, "app", "rowHits"), 2, "raw tap through the row's box");
  await expect.text("app.rows.row", "Delete");

  // 3. a drag that starts on a menu button scrolls the page and opens nothing; the
  // menu opens on a finger's tap (below)
  await page.evaluate(() => window.__declare.find("app.sizeBtn").scrollIntoView("center", false));
  await drive.wait(100);
  await rawDrag(page, "app.sizeBtn", 0, -150);
  expect.equal(await pathOfText(page, "Large"), null, "a drag that starts on a menu button opens no menu");
  await page.evaluate(() => window.__declare.find("app.sizeBtn").scrollIntoView("center", false));
  await drive.wait(100);

  // 3b. a menu picked by finger hands on its choice before the next step
  await drive.click("app.sizeBtn");
  // (its first opening slides in from closed, as every later one does: a finger taps an item once
  // it is there to see)
  await drive.wait(400);
  const large = await pathOfText(page, "Large");
  if (large === null) expect.fail("the open menu shows no 'Large' item");
  await drive.click(large);
  await expect.attr("app", "picked", "l");
  await rawTap(page, "app.sizeBtn");
  const small = await pathOfText(page, "Small");
  await rawTap(page, small);
  expect.equal(await read(page, "app", "picked"), "s", "raw tap on a menu item");

  // 4. a drag that starts on a field scrolls the page and leaves the field alone:
  // on a touch screen focus moves when the finger lifts where it landed, a tap
  await page.evaluate(() => window.__declare.find("app.form.f1").scrollIntoView("center", false));
  await drive.wait(100);
  const y0 = await page.evaluate(() => window.scrollY);
  await rawDrag(page, "app.form.f1", 0, -200);
  if (!(await page.evaluate(() => window.scrollY) > y0 + 50)) expect.fail("the drag from the field scrolled the page");
  expect.equal(await read(page, "app.form.f1", "focused"), false, "a drag that starts on a field does not focus it");
  await rawTap(page, "app.form.f1");
  expect.equal(await read(page, "app.form.f1", "focused"), true, "a tap on the field focuses it");

  // 4b. a slider a scroll starts on keeps its value; a tap sets it; a slide moves it.
  // The value moves with the drag, not the press (slider.declare, claim = x): a
  // finger's drag along the track is the slider's, a vertical one the page's, and a
  // tap is a click
  await page.evaluate(() => window.__declare.find("app.form.vol").scrollIntoView("center", false));
  await drive.wait(100);
  const y1 = await page.evaluate(() => window.scrollY);
  await rawDrag(page, "app.form.vol", 0, -200);
  if (!(await page.evaluate(() => window.scrollY) > y1 + 50)) expect.fail("the drag from the slider scrolled the page");
  expect.equal(await read(page, "app", "vol"), 50, "a scroll that starts on a slider leaves its value");
  await page.evaluate(() => window.__declare.find("app.form.vol").scrollIntoView("center", false));
  await drive.wait(100);
  await rawTap(page, "app.form.vol", 0.8, 0.5);
  const tapped = await read(page, "app", "vol");
  if (!(tapped > 70 && tapped < 90)) expect.fail("a tap at 80% of the track sets about 80 — got " + tapped);
  await rawDrag(page, "app.form.vol", -120, 0);
  const slid = await read(page, "app", "vol");
  if (!(slid < tapped - 20)) expect.fail("a slide to the left lowers the value — " + tapped + " → " + slid);

  // 5. a smooth reveal, then a tap on what it revealed: the tap lands on it
  await page.evaluate(() => window.__declare.find("app.form.f2").scrollIntoView("start", true));
  await drive.click("app.form.f2");
  await expect.attr("app.form.f2", "focused", true);

  // 6. typing, a chord, and select-all over a value
  await drive.type("hello");
  await expect.attr("app.form.f2", "text", "hello");
  await drive.selectAll("app.form.f2");
  await drive.type("x");
  await expect.attr("app.form.f2", "text", "x");

  // 7. a bar at the window's foot is held there by the browser, not by script
  const anchored = await page.evaluate(() => { const el = window.__declare.find("app.bar").$surface.element; return [el.style.position, el.style.top, el.style.bottom].join(" "); });
  expect.equal(anchored, "fixed auto 0px", "the bar's own anchoring");

  // 8. a bar pinned to the window takes its presses wherever the page is
  await page.evaluate(() => window.scrollTo(0, 900));
  await drive.wait(100);
  await drive.click("app.bar.pay");
  await expect.attr("app", "pays", 1);
  await rawTap(page, "app.bar.pay");
  expect.equal(await read(page, "app", "pays"), 2, "raw tap on the pinned bar");
};
` });
  assert.ok(r.ok, r.out);
  assert.match(r.out, /app\.one\.stray has ignoreScroll, but its parent app\.one does not scroll/, "the boot check names a pin with nothing to pin against");
});

await test("a hold then a drag carries what the hold picked up, where a swipe would scroll (drive.hold's thenDrag)", () => {
  const r = verify(GESTURES, { name: "hold-drag", src: COMMON + `
export default async ({ drive, expect, page }) => {
  await drive.hold("app.deck.sheet.card", 700, { thenDrag: [0, 50] });
  const c = await read(page, "app", "carried");
  if (!(c > 40)) expect.fail("the hold picked the card up and the drag carried it 50: " + c);
  await expect.attr("app", "picked", false);
  expect.equal(await read(page, "app.deck", "scrollY"), 0, "the carry did not scroll the deck");
  // the same finger without the hold: the deck's scroll, the card left where it is
  await drive.drag("app.deck.sheet.card", 0, -60);
  const s = await read(page, "app.deck", "scrollY");
  if (!(s > 30)) expect.fail("a swipe on the card scrolls the deck: " + s);
  expect.equal(await read(page, "app", "carried"), c, "the swipe carried nothing");
};
` });
  assert.ok(r.ok, r.out);
});

await test("gestures: a pane dragged, a strip paged, hold, pinch, slider, switch, segmented — by driver and by raw finger", () => {
  const r = verify(GESTURES, { name: "gestures", src: COMMON + `
export default async ({ drive, expect, page }) => {
  // a finger's drag in a pane scrolls it
  await drive.drag("app.pane", 0, -150);
  const s1 = await read(page, "app.pane", "scrollY");
  if (!(s1 > 80)) expect.fail("driver drag: the pane scrolled " + s1);
  await rawDrag(page, "app.pane", 0, -150);
  const s2 = await read(page, "app.pane", "scrollY");
  if (!(s2 > s1 + 80)) expect.fail("raw drag: the pane scrolled " + s1 + " → " + s2);

  // a sideways swipe pages the strip; the claim keeps it out of the page's scroll
  await drive.drag("app.strip", -150, 0);
  await expect.attr("app", "page", 1);
  await rawDrag(page, "app.strip", -150, 0);
  expect.equal(await read(page, "app", "page"), 2, "raw swipe pages the strip");

  // a hold, and a pinch
  await drive.hold("app.pad", 700);
  await expect.attr("app", "holds", 1);
  await drive.pinch("app.pad", 2);
  await expect.approx("app", "zoom", 2, 0.1);

  // a slider dragged, by driver and by finger
  const v0 = await read(page, "app", "level");
  await drive.drag("app.slider", 80, 0);
  const v1 = await read(page, "app", "level");
  if (!(v1 > v0 + 10)) expect.fail("driver drag on the slider: " + v0 + " → " + v1);
  await rawDrag(page, "app.slider", -120, 0);
  const v2 = await read(page, "app", "level");
  if (!(v2 < v1 - 10)) expect.fail("raw drag on the slider: " + v1 + " → " + v2);

  // a switch and a segmented control, tapped
  await drive.click("app.sw");
  await expect.attr("app", "on", true);
  await rawTap(page, "app.sw");
  expect.equal(await read(page, "app", "on"), false, "raw tap on the switch");
  await drive.clickAt("app.seg", 225, 16);
  await expect.attr("app", "mode", "b");
  await rawTap(page, "app.seg", 0.25, 0.5);
  expect.equal(await read(page, "app", "mode"), "a", "raw tap on the first segment");
};
` });
  assert.ok(r.ok, r.out);
});

await test("a tap whose own pressed look shrinks its row, under the pane keeping the reader's place, is still a tap (the program's scroll is not the finger's)", () => {
  // (a row partly scrolled past at the pane's top: its control shrinks on press, the row with it,
  // and the pane moves to keep the reader's place — a scroll under a still finger that is the
  // runtime's own write, which input.ts once took for the browser taking the gesture)
  const file = join(DIR, "shrink-tap.declare");
  writeFileSync(file, `App [ width = 390, height = 844, hits: number = 0,
    rows: Dataset [ contents = { ({ items: Array.from({ length: 60 }, (_, i) => ({ id: i })) }) } ],
    scroller: View [ width = 390, height = 700, scrolls = y, scrollAnchor = end,
        list: View [ width = 390, datapath = { app.rows.value }, layout: SimpleLayout [ axis = y, spacing = 8 ],
            Row [ datapath = :items[], virtualize = true ] ] ] ]
class Row [ width = 390, padding = [6, 14, 6, 6],
    layout: SimpleLayout [ axis = x, spacing = 10, align = center ],
    play: Control [ width = 38, height = 38, cornerRadius = 19, fill = #3366FF,
        scale = { pressed ? 0.94 : 1 }, pivotX = 19, pivotY = 19,
        accessibilityLabel = { "Play " + (:id ?? 0) },
        press() { app.hits = app.hits + 1 } ],
    Text [ text = { "message " + (:id ?? 0) } ] ]
`);
  const r = verify(file, { name: "shrink-tap", src: `
export const device = { width: 390, height: 844, touch: true };
export default async ({ drive, page, expect }) => {
  await page.evaluate(() => window.__declare.find("app").scroller.scrollTo(1700));
  await drive.waitReal(400);
  await page.evaluate(() => { const a = window.__declare.find("app"), s = a.scroller; s.scrollTo(a.scroller.list.childViews.find((r) => r.play.accessibilityLabel === "Play 30").y + 4); });
  await drive.waitReal(500);
  const b = await page.getByRole("button", { name: "Play 30" }).boundingBox();
  await drive.clickAt("app", b.x + 19, b.y + 19);
  await expect.attr("app", "hits", 1);
};
` });
  assert.ok(r.ok, r.out);
});

summarize("touch-workout");
