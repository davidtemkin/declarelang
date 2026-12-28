// look-touch — declare-look (and the verify driver under it) presses as the device
// does: under --touch every press, drag, hold and pinch is a finger (touch events);
// without it, a mouse, and a pinch is a trackpad's (ctrl-wheel). A mouse in a
// phone-sized window hovers, never claims a gesture, and passed checks a finger
// failed — the gap this holds closed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { test, summarize, tempDir } from "./harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = tempDir("declare-look-touch-");
const FILE = join(DIR, "probe.declare");
writeFileSync(FILE, `App [ width = 390, height = 844,
    taps: number = 0, holds: number = 0, starts: number = 0, wheelPinches: number = 0,
    zoom: number = 1, base: number = 1,
    tStarts: number = 0, tWheelPinches: number = 0,
    pad: View [ x = 20, y = 20, width = 170, height = 200, fill = #DDE6F0,
        onClick() { app.taps = app.taps + 1 },
        onHold(e: PointerEvent) { app.holds = app.holds + 1 },
        onPinchStart(e: PinchEvent) { app.starts = app.starts + 1; app.base = app.zoom },
        onPinch(e: PinchEvent) { app.zoom = app.base * e.scale },
        onWheel(e: WheelEvent) { if (e.pinch) { app.wheelPinches = app.wheelPinches + 1; app.zoom = app.zoom * Math.exp(-e.deltaY / 100) } } ],
    // the same, its onPinch for fingers only: a trackpad's pinch stays on the wheel stream
    tpad: View [ x = 200, y = 20, width = 170, height = 200, fill = #F0E6DD, pinchDevices = touch,
        onPinchStart(e: PinchEvent) { app.tStarts = app.tStarts + 1 },
        onPinch(e: PinchEvent) { },
        onWheel(e: WheelEvent) { if (e.pinch) app.tWheelPinches = app.tWheelPinches + 1 } ],
    pane: View [ x = 20, y = 240, width = 350, height = 300, scrolls = y,
        View [ width = 350, height = 2000, fill = #EEF1F4, onClick() { } ] ],
    // a surface that pans under one finger and zooms under two (10-touch.md)
    lens: View [ x = 20, y = 560, width = 350, height = 200, fill = #E4EDE6, trail: string = "",
        onPointerDown(e: PointerEvent) { this.trail = this.trail + "d" },
        onPointerMove(e: PointerEvent) { if (!this.trail.endsWith("m")) this.trail = this.trail + "m" },
        onPinchStart(e: PinchEvent) { this.trail = this.trail + "P" },
        onPinchEnd(e: PinchEvent) { this.trail = this.trail + "E" } ] ]`);

function look(...args) {
  const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), FILE, ...args], { cwd: ROOT, encoding: "utf8" });
  const out = {};
  for (const m of (r.stdout ?? "").matchAll(/^(\S+) = (.*)$/gm)) (out[m[1]] ??= []).push(JSON.parse(m[2]));
  assert.equal(r.status, 0, (r.stdout ?? "") + (r.stderr ?? ""));
  return out;
}

await test("--touch: a tap leaves nothing hovered; a finger's drag scrolls a pane; a hold fires onHold", () => {
  const r = look("--touch", "--size", "390x844",
    "--click", "app.pad", "--read", "app.taps", "--read", "app.pad.hovered",
    "--drag", "app.pane", "0,-200", "--read", "app.pane.scrollY",
    "--hold", "app.pad", "--read", "app.holds");
  assert.deepEqual(r["app.taps"], [1], "the tap is a click");
  assert.deepEqual(r["app.pad.hovered"], [false], "a lifted finger hovers nothing");
  assert.ok(r["app.pane.scrollY"][0] > 100, `a finger's drag scrolls the pane (scrollY ${r["app.pane.scrollY"][0]})`);
  assert.deepEqual(r["app.holds"], [1], "a press held fires onHold");
});

await test("--pinch: two fingers under --touch, and a trackpad pinch without it, both reach onPinch; with pinchDevices = touch the trackpad's stays on onWheel (e.pinch)", () => {
  const t = look("--touch", "--size", "390x844", "--pinch", "app.pad", "2",
    "--read", "app.starts", "--read", "app.wheelPinches", "--read", "app.zoom");
  assert.deepEqual([t["app.starts"][0], t["app.wheelPinches"][0]], [1, 0], "fingers: the pinch family, no wheel");
  assert.ok(Math.abs(t["app.zoom"][0] - 2) < 0.05, `fingers spread to 2 (zoom ${t["app.zoom"][0]})`);
  // a trackpad's pinch is resolved as a pinch, as two fingers are: onPinch takes it, and its
  // wheel events do not also reach onWheel (the resolved gesture takes its raw stream)
  const d = look("--size", "1024x768", "--pinch", "app.pad", "2",
    "--read", "app.starts", "--read", "app.wheelPinches", "--read", "app.zoom");
  assert.equal(d["app.starts"][0], 1, "a trackpad pinch starts one pinch");
  assert.equal(d["app.wheelPinches"][0], 0, "and none of its wheel events reach onWheel");
  assert.ok(Math.abs(d["app.zoom"][0] - 2) < 0.05, `it spreads to 2 (zoom ${d["app.zoom"][0]})`);
  const k = look("--size", "1024x768", "--pinch", "app.tpad", "2", "--read", "app.tStarts", "--read", "app.tWheelPinches");
  assert.equal(k["app.tStarts"][0], 0, "pinchDevices = touch: a trackpad starts no pinch");
  assert.ok(k["app.tWheelPinches"][0] > 0, "its pinch arrives as onWheel with e.pinch");
});

await test("a pinch takes its press: each finger's onPointerDown comes before onPinchStart, and no onPointerMove follows until every finger lifts", () => {
  const t = look("--touch", "--size", "390x844", "--pinch", "app.lens", "2", "--read", "app.lens.trail");
  assert.equal(t["app.lens.trail"][0], "ddPE", `the press's trail: ${t["app.lens.trail"][0]}`);
});

// A finger is not a point: a browser moves a tap onto a control within reach
// of it, so a tap on a chart 4 px above a pinned button is the button's. The
// driver checks the ring a finger covers and says so, rather than tapping the
// button in silence while the script believes it tapped the chart.
await test("--click-at under --touch: a point a finger's width from another control is said, not tapped", () => {
  const near = join(DIR, "near.declare");
  writeFileSync(near, `App [ width = 390, height = 844,
    picks: number = 0, saves: number = 0,
    chart: View [ x = 20, y = 20, width = 350, height = 200, fill = #DDE6F0,
        onClick(e: PointerEvent) { app.picks = app.picks + 1 } ],
    save: Button [ x = 20, y = 224, width = 350, height = 44, label = "Save",
        press() { app.saves = app.saves + 1 } ] ]`);
  const run = (...args) => spawnSync("node", [join(ROOT, "tools/look.mjs"), near, ...args], { cwd: ROOT, encoding: "utf8" });
  const close = run("--touch", "--size", "390x844", "--click-at", "app.chart", "175,196");
  assert.notEqual(close.status, 0, "a tap that would land on the button is refused");
  assert.match(close.stdout + close.stderr, /lands within \d+ px of 'app\.save', and a finger there is taken by it/);
  const clear = run("--touch", "--size", "390x844", "--click-at", "app.chart", "175,100", "--read", "app.picks", "--read", "app.saves");
  assert.equal(clear.status, 0, clear.stdout + clear.stderr);
  assert.match(clear.stdout, /app\.picks = 1/);
  assert.match(clear.stdout, /app\.saves = 0/);
  const mouse = run("--size", "390x844", "--click-at", "app.chart", "175,196", "--read", "app.picks");
  assert.match(mouse.stdout, /app\.picks = 1/, "a mouse is a point: the same spot is the chart's");
});

// A drag a step at a time: what a drag shows while it is held (the ghost, the
// target lit) is only seen between the press and the release.
await test("--press / --move / --release: a drag held open is read mid-gesture, with a finger or a mouse", () => {
  const held = join(DIR, "held.declare");
  writeFileSync(held, `App [ width = 400, height = 300,
    dragging: boolean = false, dx: number = 0, drops: number = 0,
    card: View [ x = 20, y = 20, width = 100, height = 40, fill = #CCCCCC,
        onPointerDown(e: PointerEvent) { app.dragging = true },
        onPointerMove(e: PointerEvent) { app.dx = e.deltaX },
        onPointerUp(e: PointerUpEvent) { app.dragging = false; app.drops = app.drops + 1 } ] ]`);
  for (const touch of [["--touch"], []]) {
    const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), held, ...touch, "--press", "app.card", "--move", "60,0",
      "--read", "app.dragging", "--read", "app.dx", "--release", "--read", "app.dragging", "--read", "app.drops"], { cwd: ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /app\.dragging = true\napp\.dx = 60\napp\.dragging = false\napp\.drops = 1/, `${touch.join("") || "mouse"}: ${r.stdout}`);
  }
});

await test("without --touch a click is a mouse's: the view stays hovered", () => {
  const r = look("--size", "1024x768", "--click", "app.pad", "--read", "app.pad.hovered");
  assert.deepEqual(r["app.pad.hovered"], [true]);
});

// A second finger is not a press (docs/system-design/drag.md R6): landing while
// another finger drags, it clicks nothing and never takes the drag — the
// dragged view keeps every move and its release. It used to take the press:
// the tapped view clicked mid-drag and the drag heard nothing more.
await test("a second finger during a drag clicks nothing and leaves the drag its moves and release", () => {
  const two = join(DIR, "two.declare");
  writeFileSync(two, `App [ width = 400, height = 300,
    moves: number = 0, ups: number = 0, clicks: number = 0, bdowns: number = 0,
    a: View [ x = 20, y = 20, width = 150, height = 150, fill = #CCCCCC,
        onPointerMove(e: PointerEvent) { app.moves = app.moves + 1 },
        onPointerUp(e: PointerUpEvent) { app.ups = app.ups + 1 } ],
    b: View [ x = 220, y = 20, width = 150, height = 150, fill = #AAAAAA,
        onPointerDown(e: PointerEvent) { app.bdowns = app.bdowns + 1 },
        onClick(e: PointerEvent) { app.clicks = app.clicks + 1 } ] ]`);
  const js = `(() => { const fire = (type, id, x, y) => document.elementFromPoint(x, y).dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: x, clientY: y, bubbles: true, cancelable: true }));
    fire("pointerdown", 1, 60, 60); fire("pointermove", 1, 80, 60);
    fire("pointerdown", 2, 300, 60); fire("pointerup", 2, 300, 60);
    fire("pointermove", 1, 100, 60); fire("pointerup", 1, 100, 60); return 0 })()`;
  const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), two, "--touch", "--size", "400x300", "--js", js,
    "--read", "app.moves", "--read", "app.ups", "--read", "app.clicks", "--read", "app.bdowns"], { cwd: ROOT, encoding: "utf8" });
  const out = r.stdout + r.stderr;
  assert.match(out, /app\.clicks = 0/, "the second finger clicks nothing: " + out);
  assert.match(out, /app\.bdowns = 1/, "it still has its raw press");
  assert.match(out, /app\.moves = 2/, "the drag keeps both its moves");
  assert.match(out, /app\.ups = 1/, "and its release");
});

await test("pullY: a finger pulling a pane down past its top reads how far, while it pulls, and 0 once it lifts", () => {
  const r = look("--touch", "--size", "390x844",
    "--press", "app.pane", "100,100", "--move", "0,60", "--move", "0,120", "--read", "app.pane.pullY",
    "--release", "--read", "app.pane.pullY");
  const [pulling, after] = r["app.pane.pullY"];
  assert.ok(pulling > 40 && pulling < 180, `pulled 180 points, read with resistance (${pulling})`);
  assert.equal(after, 0, "back to 0 when the finger lifts");
});

await test("pullY: a finger that first goes up on a pane with nowhere to scroll, then down, pulls it from where it turned", () => {
  const file = join(DIR, "short.declare");
  writeFileSync(file, `App [ width = 390, height = 844, pane: View [ width = 390, height = 400, scrolls = y, fill = #EEEEEE, View [ width = 100, height = 100 ] ] ]`);
  const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), file, "--touch", "--size", "390x844",
    "--press", "app.pane", "100,200", "--move", "0,-100", "--read", "app.pane.pullY", "--move", "0,30", "--move", "0,30", "--read", "app.pane.pullY", "--release"], { cwd: ROOT, encoding: "utf8" });
  const [up, down] = [...(r.stdout ?? "").matchAll(/^app\.pane\.pullY = (.*)$/gm)].map((m) => JSON.parse(m[1]));
  assert.equal(up, 0, "going up pulls nothing: " + r.stdout + r.stderr);
  assert.ok(down > 15 && down < 60, `down 60 from the turn (${down})`);
});

await test("a view whose `scrolls` is worked out takes the pointer while it scrolls, and lets a press through while it does not", () => {
  const file = join(DIR, "through.declare");
  writeFileSync(file, `App [ width = 390, height = 844, on: boolean = false, taps: number = 0,
    under: View [ width = 200, height = 200, fill = #DDDDDD, onClick() { app.taps = app.taps + 1 } ],
    over: View [ width = 200, height = 200, scrolls = { app.on ? "y" : "none" }, View [ width = 10, height = 900 ] ],
    flip: View [ y = 300, width = 100, height = 100, fill = #AAAAAA, onClick() { app.on = !app.on } ] ]`);
  {
    const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), file, "--size", "390x844",
      "--press", "app", "100,100", "--release", "--read", "app.taps", "--click", "app.flip", "--press", "app", "100,100", "--release", "--read", "app.taps",
      "--click", "app.flip", "--press", "app", "100,100", "--release", "--read", "app.taps"], { cwd: ROOT, encoding: "utf8" });
    const taps = [...(r.stdout ?? "").matchAll(/^app\.taps = (.*)$/gm)].map((m) => JSON.parse(m[1]));
    assert.deepEqual(taps, [1, 1, 2], r.stdout + r.stderr);
  }
});

await test("a scrolling pane's bar follows what it stands on, as that changes: its own fill, else the nearest solid one behind it", () => {
  const file = join(DIR, "bars.declare");
  writeFileSync(file, `App [ width = 390, height = 400, fill = white, night: boolean = true,
    panel: View [ width = 390, height = 400, fill = { app.night ? 0x18212C : 0xFFFFFF },
        View [ width = 390, height = 400, fill = { Color.withAlpha(0xFFFFFF, 0.1) },
            View [ width = 100, height = 200, scrolls = y, View [ width = 50, height = 900 ] ],
            View [ x = 200, width = 100, height = 200, scrolls = y, fill = white, View [ width = 50, height = 900 ] ] ] ],
    // on a view beside it, painted first: a panel's ground
    View [ x = 20, y = 210, width = 100, height = 150, View [ width = 100%, height = 100%, fill = { app.night ? 0x101010 : 0xF0F0F0 } ],
        View [ width = 100%, height = 100%, scrolls = y, View [ width = 50, height = 900 ] ] ] ]`);
  const js = `[...document.querySelectorAll("[data-declare-scroll]")].map((e) => getComputedStyle(e).colorScheme).join(" ")`;
  const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), file, "--size", "390x400", "--js", js, "--set", "app.night=false", "--js", js], { cwd: ROOT, encoding: "utf8" });
  assert.deepEqual([...(r.stdout ?? "").matchAll(/^js: (.*)$/gm)].map((m) => JSON.parse(m[1])), ["dark light dark", "light light light"], r.stdout + r.stderr);
});

await test("a modal hides the page's own scroll bar while it is open, moves nothing, and gives the focus back — closed by `visible` or by `exists`", () => {
  const file = join(DIR, "covered.declare");
  writeFileSync(file, `App [ fill = white, a: boolean = false, b: boolean = false, View [ width = 100, height = 3000 ],
    one: Button [ x = 20, y = 20, label = "one", onClick() { app.a = true } ],
    two: Button [ x = 200, y = 20, label = "two", onClick() { app.b = true } ],
    Sheet [ edge = "end", accessibilityLabel = "One", visible = { app.a }, commit(o: boolean) { app.a = o }, Button [ label = "inside" ] ],
    Sheet [ edge = "end", accessibilityLabel = "Two", exists = { app.b }, visible = true, commit(o: boolean) { app.b = o }, Button [ label = "inside" ] ] ]`);
  const js = `(() => { const h = document.documentElement; return [h.dataset.declareCovered !== undefined, getComputedStyle(h).scrollbarColor !== "auto", getComputedStyle(document.querySelector("[data-declare-app]")).scrollbarColor, h.clientWidth, (document.activeElement?.innerText ?? "").trim()] })()`;
  for (const which of ["one", "two"]) {
    const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), file, "--size", "700x400", "--js", js, "--click", "app." + which, "--wait-real", "700", "--js", js,
      "--key", "Escape", "--wait-real", "900", "--js", js], { cwd: ROOT, encoding: "utf8" });
    const [before, open, after] = [...(r.stdout ?? "").matchAll(/^js: (.*)$/gm)].map((m) => JSON.parse(m[1]));
    assert.deepEqual(before?.slice(0, 3), [false, false, "auto"], r.stdout + r.stderr);
    assert.deepEqual(open.slice(0, 4), [true, true, "auto", before[3]], "hidden over the page, the panes' own as they were");
    assert.deepEqual(after.slice(0, 3), [false, false, "auto"]);
    assert.equal(after[4], which, "the focus is back on what opened it");
  }
});

await test("Image.lazy: it loads when it is about to be seen; one that is not lazy loads at once", () => {
  const dir = tempDir("declare-look-images-");
  const file = join(dir, "images.declare");
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  writeFileSync(file, `App [ width = 390, height = 844,
    early: Image [ x = 0, y = 4000, width = 10, height = 10, source = "${PNG}" ],
    pane: View [ y = 20, width = 390, height = 800, scrolls = y, datapath = { app.rows.value },
        layout: SimpleLayout [ axis = y ],
        Image [ datapath = :items[], width = 390, height = 200, lazy = true, source = "${PNG}" ] ],
    rows: Dataset [ contents = { ({ items: Array.from({ length: 40 }, (_: unknown, i: number) => ({ id: i })) }) } ] ]`);
  const r = spawnSync("node", [join(ROOT, "tools/look.mjs"), file, "--size", "390x844", "--wait-real", "800",
    "--js", "__declare.find('app.pane').childViews.filter((c) => c.loaded).length", "--read", "app.early.loaded", "--read", "app.pane.childViews.39.loaded",
    "--wheel", "app.pane", "7200", "--wait-real", "800", "--read", "app.pane.childViews.39.loaded"], { cwd: ROOT, encoding: "utf8" });
  const out = {};
  for (const m of (r.stdout ?? "").matchAll(/^(\S+) = (.*)$/gm)) (out[m[1]] ??= []).push(JSON.parse(m[2]));
  assert.equal(r.status, 0, (r.stdout ?? "") + (r.stderr ?? ""));
  const n = Number(((r.stdout ?? "").match(/^js: (\d+)/m) ?? [])[1]);
  assert.ok(n >= 4 && n <= 12, `the pictures on screen and a screen beyond have loaded, not all forty (${n})`);
  // (a hidden Image waits until it is shown, lazy or not: a drawing's picture is one)
  assert.deepEqual(out["app.early.loaded"], [true], "an Image that is not lazy loads at once, though far off screen");
  assert.deepEqual(out["app.pane.childViews.39.loaded"], [false, true], "the last waits until a scroll brings it near");
});

summarize("look-touch");
